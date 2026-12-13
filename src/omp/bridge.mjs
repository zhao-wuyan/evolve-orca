// Evolve Studio local OMP bridge v1
// Installed as .js for OMP's project extension discovery. No Orca runtime imports.
// @include shared.mjs
import { BroadcastChannel } from 'node:worker_threads';

// OMP rebinds the factory for each agent. Share only parent identities, never messages.
const agents = new Map();
const parentRequests = new Map();
let peers;

function activeAgent(key) {
  const group = agents.get(key);
  return group?.size === 1 ? group.values().next().value : null;
}

function peerChannel() {
  if (peers) return peers;
  // Worker threads re-import the module. The channel stays inside this OMP process.
  const channel = new BroadcastChannel('evolve-studio/omp-bridge/v1');
  channel.unref();
  channel.onmessage = ({ data: { key, childId, parent } }) => {
    if (parent) {
      const child = parentRequests.get(childId);
      if (!child || child.parentKey !== key) return;
      parentRequests.delete(childId);
      child.session.parentSessionId = parent.sessionId;
      child.session.parentBridgeId = parent.bridgeId;
      child.dirty = true;
    } else {
      const agent = activeAgent(key);
      if (agent) channel.postMessage({ key, childId, parent: { sessionId: agent.sessionId, bridgeId: agent.bridgeId } });
    }
  };
  return peers = channel;
}


export default function evolveOrcaBridge(pi) {
  let current;
  function detach() {
    const item = current;
    if (!item) return;
    current = undefined;
    item.ctx.clearTimer(item.timer);
    const group = agents.get(item.key);
    group.delete(item.session);
    if (!group.size) agents.delete(item.key);
    parentRequests.delete(item.session.bridgeId);
    if (!agents.size) {
      peers.close();
      peers = undefined;
    }
    item.session.state = 'parked';
    item.session.currentTool = '';
    item.session.canSend = false;
    for (const message of item.session.messages) {
      delete message.rich;
      delete message.richTruncated;
      delete message.images;
    }
    for (const asset of item.assets.values()) removeAsset(asset.file);
    item.assets.clear();
    publish(item);
  }

  function attach(ctx, cleared = false) {
    detach();
    const sessionId = ctx.sessionManager.getSessionId();
    const agentId = ctx.agent?.id;
    if (!safeId(sessionId) || !safeId(agentId) || typeof ctx.setInterval !== 'function') return;
    const cwd = ctx.cwd;
    const workspace = workspacePath(cwd);
    const dir = join(homedir(), '.evolve', 'orca-omp-bridge', digest(workspace, 32));
    let token;
    try { token = readFileSync(join(dir, 'token'), 'utf8').trim(); } catch { return; }
    if (!/^[0-9a-f]{64}$/.test(token)) return;
    const key = JSON.stringify([dir, agentId]);
    const parentAgentId = ctx.agent.parentId;
    const parentKey = parentAgentId ? JSON.stringify([dir, parentAgentId]) : '';
    const parent = parentKey && activeAgent(parentKey);
    // A fresh binding gets a fresh inbox, even after resuming the same conversation.
    const bridgeId = randomBytes(16).toString('hex');
    const filename = digest(JSON.stringify([bridgeId, sessionId])) + '.json';
    const sendEnabled = typeof pi.sendUserMessage === 'function' && agentId !== 'advisor';
    const session = {
      version: 2, bridgeId, sessionId, agentId, workspace,
      agentName: String(ctx.agent.name || agentId).slice(0, 64),
      kind: ctx.agent.kind === 'sub' ? 'sub' : 'main',
      parentAgentId: parentAgentId || null,
      parentSessionId: parent?.sessionId || null,
      parentBridgeId: parent?.bridgeId || null,
      terminalHandle: safeId(process.env.ORCA_TERMINAL_HANDLE) ? process.env.ORCA_TERMINAL_HANDLE : null,
      canSend: sendEnabled,
      state: ctx.isIdle?.() === false ? 'running' : 'idle', currentTool: '',
      updatedAt: Date.now(), messages: [],
    };
    const item = {
      key, parentKey, ctx, dir, session, token, snapshot: join(dir, 'sessions', filename),
      inbox: join(dir, 'requests', filename), pending: false, dirty: false,
      sendEnabled, toolCalls: new Map(), approvals: new Map(), assets: new Map(), mediaBytes: 0, mediaDirty: false, lastSweep: 0,
      failed: false, planReview: null,
    };
    sweepAssets(item, Date.now());
    if (!cleared) {
      session.messages = recentMessages(item);
      session.updatedAt = session.messages.findLast(message => !isThinkingOnly(message))?.timestamp || session.updatedAt;
    }
    publish(item);
    const channel = peerChannel();
    if (!agents.has(key)) agents.set(key, new Set());
    agents.get(key).add(session);
    current = item;
    if (parentKey && !parent && !agents.has(parentKey)) {
      parentRequests.set(bridgeId, item);
      channel.postMessage({ key: parentKey, childId: bridgeId });
    }
    // Coalesce tool bursts. One managed timer per active binding, no transcript polling.
    item.timer = ctx.setInterval(() => {
      if (current !== item) return;
      if (ctx.sessionManager.getSessionId() !== sessionId || ctx.cwd !== cwd) return detach();
      const now = Date.now();
      if (now - item.lastSweep >= 60_000) sweepAssets(item, now);
      if (item.dirty || now - item.lastWrite >= 6000) publish(item);
      if (item.sendEnabled && !item.pending && existsSync(item.inbox)) {
        if (workspacePath(ctx.cwd) !== workspace) return detach();
        return deliver(item, pi);
      }
    }, 900);
  }

  function changed(state, tool = '') {
    if (!current) return;
    if (state) {
      let waiting = current.planReview ? 'plan review' : current.approvals.values().next().value;
      if (!waiting) {
        for (const name of current.toolCalls.values()) {
          if (name === 'ask') { waiting = name; break; }
        }
      }
      current.session.state = waiting ? 'waiting' : state;
      current.session.currentTool = waiting || tool;
      current.session.canSend = current.sendEnabled && !waiting;
    }
    current.session.updatedAt = Date.now();
    current.dirty = true;
  }
  for (const name of ['session_start', 'session_switch', 'session_clear', 'session_branch']) {
    pi.on(name, (_event, ctx) => attach(ctx, name === 'session_clear'));
  }
  pi.on('session_shutdown', detach);
  pi.on('agent_start', () => {
    if (!current) return;
    current.failed = false;
    changed('running');
  });
  pi.on('agent_end', () => {
    if (!current) return;
    current.toolCalls.clear();
    current.approvals.clear();
    changed(current.failed ? 'blocked' : 'idle');
  });
  pi.on('tool_execution_start', event => {
    if (!current) return;
    const tool = String(event.toolName || '').slice(0, 64);
    current.toolCalls.set(event.toolCallId ?? tool, tool);
    changed('running', tool);
  });
  pi.on('tool_execution_end', event => {
    if (!current) return;
    current.toolCalls.delete(event.toolCallId ?? event.toolName);
    changed('running', current.toolCalls.values().next().value);
  });
  pi.on('tool_approval_requested', (event, ctx) => {
    if (!current || ctx?.agent?.id !== current.session.agentId || event.answerable === false) return;
    current.approvals.set(event.approvalId, String(event.toolName || 'approval').slice(0, 64));
    changed('running');
  });
  pi.on('tool_approval_resolved', event => {
    if (current?.approvals.delete(event.approvalId)) changed('running', current.toolCalls.values().next().value);
  });
  pi.on('plan_review_requested', event => {
    if (!current) return;
    current.planReview = event.reviewId;
    changed('running');
  });
  pi.on('plan_review_resolved', event => {
    if (!current || current.planReview !== event.reviewId) return;
    current.planReview = null;
    changed(current.ctx.isIdle?.() === false ? 'running' : current.failed ? 'blocked' : 'idle');
  });
  pi.on('message_end', event => {
    if (!current) return;
    if (event.message?.role === 'assistant') {
      current.failed = event.message.stopReason === 'error';
      if (current.failed) changed('blocked');
    }
    const message = messagePreview(current, event.message);
    if (!message) return;
    const messages = current.session.messages;
    const thinkingOnly = isThinkingOnly(message);
    if (messages.length === MAX_MESSAGES) {
      // A stretch of thinking-only turns must not evict the last reply or
      // subsequent tool thumbnail used by the collapsed preview.
      const reply = thinkingOnly ? messages.findLastIndex(isReply) : -1;
      const output = thinkingOnly ? messages.findLastIndex(isOutput) : -1;
      let evict = 0;
      while (evict === reply || evict === output) evict++;
      messages.splice(evict, 1);
    }
    messages.push(message);
    if (thinkingOnly) current.dirty = true;
    else changed();
  });
  pi.registerCommand('evolve-bridge', {
    description: 'Check the Evolve Studio local bridge for this OMP session',
    handler: async (_args, ctx) => {
      if (!current) attach(ctx);
      ctx.ui.notify(current ? 'Evolve Studio local bridge is active.' : 'Enable the local bridge in Evolve Studio and start OMP in the project root.', current ? 'info' : 'warning');
    },
  });
}

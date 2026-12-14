// Evolve Studio local Pi bridge v1
// @include shared.mjs

export default function evolvePiBridge(pi) {
  let current;

  function binding(root, sessionId, agentId, agentName, parent) {
    const bridgeId = randomBytes(16).toString('hex');
    const file = digest(JSON.stringify([bridgeId, sessionId])) + '.json';
    const session = {
      version: 2, bridgeId, sessionId, agentId, agentName, workspace: root.workspace,
      kind: parent ? 'sub' : 'main', parentAgentId: parent?.agentId,
      parentBridgeId: parent?.bridgeId, parentSessionId: parent?.sessionId,
      terminalHandle: safeId(process.env.ORCA_TERMINAL_HANDLE) ? process.env.ORCA_TERMINAL_HANDLE : null,
      canSend: !parent && typeof pi.sendUserMessage === 'function',
      state: root.ctx.isIdle?.() === false ? 'running' : 'idle', updatedAt: Date.now(), messages: [],
    };
    return { ...root, session, snapshot: join(root.dir, 'sessions', file), inbox: join(root.dir, 'requests', file),
      assets: new Map(), mediaBytes: 0, dirty: true, lastWrite: 0 };
  }

  function detach() {
    const root = current;
    if (!root) return;
    current = undefined;
    clearInterval(root.timer);
    for (const cancel of root.pending) cancel();
    for (const unsubscribe of root.subscriptions) unsubscribe();
    for (const item of [root.main, ...root.children.values()]) {
      item.session.canSend = false;
      item.session.state = 'parked';
      item.session.currentTool = '';
      for (const asset of item.assets.values()) removeAsset(asset.file);
      removeAsset(item.snapshot);
    }
  }

  // Only consume session-scoped events and structured results. Never open paths from tools.
  function childFor(root, id, name) {
    if (!safeId(id)) return;
    let child = root.children.get(id);
    if (!child) {
      if (root.children.size >= 24) {
        const oldest = [...root.children.values()].find(item => item.session.state !== 'running');
        if (!oldest) return;
        root.children.delete(oldest.session.agentId);
        removeAsset(oldest.snapshot);
      }
      const key = digest(JSON.stringify([root.main.session.sessionId, id]));
      child = binding(root.base, 'pi:child:' + key, id, id, root.main.session);
      root.children.set(id, child);
    }
    if (typeof name === 'string' && name.trim()) child.session.agentName = name.slice(0, 64);
    return child;
  }

  // pi-subagents v1 RPC uses one reply channel per request. A timeout is not a rejection.
  function rpc(root, method, params) {
    const requestId = randomBytes(16).toString('hex');
    return new Promise(resolve => {
      const cancel = () => finish(null);
      const finish = reply => {
        clearTimeout(timeout);
        off();
        root.pending.delete(cancel);
        resolve(reply);
      };
      const off = pi.events.on('subagents:rpc:v1:reply:' + requestId, reply => {
        if (reply?.version === 1 && reply.requestId === requestId && (!reply.method || reply.method === method)) finish(reply);
      });
      const timeout = setTimeout(cancel, method === 'ping' ? 2000 : 7000);
      root.pending.add(cancel);
      try { pi.events.emit('subagents:rpc:v1:request', { version: 1, method, params, requestId }); }
      catch { cancel(); }
    });
  }

  async function enableSteering(root, child) {
    if (!pi.events.emit) return;
    const ping = await rpc(root, 'ping', {});
    const caps = ping?.data?.capabilities;
    if (root !== current || !ping?.success || !caps?.steer || !caps.nonRecoveringSteer || child.session.state !== 'running') return;
    child.session.canSend = true;
    child.dirty = true;
  }

  async function steer(root, child, text) {
    const id = child.session.agentId;
    if (current !== root || root.children.get(id) !== child || !child.session.canSend) throw new Error('Inactive child');
    const reply = await rpc(root, 'steer', { id, message: text, mode: 'steer' });
    if (reply?.success === false) throw new Error('Child refused steering');
    const result = reply?.data?.details?.steering;
    if (!reply?.success || result?.sourceRunId !== id || result.replacementRunId || result.targets?.length !== 1) return 'unknown';
    if (result.state === 'failed') throw new Error('Child refused steering');
    if (result.state === 'delivered' && result.deliveryStatus === 'delivered') return 'delivered';
    return result.deliveryStatus === 'queued' ? 'queued' : 'unknown';
  }

  function observeChildren(root) {
    if (!pi.events?.on) return;
    for (const [channel, forced] of [
      ['task:subagent:lifecycle'], ['subagent:async-started', 'started'],
      ['subagent:async-complete', 'completed'], ['subagent:process-terminal', 'completed'],
    ]) {
      const off = pi.events.on(channel, event => {
        if (!event || current !== root) return;
        if (event.sessionId && event.sessionId !== root.main.session.sessionId &&
            event.sessionId !== root.ctx.sessionManager.getSessionFile?.()) return;
        const status = forced || event.status;
        if (!['started', 'completed', 'failed', 'aborted'].includes(status)) return;
        const id = channel === 'subagent:async-complete' ? event.runId || event.id : event.id || event.runId;
        const child = status === 'started' ? childFor(root, id, event.agent) : root.children.get(id);
        if (!child) return;
        child.session.state = status === 'started' ? 'running'
          : status === 'completed' && event.success !== false ? 'idle' : 'blocked';
        if (status !== 'started') child.session.canSend = false;
        if (channel === 'subagent:async-started' && event.mode === 'single' && event.sessionId && event.id === id) {
          void enableSteering(root, child);
        }
        if (channel === 'subagent:async-complete') {
          const result = event.results?.length === 1 ? event.results[0] : null;
          const text = result?.output || result?.summary || event.summary;
          if (typeof text === 'string' && text.trim()) child.session.messages = [childReply(text)];
        }
        if (typeof event.description === 'string') child.session.currentTool = event.description.slice(0, 64);
        changed(child);
      });
      if (typeof off === 'function') root.subscriptions.push(off);
    }
  }

  function childReply(text) {
    const clean = text.replace(DATA_URL, '[Inline image]');
    return { role: 'assistant', text: clean.slice(0, MAX_CHARS), truncated: clean.length > MAX_CHARS };
  }

  function recordResults(root, message) {
    if (message?.role !== 'toolResult') return;
    const details = message.details;
    if (message.toolName === 'acp_delegate' && details?.kind === 'delegate' && safeId(details.runId)) {
      const child = childFor(root, details.runId, details.agent);
      if (!child) return;
      child.session.canSend = false;
      child.session.state = details.status === 'completed' && details.exitLabel === 'exit 0' ? 'idle' : 'blocked';
      if (typeof details.preview === 'string' && details.preview.trim()) child.session.messages = [childReply(details.preview)];
      changed(child);
      return;
    }
    if (!['subagent', 'subagent_workflow'].includes(message.toolName) || !Array.isArray(details?.results)) return;
    for (const result of details.results.slice(0, 24)) {
      if (!result || result.detached) continue;
      const run = details.runId || message.toolCallId;
      const id = result.runId || (safeId(run) && (details.results.length === 1 ? run
        : Number.isInteger(result.index) && `${run}:${result.index}`));
      const child = childFor(root, id, result.agent);
      if (!child) continue;
      child.session.canSend = false;
      child.session.state = result.exitCode === 0 ? 'idle' : 'blocked';
      const replies = [];
      if (Array.isArray(result.messages)) {
        for (const msg of result.messages.slice(-32)) {
          if (msg?.role !== 'assistant') continue;
          const text = Array.isArray(msg.content) ? msg.content.filter(p => p?.type === 'text').map(p => p.text).join('\n') : msg.content;
          if (typeof text === 'string' && text.trim()) replies.push(text);
        }
      }
      if (typeof result.finalOutput === 'string' && result.finalOutput.trim() && result.finalOutput !== replies.at(-1)) replies.push(result.finalOutput);
      if (replies.length) child.session.messages = replies.slice(-MAX_MESSAGES).map(childReply);
      changed(child);
    }
  }

  function tick(root) {
    if (root !== current) return;
    const { main, ctx } = root;
    try {
      if (ctx.sessionManager.getSessionId() !== main.session.sessionId || ctx.cwd !== root.cwd) return detach();
      const now = Date.now();
      if (now - main.lastSweep >= 60_000) sweepAssets(main, now);
      if (main.dirty || now - main.lastWrite >= 6000) publish(main);
      for (const child of root.children.values()) {
        if (child.dirty || now - child.lastWrite >= 6000) publish(child);
        if (child.session.canSend && !child.pending && existsSync(child.inbox)) {
          if (workspacePath(ctx.cwd) !== main.workspace) return detach();
          void deliver(child, { sendUserMessage: text => steer(root, child, text) }).catch(() => { if (root === current) detach(); });
        }
      }
      if (main.session.canSend && !main.pending && existsSync(main.inbox)) {
        if (workspacePath(ctx.cwd) !== main.workspace) return detach();
        void deliver(main, pi).catch(() => { if (root === current) detach(); });
      }
    } catch { detach(); }
  }

  function attach(_event, ctx) {
    detach();
    // RPC, print and JSON jobs may share a terminal handle with their caller.
    if (ctx.mode !== 'tui' || process.env.PI_SUBAGENT_CHILD === '1') return;
    const sessionId = ctx.sessionManager.getSessionId();
    if (!safeId(sessionId)) return;
    const workspace = workspacePath(ctx.cwd);
    const dir = join(homedir(), '.evolve', 'orca-pi-bridge', digest(workspace, 32));
    let token;
    try { token = readFileSync(join(dir, 'token'), 'utf8').trim(); } catch { return; }
    if (!/^[0-9a-f]{64}$/.test(token)) return;
    const base = { ctx, workspace, dir, token };
    const main = binding(base, sessionId, 'pi', ctx.sessionManager.getSessionName?.() || 'Pi');
    sweepAssets(main, Date.now());
    const entries = ctx.sessionManager.getBranch();
    main.session.messages = recentMessages(main, entries);
    main.session.updatedAt = main.session.messages.at(-1)?.timestamp || Date.now();
    publish(main);
    const root = current = { base, main, ctx, cwd: ctx.cwd, tools: new Map(), children: new Map(), subscriptions: [], pending: new Set() };
    for (const entry of entries.slice(-80)) {
      if (entry.type === 'message') recordResults(root, entry.message);
    }
    observeChildren(root);
    root.timer = setInterval(() => tick(root), 750);
    root.timer.unref();
  }

  function changed(item) {
    item.session.updatedAt = Date.now();
    item.dirty = true;
  }

  function activity(state) {
    if (!current) return;
    const { main, tools } = current;
    main.session.state = state;
    main.session.currentTool = tools.values().next().value || '';
    changed(main);
  }

  pi.on('session_start', attach);
  pi.on('session_tree', attach);
  pi.on('session_shutdown', detach);
  pi.on('agent_start', () => activity('running'));
  pi.on('agent_end', () => {
    if (!current) return;
    current.tools.clear();
    activity(current.main.session.state === 'blocked' ? 'blocked' : 'idle');
  });
  pi.on('tool_execution_start', event => {
    current?.tools.set(event.toolCallId, String(event.toolName).slice(0, 64));
    activity('running');
  });
  pi.on('tool_execution_end', event => {
    current?.tools.delete(event.toolCallId);
    activity('running');
  });
  pi.on('message_end', event => {
    if (!current) return;
    const { main } = current;
    if (event.message?.role === 'assistant' && event.message.stopReason === 'error') activity('blocked');
    recordResults(current, event.message);
    const message = messagePreview(main, event.message);
    if (!message) return;
    const messages = main.session.messages;
    if (messages.length === MAX_MESSAGES) {
      const keep = isThinkingOnly(message) ? messages.findLastIndex(isReply) : -1;
      messages.splice(keep === 0 ? 1 : 0, 1);
    }
    messages.push(message);
    changed(main);
  });
  pi.registerCommand('evolve-bridge', {
    description: 'Check the Evolve Studio Pi terminal bridge',
    handler: async (_args, ctx) => {
      if (!current) attach(null, ctx);
      ctx.ui.notify(current ? 'Evolve Studio is connected.' : 'Enable Pi in Evolve Studio and restart Pi at the project root.', current ? 'info' : 'warning');
    },
  });
}

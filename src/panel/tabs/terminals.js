// This state belongs to one workspace and never enters the persisted tab snapshot.
function newTerminalMonitor() {
  return {
    rows: new Map(), seen: new Map(), unread: new Map(), drafts: new Map(), deliveries: new Map(),
    folded: new Set(), showQuiet: new Set(),
    selected: '', conversation: null, bridge: null, bridgeSelected: '', installing: false, agentListUnavailable: false,
    running: false, timer: null, eventTimer: null, listAt: 0, bridgeAt: 0, bridgePending: false,
    focusError: '', installError: '', bridgeError: '', waitingForRestart: false,
    agy: null, agyAt: 0, agyPending: false, agyInstalling: false, agyError: '',
    agyReplies: new Map(),
  };
}
let terminalMonitor = newTerminalMonitor();

function terminalScope() {
  return { workspaceId: getCurrentWsId(), path: getCurrentWsPath() };
}

function terminalViewVisible() {
  return state.tab === 'sessions' && state.sessionTier === 'terminals' && !document.hidden &&
    state.status?.state === 'connected' && !state.error;
}

function stopTerminalMonitor() {
  const m = terminalMonitor;
  if (state.tab !== 'sessions' || state.sessionTier !== 'terminals') m.conversation = null;
  releaseTerminalLog(m);
  m.running = false;
  clearTimeout(m.timer);
  clearTimeout(m.eventTimer);
  m.timer = m.eventTimer = null;
}

function resetTerminalMonitor() {
  stopTerminalMonitor();
  terminalReadingPreferences.clear();
  terminalReadingFullText.clear();
  terminalMonitor = newTerminalMonitor();
  state.workspaceTerminals = [];
  state.workspaceTerminalsLoaded = false;
  state.workspaceTerminalsAvailable = true;
  state.workspaceTerminalsLoading = false;
  state.workspaceTerminalsError = null;
}

function startTerminalMonitor() {
  const m = terminalMonitor;
  if (m.running || !terminalViewVisible() || !$('terminal-monitor')) return;
  m.running = true;
  updateTerminalCard();
  const row = m.rows.get(m.selected);
  if (row?.term?.orcaSessionId && !row.omp && !row.agy && !m.conversation) void readTerminalReplies(row);
  function tick() {
    if (m !== terminalMonitor || !m.running) return;
    if (!terminalViewVisible() || !$('terminal-monitor')) return stopTerminalMonitor();
    const now = Date.now();
    if (now - m.listAt >= 12000) void loadWorkspaceTerminals();
    const installed = m.bridge?.install?.installed;
    if (now - m.bridgeAt >= (installed ? 1800 : 12000)) void loadOmpSessions();
    for (const [key, delivery] of m.deliveries) {
      if (delivery.busy && delivery.receipt && !delivery.checking) void checkTerminalReceipt(m, key, delivery);
    }
    const agyInstalled = m.agy?.install?.installed;
    if (now - m.agyAt >= (agyInstalled ? 1800 : 12000)) void loadAgySessions();
    m.timer = setTimeout(tick, installed || agyInstalled ? 2000 : 4000);
  }
  m.bridgeAt = 0;
  m.agyAt = 0;
  tick();
}

function onTerminalAgentStatus(event) {
  if (!event?.workspaceId || event.workspaceId !== getCurrentWsId()) return;
  const m = terminalMonitor;
  const term = state.workspaceTerminals.find(t => t.paneKey === event.paneKey);
  if (term && term.updatedAt > event.receivedAt) return;
  if (term) {
    term.state = event.state;
    term.updatedAt = event.receivedAt;
  }
  if (!terminalViewVisible()) return;
  updateTerminalCard();
  // Display status immediately, coalesce bursts before asking for the latest Orca reply.
  if (m.eventTimer || (term && event.state === 'working' && term.orcaSessionId)) return;
  m.eventTimer = setTimeout(() => {
    m.eventTimer = null;
    if (m === terminalMonitor && terminalViewVisible()) void loadWorkspaceTerminals(true);
  }, 500);
}

async function loadWorkspaceTerminals(force = false) {
  const m = terminalMonitor;
  if (document.hidden) return;
  if (state.workspaceTerminalsLoading) {
    if (force) m.refreshPending = true;
    return;
  }
  const scope = terminalScope();
  if (!scope.path) return;
  state.workspaceTerminalsLoading = true;
  if (force) updateTerminalCard();
  try {
    const res = await window.orca.plugin.request('panel.listWorkspaceTerminals', { force, scope }, { timeoutMs: 12000 });
    if (m !== terminalMonitor) return;
    if (!res?.available) throw new Error(res?.reason || tr('终端列表暂不可用。', 'Terminals are unavailable.'));
    // Preserve the order of existing rows while someone is reading or typing.
    if (m.selected) {
      const order = new Map(state.workspaceTerminals.map((term, i) => [term.terminalHandle, i]));
      res.terminals.sort((a, b) => (order.get(a.terminalHandle) ?? order.size) - (order.get(b.terminalHandle) ?? order.size));
    }
    // A live event can arrive while the slower CLI snapshot is in flight.
    const liveByPane = new Map(state.workspaceTerminals.filter(t => t.paneKey).map(t => [t.paneKey, t]));
    for (const term of res.terminals) {
      const live = liveByPane.get(term.paneKey);
      if (live && live.orcaSessionId === term.orcaSessionId && live.updatedAt > (term.updatedAt || 0)) {
        term.state = live.state;
        term.updatedAt = live.updatedAt;
      }
    }
    state.workspaceTerminals = res.terminals;
    state.workspaceTerminalsAvailable = true;
    state.workspaceTerminalsError = null;
    m.agentListUnavailable = res.agentListUnavailable;
  } catch (err) {
    if (m !== terminalMonitor) return;
    state.workspaceTerminalsAvailable = false;
    state.workspaceTerminalsError = err.message || String(err);
  } finally {
    if (m === terminalMonitor) {
      m.listAt = Date.now();
      state.workspaceTerminalsLoaded = true;
      state.workspaceTerminalsLoading = false;
      if (m.refreshPending) {
        m.refreshPending = false;
        if (terminalViewVisible()) return void loadWorkspaceTerminals(true);
      }
      if (state.tab === 'sessions') {
        updateTerminalCard();
        const row = m.rows.get(m.selected);
        if (terminalViewVisible() && row?.term?.orcaSessionId && !row.omp && !row.agy && state.workspaceTerminalsAvailable) {
          const old = m.conversation;
          if (force || !old || (old.failed && old.failed !== 'agent_no_transcript') || old.activity !== row.term.updatedAt || old.reply !== row.term.lastAssistantMessage) {
            void readTerminalReplies(row);
          }
        }
      }
    }
  }
}

const AGY_AGENT = /^(agy|antigravity)(-cli)?$/i;

// Orca may publish just the last assistant preview, then clear it during the next request.
// Keep observed text in this workspace only. Never infer a child from preview text.
function rememberAgyReplies(m, key, entries) {
  const previous = m.agyReplies.get(key) || [];
  if (!entries.length) return previous;
  const incoming = entries.map(({ text, truncated }) => ({ role: 'assistant', text: text.slice(0, 4000), truncated: truncated || text.length > 4000 }));
  // The terminal list may already contain the last line of a longer history response.
  const last = incoming.at(-1).text;
  const tail = previous.at(-1)?.text;
  const end = tail === last || (tail?.length === 420 && last.startsWith(tail)) ? previous.length - 1 : previous.length;
  const prefix = incoming.length - (end < previous.length ? 1 : 0);
  let overlap = Math.min(end, prefix);
  while (overlap) {
    let i = 0;
    for (; i < overlap; i++) {
      const old = previous[end - overlap + i].text;
      if (old !== incoming[i].text && !(old.length === 420 && incoming[i].text.startsWith(old))) break;
    }
    if (i === overlap) break;
    overlap--;
  }
  const merged = previous.slice(0, end - overlap).concat(incoming).slice(-8);
  return rememberTerminalReading(m.agyReplies, key, merged, 64);
}

async function readTerminalReplies(row) {
  const m = terminalMonitor;
  const sessionId = row.term?.orcaSessionId;
  if (!sessionId || m.conversation?.loading || !terminalViewVisible()) return;
  const view = { loading: true, entries: m.conversation?.entries || [], activity: row.term.updatedAt, reply: row.term.lastAssistantMessage };
  m.conversation = view;
  updateTerminalCard();
  try {
    const res = await window.orca.plugin.request('panel.readAgentConversation', { scope: terminalScope(), sessionId }, { timeoutMs: 12000 });
    if (m !== terminalMonitor || m.conversation !== view || m.selected !== row.key) return;
    if (res?.available && res.sessionId === sessionId) {
      if (row.agyFallback) {
        const entries = res.entries.filter(entry => entry.text);
        if (entries.length && m.rows.get(row.key)?.term.updatedAt === view.activity) {
          rememberAgyReplies(m, row.key, entries);
          view.entries = entries;
        }
      } else view.entries = res.entries;
    } else {
      view.failed = res?.reason || 'transcript_unavailable';
      if (view.failed === 'agent_no_transcript' && !row.agyFallback) view.entries = [];
    }
  } catch { view.failed = 'transcript_unavailable'; }
  view.loading = false;
  if (m === terminalMonitor && m.conversation === view && m.selected === row.key) updateTerminalCard();
}

function ompTarget({ bridgeId, sessionId, agentId }) {
  return { bridgeId, sessionId, agentId };
}

async function loadOmpSessions() {
  const m = terminalMonitor;
  if (!terminalViewVisible() || m.bridgePending || m.installing) return;
  const selected = m.rows.get(m.selected)?.omp;
  const input = { scope: terminalScope() };
  if (selected) input.selected = ompTarget(selected);
  m.bridgePending = true;
  try {
    const res = await window.orca.plugin.request('panel.listOmpSessions', input, { timeoutMs: 5000 });
    if (m !== terminalMonitor) return;
    // Heartbeats update mtimes independently. They must never reshuffle siblings.
    res.sessions.sort((a, b) => (m.rows.get(`omp:${a.bridgeId}`)?.order ?? m.rows.size) - (m.rows.get(`omp:${b.bridgeId}`)?.order ?? m.rows.size));
    m.bridge = res;
    m.bridgeSelected = selected?.bridgeId || '';
    m.bridgeError = '';
    if (res.sessions.some(s => s.state !== 'parked')) m.waitingForRestart = false;
  } catch {
    m.bridgeError = tr('无法读取 OMP，刷新后重试。', 'Could not read OMP. Refresh to retry.');
  } finally {
    m.bridgePending = false;
    m.bridgeAt = Date.now();
    if (m === terminalMonitor && terminalViewVisible()) {
      updateTerminalCard();
      if (m.rows.get(m.selected)?.omp?.bridgeId !== selected?.bridgeId) void loadOmpSessions();
    }
  }
}

async function enableOmpBridge() {
  const m = terminalMonitor;
  if (m.installing || !m.bridge?.supported) return;
  m.installing = true;
  m.installError = '';
  updateTerminalCard();
  try {
    const result = await window.orca.plugin.request('panel.installOmpBridge', { scope: terminalScope() }, { timeoutMs: 10000 });
    if (!result?.installed) throw new Error(result?.error || tr('请检查项目写权限。', 'Check project write access.'));
    m.waitingForRestart = true;
  } catch (error) { m.installError = error.message || String(error); }
  m.installing = false;
  if (m === terminalMonitor) {
    updateTerminalCard();
    void loadOmpSessions();
  }
}

async function loadAgySessions() {
  const m = terminalMonitor;
  if (!terminalViewVisible() || m.agyPending || m.agyInstalling) return;
  const selected = m.rows.get(m.selected)?.agy?.sessionId;
  const revision = m.agyRevision;
  const input = { scope: terminalScope() };
  if (selected) input.selected = selected;
  m.agyPending = true;
  try {
    if (!m.agy?.install || m.agyError || m.agy.install.error) updateTerminalCard();
    const result = await window.orca.plugin.request('panel.listAgySessions', input, { timeoutMs: 5000 });
    if (m !== terminalMonitor || revision !== m.agyRevision) return;
    m.agy = result;
    m.agySelected = selected;
    m.agyError = '';
  } catch (error) {
    if (m !== terminalMonitor || revision !== m.agyRevision) return;
    m.agyError = error?.code === 'unknown_method'
      ? tr('当前插件未提供 AGY 接口。请更新并重新加载 Evolve Studio。', 'AGY support is unavailable. Update and reload Evolve Studio.')
      : error?.code === 'timeout'
        ? tr('读取 AGY 设置超时，请重试。', 'Reading AGY settings timed out. Try again.')
        : tr('无法读取 AGY 设置，请重试。', 'Could not read AGY settings. Try again.');
  } finally {
    m.agyPending = false;
    m.agyAt = Date.now();
    if (m === terminalMonitor && terminalViewVisible()) {
      updateTerminalCard();
      if (m.rows.get(m.selected)?.agy?.sessionId !== selected) void loadAgySessions();
    }
  }
}

async function configureAgyHooks(enable) {
  const m = terminalMonitor;
  if (m.agyInstalling || !m.agy?.install || m.agyError || m.agy.install.error) return;
  m.agyInstalling = true;
  m.agyRevision = (m.agyRevision || 0) + 1;
  updateTerminalCard();
  try {
    const install = await window.orca.plugin.request('panel.configureAgyHooks', { scope: terminalScope(), enable }, { timeoutMs: 10000 });
    if (install.error) throw new Error(install.error);
    m.agy = { install, sessions: enable ? m.agy.sessions : [] };
    m.agyAt = 0;
    m.agyError = '';
  } catch {
    m.agyError = tr('AGY 设置未完成，请检查当前项目、Hook 文件和写权限。', 'Check the active project, hook files and write access.');
  } finally {
    m.agyInstalling = false;
    if (m === terminalMonitor) updateTerminalCard();
  }
}

function terminalStatus(omp, term) {
  if (term?.connected === false) return 'offline';
  if (omp?.state === 'parked') return 'parked';
  if (term?.state === 'blocked' || term?.state === 'waiting') return term.state;
  const status = omp?.state || term?.state;
  if (status === 'running' || status === 'working') return 'running';
  if (status === 'error' || status === 'failed') return 'blocked';
  if (status === 'completed') return 'done';
  return status || '';
}

function terminalRows(m) {
  const sessions = m.bridge?.sessions || [];
  const roots = new Map();
  const agents = new Map();
  const rows = new Map();
  const top = [];
  function makeRow(omp, term, agy) {
    const session = omp || agy;
    const key = omp ? `omp:${omp.bridgeId}` : agy?.sessionId || JSON.stringify([term.terminalHandle, term.orcaSessionId]);
    const last = session?.messages.findLast(msg => msg.role === 'assistant' && (msg.text || msg.images?.length));
    const output = session?.messages.findLast(msg => msg.role !== 'user' && (msg.text || msg.images?.length));
    const agyFallback = !session && term.orcaSessionId && AGY_AGENT.test(term.agent);
    let observed;
    if (agyFallback) {
      observed = m.agyReplies.get(key);
      const text = term.lastAssistantMessage;
      const latest = observed?.at(-1)?.text;
      if (text && text !== m.rows.get(key)?.lastPreview && latest !== text && !(text.length === 420 && latest?.startsWith(text))) {
        observed = rememberAgyReplies(m, key, [{ text }]);
      }
    }
    const reply = session ? last?.text : observed?.at(-1)?.text || term.lastAssistantMessage;
    let preview = output || (reply ? { text: reply } : null);
    if (output?.role === 'toolResult' && last?.images?.length) {
      preview = { ...output, images: [output.images[0], last.images[0]] };
    }
    // Expanded Markdown replaces its SVG thumbnail. Only compare stable fields.
    const imageId = !output?.text && output?.images?.[0]?.id;
    const stamp = `${output?.timestamp || ''}:${imageId || ''}:${reply?.slice(0, 240) || ''}`;
    if (m.selected === key) m.unread.delete(key);
    else if ((reply || output?.images?.length) && m.seen.has(key) && m.seen.get(key) !== stamp) {
      m.unread.set(key, (m.unread.get(key) || 0) + 1);
    }
    if (reply || output?.images?.length || !m.seen.has(key)) m.seen.set(key, stamp);
    const status = terminalStatus(session, term);
    const attention = status === 'waiting' || status === 'blocked';
    return { key, term, omp, agy, agyFallback, observed, lastPreview: term?.lastAssistantMessage,
      reply, output: preview, status, attention, children: [],
      shell: !session && !term.agent && !term.orcaSessionId && !reply && !attention && status !== 'running' };
  }
  for (const s of sessions) {
    if (s.kind === 'main' && s.terminalHandle && s.state !== 'parked') {
      // A shared terminal handle is not proof of parentage.
      roots.set(s.terminalHandle, roots.has(s.terminalHandle) ? null : s);
    }
  }
  const agySessions = m.agy?.sessions || [];
  const agyRows = new Map();
  const agyRoots = new Map();
  for (const s of agySessions) {
    if (s.kind === 'main' && s.terminalHandle && !agyRoots.has(s.terminalHandle)) agyRoots.set(s.terminalHandle, s);
  }
  for (const term of state.workspaceTerminals) {
    const main = roots.get(term.terminalHandle);
    const agy = !roots.has(term.terminalHandle) && (!term.agent || AGY_AGENT.test(term.agent))
      ? agyRoots.get(term.terminalHandle) : null;
    const row = makeRow(main, term, agy);
    const old = agy && m.rows.get(m.selected);
    if (old?.agyFallback && old.term.terminalHandle === term.terminalHandle && old.term.orcaSessionId === term.orcaSessionId) {
      m.selected = row.key;
      m.conversation = null;
    }
    top.push(row);
    if (main) agents.set(main.bridgeId, row);
    if (agy) agyRows.set(agy.sessionId, row);
  }
  for (const s of agySessions) {
    if (!agyRows.has(s.sessionId)) agyRows.set(s.sessionId, makeRow(null, null, s));
  }
  for (const row of agyRows.values()) {
    if (row.term) continue;
    const parent = agyRows.get(row.agy.parentSessionId);
    if (parent && parent.agy.kind !== 'sub') parent.children.push(row);
    else top.push(row);
  }
  for (const s of sessions) if (!agents.has(s.bridgeId)) agents.set(s.bridgeId, makeRow(s, null));
  for (const row of agents.values()) {
    if (row.term) continue;
    const s = row.omp;
    const parent = s.kind === 'sub' && agents.get(s.parentBridgeId);
    if (parent && s.parentSessionId === parent.omp.sessionId && s.parentAgentId === parent.omp.agentId) {
      parent.children.push(row);
    } else top.push(row);
  }
  function priority(a, b) {
    if (m.selected) return (m.rows.get(a.key)?.order ?? Infinity) - (m.rows.get(b.key)?.order ?? Infinity);
    return Number(a.shell) - Number(b.shell) || Number(b.attention) - Number(a.attention);
  }
  function add(row, depth, parent) {
    if (rows.has(row.key)) return;
    row.order = rows.size;
    row.depth = depth;
    row.parent = parent;
    rows.set(row.key, row);
    row.pending = 0;
    row.childUnread = 0;
    row.quiet = 0;
    row.children.sort(priority);
    for (const child of row.children) {
      if (rows.has(child.key)) continue;
      add(child, depth + 1, row);
      row.pending += Number(child.attention) + child.pending;
      row.childUnread += (m.unread.get(child.key) || 0) + child.childUnread;
      child.quietLeaf = !child.children.length && ['done', 'parked', 'idle'].includes(child.status)
        && !m.unread.has(child.key) && !m.drafts.has(child.key) && !m.deliveries.has(child.key) && child.key !== m.selected;
      if (child.quietLeaf) row.quiet++;
    }
  }
  for (const row of top.sort(priority)) add(row, 0, null);
  for (const row of agents.values()) add(row, 0, null);
  for (const key of m.seen.keys()) {
    if (rows.has(key)) continue;
    m.seen.delete(key);
    m.unread.delete(key);
    m.drafts.delete(key);
    m.deliveries.delete(key);
    m.folded.delete(key);
    m.showQuiet.delete(key);
  }
  if (!rows.has(m.selected)) {
    m.selected = '';
    m.conversation = null;
  }
  m.rows = rows;
  return rows;
}

function visibleTerminalRows(m) {
  const visible = [];
  for (const row of m.rows.values()) {
    const p = row.parent;
    row.hidden = p && (p.hidden || m.folded.has(p.key) || (row.quietLeaf && p.quiet >= 3 && !m.showQuiet.has(p.key)));
    if (row.hidden) continue;
    if (p) p.lastChild = row;
    visible.push(row);
  }
  return visible;
}

function terminalTime(ts, relative = false) {
  const full = formatDisplayTime(ts);
  if (!full) return '';
  let label = full.slice(0, 10) === formatDisplayTime(Date.now()).slice(0, 10) ? full.slice(11, 16) : full.slice(5, 16);
  const elapsed = Date.now() - ts;
  if (relative && elapsed >= 0 && elapsed < 3600000) {
    const min = Math.floor(elapsed / 60000);
    label = min ? tr(`${min} 分钟前`, `${min}m ago`) : tr('刚刚', 'Just now');
  }
  return `<time data-tip="${escapeHtml(full)}">${escapeHtml(label)}</time>`;
}

const TERMINAL_GLYPHS = {
  omp: 'M4 7h16M9 7v7q0 4-4 4M15 7v8q0 4 5 2',
  planner: 'M12 3 20 7.5v9L12 21l-8-4.5v-9L12 3Zm0 0v9l8 4.5M12 12l-8 4.5',
  reviewer: 'M2 12Q12-2 22 12Q12 26 2 12Zm14 0a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  designer: 'm4 16 12-12 4 4-12 12-5 1 1-5Zm10-10 4 4',
  coder: 'm7 7-5 5 5 5m10-10 5 5-5 5m-3-14-4 18',
  agent: 'M12 3v5M5 8h14q2 0 2 2v8q0 2-2 2H5q-2 0-2-2v-8q0-2 2-2Zm4 5v2m6-2v2',
  shell: 'm4 6 6 6-6 6m9 0h7',
  branch: 'M5 4v12q0 3 3 3h11M5 6h14M5 12h14',
  focus: 'M7 17 18 6M8 6h10v10',
  reply: 'M9 5 3 11l6 6M3 11h10q8 0 8 8',
  refresh: 'M20 10a8 8 0 1 0-1 7m1-13v6h-6',
  blocked: 'M12 3 2 20h20L12 3Zm0 6v4m0 3v.5',
  waiting: 'M4 4h16v13H9l-5 4V4Zm8 3v4m0 3v.2',
  done: 'm5 12 4 4L19 6',
  parked: 'M8 6v12m8-12v12',
  offline: 'm4 4 16 16M6 14l-2 2 4 4 2-2m4-12 2-2 4 4-2 2',
};

function terminalIcon(name) {
  return `<svg class="term-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${TERMINAL_GLYPHS[name]}"/></svg>`;
}

function terminalIdentity(row) {
  if (row.shell) return 'shell';
  if (row.omp?.kind === 'main') return 'omp';
  if (row.agy) return 'agent';
  const name = row.omp ? `${row.omp.agentName} ${row.omp.agentId}` : row.term.agent || '';
  if (/review|audit|scout|inspect|审查/i.test(name)) return 'reviewer';
  if (/plan|architect|analyst|规划/i.test(name)) return 'planner';
  if (/design|设计/i.test(name)) return 'designer';
  if (/code|execut|develop|frontend|backend|实现/i.test(name)) return 'coder';
  return 'agent';
}

function terminalStatusLabel(status) {
  switch (status) {
    case 'running': return tr('运行中', 'Working');
    case 'blocked': return tr('已阻塞', 'Blocked');
    case 'waiting': return tr('待回复', 'Waiting');
    case 'idle': return tr('空闲', 'Idle');
    case 'done': return tr('已完成', 'Done');
    case 'parked': return tr('已暂停', 'Parked');
    case 'offline': return tr('已断开', 'Offline');
    default: return '';
  }
}

function terminalMetadata({ term, omp, agy, shell }) {
  const meta = omp ? [omp.kind === 'sub' ? tr('子代理', 'Subagent') : tr('OMP 主会话', 'OMP main'),
    omp.kind === 'sub' && omp.agentName !== omp.agentId && omp.agentId, omp.currentTool]
    : agy ? [agy.kind === 'sub' ? tr('AGY 子代理', 'AGY subagent') : agy.kind === 'main' ? tr('AGY 主会话', 'AGY main') : 'AGY', agy.currentTool]
    : [term.agent || 'Shell', !shell && shortLabel(term.orcaSessionId || term.terminalHandle, 16)];
  const info = escapeHtml(meta.filter(Boolean).join(' · '));
  return `<span data-tip="${info}">${info}</span>`;
}

function terminalSummary(row) {
  const { key, term, omp, agy, reply, status, shell } = row;
  const identity = terminalIdentity(row);
  const label = terminalStatusLabel(status);
  const title = term?.title || omp?.agentName || omp?.agentId || (agy ? `AGY · ${agy.sessionId.slice(4, 12)}` : term.terminalHandle);
  const unread = terminalMonitor.unread.get(key);
  const preview = !shell && terminalMonitor.selected !== key && (omp?.state === 'blocked'
    ? tr('上次请求失败，请在 OMP 终端查看详情。', 'Last request failed. Check the OMP terminal for details.')
    : richMessagePreview(reply || (!omp && !agy && term.preview) || ''));
  const draft = terminalMonitor.selected !== key && terminalMonitor.drafts.get(key);
  return `<span class="term-avatar is-${identity}">${terminalIcon(identity)}</span>
    <span class="term-heading"><span class="term-title" data-tip="${escapeHtml(title)}">${escapeHtml(title)}</span>
      ${unread ? `<span class="term-new" aria-label="${tr(`${unread} 条未读`, `${unread} new`)}">${unread}</span>` : ''}
      ${draft ? `<span class="term-draft-flag">${tr('草稿', 'Draft')}</span>` : ''}
      ${label ? `<span class="term-state">${TERMINAL_GLYPHS[status] ? terminalIcon(status) : ''}${label}</span>` : ''}
      ${SESSIONS_CHEVRON_SVG}</span>
    ${shell || (terminalMonitor.selected === key && terminalReadingSessionId(row)) ? '' : `<span class="term-meta">${terminalMetadata(row)}${terminalTime(omp?.updatedAt || agy?.updatedAt || term?.updatedAt, true)}</span>`}
    ${preview ? `<span class="term-preview clamp-2">${escapeHtml(preview)}</span>` : ''}`;
}

function terminalBranch(row) {
  if (!row.children.length) return '';
  const m = terminalMonitor;
  const folded = m.folded.has(row.key);
  const count = row.children.length;
  const badge = folded && row.pending ? tr(` · ${row.pending} 待处理`, ` · ${row.pending} need attention`) : '';
  const unread = folded && row.childUnread ? tr(` · ${row.childUnread} 未读`, ` · ${row.childUnread} new`) : '';
  return `<button class="term-branch" type="button" aria-expanded="${!folded}" data-term-branch>${terminalIcon('branch')}${tr(`${count} 个子代理`, `${count} subagent${count > 1 ? 's' : ''}`)}${badge}${unread}${SESSIONS_CHEVRON_SVG}</button>
    ${!folded && row.quiet >= 3 ? `<button class="term-branch" type="button" data-term-quiet aria-expanded="${m.showQuiet.has(row.key)}">${m.showQuiet.has(row.key) ? tr('收起非活跃', 'Hide inactive') : tr(`显示 ${row.quiet} 个非活跃`, `Show ${row.quiet} inactive`)}</button>` : ''}`;
}

function ompWritable(omp) {
  const m = terminalMonitor;
  return omp?.canSend && omp.state !== 'parked' && m.bridge?.install?.installed && !m.bridge.install.needsUpdate && !m.bridgeError;
}

function terminalComposer({ key, omp }) {
  if (!omp) return '';
  const target = [omp.agentName, omp.agentId !== omp.agentName && omp.agentId, shortLabel(omp.sessionId, 12)].filter(Boolean).join(' · ');
  const draft = terminalMonitor.drafts.get(key) || '';
  return `<div class="term-composer">
    <div class="term-input">
      <label for="term-draft" data-tip="${escapeHtml(target)}">${terminalIcon('reply')}<span>${tr('回复', 'To')} ${escapeHtml(target)}</span></label>
      <textarea id="term-draft" maxlength="4000" rows="2" placeholder="${tr('输入消息…', 'Message…')}">${escapeHtml(draft)}</textarea>
      <button type="button" class="btn sm primary" data-term-send data-tip="Ctrl / ⌘ + Enter" disabled>${tr('发送', 'Send')}</button>
    </div>
    <span role="status" class="muted"></span>
  </div>`;
}

function agyFamily(row) {
  const root = row.parent || row;
  if (!row.agy || !root.children.length) return '';
  const buttons = [root, ...root.children].map(member => {
    const label = member === root ? tr('主会话', 'Main') : tr('子代理', 'Subagent') + ' ' + member.agy.sessionId.slice(4, 12);
    return `<button type="button" class="term-branch" data-agy-target="${escapeHtml(member.key)}" aria-pressed="${member === row}">${member === root ? '' : terminalIcon('branch')}${escapeHtml(label)} · ${terminalStatusLabel(member.status)}</button>`;
  });
  return `<nav aria-label="${tr('AGY 会话树', 'AGY session tree')}">${buttons.join('')}</nav>`;
}

function terminalDetail(row) {
  return `<div class="term-detail">
    ${terminalReadingSessionId(row) ? `<div class="term-reading" role="group">
      <div class="term-reading-line">
        <span class="term-meta">${terminalMetadata(row)}</span>
        <div class="term-reading-actions">
          <span class="term-activity-time"></span>
          ${row.omp ? '<button type="button" class="btn sm" data-term-show-thinking aria-pressed="true"></button>' : ''}
          <button type="button" class="btn sm term-language" data-term-auto-translate role="switch" aria-checked="false"><span>${tr('原文', 'Original')}</span><span>${tr('译文', 'Translation')}</span></button>
        </div>
      </div>
      ${row.agy ? '<div class="term-agy-family"></div>' : ''}
      <span class="term-reading-status" role="status" data-term-reading-status></span>
    </div>` : ''}
    <div class="term-log" tabindex="0" aria-label="${tr('最近消息', 'Recent messages')}"><div class="term-history"></div></div>
    <button class="term-latest btn sm" type="button" data-term-latest hidden>${tr('查看最新消息', 'Show latest messages')}</button>
    <div class="term-note muted"></div>${terminalComposer(row)}</div>`;
}

function releaseTerminalLog(m) {
  stopTerminalReading();
  m.log?._observer?.disconnect();
  m.log = null;
}

function sameTerminalMessage(a, b) {
  if (a === b) return true;
  if (!a || !b || a.role !== b.role || a.text !== b.text || a.timestamp !== b.timestamp || a.richId !== b.richId ||
    a.truncated !== b.truncated || a.richTruncated !== b.richTruncated || a.images?.length !== b.images?.length) return false;
  return !a.images || a.images.every((image, i) => image.id === b.images[i].id && image.src === b.images[i].src);
}

function renderTerminalMessage(message, options) {
  const original = message.richId ? richMessagePreview(message.text) : message.text;
  return `<div class="term-byline"></div><div class="term-thoughts" hidden></div>
    <div class="term-content" ${original || message.images?.length || message.richId || message.truncated ? '' : 'hidden'}>
      <div class="term-original">${renderRichMessage({ text: original }, options)}</div>
      ${renderMessageImages(message.images, { compact: true, ...options })}
      ${message.richId ? '<button class="term-more btn sm" type="button" data-term-more></button>' : ''}
      <span class="term-truncated muted" hidden></span>
    </div>`;
}

function terminalFullText(view, richId, options) {
  return requestTerminalFullText(view, richId, async signal => {
    const asset = await readRichAsset({ kind: 'omp', target: options.target, id: richId }, options.scope, false, signal);
    if (asset.mime !== 'text/markdown') return { status: 'failed' };
    const bytes = Uint8Array.from(atob(asset.data), c => c.charCodeAt(0));
    return { status: 'ready', text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
  });
}

function setTerminalPartHidden(node, hidden) {
  if (node.hidden !== hidden) node.hidden = hidden;
}

// Each OMP turn may contribute several visible blocks. Join only adjacent
// thoughts, never across a reply, image, tool result or user message.
function groupTerminalThoughts(messages) {
  const result = [];
  let group = null;
  for (const msg of messages) {
    if (msg.role !== 'assistant' || !msg.thinking?.length) {
      group = null;
      result.push(msg);
      continue;
    }
    if (!group) {
      group = { ...msg, thinking: [], thoughtStamp: msg.timestamp, truncatedThoughts: new Set() };
      result.push(group);
    } else if (msg.text || msg.images?.length || msg.richId || msg.truncated) {
      const { thinking, thinkingTruncated, truncatedThoughts, thoughtStamp } = group;
      Object.assign(group, msg, { thinking, thinkingTruncated, truncatedThoughts, thoughtStamp });
    }
    group.thinking.push(...msg.thinking);
    if (msg.thinkingTruncated) {
      group.thinkingTruncated = true;
      group.truncatedThoughts.add(group.thinking.length - 1);
    }
    if (msg.text || msg.images?.length || msg.richId || msg.truncated) group = null;
  }
  return result;
}

// OMP can emit adjacent bold progress labels with or without line breaks.
// Keep prose containing inline emphasis and structured Markdown in normal flow.
function isTerminalStepGroup(markdown) {
  if (!markdown?.classList.contains('md-view') || !markdown.childElementCount) return false;
  for (const paragraph of markdown.children) {
    if (paragraph.localName !== 'p') return false;
    for (const node of paragraph.childNodes) {
      if (node.nodeType === Node.TEXT_NODE) {
        if (node.data.trim()) return false;
      } else if (node.localName !== 'strong' && node.localName !== 'br') return false;
    }
  }
  return true;
}

function terminalThoughtPreviewText(nodes) {
  let text = '';
  for (const node of nodes) text += node.data;
  return text.replace(/\s+/g, ' ').trim();
}

// Keep references to the last readable line so translations can replace its text in place.
function terminalThoughtPreviewSource(markdown, isSteps) {
  if (!markdown) return null;
  const candidates = markdown.querySelectorAll(isSteps ? ':scope > p > strong'
    : ':scope > :is(p, blockquote, h1, h2, h3, h4, h5, h6), :scope > :is(ul, ol) > li');
  for (let i = candidates.length - 1; i >= 0; i--) {
    const walker = document.createTreeWalker(candidates[i], NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, node => {
      if (node.nodeType === Node.TEXT_NODE || node.localName === 'br') return NodeFilter.FILTER_ACCEPT;
      return node.localName === 'evolve-rich-image' || node.localName === 'svg'
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
    });
    let line = [], last = [];
    for (let node; (node = walker.nextNode());) {
      if (node.nodeType === Node.TEXT_NODE) line.push(node);
      else {
        if (line.some(text => text.data.trim())) last = line;
        line = [];
      }
    }
    if (line.some(text => text.data.trim())) last = line;
    if (last.length) return { nodes: last, source: terminalThoughtPreviewText(last) };
  }
  return null;
}

function updateTerminalThoughtPreview(block, isLatest) {
  const text = block.firstElementChild.lastElementChild.firstElementChild;
  if (block.open) {
    text._animation?.cancel();
    text._animation = null;
    return;
  }
  let part = block.lastElementChild.lastElementChild;
  while (part && !part._preview) part = part.previousElementSibling;
  const preview = part?._preview;
  const source = preview?.source || '';
  const value = preview ? terminalThoughtPreviewText(preview.nodes) : '';
  if (text.textContent !== value) text.textContent = value;
  if (text._source === source) return;
  text._source = source;
  text._animation?.cancel();
  text._animation = isLatest && value && !document.hidden && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ? text.animate([{ transform: 'translateX(100%)' }, { transform: 'translateX(0)' }],
      { duration: 620, easing: 'cubic-bezier(.2, .65, .35, 1)' })
    : null;
}

function updateTerminalThoughts(item, options, prefs, view, stats, isLatest) {
  const thoughts = item.querySelector('.term-thoughts');
  const message = item._message;
  const blocks = prefs.showThinking && item._thinkingAllowed ? message.thinking : undefined;
  setTerminalPartHidden(thoughts, !blocks?.length);
  if (thoughts.hidden) {
    if (thoughts.firstElementChild) thoughts.replaceChildren();
    return;
  }
  let block = thoughts.firstElementChild;
  if (!block) {
    block = document.createElement('details');
    block.dataset.termThinkingBlock = '';
    block.innerHTML = '<summary><span class="term-thought-label"></span><span class="term-thought-preview" aria-hidden="true"><span class="term-thought-preview-text"></span></span></summary><div class="term-thought-parts"></div>';
    thoughts.append(block);
  }
  if (block._key !== item._thoughtKey) {
    block._key = item._thoughtKey;
    block.open = prefs.opened.has(block._key);
  }
  const labelNode = block.firstElementChild.firstElementChild;
  const count = blocks.length > 1 ? tr(` · ${blocks.length} 段`, ` · ${blocks.length} parts`) : '';
  const label = tr('思考', 'Thinking') + count + (message.thinkingTruncated ? tr('（已截断）', ' (truncated)') : '');
  if (labelNode.textContent !== label) labelNode.textContent = label;
  const parts = block.lastElementChild;
  for (let i = 0; i < blocks.length; i++) {
    let part = parts.children[i];
    if (!part) {
      part = document.createElement('div');
      part.className = 'term-thought-original';
      parts.append(part);
    }
    if (part._source !== blocks[i]) {
      part._source = blocks[i];
      part._runs = null;
      part.innerHTML = renderRichMessage({ text: blocks[i] }, options);
      const markdown = part.firstElementChild;
      const isSteps = isTerminalStepGroup(markdown);
      part.classList.toggle('is-steps', isSteps);
      part._preview = terminalThoughtPreviewSource(markdown, isSteps);
    }
    updateTerminalProse(part, message.truncatedThoughts.has(i) ? null : view, 'thinking', stats);
  }
  while (parts.children.length > blocks.length) parts.lastElementChild.remove();
  updateTerminalThoughtPreview(block, isLatest);
}

function updateTerminalMessage(item, options, prefs, view, stats, isLatest) {
  const msg = item._message;
  const byline = item.firstElementChild;
  const hasBody = Boolean(msg.text || msg.images?.length || msg.richId || msg.truncated);
  setTerminalPartHidden(byline, !hasBody);
  if (hasBody && byline._lang !== state.lang) {
    byline._lang = state.lang;
    const label = msg.role === 'user' ? tr('你', 'You') : msg.role === 'toolResult' ? tr('工具', 'Tool') : 'AI';
    const time = formatDisplayTime(msg.timestamp);
    byline.innerHTML = `<span>${label}</span>${time ? `<time data-tip="${escapeHtml(time)}">${escapeHtml(time.slice(11, 16))}</time>` : ''}`;
  }
  const button = item.querySelector('[data-term-more]');
  const eligible = view && prefs.autoTranslate && item._transcript && msg.role === 'assistant' &&
    !msg.richTruncated && (!msg.truncated || msg.richId);
  const full = msg.richId && item._fullText === undefined && view && (item._showFull || (eligible && !view.noModel))
    ? terminalFullText(view, msg.richId, options) : null;
  const original = item.querySelector('.term-original');
  if (button) {
    if (full?.status === 'ready') {
      item._fullText = full.text;
      original._runs = null;
      original.innerHTML = renderRichMessage({ text: full.text }, options);
      if (document.activeElement === button) item.closest('.term-log').focus({ preventScroll: true });
    }
    setTerminalPartHidden(button, item._fullText !== undefined);
    const loading = item._showFull && full?.status === 'pending';
    if (loading && !button.hasAttribute('aria-disabled')) button.setAttribute('aria-disabled', 'true');
    else if (!loading && button.hasAttribute('aria-disabled')) button.removeAttribute('aria-disabled');
    const label = loading ? tr('正在读取…', 'Loading…') : item._showFull && full?.status === 'failed'
      ? tr('读取失败，重试', 'Could not load. Retry') : tr('展开完整内容', 'View full content');
    if (button.textContent !== label) button.textContent = label;
  }
  const truncated = item.querySelector('.term-truncated');
  setTerminalPartHidden(truncated, !msg.richTruncated && (!msg.truncated || Boolean(msg.richId)));
  const truncatedLabel = tr('内容已截断', 'Truncated');
  if (truncated.textContent !== truncatedLabel) truncated.textContent = truncatedLabel;
  if (eligible && full?.status === 'pending') stats.pending = true;
  if (eligible && full?.status === 'failed') stats.failed = true;
  const complete = !msg.richId || item._fullText !== undefined;
  updateTerminalProse(original, eligible && complete ? view : null, 'body', stats);
  updateTerminalThoughts(item, options, prefs, prefs.autoTranslate ? view : null, stats, isLatest);
  setTerminalPartHidden(item, !hasBody && item.querySelector('.term-thoughts').hidden);
}

function updateTerminalReadingBar(log, prefs, stats) {
  const toolbar = log.previousElementSibling;
  if (!toolbar?.classList.contains('term-reading')) return;
  const label = tr('会话阅读选项', 'Session reading options');
  if (toolbar.getAttribute('aria-label') !== label) toolbar.setAttribute('aria-label', label);
  const translate = toolbar.querySelector('[data-term-auto-translate]');
  const thinking = toolbar.querySelector('[data-term-show-thinking]');
  if (translate) {
    const tip = tr('译文会将 AI 正文与可见思考（含折叠段落）分批发送到配置的外部模型。切回原文停止。',
      'Translation sends replies and visible thinking, including collapsed sections, to the configured external model. Switch to Original to stop.');
    if (translate.dataset.tip !== tip) {
      translate.dataset.tip = tip;
      translate.setAttribute('aria-label', tr('显示译文', 'Show translation'));
    }
    if (translate.getAttribute('aria-checked') !== String(prefs.autoTranslate)) translate.setAttribute('aria-checked', String(prefs.autoTranslate));
  }
  if (thinking) {
    const label = tr('显示思考', 'Show thinking');
    if (thinking.textContent !== label) {
      thinking.textContent = label;
      thinking.dataset.tip = tr('隐藏后不再翻译思考。', 'Hidden thinking is excluded from translation.');
    }
    if (thinking.getAttribute('aria-pressed') !== String(prefs.showThinking)) thinking.setAttribute('aria-pressed', String(prefs.showThinking));
  }
  const status = toolbar.querySelector('[data-term-reading-status]');
  const statusLabel = !prefs.autoTranslate ? '' : stats.notConfigured
    ? tr('未配置翻译模型。请前往「配置 → 外部模型配置」。', 'Model not configured. Set it in Settings → Extraction Model.')
    : stats.pending ? tr('正在翻译…', 'Translating…')
    : stats.failed ? tr('部分内容保留原文。切回原文再选译文可重试。', 'Some text is unchanged. Switch to Original and back to retry.') : '';
  status.classList.toggle('term-warning', Boolean(statusLabel && (stats.notConfigured || stats.failed && !stats.pending)));
  if (status.textContent !== statusLabel) status.textContent = statusLabel;
}

function bindTerminalLog(log) {
  const m = terminalMonitor;
  releaseTerminalLog(m);
  m.log = log;
  const history = log.firstElementChild;
  const follow = () => {
    if (log._pinned && log.isConnected) log.scrollTop = log.scrollHeight;
  };
  if (typeof ResizeObserver !== 'undefined') {
    log._observer = new ResizeObserver(follow);
    log._observer.observe(history);
    log._observer.observe(log);
  }
  if (!log._bound) {
    log._pinned = true;
    log._bound = true;
    log.addEventListener('scroll', () => {
      log._pinned = log.scrollHeight - log.scrollTop - log.clientHeight <= 8;
      if (log._pinned && !log.nextElementSibling.hidden && terminalMonitor.log === log) updateTerminalCard();
    });
  }
}

function updateTerminalLog(log, row) {
  const m = terminalMonitor;
  if (m.log !== log && terminalViewVisible()) bindTerminalLog(log);
  const history = log.firstElementChild;
  const latest = log.nextElementSibling;
  const note = latest.nextElementSibling;
  const conversation = m.conversation;
  const ompTranscript = Boolean(row.omp && m.bridgeSelected === row.omp.bridgeId);
  const transcript = row.omp ? ompTranscript : row.agy ? m.agySelected === row.agy.sessionId : Boolean(conversation?.entries?.length);
  const messages = ompTranscript ? groupTerminalThoughts(row.omp.messages) : row.omp ? row.omp.messages : row.agy ? row.agy.messages
    : row.observed || (transcript ? conversation.entries : row.reply ? [{ role: 'assistant', text: row.reply }] : []);
  const options = { scope: panelMediaScope(), target: row.omp && ompTarget(row.omp) };
  const sessionId = terminalReadingSessionId(row);
  const reading = sessionId && terminalViewVisible() && log.isConnected ? beginTerminalReading(log, row,
    () => m === terminalMonitor && m.log === log && log.isConnected && terminalViewVisible() &&
      m.selected === row.key && terminalReadingSessionId(m.rows.get(m.selected) || {}) === sessionId,
    () => updateTerminalLog(log, m.rows.get(row.key))) : null;
  const prefs = sessionId ? terminalReadingPrefs(row) : { autoTranslate: false, showThinking: false };
  const stats = { notConfigured: reading?.noModel };
  const sameSlice = messages.length === history.children.length &&
    messages.every((msg, i) => sameTerminalMessage(msg, history.children[i]._message));
  const takeSnapshot = log._pinned || log.hidden || !history.children.length;
  setTerminalPartHidden(latest, sameSlice || takeSnapshot);
  if (sameSlice || takeSnapshot) {
    const existing = sameSlice ? null : Array.from(history.children);
    const occurrences = new Map();
    let before = history.firstElementChild;
    for (const msg of messages) {
      let item = before;
      if (existing) {
        const index = existing.findIndex(el => sameTerminalMessage(el._message, msg));
        if (index >= 0) item = existing.splice(index, 1)[0];
        else {
          item = document.createElement('div');
          item.className = `term-message${msg.role === 'user' ? ' is-user' : ''}`;
          item.innerHTML = renderTerminalMessage(msg, options);
        }
        if (item !== before) history.insertBefore(item, before);
      }
      item._message = msg;
      item._transcript = transcript;
      item._thinkingAllowed = ompTranscript && msg.role === 'assistant';
      if (item._thinkingAllowed && msg.thinking?.length) {
        const key = JSON.stringify([msg.thoughtStamp ?? null, msg.thoughtStamp == null ? msg.thinking[0] : '']);
        const index = occurrences.get(key) || 0;
        occurrences.set(key, index + 1);
        item._thoughtKey = `${key}:${index}`;
      }
      before = item.nextElementSibling;
    }
    if (existing) for (const item of existing) item.remove();
  }
  // Preserve the latest full body behavior without treating thinking-only entries as replies.
  if (takeSnapshot) {
    for (let item = history.lastElementChild; item; item = item.previousElementSibling) {
      const msg = item._message;
      if (!msg.text && !msg.images?.length && !msg.richId) continue;
      if (msg.richId && item._showFull === undefined) item._showFull = true;
      break;
    }
  }
  let latestThought = prefs.showThinking ? history.lastElementChild : null;
  while (latestThought && !(latestThought._thinkingAllowed && latestThought._message.thinking?.length)) {
    latestThought = latestThought.previousElementSibling;
  }
  let visible = false;
  for (const item of history.children) {
    updateTerminalMessage(item, options, prefs, reading, stats, item === latestThought);
    visible ||= !item.hidden;
  }
  setTerminalPartHidden(log, !visible);
  if (!visible) {
    setTerminalPartHidden(latest, true);
    log._pinned = true;
  }
  const ariaLabel = tr('最近消息', 'Recent messages');
  if (log.getAttribute('aria-label') !== ariaLabel) log.setAttribute('aria-label', ariaLabel);
  const hint = row.shell ? row.term.preview || tr('此终端没有 Agent 记录。', 'No agent history in this terminal.')
    : row.agy ? (visible ? tr('AGY 只读 · 请在终端回复。', 'AGY is read-only. Reply in the terminal.') : tr('AGY 暂无可读消息。', 'No AGY messages available yet.'))
    : row.omp?.state === 'blocked' ? tr('上次请求失败，请在 OMP 终端查看详情。', 'Last request failed. Check the OMP terminal for details.')
    : row.agyFallback && !conversation?.entries?.length ? (m.agy?.install?.needsUpdate
      ? tr('请收起会话，更新 AGY 项目监控后重启 AGY。', 'Collapse this session, update the project monitor and restart AGY.')
      : m.agy?.install?.installed
        ? tr('等待 AGY Hook 连接。请在项目根目录重启 AGY，用 /hooks 检查监控。', 'Waiting for the AGY hook. Restart AGY in the project root and check /hooks.')
        : tr('仅显示面板已收到的回复。启用 AGY 只读监控可查看最近对话和子代理。', 'Only observed replies are shown. Enable AGY monitoring for recent messages and subagents.'))
    : conversation?.loading ? tr('正在读取最近消息…', 'Loading recent messages…')
    : conversation?.failed === 'agent_no_transcript' ? (row.reply
      ? tr('Orca 仅提供最近一条回复。可跳到终端查看完整对话。', 'Orca only provides the last reply. Focus the terminal for the full conversation.')
      : tr('Orca 未提供此会话的对话记录。请跳到终端查看消息。', 'Orca has no transcript for this session. Focus the terminal to read messages.'))
    : conversation?.failed === 'transcript_timeout' ? tr('Orca 读取对话超时。请刷新重试。', 'Orca timed out reading the transcript. Refresh to retry.')
    : conversation?.failed === 'session_changed' ? tr('会话已变更，请刷新终端列表。', 'Session changed. Refresh the terminal list.')
    : conversation?.failed ? tr('暂时无法读取对话，请刷新或跳到终端查看。', 'Could not read the transcript. Refresh or focus the terminal.')
    : !visible ? tr('暂无消息', 'No messages yet') : '';
  if (note.textContent !== hint) note.textContent = hint;
  updateTerminalReadingBar(log, prefs, stats);
  if (reading) finishTerminalReadingUpdate(reading);
  if (!sameSlice && takeSnapshot && log._pinned) log.scrollTop = log.scrollHeight;
}

function terminalActions(row) {
  const focus = tr('跳终端', 'Focus terminal');
  const reply = tr('回复', 'Reply');
  let owner = row;
  while (owner.parent && !owner.term) owner = owner.parent;
  const handle = owner.term?.terminalHandle;
  return `${handle && (row.term || row.attention) ? `<button class="term-action" type="button" data-focus-terminal="${escapeHtml(handle)}" aria-label="${focus}" data-tip="${focus}">${terminalIcon('focus')}</button>` : ''}
    ${ompWritable(row.omp) ? `<button class="term-action" type="button" data-term-reply aria-label="${reply}" data-tip="${reply}">${terminalIcon('reply')}${row.attention ? `<span>${reply}</span>` : ''}</button>` : ''}`;
}

function terminalEntry(row) {
  const expanded = terminalMonitor.selected === row.key;
  return `<div class="term-entry" data-key="${escapeHtml(row.key)}">
    <div class="term-line"><button type="button" class="term-toggle" aria-expanded="${expanded}">${terminalSummary(row)}</button><div class="term-actions">${terminalActions(row)}</div></div>
    <div class="term-thumbs"></div><div class="term-branches">${terminalBranch(row)}</div></div>`;
}

function terminalSetup(m) {
  const install = m.bridge?.install;
  const ready = install?.installed && !install.needsUpdate;
  const live = m.bridge?.sessions.some(s => s.state !== 'parked');
  const summary = !m.bridge ? tr('连接设置', 'Connection settings') : !m.bridge.supported ? tr('远程工作区 · 只读', 'Remote workspace · Read only')
    : install?.needsUpdate ? tr('OMP · 有更新', 'OMP · Update available') : !ready ? tr('启用 OMP 子代理', 'Enable OMP subagents')
    : live ? tr('OMP 已连接', 'OMP connected') : tr('OMP · 等待连接', 'OMP · Waiting for connection');
  const button = install?.needsUpdate ? tr('更新扩展', 'Update extension') : tr('安装到当前项目', 'Install in this project');
  return `<summary>${summary}</summary>
    ${m.bridge?.supported ? `<p>${tr('项目扩展', 'Project extension')} <code>.omp/extensions/evolve-studio-bridge.js</code></p>
    ${install?.needsUpdate ? `<p>${tr('更新后请重启 OMP，才能显示子代理和图片。', 'Restart OMP after updating to see subagents and images.')}</p>` : ''}
    <p>${tr('本机用户目录会暂存最近 8 条消息的摘要、图片和富文本。发送会使用目标会话的模型。', 'Previews, images and rich text from up to 8 recent messages are cached in your local user directory. Sending uses the selected session’s model.')}</p>
    <p>${tr('在项目根目录重新启动 OMP，去掉启动参数 <code>--no-extensions</code>。用 <code>/extensions</code> 启用 evolve-studio-bridge，再用 <code>/evolve-bridge</code> 检查连接。', 'Restart OMP in the project root without <code>--no-extensions</code>. Enable evolve-studio-bridge in <code>/extensions</code>, then check the connection with <code>/evolve-bridge</code>.')}</p>
    ${!ready && !install?.error ? `<button type="button" class="btn sm" data-install-omp ${m.installing ? 'disabled' : ''}>${m.installing ? tr('安装中…', 'Installing…') : button}</button>` : ''}`
    : m.bridge ? `<p>${tr('OMP 子代理需要在本机工作区启用。', 'Enable OMP subagents in a local workspace.')}</p>` : ''}
    <p>${tr('通用 CLI 需要 Orca 允许读取 Agent 状态并支持对话记录。若缺少消息，请更新 Orca，启用对应 CLI 的 Agent 集成并保留会话记录。', 'For other CLIs, allow agent read access in Orca. If messages are missing, update Orca, enable the CLI integration and keep local transcripts.')}</p>`;
}

function agySetup(m) {
  const install = m.agy?.install;
  if (!install && m.agy && !m.agyError && m.bridge?.supported === false) {
    return `<summary>${tr('AGY · 仅限本机工作区', 'AGY · Local workspaces only')}</summary>
      <p>${tr('请切换到本机项目以配置 AGY 监控。', 'Switch to a local project to configure AGY monitoring.')}</p>`;
  }
  if (m.agyError || !install || install.error) {
    let label = tr('AGY · 检查状态', 'AGY · Check status');
    let message = tr('请检查当前工作区的 AGY 设置。', 'Check AGY settings for this workspace.');
    if (m.agyPending) {
      label = tr('AGY · 正在检查', 'AGY · Checking');
      message = tr('正在读取项目 Hook 设置…', 'Reading project hook settings…');
    } else if (m.agyError) {
      label = tr('AGY · 设置不可用', 'AGY · Settings unavailable');
      message = m.agyError;
    } else if (install?.error) {
      label = tr('AGY · 配置检查失败', 'AGY · Configuration check failed');
      message = install.error === 'conflict'
        ? tr('同名 Hook 或脚本已存在，未覆盖原文件。请检查 .agents/hooks.json 和 .agents/evolve-studio-agy.cjs。', 'A hook or script conflicts with existing content. Nothing was overwritten. Check .agents/hooks.json and .agents/evolve-studio-agy.cjs.')
        : tr('无法检查项目 Hook。请检查 .agents/hooks.json 格式和项目权限。', 'Cannot check project hooks. Check .agents/hooks.json and project permissions.');
    }
    return `<summary>${label}</summary>
      <p role="status" class="${!m.agyPending && (m.agyError || install?.error) ? 'term-warning' : ''}">${message}</p>
      <button type="button" class="btn sm" data-agy-refresh ${m.agyPending ? 'disabled' : ''}>${m.agyPending ? tr('检查中…', 'Checking…') : tr('重试检查', 'Retry check')}</button>`;
  }
  const label = install.needsUpdate ? tr('AGY · 监控有更新', 'AGY · Update available')
    : !install.installed ? tr('启用 AGY 只读监控', 'Enable AGY monitoring')
    : m.agy.sessions?.length ? tr('AGY · 只读监控已启用', 'AGY · Read-only monitoring enabled') : tr('AGY · 等待连接', 'AGY · Waiting for connection');
  return `<summary>${label}</summary>
    <p>${tr('在项目 .agents/hooks.json 中配置监控，重启 AGY 后生效。需安装 Node.js。仅缓存最近 8 条文字消息到本机 ~/.evolve/orca-agy/，不含思考和工具输出。', 'Configure .agents/hooks.json and restart AGY. Requires Node.js. Up to 8 recent text messages are cached in ~/.evolve/orca-agy/ without thinking or tool output.')}</p>
    ${install.needsUpdate ? `<button type="button" class="btn sm" data-agy-hooks="true" ${m.agyInstalling ? 'disabled' : ''}>${tr('更新项目监控', 'Update project monitor')}</button>` : ''}
    ${install.installed || !install.needsUpdate ? `<button type="button" class="btn sm" data-agy-hooks="${!install.installed}" ${m.agyInstalling ? 'disabled' : ''}>${install.installed ? tr('卸载项目监控', 'Remove project monitor') : tr('安装到当前项目', 'Install in this project')}</button>` : ''}`;
}

function renderTerminalCard() {
  const m = terminalMonitor;
  terminalRows(m);
  const refresh = tr('刷新终端', 'Refresh terminals');
  return `<section class="card" id="terminal-monitor">
    <div class="card-head"><span class="card-title">${tr('工作区终端', 'Workspace terminals')}</span>
      <div class="term-counts"></div>
      <button class="term-action" type="button" id="btn-term-refresh" aria-label="${refresh}" data-tip="${refresh}">${terminalIcon('refresh')}</button></div>
    <details class="term-setup muted">${terminalSetup(m)}</details>
    <details class="term-setup term-agy muted">${agySetup(m)}</details>
    <div class="term-feedback" role="status"></div>
    <div id="term-rows">${visibleTerminalRows(m).map(terminalEntry).join('')}</div>
    <div class="term-empty muted" hidden></div></section>`;
}

function updateTerminalComposer(node, row) {
  const m = terminalMonitor;
  const delivery = m.deliveries.get(row.key);
  const writable = ompWritable(row.omp);
  const composer = node.querySelector('.term-composer');
  const field = composer.querySelector('textarea');
  const send = composer.querySelector('[data-term-send]');
  const hint = composer.querySelector('[role="status"]');
  field.readOnly = !writable || Boolean(delivery?.busy);
  field.closest('.term-input').hidden = !writable && !field.value;
  send.disabled = field.readOnly || !field.value.trim();
  let message = delivery?.message || '';
  if (!writable && !delivery?.busy) message = row.omp.state === 'parked'
    ? tr('会话已暂停，请先在 OMP 的 Agent Hub 恢复。', 'Resume this session in OMP Agent Hub to reply.')
    : row.omp.state === 'waiting' ? tr('请在 OMP 终端中完成当前交互。', 'Complete the current prompt in the OMP terminal.')
    : tr('当前只读。请检查扩展设置及 OMP 版本。', 'Read only. Check extension settings and the OMP version.');
  hint.classList.toggle('term-warning', Boolean(delivery?.warning));
  if (hint.textContent !== message) hint.textContent = message;
}

function patchTerminalPart(el, markup) {
  if (el._markup === markup) return;
  el.innerHTML = markup;
  el._markup = markup;
}

function terminalCounts(rows) {
  let active = 0, attention = 0;
  for (const row of rows.values()) {
    if (row.attention) attention++;
    else if (row.status === 'running') active++;
  }
  return `${attention ? `<span class="term-pending">${tr(`${attention} 待处理`, `${attention} pending`)}</span>` : ''}
    ${active ? `<span>${tr(`${active} 运行中`, `${active} active`)}</span>` : ''}`;
}

// Patch keyed rows in place. In particular, never recreate an active textarea during a poll.
function updateTerminalCard() {
  if (state.tab !== 'sessions') return;
  const m = terminalMonitor;
  const card = $('terminal-monitor');
  const rows = card && state.sessionTier === 'terminals' ? terminalRows(m) : null;
  const chip = $('terminal-tier');
  if (chip && state.workspaceTerminalsLoaded) {
    const label = `${tr('终端', 'Terminals')} (${rows?.size ?? state.workspaceTerminals.length})`;
    if (chip.textContent !== label) chip.textContent = label;
  }
  if (!rows) return;
  const refresh = $('btn-term-refresh');
  refresh.disabled = state.workspaceTerminalsLoading || m.installing;
  patchTerminalPart(card.querySelector('.term-counts'), terminalCounts(rows));
  const settings = card.querySelector('.term-setup');
  const setup = terminalSetup(m);
  if (settings._markup !== setup) {
    settings.innerHTML = setup;
    settings._markup = setup;
  }
  const agySettings = card.querySelector('.term-agy');
  if ((m.agyError || m.agy?.install?.error) && !m.agyErrorShown) {
    agySettings.open = true;
    m.agyErrorShown = true;
  } else if (!m.agyError && !m.agy?.install?.error) {
    m.agyErrorShown = false;
  }
  patchTerminalPart(agySettings, agySetup(m));
  const feedback = card.querySelector('.term-feedback');
  const hint = [m.focusError, m.installError, m.bridgeError, m.bridge?.install?.error, state.workspaceTerminalsError,
    m.agentListUnavailable && tr('Agent 列表不可用，请检查 Orca 版本和读取权限。', 'Agent list unavailable. Check your Orca version and read access.'),
    m.waitingForRestart && tr('扩展已安装。请从项目根目录重新启动 OMP。', 'Installed. Restart OMP from the project root.')].filter(Boolean).join(' ');
  if (feedback.textContent !== hint) feedback.textContent = hint;
  const empty = card.querySelector('.term-empty');
  empty.hidden = rows.size > 0;
  if (!rows.size) empty.textContent = !state.workspaceTerminalsLoaded ? tr('正在读取终端…', 'Loading terminals…')
    : tr('在当前工作区启动终端或 OMP，再点刷新。', 'Open a terminal or OMP in this workspace, then refresh.');
  const list = $('term-rows');
  const body = card.parentElement;
  const focused = Boolean(m.selected);
  const wasFocused = card.classList.contains('is-reading');
  if (focused && !wasFocused) {
    if (m.listScroll === undefined) m.listScroll = body.scrollTop;
    body.scrollTop = 0;
  }
  card.classList.toggle('is-reading', focused);
  const visible = focused ? [rows.get(m.selected)] : visibleTerminalRows(m);
  const byKey = new Map();
  if (m.log && (!terminalViewVisible() || m.log.closest('.term-entry')?.dataset.key !== m.selected ||
    rows.get(m.selected)?.hidden)) releaseTerminalLog(m);
  for (const el of Array.from(list.children)) {
    const row = rows.get(el.dataset.key);
    if (row && !row.hidden && (!focused || m.selected === row.key)) byKey.set(row.key, el);
    else el.remove();
  }
  let before = list.firstElementChild;
  for (const row of visible) {
    let el = byKey.get(row.key);
    if (!el) {
      const template = document.createElement('template');
      template.innerHTML = terminalEntry(row);
      el = template.content.firstElementChild;
    }
    if (el !== before) {
      if (list.moveBefore && el.isConnected) list.moveBefore(el, before);
      else list.insertBefore(el, before);
    }
    before = el.nextElementSibling;
    const expanded = m.selected === row.key;
    el.classList.toggle('expanded', expanded);
    const depth = String(Math.min(row.depth, 3));
    if (el.dataset.depth !== depth) el.dataset.depth = depth;
    el.classList.toggle('is-shell', row.shell);
    el.classList.toggle('is-last', row.parent?.lastChild === row);
    if (el.dataset.state !== row.status) el.dataset.state = row.status;
    const toggle = el.querySelector('.term-toggle');
    patchTerminalPart(toggle, terminalSummary(row));
    if (toggle.getAttribute('aria-expanded') !== String(expanded)) toggle.setAttribute('aria-expanded', String(expanded));
    patchTerminalPart(el.querySelector('.term-actions'), terminalActions(row));
    patchTerminalPart(el.querySelector('.term-branches'), terminalBranch(row));
    const thumbs = el.querySelector('.term-thumbs');
    const output = expanded ? null : row.output;
    if (!sameTerminalMessage(thumbs._output, output) || thumbs._lang !== state.lang) {
      thumbs._output = output;
      thumbs._lang = state.lang;
      thumbs.innerHTML = richMessageThumbnails(output, { compact: true, scope: panelMediaScope(), target: row.omp && ompTarget(row.omp) });
    }
    const detail = el.querySelector('.term-detail');
    if (!expanded) { detail?.remove(); continue; }
    if (!detail) el.insertAdjacentHTML('beforeend', terminalDetail(row));
    const metadata = el.querySelector('.term-reading-line .term-meta');
    if (metadata) {
      patchTerminalPart(metadata, terminalMetadata(row));
      patchTerminalPart(el.querySelector('.term-activity-time'), terminalTime(row.omp?.updatedAt || row.agy?.updatedAt || row.term?.updatedAt, true));
    }
    if (row.agy) patchTerminalPart(el.querySelector('.term-agy-family'), agyFamily(row));
    updateTerminalLog(el.querySelector('.term-log'), row);
    if (row.omp) updateTerminalComposer(el, row);
  }
  if (!focused && m.listScroll !== undefined) {
    body.scrollTop = m.listScroll;
    m.listScroll = undefined;
  }
}

function selectTerminal(row) {
  const m = terminalMonitor;
  m.selected = m.selected === row.key ? '' : row.key;
  m.conversation = null;
  updateTerminalCard();
  if (row.omp) void loadOmpSessions();
  else if (row.agy) void loadAgySessions();
  else if (m.selected) void readTerminalReplies(row);
}

async function sendTerminalMessage(row) {
  const m = terminalMonitor;
  const text = m.drafts.get(row.key)?.trim();
  if (!text || !ompWritable(row.omp) || m.selected !== row.key || m.deliveries.get(row.key)?.busy) return;
  const input = { scope: terminalScope(), ...ompTarget(row.omp) };
  const delivery = { busy: true, message: tr('正在发送…', 'Sending…') };
  m.deliveries.set(row.key, delivery);
  updateTerminalCard();
  try {
    const result = await window.orca.plugin.request('panel.queueOmpMessage', { ...input, text }, { timeoutMs: 5000 });
    if (m !== terminalMonitor || m.deliveries.get(row.key) !== delivery) return;
    if (result?.queued && result.requestId) {
      delivery.message = tr('已排队，等待 OMP 接收…', 'Queued. Waiting for OMP…');
      delivery.receipt = { ...input, requestId: result.requestId };
      delivery.deadline = Date.now() + 21000;
    } else {
      delivery.busy = false;
      delivery.warning = true;
      delivery.message = result?.pending ? tr('已有消息在排队。', 'A message is already queued.') :
        tr('未发送，请刷新并检查目标。', 'Not sent. Refresh and check the target.') + ' ' + (result?.error || '');
    }
  } catch {
    markDeliveryUnknown(delivery);
  }
  if (m === terminalMonitor) updateTerminalCard();
}

function markDeliveryUnknown(delivery) {
  delivery.busy = false;
  delivery.warning = true;
  delivery.message = tr('未确认送达。请先在 OMP 检查，避免重复发送。', 'Delivery unconfirmed. Check OMP before sending again.');
}

async function checkTerminalReceipt(m, key, delivery) {
  delivery.checking = true;
  let receipt;
  try {
    receipt = await window.orca.plugin.request('panel.getOmpMessageReceipt', delivery.receipt, { timeoutMs: 3000 });
  } catch { /* Recheck the same request on the next visible tick. */ }
  delivery.checking = false;
  if (m !== terminalMonitor || m.deliveries.get(key) !== delivery) return;
  if (!receipt?.found) {
    if (Date.now() < delivery.deadline) return;
    markDeliveryUnknown(delivery);
  } else if (receipt.accepted) {
    m.drafts.delete(key);
    if (m.selected === key && $('term-draft')) $('term-draft').value = '';
    delivery.message = tr('OMP 已接收', 'Accepted by OMP');
  } else {
    delivery.warning = true;
    delivery.message = tr('OMP 拒绝了消息，请检查目标会话。', 'OMP declined the message. Check the selected session.');
  }
  delivery.busy = false;
  if (terminalViewVisible()) updateTerminalCard();
}

async function focusSessionTerminal(btn) {
  const m = terminalMonitor;
  const handle = btn.dataset.focusTerminal;
  const original = btn.textContent;
  const icon = btn.classList.contains('term-action');
  btn.disabled = true;
  if (!icon) btn.textContent = tr('切换中…', 'Focusing…');
  m.focusError = '';
  try {
    const res = await window.orca.plugin.request('panel.focusTerminal', { terminalHandle: handle }, { timeoutMs: 12000 });
    if (!res?.focused) throw new Error(res?.error || tr('请刷新终端列表。', 'Refresh the terminal list.'));
  } catch (err) {
    if (m !== terminalMonitor) return;
    const title = tr('切换终端失败', 'Failed to focus terminal');
    m.focusError = `${title} ${err.message}`;
    if (state.sessionTier === 'host') {
      state.notice = { title, detail: err.message, tone: 'err' };
      renderBody();
    }
  } finally {
    btn.disabled = false;
    if (!icon) btn.textContent = original;
    if (m === terminalMonitor) updateTerminalCard();
  }
}

function onTerminalThinkingToggle(block) {
  if (!block.hasAttribute('data-term-thinking-block') || !block.isConnected) return;
  const m = terminalMonitor;
  const row = m.rows.get(m.selected);
  if (!row?.omp || block.closest('.term-log') !== m.log || !terminalViewVisible()) return;
  const item = block.closest('.term-message');
  const prefs = terminalReadingPrefs(row);
  if (prefs.opened.has(item._thoughtKey) === block.open) return;
  if (block.open) {
    rememberTerminalReading(prefs.opened, item._thoughtKey, true, 16);
    m.log._pinned = m.log.scrollHeight - m.log.scrollTop - m.log.clientHeight <= 8;
  } else prefs.opened.delete(item._thoughtKey);
  updateTerminalLog(m.log, row);
}

function bindTerminalCard(body) {
  const card = body.querySelector('#terminal-monitor');
  if (!card) return;
  bindSessionMessageLinks(card);
  card.addEventListener('click', event => {
    const summary = event.target.closest('[data-term-thinking-block] > summary');
    if (summary) {
      event.preventDefault();
      const block = summary.parentElement;
      block.open = !block.open;
      onTerminalThinkingToggle(block);
      return;
    }
    const btn = event.target.closest('button');
    if (!btn || btn.disabled || btn.getAttribute('aria-disabled') === 'true') return;
    if (btn.id === 'btn-term-refresh') {
      invalidateTerminalTranslations();
      terminalMonitor.focusError = '';
      void loadWorkspaceTerminals(true);
      void loadOmpSessions();
      void loadAgySessions();
    } else if (btn.hasAttribute('data-agy-refresh')) void loadAgySessions();
    else if (btn.hasAttribute('data-agy-hooks')) void configureAgyHooks(btn.dataset.agyHooks === 'true');
    else if (btn.hasAttribute('data-install-omp')) void enableOmpBridge();
    else if (btn.dataset.focusTerminal) void focusSessionTerminal(btn);
    else {
      const row = terminalMonitor.rows.get(btn.closest('.term-entry')?.dataset.key);
      if (!row) return;
      if (btn.hasAttribute('data-agy-target')) {
        const target = terminalMonitor.rows.get(btn.dataset.agyTarget);
        if (target && target !== row && (target.parent || target) === (row.parent || row)) selectTerminal(target);
      } else if (btn.classList.contains('term-toggle')) selectTerminal(row);
      else if (btn.hasAttribute('data-term-send')) void sendTerminalMessage(row);
      else if (btn.hasAttribute('data-term-more')) {
        const item = btn.closest('.term-message');
        const jobKey = `full\0${item._message.richId}`;
        const jobs = terminalReadingView?.jobs;
        if (jobs?.get(jobKey)?.status === 'failed') jobs.delete(jobKey);
        item._showFull = true;
        updateTerminalLog(item.closest('.term-log'), row);
      } else if (btn.hasAttribute('data-term-auto-translate') || btn.hasAttribute('data-term-show-thinking')) {
        const prefs = terminalReadingPrefs(row);
        if (btn.hasAttribute('data-term-auto-translate')) {
          prefs.autoTranslate = !prefs.autoTranslate;
          const view = terminalReadingView;
          if (view) {
            view.noModel = false;
            if (prefs.autoTranslate) for (const [key, job] of view.jobs) {
              if (job.part === 'full' && job.status === 'failed') view.jobs.delete(key);
            }
          }
        } else {
          prefs.showThinking = !prefs.showThinking;
          if (!prefs.showThinking) prefs.opened.clear();
        }
        updateTerminalLog(btn.closest('.term-detail').querySelector('.term-log'), row);
      } else if (btn.hasAttribute('data-term-reply')) {
        if (terminalMonitor.selected !== row.key) selectTerminal(row);
        $('term-draft')?.focus();
      } else if (btn.hasAttribute('data-term-latest')) {
        const log = terminalMonitor.log;
        log._pinned = true;
        updateTerminalCard();
        log.focus({ preventScroll: true });
      } else if (btn.hasAttribute('data-term-branch') || btn.hasAttribute('data-term-quiet')) {
        const m = terminalMonitor;
        const branch = btn.hasAttribute('data-term-branch');
        const set = branch ? m.folded : m.showQuiet;
        if (set.has(row.key)) set.delete(row.key);
        else {
          set.add(row.key);
          if (branch) {
            for (let p = m.rows.get(m.selected)?.parent; p; p = p.parent) {
              if (p === row) { m.selected = ''; m.conversation = null; break; }
            }
          }
        }
        const group = btn.parentElement;
        updateTerminalCard();
        group.querySelector(branch ? '[data-term-branch]' : '[data-term-quiet]')?.focus({ preventScroll: true });
      }
    }
  });
  card.addEventListener('toggle', event => onTerminalThinkingToggle(event.target), true);
  card.addEventListener('input', event => {
    if (event.target.id !== 'term-draft') return;
    const el = event.target.closest('.term-entry');
    const row = terminalMonitor.rows.get(el.dataset.key);
    if (event.target.value) terminalMonitor.drafts.set(row.key, event.target.value);
    else terminalMonitor.drafts.delete(row.key);
    terminalMonitor.deliveries.delete(row.key);
    updateTerminalComposer(el, row);
  });
  card.addEventListener('keydown', event => {
    if (event.target.id !== 'term-draft' || event.isComposing || event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return;
    event.preventDefault();
    const row = terminalMonitor.rows.get(event.target.closest('.term-entry').dataset.key);
    if (row) void sendTerminalMessage(row);
  });
  updateTerminalCard();
  startTerminalMonitor();
}

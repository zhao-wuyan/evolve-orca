// This state belongs to one workspace and never enters the persisted tab snapshot.
function newTerminalMonitor() {
  return {
    rows: new Map(), seen: new Map(), unread: new Map(), drafts: new Map(), deliveries: new Map(),
    expandedBranches: new Set(), showQuiet: new Set(),
    selected: '', conversation: null, bridge: null, bridgeSelected: '', installing: false, agentListUnavailable: false,
    running: false, timer: null, eventTimer: null, listAt: 0, retryDelay: 0, bridgeAt: 0, bridgePending: false,
    focusError: '', installError: '', bridgeError: '', bridgeRevision: 0, agyRevision: 0,
    agy: null, agyAt: 0, agyPending: false, agyInstalling: false, agyError: '',
    agyReplies: new Map(),
  };
}
let terminalMonitor = newTerminalMonitor();

function terminalSortKey(term) {
  return term?.terminalHandle || (term?.orcaSessionId ? `chat:${term.orcaSessionId}` : term?.paneKey || '');
}

function isChatRow(row) {
  return Boolean(!row?.omp && !row?.agy && row?.term?.agentKind === 'chat' && row?.term?.orcaSessionId);
}

function chatWritable(row) {
  return Boolean(isChatRow(row) && state.workspaceTerminalsAvailable && !state.workspacePending);
}

function rowWritable(row) {
  return Boolean(ompWritable(row?.omp) || chatWritable(row));
}

function terminalScope() {
  return { workspaceId: getCurrentWsId(), path: getCurrentWsPath() };
}

function terminalViewVisible() {
  return state.tab === 'sessions' && state.sessionTier === 'terminals' && !document.hidden &&
    state.status?.state === 'connected' && !state.workspacePending && !state.error;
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
    if (now - m.listAt >= (m.retryDelay || 12000)) void loadWorkspaceTerminals();
    const installed = m.bridge?.install?.installed || m.bridge?.piInstall?.installed;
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
    if (m === terminalMonitor && terminalViewVisible() && !m.retryDelay && Date.now() - m.listAt >= 2000) void loadWorkspaceTerminals(true);
  }, 500);
}

async function loadWorkspaceTerminals(force = false) {
  const m = terminalMonitor;
  if (document.hidden || state.workspacePending) return;
  if (state.workspaceTerminalsLoading || (!force && Date.now() - m.listAt < m.retryDelay)) return;
  const scope = terminalScope();
  if (!scope.path) return;
  state.workspaceTerminalsLoading = true;
  if (force) updateTerminalCard();
  try {
    const res = await requestPanelData('panel.listWorkspaceTerminals', { force, scope }, { timeoutMs: 22000 });
    if (m !== terminalMonitor) return;
    if (res?.stale || res?.reason === 'timeout') {
      if (res.stale && !state.workspaceTerminals.length) state.workspaceTerminals = res.terminals;
      throw new Error('timeout');
    }
    if (res?.reason === 'workspace_changed') throw new Error(tr('工作区已切换，请刷新面板。', 'Workspace changed. Refresh the panel.'));
    if (res?.reason === 'workspace_unavailable') throw new Error(tr('暂时无法获取当前工作区。', 'The current workspace is temporarily unavailable.'));
    if (!res?.available) throw new Error(res?.reason || tr('终端列表暂不可用。', 'Terminals are unavailable.'));
    // Preserve the order of existing rows while someone is reading or typing.
    if (m.selected) {
      const order = new Map(state.workspaceTerminals.map((term, i) => [terminalSortKey(term), i]));
      res.terminals.sort((a, b) => (order.get(terminalSortKey(a)) ?? order.size) - (order.get(terminalSortKey(b)) ?? order.size));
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
    m.retryDelay = 0;
  } catch (err) {
    if (m !== terminalMonitor) return;
    state.workspaceTerminalsAvailable = false;
    m.retryDelay = Math.min(60000, (m.retryDelay || 4000) * 2);
    const timeout = err?.code === 'timeout' || /timeout|timed out/i.test(err?.message || String(err));
    state.workspaceTerminalsError = timeout
      ? (state.workspaceTerminals.length
        ? tr('终端列表更新超时，暂时显示上次结果。将自动重试。', 'Terminal refresh timed out. Showing previous results until the next retry.')
        : tr('读取终端列表超时，将自动重试。', 'Terminal list timed out. Retrying automatically.'))
      : err?.message || String(err);
  } finally {
    if (m === terminalMonitor) {
      m.listAt = Date.now();
      state.workspaceTerminalsLoaded = true;
      state.workspaceTerminalsLoading = false;
      if (state.tab === 'sessions' && state.sessionTier === 'host' && state.data.sessions && !isInteractiveFormActive()) renderBody();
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
  if (row.piFallback || !sessionId || m.conversation?.loading || !terminalViewVisible()) return;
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

function bridgeKey(session) {
  return (session.provider || 'omp') + ':' + session.bridgeId;
}

function ompTarget({ bridgeId, sessionId, agentId, provider }) {
  return { bridgeId, sessionId, agentId, ...(provider ? { provider } : {}) };
}

async function loadOmpSessions() {
  const m = terminalMonitor;
  if (!terminalViewVisible() || m.bridgePending || m.installing) return;
  const selected = m.rows.get(m.selected)?.omp;
  const revision = m.bridgeRevision;
  const input = { scope: terminalScope() };
  if (selected) input.selected = ompTarget(selected);
  m.bridgePending = true;
  try {
    const res = await requestPanelData('panel.listOmpSessions', input, { timeoutMs: 15000 });
    if (m !== terminalMonitor || revision !== m.bridgeRevision) return;
    // Heartbeats update mtimes independently. They must never reshuffle siblings.
    res.sessions.sort((a, b) => (m.rows.get(bridgeKey(a))?.order ?? m.rows.size) - (m.rows.get(bridgeKey(b))?.order ?? m.rows.size));
    m.bridge = res;
    m.bridgeSelected = selected?.bridgeId || '';
    m.bridgeError = '';
  } catch {
    if (m !== terminalMonitor || revision !== m.bridgeRevision) return;
    m.bridgeError = tr('无法读取 OMP 和 Pi，请刷新重试。', 'Cannot read OMP and Pi. Refresh to retry.');
  } finally {
    m.bridgePending = false;
    m.bridgeAt = Date.now();
    if (m === terminalMonitor && terminalViewVisible()) {
      updateTerminalCard();
      if (m.rows.get(m.selected)?.omp?.bridgeId !== selected?.bridgeId) void loadOmpSessions();
    }
  }
}

async function configureOmpBridge(enable, provider) {
  const m = terminalMonitor;
  if (provider !== 'omp' && provider !== 'pi') return;
  const field = provider === 'pi' ? 'piInstall' : 'install';
  const install = m.bridge?.[field];
  if (m.installing || !m.bridge?.supported || !install || install.error || m.bridgeError) return;
  m.installing = provider;
  m.bridgeRevision++;
  m.installError = '';
  updateTerminalCard();
  try {
    const method = enable ? 'panel.installOmpBridge' : 'panel.uninstallOmpBridge';
    const result = await window.orca.plugin.request(method, { scope: terminalScope(), provider }, { timeoutMs: 45000 });
    if (result?.error || result?.installed !== enable) throw new Error(result?.error || tr('请检查项目写权限。', 'Check project write access.'));
    m.bridge[field] = result;
    if (!enable) m.bridge.sessions = m.bridge.sessions.filter(s => (s.provider || 'omp') !== provider);
  } catch (error) {
    m.installError = error.message || String(error);
    m.failedProvider = provider;
  }
  m.installing = false;
  if (m === terminalMonitor) {
    updateTerminalCard();
    if (!m.installError) void loadOmpSessions();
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
    const result = await requestPanelData('panel.listAgySessions', input, { timeoutMs: 15000 });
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
  m.agyRevision++;
  updateTerminalCard();
  try {
    const install = await window.orca.plugin.request('panel.configureAgyHooks', { scope: terminalScope(), enable }, { timeoutMs: 45000 });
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
    const isChat = Boolean(!session && term?.agentKind === 'chat');
    const key = omp ? bridgeKey(omp) : agy?.sessionId || JSON.stringify([terminalSortKey(term), term?.orcaSessionId]);
    const last = session?.messages.findLast(msg => msg.role === 'assistant' && (msg.text || msg.images?.length));
    const output = session?.messages.findLast(msg => msg.role !== 'user' && (msg.text || msg.images?.length));
    const piFallback = !session && !isChat && /^pi$/i.test(term.agent);
    const agyFallback = !session && !isChat && term.orcaSessionId && (piFallback || AGY_AGENT.test(term.agent));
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
    return { key, term, omp, agy, piFallback, agyFallback, observed, lastPreview: term?.lastAssistantMessage,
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
    const candidate = term.terminalHandle ? roots.get(term.terminalHandle) : null;
    const main = candidate && (!term.agent || (candidate.provider === 'pi' ? /^pi$/i : /^(omp|oh-my-pi)$/i).test(term.agent)) ? candidate : null;
    const agy = !main && term.terminalHandle && (!term.agent || AGY_AGENT.test(term.agent))
      ? agyRoots.get(term.terminalHandle) : null;
    const row = makeRow(main, term, agy);
    const old = (agy || main?.provider === 'pi') && m.rows.get(m.selected);
    if (old?.agyFallback && old.piFallback === Boolean(main) && old.term.terminalHandle === term.terminalHandle && old.term.orcaSessionId === term.orcaSessionId) {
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
    if (parent && parent.omp.provider === s.provider && s.parentSessionId === parent.omp.sessionId && s.parentAgentId === parent.omp.agentId) {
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
    m.expandedBranches.delete(key);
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
    row.hidden = p && (p.hidden || !m.expandedBranches.has(p.key) || (row.quietLeaf && p.quiet >= 3 && !m.showQuiet.has(p.key)));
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

// Orca 02d1935d: agent-icon-glyphs.tsx (omp.sh) and shared/agent-icons/antigravity.png.
// The panel runs offline. Isolate the SVG gradient inside its image so repeated marks share no DOM IDs.
const TERMINAL_BRANDS = {
  omp: 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="omp" x1="0" y1="0" x2="1" y2="1"><stop stop-color="oklch(0.7 0.24 340)"/><stop offset=".5" stop-color="oklch(0.62 0.21 295)"/><stop offset="1" stop-color="oklch(0.81 0.14 200)"/></linearGradient></defs><path fill="url(#omp)" d="M10 14h44v9H43v33h-9V23h-9v22h-9V23H10z"/></svg>'),
  agy: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAMAAACdt4HsAAABYlBMVEVHcEw5iPw2i/IziPztaDo3ifeJwGA6iPhkhug3ifjtVEg6ivgujO00h/8wivRztHQ0iftrgdLrhy41ifA0iPs+mMJNrp7rWEgwifjgryrcVmJ4wXDiUlmPeMCGxWK3w0FhprPZVmJato0pktxVjflCqKqjbqeLxWKQeL/opSZBp6z1Uj3Xuy01ifwwiPg1h/87if8wh/wvivRCiv4vi+8zktxNjPsvjek1ltEwj+Q5nMTwV0BDpK9Rg+hZifJ5e8tMq6C7ZHk+h/k2h/nOW2lXsJBAn7mGdrx1vG9dgd1Jh/SebZ3lU07meDlitoKuZo1kfszdWlOgvlBWk69wgttBhe/Ia14/iOTaZ01Cj87gpSxzfbOHdqeVcaxMh9O7uz90loxwiKFah77GelWfrVdToKGSe4uud2+kcIXlky6Sm22+qENyp37Mh0iHq2pfpo6tmVeuh2LSszGJhonJlkKWi3VeO12PAAAALXRSTlMARBro/o/8f/1lxVMt8q79vAf6/cv6i23YVBo4QcePmg6TzuC5S3QaM6re4bufpM1dAAADxklEQVRYhZ2X+T9iURTAXz2VVIQYxowxY4wxM7wShWwVSrIvlchStopR+P/n3O0t3tqcH933/d5zzj339sFxBjE40dOz3dbxwegbI/z09AEE221tsf9STJyC4IEIYh2t83+aTVEAht+t8l+aRPC4TVJoNYfBi4tms3b6+voIhjw2fG1JcAFRq9WwoJxv2wdB7GMrBcgE5e18Pr8fy7ZSxPgBRKVSe35+fmyUy2VsiMU+WU8A85UKCBpIcAKCbDZrOYURkkDlqfpcbSDDyUl+HxmspjB84HQ6nyCq1epbo3F3d0INVlNwyniIO2RYW0OGbkv8kNOZTnd1ddXr9cvLt5e3WzDEicHanRjGfB3zl5cvL7e39/fxeBwMFmvA/E79LwQIrmSGtX0rwzSUTqd3dtYBv7k5PLyCOEOGXWywUEP3MObXAUcCMBSvzs62qMFKDV0if4ji+rpYLIJhaxcbzPlxzK+uLi5ubBz2AS8z7MbXzGepX+L7+gqFAjLsIcM5TsL8Un9T8oVSqbS3t7dSTFGDqYDxCwtzc8DnmCGVOscGs4MckvjC3OzsbC6XWyqVNsFAFLs/zFog7Y/w+RwyLG1Khs9mLZDx8/PRaDSHFZugoAZjvlvOR6Mzvb29x8fHS0s4CWRInf80FIwp+RlqOMaGoxWkMG5Cv5Kfnp5KJpMJ0QCKlHETfsl5wKeQIJkARYYYQGHEj0j8DOGxAAyZDBja25HAqAlj8v0RHgqFiAAZlrHhyGXUAjUPIYiG5XZQGDWhT1F/iPKCMCk3tOs/rXbF/qGQz+9wu12dvDAZDCbCCSRACpuuwE3nj/C8h/3dFhCCwWA4HIlEkMGhK+iU56/4zI0F4Qwx6AogAbw/4t3KJRsxkBzsOrxXxqvOSm5wa9EQDjpAwHeqV11YgAyR7zqCUfEAfFrLAZZCJKJ9kHapgZoHZReLiHi01jmX2AC/doYu0aBdwyi7QSG9LvvENmiterUnQB50GsLaNTjEG6A/6zwzaBXJTlA9AlLYBGYYUa15WAJJfZ7jBphBvcsAK0BvzHB4BWRACtUKK4A34jnOzwzv9/GzBPQvOw67QA3vNvIyPmDMw2ERQTCsPMkA8NPoDdObISl8NAdFCh46gkZHyMImCEQh/7aX8gPmPLxbzCBl20l+RKwUwIpACrFfbsZr31JVeAVqoJfGy34E9F/bd+GhBgEPg53xGs+YXriYAU0NT/PXeUW0w8EM3Zyr9f3lOTg4fqq1+lm4icDHEd7kBmiFF58mz9n40IDL2r8yqiQCvN/+D+aPcPZ+RgT3AAAAAElFTkSuQmCC',
};

const TERMINAL_GLYPHS = {
  upgrade: 'M12 16V3m-5 5 5-5 5 5M4 15v5h16v-5',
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
  // pi.dev/favicon.svg, using the panel foreground in both themes.
  if (name === 'pi') return '<svg class="term-brand" viewBox="0 0 560 560" aria-hidden="true" fill="currentColor"><path d="M420 280H280V140H0V0H420V280ZM560 560H420V280H560V560ZM140 560H0V140H140V280H280V420H140V560Z"/></svg>';
  if (TERMINAL_BRANDS[name]) return `<img class="term-brand" alt="" src="${TERMINAL_BRANDS[name]}"/>`;
  return `<svg class="term-icon" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${TERMINAL_GLYPHS[name]}"/></svg>`;
}

function terminalIdentity(row) {
  if (row.shell) return 'shell';
  const name = row.term?.agent || '';
  if (row.omp?.provider === 'pi' || row.piFallback || /^pi$/i.test(name)) return 'pi';
  if (row.omp || /^(omp|oh-my-pi)$/i.test(name)) return 'omp';
  if (row.agy || AGY_AGENT.test(name)) return 'agy';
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
  const provider = omp?.provider === 'pi' ? 'Pi' : 'OMP';
  const meta = omp ? [provider + ' ' + (omp.kind === 'sub' ? tr('子代理', 'Subagent') : tr('主会话', 'main')),
    omp.kind === 'sub' && omp.agentName !== omp.agentId && omp.agentId, omp.currentTool]
    : agy ? [agy.kind === 'sub' ? tr('AGY 子代理', 'AGY subagent') : agy.kind === 'main' ? tr('AGY 主会话', 'AGY main') : 'AGY', agy.currentTool]
    : term?.agentKind === 'chat' ? [term.agent || 'Orca', tr('聊天', 'Chat'), shortLabel(term.orcaSessionId, 16)]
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
    ? tr('上次请求失败，请在终端查看详情。', 'Last request failed. Check the terminal for details.')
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
  const folded = !m.expandedBranches.has(row.key);
  const count = row.children.length;
  const badge = folded && row.pending ? tr(` · ${row.pending} 待处理`, ` · ${row.pending} need attention`) : '';
  const unread = folded && row.childUnread ? tr(` · ${row.childUnread} 未读`, ` · ${row.childUnread} new`) : '';
  return `<button class="term-branch" type="button" aria-expanded="${!folded}" data-term-branch>${terminalIcon('branch')}${tr(`${count} 个子代理`, `${count} subagent${count > 1 ? 's' : ''}`)}${badge}${unread}${SESSIONS_CHEVRON_SVG}</button>
    ${!folded && row.quiet >= 3 ? `<button class="term-branch" type="button" data-term-quiet aria-expanded="${m.showQuiet.has(row.key)}">${m.showQuiet.has(row.key) ? tr('收起非活跃', 'Hide inactive') : tr(`显示 ${row.quiet} 个非活跃`, `Show ${row.quiet} inactive`)}</button>` : ''}`;
}

function ompWritable(omp) {
  const m = terminalMonitor;
  const install = omp?.provider === 'pi' ? m.bridge?.piInstall : m.bridge?.install;
  return omp?.canSend && omp.state !== 'parked' && install?.installed && !install.needsUpdate && !install.error && !m.bridgeError;
}

function terminalComposer(row) {
  const { key, omp } = row;
  const chat = isChatRow(row);
  if (!omp && !chat) return '';
  const target = omp
    ? [omp.agentName, omp.agentId !== omp.agentName && omp.agentId, shortLabel(omp.sessionId, 12)].filter(Boolean).join(' · ')
    : [row.term.title || row.term.agent || 'Orca', tr('聊天', 'Chat'), shortLabel(row.term.orcaSessionId, 12)].filter(Boolean).join(' · ');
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

function terminalRoot(row) {
  while (row.parent) row = row.parent;
  return row;
}

function terminalFamily(row) {
  const root = terminalRoot(row);
  if (!root.children.length) return '';
  const family = [];
  function visit(member) {
    family.push(member);
    for (const child of member.children) if (child.parent === member) visit(child);
  }
  visit(root);
  const buttons = family.map((member, index) => {
    const label = member === root ? tr('主会话', 'Main') : member.omp
      ? (member.omp.agentName || member.omp.agentId) + ' #' + index
      : tr('子代理', 'Subagent') + ' ' + member.agy.sessionId.slice(4, 12);
    return `<button type="button" class="term-branch" data-term-target="${escapeHtml(member.key)}" aria-pressed="${member === row}">${member === root ? '' : terminalIcon('branch')}${escapeHtml(label)} · ${terminalStatusLabel(member.status)}</button>`;
  });
  return `<nav aria-label="${tr('会话树', 'Session tree')}">${buttons.join('')}</nav>`;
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
      ${row.agy || row.omp ? '<div class="term-family"></div>' : ''}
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
    : row.omp?.state === 'blocked' ? tr('上次请求失败，请在终端查看详情。', 'Last request failed. Check the terminal for details.')
    : row.piFallback ? (m.bridge?.piInstall?.installed
      ? tr('等待 Pi 连接。请在项目根目录运行 Pi，执行 /reload 后用 /evolve-bridge 检查。', 'Waiting for Pi. Run Pi at the project root, then /reload and /evolve-bridge.')
      : tr('开启 Pi 项目扩展可查看最近对话并回复主会话。', 'Enable the Pi project extension for recent messages and replies.'))
    : row.agyFallback && !conversation?.entries?.length ? (m.agy?.install?.needsUpdate
      ? tr('请收起会话，更新 AGY 项目监控后重启 AGY。', 'Collapse this session, update the project monitor and restart AGY.')
      : m.agy?.install?.installed
        ? tr('等待 AGY Hook 连接。请在项目根目录重启 AGY，用 /hooks 检查监控。', 'Waiting for the AGY hook. Restart AGY in the project root and check /hooks.')
        : tr('仅显示面板已收到的回复。启用 AGY 只读监控可查看最近对话和子代理。', 'Only observed replies are shown. Enable AGY monitoring for recent messages and subagents.'))
    : conversation?.loading ? tr('正在读取最近消息…', 'Loading recent messages…')
    : conversation?.failed === 'agent_no_transcript' ? (isChatRow(row)
      ? (row.reply
        ? tr('Orca 仅提供最近一条回复。可切到对应聊天标签页查看完整对话。', 'Orca only provides the last reply. Open the chat tab for the full conversation.')
        : tr('Orca 暂无此聊天的可读记录。请切到对应聊天标签页查看。', 'Orca has no transcript for this chat yet. Open the chat tab to read messages.'))
      : (row.reply
        ? tr('Orca 仅提供最近一条回复。可跳到终端查看完整对话。', 'Orca only provides the last reply. Focus the terminal for the full conversation.')
        : tr('Orca 未提供此会话的对话记录。请跳到终端查看消息。', 'Orca has no transcript for this session. Focus the terminal to read messages.')))
    : conversation?.failed === 'transcript_timeout' ? tr('Orca 读取对话超时。请刷新重试。', 'Orca timed out reading the transcript. Refresh to retry.')
    : conversation?.failed === 'session_changed' ? tr('会话已变更，请刷新终端列表。', 'Session changed. Refresh the terminal list.')
    : conversation?.failed ? (isChatRow(row)
      ? tr('暂时无法读取聊天记录，请刷新或切到对应聊天标签页查看。', 'Could not read chat history. Refresh or open the chat tab.')
      : tr('暂时无法读取对话，请刷新或跳到终端查看。', 'Could not read the transcript. Refresh or focus the terminal.'))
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
    ${rowWritable(row) ? `<button class="term-action" type="button" data-term-reply aria-label="${reply}" data-tip="${reply}">${terminalIcon('reply')}${row.attention ? `<span>${reply}</span>` : ''}</button>` : ''}`;
}

function terminalEntry(row) {
  const expanded = terminalMonitor.selected === row.key;
  return `<div class="term-entry" data-key="${escapeHtml(row.key)}">
    <div class="term-line"><button type="button" class="term-toggle" aria-expanded="${expanded}">${terminalSummary(row)}</button><div class="term-actions">${terminalActions(row)}</div></div>
    <div class="term-thumbs"></div><div class="term-branches">${terminalBranch(row)}</div></div>`;
}

function terminalTool(id, install, { busy, pending, error, connected, description }) {
  const name = id === 'pi' ? 'Pi' : id.toUpperCase();
  const enabled = Boolean(install?.installed);
  const blocked = busy || !install || !!error;
  const connection = error ? 'error' : busy || !install ? 'waiting' : !enabled ? 'off'
    : install.needsUpdate || !connected ? 'waiting' : 'connected';
  const status = busy ? tr('正在应用更改…', 'Applying changes…')
    : error || (!install ? tr('正在检查…', 'Checking…')
    : !enabled ? tr('打开以安装到当前项目。', 'Turn on to install in this project.')
    : install.needsUpdate ? tr('有可用更新，请升级后重启。', 'Update available. Upgrade and restart.')
    : (connected ? tr('已连接。', 'Connected. ') : tr('已安装，等待连接。', 'Installed, waiting for connection. ')) + tr('关闭以从当前项目卸载。', 'Turn off to uninstall from this project.'));
  const tip = escapeHtml(`${name} · ${status}\n${description}`);
  const retry = !!error && !busy;
  const update = !blocked && install.needsUpdate && enabled;
  const action = retry ? tr(`重新检查 ${name}`, `Retry check for ${name}`) : tr(`升级 ${name}，完成后请重启 ${name}`, `Update ${name}, then restart ${name}`);
  return `<div class="term-tool" data-tool="${id}">
    <button type="button" class="term-switch" role="switch" aria-checked="${enabled}" aria-disabled="${blocked}" aria-busy="${busy || (!install && pending)}" data-tip="${tip}" aria-description="${tip}">
      <span class="term-tool-icon" data-connection="${connection}" aria-hidden="true">${terminalIcon(id)}</span>${name}<span class="term-track" aria-hidden="true"></span>
    </button>
    ${retry || update ? `<button type="button" class="term-action" data-tool-action="${retry ? 'retry' : 'update'}" aria-label="${action}" data-tip="${action}" ${retry && pending ? 'disabled' : ''}>${terminalIcon(retry ? 'refresh' : 'upgrade')}</button>` : ''}
  </div>`;
}

function agySetupError(m) {
  if (m.agyError) return m.agyError;
  const error = m.agy?.install?.error;
  if (error === 'conflict') return tr('同名 Hook 或脚本已存在，未覆盖原文件。请检查 .agents/hooks.json 和 .agents/evolve-studio-agy.cjs。', 'A hook or script conflicts with existing content. Nothing was overwritten. Check .agents/hooks.json and .agents/evolve-studio-agy.cjs.');
  if (error) return tr('无法检查项目 Hook。请检查 .agents/hooks.json 格式和项目权限。', 'Cannot check project hooks. Check .agents/hooks.json and project permissions.');
  return '';
}

function terminalSetup(m) {
  if (state.workspacePending || m.bridge?.reason === 'workspace') return `<span class="muted">${tr('正在确认工作区…', 'Checking workspace…')}</span>`;

  return terminalTool('omp', m.bridge?.install, {
    busy: Boolean(m.installing), pending: m.bridgePending, error: m.bridgeError || m.bridge?.install?.error || (m.failedProvider === 'omp' && m.installError),
    connected: m.bridge?.sessions?.some(s => s.provider !== 'pi' && s.state !== 'parked'),
    description: tr('查看并回复主会话和子代理，最近 8 条消息摘要和媒体缓存在当前主机。更改后重启 OMP，用 /extensions 启用 evolve-studio-bridge，/evolve-bridge 检查连接。', 'Read and reply to sessions and subagents. Recent message previews and media are cached on the workspace host. Restart OMP after changes, enable evolve-studio-bridge in /extensions and check /evolve-bridge.'),
  }) + terminalTool('agy', m.agy?.install, {
    busy: m.agyInstalling, pending: m.agyPending, error: agySetupError(m), connected: m.agy?.sessions?.some(s => s.state !== 'parked'),
    description: tr('只读监控主会话和子代理，在当前主机缓存最近 8 条文字消息。需要 Node.js。更改项目 Hook 后重启 AGY，用 /hooks 检查连接。', 'Read-only monitoring of sessions and subagents. Recent text previews are cached on the workspace host. Requires Node.js. Restart AGY after hook changes and check /hooks.'),
  }) + terminalTool('pi', m.bridge?.piInstall, {
    busy: Boolean(m.installing), pending: m.bridgePending, error: m.bridgeError || m.bridge?.piInstall?.error || (m.failedProvider === 'pi' && m.installError),
    connected: m.bridge?.sessions?.some(s => s.provider === 'pi' && s.kind === 'main' && s.state !== 'parked'),
    description: tr('查看最近 8 条消息并回复主会话，媒体缓存在当前主机。子代理需兼容扩展。更改后在项目根目录的 Pi 中执行 /reload，用 /evolve-bridge 检查连接。', 'Read up to 8 recent messages and reply to the main session. Media is cached on the workspace host. Children require a compatible extension. Run /reload and /evolve-bridge in Pi at the project root.'),
  });
}

function renderTerminalCard() {
  const m = terminalMonitor;
  terminalRows(m);
  const refresh = tr('刷新终端', 'Refresh terminals');
  return `<section class="card" id="terminal-monitor">
    <div class="card-head"><span class="card-title">${tr('工作区终端', 'Workspace terminals')}</span>
      <div class="term-counts"></div>
      <button class="term-action" type="button" id="btn-term-refresh" aria-label="${refresh}" data-tip="${refresh}">${terminalIcon('refresh')}</button></div>
    <div class="term-setup" role="group" aria-label="${tr('项目工具', 'Project tools')}">${terminalSetup(m)}</div>
    <div class="term-feedback" role="status"></div>
    <div id="term-rows">${visibleTerminalRows(m).map(terminalEntry).join('')}</div>
    <div class="term-empty muted" hidden></div></section>`;
}

function updateTerminalComposer(node, row) {
  const m = terminalMonitor;
  const delivery = m.deliveries.get(row.key);
  const writable = rowWritable(row);
  const composer = node.querySelector('.term-composer');
  if (!composer) return;
  const field = composer.querySelector('textarea');
  const send = composer.querySelector('[data-term-send]');
  const hint = composer.querySelector('[role="status"]');
  field.readOnly = !writable || Boolean(delivery?.busy);
  field.closest('.term-input').hidden = !writable && !field.value;
  send.disabled = field.readOnly || !field.value.trim();
  let message = delivery?.message || '';
  if (!writable && !delivery) {
    if (isChatRow(row)) {
      message = tr('聊天连接暂不可用，请刷新重试。', 'Chat is temporarily unavailable. Refresh to retry.');
    } else if (row.omp) {
      message = row.omp.provider === 'pi'
        ? row.omp.kind === 'sub' ? tr('子代理只读。请在 Pi 终端管理任务。', 'Read-only child. Manage this task in Pi.')
          : tr('连接不可用，请在 Pi 中执行 /reload。', 'Connection unavailable. Run /reload in Pi.')
        : row.omp.state === 'parked'
        ? tr('会话已暂停，请先在 OMP 的 Agent Hub 恢复。', 'Resume this session in OMP Agent Hub to reply.')
        : row.omp.state === 'waiting' ? tr('请在 OMP 终端中完成当前交互。', 'Complete the current prompt in the OMP terminal.')
        : tr('当前只读。请检查扩展设置及 OMP 版本。', 'Read only. Check extension settings and the OMP version.');
    }
  }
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
  refresh.disabled = state.workspacePending || state.workspaceTerminalsLoading || m.installing;
  patchTerminalPart(card.querySelector('.term-counts'), terminalCounts(rows));
  const settings = card.querySelector('.term-setup');
  const setup = terminalSetup(m);
  if (settings._markup !== setup) {
    const active = document.activeElement;
    const tool = settings.contains(active) && active.closest('[data-tool]')?.dataset.tool;
    patchTerminalPart(settings, setup);
    if (tool) settings.querySelector(`[data-tool="${tool}"] .term-switch`)?.focus({ preventScroll: true });
  }
  const feedback = card.querySelector('.term-feedback');
  const hint = [m.focusError, m.installError, m.bridgeError, m.bridge?.install?.error, m.bridge?.piInstall?.error, agySetupError(m), state.workspaceTerminalsError,
    m.agentListUnavailable && tr('Agent 列表不可用，请检查 Orca 版本和读取权限。', 'Agent list unavailable. Check your Orca version and read access.')].filter(Boolean).join(' ');
  if (feedback.textContent !== hint) feedback.textContent = hint;
  const empty = card.querySelector('.term-empty');
  empty.hidden = rows.size > 0;
  if (!rows.size) empty.textContent = !state.workspaceTerminalsLoaded ? tr('正在读取终端…', 'Loading terminals…')
    : state.workspaceTerminalsError ? ''
    : tr('在当前工作区启动终端，再点刷新。', 'Open a terminal in this workspace, then refresh.');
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
    if (row.agy || row.omp) patchTerminalPart(el.querySelector('.term-family'), terminalFamily(row));
    updateTerminalLog(el.querySelector('.term-log'), row);
    if (row.omp || isChatRow(row)) updateTerminalComposer(el, row);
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
  if (!text || m.selected !== row.key || m.deliveries.get(row.key)?.busy) return;
  if (isChatRow(row)) {
    if (!chatWritable(row)) return;
    const delivery = { busy: true, message: tr('正在发送…', 'Sending…') };
    m.deliveries.set(row.key, delivery);
    updateTerminalCard();
    try {
      const result = await window.orca.plugin.request('panel.sendAgentMessage', {
        scope: terminalScope(),
        sessionId: row.term.orcaSessionId,
        text,
      }, { timeoutMs: 15000 });
      if (m !== terminalMonitor || m.deliveries.get(row.key) !== delivery) return;
      delivery.busy = false;
      if (result?.accepted) {
        m.drafts.delete(row.key);
        if (m.selected === row.key && $('term-draft')) $('term-draft').value = '';
        delivery.message = row.status === 'running'
          ? tr('已排队发送到 Orca 聊天', 'Queued for Orca chat')
          : tr('已发送到 Orca 聊天', 'Sent to Orca chat');
        setTimeout(() => {
          if (m === terminalMonitor && terminalViewVisible()) void loadWorkspaceTerminals(true);
        }, 600);
      } else {
        delivery.warning = true;
        delivery.message = tr('发送失败，请刷新并重试。', 'Not sent. Refresh and retry.') + (result?.error ? ` ${result.error}` : '');
      }
    } catch {
      if (m !== terminalMonitor || m.deliveries.get(row.key) !== delivery) return;
      delivery.busy = false;
      delivery.warning = true;
      delivery.message = tr('未确认送达。请先检查聊天窗口，避免重复发送。', 'Delivery unconfirmed. Check the chat tab before sending again.');
    }
    if (m === terminalMonitor) updateTerminalCard();
    return;
  }
  if (!ompWritable(row.omp)) return;
  const input = { scope: terminalScope(), ...ompTarget(row.omp) };
  const delivery = { busy: true, message: tr('正在发送…', 'Sending…') };
  m.deliveries.set(row.key, delivery);
  updateTerminalCard();
  try {
    const result = await window.orca.plugin.request('panel.queueOmpMessage', { ...input, text }, { timeoutMs: 5000 });
    if (m !== terminalMonitor || m.deliveries.get(row.key) !== delivery) return;
    if (result?.queued && result.requestId) {
      delivery.message = tr('已排队，等待扩展接收…', 'Queued. Waiting for the extension…');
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
  delivery.message = tr('未确认送达。请先检查终端，避免重复发送。', 'Delivery unconfirmed. Check the terminal before sending again.');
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
    delivery.message = receipt.pending ? tr('Pi 子代理已排队，尚未确认送达。', 'Queued for the Pi child. Delivery unconfirmed.')
      : delivery.receipt.provider === 'pi' ? tr('已提交给 Pi', 'Submitted to Pi') : tr('OMP 已接收', 'Accepted by OMP');
  } else {
    delivery.warning = true;
    delivery.message = tr('消息被拒绝，请检查目标会话。', 'Message declined. Check the selected session.');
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
      terminalMonitor.installError = '';
      void loadWorkspaceTerminals(true);
      void loadOmpSessions();
      void loadAgySessions();
    } else if (btn.closest('.term-tool')) {
      const provider = btn.closest('.term-tool').dataset.tool;
      const action = btn.dataset.toolAction;
      if (action === 'retry') {
        if (provider === terminalMonitor.failedProvider) terminalMonitor.installError = '';
        void (provider === 'agy' ? loadAgySessions() : loadOmpSessions());
      } else {
        const enable = action === 'update' || btn.getAttribute('aria-checked') === 'false';
        void (provider === 'agy' ? configureAgyHooks(enable) : configureOmpBridge(enable, provider));
      }
    } else if (btn.dataset.focusTerminal) void focusSessionTerminal(btn);
    else {
      const row = terminalMonitor.rows.get(btn.closest('.term-entry')?.dataset.key);
      if (!row) return;
      if (btn.hasAttribute('data-term-target')) {
        const target = terminalMonitor.rows.get(btn.dataset.termTarget);
        if (target && target !== row && terminalRoot(target) === terminalRoot(row)) selectTerminal(target);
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
        const set = branch ? m.expandedBranches : m.showQuiet;
        if (!set.delete(row.key)) set.add(row.key);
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

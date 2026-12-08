function tabBadge(id) {
  if (id === 'triage' && state.data && state.data.triage) {
    const d = state.data.triage;
    const changes = Array.isArray(d.pendingChanges) ? d.pendingChanges.length : 0;
    const conflicts = Array.isArray(d.conflicts) ? d.conflicts.length : (Array.isArray(d.openConflicts) ? d.openConflicts.length : 0);
    const reminders = Array.isArray(d.reminders) ? d.reminders.length : 0;
    const unharvested = Array.isArray(d.unharvested) ? d.unharvested.length : 0;
    const pendingCloseouts = (Array.isArray(d.closeoutJobs) ? d.closeoutJobs : []).filter((j) => !isJobDone(j)).length;
    const pendingHooks = (Array.isArray(d.hookJobs) ? d.hookJobs : []).filter((j) => !isJobDone(j)).length;
    const pendingCands = (Array.isArray(d.harvests) ? d.harvests : []).reduce(
      (acc, h) => acc + ((h && Array.isArray(h.candidates) ? h.candidates : []).filter(isHarvestCandidatePending).length),
      0,
    );
    return changes + conflicts + reminders + unharvested + pendingCloseouts + pendingHooks + pendingCands;
  }
  const c = state.overview && state.overview.counts;
  if (!c) return 0;
  if (id === 'triage') {
    return (Number(c.pendingChanges) || 0)
      + (Number(c.openConflicts) || 0)
      + (Number(c.openReminders) || 0)
      + (Number(c.pendingCloseouts) || 0)
      + (Number(c.unharvestedSessions) || 0);
  }
  if (id === 'kb') return (Number(c.constraints) || 0) + (Number(c.references) || 0) + (Number(c.episodic) || 0);
  if (id === 'telemetry') return (Number(c.lintP0) || 0) + (Number(c.lintP1) || 0) + (Number(c.lintP2) || 0);
  if (id === 'sessions') return (Number(c.workflowSessionsOpen) || 0) + (Number(c.managedAgentsActive) || 0) + (Number(c.hostSessions) || 0);
  if (id === 'codegraph') return 0;
  return 0;
}

function renderRefreshButton() {
  const btn = $('btn-refresh');
  if (!btn) return;
  if (state.refreshing) {
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.textContent = tr('刷新中…', 'Refreshing…');
    return;
  }
  btn.disabled = false;
  btn.removeAttribute('aria-busy');
  btn.textContent = state.refreshFeedback === 'ok'
    ? tr('已刷新', 'Refreshed')
    : tr('刷新', 'Refresh');
}

function extractWsPathBasename(rawPath) {
  if (typeof rawPath !== 'string') return '';
  const normalized = rawPath.trim().replace(/[\\/]+$/, '');
  if (!normalized || /^[A-Za-z]:$/.test(normalized)) return '';
  const parts = normalized.split(/[\\/]/).filter(Boolean);
  const last = parts[parts.length - 1] || '';
  return /^[A-Za-z]:$/.test(last) ? '' : last;
}

function formatWorkspaceHeaderMeta(st) {
  const ws = st && st.workspace;
  const project = ws && typeof ws.project === 'string' ? ws.project.trim() : '';
  const name = ws && typeof ws.name === 'string' ? ws.name.trim() : '';
  const branch = ws && typeof ws.branch === 'string' ? ws.branch.trim() : '';
  const path = ws && typeof ws.path === 'string' ? ws.path.trim() : '';
  const pathBase = extractWsPathBasename(path);

  let primary = 'Evolve Studio';
  if (project) {
    primary = project;
  } else if (name && (!branch || name !== branch)) {
    primary = name;
  } else if (pathBase && (!branch || pathBase !== branch)) {
    primary = pathBase;
  } else if (name) {
    primary = name;
  }

  const worktreeSub = name && name !== primary && name !== branch ? `/ ${name}` : '';
  const branchPill = branch && branch !== primary ? branch : '';

  const tipLines = [];
  if (project) {
    tipLines.push(`${tr('项目', 'Project')}: ${project}`);
  }
  if (name && name !== project && name !== branch) {
    tipLines.push(`${tr('工作区', 'Workspace')}: ${name}`);
  } else if (!project && name) {
    tipLines.push(`${tr('工作区', 'Workspace')}: ${name}`);
  }
  if (branch) {
    tipLines.push(`${tr('分支', 'Branch')}: ${branch}`);
  }
  if (path) {
    tipLines.push(`${tr('路径', 'Path')}: ${path}`);
  }
  if (st && st.state === 'connected') {
    const ver = st.version ? ` · Evolve ${st.version}` : '';
    tipLines.push(tr(`状态: 已连接${ver}`, `Status: Connected${ver}`));
  } else if (st && st.state === 'error') {
    tipLines.push(tr('状态: 连接异常', 'Status: Connection error'));
  } else {
    tipLines.push(tr('状态: 未连接', 'Status: Disconnected'));
  }

  return {
    primary,
    worktreeSub,
    branchPill,
    tooltip: tipLines.join('\n'),
  };
}

function renderHeader() {
  const st = state.status;
  const dot = $('status-dot');
  dot.className = 'dot ' + (st && st.state === 'connected' ? 'ok' : st && st.state === 'error' ? 'err' : '');
  const meta = formatWorkspaceHeaderMeta(st);
  $('ws-name').textContent = meta.primary;
  const sub = $('ws-worktree');
  if (sub) {
    if (meta.worktreeSub) {
      sub.textContent = meta.worktreeSub;
      sub.hidden = false;
    } else {
      sub.textContent = '';
      sub.hidden = true;
    }
  }
  const br = $('ws-branch');
  if (meta.branchPill) {
    br.textContent = meta.branchPill;
    br.hidden = false;
  } else {
    br.textContent = '';
    br.hidden = true;
  }
  const wsMetaEl = $('ws-meta');
  if (wsMetaEl) {
    if (meta.tooltip) {
      wsMetaEl.dataset.tip = meta.tooltip;
    } else {
      delete wsMetaEl.dataset.tip;
    }
    if (typeof activeTooltipTarget !== 'undefined' && activeTooltipTarget === wsMetaEl && tooltipEl && !tooltipEl.hidden) {
      tooltipEl.textContent = meta.tooltip;
    }
  }
  renderRefreshButton();
}

function renderTabs() {
  const nav = $('tabs');
  nav.innerHTML = TABS.map((t) => {
    const n = tabBadge(t.id);
    const label = state.lang === 'en' ? t.en : t.zh;
    return `<button type="button" class="tab ${state.tab === t.id ? 'active' : ''}" data-tab="${t.id}">
      <span>${label}</span>
      ${n > 0 ? `<span class="pill">${n}</span>` : ''}
    </button>`;
  }).join('');
  nav.querySelectorAll('.tab').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextTab = btn.dataset.tab;
      state.tab = nextTab;
      state.kbTopicDropdownOpen = false;
      state.kbTopicFilter = '';
      renderTabs();
      if (!state.tabDirty[nextTab] && state.data[nextTab]) {
        renderBody();
        return;
      }
      void loadActiveTab({ force: Boolean(state.tabDirty[nextTab] && state.data[nextTab]) });
    });
  });
}

function renderDisconnected() {
  const st = state.status;
  const body = $('body');
  body.innerHTML = `<div class="card">
    <div class="card-title">${st && st.state === 'error' ? tr('无法连接本机 Evolve 服务', 'Cannot connect to local Evolve backend') : tr('未连接到本地工作区', 'No local workspace connected')}</div>
    <div class="muted">${escapeHtml((st && st.error) || tr('请先在 Orca 左侧选择一个本地工作区，并确保本机已安装 self-evolving-workflow（evolve CLI）。', 'Select a local workspace in Orca and ensure self-evolving-workflow (evolve CLI) is installed.'))}</div>
    <div style="display:flex;gap:6px;">
      <button id="btn-retry" class="btn primary" type="button">${tr('重新连接', 'Reconnect')}</button>
    </div>
  </div>`;
  $('btn-retry').addEventListener('click', () => void reconnect());
}

const SNAPSHOT_STORAGE_KEY = 'panelSnapshotsV1';
const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_MEM_WORKSPACES = 4;
const MAX_STORED_WORKSPACES = 3;

const workspaceMemoryCache = new Map();
let persistedSnapshots = {};
let activeWsPath = '';
let tabLoadSeq = 0;
let prefetchGen = 0;
let prefetchTimer = null;
let sseMutationTimer = null;
let persistSnapshotTimer = null;
let refreshFeedbackTimer = null;

function getCurrentWsPath() {
  return (state.status && state.status.workspace && state.status.workspace.path) || activeWsPath || '';
}

function saveWorkspaceToMemory(wsPath) {
  if (!wsPath) return;
  if (workspaceMemoryCache.has(wsPath)) workspaceMemoryCache.delete(wsPath);
  workspaceMemoryCache.set(wsPath, {
    overview: state.overview,
    data: { ...state.data },
    wikiChanges: Array.isArray(state.wikiChanges) ? [...state.wikiChanges] : [],
    codeOverview: state.codeOverview,
    exportersLoaded: state.exportersLoaded,
    savedAt: Date.now(),
  });
  while (workspaceMemoryCache.size > MAX_MEM_WORKSPACES) {
    const oldest = workspaceMemoryCache.keys().next().value;
    if (oldest !== undefined) workspaceMemoryCache.delete(oldest);
  }
}

function hydrateWorkspaceSnapshot(wsPath) {
  if (!wsPath) return false;
  const mem = workspaceMemoryCache.get(wsPath);
  const src = mem || (persistedSnapshots && persistedSnapshots[wsPath]);
  if (!src || typeof src !== 'object') return false;
  if (typeof src.savedAt === 'number' && Date.now() - src.savedAt > SNAPSHOT_TTL_MS) return false;
  let restored = false;
  if (!state.overview && src.overview) {
    state.overview = src.overview;
    restored = true;
  }
  const srcData = src.data && typeof src.data === 'object' ? src.data : null;
  if (srcData) {
    for (const key of ['triage', 'kb', 'telemetry', 'exporters', 'sessions', 'codegraph', 'doctor']) {
      if (!state.data[key] && srcData[key]) {
        state.data[key] = srcData[key];
        restored = true;
      }
    }
  }
  if ((!state.wikiChanges || !state.wikiChanges.length) && Array.isArray(src.wikiChanges)) {
    state.wikiChanges = src.wikiChanges;
  }
  if (!state.codeOverview && src.codeOverview) {
    state.codeOverview = src.codeOverview;
    if (!state.data.codegraph) state.data.codegraph = [];
    restored = true;
  }
  if (src.exportersLoaded && Array.isArray(state.data.exporters)) {
    state.exportersLoaded = true;
  }
  return restored;
}

function buildPersistableSnapshot() {
  const data = {};
  if (state.data.triage) data.triage = state.data.triage;
  if (state.data.kb && !state.kbQuery && (state.kbPage || 1) === 1 && state.kbScope === 'local' && state.kbKind === 'all' && state.kbStatus === 'active' && state.kbTier === 'top' && !state.kbTopic && !state.kbWithinFuzzyId) {
    const rawResults = Array.isArray(state.data.kb.results) ? state.data.kb.results : [];
    data.kb = {
      ...state.data.kb,
      results: rawResults.slice(0, 20).map((it) => ({
        ...it,
        content: typeof it.content === 'string' ? it.content.slice(0, 240) : it.content,
        snippet: typeof it.snippet === 'string' ? it.snippet.slice(0, 200) : it.snippet,
      })),
    };
  }
  if (state.data.exporters) data.exporters = state.data.exporters;
  if (state.data.doctor) data.doctor = state.data.doctor;
  if (state.codeOverview) data.codegraph = [];
  const snap = {
    overview: state.overview || null,
    data,
    wikiChanges: Array.isArray(state.wikiChanges) ? state.wikiChanges.slice(0, 15).map((ch) => ({
      ...ch,
      before: typeof ch.before === 'string' ? ch.before.slice(0, 400) : ch.before,
      after: typeof ch.after === 'string' ? ch.after.slice(0, 400) : ch.after,
    })) : [],
    codeOverview: state.codeOverview || null,
    exportersLoaded: Boolean(state.exportersLoaded),
    savedAt: Date.now(),
  };
  try {
    if (JSON.stringify(snap).length > 48_000) {
      delete snap.data.kb;
      snap.wikiChanges = [];
      snap.codeOverview = null;
    }
    if (JSON.stringify(snap).length > 48_000) {
      delete snap.data.triage;
    }
  } catch {}
  return snap;
}

function applyBootstrapSnapshot(boot, force) {
  if (!boot || typeof boot !== 'object') return { overviewFresh: false, activeTabFresh: false };
  const snap = boot.snapshot && typeof boot.snapshot === 'object' ? boot.snapshot : {};
  const fresh = boot.fresh && typeof boot.fresh === 'object' ? boot.fresh : {};
  if (snap.overview) {
    state.overview = snap.overview;
  }
  if (snap.triage) {
    state.data.triage = snap.triage;
    if (!force && fresh.triage) state.tabDirty.triage = false;
  }
  if (Array.isArray(snap.wikiChanges)) {
    state.wikiChanges = snap.wikiChanges;
  }
  if (
    snap.kb
    && !state.kbQuery
    && (state.kbPage || 1) === 1
    && state.kbScope === 'local'
    && state.kbKind === 'all'
    && state.kbStatus === 'active'
    && (state.kbTier || 'top') === 'top'
    && !state.kbTopic
    && !state.kbWithinFuzzyId
  ) {
    state.data.kb = snap.kb;
    state.kbPagination = (snap.kb && snap.kb.pagination) || null;
    if (!force && fresh.kb) state.tabDirty.kb = false;
  }
  if (snap.sessions && !state.sessionAllProjects) {
    state.data.sessions = snap.sessions;
    if (!force && fresh.sessions) state.tabDirty.sessions = false;
  }
  if (snap.telemetry && state.telemetryScope === 'local' && !state.telemetrySince) {
    state.data.telemetry = snap.telemetry;
    if (!force && fresh.telemetry) state.tabDirty.telemetry = false;
  }
  if (snap.exporters) {
    state.data.exporters = Array.isArray(snap.exporters)
      ? snap.exporters
      : (Array.isArray(snap.exporters.exporters) ? snap.exporters.exporters : []);
    state.exportersLoaded = true;
  }
  if (snap.codeOverview) {
    state.codeOverview = snap.codeOverview;
    if (!state.data.codegraph) state.data.codegraph = [];
    if (!force && fresh.codegraph) state.tabDirty.codegraph = false;
  }
  if (snap.doctor) {
    state.data.doctor = snap.doctor;
    if (!force && fresh.doctor) state.tabDirty.doctor = false;
  }
  return {
    overviewFresh: Boolean(!force && fresh.overview && snap.overview),
    activeTabFresh: Boolean(!force && fresh[state.tab] && state.data[state.tab]),
  };
}

function schedulePersistSnapshot() {
  const wsPath = getCurrentWsPath();
  if (!wsPath) return;
  saveWorkspaceToMemory(wsPath);
  if (persistSnapshotTimer) clearTimeout(persistSnapshotTimer);
  persistSnapshotTimer = setTimeout(() => {
    persistSnapshotTimer = null;
    try {
      if (!window.orca || !window.orca.storage || typeof window.orca.storage.set !== 'function') return;
      const curPath = getCurrentWsPath();
      if (!curPath) return;
      const next = { ...(persistedSnapshots || {}) };
      next[curPath] = buildPersistableSnapshot();
      const entries = Object.entries(next)
        .filter(([, v]) => v && typeof v.savedAt === 'number' && Date.now() - v.savedAt <= SNAPSHOT_TTL_MS)
        .sort((a, b) => (b[1].savedAt || 0) - (a[1].savedAt || 0))
        .slice(0, MAX_STORED_WORKSPACES);
      persistedSnapshots = Object.fromEntries(entries);
      void window.orca.storage.set(SNAPSHOT_STORAGE_KEY, persistedSnapshots).catch(() => {});
    } catch {}
  }, 800);
}

function cancelIdlePrefetch() {
  prefetchGen += 1;
  if (prefetchTimer) {
    clearTimeout(prefetchTimer);
    prefetchTimer = null;
  }
}

function scheduleIdlePrefetch(wsPath) {
  if (!wsPath || !state.status || state.status.state !== 'connected') return;
  cancelIdlePrefetch();
  const gen = prefetchGen;
  prefetchTimer = setTimeout(() => {
    prefetchTimer = null;
    void runIdlePrefetch(wsPath, gen);
  }, 180);
}

async function prefetchOneTab(tabId, wsPath, gen) {
  if (gen !== prefetchGen || getCurrentWsPath() !== wsPath) return;
  if (!state.status || state.status.state !== 'connected') return;
  try {
    if (tabId === 'kb') {
      if (state.data.kb && !state.tabDirty.kb) return;
      if (state.kbQuery || (state.kbPage || 1) !== 1 || (state.kbTier || 'top') !== 'top' || state.kbTopic || state.kbWithinFuzzyId) return;
      const listed = await api('GET', '/api/v1/kb/list', {
        query: {
          scope: state.kbScope || 'local',
          limit: 40,
          page: 1,
          status: state.kbStatus || 'active',
          ...(state.kbKind && state.kbKind !== 'all' ? { kind: state.kbKind } : {}),
        },
      });
      if (gen !== prefetchGen || getCurrentWsPath() !== wsPath) return;
      state.data.kb = listed;
      state.kbPagination = (listed && listed.pagination) || null;
      state.tabDirty.kb = false;
    } else if (tabId === 'triage') {
      if (state.data.triage && !state.tabDirty.triage) return;
      const [triageRes, changesRes] = await Promise.allSettled([
        api('GET', '/api/v1/triage'),
        api('GET', '/api/v1/wiki/changes', { query: { scope: 'project' } }),
      ]);
      if (gen !== prefetchGen || getCurrentWsPath() !== wsPath) return;
      if (triageRes.status === 'fulfilled') {
        state.data.triage = triageRes.value;
        state.wikiChanges = changesRes.status === 'fulfilled' && Array.isArray(changesRes.value)
          ? changesRes.value
          : [];
        state.tabDirty.triage = false;
      }
    } else if (tabId === 'sessions') {
      if (state.data.sessions && !state.tabDirty.sessions) return;
      const sess = await api('GET', '/api/v1/sessions', {
        query: {
          ...(state.sessionAllProjects ? { allProjects: true } : {}),
          limit: 40,
        },
      });
      if (gen !== prefetchGen || getCurrentWsPath() !== wsPath) return;
      state.data.sessions = sess || {};
      state.tabDirty.sessions = false;
    } else if (tabId === 'doctor') {
      if (state.data.doctor && !state.tabDirty.doctor) return;
      const doc = await api('GET', '/api/v1/doctor');
      if (gen !== prefetchGen || getCurrentWsPath() !== wsPath) return;
      state.data.doctor = doc;
      state.tabDirty.doctor = false;
    } else if (tabId === 'codegraph') {
      if (!isFeatureSupported('codeOverview')) return;
      if (state.codeOverview && !state.tabDirty.codegraph) return;
      const ov = await api('GET', '/api/v1/code/overview');
      if (gen !== prefetchGen || getCurrentWsPath() !== wsPath) return;
      state.codeOverview = ov;
      if (!state.data.codegraph) state.data.codegraph = [];
      state.tabDirty.codegraph = false;
    } else if (tabId === 'telemetry') {
      if (state.data.telemetry && !state.tabDirty.telemetry) return;
      const tasks = [
        api('GET', '/api/v1/telemetry', { query: { scope: state.telemetryScope || 'local' } }),
        state.exportersLoaded ? Promise.resolve(null) : api('GET', '/api/v1/exporters'),
      ];
      const [telRes, expRes] = await Promise.allSettled(tasks);
      if (gen !== prefetchGen || getCurrentWsPath() !== wsPath) return;
      if (telRes.status === 'fulfilled') {
        state.data.telemetry = telRes.value;
        state.tabDirty.telemetry = false;
      }
      if (expRes.status === 'fulfilled' && expRes.value) {
        state.data.exporters = Array.isArray(expRes.value)
          ? expRes.value
          : (Array.isArray(expRes.value.exporters) ? expRes.value.exporters : []);
        state.exportersLoaded = true;
      }
    }
    if ((state.tab === tabId || (state.tab === 'telemetry' && (tabId === 'kb' || tabId === 'triage'))) && !isInteractiveFormActive()) {
      renderBody();
    }
    schedulePersistSnapshot();
  } catch {
    // Best-effort prefetch; errors surface when the user opens the tab
  }
}

async function runIdlePrefetch(wsPath, gen) {
  const priority = ['kb', 'triage', 'sessions', 'doctor', 'codegraph', 'telemetry'].filter((id) => id !== state.tab);
  for (let i = 0; i < priority.length; i += 2) {
    if (gen !== prefetchGen || getCurrentWsPath() !== wsPath) return;
    if (isInteractiveFormActive()) return;
    const batch = priority.slice(i, i + 2);
    await Promise.allSettled(batch.map((tabId) => prefetchOneTab(tabId, wsPath, gen)));
    if (i + 2 < priority.length) {
      await new Promise((r) => setTimeout(r, 60));
    }
  }
}

function renderBody() {
  const body = $('body');
  if (!state.status) {
    if (state.data[state.tab]) {
      const d = state.data[state.tab];
      const counts = state.overview && state.overview.counts;
      if (state.tab === 'triage') { renderTriageTab(body, d, counts); return; }
      if (state.tab === 'kb') { renderKbTab(body, d, counts); return; }
      if (state.tab === 'telemetry') { renderTelemetryTab(body, d, counts); return; }
      if (state.tab === 'sessions') { renderSessionsTab(body, d, counts); return; }
      if (state.tab === 'codegraph') { renderCodeGraphTab(body, d, counts); return; }
      if (state.tab === 'doctor') { renderDoctorTab(body, d, counts); return; }
    }
    body.innerHTML = `<div class="empty">${tr('正在连接本机 Evolve 服务…', 'Connecting to local Evolve backend…')}</div>`;
    return;
  }
  if (state.status.state !== 'connected') {
    renderDisconnected();
    return;
  }
  if (state.error) {
    body.innerHTML = `<div class="card">
      <div class="card-title">${tr('加载失败', 'Load Failed')}</div>
      <div class="muted">${escapeHtml(state.error)}</div>
    </div>`;
    return;
  }
  if (!state.data[state.tab] && (state.loading || state.tabDirty[state.tab])) {
    body.innerHTML = `<div class="empty">${tr('加载中…', 'Loading…')}</div>`;
    return;
  }

  const d = state.data[state.tab];
  const counts = state.overview && state.overview.counts;

  if (state.tab === 'triage') { renderTriageTab(body, d, counts); return; }
  if (state.tab === 'kb') { renderKbTab(body, d, counts); return; }
  if (state.tab === 'telemetry') { renderTelemetryTab(body, d, counts); return; }
  if (state.tab === 'sessions') { renderSessionsTab(body, d, counts); return; }
  if (state.tab === 'codegraph') { renderCodeGraphTab(body, d, counts); return; }
  if (state.tab === 'doctor') { renderDoctorTab(body, d, counts); return; }
}

let kbTopicsLoadingScope = '';

async function loadKbTopics(scope, force = false) {
  const targetScope = scope || 'local';
  if (!force && state.kbTopicsScope === targetScope && Array.isArray(state.kbTopics)) return;
  if (kbTopicsLoadingScope === targetScope) return;
  if (!isFeatureSupported('kbTierFilter')) return;
  kbTopicsLoadingScope = targetScope;
  const reqWs = getCurrentWsPath();
  try {
    let topics = null;
    try {
      const res = await api('GET', '/api/v1/kb/topics', {
        ...(force ? { bypassCache: true } : {}),
        query: { scope: targetScope },
      });
      if (res && Array.isArray(res.topics)) topics = res.topics;
    } catch {
      topics = [];
    }
    if (getCurrentWsPath() !== reqWs) return;
    state.kbTopics = Array.isArray(topics) ? topics : [];
    state.kbTopicsScope = targetScope;
    if (state.tab === 'kb' && !isInteractiveFormActive()) {
      renderBody();
    }
  } finally {
    if (kbTopicsLoadingScope === targetScope) kbTopicsLoadingScope = '';
  }
}

let workspaceTerminalsSeq = 0;
async function loadWorkspaceTerminals(force = false) {
  if (!window.orca || !window.orca.plugin || typeof window.orca.plugin.request !== 'function') return;
  const reqWs = getCurrentWsPath();
  const seq = ++workspaceTerminalsSeq;
  if (!state.workspaceTerminalsLoaded) {
    state.workspaceTerminalsLoading = true;
    if (state.tab === 'sessions' && state.sessionTier === 'terminals') renderBody();
  }
  try {
    const res = await window.orca.plugin.request('panel.listWorkspaceTerminals', { force: Boolean(force) }, { timeoutMs: 12000 });
    if (seq !== workspaceTerminalsSeq || getCurrentWsPath() !== reqWs) return;
    state.workspaceTerminalsLoaded = true;
    state.workspaceTerminalsAvailable = Boolean(res && res.available !== false);
    state.workspaceTerminals = Array.isArray(res && res.terminals) ? res.terminals : [];
    state.workspaceTerminalsError = (res && res.available === false && res.reason) ? String(res.reason) : null;
  } catch (err) {
    if (seq !== workspaceTerminalsSeq || getCurrentWsPath() !== reqWs) return;
    state.workspaceTerminalsLoaded = true;
    state.workspaceTerminalsAvailable = false;
    state.workspaceTerminalsError = err instanceof Error ? err.message : String(err);
  } finally {
    if (seq === workspaceTerminalsSeq && getCurrentWsPath() === reqWs) {
      state.workspaceTerminalsLoading = false;
      if (state.tab === 'sessions') renderBody();
    }
  }
}

async function loadActiveTab(opts = {}) {
  if (!state.status || state.status.state !== 'connected') {
    renderBody();
    return;
  }
  const reqTab = state.tab;
  const reqWs = getCurrentWsPath();
  const force = Boolean(opts && opts.force);
  const seq = ++tabLoadSeq;
  const reqExtra = force ? { bypassCache: true } : {};

  state.error = null;
  if (!state.data[reqTab]) {
    state.loading = true;
  }
  renderBody();
  try {
    if (reqTab === 'triage') {
      const [triageRes, changesRes] = await Promise.allSettled([
        api('GET', '/api/v1/triage', reqExtra),
        api('GET', '/api/v1/wiki/changes', { ...reqExtra, query: { scope: 'project' } }),
      ]);
      if (seq !== tabLoadSeq || getCurrentWsPath() !== reqWs) return;
      if (triageRes.status === 'rejected') throw triageRes.reason;
      state.data.triage = triageRes.value;
      state.wikiChanges = changesRes.status === 'fulfilled' && Array.isArray(changesRes.value)
        ? changesRes.value
        : [];
      renderTabs();
    } else if (reqTab === 'kb') {
      const canFilterTiers = isFeatureSupported('kbTierFilter');
      if (!canFilterTiers) sanitizeUnsupportedFeatureState();
      const kbParams = { scope: state.kbScope, limit: 40, page: state.kbPage || 1 };
      if (state.kbKind && state.kbKind !== 'all') kbParams.kind = state.kbKind;
      if (canFilterTiers) {
        if (state.kbWithinFuzzyId) {
          kbParams.withinFuzzyId = state.kbWithinFuzzyId;
        } else if (state.kbTier && state.kbTier !== 'top') {
          kbParams.tier = state.kbTier;
        }
        if (state.kbTopic) kbParams.topic = state.kbTopic;
        if (state.kbKind === 'all' || state.kbKind === 'episodic') {
          void loadKbTopics(state.kbScope, force);
        }
      }
      if (state.kbQuery) {
        const mode = state.kbSearchMode === 'context' ? 'context' : 'merged';
        const res = await api('GET', '/api/v1/kb/search', {
          ...reqExtra,
          query: {
            ...kbParams,
            q: state.kbQuery,
            mode,
            from: 'kb',
            ...(canFilterTiers && state.kbExpandFuzzy && !state.kbWithinFuzzyId ? { expandFuzzy: true } : {}),
          },
        });
        if (seq !== tabLoadSeq || getCurrentWsPath() !== reqWs) return;
        state.kbPagination = null;
        state.kbSearchBackend = (res && res.knowledge_backend && typeof res.knowledge_backend === 'object')
          ? res.knowledge_backend
          : null;
        if (mode === 'context') {
          const cList = Array.isArray(res && res.constraints) ? res.constraints : [];
          const rList = Array.isArray(res && res.references) ? res.references : [];
          const eList = Array.isArray(res && res.episodic) ? res.episodic : [];
          state.kbContextSummary = {
            constraints: cList.length,
            references: rList.length,
            episodic: eList.length,
            notice: typeof (res && res.constraints_notice) === 'string' ? res.constraints_notice : '',
          };
          state.data.kb = { results: [...cList, ...rList, ...eList] };
        } else {
          state.kbContextSummary = null;
          const results = Array.isArray(res && res.results)
            ? res.results.filter((item) => item.source !== 'code')
            : [];
          state.data.kb = { results };
        }
      } else {
        state.kbContextSummary = null;
        state.kbSearchBackend = null;
        const listed = await api('GET', '/api/v1/kb/list', {
          ...reqExtra,
          query: { ...kbParams, status: state.kbStatus || 'active' },
        });
        if (seq !== tabLoadSeq || getCurrentWsPath() !== reqWs) return;
        state.data.kb = listed;
        state.kbPagination = (listed && listed.pagination) || null;
      }
    } else if (reqTab === 'telemetry') {
      const sinceIso = resolveTelemetrySinceIso(state.telemetrySince);
      const needExporters = !state.exportersLoaded || force;
      const [telRes, expRes] = await Promise.allSettled([
        api('GET', '/api/v1/telemetry', {
          ...reqExtra,
          query: {
            scope: state.telemetryScope || 'local',
            ...(sinceIso ? { since: sinceIso } : {}),
          },
        }),
        needExporters ? api('GET', '/api/v1/exporters', reqExtra) : Promise.resolve(null),
      ]);
      if (seq !== tabLoadSeq || getCurrentWsPath() !== reqWs) return;
      if (telRes.status === 'rejected') throw telRes.reason;
      state.data.telemetry = telRes.value;
      if (needExporters && expRes.status === 'fulfilled' && expRes.value) {
        state.data.exporters = Array.isArray(expRes.value)
          ? expRes.value
          : (expRes.value && Array.isArray(expRes.value.exporters) ? expRes.value.exporters : []);
        state.exportersLoaded = true;
      }
    } else if (reqTab === 'sessions') {
      const tasks = [
        api('GET', '/api/v1/sessions', {
          ...reqExtra,
          query: {
            ...(state.sessionAllProjects ? { allProjects: true } : {}),
            limit: 40,
          },
        }),
        state.sessionTier === 'managed'
          ? api('GET', '/api/v1/sessions/managed', reqExtra).catch(() => null)
          : Promise.resolve(null),
        state.sessionTier === 'host' && (state.hostFilter || state.hostSignalsOnly)
          ? api('GET', '/api/v1/sessions/host', {
              ...reqExtra,
              query: {
                ...(state.hostFilter ? { host: state.hostFilter } : {}),
                ...(state.hostSignalsOnly ? { signalsOnly: true } : {}),
                ...(state.sessionAllProjects ? { allProjects: true } : {}),
                limit: 40,
              },
            }).catch(() => null)
          : Promise.resolve(null),
      ];
      const [sessRes, managedRes, hostFilterRes] = await Promise.allSettled(tasks);
      if (seq !== tabLoadSeq || getCurrentWsPath() !== reqWs) return;
      if (sessRes.status === 'rejected') throw sessRes.reason;
      const mergedSessions = sessRes.value || {};
      if (managedRes.status === 'fulfilled' && managedRes.value) {
        mergedSessions.managed = managedRes.value;
      }
      state.data.sessions = mergedSessions;
      state.data.hostSessionsOverride = (hostFilterRes.status === 'fulfilled' && Array.isArray(hostFilterRes.value))
        ? hostFilterRes.value
        : null;
      void loadWorkspaceTerminals(force);
    } else if (reqTab === 'codegraph') {
      const canOverview = isFeatureSupported('codeOverview');
      const needOverview = canOverview && (!state.codeOverview || state.tabDirty.codegraph || force);
      const tasks = [
        needOverview
          ? api('GET', '/api/v1/code/overview', reqExtra).catch(() => null)
          : Promise.resolve(canOverview ? state.codeOverview : null),
        state.codeQuery
          ? api('GET', '/api/v1/code/search', {
              ...reqExtra,
              query: {
                q: state.codeQuery,
                limit: 30,
                ...(state.codePathFilter ? { path: state.codePathFilter } : {}),
              },
            })
          : Promise.resolve([]),
      ];
      const [ovRes, hitsRes] = await Promise.allSettled(tasks);
      if (seq !== tabLoadSeq || getCurrentWsPath() !== reqWs) return;
      state.codeOverview = ovRes.status === 'fulfilled' ? ovRes.value : state.codeOverview;
      state.data.codegraph = hitsRes.status === 'fulfilled' && Array.isArray(hitsRes.value) ? hitsRes.value : [];
    } else if (reqTab === 'doctor') {
      const doc = await api('GET', '/api/v1/doctor', reqExtra);
      if (seq !== tabLoadSeq || getCurrentWsPath() !== reqWs) return;
      state.data.doctor = doc;
    }
    if (seq !== tabLoadSeq || getCurrentWsPath() !== reqWs) return;
    state.tabDirty[reqTab] = false;
    schedulePersistSnapshot();
  } catch (err) {
    if (seq === tabLoadSeq && state.tab === reqTab) {
      state.error = err instanceof Error ? err.message : String(err);
    }
  } finally {
    if (seq === tabLoadSeq && state.tab === reqTab) {
      state.loading = false;
      renderBody();
    }
  }
}

async function refreshAll(force = false, opts = {}) {
  const isManual = Boolean(opts && opts.manual);
  if (isManual && state.refreshing) return;
  if (isManual) {
    if (refreshFeedbackTimer) {
      clearTimeout(refreshFeedbackTimer);
      refreshFeedbackTimer = null;
    }
    state.refreshing = true;
    state.refreshFeedback = '';
    renderRefreshButton();
  }
  try {
    cancelIdlePrefetch();
    if (force) {
      markAllTabsDirty();
      state.skillLearningsCache = {};
      state.exportersLoaded = false;
      state.kbTopics = null;
      state.kbTopicsScope = '';
    }
    const hasExplicitStatus = Boolean(opts && opts.status);
    const needStatusCheck = !hasExplicitStatus && (
      !state.status
      || state.status.state !== 'connected'
      || Boolean(opts && opts.checkStatus)
    );
    let bootstrapFresh = { overviewFresh: false, activeTabFresh: false };
    if (hasExplicitStatus) {
      state.status = opts.status;
    } else if (needStatusCheck) {
      try {
        const boot = await window.orca.plugin.request('panel.bootstrap');
        if (boot && boot.status) {
          state.status = boot.status;
          bootstrapFresh = applyBootstrapSnapshot(boot, force);
        } else {
          state.status = await window.orca.plugin.request('panel.status');
        }
      } catch {
        try {
          state.status = await window.orca.plugin.request('panel.status');
        } catch (err) {
          state.error = err instanceof Error ? err.message : String(err);
        }
      }
    }
    const wsPath = (state.status && state.status.workspace && state.status.workspace.path) || '';
    if (wsPath) activeWsPath = wsPath;
    sanitizeUnsupportedFeatureState();
    renderHeader();

    if (!state.status || state.status.state !== 'connected') {
      state.overview = null;
      renderTabs();
      renderBody();
      return;
    }

    if (wsPath && !state.data[state.tab]) {
      hydrateWorkspaceSnapshot(wsPath);
    }

    renderTabs();
    if (state.data[state.tab]) {
      renderBody();
    }
    void loadActivityTasks();

    const overviewPromise = bootstrapFresh.overviewFresh
      ? Promise.resolve()
      : api('GET', '/api/v1/overview', force ? { bypassCache: true } : {})
          .then((ov) => {
            if (getCurrentWsPath() !== wsPath) return;
            state.overview = ov;
            renderTabs();
            if (state.tab === 'triage' && state.data.triage && !isInteractiveFormActive()) {
              renderBody();
            }
          })
          .catch(() => {
            if (getCurrentWsPath() !== wsPath) return;
            if (!state.overview) {
              state.overview = null;
              renderTabs();
            }
          });

    const tabPromise = bootstrapFresh.activeTabFresh
      ? Promise.resolve()
      : loadActiveTab({ force });
    await Promise.allSettled([overviewPromise, tabPromise]);
    if (getCurrentWsPath() !== wsPath) return;
    state.lastRefreshFinishedAt = Date.now();
    schedulePersistSnapshot();
    scheduleIdlePrefetch(wsPath);
  } finally {
    if (isManual) {
      state.refreshing = false;
      state.refreshFeedback = state.error ? '' : 'ok';
      renderRefreshButton();
      if (state.refreshFeedback === 'ok') {
        refreshFeedbackTimer = setTimeout(() => {
          refreshFeedbackTimer = null;
          state.refreshFeedback = '';
          renderRefreshButton();
        }, 1200);
      }
    }
  }
}

async function reconnect() {
  const retryBtn = $('btn-retry');
  if (retryBtn) {
    retryBtn.disabled = true;
    retryBtn.textContent = tr('重连中…', 'Reconnecting…');
  }
  markAllTabsDirty();
  try {
    const nextStatus = await window.orca.plugin.request('panel.reconnect', {});
    await refreshAll(true, { status: nextStatus });
  } catch (err) {
    state.status = {
      ...(state.status || {}),
      state: 'error',
      error: err instanceof Error ? err.message : String(err),
    };
    renderHeader();
    renderBody();
  }
}

$('btn-refresh').addEventListener('click', () => void refreshAll(true, { checkStatus: true, manual: true }));
$('btn-activity').addEventListener('click', () => {
  if (state.activity.open) closeActivityDrawer();
  else openActivityDrawer();
});
$('activity-close').addEventListener('click', () => closeActivityDrawer());
$('activity-backdrop').addEventListener('click', (e) => {
  if (e.target === $('activity-backdrop')) closeActivityDrawer();
});
$('activity-refresh').addEventListener('click', () => void loadActivityTasks());
$('activity-clear').addEventListener('click', async () => {
  try {
    await window.orca.plugin.request('panel.clearTasks', {});
    await loadActivityTasks();
  } catch {}
});
$('btn-cmdk').addEventListener('click', () => openCommandBar());
$('cmd-close').addEventListener('click', () => closeCommandBar());
$('cmd-backdrop').addEventListener('click', (e) => {
  if (e.target === $('cmd-backdrop')) closeCommandBar();
});
$('cmd-input').addEventListener('input', (e) => {
  const val = e.target.value;
  clearTimeout(cmdDebounceTimer);
  cmdDebounceTimer = setTimeout(() => void runCommandBarSearch(val), 180);
});
$('cmd-input').addEventListener('keydown', (e) => {
  const flat = getCmdFlatItems();
  if (e.key === 'Escape') {
    e.preventDefault();
    closeCommandBar();
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (flat.length) {
      state.cmdBar.activeIndex = (state.cmdBar.activeIndex + 1) % flat.length;
      renderCommandBarList();
    }
  } else if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (flat.length) {
      state.cmdBar.activeIndex = (state.cmdBar.activeIndex - 1 + flat.length) % flat.length;
      renderCommandBarList();
    }
  } else if (e.key === 'Enter') {
    e.preventDefault();
    selectCmdItem(state.cmdBar.activeIndex);
  }
});
const agentLaunchCloseBtn = $('agent-launch-close');
if (agentLaunchCloseBtn) {
  agentLaunchCloseBtn.addEventListener('click', closeLaunchAgentModal);
}
const agentLaunchBackdrop = $('agent-launch-backdrop');
if (agentLaunchBackdrop) {
  agentLaunchBackdrop.addEventListener('click', (e) => {
    if (e.target === e.currentTarget && !state.agentLaunch.launching) closeLaunchAgentModal();
  });
}
const artifactCloseBtn = $('artifact-close');
if (artifactCloseBtn) {
  artifactCloseBtn.addEventListener('click', () => {
    if (typeof closeArtifactModal === 'function') closeArtifactModal();
  });
}
const artifactBackdrop = $('artifact-backdrop');
if (artifactBackdrop) {
  artifactBackdrop.addEventListener('click', (e) => {
    if (e.target === e.currentTarget && typeof closeArtifactModal === 'function') closeArtifactModal();
  });
}
const artifactTargetLangSel = $('artifact-target-lang');
if (artifactTargetLangSel) {
  artifactTargetLangSel.addEventListener('change', () => {
    if (!state.artifactModal) return;
    const fallbackLang = typeof getDefaultArtifactTargetLang === 'function' ? getDefaultArtifactTargetLang() : 'zh-CN';
    const nextLang = artifactTargetLangSel.value || fallbackLang;
    state.artifactModal.targetLang = nextLang;
    state.artifactModal.translateError = null;
    state.artifactModal.view = (state.artifactModal.translations && state.artifactModal.translations[nextLang]) ? 'translated' : 'original';
    if (typeof renderArtifactModal === 'function') renderArtifactModal();
  });
}
const artifactTranslateBtn = $('artifact-translate-btn');
if (artifactTranslateBtn) {
  artifactTranslateBtn.addEventListener('click', () => {
    if (typeof translateActiveArtifact === 'function') void translateActiveArtifact();
  });
}
const artifactToggleViewBtn = $('artifact-toggle-view');
if (artifactToggleViewBtn) {
  artifactToggleViewBtn.addEventListener('click', () => {
    const m = state.artifactModal;
    if (!m || !m.open) return;
    const fallbackLang = typeof getDefaultArtifactTargetLang === 'function' ? getDefaultArtifactTargetLang() : 'zh-CN';
    const lang = m.targetLang || fallbackLang;
    if (!m.translations || !m.translations[lang]) return;
    m.view = m.view === 'translated' ? 'original' : 'translated';
    if (typeof renderArtifactModal === 'function') renderArtifactModal();
  });
}
const artifactToggleRawBtn = $('artifact-toggle-raw');
if (artifactToggleRawBtn) {
  artifactToggleRawBtn.addEventListener('click', () => {
    const m = state.artifactModal;
    if (!m || !m.open) return;
    m.rawMode = !m.rawMode;
    if (typeof renderArtifactModal === 'function') renderArtifactModal();
  });
}
const artifactModalBody = $('artifact-modal-body');
if (artifactModalBody) {
  artifactModalBody.addEventListener('click', (e) => {
    const link = e.target && typeof e.target.closest === 'function' ? e.target.closest('a[data-ext-url]') : null;
    if (!link) return;
    const url = link.dataset && link.dataset.extUrl;
    if (url && window.orca && window.orca.shell && typeof window.orca.shell.openExternal === 'function') {
      e.preventDefault();
      void window.orca.shell.openExternal(url).catch(() => {});
    }
  });
}
const artifactCopyBtn = $('artifact-copy-btn');
if (artifactCopyBtn) {
  artifactCopyBtn.addEventListener('click', () => {
    if (typeof copyActiveArtifactText === 'function') void copyActiveArtifactText();
  });
}
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (state.cmdBar.open) closeCommandBar();
    else openCommandBar();
  } else if (e.key === 'Escape' && state.artifactModal && state.artifactModal.open) {
    if (typeof closeArtifactModal === 'function') closeArtifactModal();
  } else if (e.key === 'Escape' && state.agentLaunch && state.agentLaunch.open) {
    if (state.agentLaunch.modelDropdownOpen) {
      closeModelDropdown(true);
    } else if (!state.agentLaunch.launching) {
      closeLaunchAgentModal();
    }
  } else if (e.key === 'Escape' && state.activity.open) {
    closeActivityDrawer();
  } else if (e.key === 'Escape' && state.cmdBar.open) {
    closeCommandBar();
  } else if (e.key === 'Escape' && state.kbTopicDropdownOpen) {
    state.kbTopicDropdownOpen = false;
    state.kbTopicFilter = '';
    renderBody();
  } else if (e.key === 'Escape') {
    closeAllSkillActionMenus(null);
  }
});
document.addEventListener('click', (e) => {
  if (typeof document.querySelectorAll === 'function') {
    const insideSkillMenu = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-skill-menu]') : null;
    if (!insideSkillMenu) closeAllSkillActionMenus(null);
  }
  if (state.agentLaunch && state.agentLaunch.modelDropdownOpen) {
    const modelPicker = $('agent-launch-model-picker');
    if (!modelPicker || typeof modelPicker.contains !== 'function' || !e.target || !modelPicker.contains(e.target)) {
      closeModelDropdown(false);
    }
  }
  if (!state.kbTopicDropdownOpen) return;
  const picker = $('kb-topic-picker');
  if (picker && typeof picker.contains === 'function' && e.target && picker.contains(e.target)) return;
  state.kbTopicDropdownOpen = false;
  state.kbTopicFilter = '';
  renderBody();
});
window.addEventListener('resize', () => {
  if (state.agentLaunch && state.agentLaunch.open && state.agentLaunch.modelDropdownOpen) {
    positionModelPopover();
  }
});

window.orca.plugin.on('backend.status', (next) => {
  state.status = next;
  renderHeader();
  renderBody();
});
window.orca.plugin.on('workspace.switched', (nextWs) => {
  cancelIdlePrefetch();
  const prevPath = getCurrentWsPath();
  if (prevPath) saveWorkspaceToMemory(prevPath);
  const nextPath = (nextWs && nextWs.path) || '';
  activeWsPath = nextPath;
  state.overview = null;
  state.data = {};
  state.wikiChanges = [];
  state.notice = null;
  state.kbDetail = null;
  state.kbFormMode = null;
  state.kbStagedChange = null;
  state.kbContextSummary = null;
  state.kbSearchBackend = null;
  state.kbPage = 1;
  state.kbTier = 'top';
  state.kbTopic = '';
  state.kbTopicDropdownOpen = false;
  state.kbTopicFilter = '';
  state.kbWithinFuzzyId = '';
  state.kbWithinFuzzyLabel = '';
  state.kbExpandFuzzy = false;
  state.kbTopics = null;
  state.kbTopicsScope = '';
  state.codeOverview = null;
  state.codePathFilter = '';
  state.codeSelected = null;
  state.codeBreadcrumbs = [];
  state.wfDetail = null;
  state.wfSelectedStepId = null;
  state.wfArtifact = null;
  state.managedDetailId = null;
  state.agentLogs = [];
  state.modelFormOpen = false;
  state.llmProbeResult = null;
  state.skillStatus = null;
  state.skillLinks = null;
  state.skillValidate = null;
  state.skillLearnings = null;
  state.skillLearningsCache = {};
  state.skillCachedFlags = { status: false, links: false, validate: false };
  state.skillError = null;
  state.skillUpdateConfirm = false;
  state.skillUpdateResult = null;
  state.exportersLoaded = false;
  markAllTabsDirty();
  state.hostDetail = null;
  state.hostSearchResults = null;
  state.workspaceTerminals = [];
  state.workspaceTerminalsLoaded = false;
  state.workspaceTerminalsAvailable = true;
  state.workspaceTerminalsLoading = false;
  state.workspaceTerminalsError = null;
  state.exportResult = null;
  state.telemetryShowResolvedConflicts = false;
  state.closeoutFilter = 'pending';
  state.candidateFilter = 'pending';
  state.hookJobFilter = 'pending';
  state.triageOpen = { diffId: null, publishKey: null, routeKey: null, conflictId: null };
  state.conflictItemCache = {};
  state.conflictView.collapsedGroups = {};
  state.conflictView.confirmBatchKey = null;
  state.conflictView.batchBusy = false;
  state.conflictView.batchProgress = '';
  state.agentLaunch.modelsCache = {};
  if (state.agentLaunch.open) closeLaunchAgentModal();
  if (state.artifactModal && state.artifactModal.open) closeArtifactModal();
  if (nextPath) {
    if (state.status && nextWs) {
      state.status = { ...state.status, workspace: nextWs };
      renderHeader();
    }
    if (hydrateWorkspaceSnapshot(nextPath)) {
      renderTabs();
      renderBody();
    }
  }
  void refreshAll(true, { checkStatus: true });
});
window.orca.plugin.on('panel.event', (payload) => {
  if (payload && payload.event === 'task') {
    applyActivitySnapshot(payload.data);
    return;
  }
  if (payload && payload.event === 'agent') {
    const line = typeof payload.data === 'object' && payload.data
      ? JSON.stringify(payload.data)
      : String(payload.data ?? '');
    if (line) {
      state.agentLogs = [...state.agentLogs.slice(-149), line];
    }
    if (state.tab === 'sessions' && state.sessionTier === 'managed' && !isInteractiveFormActive()) {
      renderBody();
    }
    return;
  }
  markDirtyForMutation(payload && payload.data);
  if (isInteractiveFormActive()) {
    state.sseRefreshPending = true;
    return;
  }
  state.sseRefreshPending = false;
  if (sseMutationTimer) clearTimeout(sseMutationTimer);
  sseMutationTimer = setTimeout(() => {
    sseMutationTimer = null;
    if (isInteractiveFormActive()) {
      state.sseRefreshPending = true;
      return;
    }
    const now = Date.now();
    if (now - state.lastLocalMutationAt < 1200 && state.lastRefreshFinishedAt >= state.lastLocalMutationAt) {
      return;
    }
    void refreshAll(false);
  }, 350);
});
window.orca.plugin.on('panel.command', (payload) => {
  const cmd = payload && payload.command;
  if (cmd === 'quick-search') {
    openCommandBar();
  } else if (cmd === 'focus-triage') {
    state.tab = 'triage';
    renderTabs();
    void refreshAll();
  } else if (cmd === 'refresh') {
    void refreshAll(true, { checkStatus: true, manual: true });
  }
});

applyStaticI18n();
(async () => {
  try {
    const hasSettings = Boolean(window.orca && window.orca.settings && typeof window.orca.settings.get === 'function');
    const hasStorage = Boolean(window.orca && window.orca.storage && typeof window.orca.storage.get === 'function');
    const [
      settingLang,
      storedLang,
      savedLayout,
      savedTriageLayout,
      savedTriageCollapsed,
      savedTelemetryLayout,
      savedTelemetryCollapsed,
      savedDoctorLayout,
      savedSnapshots,
      savedAgentLaunchPref,
    ] = await Promise.all([
      hasSettings ? window.orca.settings.get('language').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('uiLanguage').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('codeGraphLayout').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('triageLayout').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('triageCollapsed').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('telemetryLayout').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('telemetryCollapsed').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('doctorLayout').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get(SNAPSHOT_STORAGE_KEY).catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('orcaAgentLaunchPref').catch(() => null) : Promise.resolve(null),
    ]);

    let savedLang = settingLang;
    if ((!savedLang || savedLang === 'auto') && (storedLang === 'zh-CN' || storedLang === 'en' || storedLang === 'auto')) {
      savedLang = storedLang;
    }
    if (savedLang === 'zh-CN' || savedLang === 'en' || savedLang === 'auto') {
      state.langPref = savedLang;
      state.lang = resolveUiLang(savedLang);
      applyStaticI18n();
      renderTabs();
    }

    if (savedLayout && typeof savedLayout === 'object' && !Array.isArray(savedLayout)) {
      state.codeLayout = normalizeModuleLayout(savedLayout, CODE_MODULE_DEFAULTS);
      if (state.tab === 'codegraph' && state.codeOverview) renderBody();
    }

    if (savedTriageLayout || savedTriageCollapsed) {
      state.triageLayout = normalizeModuleLayout(savedTriageLayout, TRIAGE_MODULE_DEFAULTS, savedTriageCollapsed);
      if (state.tab === 'triage' && state.data.triage) renderBody();
    }

    if (savedTelemetryLayout || savedTelemetryCollapsed) {
      state.telemetryLayout = normalizeModuleLayout(savedTelemetryLayout, TELEMETRY_MODULE_DEFAULTS, savedTelemetryCollapsed);
      if (state.tab === 'telemetry' && state.data.telemetry) renderBody();
    }

    if (savedDoctorLayout && typeof savedDoctorLayout === 'object' && !Array.isArray(savedDoctorLayout)) {
      state.doctorLayout = normalizeModuleLayout(savedDoctorLayout, DOCTOR_MODULE_DEFAULTS);
      if (state.tab === 'doctor' && state.data.doctor) renderBody();
    }

    await hydrateAgentLaunchPrefFromStores(savedAgentLaunchPref);

    if (savedSnapshots && typeof savedSnapshots === 'object' && !Array.isArray(savedSnapshots)) {
      persistedSnapshots = savedSnapshots;
      const wsPath = getCurrentWsPath();
      if (wsPath && !state.data[state.tab] && hydrateWorkspaceSnapshot(wsPath)) {
        renderTabs();
        renderBody();
      }
    }
  } catch {}
})();
void refreshAll(false, { checkStatus: true });

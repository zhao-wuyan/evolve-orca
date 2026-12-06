async function loadSkillGovernance(force = false) {
  if (state.skillLoading) return;
  if (!force && state.skillStatus && state.skillLinks) return;
  state.skillLoading = true;
  state.skillError = null;
  renderBody();
  try {
    const [stRes, linkRes] = await Promise.allSettled([
      runCliJsonAction({ action: 'skill-status', ...(force ? { force: true } : {}) }, 45000),
      runCliJsonAction({ action: 'skill-link-status', ...(force ? { force: true } : {}) }, 45000),
    ]);
    if (stRes.status === 'fulfilled') {
      state.skillStatus = stRes.value.data;
      state.skillCachedFlags.status = Boolean(stRes.value.raw && stRes.value.raw.cached);
    }
    if (linkRes.status === 'fulfilled') {
      state.skillLinks = linkRes.value.data;
      state.skillCachedFlags.links = Boolean(linkRes.value.raw && linkRes.value.raw.cached);
    }
    if (stRes.status === 'rejected' && linkRes.status === 'rejected') {
      const err = stRes.reason || linkRes.reason;
      state.skillError = err instanceof Error ? err.message : String(err);
    }
  } catch (err) {
    state.skillError = err instanceof Error ? err.message : String(err);
  } finally {
    state.skillLoading = false;
    renderBody();
  }
}

async function openSessionTarget(sessionId, tier = 'workflow', hostName = undefined) {
  if (!sessionId) return;
  state.tab = 'sessions';
  state.sessionTier = tier;
  renderTabs();
  if (!state.data.sessions) {
    await loadActiveTab();
  }
  if (tier === 'workflow') {
    state.wfArtifact = null;
    state.wfDetail = { loading: true, error: null, id: sessionId, data: null };
    renderBody();
    try {
      const data = await api('GET', '/api/v1/sessions/workflow', { query: { id: sessionId } });
      state.wfDetail = { loading: false, error: null, id: sessionId, data };
    } catch (err) {
      state.wfDetail = { loading: false, error: err instanceof Error ? err.message : String(err), id: sessionId, data: null };
    }
    renderBody();
  } else if (tier === 'managed') {
    state.managedDetailId = sessionId;
    renderBody();
  } else if (tier === 'host') {
    state.hostDetail = { loading: true, error: null, session: sessionId, host: hostName, page: 1, includeTools: state.hostIncludeTools, data: null };
    renderBody();
    try {
      const data = await api('GET', '/api/v1/sessions/host/show', {
        query: {
          session: sessionId,
          ...(hostName ? { host: hostName } : {}),
          ...(state.sessionAllProjects ? { allProjects: true } : {}),
          ...(state.hostIncludeTools ? { includeTools: true } : {}),
          limit: 30,
          page: 1,
        },
      });
      state.hostDetail = { loading: false, error: null, session: sessionId, host: hostName || (data && data.host), page: 1, includeTools: state.hostIncludeTools, data };
    } catch (err) {
      state.hostDetail = { loading: false, error: err instanceof Error ? err.message : String(err), session: sessionId, host: hostName, page: 1, includeTools: state.hostIncludeTools, data: null };
    }
    renderBody();
  }
}

function renderNoticeBanner() {
  if (!state.notice) return '';
  return `<div class="notice ${state.notice.tone}">
    <div style="min-width:0;flex:1;">
      <div style="font-weight:600;${state.notice.detail ? 'margin-bottom:2px;' : ''}">${escapeHtml(state.notice.title)}</div>
      ${state.notice.detail ? `<div class="muted mono" style="white-space:pre-wrap;">${escapeHtml(state.notice.detail)}</div>` : ''}
    </div>
    <button class="btn sm ghost" type="button" id="btn-close-notice" style="padding:0 6px;">×</button>
  </div>`;
}

function bindNoticeClose() {
  const btn = $('btn-close-notice');
  if (btn) {
    btn.addEventListener('click', () => {
      state.notice = null;
      renderBody();
    });
  }
}

async function openKbItem(target) {
  const id = typeof target === 'string' ? target : (target && target.id);
  if (!id) return;
  const scope = (typeof target === 'object' && target.scope) ? target.scope : state.kbScope;
  const kind = (typeof target === 'object' && target.kind && target.kind !== 'all') ? target.kind : undefined;
  const switchingTab = state.tab !== 'kb';
  state.tab = 'kb';
  state.kbDetail = { loading: true, error: null, id, scope, kind, data: null, editing: false, confirmDelete: false };
  renderTabs();
  renderBody();
  if (switchingTab && !state.data.kb) {
    void loadActiveTab();
  }
  try {
    const query = { id, resolved: true };
    if (scope) query.scope = scope;
    if (kind) query.kind = kind;
    const detail = await api('GET', '/api/v1/kb/item', { query });
    if (state.kbDetail && state.kbDetail.id === id) {
      state.kbDetail = { loading: false, error: null, id, scope, kind, data: detail, editing: false, confirmDelete: false };
      renderBody();
    }
  } catch (err) {
    if (state.kbDetail && state.kbDetail.id === id) {
      state.kbDetail.loading = false;
      state.kbDetail.error = err instanceof Error ? err.message : String(err);
      renderBody();
    }
  }
}

function normalizeNeighborList(raw) {
  const list = Array.isArray(raw)
    ? raw
    : (raw && (Array.isArray(raw.nodes) ? raw.nodes : Array.isArray(raw.neighbors) ? raw.neighbors : Array.isArray(raw.items) ? raw.items : [])) || [];
  return list
    .map((item) => (item && item.node ? item.node : item))
    .filter((n) => n && typeof n === 'object' && n.id);
}

function shortLabel(str, maxLen) {
  const s = String(str || '');
  if (s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1)}…`;
}

const GENERIC_EPISODIC_TITLES = new Set([
  'verified_fix',
  'work_fact',
  'work_method',
  'decision',
  'error',
  'correction',
  'preference',
  'episodic',
]);

function formatKbTitle(item) {
  if (!item) return '';
  const rawTitle = String(item.title || '').trim();
  if (rawTitle && !GENERIC_EPISODIC_TITLES.has(rawTitle.toLowerCase())) {
    return rawTitle;
  }
  const text = String(item.content || item.snippet || '').replace(/\s+/g, ' ').trim();
  if (!text) return rawTitle || String(item.id || '');
  const firstSentence = text.split(/[。！？\n]/)[0].trim();
  return shortLabel(firstSentence || text, 68);
}

function statusPillClass(status) {
  const s = String(status || '').toLowerCase();
  if (s === 'completed' || s === 'done' || s === 'active' || s === 'ready') return 'ok';
  if (s === 'failed' || s === 'error' || s === 'blocked') return 'err';
  if (s === 'running' || s === 'pending' || s === 'open' || s === 'needs_review') return 'warn';
  return '';
}

async function openCodeSymbol(symbolId, fallbackFilePath, fromBreadcrumbIndex) {
  if (!symbolId) {
    if (fallbackFilePath) void openFileInOrca(fallbackFilePath);
    return;
  }
  const depth = state.codeDepth || 1;
  state.tab = 'codegraph';
  state.codeSelected = { loading: true, error: null, id: symbolId, depth, symbol: null, callers: [], callees: [] };
  renderTabs();
  renderBody();
  try {
    const [symRes, callersRes, calleesRes] = await Promise.allSettled([
      api('GET', '/api/v1/code/symbol', { query: { id: symbolId } }),
      api('GET', '/api/v1/code/neighbors', { query: { id: symbolId, direction: 'callers', depth } }),
      api('GET', '/api/v1/code/neighbors', { query: { id: symbolId, direction: 'callees', depth } }),
    ]);
    if (!state.codeSelected || state.codeSelected.id !== symbolId) return;
    if (symRes.status !== 'fulfilled' || !symRes.value) {
      const reason = symRes.status === 'rejected' && symRes.reason instanceof Error
        ? symRes.reason.message
        : tr('未能读取该符号详情', 'Failed to load symbol details');
      state.codeSelected = { loading: false, error: reason, id: symbolId, depth, symbol: null, callers: [], callees: [] };
      renderBody();
      return;
    }
    const sym = symRes.value.symbol || symRes.value;
    const callers = callersRes.status === 'fulfilled' ? normalizeNeighborList(callersRes.value) : [];
    const callees = calleesRes.status === 'fulfilled' ? normalizeNeighborList(calleesRes.value) : [];
    const label = symbolLabel(sym, symbolId);
    if (typeof fromBreadcrumbIndex === 'number' && fromBreadcrumbIndex >= 0) {
      state.codeBreadcrumbs = state.codeBreadcrumbs.slice(0, fromBreadcrumbIndex + 1);
    } else {
      const existingIdx = state.codeBreadcrumbs.findIndex((b) => b.id === symbolId);
      if (existingIdx !== -1) {
        state.codeBreadcrumbs = state.codeBreadcrumbs.slice(0, existingIdx + 1);
      } else {
        state.codeBreadcrumbs = [...state.codeBreadcrumbs.slice(-7), { id: symbolId, name: label }];
      }
    }
    state.codeSelected = { loading: false, error: null, id: symbolId, depth, symbol: sym, callers, callees };
    renderBody();
  } catch (err) {
    if (state.codeSelected && state.codeSelected.id === symbolId) {
      state.codeSelected = { loading: false, error: err instanceof Error ? err.message : String(err), id: symbolId, depth, symbol: null, callers: [], callees: [] };
      renderBody();
    }
  }
}

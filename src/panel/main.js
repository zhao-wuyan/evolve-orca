function tabBadge(id) {
  const c = state.overview && state.overview.counts;
  if (!c) return 0;
  if (id === 'triage') return c.pendingChanges + c.openConflicts + c.openReminders + c.pendingCloseouts + c.unharvestedSessions;
  if (id === 'kb') return c.constraints + c.references + c.episodic;
  if (id === 'telemetry') return c.lintP0 + c.lintP1 + c.lintP2;
  if (id === 'sessions') return c.workflowSessionsOpen + c.managedAgentsActive + c.hostSessions;
  if (id === 'codegraph') return 0;
  return 0;
}

function renderHeader() {
  const st = state.status;
  const dot = $('status-dot');
  dot.className = 'dot ' + (st && st.state === 'connected' ? 'ok' : st && st.state === 'error' ? 'err' : '');
  const ws = st && st.workspace;
  $('ws-name').textContent = (ws && ws.name) || 'Evolve Studio';
  const br = $('ws-branch');
  if (ws && ws.branch) {
    br.textContent = ws.branch;
    br.hidden = false;
  } else {
    br.hidden = true;
  }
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
      renderTabs();
      if (!state.tabDirty[nextTab] && state.data[nextTab]) {
        renderBody();
        return;
      }
      void loadActiveTab();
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

function renderBody() {
  const body = $('body');
  if (!state.status || state.status.state !== 'connected') {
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
  if (state.loading && !state.data[state.tab]) {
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

async function loadActiveTab() {
  if (!state.status || state.status.state !== 'connected') {
    renderBody();
    return;
  }
  state.loading = true;
  state.error = null;
  renderBody();
  try {
    if (state.tab === 'triage') {
      const [triageRes, changesRes] = await Promise.allSettled([
        api('GET', '/api/v1/triage'),
        api('GET', '/api/v1/wiki/changes', { query: { scope: 'project' } }),
      ]);
      if (triageRes.status === 'rejected') throw triageRes.reason;
      state.data.triage = triageRes.value;
      state.wikiChanges = changesRes.status === 'fulfilled' && Array.isArray(changesRes.value)
        ? changesRes.value
        : [];
    } else if (state.tab === 'kb') {
      const kbParams = { scope: state.kbScope, limit: 40, page: state.kbPage || 1 };
      if (state.kbKind && state.kbKind !== 'all') kbParams.kind = state.kbKind;
      if (state.kbQuery) {
        const mode = state.kbSearchMode === 'context' ? 'context' : 'merged';
        const res = await api('GET', '/api/v1/kb/search', {
          query: { ...kbParams, q: state.kbQuery, mode, from: 'kb' },
        });
        state.kbPagination = null;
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
        const listed = await api('GET', '/api/v1/kb/list', {
          query: { ...kbParams, status: state.kbStatus || 'active' },
        });
        state.data.kb = listed;
        state.kbPagination = (listed && listed.pagination) || null;
      }
    } else if (state.tab === 'telemetry') {
      const sinceIso = state.telemetrySince === '7d'
        ? new Date(Date.now() - 7 * 86400_000).toISOString()
        : state.telemetrySince === '30d'
        ? new Date(Date.now() - 30 * 86400_000).toISOString()
        : undefined;
      const [telRes, expRes] = await Promise.allSettled([
        api('GET', '/api/v1/telemetry', {
          query: {
            scope: state.telemetryScope || 'local',
            ...(sinceIso ? { since: sinceIso } : {}),
          },
        }),
        api('GET', '/api/v1/exporters'),
      ]);
      if (telRes.status === 'rejected') throw telRes.reason;
      state.data.telemetry = telRes.value;
      if (expRes.status === 'fulfilled') {
        state.data.exporters = Array.isArray(expRes.value)
          ? expRes.value
          : (expRes.value && Array.isArray(expRes.value.exporters) ? expRes.value.exporters : []);
      }
    } else if (state.tab === 'sessions') {
      const tasks = [
        api('GET', '/api/v1/sessions', {
          query: {
            ...(state.sessionAllProjects ? { allProjects: true } : {}),
            limit: 40,
          },
        }),
        state.sessionTier === 'managed'
          ? api('GET', '/api/v1/sessions/managed').catch(() => null)
          : Promise.resolve(null),
        state.sessionTier === 'host' && (state.hostFilter || state.hostSignalsOnly)
          ? api('GET', '/api/v1/sessions/host', {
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
      if (sessRes.status === 'rejected') throw sessRes.reason;
      const mergedSessions = sessRes.value || {};
      if (managedRes.status === 'fulfilled' && managedRes.value) {
        mergedSessions.managed = managedRes.value;
      }
      state.data.sessions = mergedSessions;
      state.data.hostSessionsOverride = (hostFilterRes.status === 'fulfilled' && Array.isArray(hostFilterRes.value))
        ? hostFilterRes.value
        : null;
    } else if (state.tab === 'codegraph') {
      const needOverview = !state.codeOverview || state.tabDirty.codegraph;
      const tasks = [
        needOverview ? api('GET', '/api/v1/code/overview').catch(() => null) : Promise.resolve(state.codeOverview),
        state.codeQuery
          ? api('GET', '/api/v1/code/search', {
              query: {
                q: state.codeQuery,
                limit: 30,
                ...(state.codePathFilter ? { path: state.codePathFilter } : {}),
              },
            })
          : Promise.resolve([]),
      ];
      const [ovRes, hitsRes] = await Promise.allSettled(tasks);
      state.codeOverview = ovRes.status === 'fulfilled' ? ovRes.value : state.codeOverview;
      state.data.codegraph = hitsRes.status === 'fulfilled' && Array.isArray(hitsRes.value) ? hitsRes.value : [];
    } else if (state.tab === 'doctor') {
      state.data.doctor = await api('GET', '/api/v1/doctor');
    }
    state.tabDirty[state.tab] = false;
  } catch (err) {
    state.error = err instanceof Error ? err.message : String(err);
  } finally {
    state.loading = false;
    renderBody();
  }
}

async function refreshAll(force = false) {
  if (force) {
    markAllTabsDirty();
    state.skillLearningsCache = {};
  }
  state.status = await window.orca.plugin.request('panel.status');
  renderHeader();
  if (state.status.state === 'connected') {
    try {
      state.overview = await api('GET', '/api/v1/overview');
    } catch {
      state.overview = null;
    }
  } else {
    state.overview = null;
  }
  renderTabs();
  void loadActivityTasks();
  await loadActiveTab();
}

async function reconnect() {
  markAllTabsDirty();
  state.status = await window.orca.plugin.request('panel.reconnect', {});
  await refreshAll(true);
}

$('btn-refresh').addEventListener('click', () => void refreshAll(true));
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
document.addEventListener('keydown', (e) => {
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    if (state.cmdBar.open) closeCommandBar();
    else openCommandBar();
  } else if (e.key === 'Escape' && state.activity.open) {
    closeActivityDrawer();
  } else if (e.key === 'Escape' && state.cmdBar.open) {
    closeCommandBar();
  }
});

window.orca.plugin.on('backend.status', (next) => {
  state.status = next;
  renderHeader();
  renderBody();
});
window.orca.plugin.on('workspace.switched', () => {
  state.data = {};
  state.wikiChanges = [];
  state.notice = null;
  state.kbDetail = null;
  state.kbFormMode = null;
  state.kbStagedChange = null;
  state.kbContextSummary = null;
  state.kbPage = 1;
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
  markAllTabsDirty();
  state.hostDetail = null;
  state.hostSearchResults = null;
  state.exportResult = null;
  state.triageOpen = { diffId: null, publishKey: null, routeKey: null, conflictId: null };
  void refreshAll(true);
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
  markAllTabsDirty();
  if (isInteractiveFormActive()) {
    state.sseRefreshPending = true;
    return;
  }
  state.sseRefreshPending = false;
  void refreshAll(false);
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
    void refreshAll();
  }
});

const CODE_MODULE_DEFAULTS = ['summary', 'deps', 'hubs'];
applyStaticI18n();
(async () => {
  try {
    let savedLang = null;
    if (window.orca && window.orca.settings && typeof window.orca.settings.get === 'function') {
      savedLang = await window.orca.settings.get('language').catch(() => null);
    }
    if ((!savedLang || savedLang === 'auto') && window.orca && window.orca.storage && typeof window.orca.storage.get === 'function') {
      const stLang = await window.orca.storage.get('uiLanguage').catch(() => null);
      if (stLang === 'zh-CN' || stLang === 'en' || stLang === 'auto') savedLang = stLang;
    }
    if (savedLang === 'zh-CN' || savedLang === 'en' || savedLang === 'auto') {
      state.langPref = savedLang;
      state.lang = resolveUiLang(savedLang);
      applyStaticI18n();
      renderTabs();
    }
  } catch {}
  try {
    if (window.orca && window.orca.storage && typeof window.orca.storage.get === 'function') {
      const saved = await window.orca.storage.get('codeGraphLayout');
      if (saved && typeof saved === 'object' && !Array.isArray(saved)) {
        const rawOrder = Array.isArray(saved.order) ? saved.order.filter((id) => CODE_MODULE_DEFAULTS.includes(id)) : [];
        const order = [...new Set([...rawOrder, ...CODE_MODULE_DEFAULTS])];
        const collapsed = {};
        if (saved.collapsed && typeof saved.collapsed === 'object' && !Array.isArray(saved.collapsed)) {
          for (const id of CODE_MODULE_DEFAULTS) {
            if (saved.collapsed[id]) collapsed[id] = true;
          }
        }
        state.codeLayout = { order, collapsed };
        if (state.tab === 'codegraph') renderBody();
      }
      const savedTriageCollapsed = await window.orca.storage.get('triageCollapsed');
      if (savedTriageCollapsed && typeof savedTriageCollapsed === 'object' && !Array.isArray(savedTriageCollapsed)) {
        const nextCollapsed = {};
        for (const [k, v] of Object.entries(savedTriageCollapsed)) {
          if (v) nextCollapsed[k] = true;
        }
        state.triageCollapsed = nextCollapsed;
        if (state.tab === 'triage') renderBody();
      }
    }
  } catch {}
})();
void refreshAll();

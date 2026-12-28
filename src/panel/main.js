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

function formatTransportLabel(transport) {
  if (transport === 'ssh') return 'SSH';
  if (transport === 'lan-relay') return 'LAN';
  if (transport === 'terminal-relay') return 'Terminal';
  if (transport === 'wsl') return 'WSL';
  return '';
}

function formatWorkspaceHeaderMeta(st) {
  const ws = st && st.workspace;
  const project = ws && typeof ws.project === 'string' ? ws.project.trim() : '';
  const name = ws && typeof ws.name === 'string' ? ws.name.trim() : '';
  const branch = ws && typeof ws.branch === 'string' ? ws.branch.trim() : '';
  const path = ws && typeof ws.path === 'string' ? ws.path.trim() : '';
  const hostName = ws && typeof ws.hostName === 'string' ? ws.hostName.trim() : '';
  const hostKind = ws && typeof ws.hostKind === 'string' ? ws.hostKind : '';
  const isRemote = Boolean(hostKind && hostKind !== 'local') || Boolean(ws && ws.hostId && ws.hostId !== 'local');
  const transportLabel = formatTransportLabel(st && st.transport);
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
  const remotePill = isRemote
    ? [hostName || (ws && ws.hostId) || tr('远程', 'Remote'), transportLabel].filter(Boolean).join(' · ')
    : '';

  const tipLines = [];
  if (isRemote) {
    tipLines.push(`${tr('主机', 'Host')}: ${hostName || (ws && ws.hostId) || tr('远程', 'Remote')}${ws && ws.remoteEndpointHost ? ` (${ws.remoteEndpointHost})` : ''}`);
  }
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
  if (state.panelBinding && state.panelBinding.mode === 'window') {
    const winLabel = state.panelBinding.windowTitle || (state.panelBinding.windowKey ? state.panelBinding.windowKey.slice(0, 8) : '');
    tipLines.push(tr(`面板绑定: 跟随拆分窗口${winLabel ? ` (${winLabel})` : ''}`, `Panel binding: Split window${winLabel ? ` (${winLabel})` : ''}`));
  } else if (state.panelBinding && state.panelBinding.mode === 'workspace') {
    tipLines.push(tr('面板绑定: 已固定到当前工作区', 'Panel binding: Pinned to workspace'));
  } else if (state.windowCount > 1) {
    tipLines.push(tr('面板绑定: 跟随主窗口（点击切换拆分窗口或固定工作区）', 'Panel binding: Main window (click to bind split window or pin workspace)'));
  }
  if (state.switchingWorkspace) {
    tipLines.push(tr('状态: 正在切换工作区…', 'Status: Switching workspace…'));
  } else if (st && st.state === 'connected') {
    const ver = st.version ? ` · Evolve ${st.version}` : '';
    const trTag = transportLabel ? ` · ${transportLabel}` : '';
    tipLines.push(tr(`状态: 已连接${ver}${trTag}`, `Status: Connected${ver}${trTag}`));
  } else if (st && st.state === 'error') {
    tipLines.push(tr('状态: 连接异常', 'Status: Connection error'));
  } else {
    tipLines.push(tr('状态: 未连接', 'Status: Disconnected'));
  }

  return {
    primary,
    worktreeSub,
    branchPill,
    remotePill,
    tooltip: tipLines.join('\n'),
  };
}

function applyPanelBindingMeta(payload) {
  if (payload && typeof payload === 'object') {
    if (typeof payload.windowCount === 'number' && Number.isFinite(payload.windowCount)) {
      state.windowCount = payload.windowCount;
    }
    if (payload.binding && typeof payload.binding === 'object' && payload.binding.mode) {
      state.panelBinding = {
        mode: payload.binding.mode,
        windowKey: payload.binding.windowKey || null,
        windowTitle: payload.binding.windowTitle || null,
        workspaceId: payload.binding.workspaceId || null,
        workspaceLabel: payload.binding.workspaceLabel || null,
        autoBound: Boolean(payload.binding.autoBound),
      };
      return;
    }
  }
  if (!state.panelBinding || state.panelBinding.mode === 'pending') {
    state.panelBinding = {
      mode: 'main',
      windowKey: null,
      windowTitle: null,
      workspaceId: null,
      workspaceLabel: null,
      autoBound: false,
    };
  }
}

function getPanelVisibilityFlags() {
  const visible = typeof document === 'undefined' || document.visibilityState !== 'hidden';
  let focused;
  try {
    if (typeof document !== 'undefined' && typeof document.hasFocus === 'function') {
      focused = Boolean(document.hasFocus());
    }
  } catch {}
  return { visible, focused };
}

function closeBindingMenu() {
  if (!state.bindingMenu || !state.bindingMenu.open) return;
  state.bindingMenu.open = false;
  const menuEl = $('ws-bind-menu');
  if (menuEl) menuEl.hidden = true;
  const triggerEl = $('ws-meta');
  if (triggerEl && typeof triggerEl.setAttribute === 'function') {
    triggerEl.setAttribute('aria-expanded', 'false');
  }
}

function renderBindingMenu() {
  const menuEl = $('ws-bind-menu');
  if (!menuEl) return;
  if (!state.bindingMenu || !state.bindingMenu.open) {
    menuEl.hidden = true;
    return;
  }
  menuEl.hidden = false;
  const bm = state.bindingMenu;
  if (bm.loading) {
    menuEl.innerHTML = `<div class="ws-bind-empty">${escapeHtml(tr('正在读取窗口与工作区列表…', 'Loading windows & workspaces…'))}</div>`;
    return;
  }
  if (bm.error) {
    menuEl.innerHTML = `<div class="ws-bind-empty">${escapeHtml(bm.error)}</div>`;
    return;
  }
  const cur = state.panelBinding || { mode: 'main' };
  const rows = [];
  const mainActive = cur.mode === 'main' || cur.mode === 'pending';
  rows.push(`<div class="ws-bind-section">${escapeHtml(tr('窗口跟随', 'Window Tracking'))}</div>`);
  rows.push(`<button type="button" class="ws-bind-item ${mainActive ? 'active' : ''}" data-bind-mode="main">
    <span class="ws-bind-item-main">
      <span class="ws-bind-item-title">${escapeHtml(tr('跟随主窗口', 'Follow main window'))}</span>
      <span class="ws-bind-item-sub">${escapeHtml(tr('默认行为，随主窗口工作区切换', 'Default: follows main Orca window'))}</span>
    </span>
    ${mainActive ? '<span class="ws-bind-check">✓</span>' : ''}
  </button>`);

  const secondaryWindows = (Array.isArray(bm.windows) ? bm.windows : []).filter((w) => w && w.windowKey && w.windowKey !== 'main');
  if (secondaryWindows.length > 0) {
    for (const win of secondaryWindows) {
      const isAct = cur.mode === 'window' && cur.windowKey === win.windowKey;
      const primaryTitle = win.workspaceLabel
        ? `${win.workspaceLabel}`
        : (win.title || win.windowKey.slice(0, 8));
      const subParts = [];
      if (win.title && win.title !== primaryTitle) subParts.push(win.title);
      if (win.focused) subParts.push(tr('当前聚焦', 'Focused'));
      if (!subParts.length) subParts.push(tr('拆分窗口', 'Split window'));
      rows.push(`<button type="button" class="ws-bind-item ${isAct ? 'active' : ''}" data-bind-mode="window" data-bind-window="${escapeHtml(win.windowKey)}">
        <span class="ws-bind-item-main">
          <span class="ws-bind-item-title">${escapeHtml(tr('跟随窗口 · ', 'Window · ') + primaryTitle)}</span>
          <span class="ws-bind-item-sub">${escapeHtml(subParts.join(' · '))}</span>
        </span>
        ${isAct ? '<span class="ws-bind-check">✓</span>' : ''}
      </button>`);
    }
  } else if (bm.multiWindowSupported) {
    rows.push(`<div class="ws-bind-empty">${escapeHtml(tr('当前未检测到其他拆分窗口', 'No other split windows detected'))}</div>`);
  }

  const workspaces = Array.isArray(bm.workspaces) ? bm.workspaces : [];
  if (workspaces.length > 0) {
    rows.push('<div class="ws-bind-divider"></div>');
    rows.push(`<div class="ws-bind-section">${escapeHtml(tr('固定到工作区（不随任何窗口切换）', 'Pin to workspace (manual)'))}</div>`);
    for (const ws of workspaces.slice(0, 30)) {
      const isAct = cur.mode === 'workspace' && cur.workspaceId === ws.workspaceId;
      const primary = ws.project || ws.name || extractWsPathBasename(ws.path) || ws.workspaceId;
      const subParts = [];
      if (ws.name && ws.name !== primary && ws.name !== ws.branch) subParts.push(ws.name);
      if (ws.branch && ws.branch !== primary) subParts.push(ws.branch);
      if (ws.hostId && ws.hostId !== 'local') subParts.push(ws.hostId);
      rows.push(`<button type="button" class="ws-bind-item ${isAct ? 'active' : ''}" data-bind-mode="workspace" data-bind-workspace="${escapeHtml(ws.workspaceId)}">
        <span class="ws-bind-item-main">
          <span class="ws-bind-item-title">${escapeHtml(primary)}</span>
          ${subParts.length ? `<span class="ws-bind-item-sub">${escapeHtml(subParts.join(' · '))}</span>` : ''}
        </span>
        ${isAct ? '<span class="ws-bind-check">✓</span>' : ''}
      </button>`);
    }
  }

  menuEl.innerHTML = rows.join('');
  menuEl.querySelectorAll('[data-bind-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const mode = btn.dataset.bindMode;
      const windowKey = btn.dataset.bindWindow || null;
      const workspaceId = btn.dataset.bindWorkspace || null;
      void selectPanelBinding({ mode, ...(windowKey ? { windowKey } : {}), ...(workspaceId ? { workspaceId } : {}) });
    });
  });
}

async function openBindingMenu() {
  if (!state.bindingMenu) return;
  if (state.bindingMenu.open) {
    closeBindingMenu();
    return;
  }
  state.bindingMenu.open = true;
  state.bindingMenu.loading = true;
  state.bindingMenu.error = null;
  const triggerEl = $('ws-meta');
  if (triggerEl && typeof triggerEl.setAttribute === 'function') {
    triggerEl.setAttribute('aria-expanded', 'true');
  }
  renderBindingMenu();
  try {
    const res = await window.orca.plugin.request('panel.getWindowBinding', { force: true });
    if (!state.bindingMenu.open) return;
    if (res && res.binding) applyPanelBindingMeta({ binding: res.binding, windowCount: Array.isArray(res.windows) ? res.windows.length : state.windowCount });
    state.bindingMenu.loading = false;
    state.bindingMenu.multiWindowSupported = Boolean(res && res.multiWindowSupported);
    state.bindingMenu.windows = Array.isArray(res && res.windows) ? res.windows : [];
    state.bindingMenu.workspaces = Array.isArray(res && res.workspaces) ? res.workspaces : [];
    renderHeader();
    renderBindingMenu();
  } catch (err) {
    if (!state.bindingMenu.open) return;
    state.bindingMenu.loading = false;
    state.bindingMenu.error = err instanceof Error ? err.message : String(err);
    renderBindingMenu();
  }
}

async function selectPanelBinding(input) {
  closeBindingMenu();
  try {
    const nextStatus = await window.orca.plugin.request('panel.setWindowBinding', input);
    if (nextStatus) {
      applyPanelBindingMeta(nextStatus);
      renderHeader();
    }
  } catch (err) {
    state.notice = err instanceof Error ? err.message : String(err);
    renderBody();
  }
}

function renderHeader() {
  const st = state.status;
  const dot = $('status-dot');
  dot.className = 'dot ' + (
    state.switchingWorkspace
      ? 'switching'
      : st && st.state === 'connected'
        ? 'ok'
        : st && st.state === 'error'
          ? 'err'
          : ''
  );
  const wsProgress = $('ws-progress');
  if (wsProgress) {
    wsProgress.hidden = !state.switchingWorkspace;
  }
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
  const rem = $('ws-remote');
  if (rem) {
    if (meta.remotePill) {
      rem.textContent = meta.remotePill;
      rem.hidden = false;
    } else {
      rem.textContent = '';
      rem.hidden = true;
    }
  }
  const bindBadge = $('ws-bind-badge');
  const bindCaret = $('ws-bind-caret');
  const bindMode = (state.panelBinding && state.panelBinding.mode) || 'main';
  if (bindBadge) {
    if (bindMode === 'window') {
      bindBadge.textContent = tr('窗口', 'Win');
      bindBadge.className = 'pill ws-bind-badge is-window';
      bindBadge.hidden = false;
    } else if (bindMode === 'workspace') {
      bindBadge.textContent = tr('固定', 'Pin');
      bindBadge.className = 'pill ws-bind-badge is-pinned';
      bindBadge.hidden = false;
    } else if (state.windowCount > 1) {
      bindBadge.textContent = tr('主窗口', 'Main');
      bindBadge.className = 'pill ws-bind-badge is-main';
      bindBadge.hidden = false;
    } else {
      bindBadge.textContent = '';
      bindBadge.className = 'pill ws-bind-badge';
      bindBadge.hidden = true;
    }
  }
  if (bindCaret) {
    bindCaret.hidden = !(state.windowCount > 1 || bindMode === 'window' || bindMode === 'workspace');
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
      state.error = null;
      state.kbTopicDropdownOpen = false;
      state.kbTopicFilter = '';
      renderTabs();
      if (!state.tabDirty[nextTab] && state.data[nextTab]) {
        if (nextTab === 'sessions' && state.sessionTier === 'host') void loadWorkspaceTerminals();
        renderBody();
        return;
      }
      void loadActiveTab({ force: Boolean(state.tabDirty[nextTab] && state.data[nextTab]) });
    });
  });
}

function renderDisconnected() {
  const st = state.status;
  const ws = st && st.workspace;
  const isRemote = Boolean(ws && ((ws.hostKind && ws.hostKind !== 'local') || (ws.hostId && ws.hostId !== 'local')));
  const hostLabel = (ws && (ws.hostName || ws.hostId)) || '';
  const hostSuffix = hostLabel ? ` (${hostLabel})` : '';
  const errCode = (st && st.errorCode) || '';
  const rawErr = (st && st.error) || '';
  const bridgeClosed = isRemote && /^Remote Evolve bridge terminal (closed|exited)\.$/.test(rawErr);
  const triedBin = (st && st.remoteBin) || 'evolve';
  const isEnvMissing = errCode === 'evolve_missing' || errCode === 'node_missing' || errCode === 'cli_outdated';
  const retryLabel = (isEnvMissing || errCode === 'workspace_uninitialized')
    ? tr('重新检测', 'Re-check')
    : tr('重新连接', 'Reconnect');
  const body = $('body');

  let title = '';
  let summary = '';
  let steps = [];
  let checkCmd = '';

  if (errCode === 'evolve_missing') {
    title = isRemote
      ? tr(`远端主机${hostSuffix}未检测到 evolve CLI`, `evolve CLI not found on remote host${hostSuffix}`)
      : tr('本机未检测到 evolve CLI', 'evolve CLI not found on this machine');
    summary = isRemote
      ? tr(
          `Evolve Studio 需要在目标主机运行 evolve 后端以读取知识库、会话与代码图谱（当前尝试的命令：${triedBin}）。`,
          `Evolve Studio runs the evolve backend on the target host to read KB, sessions, and CodeGraph (tried command: ${triedBin}).`,
        )
      : tr(
          `未能启动本机 evolve CLI（当前尝试的命令：${triedBin}）。`,
          `Could not launch local evolve CLI (tried command: ${triedBin}).`,
        );
    steps = isRemote
      ? [
          tr('在远端主机安装 <code>self-evolving-workflow</code>，并确保 <code>evolve</code> 位于默认 <code>PATH</code> 中。', 'Install <code>self-evolving-workflow</code> on the remote host and ensure <code>evolve</code> is on <code>PATH</code>.'),
          tr('若已安装但不在默认 <code>PATH</code>，可在 Orca <code>Settings → Plugins → Evolve Studio</code> 中填写 <code>remoteEvolveBin</code> 绝对路径。', 'If already installed outside default <code>PATH</code>, set <code>remoteEvolveBin</code> to its full path in <code>Settings → Plugins → Evolve Studio</code>.'),
        ]
      : [
          tr('在本机安装 <code>self-evolving-workflow</code>，并确保 <code>evolve</code> 位于 <code>PATH</code> 中。', 'Install <code>self-evolving-workflow</code> locally and ensure <code>evolve</code> is on <code>PATH</code>.'),
          tr('若使用自定义路径，可在插件设置 <code>evolveBin</code> 中填写完整启动命令。', 'If installed at a custom location, configure <code>evolveBin</code> in plugin settings.'),
        ];
    checkCmd = 'which evolve && evolve --version';
  } else if (errCode === 'node_missing') {
    title = isRemote
      ? tr(`远端主机${hostSuffix}未检测到 Node.js`, `Node.js not found on remote host${hostSuffix}`)
      : tr('本机未检测到 Node.js', 'Node.js not found');
    summary = tr(
      '远程桥接与 evolve CLI 依赖远端主机上的 Node.js 运行时，当前未能从远端终端启动 node。',
      'The remote bridge and evolve CLI require Node.js on the remote host, but `node` could not be started.',
    );
    steps = [
      tr('在远端主机安装 Node.js（建议 >= 20），并确保交互式 Shell 的 <code>PATH</code> 可直接执行 <code>node</code>。', 'Install Node.js (>= 20 recommended) on the remote host and ensure <code>node</code> is available in shell <code>PATH</code>.'),
      tr('安装并确认 <code>evolve</code> CLI 可用后，点击下方「重新检测」。', 'Once both <code>node</code> and <code>evolve</code> are ready, click Re-check below.'),
    ];
    checkCmd = 'which node && node -v';
  } else if (errCode === 'cli_outdated') {
    title = isRemote
      ? tr(`远端主机${hostSuffix} Evolve CLI 版本过旧`, `Outdated Evolve CLI on remote host${hostSuffix}`)
      : tr('本机 Evolve CLI 版本过旧', 'Outdated local Evolve CLI');
    summary = tr(
      '当前目标主机上的 evolve CLI 不支持面板后端协议（evolve kb ui / EVOLVE_PANEL_TOKEN）。',
      'The installed evolve CLI does not support the panel backend protocol (evolve kb ui / EVOLVE_PANEL_TOKEN).',
    );
    steps = [
      tr('请将目标主机上的 <code>self-evolving-workflow</code> 升级到最新版本。', 'Upgrade <code>self-evolving-workflow</code> on the target host to the latest version.'),
      tr('升级完成后点击下方「重新检测」。', 'Click Re-check below once upgraded.'),
    ];
    checkCmd = 'evolve --version';
  } else if (errCode === 'ssh_failed') {
    title = tr(`无法通过 SSH 连接远程主机${hostSuffix}`, `SSH connection failed${hostSuffix}`);
    summary = tr(
      '未能使用免密 SSH 连接目标主机。',
      'Could not establish a non-interactive SSH connection to the remote host.',
    );
    steps = [
      tr('在 <code>Settings → Plugins → Evolve Studio</code> 的 <code>remoteSshTargets</code> 或本机 <code>~/.ssh/config</code> 中配置免密 SSH 目标。', 'Configure passwordless SSH in plugin setting <code>remoteSshTargets</code> or <code>~/.ssh/config</code>.'),
      tr('若是 Orca Paired Server，也可将 <code>remoteTransport</code> 设为 <code>auto</code> 或 <code>terminal</code> 走零 SSH 桥接。', 'For Orca Paired Servers, you can also set <code>remoteTransport</code> to <code>auto</code> or <code>terminal</code> for zero-SSH bridging.'),
    ];
  } else if (errCode === 'workspace_uninitialized') {
    const wsPath = (ws && ws.path) || '';
    const isBotDir = /(?:^|[\\/])\.orca[\\/]bots(?:[\\/]|$)/i.test(wsPath);
    title = isBotDir
      ? tr('当前 Orca Bot 未启用 Evolve Studio', 'Evolve Studio not enabled for this Orca Bot')
      : tr('当前工作区尚未初始化 Evolve / Git', 'Workspace not initialized for Evolve / Git');
    summary = isBotDir
      ? tr(
          'Orca Bot 目录默认不是项目代码仓，尚未初始化 .evolve/、wiki/ 或 .git/。为避免串台显示其他项目或全局数据，面板已保持断开。',
          'Orca Bot folders are not project repositories by default and have no .evolve/, wiki/, or .git/. To prevent cross-project data bleed, Evolve Studio stays disconnected here.',
        )
      : tr(
          '该目录未检测到 .evolve/、wiki/、.workflow/ 或 .git/。为防止串台显示上一个项目的数据，面板已保持断开。',
          'No .evolve/, wiki/, .workflow/, or .git/ was found in this directory. To prevent showing another project’s data, Evolve Studio stays disconnected.',
        );
    steps = [
      tr('切换已有项目：在 Orca 左侧「项目」中点击对应的代码仓库或 worktree，即可自动连接。', 'Switch to an existing project: select a repository or worktree under Projects in Orca.'),
      tr('在当前目录启用插件功能：在该目录终端运行下方命令初始化 <code>wiki/</code>（或先运行 <code>git init</code>）；如需完整编排技能，可继续执行 <code>evolve skill install --scope project --yes</code>。', 'Enable plugin features in this directory: run the command below here to initialize <code>wiki/</code> (or run <code>git init</code>); optionally run <code>evolve skill install --scope project --yes</code> for orchestration skills.'),
      tr('初始化完成后，点击下方「重新检测」即可启用面板。', 'Once initialized, click Re-check below to connect.'),
    ];
    checkCmd = 'evolve kb init';
  } else if (bridgeClosed) {
    title = tr('远程桥接终端已关闭', 'Remote bridge terminal closed');
    summary = tr('需要继续使用时，点击「重新连接」即可打开新的桥接终端。', 'When you need the connection again, click Reconnect to open a new bridge terminal.');
  } else if (st && st.state === 'error') {
    title = isRemote
      ? tr(`无法连接远程 Evolve 服务${hostSuffix}`, `Cannot connect to remote Evolve backend${hostSuffix}`)
      : tr('无法连接本机 Evolve 服务', 'Cannot connect to local Evolve backend');
    summary = isRemote
      ? tr('远程主机当前不可达或桥接启动超时。请确认远端服务器在线，以及已安装 Node.js 与 evolve CLI。', 'The remote host is unreachable or bridge startup timed out. Verify the remote server is online and has Node.js and evolve CLI installed.')
      : tr('启动本机 Evolve 后端失败，请检查 evolve CLI 配置或展开下方错误详情。', 'Failed to start local Evolve backend. Check your evolve CLI setup or inspect error details below.');
  } else {
    title = isRemote
      ? tr(`未连接到远程工作区${hostSuffix}`, `Remote workspace disconnected${hostSuffix}`)
      : tr('未连接到本地工作区', 'No local workspace connected');
    summary = isRemote
      ? tr('请确保远程主机在线并已安装 Node.js 与 evolve CLI；若需静默 SSH 隧道，可在插件设置中配置 remoteSshTargets 或 ~/.ssh/config。', 'Ensure the remote host is online with Node.js and evolve CLI installed. For silent SSH tunnels, configure remoteSshTargets or ~/.ssh/config.')
      : tr('当前聚焦页面未绑定本地代码项目或 Evolve 工作区（为避免串台，不会自动显示其他项目的数据）。', 'The focused view is not bound to a local repository or Evolve workspace (staying disconnected to avoid cross-project data bleed).');
    if (!isRemote) {
      steps = [
        tr('切换到代码项目：在 Orca 左侧「项目」中选择一个本地或远程代码仓库 / worktree，即可自动连接。', 'Switch to a project: select a local or remote repository/worktree under Projects in Orca to connect automatically.'),
        tr('在空目录或 Bot 目录启用插件功能：先在对应目录终端运行 <code>evolve kb init</code>（或 <code>git init</code>）创建工作区标记，再切换到该目录。', 'Enable plugin features in a folder or Bot directory: run <code>evolve kb init</code> (or <code>git init</code>) there and select that workspace.'),
        tr('确认本机已安装 <code>self-evolving-workflow</code>（<code>evolve</code> CLI）且插件设置已开启 <code>autoFollowWorkspace</code>，随后点击下方「重新连接」。', 'Ensure <code>self-evolving-workflow</code> (<code>evolve</code> CLI) is installed and <code>autoFollowWorkspace</code> is enabled, then click Reconnect.'),
      ];
      checkCmd = 'evolve kb init';
    }
  }

  const cacheNote = st && st.errorCached
    ? `<div class="disconnect-cache-note">${escapeHtml(
        isEnvMissing
          ? tr(
              '已缓存此主机检测结果（重启后也保持），切换工作区不会重复探测。安装或修改设置后请点击「重新检测」。',
              'Cached for this host (persisted across restarts) to avoid repeated probing. Click Re-check after installing or updating settings.',
            )
          : tr(
              '已暂存此主机连接失败状态，切换工作区不会自动重连。确认恢复后请手动点击「重新连接」。',
              'Failure state is cached for this session so workspace switches will not re-probe automatically. Click Reconnect when ready.',
            ),
      )}</div>`
    : '';

  const stepsHtml = steps.length
    ? `<ol class="disconnect-steps">${steps.map((s) => `<li>${s}</li>`).join('')}</ol>`
    : '';

  const cmdHtml = checkCmd
    ? `<div class="disconnect-cmd-row">
        <code class="disconnect-cmd-code" data-tip="${escapeHtml(checkCmd)}">${escapeHtml(checkCmd)}</code>
        <button id="btn-copy-check-cmd" class="btn sm" type="button">${tr('复制排查命令', 'Copy check cmd')}</button>
      </div>`
    : '';

  const showRawInline = !bridgeClosed && !steps.length && !isEnvMissing && errCode !== 'ssh_failed' && errCode !== 'workspace_uninitialized' && rawErr;
  const detailsHtml = rawErr && !showRawInline
    ? `<details class="disconnect-details">
        <summary>${tr('查看原始错误信息', 'Show raw error details')}</summary>
        <pre class="disconnect-details-pre">${escapeHtml(rawErr)}</pre>
      </details>`
    : '';

  body.innerHTML = `<div class="card">
    <div class="card-title">${escapeHtml(title)}</div>
    <div class="muted">${escapeHtml(showRawInline ? rawErr : summary)}</div>
    ${stepsHtml}
    ${cmdHtml}
    ${cacheNote}
    ${detailsHtml}
    <div style="display:flex;gap:6px;flex-wrap:wrap;">
      <button id="btn-retry" class="btn primary" type="button">${escapeHtml(retryLabel)}</button>
    </div>
  </div>`;
  $('btn-retry').addEventListener('click', () => void reconnect());
  const copyCmdBtn = $('btn-copy-check-cmd');
  if (copyCmdBtn && checkCmd) {
    copyCmdBtn.addEventListener('click', () => {
      void copyText(checkCmd).then((ok) => {
        if (!ok) return;
        copyCmdBtn.textContent = tr('已复制', 'Copied');
        setTimeout(() => {
          copyCmdBtn.textContent = tr('复制排查命令', 'Copy check cmd');
        }, 1200);
      });
    });
  }
}

const SNAPSHOT_STORAGE_KEY = 'panelSnapshotsV1';
const SNAPSHOT_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_MEM_WORKSPACES = 4;
const MAX_STORED_WORKSPACES = 3;

const workspaceMemoryCache = new Map();
const workspaceIdToPath = new Map();
const workspaceMetaCache = new Map();
let persistedSnapshots = {};
let activeWsPath = '';
let activeWsId = '';
let tabLoadSeq = 0;
let refreshSeq = 0;
let prefetchGen = 0;
let prefetchTimer = null;
let sseMutationTimer = null;
let sseFlushTimer = null;
let ssePendingHasExternal = false;
let persistSnapshotTimer = null;
let refreshFeedbackTimer = null;
let wsSwitchFallbackTimer = null;

function getCurrentWsPath() {
  return (state.status && state.status.workspace && state.status.workspace.path) || activeWsPath || '';
}

function getCurrentWsId() {
  return (state.status && state.status.workspace && state.status.workspace.workspaceId) || activeWsId || '';
}

function normalizeWsPathForCompare(p) {
  if (typeof p !== 'string') return '';
  const trimmed = p.trim();
  if (!trimmed) return '';
  const isWinStyle = /^[A-Za-z]:[\\/]/.test(trimmed) || /^\\\\/.test(trimmed) || trimmed.includes('\\');
  let norm = trimmed.replace(/\\/g, '/');
  if (norm.length > 3 || (!isWinStyle && norm.length > 1)) {
    norm = norm.replace(/\/+$/, '');
  }
  return isWinStyle ? norm.toLowerCase() : norm;
}

function isSameWorkspaceRef(reqPath, reqId) {
  const curPath = getCurrentWsPath();
  const curId = getCurrentWsId();
  if (reqId && curId && reqId !== curId) return false;
  if (reqPath && curPath) return normalizeWsPathForCompare(curPath) === normalizeWsPathForCompare(reqPath);
  if (reqId && curId) return curId === reqId;
  if (!reqPath && !reqId) return true;
  return normalizeWsPathForCompare(curPath) === normalizeWsPathForCompare(reqPath) && curId === reqId;
}

function isLocalNonWslWorkspace(ws, wsPath) {
  const path = typeof wsPath === 'string' ? wsPath : ((ws && ws.path) || '');
  if (!path || /^\\\\wsl(?:\.localhost|\$)\\|^\/\/wsl\.localhost\//i.test(path)) return false;
  const hostKind = ws && typeof ws.hostKind === 'string' ? ws.hostKind : '';
  const hostId = ws && typeof ws.hostId === 'string' ? ws.hostId : '';
  if (hostKind && hostKind !== 'local') return false;
  if (hostId && hostId !== 'local') return false;
  return true;
}

function snapshotMatchesWorkspaceRoot(entry, wsPath, hostId) {
  if (!entry || typeof entry !== 'object') return false;
  if ((hostId || 'local') !== 'local') return true;
  if (!wsPath || /^\\\\wsl(?:\.localhost|\$)\\|^\/\/wsl\.localhost\//i.test(wsPath)) return true;
  const ovRoot = (typeof entry.backendRoot === 'string' && entry.backendRoot)
    || (entry.overview && typeof entry.overview.root === 'string' && entry.overview.root)
    || '';
  if (!ovRoot) return true;
  return normalizeWsPathForCompare(ovRoot) === normalizeWsPathForCompare(wsPath);
}

function saveWorkspaceToMemory(wsPath, wsId) {
  if (!wsPath) return;
  if (!state.status || state.status.state !== 'connected') return;
  const backendRoot = (state.overview && typeof state.overview.root === 'string' && state.overview.root) || '';
  if (isLocalNonWslWorkspace(state.status.workspace, wsPath) && backendRoot
      && normalizeWsPathForCompare(backendRoot) !== normalizeWsPathForCompare(wsPath)) {
    return;
  }
  const effectiveId = wsId || (state.status && state.status.workspace && state.status.workspace.workspaceId) || '';
  if (effectiveId) workspaceIdToPath.set(effectiveId, wsPath);
  const hasAnyData = Boolean(
    state.overview
    || state.codeOverview
    || (state.wfDetail && state.wfDetail.data)
    || (state.data && Object.keys(state.data).some((k) => Boolean(state.data[k]))),
  );
  if (!hasAnyData) return;
  const key = effectiveId || wsPath;
  workspaceMemoryCache.delete(key);
  workspaceMemoryCache.set(key, {
    path: wsPath,
    backendRoot,
    hostId: state.status?.workspace?.hostId || 'local',
    workspaceId: effectiveId,
    sessionAllProjects: state.sessionAllProjects,
    overview: state.overview,
    data: { ...state.data },
    wikiChanges: Array.isArray(state.wikiChanges) ? [...state.wikiChanges] : [],
    codeOverview: state.codeOverview,
    exportersLoaded: state.exportersLoaded,
    wfDetail: (state.wfDetail && !state.wfDetail.loading && state.wfDetail.data)
      ? { loading: false, error: null, id: state.wfDetail.id, data: state.wfDetail.data }
      : null,
    wfDetailCache: (state.wfDetailCache && typeof state.wfDetailCache === 'object') ? { ...state.wfDetailCache } : {},
    wfSelectedStepId: state.wfSelectedStepId || null,
    wfArtifactsExpanded: (state.wfArtifactsExpanded && typeof state.wfArtifactsExpanded === 'object') ? { ...state.wfArtifactsExpanded } : {},
    wfProgressExpanded: (state.wfProgressExpanded && typeof state.wfProgressExpanded === 'object') ? { ...state.wfProgressExpanded } : {},
    wfExecProgress: (state.wfExecProgress && state.wfExecProgress.data)
      ? {
          sessionId: state.wfExecProgress.sessionId,
          runId: state.wfExecProgress.runId,
          loading: false,
          error: null,
          data: state.wfExecProgress.data,
        }
      : null,
    managedDetailId: state.managedDetailId || null,
    hostDetail: (state.hostDetail && !state.hostDetail.loading && state.hostDetail.data)
      ? { ...state.hostDetail, loading: false }
      : null,
    kbDetail: (state.kbDetail && !state.kbDetail.loading && state.kbDetail.data)
      ? { ...state.kbDetail, loading: false }
      : null,
    savedAt: Date.now(),
  });
  while (workspaceMemoryCache.size > MAX_MEM_WORKSPACES) {
    const oldest = workspaceMemoryCache.keys().next().value;
    if (oldest !== undefined) workspaceMemoryCache.delete(oldest);
  }
}

function findSnapshotSource(wsPath, wsId) {
  const path = wsPath || (wsId && workspaceIdToPath.get(wsId));
  if (!path) return null;
  const host = state.status?.workspace?.hostId;
  const matches = (entry) => entry && (entry.workspaceId || '') === (wsId || '')
    && (!host || (entry.hostId || 'local') === host)
    && (!entry.path || normalizeWsPathForCompare(entry.path) === normalizeWsPathForCompare(path))
    && snapshotMatchesWorkspaceRoot(entry, path, entry.hostId || host || 'local');
  const memKey = wsId || path;
  const mem = workspaceMemoryCache.get(memKey);
  if (mem && !snapshotMatchesWorkspaceRoot(mem, path, mem.hostId || host || 'local')) {
    workspaceMemoryCache.delete(memKey);
  } else if (matches(mem)) {
    return { path, src: mem };
  }
  const stored = persistedSnapshots[path];
  if (stored && !snapshotMatchesWorkspaceRoot(stored, path, stored.hostId || host || 'local')) {
    delete persistedSnapshots[path];
    try {
      if (window.orca && window.orca.storage && typeof window.orca.storage.set === 'function') {
        void window.orca.storage.set(SNAPSHOT_STORAGE_KEY, persistedSnapshots).catch(() => {});
      }
    } catch {}
    return null;
  }
  return matches(stored) ? { path, src: stored } : null;
}

function hydrateWorkspaceSnapshot(wsPath, wsId) {
  const found = findSnapshotSource(wsPath, wsId);
  const src = found && found.src;
  if (!src || typeof src !== 'object') return false;
  if (typeof src.savedAt === 'number' && Date.now() - src.savedAt > SNAPSHOT_TTL_MS) return false;
  if (found.path && !activeWsPath) activeWsPath = found.path;
  let restored = false;
  if (!state.overview && src.overview) {
    state.overview = src.overview;
    restored = true;
  }
  const srcData = src.data && typeof src.data === 'object' ? src.data : null;
  if (srcData) {
    for (const key of ['triage', 'kb', 'telemetry', 'exporters', 'sessions', 'codegraph', 'doctor']) {
      if (key === 'sessions' && (Boolean(src.sessionAllProjects) !== state.sessionAllProjects
        || (src.sessionPreview && state.sessionTier !== 'workflow'))) continue;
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
  if (!state.wfDetail && src.wfDetail && src.wfDetail.data) {
    state.wfDetail = { loading: false, error: null, id: src.wfDetail.id, data: src.wfDetail.data };
    restored = true;
  }
  if (src.wfDetailCache && typeof src.wfDetailCache === 'object') {
    state.wfDetailCache = { ...src.wfDetailCache };
  }
  if (!state.wfSelectedStepId && src.wfSelectedStepId) {
    state.wfSelectedStepId = src.wfSelectedStepId;
  }
  if (src.wfArtifactsExpanded && typeof src.wfArtifactsExpanded === 'object') {
    state.wfArtifactsExpanded = { ...src.wfArtifactsExpanded };
  }
  if (src.wfProgressExpanded && typeof src.wfProgressExpanded === 'object') {
    state.wfProgressExpanded = { ...src.wfProgressExpanded };
  }
  if (!state.wfExecProgress && src.wfExecProgress && src.wfExecProgress.data) {
    state.wfExecProgress = {
      sessionId: src.wfExecProgress.sessionId,
      runId: src.wfExecProgress.runId,
      loading: false,
      error: null,
      data: src.wfExecProgress.data,
    };
  }
  if (!state.managedDetailId && src.managedDetailId) {
    state.managedDetailId = src.managedDetailId;
  }
  if (!state.hostDetail && src.hostDetail && src.hostDetail.data) {
    state.hostDetail = { ...src.hostDetail, loading: false };
  }
  if (!state.kbDetail && src.kbDetail && src.kbDetail.data) {
    state.kbDetail = { ...src.kbDetail, loading: false };
  }
  return restored;
}

function buildPersistableSnapshot() {
  const data = {};
  // Persist only workflow row metadata, never terminal replies, drafts or agent turns.
  const workflows = state.data.sessions?.workflow?.sessions;
  if (!state.sessionAllProjects && Array.isArray(workflows) && workflows.length) {
    const sessions = sortSessionsByPriority(workflows).slice(0, 20).map(s => ({
      id: s.id, title: String(s.objective || s.title || s.id).slice(0, 160), status: s.status,
      completed_steps: s.completed_steps, step_count: s.step_count, pending_decision: Boolean(s.pending_decision),
    }));
    data.sessions = { workflow: { sessions } };
  }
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
    workspaceId: getCurrentWsId() || '',
    backendRoot: (state.overview && typeof state.overview.root === 'string' && state.overview.root) || '',
    hostId: state.status?.workspace?.hostId || 'local',
    sessionPreview: Boolean(data.sessions),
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
  // A large triage must not evict unrelated previews. Keep the entire storage
  // value within the bridge limit even for multibyte strings.
  const encoder = new TextEncoder();
  const bytes = value => {
    const json = JSON.stringify(value);
    return json.length > 48000 ? json.length : encoder.encode(json).length;
  };
  let size = bytes(snap);
  if (size > 48000) {
    delete data.kb;
    delete data.doctor;
    delete data.exporters;
    delete data.codegraph;
    snap.wikiChanges = [];
    snap.codeOverview = null;
    snap.exportersLoaded = false;
    size = bytes(snap);
  }
  if (size > 48000) {
    snap.overview = null;
    size = bytes(snap);
    if (size > 48000) delete data.sessions;
  }
  if (state.data.triage && size < 47900 && bytes(state.data.triage) + size < 47900) data.triage = state.data.triage;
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
  if (snap.sessions && !state.sessionAllProjects && state.sessionTier !== 'managed'
      && !(state.sessionTier === 'host' && (state.hostFilter || state.hostSignalsOnly))) {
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
    activeTabFresh: Boolean(!force && fresh[state.tab] && !state.tabDirty[state.tab] && state.data[state.tab]),
  };
}

function schedulePersistSnapshot() {
  const wsPath = getCurrentWsPath();
  if (!wsPath || !state.status || state.status.state !== 'connected') return;
  const backendRoot = (state.overview && typeof state.overview.root === 'string' && state.overview.root) || '';
  if (isLocalNonWslWorkspace(state.status.workspace, wsPath) && backendRoot
      && normalizeWsPathForCompare(backendRoot) !== normalizeWsPathForCompare(wsPath)) {
    return;
  }
  saveWorkspaceToMemory(wsPath, getCurrentWsId());
  if (persistSnapshotTimer) clearTimeout(persistSnapshotTimer);
  persistSnapshotTimer = setTimeout(() => {
    persistSnapshotTimer = null;
    void (async () => {
      try {
        if (!window.orca || !window.orca.storage || typeof window.orca.storage.set !== 'function') return;
        const curPath = getCurrentWsPath();
        if (!curPath) return;
        let latestStored = persistedSnapshots || {};
        if (typeof window.orca.storage.get === 'function') {
          try {
            const fresh = await window.orca.storage.get(SNAPSHOT_STORAGE_KEY);
            if (fresh && typeof fresh === 'object' && !Array.isArray(fresh)) {
              latestStored = fresh;
            }
          } catch {}
        }
        const next = { ...latestStored, ...(persistedSnapshots || {}) };
        next[curPath] = buildPersistableSnapshot();
        const entries = Object.entries(next)
          .filter(([, v]) => v && typeof v.savedAt === 'number' && Date.now() - v.savedAt <= SNAPSHOT_TTL_MS)
          .sort((a, b) => (b[1].savedAt || 0) - (a[1].savedAt || 0))
          .slice(0, MAX_STORED_WORKSPACES);
        persistedSnapshots = Object.fromEntries(entries);
        await window.orca.storage.set(SNAPSHOT_STORAGE_KEY, persistedSnapshots);
      } catch {}
    })();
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
  // In multi-window mode, keep inactive tabs strictly lazy-loaded on click to preserve
  // Orca's shared per-plugin panel request rate limit (120 req / 10s across all windows).
  if (state.windowCount > 1) return;
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
  const gen = prefetchGen;
  prefetchTimer = setTimeout(() => {
    prefetchTimer = null;
    void runIdlePrefetch(wsPath, gen);
  }, 600);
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
  const priority = ['sessions', 'kb', 'triage', 'doctor', 'codegraph', 'telemetry'].filter((id) => id !== state.tab);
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

function renderWorkspaceSkeleton(body, mode) {
  let label;
  if (mode === 'switch') {
    const meta = formatWorkspaceHeaderMeta(state.status);
    const targetName = meta && meta.primary && meta.primary !== 'Evolve Studio' ? meta.primary : '';
    label = targetName
      ? tr(`正在切换至 ${targetName}…`, `Switching to ${targetName}…`)
      : tr('正在切换工作区…', 'Switching workspace…');
  } else if (mode === 'connect') {
    label = tr('正在连接本机 Evolve 服务…', 'Connecting to local Evolve backend…');
  } else {
    label = tr('加载中…', 'Loading…');
  }
  body.innerHTML = `<div class="ws-loading-shell" role="status" aria-live="polite">
    <div class="ws-loading-bar">
      <span class="ws-spinner" aria-hidden="true"></span>
      <span>${escapeHtml(label)}</span>
    </div>
    <div class="skel-card" aria-hidden="true">
      <div class="skel-row"><span class="skel-line title"></span><span class="skel-pill"></span></div>
      <div class="skel-line wide"></div>
      <div class="skel-line mid"></div>
    </div>
    <div class="skel-card" aria-hidden="true">
      <div class="skel-row"><span class="skel-line title"></span><span class="skel-pill"></span></div>
      <div class="skel-line wide"></div>
      <div class="skel-line short"></div>
    </div>
  </div>`;
}

function scheduleFlushPendingSseRefresh(deferCheck = false) {
  if (!state.sseRefreshPending || sseFlushTimer || state.workspacePending) return;
  if (!state.status || state.status.state !== 'connected') return;
  if (!deferCheck && isInteractiveFormActive()) return;
  sseFlushTimer = setTimeout(() => {
    sseFlushTimer = null;
    if (!state.sseRefreshPending || state.workspacePending) return;
    if (!state.status || state.status.state !== 'connected') return;
    if (isInteractiveFormActive()) return;
    state.sseRefreshPending = false;
    ssePendingHasExternal = false;
    if (sseMutationTimer) {
      clearTimeout(sseMutationTimer);
      sseMutationTimer = null;
    }
    void refreshAll(false, { bypassCache: true });
  }, 0);
}

function renderBody() {
  const body = $('body');
  if (!terminalViewVisible()) stopTerminalMonitor();
  try {
    if (state.switchingWorkspace && !state.data[state.tab]) {
      renderWorkspaceSkeleton(body, 'switch');
      return;
    }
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
      renderWorkspaceSkeleton(body, 'connect');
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
      renderWorkspaceSkeleton(body, 'tab');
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
  } finally {
    scheduleFlushPendingSseRefresh();
  }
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

async function loadActiveTab(opts = {}) {
  if (state.workspacePending || !state.status || state.status.state !== 'connected') {
    renderBody();
    return;
  }
  const reqTab = state.tab;
  const reqWs = getCurrentWsPath();
  const reqWsId = getCurrentWsId();
  const force = Boolean(opts && opts.force);
  const bypassCache = Boolean(force || (opts && opts.bypassCache));
  const seq = ++tabLoadSeq;
  const reqExtra = bypassCache ? { bypassCache: true } : {};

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
      if (seq !== tabLoadSeq || !isSameWorkspaceRef(reqWs, reqWsId)) return;
      if (triageRes.status === 'rejected') throw triageRes.reason;
      if (force) state.conflictItemCache = {};
      state.data.triage = triageRes.value;
      state.wikiChanges = changesRes.status === 'fulfilled' && Array.isArray(changesRes.value)
        ? changesRes.value
        : [];
      renderTabs();
    } else if (reqTab === 'kb') {
      const canFilterTiers = isFeatureSupported('kbTierFilter');
      if (!canFilterTiers) sanitizeUnsupportedFeatureState();
      const kbStorage = state.kbStorage || 'all';
      const effectiveKind = kbStorage === 'memory'
        ? 'episodic'
        : (kbStorage === 'wiki' && state.kbKind === 'episodic' ? 'all' : (state.kbKind || 'all'));
      const fetchWikiPair = kbStorage === 'wiki' && effectiveKind === 'all';
      const kbParams = { scope: state.kbScope, limit: 40, page: state.kbPage || 1 };
      if (!fetchWikiPair && effectiveKind && effectiveKind !== 'all') kbParams.kind = effectiveKind;
      if (canFilterTiers) {
        if (state.kbWithinFuzzyId) {
          kbParams.withinFuzzyId = state.kbWithinFuzzyId;
        } else if (kbStorage !== 'wiki' && state.kbTier && state.kbTier !== 'top') {
          kbParams.tier = state.kbTier;
        }
        if (kbStorage !== 'wiki' && state.kbTopic) kbParams.topic = state.kbTopic;
        if (kbStorage !== 'wiki' && (effectiveKind === 'all' || effectiveKind === 'episodic')) {
          void loadKbTopics(state.kbScope, force);
        }
      }
      const mergeWikiLists = (cItems, rItems) => {
        const seen = new Set();
        const merged = [];
        for (const it of [...cItems, ...rItems]) {
          if (!it || typeof it !== 'object') continue;
          const k = String(it.rawId || it.id || '');
          if (k && seen.has(k)) continue;
          if (k) seen.add(k);
          merged.push(it);
        }
        return merged;
      };
      if (state.kbQuery) {
        const mode = state.kbSearchMode === 'context' ? 'context' : 'merged';
        if (fetchWikiPair && mode === 'merged') {
          const [cRes, rRes] = await Promise.allSettled([
            api('GET', '/api/v1/kb/search', {
              ...reqExtra,
              query: { ...kbParams, kind: 'constraint', q: state.kbQuery, mode: 'merged', from: 'kb' },
            }),
            api('GET', '/api/v1/kb/search', {
              ...reqExtra,
              query: { ...kbParams, kind: 'reference', q: state.kbQuery, mode: 'merged', from: 'kb' },
            }),
          ]);
          if (seq !== tabLoadSeq || !isSameWorkspaceRef(reqWs, reqWsId)) return;
          if (cRes.status === 'rejected' && rRes.status === 'rejected') throw cRes.reason;
          const cVal = cRes.status === 'fulfilled' ? cRes.value : null;
          const rVal = rRes.status === 'fulfilled' ? rRes.value : null;
          const primaryRes = cVal || rVal;
          state.kbPagination = null;
          state.kbContextSummary = null;
          state.kbSearchBackend = (primaryRes && primaryRes.knowledge_backend && typeof primaryRes.knowledge_backend === 'object')
            ? primaryRes.knowledge_backend
            : null;
          const cResults = Array.isArray(cVal && cVal.results) ? cVal.results.filter((it) => it.source !== 'code') : [];
          const rResults = Array.isArray(rVal && rVal.results) ? rVal.results.filter((it) => it.source !== 'code') : [];
          const merged = mergeWikiLists(cResults, rResults).sort((a, b) => (Number(b.score) || 0) - (Number(a.score) || 0));
          state.data.kb = { results: merged };
        } else {
          const res = await api('GET', '/api/v1/kb/search', {
            ...reqExtra,
            query: {
              ...kbParams,
              q: state.kbQuery,
              mode,
              from: 'kb',
              ...(canFilterTiers && kbStorage !== 'wiki' && state.kbExpandFuzzy && !state.kbWithinFuzzyId ? { expandFuzzy: true } : {}),
            },
          });
          if (seq !== tabLoadSeq || !isSameWorkspaceRef(reqWs, reqWsId)) return;
          state.kbPagination = null;
          state.kbSearchBackend = (res && res.knowledge_backend && typeof res.knowledge_backend === 'object')
            ? res.knowledge_backend
            : null;
          if (mode === 'context') {
            const cList = kbStorage === 'memory' ? [] : (Array.isArray(res && res.constraints) ? res.constraints : []);
            const rList = kbStorage === 'memory' ? [] : (Array.isArray(res && res.references) ? res.references : []);
            const eList = kbStorage === 'wiki' ? [] : (Array.isArray(res && res.episodic) ? res.episodic : []);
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
              ? res.results.filter((item) => item.source !== 'code' && matchesKbStorageFilter(item, kbStorage))
              : [];
            state.data.kb = { results };
          }
        }
      } else if (fetchWikiPair) {
        state.kbContextSummary = null;
        state.kbSearchBackend = null;
        const [cRes, rRes] = await Promise.allSettled([
          api('GET', '/api/v1/kb/list', {
            ...reqExtra,
            query: { ...kbParams, kind: 'constraint', status: state.kbStatus || 'active' },
          }),
          api('GET', '/api/v1/kb/list', {
            ...reqExtra,
            query: { ...kbParams, kind: 'reference', status: state.kbStatus || 'active' },
          }),
        ]);
        if (seq !== tabLoadSeq || !isSameWorkspaceRef(reqWs, reqWsId)) return;
        if (cRes.status === 'rejected' && rRes.status === 'rejected') throw cRes.reason;
        const cVal = cRes.status === 'fulfilled' ? cRes.value : null;
        const rVal = rRes.status === 'fulfilled' ? rRes.value : null;
        const cItems = Array.isArray(cVal && cVal.results) ? cVal.results : [];
        const rItems = Array.isArray(rVal && rVal.results) ? rVal.results : [];
        const cPag = cVal && cVal.pagination;
        const rPag = rVal && rVal.pagination;
        const hasPrev = Boolean((cPag && cPag.previousPage) || (rPag && rPag.previousPage));
        const hasNext = Boolean((cPag && cPag.nextPage) || (rPag && rPag.nextPage));
        const curPage = state.kbPage || 1;
        state.data.kb = { results: mergeWikiLists(cItems, rItems) };
        state.kbPagination = (hasPrev || hasNext)
          ? { page: curPage, previousPage: hasPrev ? Math.max(1, curPage - 1) : null, nextPage: hasNext ? curPage + 1 : null }
          : null;
      } else {
        state.kbContextSummary = null;
        state.kbSearchBackend = null;
        const listed = await api('GET', '/api/v1/kb/list', {
          ...reqExtra,
          query: { ...kbParams, status: state.kbStatus || 'active' },
        });
        if (seq !== tabLoadSeq || !isSameWorkspaceRef(reqWs, reqWsId)) return;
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
      if (seq !== tabLoadSeq || !isSameWorkspaceRef(reqWs, reqWsId)) return;
      if (telRes.status === 'rejected') throw telRes.reason;
      state.data.telemetry = telRes.value;
      if (needExporters && expRes.status === 'fulfilled' && expRes.value) {
        state.data.exporters = Array.isArray(expRes.value)
          ? expRes.value
          : (expRes.value && Array.isArray(expRes.value.exporters) ? expRes.value.exporters : []);
        state.exportersLoaded = true;
      }
    } else if (reqTab === 'sessions') {
      if (state.sessionTier === 'host' || (state.sessionTier === 'terminals' && force)) void loadWorkspaceTerminals(force);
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
      if (seq !== tabLoadSeq || !isSameWorkspaceRef(reqWs, reqWsId)) return;
      if (sessRes.status === 'rejected') throw sessRes.reason;
      const mergedSessions = sessRes.value || {};
      if (managedRes.status === 'fulfilled' && managedRes.value) {
        mergedSessions.managed = managedRes.value;
      }
      state.data.sessions = mergedSessions;
      state.data.hostSessionsOverride = (hostFilterRes.status === 'fulfilled' && Array.isArray(hostFilterRes.value))
        ? hostFilterRes.value
        : null;
      if (state.wfDetail && state.wfDetail.id && typeof loadWorkflowDetail === 'function') {
        void loadWorkflowDetail(state.wfDetail.id, {
          silent: true,
          bypassCache: bypassCache || Boolean(state.tabDirty.sessions),
          forceProgress: force,
        });
      } else if (state.wfDetail && state.wfDetail.data && typeof loadWorkflowExecutionProgress === 'function') {
        void loadWorkflowExecutionProgress(state.wfDetail.data, force || bypassCache);
      }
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
      if (seq !== tabLoadSeq || !isSameWorkspaceRef(reqWs, reqWsId)) return;
      state.codeOverview = ovRes.status === 'fulfilled' ? ovRes.value : state.codeOverview;
      state.data.codegraph = hitsRes.status === 'fulfilled' && Array.isArray(hitsRes.value) ? hitsRes.value : [];
    } else if (reqTab === 'doctor') {
      const doc = await api('GET', '/api/v1/doctor', reqExtra);
      if (seq !== tabLoadSeq || !isSameWorkspaceRef(reqWs, reqWsId)) return;
      state.data.doctor = doc;
    }
    if (seq !== tabLoadSeq || !isSameWorkspaceRef(reqWs, reqWsId)) return;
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
  const myRefreshSeq = ++refreshSeq;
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
    let bootstrapFresh = { overviewFresh: false, activeTabFresh: false };
    if (opts.status || state.workspacePending || state.status?.state !== 'connected' || opts.checkStatus) {
      let boot;
      let nextStatus = opts.status;
      if (!nextStatus) {
        const vis = getPanelVisibilityFlags();
        try {
          boot = await callPluginRequestWithRetry('panel.bootstrap', {
            tab: state.tab,
            visible: vis.visible,
            ...(typeof vis.focused === 'boolean' ? { focused: vis.focused } : {}),
          });
        } catch {
          // Older workers only expose panel.status.
        }
        if (myRefreshSeq !== refreshSeq) return;
        try {
          nextStatus = boot?.status || await callPluginRequestWithRetry('panel.status', {
            visible: vis.visible,
            ...(typeof vis.focused === 'boolean' ? { focused: vis.focused } : {}),
          });
        } catch (err) {
          if (myRefreshSeq !== refreshSeq) return;
          state.error = err instanceof Error ? err.message : String(err);
          if (!state.workspacePending) {
            renderBody();
            return;
          }
        }
        if (myRefreshSeq !== refreshSeq) return;
      }
      if ((state.workspacePending || state.switchingWorkspace) && (!nextStatus ||
          (activeWsId && nextStatus.workspace?.workspaceId !== activeWsId))) {
        state.workspacePending = true;
        scheduleWorkspaceConfirmation((opts.confirmAttempt || 0) + 1);
        return;
      }
      clearWsSwitchFallbackTimer();
      state.workspacePending = false;
      state.error = null;
      state.status = nextStatus;
      applyPanelBindingMeta(nextStatus);
      if (boot?.status) bootstrapFresh = applyBootstrapSnapshot(boot, force);
    }
    const wsPath = (state.status && state.status.workspace && state.status.workspace.path) || '';
    const wsId = (state.status && state.status.workspace && state.status.workspace.workspaceId) || '';
    if (wsPath) activeWsPath = wsPath;
    if (wsId) activeWsId = wsId;
    if (wsId && wsPath) workspaceIdToPath.set(wsId, wsPath);
    if (wsId && state.status && state.status.workspace) {
      workspaceMetaCache.set(wsId, { ...state.status.workspace });
    }
    sanitizeUnsupportedFeatureState();
    renderHeader();

    if (!state.status || state.status.state !== 'connected') {
      state.switchingWorkspace = false;
      state.switchingFromCache = false;
      state.loading = false;
      state.overview = null;
      renderHeader();
      renderTabs();
      renderBody();
      return;
    }

    if ((wsPath || wsId) && !state.data[state.tab]) {
      hydrateWorkspaceSnapshot(wsPath, wsId);
    }

    renderTabs();
    if (state.data[state.tab]) {
      renderBody();
    }
    void loadActivityTasks();

    const bypassCache = Boolean(force || (opts && opts.bypassCache));
    const overviewPromise = (!bypassCache && bootstrapFresh.overviewFresh)
      ? Promise.resolve()
      : api('GET', '/api/v1/overview', bypassCache ? { bypassCache: true } : {})
          .then((ov) => {
            if (myRefreshSeq !== refreshSeq || getCurrentWsPath() !== wsPath) return;
            if (
              isLocalNonWslWorkspace(state.status && state.status.workspace, wsPath)
              && ov && typeof ov.root === 'string' && ov.root
              && normalizeWsPathForCompare(ov.root) !== normalizeWsPathForCompare(wsPath)
            ) {
              state.overview = null;
              state.data = {};
              state.wikiChanges = [];
              state.error = tr('工作区与后端目录不一致，请点击顶部刷新重试。', 'Workspace root does not match backend root. Click Refresh to retry.');
              renderTabs();
              renderBody();
              return;
            }
            state.overview = ov;
            renderTabs();
            if (state.tab === 'triage' && state.data.triage && !isInteractiveFormActive()) {
              renderBody();
            }
          })
          .catch(() => {
            if (myRefreshSeq !== refreshSeq || getCurrentWsPath() !== wsPath) return;
            if (!state.overview) {
              state.overview = null;
              renderTabs();
            }
          });

    if (!bypassCache && bootstrapFresh.activeTabFresh && state.tab === 'sessions' && state.sessionTier === 'host') void loadWorkspaceTerminals();
    if (bypassCache || !bootstrapFresh.activeTabFresh) await loadActiveTab({ force, bypassCache });
    if (myRefreshSeq !== refreshSeq || getCurrentWsPath() !== wsPath) return;
    // Do not keep the switch spinner up while only badge counts are pending.
    if (state.switchingWorkspace) {
      state.switchingWorkspace = false;
      state.switchingFromCache = false;
      renderHeader();
      if (!state.data[state.tab]) renderBody();
    }
    scheduleIdlePrefetch(wsPath);
    await overviewPromise;
    if (myRefreshSeq !== refreshSeq || getCurrentWsPath() !== wsPath) return;
    state.lastRefreshFinishedAt = Date.now();
    schedulePersistSnapshot();
  } finally {
    if (myRefreshSeq === refreshSeq && state.switchingWorkspace && !wsSwitchFallbackTimer) {
      state.switchingWorkspace = false;
      state.switchingFromCache = false;
      renderHeader();
      renderBody();
    }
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
    const errCode = (state.status && state.status.errorCode) || '';
    const isEnvMissing = errCode === 'evolve_missing' || errCode === 'node_missing' || errCode === 'cli_outdated';
    retryBtn.disabled = true;
    retryBtn.textContent = isEnvMissing ? tr('检测中…', 'Checking…') : tr('重连中…', 'Reconnecting…');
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
const artifactBackBtn = $('artifact-back-btn');
if (artifactBackBtn) {
  artifactBackBtn.addEventListener('click', () => {
    if (typeof goBackArtifactModal === 'function') goBackArtifactModal();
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
    const jsonActBtn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-json-tree-action]') : null;
    if (jsonActBtn && jsonActBtn.dataset && jsonActBtn.dataset.jsonTreeAction) {
      e.preventDefault();
      const act = jsonActBtn.dataset.jsonTreeAction;
      const nodes = artifactModalBody.querySelectorAll('details.json-node');
      nodes.forEach((el) => {
        if (act === 'expand-all') el.open = true;
        else if (act === 'collapse-all') el.open = el.dataset.jsonDepth === '0';
      });
      return;
    }
    const kbBtn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-open-kb]') : null;
    if (kbBtn && kbBtn.dataset && kbBtn.dataset.openKb) {
      e.preventDefault();
      const targetId = kbBtn.dataset.openKb;
      if (typeof closeArtifactModal === 'function') closeArtifactModal();
      void openKbItem({ id: targetId, scope: state.kbScope });
      return;
    }
    const mdFileBtn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-open-md-file]') : null;
    if (mdFileBtn && mdFileBtn.dataset && mdFileBtn.dataset.openMdFile) {
      e.preventDefault();
      const target = mdFileBtn.dataset.openMdFile;
      const m = state.artifactModal;
      if (m && m.sessionId && typeof findMatchingSessionArtifact === 'function') {
        const matched = findMatchingSessionArtifact(m.artifactMap, target, m.artifactPath || '', m.runId || '');
        if (matched && typeof openArtifactModal === 'function') {
          void openArtifactModal(m.sessionId, matched.id, matched.label || matched.path, matched.runId || m.runId || '', { pushHistory: true });
          return;
        }
      }
      void openFileInOrca(target, { basePath: (m && m.sourcePath) || '' });
      return;
    }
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
const artifactOpenEditorBtn = $('artifact-open-editor-btn');
if (artifactOpenEditorBtn) {
  artifactOpenEditorBtn.addEventListener('click', async () => {
    const m = state.artifactModal;
    if (!m || !m.open || !m.text || typeof openMarkdownInEditor !== 'function') return;
    const opened = await openMarkdownInEditor({
      id: m.kbId || (m.sessionId ? `${m.sessionId}-${m.id}` : m.id),
      title: m.title || m.id,
      meta: m.meta || '',
      storage: m.storage || '',
      kbId: m.kbId || '',
      kbScope: m.kbScope || state.kbScope || 'local',
      sourcePath: m.sourcePath || '',
      sessionId: m.sessionId || '',
      runId: m.runId || '',
      artifactPath: m.artifactPath || '',
      artifactMap: Array.isArray(m.artifactMap) ? m.artifactMap : [],
      text: m.text,
      rawMode: Boolean(m.rawMode),
    });
    if (opened && typeof closeArtifactModal === 'function') {
      closeArtifactModal();
    } else if (!opened) {
      state.notice = {
        tone: 'warn',
        title: tr('无法打开主工作区阅读标签页', 'Cannot open main editor reader tab'),
        detail: tr('仅桌面端 Orca 关联本地工作区时支持宽屏标签页预览。', 'Wide editor tab preview requires Orca Desktop with an active local workspace.'),
      };
      renderBody();
    }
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
  } else if (e.key === 'Escape' && state.bindingMenu && state.bindingMenu.open) {
    closeBindingMenu();
  } else if (e.key === 'Escape' && state.kbTopicDropdownOpen) {
    state.kbTopicDropdownOpen = false;
    state.kbTopicFilter = '';
    renderBody();
  } else if (e.key === 'Escape') {
    closeAllSkillActionMenus(null);
  }
});
const wsMetaTrigger = $('ws-meta');
if (wsMetaTrigger) {
  wsMetaTrigger.addEventListener('click', (e) => {
    e.stopPropagation();
    void openBindingMenu();
  });
  wsMetaTrigger.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      void openBindingMenu();
    }
  });
}
document.addEventListener('click', (e) => {
  if (state.bindingMenu && state.bindingMenu.open) {
    const bindMenu = $('ws-bind-menu');
    const bindBtn = $('ws-meta');
    const inMenu = bindMenu && typeof bindMenu.contains === 'function' && e.target && bindMenu.contains(e.target);
    const inBtn = bindBtn && typeof bindBtn.contains === 'function' && e.target && bindBtn.contains(e.target);
    if (!inMenu && !inBtn) closeBindingMenu();
  }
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

function clearWsSwitchFallbackTimer() {
  if (wsSwitchFallbackTimer) {
    clearTimeout(wsSwitchFallbackTimer);
    wsSwitchFallbackTimer = null;
  }
}

// The host can return to the original project before the worker emits a switch.
// Retry past the worker's 2 s focus cache, without accepting another project's data.
function scheduleWorkspaceConfirmation(attempt = 0) {
  clearWsSwitchFallbackTimer();
  if (attempt >= 3) {
    state.loading = false;
    state.error = tr('未能确认当前工作区，请点击顶部刷新。', 'Could not confirm the current workspace. Refresh the panel.');
    renderBody();
    return;
  }
  wsSwitchFallbackTimer = setTimeout(() => {
    wsSwitchFallbackTimer = null;
    if (state.workspacePending) return refreshAll(false, { checkStatus: true, confirmAttempt: attempt });
  }, 700 * (attempt + 1));
}

function resetWorkspaceViewState() {
  if (typeof disposeRichMedia === 'function') disposeRichMedia();
  state.overview = null;
  state.data = {};
  state.wikiChanges = [];
  state.error = null;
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
  state.wfDetailCache = {};
  state.wfSelectedStepId = null;
  state.wfArtifactsExpanded = {};
  state.wfProgressExpanded = {};
  state.wfExecProgress = null;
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
  resetTerminalMonitor();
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
}

function beginWorkspaceSwitch(nextWs, opts = {}) {
  const fromHostEvent = Boolean(opts && opts.fromHostEvent);
  // A host preview can paint cached data before the worker confirms its scope.
  state.workspacePending = fromHostEvent;
  clearWsSwitchFallbackTimer();
  cancelIdlePrefetch();
  if (persistSnapshotTimer) {
    clearTimeout(persistSnapshotTimer);
    persistSnapshotTimer = null;
  }
  if (sseMutationTimer) {
    clearTimeout(sseMutationTimer);
    sseMutationTimer = null;
  }
  if (sseFlushTimer) {
    clearTimeout(sseFlushTimer);
    sseFlushTimer = null;
  }
  ssePendingHasExternal = false;
  const prevPath = getCurrentWsPath();
  const prevId = getCurrentWsId();
  if (prevPath) saveWorkspaceToMemory(prevPath, prevId);

  const nextId = (nextWs && nextWs.workspaceId) || '';
  const knownPath = (nextWs && nextWs.path) || (nextId && workspaceIdToPath.get(nextId)) || '';
  if (nextId && nextWs && nextWs.path) {
    workspaceIdToPath.set(nextId, nextWs.path);
    workspaceMetaCache.set(nextId, { ...nextWs });
  }
  activeWsId = nextId;
  activeWsPath = knownPath;
  tabLoadSeq += 1;
  refreshSeq += 1;
  if (typeof invalidateWorkflowDetailRequests === 'function') {
    invalidateWorkflowDetailRequests();
  }

  resetWorkspaceViewState();

  const isDisconnectedNext = !fromHostEvent && Boolean(!nextWs || nextWs.remoteReason || !nextWs.path);
  if (isDisconnectedNext) {
    state.switchingWorkspace = false;
    state.switchingFromCache = false;
    state.loading = false;
    state.status = {
      ...(state.status || { version: null, apiVersion: null, capabilities: [] }),
      state: 'disconnected',
      workspace: nextWs || null,
      error: (nextWs && nextWs.remoteReason) || null,
    };
  } else {
    state.switchingWorkspace = true;
    const prevStatus = state.status;
    state.status = {
      ...(prevStatus || { version: null, apiVersion: null, capabilities: [] }),
      state: 'connected',
      workspace: {
        ...(nextWs || {}),
        ...(knownPath && !(nextWs && nextWs.path) ? { path: knownPath } : {}),
      },
      error: null,
    };
    hydrateWorkspaceSnapshot(knownPath, nextId);
    state.switchingFromCache = Boolean(state.data[state.tab]);
    state.loading = !state.switchingFromCache;
  }

  renderHeader();
  renderTabs();
  renderBody();

  if (fromHostEvent) scheduleWorkspaceConfirmation();
}

window.orca.plugin.on('backend.status', (next) => {
  if (
    (state.switchingWorkspace || state.workspacePending)
    && activeWsId
    && next?.workspace?.workspaceId !== activeWsId
  ) {
    return;
  }
  if (state.workspacePending) {
    if (next?.state === 'connected' && next.workspace?.path) {
      void refreshAll(false, { status: next });
    }
    return;
  }
  const prevConnected = Boolean(state.status && state.status.state === 'connected');
  const prevWsId = getCurrentWsId();
  const prevWsPath = getCurrentWsPath();
  const prevHostId = (state.status && state.status.workspace && state.status.workspace.hostId) || 'local';
  const nextWsObj = next && next.workspace;
  const isBindingOnlyConnectedUpdate = Boolean(
    prevConnected
    && next && next.state === 'connected'
    && !state.switchingWorkspace
    && nextWsObj
    && nextWsObj.workspaceId && nextWsObj.workspaceId === prevWsId
    && nextWsObj.path && normalizeWsPathForCompare(nextWsObj.path) === normalizeWsPathForCompare(prevWsPath)
    && ((nextWsObj.hostId || 'local') === prevHostId)
  );
  state.status = next;
  applyPanelBindingMeta(next);
  if (next && next.workspace) {
    if (next.workspace.workspaceId) activeWsId = next.workspace.workspaceId;
    if (next.workspace.path) activeWsPath = next.workspace.path;
    if (next.workspace.workspaceId && next.workspace.path) {
      workspaceIdToPath.set(next.workspace.workspaceId, next.workspace.path);
    }
  }
  if (next && next.state !== 'connected') {
    state.switchingWorkspace = false;
    state.switchingFromCache = false;
    state.loading = false;
  }
  renderHeader();
  if (!isBindingOnlyConnectedUpdate) {
    renderBody();
  }
});

if (window.orca && typeof window.orca.on === 'function') {
  try {
    window.orca.on('workspace.changed', (payload) => {
      if (state.autoFollowWorkspace === false) return;
      // Gate direct host workspace.changed broadcast (Q3 Option A):
      // Only main-bound panels accept optimistic main-window host events;
      // pending / split-window / pinned panels wait for targeted Worker events.
      if (!state.panelBinding || state.panelBinding.mode !== 'main') return;
      const ctx = payload && typeof payload === 'object' ? payload.context : null;
      const nextId = ctx && typeof ctx.workspaceId === 'string' ? ctx.workspaceId : '';
      const curId = getCurrentWsId();
      if (!ctx || !nextId) {
        if (curId || activeWsPath) {
          beginWorkspaceSwitch(null, { fromHostEvent: true });
        }
        return;
      }
      if (!curId && !activeWsPath && !state.status) {
        activeWsId = nextId;
        return;
      }
      if (nextId === curId) return;
      const knownMeta = workspaceMetaCache.get(nextId);
      const previewWs = {
        workspaceId: nextId,
        kind: (knownMeta && knownMeta.kind) || null,
        project: (knownMeta && knownMeta.project) || null,
        name: ctx.displayName || (knownMeta && knownMeta.name) || null,
        branch: ctx.branch || (knownMeta && knownMeta.branch) || null,
        path: workspaceIdToPath.get(nextId) || (knownMeta && knownMeta.path) || null,
        hostId: (knownMeta && knownMeta.hostId) || null,
        remoteReason: (knownMeta && knownMeta.remoteReason) || null,
      };
      beginWorkspaceSwitch(previewWs, { fromHostEvent: true });
    });
  } catch {}
}

window.orca.plugin.on('workspace.agent', onTerminalAgentStatus);
let lastVisibilityReportAt = 0;
let pointerVisibilityTimer = null;
function reportPanelVisibilityToWorker(opts = {}) {
  if (!window.orca || !window.orca.plugin || typeof window.orca.plugin.request !== 'function') return;
  const now = Date.now();
  const minInterval = typeof opts.throttleMs === 'number'
    ? opts.throttleMs
    : (opts.throttle ? 1200 : 0);
  if (minInterval > 0 && now - lastVisibilityReportAt < minInterval) return;
  lastVisibilityReportAt = now;
  const vis = getPanelVisibilityFlags();
  const payload = {
    visible: typeof opts.visible === 'boolean' ? opts.visible : vis.visible,
    ...(typeof opts.focused === 'boolean' ? { focused: opts.focused } : (typeof vis.focused === 'boolean' ? { focused: vis.focused } : {})),
    ...(opts.userAction ? { userAction: true } : {}),
  };
  void window.orca.plugin.request('panel.reportVisibility', payload, { timeoutMs: 5000 }).then((res) => {
    if (res && typeof res === 'object') {
      applyPanelBindingMeta(res);
      renderHeader();
    }
  }).catch(() => {});
}
document.addEventListener('visibilitychange', () => {
  if (terminalViewVisible()) startTerminalMonitor();
  else stopTerminalMonitor();
  reportPanelVisibilityToWorker({ visible: document.visibilityState !== 'hidden' });
});
if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('pagehide', () => {
    if (pointerVisibilityTimer) {
      clearTimeout(pointerVisibilityTimer);
      pointerVisibilityTimer = null;
    }
    reportPanelVisibilityToWorker({ visible: false });
  });
  window.addEventListener('focus', () => {
    const mode = state.panelBinding && state.panelBinding.mode;
    if (mode === 'window' || mode === 'main') {
      const throttleMs = (mode === 'window' || state.windowCount > 1) ? 1000 : 5000;
      reportPanelVisibilityToWorker({ visible: true, focused: true, userAction: true, throttleMs });
    }
  });
}
if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('pointerdown', () => {
    const mode = state.panelBinding && state.panelBinding.mode;
    if (mode !== 'window' && mode !== 'main') return;
    if (pointerVisibilityTimer) clearTimeout(pointerVisibilityTimer);
    // Wait briefly so Electron finishes updating OS window focus before querying `orca window list`.
    pointerVisibilityTimer = setTimeout(() => {
      pointerVisibilityTimer = null;
      const throttleMs = (mode === 'window' || state.windowCount > 1) ? 1000 : 5000;
      reportPanelVisibilityToWorker({ visible: true, focused: true, userAction: true, throttleMs });
    }, 70);
  }, { capture: true, passive: true });
}
window.orca.plugin.on('workspace.switched', (nextWs) => {
  clearWsSwitchFallbackTimer();
  applyPanelBindingMeta(nextWs);
  const nextId = (nextWs && nextWs.workspaceId) || '';
  const nextPath = (nextWs && nextWs.path) || '';
  if (nextId && nextPath) {
    workspaceIdToPath.set(nextId, nextPath);
    workspaceMetaCache.set(nextId, { ...nextWs });
  }
  const curHostId = (state.status && state.status.workspace && state.status.workspace.hostId) || 'local';
  const nextHostId = (nextWs && nextWs.hostId) || 'local';
  const sameConnectedWorkspace = Boolean(
    !state.workspacePending
    && !state.switchingWorkspace
    && state.status && state.status.state === 'connected'
    && nextWs && !nextWs.remoteReason
    && nextId && nextId === getCurrentWsId()
    && nextPath && normalizeWsPathForCompare(nextPath) === normalizeWsPathForCompare(getCurrentWsPath())
    && nextHostId === curHostId
  );
  if (sameConnectedWorkspace) {
    state.status = {
      ...state.status,
      workspace: { ...state.status.workspace, ...nextWs },
    };
    renderHeader();
    return;
  }
  const alreadyPrepared = Boolean(state.switchingWorkspace && nextId && activeWsId === nextId
    && (!activeWsPath || normalizeWsPathForCompare(activeWsPath) === normalizeWsPathForCompare(nextPath))
    && (!state.status?.workspace?.hostId || state.status.workspace.hostId === nextWs.hostId));
  if (nextWs && (nextWs.remoteReason || !nextWs.path)) {
    beginWorkspaceSwitch(nextWs, { fromHostEvent: false });
    return;
  }
  if (!alreadyPrepared) {
    beginWorkspaceSwitch(nextWs, { fromHostEvent: false });
  } else {
    state.workspacePending = false;
    state.error = null;
    activeWsPath = nextPath;
    state.status = {
      ...(state.status || { state: 'connected', version: null, apiVersion: null, capabilities: [] }),
      workspace: nextWs,
    };
    if (!state.data[state.tab] && nextPath) {
      hydrateWorkspaceSnapshot(nextPath, nextId);
      if (state.data[state.tab]) {
        state.switchingFromCache = true;
        state.loading = false;
      }
    }
    renderHeader();
    renderTabs();
    renderBody();
  }
  void refreshAll(false, { checkStatus: true });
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
  const mutData = payload && payload.data && typeof payload.data === 'object' ? payload.data : null;
  const mutPath = mutData && typeof mutData.path === 'string' ? mutData.path : '';
  const mutSource = mutData && typeof mutData.source === 'string' ? mutData.source : '';
  if (
    mutSource === 'fs-watch'
    || mutSource === 'sse-reconnect'
    || !mutPath
    || mutPath !== state.lastLocalMutationPath
  ) {
    ssePendingHasExternal = true;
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
    const hasExternal = ssePendingHasExternal;
    ssePendingHasExternal = false;
    if (isInteractiveFormActive()) {
      state.sseRefreshPending = true;
      return;
    }
    const now = Date.now();
    if (!hasExternal && now - state.lastLocalMutationAt < 1200 && state.lastRefreshFinishedAt >= state.lastLocalMutationAt) {
      return;
    }
    void refreshAll(false, { bypassCache: true });
  }, 350);
});
document.addEventListener('focusout', () => {
  if (state.sseRefreshPending) {
    scheduleFlushPendingSseRefresh(true);
  }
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
  } else if (cmd === 'open-kb' && payload && payload.id) {
    void openKbItem({ id: payload.id, scope: payload.scope || state.kbScope });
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
      settingReaderMode,
      storedReaderMode,
      settingAutoFollow,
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
      hasSettings ? window.orca.settings.get('readerMode').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('readerMode').catch(() => null) : Promise.resolve(null),
      hasSettings ? window.orca.settings.get('autoFollowWorkspace').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('codeGraphLayout').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('triageLayout').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('triageCollapsed').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('telemetryLayout').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('telemetryCollapsed').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('doctorLayout').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get(SNAPSHOT_STORAGE_KEY).catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('orcaAgentLaunchPref').catch(() => null) : Promise.resolve(null),
    ]);

    state.autoFollowWorkspace = settingAutoFollow !== false;
    if (hasSettings && typeof window.orca.settings.onDidChange === 'function') {
      try {
        window.orca.settings.onDidChange((change) => {
          if (change && change.key === 'autoFollowWorkspace') {
            state.autoFollowWorkspace = change.newValue !== false;
          }
        });
      } catch {}
    }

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
    const savedReaderMode = settingReaderMode === 'editor' || settingReaderMode === 'modal'
      ? settingReaderMode
      : (storedReaderMode === 'editor' || storedReaderMode === 'modal' ? storedReaderMode : 'editor');
    state.readerMode = resolveReaderMode(savedReaderMode);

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

    if (savedSnapshots && typeof savedSnapshots === 'object' && !Array.isArray(savedSnapshots)) {
      persistedSnapshots = savedSnapshots;
      for (const [p, entry] of Object.entries(savedSnapshots)) {
        if (entry && typeof entry.workspaceId === 'string' && entry.workspaceId) {
          if (!workspaceIdToPath.has(entry.workspaceId)) workspaceIdToPath.set(entry.workspaceId, p);
        }
      }
      const wsPath = getCurrentWsPath();
      const wsId = getCurrentWsId();
      if ((wsPath || wsId) && !state.data[state.tab] && hydrateWorkspaceSnapshot(wsPath, wsId)) {
        renderTabs();
        renderBody();
      }
    }
    await hydrateAgentLaunchPrefFromStores(savedAgentLaunchPref);
  } catch {}
})();
void refreshAll(false, { checkStatus: true });

function renderTriageTab(body, d, counts) {
  const changes = (d && d.pendingChanges) || [];
  const allWikiChanges = Array.isArray(state.wikiChanges) && state.wikiChanges.length ? state.wikiChanges : changes;
  const appliedChanges = allWikiChanges.filter((ch) => ch.state === 'applied');
  const conflicts = (d && (d.conflicts || d.openConflicts)) || [];
  const reminders = (d && d.reminders) || [];
  const unharvested = (d && d.unharvested) || [];
  const closeoutJobs = (d && d.closeoutJobs) || [];
  const hookJobs = (d && d.hookJobs) || [];
  const harvestCandidates = ((d && d.harvests) || []).flatMap((h) =>
    (h.candidates || []).map((c) => ({ closeoutId: h.closeoutId, sessionId: h.sessionId, ...c })),
  );
  const queuedSessionIds = new Set(closeoutJobs.map((j) => j.session_id));
  const totalPending = changes.length + conflicts.length + reminders.length + unharvested.length + closeoutJobs.length + hookJobs.length + harvestCandidates.length;
  const opsCount = reminders.length + unharvested.length + closeoutJobs.length + hookJobs.length;
  const tf = state.triageFilter || 'all';
  const showChanges = tf === 'all' || tf === 'changes';
  const showHarvests = tf === 'all' || tf === 'harvests';
  const showConflicts = tf === 'all' || tf === 'conflicts';
  const showOps = tf === 'all' || tf === 'ops';
  const visibleCount = (showChanges ? changes.length + (tf === 'changes' ? appliedChanges.length : 0) : 0)
    + (showHarvests ? harvestCandidates.length : 0)
    + (showConflicts ? conflicts.length : 0)
    + (showOps ? opsCount : 0);

  const wsPath = (state.status && state.status.workspace && state.status.workspace.path) || '';
  const pathBase = wsPath ? wsPath.replace(/[\\/]+$/, '').split(/[\\/]/).pop() : '';
  const projectId = (state.overview && state.overview.projectId) || pathBase || (state.status && state.status.workspace && state.status.workspace.name) || '';
  const formatRecommendedCmd = (cmd) => (projectId ? String(cmd || '').replace(/<project-id>/g, projectId) : String(cmd || ''));
  const tipJumpWorkflow = tr('跳转到「会话 → 工作流」，查看该会话的步骤时间线、Run 证据与产物', 'Jump to Sessions → Workflow to inspect steps, runs, and artifacts');
  const tipJumpHost = tr('跳转到「会话 → 宿主历史」，查看对话正文并可直接一键提炼知识候选', 'Jump to Sessions → Host to read this transcript and harvest candidates');
  const TRIAGE_CHEVRON_SVG = '<svg class="row-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 6 8 10 12 6"/></svg>';
  const visibleSectionIds = [];
  const renderTriageSection = (secId, titleHtml, controlsHtml, innerHtml) => {
    visibleSectionIds.push(secId);
    const collapsed = Boolean(state.triageCollapsed && state.triageCollapsed[secId]);
    const tip = collapsed ? tr('展开此模块', 'Expand section') : tr('收起此模块', 'Collapse section');
    return `<div class="card cg-mod ${collapsed ? 'collapsed' : ''}" data-triage-sec="${secId}">
      <div class="cg-mod-head">
        <div class="cg-mod-trigger" data-triage-toggle-sec="${secId}" aria-expanded="${collapsed ? 'false' : 'true'}">
          <span class="card-title">${titleHtml}</span>
        </div>
        <div class="cg-mod-controls">
          ${controlsHtml}
          <button class="icon-btn" type="button" data-triage-toggle-sec="${secId}" data-tip="${tip}" aria-label="${tip}">${TRIAGE_CHEVRON_SVG}</button>
        </div>
      </div>
      <div class="cg-mod-body"${collapsed ? ' hidden' : ''}>${innerHtml}</div>
    </div>`;
  };

  const renderWikiChangeRow = (ch) => {
    const showDiff = state.triageOpen.diffId === ch.id;
    const busyCh = state.runningKey === `apply:${ch.id}`;
    const isApplied = ch.state === 'applied';
    return `<div class="row-item">
      <div class="row-main">
        <div class="row-body">
          <span class="row-title mono" style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(ch.entry)}</span>
          <div class="muted mono">${tr('变更', 'change')}:${escapeHtml((ch.id || '').slice(0, 12))} · ${shortHash(ch.beforeSha256)} → ${shortHash(ch.afterSha256)} · ${tr('来源', 'sources')}:${(ch.sources || []).length}${ch.review && ch.review.relationship ? ` · ${escapeHtml(tRel(ch.review.relationship))}` : ''}</div>
          ${ch.review && ch.review.rationale ? `<div class="muted">${escapeHtml(ch.review.rationale)}</div>` : ''}
        </div>
        <div class="row-aside">
          <span class="pill ${isApplied ? 'ok' : 'warn'}">${escapeHtml(isApplied ? tOp('applied') : tOp(ch.operation))}</span>
          <button class="btn sm" type="button" data-toggle-diff="${escapeHtml(ch.id)}">${showDiff ? tr('收起 Diff', 'Hide Diff') : tr('查看 Diff', 'View Diff')}</button>
          ${isApplied
            ? `<button class="btn sm" type="button" data-open-kb="${escapeHtml(ch.entry)}">${tr('查看条目', 'Open Entry')}</button>`
            : `<button class="btn sm primary" type="button" data-apply-change="${escapeHtml(ch.id)}" ${busyCh ? 'disabled' : ''}>${busyCh ? tr('应用中…', 'Applying…') : tr('应用变更', 'Apply')}</button>`}
        </div>
      </div>
      ${showDiff ? renderInlineDiff(ch.before, ch.after) : ''}
    </div>`;
  };

  const activeTasks = (state.activity && Array.isArray(state.activity.tasks)) ? state.activity.tasks : [];
  const bgHarvestPendingRunning = activeTasks.some((t) => t.status === 'running' && t.action === 'harvest-pending');
  const isBgSessionHarvestRunning = (sid) =>
    bgHarvestPendingRunning || activeTasks.some((t) => t.status === 'running' && t.action === 'harvest-session' && t.context === `session=${sid}`);

  const sectionsHtml = [
    showOps && unharvested.length ? renderTriageSection(
      'unharvested',
      `${tr('未提炼会话', 'Unharvested Sessions')} ${helpIcon(tr('已完结但尚未提炼经验教训的工作流会话。点击「提炼」会在后台运行 evolve kb harvest session 生成待审知识候选，不会直接改代码或 Wiki。', 'Completed workflow sessions not yet harvested. Click Harvest to extract knowledge candidates in background.'))}`,
      `<span class="pill warn">${unharvested.length}</span>`,
      unharvested.map((u) => {
        const queued = queuedSessionIds.has(u.id);
        const busyOne = state.runningKey === `session:${u.id}` || state.runningKey === 'pending' || isBgSessionHarvestRunning(u.id);
        return `<div class="row-item">
          <div class="row-main">
            <div class="row-body">
              <span class="row-title mono" style="overflow:hidden;text-overflow:ellipsis;">${escapeHtml(u.id)}</span>
              <div class="muted">${tr('信号', 'Signals')} ${(u.evolve_signals || []).length} · ${escapeHtml(u.completed_at || '')}</div>
              ${Array.isArray(u.evolve_signals) && u.evolve_signals.length ? `<div class="muted mono">${escapeHtml(u.evolve_signals.slice(0, 3).join(', '))}</div>` : ''}
            </div>
            <div class="row-aside">
              ${queued ? `<span class="pill">${tr('已入队', 'Queued')}</span>` : ''}
              <button class="btn sm ghost" type="button" data-jump-session="${escapeHtml(u.id)}" data-jump-tier="workflow" data-tip="${escapeHtml(tipJumpWorkflow)}">${tr('会话', 'Session')}</button>
              <button class="btn sm" type="button" data-harvest-session="${escapeHtml(u.id)}" ${busyOne ? 'disabled' : ''} data-tip="${tr(`在后台执行 evolve kb harvest session ${u.id}（单步空闲超时默认 5 分钟，随模型 timeoutMs 自动放宽并在串行推进时重置；点击顶栏「任务」查看实时日志）。`, `Run evolve kb harvest session ${u.id} in background (5m default idle timeout per step, scales with model timeoutMs & resets on progress; see Tasks drawer for live logs).`)}">${busyOne ? tr('后台提炼中…', 'Harvesting…') : tr('提炼', 'Harvest')}</button>
            </div>
          </div>
        </div>`;
      }).join(''),
    ) : '',
    showOps && closeoutJobs.length ? renderTriageSection(
      'closeouts',
      `${tr('收尾任务队列', 'Closeout Queue')} ${helpIcon(tr('执行 session complete 后自动生成的后台知识收尾任务队列。点击「全部提炼」会在后台运行 evolve kb harvest pending（不受 2 分钟 RPC 超时限制）。', 'Background closeout queue created by session complete. Click Harvest All to run evolve kb harvest pending in background.'))}`,
      `<button class="btn primary sm" type="button" id="btn-harvest-pending" ${state.runningKey || bgHarvestPendingRunning ? 'disabled' : ''} data-tip="${tr('在后台按会话串行提炼待收尾任务（单步空闲超时默认 5 分钟，随模型 timeoutMs 自动放宽并重置），点击顶栏「运行中」可查看实时日志与中止。', 'Harvest pending sessions serially in background (5m default idle timeout per step, scales with model timeoutMs & auto-resets); open Tasks drawer for live logs or cancel.')}">${state.runningKey === 'pending' || bgHarvestPendingRunning ? tr('后台执行中…', 'Running…') : tr('全部提炼', 'Harvest All')}</button>
      <span class="pill warn">${closeoutJobs.length}</span>`,
      closeoutJobs.map((cl) => `<div class="row-item">
        <div class="row-main">
          <div class="row-body">
            <span class="row-title mono">${escapeHtml(cl.session_id || cl.receipt_id)}</span>
            <div class="muted mono">${tr('回执', 'receipt')}:${escapeHtml((cl.receipt_id || '').slice(0, 12))} · ${tr('尝试', 'attempts')}:${cl.attempts ?? 0}</div>
          </div>
          <div class="row-aside">
            ${cl.session_id ? `<button class="btn sm ghost" type="button" data-jump-session="${escapeHtml(cl.session_id)}" data-jump-tier="workflow" data-tip="${escapeHtml(tipJumpWorkflow)}">${tr('会话', 'Session')}</button>` : ''}
            <span class="pill ${cl.state === 'failed' ? 'err' : cl.state === 'done' ? 'ok' : 'warn'}">${escapeHtml(tStatus(cl.state))}</span>
          </div>
        </div>
        ${cl.last_error ? `<div class="err-box">${escapeHtml(cl.last_error)}</div>` : ''}
      </div>`).join(''),
    ) : '',
    showHarvests && harvestCandidates.length ? renderTriageSection(
      'candidates',
      `${tr('提炼候选', 'Harvest Candidates')} ${helpIcon(tr('从已完成会话中提炼出的经验、规则或 Wiki 建议草案，经审核决定发布到 Wiki 或路由至 Skill 改进。', 'Candidates extracted from completed sessions ready to publish or route.'))}`,
      `<span class="pill">${harvestCandidates.length}</span>`,
      harvestCandidates.map((cand, idx) => {
        const cid = String(cand.id || cand.candidate_id || idx);
        const cKey = `${cand.closeoutId}:${cid}`;
        const defaultTitle = String(cand.title || cand.content || cid).slice(0, 80);
        const openPub = state.triageOpen.publishKey === cKey;
        const openRoute = state.triageOpen.routeKey === cKey;
        const busyCand = state.runningKey === `cand:${cKey}`;
        const rs = cand.route_state;
        const routeBadge = rs && rs.route ? `${tRoute(rs.route)} · ${tStatus(rs.status || 'routed')}` : tKind(String(cand.candidate_kind || 'candidate'));
        return `<div class="row-item">
          <div class="row-main">
            <div class="row-body">
              <span class="row-title clamp-2">${escapeHtml(defaultTitle)}</span>
              <div class="muted mono">${tr('收尾', 'closeout')}:${escapeHtml(String(cand.closeoutId || '').slice(0, 10))} · id:${escapeHtml(cid.slice(0, 14))}</div>
              ${cand.content && cand.title ? `<div class="muted">${escapeHtml(String(cand.content).slice(0, 180))}</div>` : ''}
            </div>
            <div class="row-aside">
              <span class="pill ${rs && rs.status === 'applied' ? 'ok' : ''}">${escapeHtml(routeBadge)}</span>
              ${cand.sessionId ? `<button class="btn sm ghost" type="button" data-jump-session="${escapeHtml(cand.sessionId)}" data-jump-tier="host" data-tip="${escapeHtml(tipJumpHost)}">${tr('会话', 'Session')}</button>` : ''}
              <button class="btn sm ok" type="button" data-toggle-publish="${escapeHtml(cKey)}" ${busyCand ? 'disabled' : ''} data-tip="${tr('展开表单将该候选发布为正式 Wiki 条目', 'Open form to publish this candidate to Wiki')}">${openPub ? tr('收起', 'Close') : tr('发布', 'Publish')}</button>
              <button class="btn sm" type="button" data-toggle-route="${escapeHtml(cKey)}" ${busyCand ? 'disabled' : ''} data-tip="${tr('将该候选分流至 Wiki、Skill 设计或确定性检查并记录状态', 'Route this candidate to Wiki, Skill design, or deterministic check')}">${openRoute ? tr('收起', 'Close') : tr('路由', 'Route')}</button>
            </div>
          </div>
          ${openPub ? `<form class="inline-form" data-publish-form="${escapeHtml(cKey)}" data-closeout-id="${escapeHtml(cand.closeoutId || '')}" data-candidate-id="${escapeHtml(cid)}">
            <div><label class="field-label">${tr('Wiki 标题', 'Wiki Title')}</label><input class="input" name="title" value="${escapeHtml(defaultTitle)}" required /></div>
            <div class="field-row">
              <input class="input" name="entry" placeholder="${tr('可选条目路径（如 entries/my-guide）', 'Optional entry path (e.g. entries/my-guide)')}" value="${escapeHtml(cand.entry || '')}" />
              <select class="select" name="scope" style="width:104px;">
                <option value="project">${tScope('project')}</option>
                <option value="global">${tScope('global')}</option>
              </select>
            </div>
            <div class="field-row" style="justify-content:flex-end;">
              <button class="btn sm" type="button" data-cancel-triage-form>${tr('取消', 'Cancel')}</button>
              <button class="btn sm primary" type="submit" ${busyCand ? 'disabled' : ''}>${tr('确认发布', 'Publish')}</button>
            </div>
          </form>` : ''}
          ${openRoute ? `<form class="inline-form" data-route-form="${escapeHtml(cKey)}" data-closeout-id="${escapeHtml(cand.closeoutId || '')}" data-candidate-id="${escapeHtml(cid)}">
            <div class="field-row">
              <select class="select" name="route" style="flex:1;">
                <option value="wiki" ${rs && rs.route === 'wiki' ? 'selected' : ''}>${tRoute('wiki')}</option>
                <option value="skill-design" ${rs && rs.route === 'skill-design' ? 'selected' : ''}>${tRoute('skill-design')}</option>
                <option value="skill-addition" ${rs && rs.route === 'skill-addition' ? 'selected' : ''}>${tRoute('skill-addition')}</option>
                <option value="deterministic-check" ${rs && rs.route === 'deterministic-check' ? 'selected' : ''}>${tRoute('deterministic-check')}</option>
              </select>
              <select class="select" name="status" style="flex:1;">
                <option value="routed" ${!rs || rs.status === 'routed' ? 'selected' : ''}>${tStatus('routed')}</option>
                <option value="applied" ${rs && rs.status === 'applied' ? 'selected' : ''}>${tStatus('applied')}</option>
                <option value="rolled_back" ${rs && rs.status === 'rolled_back' ? 'selected' : ''}>${tStatus('rolled_back')}</option>
              </select>
              <select class="select" name="scope" style="width:96px;">
                <option value="project">${tScope('project')}</option>
                <option value="global">${tScope('global')}</option>
              </select>
            </div>
            <div class="field-row">
              <input class="input" name="skillId" placeholder="${tr('可选目标 Skill ID（如 ew-orchestrate）', 'Optional target Skill ID (e.g. ew-orchestrate)')}" value="${escapeHtml((rs && rs.skill_id) || '')}" />
            </div>
            <div class="field-row" style="justify-content:flex-end;">
              <button class="btn sm" type="button" data-cancel-triage-form>${tr('取消', 'Cancel')}</button>
              <button class="btn sm primary" type="submit" ${busyCand ? 'disabled' : ''}>${tr('确认路由', 'Save Route')}</button>
            </div>
          </form>` : ''}
        </div>`;
      }).join(''),
    ) : '',
    showChanges && changes.length ? renderTriageSection(
      'changes',
      `${tr('待应用 Wiki 变更', 'Pending Wiki Changes')} ${helpIcon(tr('由 kb propose 生成的 Wiki 文件变更提案，带 SHA-256 基线校验，核对红绿 Diff 后点击「应用变更」正式写入。', 'Governed Wiki proposals with SHA-256 baseline check. Review diff before applying.'))}`,
      `<span class="pill warn">${changes.length}</span>`,
      changes.map(renderWikiChangeRow).join(''),
    ) : '',
    tf === 'changes' && appliedChanges.length ? renderTriageSection(
      'appliedChanges',
      tr('已应用 Wiki 变更历史', 'Applied Wiki Changes'),
      `<span class="pill ok">${appliedChanges.length}</span>`,
      appliedChanges.slice(0, 20).map(renderWikiChangeRow).join(''),
    ) : '',
    showConflicts && conflicts.length ? renderTriageSection(
      'conflicts',
      `${tr('知识冲突', 'Knowledge Conflicts')} ${helpIcon(tr('检测到内容矛盾的两条知识记录，需要人工决定取代、合并或忽略。', 'Conflicting knowledge records awaiting supersede, merge, or dismiss.'))}`,
      `<span class="pill err">${conflicts.length}</span>`,
      conflicts.map((c) => {
        const conflictId = c.conflict_id || c.id || '';
        const openConf = Boolean(conflictId) && state.triageOpen.conflictId === conflictId;
        const busyConf = state.runningKey === `conflict:${conflictId}`;
        return `<div class="row-item">
          <div class="row-main">
            <div class="row-body">
              <div class="chip-bar" style="gap:4px;">
                <button type="button" class="link-chip" data-open-kb="${escapeHtml(c.left_id)}">${escapeHtml(shortLabel(c.left_id, 26))}</button>
                <span class="muted">vs</span>
                ${c.right_id
                  ? `<button type="button" class="link-chip" data-open-kb="${escapeHtml(c.right_id)}">${escapeHtml(shortLabel(c.right_id, 26))}</button>`
                  : `<span class="muted mono">${tr('证据反馈', 'evidence')}</span>`}
              </div>
              <div class="muted">${escapeHtml(tRel(c.relation || ''))}${typeof c.score === 'number' ? ` · ${tr('分值', 'score')} ${c.score.toFixed(2)}` : ''}${c.detected_by ? ` · ${escapeHtml(c.detected_by)}` : ''}</div>
              ${c.reason ? `<div class="muted">${escapeHtml(c.reason)}</div>` : ''}
            </div>
            <div class="row-aside">
              <span class="pill err">${escapeHtml(tStatus(c.status || 'open'))}</span>
              <button class="btn sm" type="button" data-toggle-conflict="${escapeHtml(conflictId)}" ${busyConf || !conflictId ? 'disabled' : ''}>${openConf ? tr('收起', 'Close') : tr('裁决', 'Resolve')}</button>
            </div>
          </div>
          ${openConf ? `<form class="inline-form" data-conflict-form="${escapeHtml(conflictId)}">
            ${c.evidence ? `<pre class="code-preview" style="max-height:110px;">${escapeHtml(JSON.stringify(c.evidence, null, 2))}</pre>` : ''}
            <div>
              <label class="field-label">${tr('裁决结论', 'Resolution')}</label>
              <select class="select" name="status">
                <option value="resolved_superseded">${tr('已取代 (resolved_superseded)', 'Superseded (resolved_superseded)')}</option>
                <option value="resolved_merged">${tr('已合并 (resolved_merged)', 'Merged (resolved_merged)')}</option>
                <option value="dismissed">${tr('误报/忽略 (dismissed)', 'Dismissed')}</option>
              </select>
            </div>
            <div><input class="input" name="changeId" placeholder="${tr('可选关联 Wiki Change ID', 'Optional related Wiki Change ID')}" /></div>
            <div><textarea class="textarea" name="rationale" placeholder="${tr('可选裁决说明…', 'Optional rationale…')}"></textarea></div>
            <div class="field-row" style="justify-content:flex-end;">
              <button class="btn sm" type="button" data-cancel-triage-form>${tr('取消', 'Cancel')}</button>
              <button class="btn sm primary" type="submit" ${busyConf ? 'disabled' : ''}>${tr('提交裁决', 'Submit')}</button>
            </div>
          </form>` : ''}
        </div>`;
      }).join(''),
    ) : '',
    showOps && reminders.length ? renderTriageSection(
      'reminders',
      `${tr('待处理提醒', 'Reminders')} ${helpIcon(tr('由宿主 Hook 或会话收尾触发的轻量提醒，点击「确认」即可标记已读。', 'Reminders triggered by host hooks or closeout. Click Ack to dismiss.'))}`,
      `${reminders.length > 1 ? `<button class="btn sm" type="button" id="btn-ack-all-reminders" data-tip="${tr('将当前所有待处理提醒一键标记为已读并从列表移除', 'Acknowledge and dismiss all open reminders')}">${tr('全部确认', 'Ack All')}</button>` : ''}
      <span class="pill warn">${reminders.length}</span>`,
      reminders.map((r) => `<div class="row-item">
        <div class="row-main">
          <div class="row-body">
            <div class="row-title">${escapeHtml(r.summary || r.message || r.id)}</div>
            <div class="muted mono">${escapeHtml(r.host || 'workflow')} · ${escapeHtml(r.session_id || '')}</div>
            ${r.recommended_command ? `<div class="muted mono" style="font-size:10.5px;">${tr('推荐', 'Recommended')}: ${escapeHtml(formatRecommendedCmd(r.recommended_command))}</div>` : ''}
          </div>
          <div class="row-aside">
            <span class="pill warn">${escapeHtml(tKind(r.kind || 'reminder'))}</span>
            ${r.session_id ? `<button class="btn sm ghost" type="button" data-jump-session="${escapeHtml(r.session_id)}" data-jump-tier="${r.host ? 'host' : 'workflow'}" data-jump-host="${escapeHtml(r.host || '')}" data-tip="${escapeHtml(r.host ? tipJumpHost : tipJumpWorkflow)}">${tr('会话', 'Session')}</button>` : ''}
            <button class="btn sm" type="button" data-ack-id="${escapeHtml(r.id)}" data-tip="${tr('标记这条提醒已处理并从列表移除（不会删除会话记录）', 'Acknowledge and dismiss this reminder')}">${tr('确认', 'Ack')}</button>
          </div>
        </div>
      </div>`).join(''),
    ) : '',
    showOps && hookJobs.length ? renderTriageSection(
      'hookJobs',
      `${tr('Hook 后台作业', 'Hook Jobs')} ${helpIcon(tr('各 AI 宿主会话结束 Hook 排队的异步提取任务；失败时可单项或一键重试。', 'Async extraction jobs queued by host Stop hooks.'))}`,
      `<button class="btn sm" type="button" id="btn-retry-hooks" data-tip="${tr('将所有失败的 Hook 后台提取任务重新入队执行', 'Re-queue all failed Hook background jobs')}">${tr('重试全部失败', 'Retry Failed')}</button>
      <span class="pill">${hookJobs.length}</span>`,
      hookJobs.map((j) => `<div class="row-item">
        <div class="row-main">
          <div class="row-body">
            <span class="row-title mono">${escapeHtml(j.host)} · ${escapeHtml(j.session)}</span>
            <div class="muted mono">${tr('尝试', 'attempts')}:${j.attempts ?? 0} · ${escapeHtml(j.updated_at || '')}</div>
            ${j.transcript_path ? `<div class="muted mono" style="font-size:10.5px;word-break:break-all;">${escapeHtml(j.transcript_path)}</div>` : ''}
          </div>
          <div class="row-aside">
            ${j.session ? `<button class="btn sm ghost" type="button" data-jump-session="${escapeHtml(j.session)}" data-jump-tier="host" data-jump-host="${escapeHtml(j.host || '')}" data-tip="${escapeHtml(tipJumpHost)}">${tr('会话', 'Session')}</button>` : ''}
            ${j.state === 'failed' ? `<button class="btn sm" type="button" data-retry-hook-id="${escapeHtml(j.id)}" data-tip="${tr('重新入队执行这条失败的 Hook 提取作业', 'Retry this failed hook job')}">${tr('重试', 'Retry')}</button>` : ''}
            <span class="pill ${j.state === 'failed' ? 'err' : j.state === 'done' ? 'ok' : ''}">${escapeHtml(tStatus(j.state))}</span>
          </div>
        </div>
        ${j.last_error ? `<div class="err-box">${escapeHtml(j.last_error)}</div>` : ''}
      </div>`).join(''),
    ) : '',
  ].filter(Boolean).join('');

  const allVisibleCollapsed = visibleSectionIds.length > 0
    && visibleSectionIds.every((id) => Boolean(state.triageCollapsed && state.triageCollapsed[id]));

  body.innerHTML = `
    ${renderNoticeBanner()}
    ${counts ? `<div class="metrics">
      <div class="metric"><div class="metric-label">${tr('Wiki 草案', 'Wiki Proposals')} ${helpIcon(tr('通过 kb propose 生成、等待人工核对 Diff 后再 apply 写入 wiki/ 的受治理变更。', 'Governed Wiki proposals created via kb propose awaiting Diff review before apply.'))}</div><div class="metric-val">${counts.pendingChanges}</div></div>
      <div class="metric"><div class="metric-label">${tr('待提炼 / 收尾', 'Harvest / Closeout')} ${helpIcon(tr('已完成但尚未提炼出知识候选的会话，以及等待后台执行的收尾任务总数。', 'Completed sessions awaiting harvest plus pending closeout jobs.'))}</div><div class="metric-val">${counts.unharvestedSessions + counts.pendingCloseouts}</div></div>
      <div class="metric"><div class="metric-label">${tr('开放冲突', 'Open Conflicts')} ${helpIcon(tr('检测到的相互矛盾的知识条目，需人工裁决取代、合并或忽略。', 'Detected conflicting knowledge items requiring resolution.'))}</div><div class="metric-val">${counts.openConflicts}</div></div>
      <div class="metric"><div class="metric-label">${tr('待处理提醒', 'Reminders')} ${helpIcon(tr('记忆与知识治理过程中产生的待处理提醒，确认后即归档。', 'Pending reminders from hooks or closeout; acknowledge to archive.'))}</div><div class="metric-val">${counts.openReminders}</div></div>
    </div>` : ''}
    <div class="toolbar-row">
      <div class="chip-bar" role="group" aria-label="${tr('待处理分类过滤', 'Inbox category filter')}">
        ${[
          { id: 'all', label: `${tr('全部', 'All')} (${totalPending})` },
          { id: 'changes', label: `${tr('Wiki 草案', 'Wiki Proposals')} (${changes.length}${appliedChanges.length ? `/${allWikiChanges.length}` : ''})` },
          { id: 'harvests', label: `${tr('收尾候选', 'Candidates')} (${harvestCandidates.length})` },
          { id: 'conflicts', label: `${tr('冲突', 'Conflicts')} (${conflicts.length})` },
          { id: 'ops', label: `${tr('提醒/作业', 'Ops & Jobs')} (${opsCount})` },
        ].map((f) => `<button type="button" class="chip ${tf === f.id ? 'active' : ''}" data-triage-filter="${f.id}">${escapeHtml(f.label)}</button>`).join('')}
      </div>
      ${visibleSectionIds.length >= 2 ? `<button class="btn sm ghost" type="button" id="btn-triage-toggle-all" data-tip="${allVisibleCollapsed ? tr('展开当前显示的所有卡片模块', 'Expand all visible cards') : tr('收起当前显示的所有卡片模块，方便浏览下方内容', 'Collapse all visible cards')}">${allVisibleCollapsed ? tr('全部展开', 'Expand All') : tr('全部收起', 'Collapse All')}</button>` : ''}
    </div>
    ${sectionsHtml}
    ${visibleCount === 0 ? `<div class="empty">${tf === 'all' ? tr('当前工作区一切整洁，暂无待处理条目', 'Workspace is all clear — no pending items') : tr('当前分类下暂无条目', 'No items in this category')}</div>` : ''}`;

  bindNoticeClose();
  const saveTriageCollapsed = () => {
    try {
      if (window.orca && window.orca.storage && typeof window.orca.storage.set === 'function') {
        void window.orca.storage.set('triageCollapsed', state.triageCollapsed).catch(() => {});
      }
    } catch {}
  };
  const syncToggleAllButton = () => {
    const toggleBtn = $('btn-triage-toggle-all');
    if (!toggleBtn) return;
    const allCollapsedNow = visibleSectionIds.length > 0
      && visibleSectionIds.every((id) => Boolean(state.triageCollapsed && state.triageCollapsed[id]));
    toggleBtn.textContent = allCollapsedNow ? tr('全部展开', 'Expand All') : tr('全部收起', 'Collapse All');
    toggleBtn.dataset.tip = allCollapsedNow
      ? tr('展开当前显示的所有卡片模块', 'Expand all visible cards')
      : tr('收起当前显示的所有卡片模块，方便浏览下方内容', 'Collapse all visible cards');
  };
  const applySectionCollapsedDom = (secId, isCollapsed) => {
    const card = body.querySelector(`.cg-mod[data-triage-sec="${secId}"]`);
    if (!card) return;
    card.classList.toggle('collapsed', isCollapsed);
    const modBody = card.querySelector(':scope > .cg-mod-body');
    if (modBody) {
      modBody.hidden = isCollapsed;
      modBody.classList.remove('cg-expanding');
      if (!isCollapsed) {
        modBody.classList.add('cg-expanding');
        modBody.addEventListener('animationend', () => modBody.classList.remove('cg-expanding'), { once: true });
      }
    }
    const trigger = card.querySelector('.cg-mod-trigger[data-triage-toggle-sec]');
    if (trigger) trigger.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
    const iconBtn = card.querySelector('button[data-triage-toggle-sec]');
    if (iconBtn) {
      const tip = isCollapsed ? tr('展开此模块', 'Expand section') : tr('收起此模块', 'Collapse section');
      iconBtn.dataset.tip = tip;
      iconBtn.setAttribute('aria-label', tip);
    }
  };
  body.querySelectorAll('[data-triage-toggle-sec]').forEach((el) => {
    el.addEventListener('click', (e) => {
      if (e.target && e.target.closest && e.target.closest('.help-tip')) return;
      const secId = el.dataset.triageToggleSec;
      if (!secId) return;
      const next = { ...(state.triageCollapsed || {}) };
      const willCollapse = !next[secId];
      if (willCollapse) next[secId] = true;
      else delete next[secId];
      state.triageCollapsed = next;
      saveTriageCollapsed();
      if (typeof hideTooltip === 'function') hideTooltip();
      applySectionCollapsedDom(secId, willCollapse);
      syncToggleAllButton();
    });
  });
  const toggleAllBtn = $('btn-triage-toggle-all');
  if (toggleAllBtn) {
    toggleAllBtn.addEventListener('click', () => {
      const allCollapsedNow = visibleSectionIds.length > 0
        && visibleSectionIds.every((id) => Boolean(state.triageCollapsed && state.triageCollapsed[id]));
      const targetCollapsed = !allCollapsedNow;
      const next = { ...(state.triageCollapsed || {}) };
      for (const secId of visibleSectionIds) {
        if (targetCollapsed) next[secId] = true;
        else delete next[secId];
        applySectionCollapsedDom(secId, targetCollapsed);
      }
      state.triageCollapsed = next;
      saveTriageCollapsed();
      if (typeof hideTooltip === 'function') hideTooltip();
      syncToggleAllButton();
    });
  }
  body.querySelectorAll('[data-triage-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.triageFilter = btn.dataset.triageFilter || 'all';
      renderBody();
    });
  });
  body.querySelectorAll('[data-open-kb]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void openKbItem({ id: btn.dataset.openKb, scope: state.kbScope });
    });
  });
  body.querySelectorAll('[data-jump-session]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void openSessionTarget(btn.dataset.jumpSession, btn.dataset.jumpTier || 'workflow', btn.dataset.jumpHost || undefined);
    });
  });
  const runHarvestAction = async (runningKey, payload, label) => {
    state.runningKey = runningKey;
    state.notice = null;
    renderBody();
    try {
      const res = await window.orca.plugin.request('panel.startAction', payload, { timeoutMs: 15000 });
      if (res && res.taskId) {
        state.activity.watched[res.taskId] = label;
      }
      void loadActivityTasks();
    } catch (err) {
      state.notice = { tone: 'err', title: tr(`${label} 启动失败`, `Failed to start ${label}`), detail: err instanceof Error ? err.message : String(err) };
    } finally {
      state.runningKey = null;
      renderBody();
    }
  };
  body.querySelectorAll('[data-harvest-session]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.harvestSession;
      void runHarvestAction(`session:${id}`, { action: 'harvest-session', sessionId: id }, tr(`提炼 ${id}`, `Harvest ${id}`));
    });
  });
  const harvestAllBtn = $('btn-harvest-pending');
  if (harvestAllBtn) {
    harvestAllBtn.addEventListener('click', () => {
      void runHarvestAction('pending', { action: 'harvest-pending' }, tr('批量提炼收尾队列', 'Batch Harvest Closeouts'));
    });
  }
  const ackAllBtn = $('btn-ack-all-reminders');
  if (ackAllBtn) {
    ackAllBtn.addEventListener('click', async () => {
      ackAllBtn.disabled = true;
      try {
        const res = await api('POST', '/api/v1/reminders/ack', { body: {} });
        state.notice = { tone: 'ok', title: tr(`已确认 ${(res && res.acknowledged) ?? '全部'} 条提醒`, `Acknowledged ${(res && res.acknowledged) ?? 'all'} reminders`), detail: '' };
        await refreshAll();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('批量确认提醒失败', 'Failed to acknowledge reminders'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      }
    });
  }
  body.querySelectorAll('[data-ack-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await api('POST', '/api/v1/reminders/ack', { body: { id: btn.dataset.ackId } });
        await refreshAll();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('确认提醒失败', 'Failed to acknowledge reminder'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      }
    });
  });
  body.querySelectorAll('[data-toggle-diff]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.toggleDiff;
      state.triageOpen.diffId = state.triageOpen.diffId === id ? null : id;
      renderBody();
    });
  });
  body.querySelectorAll('[data-apply-change]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.applyChange;
      const ch = changes.find((item) => item.id === id);
      if (!ch) return;
      state.runningKey = `apply:${id}`;
      state.notice = null;
      renderBody();
      try {
        const payload = {
          id: ch.id,
          scope: ch.scope === 'global' ? 'global' : 'project',
          expectedBaselineSha256: ch.beforeSha256 ?? null,
        };
        const res = await api('POST', '/api/v1/wiki/apply', { body: payload });
        state.triageOpen.diffId = null;
        state.notice = {
          tone: 'ok',
          title: tr(`已应用 Wiki 变更 ${ch.entry}`, `Applied Wiki change ${ch.entry}`),
          detail: `change:${(res && res.id ? res.id : ch.id).slice(0, 12)}`,
        };
      } catch (err) {
        state.notice = { tone: 'err', title: tr(`应用 ${ch.entry} 失败`, `Failed to apply ${ch.entry}`), detail: err instanceof Error ? err.message : String(err) };
      } finally {
        state.runningKey = null;
        await refreshAll();
      }
    });
  });
  body.querySelectorAll('[data-toggle-publish]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.togglePublish;
      state.triageOpen.routeKey = null;
      state.triageOpen.publishKey = state.triageOpen.publishKey === key ? null : key;
      renderBody();
    });
  });
  body.querySelectorAll('[data-toggle-route]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.toggleRoute;
      state.triageOpen.publishKey = null;
      state.triageOpen.routeKey = state.triageOpen.routeKey === key ? null : key;
      renderBody();
    });
  });
  body.querySelectorAll('[data-toggle-conflict]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = btn.dataset.toggleConflict;
      state.triageOpen.conflictId = state.triageOpen.conflictId === id ? null : id;
      renderBody();
    });
  });
  body.querySelectorAll('[data-cancel-triage-form]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.triageOpen.publishKey = null;
      state.triageOpen.routeKey = null;
      state.triageOpen.conflictId = null;
      renderBody();
    });
  });
  body.querySelectorAll('[data-publish-form]').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const key = form.dataset.publishForm;
      const fd = new FormData(form);
      const title = String(fd.get('title') || '').trim();
      const entry = String(fd.get('entry') || '').trim();
      const scope = String(fd.get('scope') || 'project') === 'global' ? 'global' : 'project';
      if (!title) return;
      state.runningKey = `cand:${key}`;
      state.notice = null;
      renderBody();
      try {
        const payload = {
          closeoutId: form.dataset.closeoutId,
          candidateId: form.dataset.candidateId,
          title,
          scope,
          ...(entry ? { entry } : {}),
        };
        await api('POST', '/api/v1/candidates/publish', { body: payload });
        state.triageOpen.publishKey = null;
        state.notice = { tone: 'ok', title: tr('候选已发布到 Wiki', 'Candidate published to Wiki'), detail: title };
      } catch (err) {
        state.notice = { tone: 'err', title: tr('候选发布失败', 'Failed to publish candidate'), detail: err instanceof Error ? err.message : String(err) };
      } finally {
        state.runningKey = null;
        await refreshAll();
      }
    });
  });
  body.querySelectorAll('[data-route-form]').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const key = form.dataset.routeForm;
      const fd = new FormData(form);
      const route = String(fd.get('route') || 'wiki');
      const status = String(fd.get('status') || 'routed');
      const scope = String(fd.get('scope') || 'project') === 'global' ? 'global' : 'project';
      const skillId = String(fd.get('skillId') || '').trim();
      state.runningKey = `cand:${key}`;
      state.notice = null;
      renderBody();
      try {
        const payload = {
          closeoutId: form.dataset.closeoutId,
          candidateId: form.dataset.candidateId,
          route,
          status,
          scope,
          ...(skillId ? { skillId } : {}),
        };
        await api('POST', '/api/v1/candidates/route', { body: payload });
        state.triageOpen.routeKey = null;
        state.notice = { tone: 'ok', title: tr('候选路由已更新', 'Candidate route updated'), detail: `${tRoute(route)} (${tStatus(status)})` };
      } catch (err) {
        state.notice = { tone: 'err', title: tr('候选路由失败', 'Failed to route candidate'), detail: err instanceof Error ? err.message : String(err) };
      } finally {
        state.runningKey = null;
        await refreshAll();
      }
    });
  });
  body.querySelectorAll('[data-conflict-form]').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const conflictId = form.dataset.conflictForm;
      const fd = new FormData(form);
      const status = String(fd.get('status') || 'dismissed');
      const rationale = String(fd.get('rationale') || '').trim();
      const changeId = String(fd.get('changeId') || '').trim();
      state.runningKey = `conflict:${conflictId}`;
      state.notice = null;
      renderBody();
      try {
        const payload = {
          conflictId,
          status,
          ...(rationale ? { rationale } : {}),
          ...(changeId ? { changeId } : {}),
        };
        await api('POST', '/api/v1/conflicts/resolve', { body: payload });
        state.triageOpen.conflictId = null;
        state.notice = { tone: 'ok', title: tr('冲突已裁决', 'Conflict resolved'), detail: `${conflictId.slice(0, 12)} → ${tStatus(status)}` };
      } catch (err) {
        state.notice = { tone: 'err', title: tr('冲突裁决失败', 'Failed to resolve conflict'), detail: err instanceof Error ? err.message : String(err) };
      } finally {
        state.runningKey = null;
        await refreshAll();
      }
    });
  });
  body.querySelectorAll('[data-retry-hook-id]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        const res = await api('POST', '/api/v1/hook-jobs/retry', { body: { id: btn.dataset.retryHookId } });
        state.notice = { tone: 'ok', title: tr(`已重新入队 ${(res && res.retried) ?? 1} 个 Hook 作业`, `Re-queued ${(res && res.retried) ?? 1} hook job(s)`), detail: btn.dataset.retryHookId };
        await refreshAll();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('重试 Hook 作业失败', 'Failed to retry hook job'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      }
    });
  });
  const retryBtn = $('btn-retry-hooks');
  if (retryBtn) {
    retryBtn.addEventListener('click', async () => {
      retryBtn.disabled = true;
      try {
        await api('POST', '/api/v1/hook-jobs/retry', { body: {} });
        await refreshAll();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('重试 Hook 作业失败', 'Failed to retry hook jobs'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      }
    });
  }
  return;
}

function renderSessionsTab(body, d, counts) {
  const wf = (d && d.workflow && d.workflow.sessions) || [];
  const managedSessions = (d && d.managed && Array.isArray(d.managed.sessions)) ? d.managed.sessions : [];
  const host = Array.isArray(state.data.hostSessionsOverride)
    ? state.data.hostSessionsOverride
    : ((d && d.host && d.host.sessions) || []);
  const hostSignals = (d && d.host && Array.isArray(d.host.signals)) ? d.host.signals : [];
  const hostCursors = (d && d.host && d.host.cursors && typeof d.host.cursors === 'object') ? d.host.cursors : {};
  const tier = state.sessionTier || 'workflow';
  const wfDet = state.wfDetail;
  const wfArt = state.wfArtifact;
  const hostDet = state.hostDetail;
  const hostSearch = state.hostSearchResults;

  const CHEVRON_SVG = '<svg class="row-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 6 8 10 12 6"/></svg>';
  const renderWfDetailInner = () => {
    if (!wfDet) return '';
    if (wfDet.loading) return `<div class="muted">${tr('正在加载会话详情…', 'Loading session details…')}</div>`;
    if (wfDet.error) return `<div class="muted" style="color:var(--danger);">${escapeHtml(wfDet.error)}</div>`;
    if (!wfDet.data) return '';
    const s = wfDet.data;
    const steps = Array.isArray(s.steps) ? s.steps : [];
    const runs = Array.isArray(s.runs) ? s.runs : [];
    const aliases = (s.aliases && typeof s.aliases === 'object') ? s.aliases : {};
    const aliasByArtId = new Map();
    for (const [aliasName, targetArtId] of Object.entries(aliases)) {
      if (targetArtId) aliasByArtId.set(String(targetArtId), aliasName);
    }
    const artifacts = Array.isArray(s.artifacts)
      ? s.artifacts.map((a) => ({
          id: a.id || a.artifact_id || a.alias,
          label: a.alias || a.kind || a.id || a.artifact_id,
        })).filter((a) => Boolean(a.id))
      : (s.artifacts && typeof s.artifacts === 'object')
        ? Object.keys(s.artifacts).map((artKey) => ({
            id: artKey,
            label: aliasByArtId.has(artKey) ? `${aliasByArtId.get(artKey)} (${shortLabel(artKey, 16)})` : artKey,
          }))
        : [];
    const pendingStepDec = steps.find((st) => st.decision_ref && !st.decision && st.status !== 'skipped');
    const pendingDecId = (pendingStepDec && pendingStepDec.decision_ref)
      || (typeof s.pending_decision === 'string' ? s.pending_decision : (s.pending_decision && s.pending_decision.id))
      || (Array.isArray(s.decisions) ? ((s.decisions.find((dec) => dec.status === 'pending') || {}).id || null) : null);
    const activeRun = runs.find((r) => r.status === 'running' || r.status === 'blocked') || (s.active_run ? { id: s.active_run, status: 'running' } : null);
    const wfResumeBtnHtml = s.status !== 'completed' ? renderSkillActionButton({
      id: 'wf-resume',
      label: tr('续跑会话', 'Resume'),
      variant: 'primary',
      tip: tr(`拉起 Agent 按 /ew-orchestrate --resume ${s.id} 接续工作流`, `Launch Agent with /ew-orchestrate --resume ${s.id}`),
    }) : '';
    return `
      <div class="card-head">
        <div class="chip-bar" style="flex:1;">
          <span class="pill ${statusPillClass(s.status)}">${escapeHtml(tStatus(s.status || 'unknown'))}</span>
          ${typeof s.orchestration_revision === 'number' ? `<span class="pill">rev ${s.orchestration_revision}</span>` : ''}
          ${s.current_step ? `<span class="pill">${tr('当前步', 'step')}:${escapeHtml(s.current_step)}</span>` : ''}
          ${activeRun ? `<span class="pill warn">run:${escapeHtml(activeRun.id)}</span>` : ''}
        </div>
        ${s.status !== 'completed' ? `<div style="display:flex;gap:4px;align-items:center;">${wfResumeBtnHtml}<button class="btn sm ok" type="button" id="btn-wf-complete" data-tip="${tr('结束当前工作流会话，冻结证据并自动排队知识收尾提炼', 'Complete this workflow session, freeze evidence, and queue knowledge closeout')}">${tr('完成会话', 'Complete')}</button></div>` : ''}
      </div>
      ${s.objective ? `<div class="muted">${escapeHtml(s.objective)}</div>` : ''}
      ${s.definition_of_done ? `<div class="muted" style="font-size:11px;">DoD: ${escapeHtml(s.definition_of_done)}</div>` : ''}
      ${steps.length ? `<div class="lineage-grid">
        <div class="muted">${tr(`步骤时间线与 Run 证据（${steps.length} 步 · ${runs.length} 次运行，点击步骤展开）`, `Step Timeline & Run Evidence (${steps.length} steps · ${runs.length} runs)`)}:</div>
        <div class="wf-timeline">
          ${steps.map((st, idx) => {
            const stepRuns = runs.filter((r) => r.step_id === st.id);
            const isStepOpen = state.wfSelectedStepId === st.id;
            const dotCls = st.status === 'completed' ? 'ok' : st.status === 'running' ? 'warn' : st.status === 'failed' ? 'err' : '';
            const renderRunEvidence = (run) => {
              const kr = run.knowledge_reads;
              const krQueries = (kr && Array.isArray(kr.queries)) ? kr.queries : [];
              const krReads = (kr && Array.isArray(kr.reads)) ? kr.reads : [];
              const krFeedback = (kr && Array.isArray(kr.feedback)) ? kr.feedback : [];
              const priorsReuse = Array.isArray(run.priors_reuse) ? run.priors_reuse : [];
              const runArts = (s.artifacts && !Array.isArray(s.artifacts))
                ? Object.values(s.artifacts).filter((a) => a && a.run_id === run.id)
                : [];
              return `<div class="wf-run-card">
                <div class="card-head">
                  <div class="chip-bar">
                    <span class="mono" style="font-weight:600;">${escapeHtml(run.id)}</span>
                    <span class="pill ${statusPillClass(run.status)}">${escapeHtml(tStatus(run.status || ''))}</span>
                    ${run.verdict ? `<span class="pill ${run.verdict === 'done' ? 'ok' : 'warn'}">${escapeHtml(tStatus(run.verdict))}</span>` : ''}
                  </div>
                  <button type="button" class="link-chip" data-wf-artifact="report.md">report.md</button>
                </div>
                ${(run.started_at || run.finished_at) ? `<div class="muted mono" style="font-size:10.5px;">${escapeHtml(run.started_at || '')}${run.finished_at ? ` → ${escapeHtml(run.finished_at)}` : ''}</div>` : ''}
                ${run.summary ? `<div class="muted" style="font-size:11.5px;">${escapeHtml(run.summary)}</div>` : ''}
                ${(krQueries.length || krReads.length || krFeedback.length || priorsReuse.length) ? `<div class="lineage-grid" style="padding-top:5px;">
                  <div class="muted" style="font-size:11px;">${tr('知识命中溯源', 'Knowledge Reads')}: ${krQueries.length} ${tr('检索', 'queries')} · ${krReads.length} ${tr('精读', 'reads')} · ${krFeedback.length} ${tr('反馈', 'feedback')}${priorsReuse.length ? ` · ${priorsReuse.length} ${tr('先验复用', 'priors')}` : ''}</div>
                  ${krReads.length ? `<div class="chip-bar">
                    ${krReads.slice(0, 10).map((rd) => {
                      const kid = rd.id || rd.entry || rd.knowledge_id || '';
                      return kid ? `<button type="button" class="link-chip" data-open-kb="${escapeHtml(kid)}">${escapeHtml(shortLabel(kid, 24))}</button>` : '';
                    }).join('')}
                  </div>` : ''}
                </div>` : ''}
                ${runArts.length ? `<div class="chip-bar">
                  <span class="muted" style="font-size:11px;">${tr('Run 产物', 'Run Artifacts')}:</span>
                  ${runArts.map((a) => `<button type="button" class="link-chip" data-wf-artifact="${escapeHtml(a.id)}">${escapeHtml(a.path || a.id)}</button>`).join('')}
                </div>` : ''}
              </div>`;
            };
            return `<div class="wf-step-item ${isStepOpen ? 'active' : ''}">
              <div class="wf-step-head" data-wf-step="${escapeHtml(st.id)}">
                <div style="display:flex;align-items:center;gap:7px;min-width:0;">
                  <span class="wf-step-dot ${dotCls}"></span>
                  <span class="mono" style="font-weight:600;">${idx + 1}. ${escapeHtml(st.command || st.id)}</span>
                  <span class="muted mono" style="font-size:10.5px;">${escapeHtml(st.id)}</span>
                </div>
                <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
                  ${st.decision ? `<span class="pill">${escapeHtml(tVerdict(st.decision))}${typeof st.confidence === 'number' ? ` ${st.confidence}%` : ''}</span>` : ''}
                  ${stepRuns.length ? `<span class="pill">${stepRuns.length} run</span>` : ''}
                  <span class="pill ${statusPillClass(st.status)}">${escapeHtml(tStatus(st.status || ''))}</span>
                </div>
              </div>
              ${isStepOpen ? `<div class="wf-step-body">
                ${stepRuns.length
                  ? stepRuns.slice().reverse().map(renderRunEvidence).join('')
                  : `<div class="muted" style="font-size:11px;">${tr('该步骤尚未分配执行 Run', 'No runs allocated for this step yet')}</div>`}
              </div>` : ''}
            </div>`;
          }).join('')}
        </div>
      </div>` : ''}
      ${(s.boundary_contract || (Array.isArray(s.goals) && s.goals.length)) ? `<details class="lineage-grid">
        <summary class="muted" style="cursor:pointer;font-size:11px;">${tr('目标与边界契约', 'Goals & Boundary Contract')} (${Array.isArray(s.goals) ? `${s.goals.length} ${tr('个目标', 'goals')}` : tr('边界', 'boundary')})</summary>
        ${Array.isArray(s.goals) && s.goals.length ? s.goals.map((g) => `<div class="muted" style="font-size:11px;margin-top:4px;"><span class="pill">${escapeHtml(g.id || 'G')}</span> ${escapeHtml(g.goal || '')}${g.done_when ? ` — <span class="mono">${escapeHtml(g.done_when)}</span>` : ''}</div>`).join('') : ''}
        ${s.boundary_contract ? `<pre class="code-preview" style="margin-top:6px;max-height:130px;">${escapeHtml(JSON.stringify(s.boundary_contract, null, 2))}</pre>` : ''}
      </details>` : ''}
      ${artifacts.length ? `<div class="lineage-grid">
        <div class="muted">${tr('封存产物', 'Sealed Artifacts')} (${artifacts.length}):</div>
        <div class="chip-bar">
          ${artifacts.slice(0, 20).map((a) => `<button type="button" class="link-chip" data-wf-artifact="${escapeHtml(a.id)}">${escapeHtml(a.label)}</button>`).join('')}
        </div>
      </div>` : ''}
      ${wfArt ? `<div class="lineage-grid">
        <div class="card-head">
          <span class="muted mono">${tr('产物', 'Artifact')}: ${escapeHtml(wfArt.id)}${wfArt.meta ? ` · ${escapeHtml(wfArt.meta)}` : ''}</span>
          <button class="btn sm ghost" type="button" id="btn-wf-art-close">${tr('收起', 'Close')}</button>
        </div>
        <pre class="code-preview" style="max-height:220px;">${escapeHtml(wfArt.text.slice(0, 8000))}${wfArt.truncated ? tr('\n…（产物过长已截断）', '\n…(truncated)') : ''}</pre>
      </div>` : ''}
      ${pendingDecId ? `<form id="wf-decide-form" class="inline-form" data-decision-id="${escapeHtml(pendingDecId)}">
        <div class="field-label">${tr('待决门禁', 'Pending Decision')} (${escapeHtml(pendingDecId)})</div>
        <div class="field-row">
          <select class="select" name="verdict" style="width:118px;">
            <option value="proceed">${tVerdict('proceed')}</option>
            <option value="fix">${tVerdict('fix')}</option>
            <option value="escalate">${tVerdict('escalate')}</option>
          </select>
          <input class="input" name="summary" placeholder="${tr('决策依据摘要', 'Decision summary')}" required />
        </div>
        <div class="field-row">
          <input class="input" name="targetStepId" placeholder="${tr('可选目标步骤 ID（fix 时填写）', 'Optional target step ID (for fix)')}" style="flex:1;" />
          <input class="input" name="confidence" type="number" min="0" max="100" placeholder="${tr('置信度 0-100', 'Confidence 0-100')}" style="width:118px;flex:none;" />
          <button class="btn sm primary" type="submit">${tr('提交决策', 'Submit')}</button>
        </div>
      </form>` : ''}
      ${activeRun ? `<form id="wf-transition-form" class="inline-form">
        <div class="field-label">${tr('流转活跃 Run', 'Transition Active Run')} (${escapeHtml(activeRun.id)})</div>
        <div class="field-row">
          <select class="select" name="status" style="width:110px;">
            <option value="cancelled">${tStatus('cancelled')}</option>
            <option value="blocked">${tStatus('blocked')}</option>
            <option value="failed">${tStatus('failed')}</option>
            <option value="running">${tStatus('running')}</option>
          </select>
          <input class="input" name="reason" placeholder="${tr('状态变更原因', 'Transition reason')}" required />
          <button class="btn sm" type="submit">${tr('流转', 'Apply')}</button>
        </div>
      </form>` : ''}`;
  };

  const renderManagedDetailInner = (ag) => {
    if (!ag) return '';
    const busyAg = state.runningKey === `ag-op:${ag.id}`;
    const turns = Array.isArray(ag.turns) ? ag.turns : [];
    return `
      <div class="meta-line">
        <span>${tr('提供商', 'Provider')}: ${escapeHtml(ag.provider)}</span>
        <span>${tr('模式', 'Mode')}: ${escapeHtml(ag.mode || 'analysis')}</span>
        ${ag.worktree && ag.worktree.branch ? `<span>${tr('分支', 'Branch')}: ${escapeHtml(ag.worktree.branch)}</span>` : ''}
      </div>
      <div class="muted mono" style="font-size:10.5px;word-break:break-all;">CWD: ${escapeHtml(ag.effectiveCwd || ag.cwd || '')}</div>
      ${ag.status !== 'closed' ? `<div class="field-row" style="justify-content:flex-end;">
        <button class="btn sm" type="button" data-ag-interrupt="${escapeHtml(ag.id)}" ${busyAg ? 'disabled' : ''} data-tip="${tr('向托管 Agent 发送中断信号，停止当前运行中的回合', 'Send an interrupt signal to stop the active managed agent turn')}">${tr('中断', 'Interrupt')}</button>
        <button class="btn sm danger" type="button" data-ag-close="${escapeHtml(ag.id)}" data-ag-has-wt="${ag.worktree ? '1' : '0'}" ${busyAg ? 'disabled' : ''} data-tip="${tr('终止该托管 Agent 会话（若绑定临时 Worktree 将一并清理）', 'Close this managed agent session and clean up its temporary worktree if present')}">${ag.worktree ? tr('关闭并清理 Worktree', 'Close & Clean Worktree') : tr('关闭', 'Close')}</button>
      </div>` : ''}
      ${turns.length ? `<div class="lineage-grid">
        <div class="muted">${tr('历史回合', 'Turns')} (${turns.length}):</div>
        <pre class="code-preview" style="max-height:200px;">${escapeHtml(turns.map((t) => `[${t.turnId || '?'}] (${tStatus(t.status || '')})\nPrompt: ${t.promptPreview || ''}\nOutput: ${t.outputPreview || ''}`).join('\n---\n'))}</pre>
      </div>` : `<div class="muted">${tr('尚无执行回合', 'No turns recorded yet')}</div>`}`;
  };

  const renderHostDetailInner = () => {
    if (!hostDet) return '';
    if (hostDet.loading) return `<div class="muted">${tr('正在读取会话记录…', 'Loading transcript…')}</div>`;
    if (hostDet.error) return `<div class="muted" style="color:var(--danger);">${escapeHtml(hostDet.error)}</div>`;
    if (!hostDet.data) return '';
    const entries = Array.isArray(hostDet.data.entries) ? hostDet.data.entries : [];
    const total = hostDet.data.total ?? entries.length;
    const curPage = hostDet.page || 1;
    const totalPages = Math.max(1, Math.ceil(total / 30));
    const hKey = `host-harvest:${hostDet.session}`;
    const hostEvolveBtnHtml = renderSkillActionButton({
      id: 'host-evolve',
      label: tr('演进分析', 'Evolve'),
      tip: tr('拉起 Agent 按 /workflow-evolve 复盘此宿主会话是否存在可复用的 Skill 缺陷', 'Launch Agent to run /workflow-evolve on this host session'),
    });
    return `
      <div class="card-head">
        <span class="muted mono">${tr(`共 ${total} 条 · 第 ${curPage}/${totalPages} 页`, `${total} entries · Page ${curPage}/${totalPages}`)}</span>
        <div style="display:flex;gap:4px;align-items:center;">
          <button class="btn sm ghost" type="button" data-host-page="${curPage - 1}" ${curPage <= 1 ? 'disabled' : ''}>${tr('上一页', 'Prev')}</button>
          <button class="btn sm ghost" type="button" data-host-page="${curPage + 1}" ${curPage >= totalPages ? 'disabled' : ''}>${tr('下一页', 'Next')}</button>
          ${hostEvolveBtnHtml}
          <button class="btn sm" type="button" data-host-harvest="${escapeHtml(hostDet.session)}" data-host-name="${escapeHtml(hostDet.host || '')}" ${state.runningKey === hKey ? 'disabled' : ''} data-tip="${tr('从该宿主历史对话中提取经验候选，进入「待处理」审核', 'Extract knowledge candidates from this host transcript into Inbox')}">${state.runningKey === hKey ? tr('提炼中…', 'Harvesting…') : tr('提炼候选', 'Harvest')}</button>
        </div>
      </div>
      ${hostDet.data.path ? `<div class="muted mono" style="font-size:10.5px;word-break:break-all;">${escapeHtml(hostDet.data.path)}</div>` : ''}
      <div class="detail-body" style="max-height:260px;">
        ${entries.length ? entries.map((ent) => `<div style="margin-bottom:6px;padding-bottom:6px;border-bottom:1px solid var(--border);">
          <div class="mono muted">${escapeHtml(ent.role || ent.type || 'msg')}${ent.kind ? ` (${escapeHtml(ent.kind)})` : ''} ${ent.timestamp ? `· ${escapeHtml(ent.timestamp)}` : ''}</div>
          <div>${escapeHtml(String(ent.content || ent.text || '').slice(0, 480))}</div>
        </div>`).join('') : `<div class="muted">${tr('无对话正文', 'No transcript messages')}</div>`}
      </div>
      ${totalPages > 1 ? `<div class="card-foot">
        <span class="muted mono" style="font-size:11px;">${tr(`第 ${curPage}/${totalPages} 页`, `Page ${curPage}/${totalPages}`)}</span>
        <div style="display:flex;gap:4px;align-items:center;">
          <button class="btn sm ghost" type="button" data-host-page="${curPage - 1}" ${curPage <= 1 ? 'disabled' : ''}>${tr('上一页', 'Prev')}</button>
          <button class="btn sm ghost" type="button" data-host-page="${curPage + 1}" ${curPage >= totalPages ? 'disabled' : ''}>${tr('下一页', 'Next')}</button>
        </div>
      </div>` : ''}`;
  };

  const visibleWf = wf.slice(0, 20);
  const visibleHost = host.slice(0, 25);
  const wfMatchedInline = Boolean(wfDet && visibleWf.some((s) => s.id === wfDet.id));
  const hostMatchedInline = Boolean(hostDet && (hostSearch
    ? hostSearch.slice(0, 20).some((h) => (h.session || h.sessionId || '') === hostDet.session)
    : visibleHost.some((s) => (s.session || s.sessionId || s.id) === hostDet.session)));
  const wfFallbackHtml = (tier === 'workflow' && wfDet && !wfMatchedInline)
    ? `<div class="drawer-card">
        <div class="card-head"><span class="card-title mono">${escapeHtml(wfDet.id || 'Workflow')}</span><button class="btn sm ghost" type="button" id="btn-wf-close">${tr('收起', 'Close')}</button></div>
        ${renderWfDetailInner()}
      </div>` : '';
  const hostFallbackHtml = (tier === 'host' && hostDet && !hostMatchedInline)
    ? `<div class="drawer-card">
        <div class="card-head"><span class="card-title mono">${escapeHtml(hostDet.host || 'host')} · ${escapeHtml(hostDet.session || '')}</span><button class="btn sm ghost" type="button" id="btn-host-close">${tr('收起', 'Close')}</button></div>
        ${renderHostDetailInner()}
      </div>` : '';

  body.innerHTML = `
    ${renderNoticeBanner()}
    <div class="chip-bar" role="group" aria-label="${tr('会话层级切换', 'Session tier')}">
      <button type="button" class="chip ${tier === 'workflow' ? 'active' : ''}" data-session-tier="workflow">${tr('工作流', 'Workflow')} (${wf.length})</button>
      <button type="button" class="chip ${tier === 'managed' ? 'active' : ''}" data-session-tier="managed">${tr('后台代理', 'Agents')} (${managedSessions.length})</button>
      <button type="button" class="chip ${tier === 'host' ? 'active' : ''}" data-session-tier="host">${tr('宿主历史', 'Host')} (${host.length})</button>
    </div>
    ${tier === 'workflow' ? `
      ${wfFallbackHtml}
      <div class="card">
        <div class="card-head"><span class="card-title">${tr('工作流会话', 'Workflow Sessions')}</span><span class="pill">${wf.length}</span></div>
        ${visibleWf.length ? visibleWf.map((s) => {
          const isOpen = Boolean(wfDet && wfDet.id === s.id);
          return `<div class="row-item accordion ${isOpen ? 'expanded' : ''}">
            <div class="row-main row-toggle" data-wf-id="${escapeHtml(s.id)}" aria-expanded="${isOpen ? 'true' : 'false'}">
              <div class="row-body">
                <span class="row-title clamp-2">${escapeHtml(s.objective || s.title || s.id)}</span>
                <div class="mono muted">${escapeHtml(s.id)} · ${tr('步骤', 'steps')} ${s.completed_steps ?? 0}/${s.step_count ?? 0}${s.pending_decision ? ` · ${tr('待裁决', 'Decision')}` : ''}</div>
              </div>
              <div class="row-aside">
                <span class="pill ${statusPillClass(s.status)}">${escapeHtml(tStatus(s.status))}</span>
                ${CHEVRON_SVG}
              </div>
            </div>
            ${isOpen ? `<div class="row-expand">${renderWfDetailInner()}</div>` : ''}
          </div>`;
        }).join('') : `<div class="muted">${tr('暂无工作流会话', 'No workflow sessions yet')}</div>`}
      </div>
    ` : ''}
    ${tier === 'managed' ? `
      <div class="card">
        <div class="card-head">
          <span class="card-title">${tr('Evolve 后台代理观测', 'Background Managed Agents')} ${helpIcon(tr('展示由 Evolve CLI / 编排流派发的受管子代理会话，支持查看回合与中断/清理；新建代理与 Worktree 请直接使用 Orca 原生入口。', 'Observes Evolve CLI managed agents with turn history and interrupt/close controls. Create new agents/worktrees natively in Orca.'))}</span>
          <span class="pill">${managedSessions.length}</span>
        </div>
        ${managedSessions.length ? managedSessions.map((ag) => {
          const isOpen = state.managedDetailId === ag.id;
          return `<div class="row-item accordion ${isOpen ? 'expanded' : ''}">
            <div class="row-main row-toggle" data-ag-id="${escapeHtml(ag.id)}" aria-expanded="${isOpen ? 'true' : 'false'}">
              <div class="row-body">
                <span class="row-title mono">${escapeHtml(ag.id)}</span>
                <div class="mono muted">${escapeHtml(ag.provider)} · ${escapeHtml(tMode(ag.mode || 'analysis'))} · ${(ag.turns || []).length} ${tr('回合', 'turns')}</div>
              </div>
              <div class="row-aside">
                <span class="pill ${statusPillClass(ag.status)}">${escapeHtml(tStatus(ag.status))}</span>
                ${CHEVRON_SVG}
              </div>
            </div>
            ${isOpen ? `<div class="row-expand">${renderManagedDetailInner(ag)}</div>` : ''}
          </div>`;
        }).join('') : `<div class="muted">${tr('当前无 Evolve 后台受管代理；日常启动代理或创建隔离 Worktree 请直接使用 Orca 原生功能。', 'No active Evolve background agents. Launch agents and worktrees natively in Orca.')}</div>`}
      </div>
      ${state.agentLogs.length ? `<div class="card">
        <div class="card-head">
          <span class="card-title">${tr('实时代理事件流', 'Live Agent SSE Log')}</span>
          <div style="display:flex;gap:4px;align-items:center;">
            <span class="pill">${state.agentLogs.length}</span>
            <button class="btn sm ghost" type="button" id="btn-clear-ag-logs">${tr('清空', 'Clear')}</button>
          </div>
        </div>
        <pre class="code-preview" style="max-height:180px;">${escapeHtml(state.agentLogs.slice(-80).join('\n'))}</pre>
      </div>` : ''}
    ` : ''}
    ${tier === 'host' ? `
      ${hostFallbackHtml}
      <div class="card">
        <div class="card-head">
          <span class="card-title">${tr('宿主历史会话', 'Host Transcripts')}</span>
          <div style="display:flex;gap:6px;align-items:center;">
            <button class="btn sm" type="button" id="btn-host-sync" ${state.runningKey === 'host-sync' ? 'disabled' : ''} data-tip="${tr('扫描本机 AI 宿主会话记录，增量同步最新对话历史', 'Scan local AI host transcripts and incrementally sync new sessions')}">${state.runningKey === 'host-sync' ? tr('同步中…', 'Syncing…') : (state.hostFilter ? `${tr('同步', 'Sync')} ${state.hostFilter}` : tr('同步全部', 'Sync All'))}</button>
            <span class="pill">${host.length}</span>
          </div>
        </div>
        <div class="chip-bar">
          ${[
            { id: '', label: tr('全部宿主', 'All hosts') },
            { id: 'codex', label: 'codex' },
            { id: 'claude', label: 'claude' },
            { id: 'agy', label: 'agy' },
          ].map((h) => `<button type="button" class="chip ${state.hostFilter === h.id ? 'active' : ''}" data-host-filter="${h.id}">${h.label}</button>`).join('')}
        </div>
        <form id="host-search-form" class="search-row">
          <input id="host-search-input" class="input" type="search" placeholder="${tr('搜索宿主对话历史…', 'Search host transcripts…')}" value="${escapeHtml(state.hostQuery)}" />
          <button class="btn" type="submit">${tr('搜索', 'Search')}</button>
        </form>
        <div class="field-row" style="gap:10px;">
          <label class="check-label"><input type="checkbox" id="chk-host-all-projects" ${state.sessionAllProjects ? 'checked' : ''} /> ${tr('跨项目', 'All projects')}</label>
          <label class="check-label"><input type="checkbox" id="chk-host-signals" ${state.hostSignalsOnly ? 'checked' : ''} /> ${tr('仅含信号', 'Signals only')}</label>
          <label class="check-label"><input type="checkbox" id="chk-host-regex" ${state.hostRegex ? 'checked' : ''} /> ${tr('正则', 'Regex')}</label>
          <label class="check-label"><input type="checkbox" id="chk-host-tools" ${state.hostIncludeTools ? 'checked' : ''} /> ${tr('含工具调用', 'Include tools')}</label>
        </div>
        ${hostSearch ? `
          <div class="card-head" style="padding-top:2px;">
            <span class="muted">${tr('搜索结果', 'Search Results')} (${hostSearch.length})</span>
            <button class="btn sm ghost" type="button" id="btn-host-search-clear">${tr('返回全部', 'Show All')}</button>
          </div>
          ${hostSearch.length ? hostSearch.slice(0, 20).map((hit) => {
            const sid = hit.session || hit.sessionId || '';
            const isOpen = Boolean(hostDet && hostDet.session === sid);
            return `<div class="row-item accordion ${isOpen ? 'expanded' : ''}">
              <div class="row-main row-toggle" data-host-session="${escapeHtml(sid)}" data-host-name="${escapeHtml(hit.host || '')}" aria-expanded="${isOpen ? 'true' : 'false'}">
                <div class="row-body">
                  <div class="row-title clamp-2">${escapeHtml(String(hit.snippet || hit.content || sid).slice(0, 140))}</div>
                  <div class="mono muted">${escapeHtml(hit.host || '')} · ${escapeHtml(sid)}</div>
                </div>
                <div class="row-aside">
                  <span class="pill">${escapeHtml(hit.host || 'host')}</span>
                  ${CHEVRON_SVG}
                </div>
              </div>
              ${isOpen ? `<div class="row-expand">${renderHostDetailInner()}</div>` : ''}
            </div>`;
          }).join('') : `<div class="muted">${tr('无匹配历史片段', 'No matching transcript hits')}</div>`}
        ` : (visibleHost.length ? visibleHost.map((s) => {
          const sid = s.session || s.sessionId || s.id;
          const isOpen = Boolean(hostDet && hostDet.session === sid);
          return `<div class="row-item accordion ${isOpen ? 'expanded' : ''}">
            <div class="row-main row-toggle" data-host-session="${escapeHtml(sid)}" data-host-name="${escapeHtml(s.host || '')}" aria-expanded="${isOpen ? 'true' : 'false'}">
              <div class="row-body">
                <span class="row-title clamp-2">${escapeHtml(s.title || sid)}</span>
                <div class="mono muted">${escapeHtml(sid)} · ${tr('消息', 'msgs')}:${s.message_count ?? '?'}${s.error_count ? ` · ${tr('错误', 'err')}:${s.error_count}` : ''}</div>
              </div>
              <div class="row-aside">
                <span class="pill ${s.error_count > 0 ? 'err' : ''}">${escapeHtml(s.host || 'host')}</span>
                ${CHEVRON_SVG}
              </div>
            </div>
            ${isOpen ? `<div class="row-expand">${renderHostDetailInner()}</div>` : ''}
          </div>`;
        }).join('') : `<div class="muted">${tr('暂无宿主历史会话', 'No host transcripts found')}</div>`)}
      </div>
      ${(hostSignals.length || Object.keys(hostCursors).length) ? `<details class="card">
        <summary class="card-title" style="cursor:pointer;">${tr('宿主同步游标与自进化信号', 'Host Cursors & Evolve Signals')} (${hostSignals.length} ${tr('信号', 'signals')} · ${Object.keys(hostCursors).length} ${tr('游标', 'cursors')})</summary>
        ${hostSignals.length ? `<div class="lineage-grid" style="margin-top:6px;">
          ${hostSignals.slice(0, 12).map((sig) => `<div class="row-item">
            <div class="row-main">
              <div class="row-body">
                <div class="row-title clamp-2">${escapeHtml(sig.summary || sig.snippet || sig.signal || sig.id || '')}</div>
                <div class="mono muted">${escapeHtml(sig.host || '')} · ${escapeHtml(sig.session || '')}</div>
              </div>
              <div class="row-aside">
                <span class="pill warn">${escapeHtml(tKind(sig.kind || sig.type || 'signal'))}</span>
              </div>
            </div>
          </div>`).join('')}
        </div>` : ''}
        ${Object.keys(hostCursors).length ? `<pre class="code-preview" style="margin-top:6px;max-height:140px;">${escapeHtml(JSON.stringify(hostCursors, null, 2))}</pre>` : ''}
      </details>` : ''}
    ` : ''}`;

  bindNoticeClose();
  body.querySelectorAll('[data-session-tier]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextTier = btn.dataset.sessionTier || 'workflow';
      if (nextTier === state.sessionTier) return;
      state.sessionTier = nextTier;
      const hasBase = Boolean(state.data.sessions && !state.tabDirty.sessions);
      if (hasBase && nextTier === 'workflow') {
        renderBody();
        return;
      }
      if (hasBase && nextTier === 'host' && !state.hostFilter && !state.hostSignalsOnly) {
        renderBody();
        return;
      }
      if (hasBase && nextTier === 'managed') {
        if (state.data.sessions.managed) {
          renderBody();
          return;
        }
        renderBody();
        void api('GET', '/api/v1/sessions/managed')
          .then((managed) => {
            if (managed && state.data.sessions) {
              state.data.sessions.managed = managed;
              if (state.tab === 'sessions' && state.sessionTier === 'managed') renderBody();
            }
          })
          .catch(() => {});
        return;
      }
      void loadActiveTab();
    });
  });
  body.querySelectorAll('[data-wf-step]').forEach((el) => {
    el.addEventListener('click', () => {
      const sid = el.dataset.wfStep;
      state.wfSelectedStepId = state.wfSelectedStepId === sid ? null : sid;
      renderBody();
    });
  });
  body.querySelectorAll('[data-open-kb]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void openKbItem({ id: btn.dataset.openKb, scope: state.kbScope });
    });
  });
  body.querySelectorAll('[data-wf-id]').forEach((el) => {
    el.addEventListener('click', async () => {
      const id = el.dataset.wfId;
      if (state.wfDetail && state.wfDetail.id === id) {
        state.wfDetail = null;
        state.wfSelectedStepId = null;
        state.wfArtifact = null;
        renderBody();
        return;
      }
      state.wfArtifact = null;
      state.wfSelectedStepId = null;
      state.wfDetail = { loading: true, error: null, id, data: null };
      renderBody();
      try {
        const data = await api('GET', '/api/v1/sessions/workflow', { query: { id } });
        state.wfDetail = { loading: false, error: null, id, data };
        if (data && Array.isArray(data.steps) && data.steps.length) {
          const focusStep = data.steps.find((st) => st.status === 'running') || data.steps[data.steps.length - 1];
          state.wfSelectedStepId = focusStep ? focusStep.id : null;
        }
      } catch (err) {
        state.wfDetail = { loading: false, error: err instanceof Error ? err.message : String(err), id, data: null };
      }
      renderBody();
    });
  });
  const wfCloseBtn = $('btn-wf-close');
  if (wfCloseBtn) {
    wfCloseBtn.addEventListener('click', () => {
      state.wfDetail = null;
      state.wfArtifact = null;
      renderBody();
    });
  }
  const wfArtCloseBtn = $('btn-wf-art-close');
  if (wfArtCloseBtn) {
    wfArtCloseBtn.addEventListener('click', () => {
      state.wfArtifact = null;
      renderBody();
    });
  }
  body.querySelectorAll('[data-wf-artifact]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!state.wfDetail) return;
      const artifactId = btn.dataset.wfArtifact;
      try {
        const res = await api('GET', '/api/v1/sessions/artifact', {
          query: { sessionId: state.wfDetail.id, artifactId },
        });
        const text = (res && typeof res.content === 'string') ? res.content : JSON.stringify(res, null, 2);
        const metaParts = [];
        if (res && res.path) metaParts.push(res.path);
        if (res && typeof res.sizeBytes === 'number') metaParts.push(`${res.sizeBytes} B`);
        if (res && res.sha256) metaParts.push(shortHash(res.sha256));
        state.wfArtifact = { id: artifactId, text, meta: metaParts.join(' · '), truncated: Boolean(res && res.truncated) };
        renderBody();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('读取产物失败', 'Failed to load artifact'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      }
    });
  });
  const buildWfResumePrompt = (s) => {
    const sid = s && s.id ? String(s.id) : (state.wfDetail ? String(state.wfDetail.id) : '');
    const obj = s && s.objective ? String(s.objective) : '';
    const step = s && s.current_step ? String(s.current_step) : '';
    if (state.lang === 'en') {
      return [
        `Use /ew-orchestrate --resume ${sid} to inspect and continue this workflow session.`,
        obj ? `Objective: ${obj}` : '',
        step ? `Current step: ${step}` : '',
        '',
        'First check the current session/run state, pending decision gates, and recent artifacts, then summarize next steps before making any destructive changes.',
      ].filter(Boolean).join('\n');
    }
    return [
      `请使用 /ew-orchestrate --resume ${sid} 接续处理这个未完结的工作流会话。`,
      obj ? `会话目标：${obj}` : '',
      step ? `当前步骤：${step}` : '',
      '',
      '请先检查当前会话与 Run 状态、待决门禁及最新封存产物，汇报现状与下一步计划后继续推进。',
    ].filter(Boolean).join('\n');
  };
  const buildHostEvolvePrompt = (hd) => {
    const sid = hd && hd.session ? String(hd.session) : '';
    const hostName = hd && hd.host ? String(hd.host) : '';
    const hostFlag = hostName ? ` --host ${hostName}` : '';
    if (state.lang === 'en') {
      return [
        `Run /workflow-evolve --session ${sid}${hostFlag} to analyze this host conversation for Skill/process evolution opportunities.`,
        '',
        'Inspect the conversation signals and evidence, distinguish confirmed Skill/process defects from one-off coding fixes, and present any proposed Skill changes for my explicit approval before editing.',
      ].join('\n');
    }
    return [
      `请运行 /workflow-evolve --session ${sid}${hostFlag} 复盘分析这段宿主会话。`,
      '',
      '请读取该会话的交互信号与证据，区分「可复用的 Skill/流程缺陷」与「一次性代码修改」，先输出分析结论与改进建议，等我明确批准后再修改任何 Skill 文件。',
    ].join('\n');
  };
  bindSkillActionButtons(body, {
    'wf-resume': () => {
      if (!state.wfDetail || !state.wfDetail.data) return;
      const s = state.wfDetail.data;
      openLaunchAgentModal({
        title: tr('Agent 续跑工作流会话', 'Resume Workflow Session w/ Agent'),
        scopeLabel: tr(`工作流 ${s.id}（ew-orchestrate）`, `Workflow ${s.id} (ew-orchestrate)`),
        prompt: buildWfResumePrompt(s),
      });
    },
    'host-evolve': () => {
      if (!state.hostDetail) return;
      openLaunchAgentModal({
        title: tr('Agent 执行 /workflow-evolve 分析', 'Analyze Session w/ /workflow-evolve'),
        scopeLabel: tr(
          `宿主会话 ${shortLabel(state.hostDetail.session, 24)}${state.hostDetail.host ? ` (${state.hostDetail.host})` : ''}`,
          `Host session ${shortLabel(state.hostDetail.session, 24)}${state.hostDetail.host ? ` (${state.hostDetail.host})` : ''}`,
        ),
        prompt: buildHostEvolvePrompt(state.hostDetail),
      });
    },
  });

  const wfCompleteBtn = $('btn-wf-complete');
  if (wfCompleteBtn && state.wfDetail) {
    wfCompleteBtn.addEventListener('click', async () => {
      wfCompleteBtn.disabled = true;
      try {
        const rev = state.wfDetail.data && typeof state.wfDetail.data.orchestration_revision === 'number'
          ? state.wfDetail.data.orchestration_revision
          : undefined;
        await api('POST', '/api/v1/sessions/workflow/complete', {
          body: {
            sessionId: state.wfDetail.id,
            ...(rev !== undefined ? { revision: rev } : {}),
          },
        });
        state.notice = { tone: 'ok', title: tr('工作流会话已完结并触发收尾入队', 'Workflow session completed & closeout queued'), detail: state.wfDetail.id };
        state.wfDetail = null;
        await refreshAll();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('完结会话失败', 'Failed to complete session'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      }
    });
  }
  const wfDecideForm = $('wf-decide-form');
  if (wfDecideForm && state.wfDetail && state.wfDetail.data) {
    wfDecideForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(wfDecideForm);
      const decisionId = wfDecideForm.dataset.decisionId;
      if (!decisionId) return;
      const targetStepId = String(fd.get('targetStepId') || '').trim();
      const confRaw = String(fd.get('confidence') || '').trim();
      const confidence = confRaw !== '' && Number.isFinite(Number(confRaw)) ? Number(confRaw) : undefined;
      const rev = typeof state.wfDetail.data.orchestration_revision === 'number' ? state.wfDetail.data.orchestration_revision : undefined;
      try {
        const wfId = state.wfDetail.id;
        await api('POST', '/api/v1/sessions/workflow/decide', {
          body: {
            sessionId: wfId,
            decisionId,
            verdict: String(fd.get('verdict') || 'proceed'),
            summary: String(fd.get('summary') || '').trim(),
            ...(rev !== undefined ? { revision: rev } : {}),
            ...(targetStepId ? { targetStepId } : {}),
            ...(confidence !== undefined ? { confidence } : {}),
          },
        });
        state.notice = { tone: 'ok', title: tr('决策已提交', 'Decision submitted'), detail: decisionId };
        try {
          const fresh = await api('GET', '/api/v1/sessions/workflow', { query: { id: wfId } });
          state.wfDetail = { loading: false, error: null, id: wfId, data: fresh };
        } catch {
          state.wfDetail = null;
        }
        await refreshAll();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('提交决策失败', 'Failed to submit decision'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      }
    });
  }
  const wfTransForm = $('wf-transition-form');
  if (wfTransForm && state.wfDetail && state.wfDetail.data) {
    wfTransForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(wfTransForm);
      const runs = Array.isArray(state.wfDetail.data.runs) ? state.wfDetail.data.runs : [];
      const activeRun = runs.find((r) => r.status === 'running' || r.status === 'blocked') || (state.wfDetail.data.active_run ? { id: state.wfDetail.data.active_run } : null);
      if (!activeRun) return;
      const rev = typeof state.wfDetail.data.orchestration_revision === 'number' ? state.wfDetail.data.orchestration_revision : undefined;
      const runRev = typeof activeRun.revision === 'number' ? activeRun.revision : undefined;
      try {
        const wfId = state.wfDetail.id;
        await api('POST', '/api/v1/sessions/workflow/transition', {
          body: {
            sessionId: wfId,
            runId: activeRun.id,
            status: String(fd.get('status') || 'cancelled'),
            reason: String(fd.get('reason') || '').trim(),
            ...(rev !== undefined ? { revision: rev } : {}),
            ...(runRev !== undefined ? { runRevision: runRev } : {}),
          },
        });
        state.notice = { tone: 'ok', title: tr('Run 状态已流转', 'Run transitioned'), detail: activeRun.id };
        try {
          const fresh = await api('GET', '/api/v1/sessions/workflow', { query: { id: wfId } });
          state.wfDetail = { loading: false, error: null, id: wfId, data: fresh };
        } catch {
          state.wfDetail = null;
        }
        await refreshAll();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('流转 Run 失败', 'Failed to transition run'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      }
    });
  }
  body.querySelectorAll('[data-ag-id]').forEach((el) => {
    el.addEventListener('click', () => {
      const id = el.dataset.agId;
      state.managedDetailId = state.managedDetailId === id ? null : id;
      renderBody();
    });
  });
  body.querySelectorAll('[data-ag-interrupt]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sessionId = btn.dataset.agInterrupt;
      state.runningKey = `ag-op:${sessionId}`;
      renderBody();
      try {
        await api('POST', '/api/v1/sessions/managed/interrupt', { body: { sessionId, reason: 'Interrupted from Evolve Studio' } });
        state.notice = { tone: 'ok', title: tr('已发送中断信号', 'Interrupt signal sent'), detail: sessionId };
        await refreshAll();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('中断代理失败', 'Failed to interrupt agent'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      } finally {
        state.runningKey = null;
      }
    });
  });
  body.querySelectorAll('[data-ag-close]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sessionId = btn.dataset.agClose;
      const removeWorktree = btn.dataset.agHasWt === '1';
      state.runningKey = `ag-op:${sessionId}`;
      renderBody();
      try {
        await api('POST', '/api/v1/sessions/managed/close', { body: { sessionId, removeWorktree } });
        if (state.managedDetailId === sessionId) state.managedDetailId = null;
        state.notice = { tone: 'ok', title: tr('已关闭代理会话', 'Agent session closed'), detail: sessionId };
        await refreshAll();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('关闭代理会话失败', 'Failed to close agent session'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      } finally {
        state.runningKey = null;
      }
    });
  });
  const clearLogsBtn = $('btn-clear-ag-logs');
  if (clearLogsBtn) {
    clearLogsBtn.addEventListener('click', () => {
      state.agentLogs = [];
      renderBody();
    });
  }
  const hostSyncBtn = $('btn-host-sync');
  if (hostSyncBtn) {
    hostSyncBtn.addEventListener('click', async () => {
      state.runningKey = 'host-sync';
      state.notice = null;
      renderBody();
      try {
        await api('POST', '/api/v1/sessions/host/sync', {
          body: { host: state.hostFilter || 'all' },
          timeoutMs: 115000,
        });
        state.notice = { tone: 'ok', title: tr(`宿主历史同步完成 (${state.hostFilter || '全部'})`, `Host history synced (${state.hostFilter || 'all'})`), detail: '' };
      } catch (err) {
        state.notice = { tone: 'err', title: tr('同步宿主历史失败', 'Failed to sync host history'), detail: err instanceof Error ? err.message : String(err) };
      } finally {
        state.runningKey = null;
        await refreshAll();
      }
    });
  }
  body.querySelectorAll('[data-host-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.hostFilter = btn.dataset.hostFilter || '';
      state.hostSearchResults = null;
      void loadActiveTab();
    });
  });
  const chkAllProj = $('chk-host-all-projects');
  if (chkAllProj) {
    chkAllProj.addEventListener('change', () => {
      state.sessionAllProjects = chkAllProj.checked;
      state.hostSearchResults = null;
      void loadActiveTab();
    });
  }
  const chkSig = $('chk-host-signals');
  if (chkSig) {
    chkSig.addEventListener('change', () => {
      state.hostSignalsOnly = chkSig.checked;
      state.hostSearchResults = null;
      void loadActiveTab();
    });
  }
  const chkRegex = $('chk-host-regex');
  if (chkRegex) {
    chkRegex.addEventListener('change', () => {
      state.hostRegex = chkRegex.checked;
    });
  }
  const chkTools = $('chk-host-tools');
  if (chkTools) {
    chkTools.addEventListener('change', () => {
      state.hostIncludeTools = chkTools.checked;
      if (state.hostDetail && state.hostDetail.session) {
        void loadHostDetailPage(state.hostDetail.session, state.hostDetail.host, state.hostDetail.page || 1);
      }
    });
  }
  const loadHostDetailPage = async (session, hostName, pageNum) => {
    const p = Math.max(1, Number(pageNum) || 1);
    state.hostDetail = { loading: true, error: null, session, host: hostName, page: p, includeTools: state.hostIncludeTools, data: null };
    renderBody();
    try {
      const data = await api('GET', '/api/v1/sessions/host/show', {
        query: {
          session,
          ...(hostName ? { host: hostName } : {}),
          ...(state.sessionAllProjects ? { allProjects: true } : {}),
          ...(state.hostIncludeTools ? { includeTools: true } : {}),
          page: p,
          limit: 30,
        },
      });
      state.hostDetail = { loading: false, error: null, session, host: hostName || (data && data.host), page: p, includeTools: state.hostIncludeTools, data };
    } catch (err) {
      state.hostDetail = { loading: false, error: err instanceof Error ? err.message : String(err), session, host: hostName, page: p, includeTools: state.hostIncludeTools, data: null };
    }
    renderBody();
  };
  const hostSearchForm = $('host-search-form');
  if (hostSearchForm) {
    hostSearchForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const q = $('host-search-input').value.trim();
      state.hostQuery = q;
      if (!q) {
        state.hostSearchResults = null;
        renderBody();
        return;
      }
      try {
        const res = await api('GET', '/api/v1/sessions/host/search', {
          query: {
            q,
            ...(state.hostFilter ? { host: state.hostFilter } : {}),
            ...(state.sessionAllProjects ? { allProjects: true } : {}),
            ...(state.hostSignalsOnly ? { signalsOnly: true } : {}),
            ...(state.hostRegex ? { regex: true } : {}),
            ...(state.hostIncludeTools ? { includeTools: true } : {}),
            limit: 20,
          },
        });
        state.hostSearchResults = Array.isArray(res) ? res : (res && (res.hits || res.results || res.matches)) || [];
      } catch (err) {
        state.notice = { tone: 'err', title: tr('搜索宿主历史失败', 'Failed to search host history'), detail: err instanceof Error ? err.message : String(err) };
      }
      renderBody();
    });
  }
  const hostSearchInput = $('host-search-input');
  if (hostSearchInput) {
    hostSearchInput.addEventListener('search', () => {
      if (!hostSearchInput.value.trim() && (state.hostQuery || state.hostSearchResults)) {
        state.hostQuery = '';
        state.hostSearchResults = null;
        renderBody();
      }
    });
  }
  const hostSearchClear = $('btn-host-search-clear');
  if (hostSearchClear) {
    hostSearchClear.addEventListener('click', () => {
      state.hostQuery = '';
      state.hostSearchResults = null;
      renderBody();
    });
  }
  body.querySelectorAll('[data-host-session]').forEach((el) => {
    el.addEventListener('click', () => {
      const session = el.dataset.hostSession;
      const hostName = el.dataset.hostName || undefined;
      if (!session) return;
      if (state.hostDetail && state.hostDetail.session === session) {
        state.hostDetail = null;
        renderBody();
        return;
      }
      void loadHostDetailPage(session, hostName, 1);
    });
  });
  body.querySelectorAll('[data-host-page]').forEach((btn) => {
    btn.addEventListener('click', () => {
      if (!state.hostDetail) return;
      void loadHostDetailPage(state.hostDetail.session, state.hostDetail.host, Number(btn.dataset.hostPage));
    });
  });
  const hostCloseBtn = $('btn-host-close');
  if (hostCloseBtn) {
    hostCloseBtn.addEventListener('click', () => {
      state.hostDetail = null;
      renderBody();
    });
  }
  body.querySelectorAll('[data-host-harvest]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const sessionId = btn.dataset.hostHarvest;
      const hostName = btn.dataset.hostName || undefined;
      state.runningKey = `host-harvest:${sessionId}`;
      state.notice = null;
      renderBody();
      try {
        await api('POST', '/api/v1/sessions/host/harvest', {
          body: { sessionId, ...(hostName ? { host: hostName } : {}) },
          timeoutMs: 115000,
        });
        state.notice = { tone: 'ok', title: tr('宿主会话提炼完成，可在「待处理」查看候选', 'Host session harvested — review candidates in Inbox'), detail: sessionId };
      } catch (err) {
        state.notice = { tone: 'err', title: tr('宿主会话提炼失败', 'Failed to harvest host session'), detail: err instanceof Error ? err.message : String(err) };
      } finally {
        state.runningKey = null;
        await refreshAll();
      }
    });
  });
  return;
}

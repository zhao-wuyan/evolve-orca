function buildProjectSkillEvolvePrompt() {
  if (state.lang === 'en') {
    return [
      'Run /workflow-evolve to review recent run history, reminders, and knowledge signals for this project.',
      '',
      'Steps:',
      '1. Collect incremental signals from host histories, reminders, and memory (`evolve kb reminders`, recent sessions).',
      '2. Identify confirmed Skill or workflow defects (separate from ordinary code bugs) and propose minimal Skill modifications or new deterministic checks.',
      '3. Present your findings and wait for my explicit approval before modifying any Skill package.',
    ].join('\n');
  }
  return [
    '请运行 /workflow-evolve 对当前项目做一轮 Skill 自我演进评估。',
    '',
    '请按以下步骤执行：',
    '1. 收集近期宿主会话历史、提醒信号与工作记忆中的演进线索；',
    '2. 筛选出真正属于 Skill 或流程缺陷的问题（排除普通代码/测试排错），提出最小化的 Skill 改进或新增确定性检查方案；',
    '3. 先输出诊断与变更建议，等我明确批准后再修改任何 Skill 文件并执行校验。',
  ].join('\n');
}

function renderDoctorTab(body, d, counts) {
  const st = state.status;
  const storage = (d && d.storage) || null;
  const model = (d && d.model) || null;
  const hooks = (d && Array.isArray(d.hooks)) ? d.hooks : [];
  const backlog = (d && d.backlog) || null;
  const exporters = (d && Array.isArray(d.exporters)) ? d.exporters : [];
  const docSec = state.doctorSection || 'env';
  const boolPill = (ok, yesText = tr('已就绪', 'Ready'), noText = tr('未启用', 'Off')) =>
    `<span class="pill ${ok ? '' : 'warn'}" style="${ok ? 'color:var(--ok);' : ''}">${ok ? yesText : noText}</span>`;

  const renderSkillsSection = () => {
    const skStatus = state.skillStatus;
    const skLinks = state.skillLinks;
    const skVal = state.skillValidate;
    const skLearn = state.skillLearnings;
    const targets = (skStatus && Array.isArray(skStatus.targets)) ? skStatus.targets : [];
    const primaryTarget = targets[0] || null;
    const skillList = (primaryTarget && Array.isArray(primaryTarget.skills)) ? primaryTarget.skills : [];
    const linkEntries = skLinks && Array.isArray(skLinks.links)
      ? skLinks.links
      : (skLinks && Array.isArray(skLinks.entries) ? skLinks.entries : []);
    const linkWarnings = (skLinks && Array.isArray(skLinks.warnings)) ? skLinks.warnings : [];
    const byHost = new Map();
    for (const item of linkEntries) {
      const h = item.host || 'unknown';
      if (!byHost.has(h)) byHost.set(h, { ok: 0, missing: 0, broken: 0, conflict: 0, total: 0 });
      const bucket = byHost.get(h);
      bucket.total += 1;
      const stKey = String(item.status || '').toLowerCase();
      if (stKey === 'ok' || stKey === 'linked' || stKey === 'up_to_date') bucket.ok += 1;
      else if (stKey === 'missing') bucket.missing += 1;
      else if (stKey === 'conflict') bucket.conflict += 1;
      else bucket.broken += 1;
    }
    const busyVal = state.runningKey === 'skill-validate';
    const busyLinkApply = state.runningKey === 'skill-link-apply';
    const failedVals = Array.isArray(skVal && skVal.failedResults)
      ? skVal.failedResults
      : ((skVal && Array.isArray(skVal.results)) ? skVal.results.filter((r) => !r.ok) : []);
    const dirtyCmds = Array.isArray(skVal && skVal.dirtyCommands)
      ? skVal.dirtyCommands
      : ((skVal && Array.isArray(skVal.results)) ? skVal.results.filter((r) => r.result && r.result.working_tree_dirty).map((r) => r.command) : []);
    const skillEvolveBtnHtml = renderSkillActionButton({
      id: 'doctor-skill-evolve',
      label: tr('Skill 演进', 'Evolve'),
      variant: 'primary',
      tip: tr('拉起 Agent 按 /workflow-evolve 收集运行历史与信号并评估 Skill 改进方案', 'Launch Agent to run /workflow-evolve across recent run history and signals'),
    });
    const skillValFixBtnHtml = failedVals.length ? renderSkillActionButton({
      id: 'doctor-skill-val-fix',
      label: tr('修复校验', 'Fix'),
      badge: failedVals.length,
      badgeTone: 'err',
      tip: tr('拉起 Agent 按 ew-skill-design 修复失败的 Skill 契约与链接', 'Launch Agent to repair failed skill contracts via ew-skill-design'),
    }) : '';

    return `
      ${state.skillError ? `<div class="err-box">${escapeHtml(state.skillError)}</div>` : ''}
      ${state.skillLoading && !skStatus ? `<div class="empty">${tr('正在读取项目 Skill 状态与宿主链接…', 'Loading project skills and host links…')}</div>` : ''}
      <div class="card">
        <div class="card-head">
          <span class="card-title">${tr('已安装 Skill 资产', 'Installed Skills')} ${helpIcon(tr('读取 evolve skill status（带文件指纹缓存），展示已安装的 Skill 包版本与校验摘要；点击「经验」可查看学习沉淀压力。', 'Reads evolve skill status (fingerprint-cached) to compare installed skills against the bundled CLI version.'))}</span>
          <div style="display:flex;gap:4px;align-items:center;">
            ${state.skillCachedFlags.status ? `<span class="pill">${tr('已缓存', 'Cached')}</span>` : ''}
            ${skStatus && skStatus.bundle_version ? `<span class="pill">v${escapeHtml(skStatus.bundle_version)}</span>` : ''}
            ${skillEvolveBtnHtml}
            <button class="btn sm" type="button" id="btn-skill-refresh" ${state.skillLoading ? 'disabled' : ''}>${state.skillLoading ? tr('刷新中…', 'Refreshing…') : tr('强制刷新', 'Force Refresh')}</button>
          </div>
        </div>
        ${primaryTarget && primaryTarget.summary ? `<div class="chip-bar">
          <span class="pill ok">${tr('最新', 'Up to date')} ${primaryTarget.summary.up_to_date ?? 0}</span>
          ${(primaryTarget.summary.outdated ?? 0) > 0 ? `<span class="pill warn">${tr('待更新', 'Outdated')} ${primaryTarget.summary.outdated}</span>` : ''}
          ${(primaryTarget.summary.locally_modified ?? 0) > 0 ? `<span class="pill warn">${tr('本地修改', 'Modified')} ${primaryTarget.summary.locally_modified}</span>` : ''}
          ${(primaryTarget.summary.retired ?? 0) > 0 ? `<span class="pill">${tr('已移除', 'Retired')} ${primaryTarget.summary.retired}</span>` : ''}
          ${(primaryTarget.summary.not_installed ?? 0) > 0 ? `<span class="pill">${tr('未安装', 'Not installed')} ${primaryTarget.summary.not_installed}</span>` : ''}
          ${primaryTarget.instructions_status ? `<span class="pill">AGENTS.md: ${escapeHtml(tStatus(primaryTarget.instructions_status))}</span>` : ''}
        </div>` : ''}
        ${skillList.length ? skillList.map((sk) => {
          const entryPath = `.evolve/skills/${sk.name}/SKILL.md`;
          const isLearnOpen = Boolean(skLearn && skLearn.entry === entryPath);
          const busyLearn = state.runningKey === `skill-learn:${entryPath}`;
          const stLabel = tStatus(sk.status || 'unknown');
          return `<div class="row-item">
            <div class="row-main">
              <div class="row-body">
                <span class="row-title mono">${escapeHtml(sk.name)}</span>
                <div class="muted mono">v${escapeHtml(sk.installed_version || sk.bundle_version || '-')} · ${escapeHtml(stLabel)}</div>
              </div>
              <div class="row-aside">
                <span class="pill ${sk.status === 'up_to_date' ? 'ok' : sk.status === 'outdated' || sk.status === 'locally_modified' ? 'warn' : ''}">${escapeHtml(stLabel)}</span>
                <button class="btn sm ghost" type="button" data-open-file="${escapeHtml(entryPath)}">${tr('打开', 'Open')}</button>
                <button class="btn sm" type="button" data-skill-learnings="${escapeHtml(entryPath)}" ${busyLearn ? 'disabled' : ''}>${busyLearn ? tr('读取中…', 'Loading…') : (isLearnOpen ? tr('收起', 'Hide') : tr('经验', 'Learnings'))}</button>
              </div>
            </div>
            ${isLearnOpen ? `<div class="inline-form">
              ${skLearn.error ? `<div class="err-box">${escapeHtml(skLearn.error)}</div>` : skLearn.data ? `
                <div class="chip-bar">
                  <span class="pill">${tr('总条目', 'Total')} ${skLearn.data.total ?? 0}</span>
                  <span class="pill">${tr('内联', 'Inline')} ${skLearn.data.inline ?? 0}</span>
                  <span class="pill">${tr('观测运行', 'Observed runs')} ${skLearn.data.observed_runs ?? 0}</span>
                  <span class="pill ${skLearn.data.consolidate_recommended ? 'warn' : 'ok'}">${skLearn.data.consolidate_recommended ? tr('建议整合', 'Consolidate') : tr('健康', 'Healthy')}</span>
                  ${skLearn.data.consolidate_recommended ? renderSkillActionButton({
                    id: 'doctor-skill-consolidate',
                    label: tr('整合经验', 'Consolidate'),
                    tip: tr(`按 ew-skill-design 整合 ${sk.name} 中膨胀的内联学习条目并重新校验`, `Consolidate bloated inline learnings in ${sk.name} via ew-skill-design`),
                  }) : ''}
                </div>
                ${Array.isArray(skLearn.data.reasons) && skLearn.data.reasons.length ? `<div class="muted">${escapeHtml(skLearn.data.reasons.join('；'))}</div>` : ''}
                ${Array.isArray(skLearn.data.learnings) && skLearn.data.learnings.length ? skLearn.data.learnings.slice(0, 8).map((lr) => `<div class="mono muted">• ${escapeHtml(lr.id || lr.title || JSON.stringify(lr).slice(0, 120))}</div>`).join('') : `<div class="muted">${tr('当前无内联学习条目', 'No inline learnings yet')}</div>`}
              ` : `<div class="muted">${tr('无数据', 'No data')}</div>`}
            </div>` : ''}
          </div>`;
        }).join('') : `<div class="muted">${tr('当前工作区未检测到 `.evolve/skills` 安装记录', 'No installed skills detected in `.evolve/skills`')}</div>`}
      </div>
      <div class="card">
        <div class="card-head">
          <span class="card-title">${tr('多宿主 Skill 链接健康', 'Host Skill Links')} ${helpIcon(tr('检查 .evolve/skills 到各 AI 宿主目录（codex / claude / agy / omp）的符号链接/Junction 状态。', 'Checks symlinks/junctions from .evolve/skills to each AI host directory.'))}</span>
          <div style="display:flex;gap:4px;align-items:center;">
            ${state.skillCachedFlags.links ? `<span class="pill">${tr('已缓存', 'Cached')}</span>` : ''}
            <button class="btn sm" type="button" id="btn-skill-link-apply" ${busyLinkApply ? 'disabled' : ''}>${busyLinkApply ? tr('应用中…', 'Applying…') : tr('应用/修复链接', 'Apply Links')}</button>
          </div>
        </div>
        ${byHost.size ? Array.from(byHost.entries()).map(([hostName, stat]) => `<div class="row-item">
          <div class="row-main">
            <div class="row-body">
              <strong class="row-title mono">${escapeHtml(hostName)}</strong>
              <div class="muted mono">${tr('正常', 'OK')}:${stat.ok} · ${tr('缺失', 'Missing')}:${stat.missing} · ${tr('损坏', 'Broken')}:${stat.broken} · ${tr('冲突', 'Conflict')}:${stat.conflict}</div>
            </div>
            <div class="row-aside">
              <span class="pill ${stat.broken > 0 || stat.conflict > 0 ? 'err' : stat.missing > 0 ? 'warn' : 'ok'}">${stat.ok}/${stat.total}</span>
            </div>
          </div>
        </div>`).join('') : `<div class="muted">${tr('暂无宿主链接状态记录', 'No host link records found')}</div>`}
        ${linkWarnings.length ? `<div class="muted" style="font-size:11px;">${linkWarnings.map((w) => `• ${escapeHtml(w)}`).join('<br/>')}</div>` : ''}
      </div>
      <div class="card">
        <div class="card-head">
          <span class="card-title">${tr('Skill 契约校验', 'Skill Validation')} ${helpIcon(tr('运行 evolve skill validate --all --working-tree（worker 侧自动瘦身与指纹缓存），检查所有已提交 Skill 包的 frontmatter、必读链接与工作区脏状态。', 'Runs evolve skill validate --all --working-tree (slimmed & fingerprint-cached in worker).'))}</span>
          <div style="display:flex;gap:4px;align-items:center;">
            ${state.skillCachedFlags.validate ? `<span class="pill">${tr('已缓存', 'Cached')}</span>` : ''}
            ${skillValFixBtnHtml}
            <button class="btn sm primary" type="button" id="btn-skill-validate" ${busyVal ? 'disabled' : ''}>${busyVal ? tr('校验中…', 'Validating…') : (skVal ? tr('重新校验', 'Re-validate') : tr('运行全量校验', 'Validate All'))}</button>
          </div>
        </div>
        ${skVal ? `
          <div class="chip-bar">
            <span class="pill ${skVal.failed > 0 ? 'err' : 'ok'}">${tr('通过', 'Passed')} ${skVal.passed ?? 0} / ${skVal.total ?? 0}</span>
            ${skVal.failed > 0 ? `<span class="pill err">${tr('失败', 'Failed')} ${skVal.failed}</span>` : ''}
            ${dirtyCmds.length ? `<span class="pill warn">${tr('工作区未提交修改', 'Dirty working tree')} ${dirtyCmds.length}</span>` : ''}
          </div>
          ${failedVals.length ? failedVals.map((r) => `<div class="err-box">${escapeHtml(r.command)}: ${escapeHtml(r.error || 'validation failed')}</div>`).join('') : `<div class="muted">${tr('所有 Skill 契约校验通过', 'All skill contracts passed validation')}</div>`}
          ${dirtyCmds.length ? `<div class="muted mono" style="font-size:11px;">${tr('未提交变更 Skill', 'Modified skills')}: ${escapeHtml(dirtyCmds.join(', '))}</div>` : ''}
        ` : `<div class="muted">${tr('点击「运行全量校验」检查当前项目所有 Skill 契约与漂移状态', 'Click Validate All to check project skill contracts and drift')}</div>`}
      </div>`;
  };

  const busyModelSave = state.runningKey === 'kb-config';
  const busyProbe = state.runningKey === 'kb-doctor-llm';
  const probe = state.llmProbeResult;
  const featureList = getFeatureSupportList();
  const supportedFeatureCount = featureList.filter((f) => f.supported).length;
  const supportsBatchCompare = isFeatureSupported('harvestBatchCompare');

  body.innerHTML = `
    ${renderNoticeBanner()}
    <div class="chip-bar" role="group" aria-label="${tr('配置视图切换', 'Settings sections')}">
      <button type="button" class="chip ${docSec === 'env' ? 'active' : ''}" data-doctor-section="env">${tr('环境与模型', 'Environment & Model')}</button>
      <button type="button" class="chip ${docSec === 'skills' ? 'active' : ''}" data-doctor-section="skills">${tr('Skill 治理', 'Skill Governance')}</button>
    </div>
    ${docSec === 'skills' ? renderSkillsSection() : `
    <div class="card">
      <div class="card-head">
        <span class="card-title">${tr('连接与界面设置', 'Connection & Preferences')}</span>
        <select id="ui-lang-select" class="select sm" style="width:128px;" aria-label="${tr('界面语言', 'Display language')}">
          <option value="auto" ${state.langPref === 'auto' ? 'selected' : ''}>${tr('跟随 Orca', 'Follow Orca')}</option>
          <option value="zh-CN" ${state.langPref === 'zh-CN' ? 'selected' : ''}>简体中文</option>
          <option value="en" ${state.langPref === 'en' ? 'selected' : ''}>English</option>
        </select>
      </div>
      <div class="row-item"><span class="muted">${tr('Evolve 版本', 'Evolve Version')}</span><span class="mono">${escapeHtml(st.version || '-')} (API v${st.apiVersion ?? '?'})</span></div>
      <div class="row-item"><span class="muted">${tr('工作区路径', 'Workspace Path')}</span><span class="mono" style="word-break:break-all;">${escapeHtml(st.workspace.path || '-')}</span></div>
      <div class="row-item"><span class="muted">${tr('能力集', 'Capabilities')}</span><span class="mono">${escapeHtml((st.capabilities || []).join(', '))}</span></div>
    </div>
    <div class="card" id="doctor-feature-support-card">
      <div class="card-head">
        <span class="card-title">${tr('CLI 功能支持度', 'CLI Feature Support')} ${helpIcon(tr('插件会基于当前 Evolve CLI 的 capabilities 与版本号自动启用或隐藏高级特性，避免旧版后端静默失效。', 'Features are automatically enabled or hidden based on the connected Evolve CLI capabilities and version.'))}</span>
        <span class="pill ${supportedFeatureCount === featureList.length ? 'ok' : 'warn'}">${supportedFeatureCount}/${featureList.length} ${tr('已启用', 'enabled')}</span>
      </div>
      ${featureList.map((feat) => `<div class="row-item" data-tip="${escapeHtml(feat.desc)}">
        <div class="row-main">
          <div class="row-body">
            <span class="row-title">${escapeHtml(feat.label)}</span>
            ${!feat.supported ? `<div class="muted" style="font-size:11px;">${escapeHtml(feat.requirement)}</div>` : ''}
          </div>
          <div class="row-aside">
            <span class="pill ${feat.supported ? 'ok' : ''}">${feat.supported ? tr('已启用', 'Enabled') : tr('需升级 CLI', 'Upgrade CLI')}</span>
          </div>
        </div>
      </div>`).join('')}
      ${supportedFeatureCount < featureList.length ? `<div class="muted" style="font-size:11px;margin-top:4px;">${tr('升级本地 self-evolving-workflow CLI 后重载插件即可自动解锁以上未启用能力。', 'Upgrade your local self-evolving-workflow CLI and reload to unlock the remaining features automatically.')}</div>` : ''}
    </div>
    ${storage ? `<div class="card">
      <div class="card-head"><span class="card-title">${tr('存储状态', 'Storage')}</span><span class="pill">${escapeHtml(storage.mode || 'evolve')}</span></div>
      <div class="metrics">
        <div class="row-item"><div class="card-head"><span>.evolve</span>${boolPill(storage.hasEvolveDir)}</div></div>
        <div class="row-item"><div class="card-head"><span>Wiki</span>${boolPill(storage.hasWiki)}</div></div>
        <div class="row-item"><div class="card-head"><span>${tr('记忆库', 'Memory DB')}</span>${boolPill(storage.hasMemoryDb)}</div></div>
        <div class="row-item"><div class="card-head"><span>${tr('统计库', 'Telemetry DB')}</span>${boolPill(storage.hasTelemetryDb)}</div></div>
        <div class="row-item"><div class="card-head"><span>${tr('代码图', 'CodeGraph')}</span>${boolPill(storage.hasCodeGraph)}</div></div>
        <div class="row-item"><div class="card-head"><span>${tr('工作流库', 'Workflow DB')}</span>${boolPill(storage.hasWorkflowDb)}</div></div>
      </div>
    </div>` : ''}
    ${model ? `<div class="card">
      <div class="card-head">
        <span class="card-title">${tr('外部模型配置', 'Extraction Model')} ${helpIcon(tr('用于记忆自动抽取与会话收尾提炼的 OpenAI 兼容接口；API Key 仅写入不回显，也可通过 AGENT_MEMORY_LLM_* 环境变量覆盖。', 'OpenAI-compatible endpoint used for memory extraction and session harvest. API Key is write-only and never echoed.'))}</span>
        <div style="display:flex;gap:4px;align-items:center;">
          ${boolPill(model.modelConfigured && model.apiKeyConfigured, tr('已配置', 'Configured'), tr('未配置', 'Unset'))}
          <button class="btn sm" type="button" id="btn-llm-probe" ${busyProbe ? 'disabled' : ''}>${busyProbe ? tr('探测中…', 'Testing…') : tr('测试连通', 'Test')}</button>
          <button class="btn sm primary" type="button" id="btn-model-form-toggle">${state.modelFormOpen ? tr('收起', 'Close') : tr('配置模型', 'Configure')}</button>
        </div>
      </div>
      <div class="kv-grid">
        <div class="kv-cell">
          <span class="muted" style="font-size:10.5px;">${tr('当前模型', 'Model')}</span>
          <span class="mono" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(model.model || tr('未设置', 'Not set'))}</span>
        </div>
        <div class="kv-cell">
          <span class="muted" style="font-size:10.5px;">API Key</span>
          <div><span class="pill ${model.apiKeyConfigured ? 'ok' : 'warn'}">${model.apiKeyConfigured ? tr('已配置（不回显）', 'Configured') : tr('未配置', 'Missing')}</span></div>
        </div>
        ${model.baseUrl ? `<div class="kv-cell full">
          <span class="muted" style="font-size:10.5px;">${tr('接口地址 Base URL', 'Base URL')}</span>
          <span class="mono" style="word-break:break-all;">${escapeHtml(model.baseUrl)}</span>
        </div>` : ''}
      </div>
      ${(model.reasoningEffort || model.temperature !== undefined || model.maxTokens !== undefined || model.timeoutMs !== undefined || (supportsBatchCompare && model.batchCompare !== undefined)) ? `<div class="chip-bar">
        ${model.reasoningEffort ? `<span class="pill">${tr('推理强度', 'effort')}: ${escapeHtml(model.reasoningEffort)}</span>` : ''}
        ${model.temperature !== undefined ? `<span class="pill">temp: ${model.temperature}</span>` : ''}
        ${model.maxTokens !== undefined ? `<span class="pill">max: ${model.maxTokens}</span>` : ''}
        ${model.timeoutMs !== undefined ? `<span class="pill">timeout: ${model.timeoutMs}ms</span>` : ''}
        ${supportsBatchCompare && model.batchCompare !== undefined ? `<span class="pill">${tr('批量查重', 'batch-compare')}: ${model.batchCompare ? tr('开', 'on') : tr('关', 'off')}</span>` : ''}
      </div>` : ''}
      ${probe ? `<div class="${probe.ok ? 'ctx-summary' : 'err-box'}">${probe.ok ? tr('✓ LLM 连通性测试通过（模型正常响应）', '✓ LLM probe succeeded') : `${tr('✕ LLM 连通性测试失败', '✕ LLM probe failed')}: ${escapeHtml(probe.error || tr('未知错误', 'Unknown error'))}`}</div>` : ''}
      ${state.modelFormOpen ? `<form id="doctor-model-form" class="inline-form">
        <div class="form-grid-2">
          <div class="form-field">
            <label class="field-label">${tr('配置作用域', 'Scope')}</label>
            <select class="select" name="scope">
              <option value="project">${tr('当前项目', 'Project')} (.evolve)</option>
              <option value="global">${tr('全局', 'Global')} (~/.evolve)</option>
            </select>
          </div>
          <div class="form-field">
            <label class="field-label">${tr('模型名称', 'Model')}</label>
            <input class="input mono" name="model" placeholder="${tr('如 gpt-4o-mini / deepseek-chat', 'e.g. gpt-4o-mini')}" value="${escapeHtml(model.model || '')}" />
          </div>
        </div>
        <div class="form-field">
          <label class="field-label">${tr('接口地址 Base URL（OpenAI 兼容）', 'Base URL (OpenAI-compatible)')}</label>
          <input class="input mono" name="baseUrl" placeholder="https://api.openai.com/v1" value="${escapeHtml(model.baseUrl || '')}" />
        </div>
        <div class="form-field">
          <label class="field-label">${tr('API Key（只写不回显；留空保持现有配置或环境变量）', 'API Key (write-only; leave blank to keep existing)')}</label>
          <input class="input mono" name="apiKey" type="password" autocomplete="off" placeholder="${tr('sk-...（留空不修改）', 'sk-... (leave blank to keep)')}" />
        </div>
        <details class="form-details" ${(model.reasoningEffort || model.temperature !== undefined || model.topP !== undefined || model.maxTokens !== undefined || model.timeoutMs !== undefined || model.batchCompare !== undefined) ? 'open' : ''}>
          <summary>${tr('高级参数（可选：推理强度、温度、超时、Token 上限、批量查重）', 'Advanced parameters (optional)')}</summary>
          <div class="form-details-body">
            <div class="form-grid-2">
              <div class="form-field">
                <label class="field-label">${tr('推理强度', 'Reasoning Effort')}</label>
                <select class="select" name="reasoningEffort">
                  <option value="">${tr('默认不覆盖', 'Default')}</option>
                  ${['none', 'minimal', 'low', 'medium', 'high', 'xhigh'].map((ef) => `<option value="${ef}" ${model.reasoningEffort === ef ? 'selected' : ''}>${ef}</option>`).join('')}
                </select>
              </div>
              <div class="form-field">
                <label class="field-label">${tr('超时时间 (ms)', 'Timeout (ms)')}</label>
                <input class="input mono" name="timeoutMs" type="number" step="1000" min="1000" max="3600000" placeholder="240000" value="${model.timeoutMs !== undefined ? escapeHtml(String(model.timeoutMs)) : ''}" />
              </div>
            </div>
            <div class="form-grid-3">
              <div class="form-field">
                <label class="field-label">Temp (0-2)</label>
                <input class="input mono" name="temperature" type="number" step="0.1" min="0" max="2" placeholder="${tr('可选', 'Opt.')}" value="${model.temperature !== undefined ? escapeHtml(String(model.temperature)) : ''}" />
              </div>
              <div class="form-field">
                <label class="field-label">Top P (0-1)</label>
                <input class="input mono" name="topP" type="number" step="0.05" min="0" max="1" placeholder="${tr('可选', 'Opt.')}" value="${model.topP !== undefined ? escapeHtml(String(model.topP)) : ''}" />
              </div>
              <div class="form-field">
                <label class="field-label">Max Tokens</label>
                <input class="input mono" name="maxTokens" type="number" min="1" max="1000000" placeholder="${tr('可选', 'Opt.')}" value="${model.maxTokens !== undefined ? escapeHtml(String(model.maxTokens)) : ''}" />
              </div>
            </div>
            ${supportsBatchCompare ? `<div class="form-field">
              <label class="field-label">${tr('收尾 Wiki 查重合并（小批 6 条 + 失败回退逐条）', 'Closeout Wiki Batch Compare (6/batch + single fallback)')}</label>
              <select class="select" name="batchCompare">
                <option value="" ${model.batchCompare === undefined ? 'selected' : ''}>${tr('默认（关闭，逐条查重）', 'Default (off, single-item)')}</option>
                <option value="true" ${model.batchCompare === true ? 'selected' : ''}>${tr('开启（小批合并查重）', 'Enabled (small-batch compare)')}</option>
                <option value="false" ${model.batchCompare === false ? 'selected' : ''}>${tr('关闭（逐条查重）', 'Disabled (single-item compare)')}</option>
              </select>
            </div>` : ''}
          </div>
        </details>
        <div class="form-actions">
          <button class="btn sm danger" type="button" id="btn-model-clear" ${busyModelSave ? 'disabled' : ''}>${tr('清除模型配置', 'Clear Model')}</button>
          <div class="field-row">
            <button class="btn sm" type="button" id="btn-model-cancel">${tr('取消', 'Cancel')}</button>
            <button class="btn sm primary" type="submit" ${busyModelSave ? 'disabled' : ''}>${busyModelSave ? tr('保存中…', 'Saving…') : tr('保存配置', 'Save')}</button>
          </div>
        </div>
      </form>` : ''}
    </div>` : ''}
    ${hooks.length ? `<div class="card">
      <div class="card-head"><span class="card-title">${tr('宿主 Hooks 配置', 'Host Hooks')} ${helpIcon(tr('启停单个宿主时自动保留同作用域下已启用的其他宿主，不会误覆盖。', 'Toggling a single host preserves other enabled hosts in the same scope.'))}</span><span class="pill">${hooks.length} ${tr('个宿主', 'hosts')}</span></div>
      ${hooks.map((hk) => {
        const scopes = Array.isArray(hk.scopes) ? hk.scopes : [];
        const proj = scopes.find((sc) => sc.scope === 'project');
        const usr = scopes.find((sc) => sc.scope === 'user');
        const projEnabled = Boolean(proj && ((proj.stop && proj.stop.count > 0) || (proj.session_start && proj.session_start.count > 0)));
        const usrEnabled = Boolean(usr && ((usr.stop && usr.stop.count > 0) || (usr.session_start && usr.session_start.count > 0)));
        return `<div class="row-item">
          <div class="row-main">
            <div class="row-body">
              <strong class="row-title mono">${escapeHtml(hk.host)}</strong>
              <div class="muted mono">${tr('项目', 'Project')}: ${proj ? `stop:${proj.stop ? proj.stop.count : 0} start:${proj.session_start ? proj.session_start.count : 0}` : 'n/a'} · ${tr('用户', 'User')}: ${usr ? `stop:${usr.stop ? usr.stop.count : 0} start:${usr.session_start ? usr.session_start.count : 0}` : 'n/a'}${hk.duplicate_hooks ? ` · ${tr('存在重复', 'Duplicate')}` : ''}</div>
            </div>
            <div class="row-aside">
              ${boolPill(hk.configuration_current, tr('最新', 'Active'), hk.duplicate_hooks ? tr('重复', 'Duplicate') : tr('未启用', 'Off'))}
              <button class="btn sm ${projEnabled ? 'danger' : ''}" type="button" data-hook-host="${escapeHtml(hk.host)}" data-hook-scope="project" data-hook-enabled="${projEnabled ? '1' : '0'}">${projEnabled ? tr('停用项目', 'Disable Proj') : tr('启用项目', 'Enable Proj')}</button>
              <button class="btn sm ${usrEnabled ? 'danger' : ''}" type="button" data-hook-host="${escapeHtml(hk.host)}" data-hook-scope="user" data-hook-enabled="${usrEnabled ? '1' : '0'}">${usrEnabled ? tr('停用用户', 'Disable User') : tr('启用用户', 'Enable User')}</button>
            </div>
          </div>
        </div>`;
      }).join('')}
    </div>` : ''}
    ${backlog ? `<div class="card">
      <div class="card-title">${tr('待办积压', 'Backlog')}</div>
      <div class="metrics">
        <div class="metric"><div class="metric-label">${tr('未提炼会话', 'Unharvested')}</div><div class="metric-val">${backlog.unharvestedSessions ?? 0}</div></div>
        <div class="metric"><div class="metric-label">${tr('待处理收尾', 'Pending Closeouts')}</div><div class="metric-val">${backlog.pendingCloseouts ?? 0}</div></div>
        <div class="metric"><div class="metric-label">${tr('开放提醒', 'Open Reminders')}</div><div class="metric-val">${backlog.openReminders ?? 0}</div></div>
        <div class="metric"><div class="metric-label">${tr('Hook 队列 / 失败', 'Hook Queue / Failed')}</div><div class="metric-val">${backlog.pendingHookJobs ?? 0} / ${backlog.failedHookJobs ?? 0}</div></div>
      </div>
    </div>` : ''}
    ${exporters.length ? `<div class="card">
      <div class="card-head"><span class="card-title">${tr('可用导出适配器', 'Exporters')}</span><span class="pill">${exporters.length}</span></div>
      <div class="chip-bar">${exporters.map((ex) => `<span class="pill">${escapeHtml(ex.name)}</span>`).join('')}</div>
    </div>` : ''}
    ${d ? `<details class="card">
      <summary class="card-title" style="cursor:pointer;">${tr('原始诊断 JSON', 'Raw Doctor JSON')}</summary>
      <pre class="code-preview" style="margin-top:8px;">${escapeHtml(JSON.stringify(d, null, 2))}</pre>
    </details>` : ''}`}`;

  bindNoticeClose();
  const langSel = $('ui-lang-select');
  if (langSel) {
    langSel.addEventListener('change', () => {
      void setUiLanguage(langSel.value);
    });
  }
  body.querySelectorAll('[data-doctor-section]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const nextSec = btn.dataset.doctorSection === 'skills' ? 'skills' : 'env';
      state.doctorSection = nextSec;
      renderBody();
      if (nextSec === 'skills') {
        void loadSkillGovernance(false);
      }
    });
  });
  body.querySelectorAll('[data-open-file]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      void openFileInOrca(btn.dataset.openFile);
    });
  });
  const toggleModelBtn = $('btn-model-form-toggle');
  if (toggleModelBtn) {
    toggleModelBtn.addEventListener('click', () => {
      state.modelFormOpen = !state.modelFormOpen;
      renderBody();
    });
  }
  const cancelModelBtn = $('btn-model-cancel');
  if (cancelModelBtn) {
    cancelModelBtn.addEventListener('click', () => {
      state.modelFormOpen = false;
      renderBody();
    });
  }
  const probeBtn = $('btn-llm-probe');
  if (probeBtn) {
    probeBtn.addEventListener('click', async () => {
      state.runningKey = 'kb-doctor-llm';
      state.llmProbeResult = null;
      renderBody();
      try {
        const { data } = await runCliJsonAction({ action: 'kb-doctor-llm' }, 60000);
        const probeRes = data && data.model && data.model.probe;
        state.llmProbeResult = probeRes
          ? { ok: Boolean(probeRes.ok), error: probeRes.error || '' }
          : { ok: false, error: tr('未返回探针结果（请确认模型已配置）', 'No probe result returned (check model config)') };
      } catch (err) {
        state.llmProbeResult = { ok: false, error: err instanceof Error ? err.message : String(err) };
      } finally {
        state.runningKey = null;
        renderBody();
      }
    });
  }
  const modelForm = $('doctor-model-form');
  if (modelForm) {
    modelForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(modelForm);
      const scope = String(fd.get('scope') || 'project') === 'global' ? 'global' : 'project';
      const baseUrl = String(fd.get('baseUrl') || '').trim();
      const modelName = String(fd.get('model') || '').trim();
      const apiKey = String(fd.get('apiKey') || '').trim();
      const reasoningEffort = String(fd.get('reasoningEffort') || '').trim();
      const tempStr = String(fd.get('temperature') || '').trim();
      const maxTokStr = String(fd.get('maxTokens') || '').trim();
      const topPStr = String(fd.get('topP') || '').trim();
      const timeoutStr = String(fd.get('timeoutMs') || '').trim();
      const batchCompareStr = String(fd.get('batchCompare') || '').trim();
      const payload = {
        action: 'kb-config',
        scope,
        ...(baseUrl ? { baseUrl } : {}),
        ...(modelName ? { model: modelName } : {}),
        ...(apiKey ? { apiKey } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(tempStr !== '' && Number.isFinite(Number(tempStr)) ? { temperature: Number(tempStr) } : {}),
        ...(maxTokStr !== '' && Number.isInteger(Number(maxTokStr)) ? { maxTokens: Number(maxTokStr) } : {}),
        ...(topPStr !== '' && Number.isFinite(Number(topPStr)) ? { topP: Number(topPStr) } : {}),
        ...(timeoutStr !== '' && Number.isInteger(Number(timeoutStr)) ? { timeoutMs: Number(timeoutStr) } : {}),
        ...(batchCompareStr === 'true' ? { batchCompare: true } : batchCompareStr === 'false' ? { batchCompare: false } : {}),
      };
      state.runningKey = 'kb-config';
      state.notice = null;
      renderBody();
      try {
        await runCliJsonAction(payload, 30000);
        state.modelFormOpen = false;
        state.llmProbeResult = null;
        state.notice = { tone: 'ok', title: tr(`模型配置已保存 (${tScope(scope)})`, `Model config saved (${tScope(scope)})`), detail: modelName || baseUrl || tr('配置已更新', 'Config updated') };
        await refreshAll();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('保存模型配置失败', 'Failed to save model config'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      } finally {
        state.runningKey = null;
      }
    });
  }
  const clearModelBtn = $('btn-model-clear');
  if (clearModelBtn && modelForm) {
    clearModelBtn.addEventListener('click', async () => {
      const fd = new FormData(modelForm);
      const scope = String(fd.get('scope') || 'project') === 'global' ? 'global' : 'project';
      state.runningKey = 'kb-config';
      state.notice = null;
      renderBody();
      try {
        await runCliJsonAction({ action: 'kb-config', scope, clearModel: true }, 30000);
        state.modelFormOpen = false;
        state.llmProbeResult = null;
        state.notice = { tone: 'ok', title: tr(`已清除 ${tScope(scope)} 模型配置`, `Cleared ${tScope(scope)} model config`), detail: '' };
        await refreshAll();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('清除模型配置失败', 'Failed to clear model config'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      } finally {
        state.runningKey = null;
      }
    });
  }
  const skRefreshBtn = $('btn-skill-refresh');
  if (skRefreshBtn) {
    skRefreshBtn.addEventListener('click', () => void loadSkillGovernance(true));
  }
  const skLinkApplyBtn = $('btn-skill-link-apply');
  if (skLinkApplyBtn) {
    skLinkApplyBtn.addEventListener('click', async () => {
      state.runningKey = 'skill-link-apply';
      state.notice = null;
      renderBody();
      try {
        await runCliJsonAction({ action: 'skill-link-apply' }, 45000);
        state.notice = { tone: 'ok', title: tr('多宿主 Skill 链接已同步修复', 'Host skill links synced'), detail: '' };
        await loadSkillGovernance(true);
      } catch (err) {
        state.notice = { tone: 'err', title: tr('应用 Skill 链接失败', 'Failed to apply skill links'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      } finally {
        state.runningKey = null;
      }
    });
  }
  const skValBtn = $('btn-skill-validate');
  if (skValBtn) {
    skValBtn.addEventListener('click', async () => {
      const forceVal = Boolean(state.skillValidate);
      state.runningKey = 'skill-validate';
      state.notice = null;
      renderBody();
      try {
        const { raw, data } = await runCliJsonAction({ action: 'skill-validate', ...(forceVal ? { force: true } : {}) }, 60000);
        state.skillValidate = data;
        state.skillCachedFlags.validate = Boolean(raw && raw.cached);
        state.notice = {
          tone: data && data.failed > 0 ? 'err' : 'ok',
          title: tr(
            `Skill 契约校验完成：${(data && data.passed) ?? 0}/${(data && data.total) ?? 0} 通过${raw && raw.cached ? '（命中缓存）' : ''}`,
            `Skill validation complete: ${(data && data.passed) ?? 0}/${(data && data.total) ?? 0} passed${raw && raw.cached ? ' (cached)' : ''}`
          ),
          detail: '',
        };
      } catch (err) {
        state.notice = { tone: 'err', title: tr('Skill 契约校验失败', 'Skill validation failed'), detail: err instanceof Error ? err.message : String(err) };
      } finally {
        state.runningKey = null;
        renderBody();
      }
    });
  }
  const buildSkillConsolidatePrompt = () => {
    const entry = (state.skillLearnings && state.skillLearnings.entry) || '';
    const dLearn = (state.skillLearnings && state.skillLearnings.data) || {};
    const reasons = Array.isArray(dLearn.reasons) ? dLearn.reasons.join('; ') : '';
    if (state.lang === 'en') {
      return [
        `Use the ew-skill-design skill to consolidate bloated inline learnings in \`${entry}\`.`,
        reasons ? `Triggers: ${reasons}` : '',
        `Stats: total=${dLearn.total ?? 0}, inline=${dLearn.inline ?? 0}, observed_runs=${dLearn.observed_runs ?? 0}.`,
        '',
        'Review inline learnings, fold durable rules cleanly into the Skill instructions/references, present the diff plan for my approval, and run `evolve skill validate` after applying.',
      ].filter(Boolean).join('\n');
    }
    return [
      `请按 ew-skill-design 技能整合 \`${entry}\` 中膨胀的内联学习条目。`,
      reasons ? `触发原因：${reasons}` : '',
      `统计信息：总条目=${dLearn.total ?? 0}，内联=${dLearn.inline ?? 0}，观测运行=${dLearn.observed_runs ?? 0}。`,
      '',
      '请先审查所有内联学习条目，将可复用规则精炼归入 Skill 正文或 references，输出变更方案等我确认后再落盘并运行 `evolve skill validate` 校验。',
    ].filter(Boolean).join('\n');
  };
  const buildSkillValFixPrompt = () => {
    const skValNow = state.skillValidate;
    const failed = Array.isArray(skValNow && skValNow.failedResults)
      ? skValNow.failedResults
      : ((skValNow && Array.isArray(skValNow.results)) ? skValNow.results.filter((r) => !r.ok) : []);
    const lines = failed.slice(0, 12).map((r) => `- ${r.command}: ${r.error || 'validation failed'}`);
    if (state.lang === 'en') {
      return [
        `Use the ew-skill-design skill to fix ${failed.length} failed Skill contract validation check(s).`,
        '',
        'Failed checks:',
        ...lines,
        '',
        'Inspect each failing Skill package (`SKILL.md`, frontmatter, required links, contract schema), propose minimal fixes for my approval, and re-run `evolve skill validate --all --working-tree` to verify.',
      ].join('\n');
    }
    return [
      `请按 ew-skill-design 技能修复当前项目的 ${failed.length} 项 Skill 契约校验失败。`,
      '',
      '失败项列表：',
      ...lines,
      '',
      '请逐一检查失败的 Skill 包（`SKILL.md`、frontmatter、必读链接、契约字段），先列出修复方案等我确认后再修改，并用 `evolve skill validate --all --working-tree` 复验通过。',
    ].join('\n');
  };
  bindSkillActionButtons(body, {
    'doctor-skill-evolve': () => {
      openLaunchAgentModal({
        title: tr('Agent 执行 /workflow-evolve', 'Run /workflow-evolve w/ Agent'),
        scopeLabel: tr('项目 Skill 自我演进（/workflow-evolve）', 'Project Skill evolution (/workflow-evolve)'),
        prompt: buildProjectSkillEvolvePrompt(),
      });
    },
    'doctor-skill-consolidate': () => {
      const entry = (state.skillLearnings && state.skillLearnings.entry) || 'SKILL.md';
      openLaunchAgentModal({
        title: tr('Agent 整合 Skill 经验', 'Consolidate Skill Learnings w/ Agent'),
        scopeLabel: `${entry}（ew-skill-design）`,
        prompt: buildSkillConsolidatePrompt(),
      });
    },
    'doctor-skill-val-fix': () => {
      openLaunchAgentModal({
        title: tr('Agent 修复 Skill 契约校验', 'Fix Skill Validation w/ Agent'),
        scopeLabel: tr('Skill 契约校验失败项（ew-skill-design）', 'Failed skill validation checks (ew-skill-design)'),
        prompt: buildSkillValFixPrompt(),
      });
    },
  });

  body.querySelectorAll('[data-skill-learnings]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const entry = btn.dataset.skillLearnings;
      if (!entry) return;
      if (state.skillLearnings && state.skillLearnings.entry === entry) {
        state.skillLearnings = null;
        renderBody();
        return;
      }
      if (state.skillLearningsCache[entry]) {
        state.skillLearnings = state.skillLearningsCache[entry];
        renderBody();
        return;
      }
      state.runningKey = `skill-learn:${entry}`;
      renderBody();
      try {
        const { data } = await runCliJsonAction({ action: 'skill-learnings', entry }, 30000);
        const cached = { entry, data, error: null };
        state.skillLearningsCache[entry] = cached;
        state.skillLearnings = cached;
      } catch (err) {
        state.skillLearnings = { entry, data: null, error: err instanceof Error ? err.message : String(err) };
      } finally {
        state.runningKey = null;
        renderBody();
      }
    });
  });
  body.querySelectorAll('[data-hook-host]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const hostName = btn.dataset.hookHost;
      const scope = btn.dataset.hookScope === 'user' ? 'user' : 'project';
      const currentlyEnabled = btn.dataset.hookEnabled === '1';
      btn.disabled = true;
      try {
        const enabledInScope = hooks
          .filter((h) => {
            const sc = Array.isArray(h.scopes) ? h.scopes.find((s) => s.scope === scope) : null;
            return Boolean(sc && ((sc.stop && sc.stop.count > 0) || (sc.session_start && sc.session_start.count > 0)));
          })
          .map((h) => h.host);
        const nextList = currentlyEnabled
          ? enabledInScope.filter((h) => h !== hostName)
          : [...new Set([...enabledInScope, hostName])];
        const hostPayload = nextList.length ? nextList.join(',') : 'off';
        await api('POST', '/api/v1/hooks/configure', { body: { host: hostPayload, scope } });
        state.notice = { tone: 'ok', title: tr(`已更新 ${tScope(scope)} Hook 配置`, `Updated ${tScope(scope)} Hook config`), detail: nextList.length ? nextList.join(', ') : tr('off（已全部停用）', 'off (all disabled)') };
        await refreshAll();
      } catch (err) {
        state.notice = { tone: 'err', title: tr(`配置 ${hostName} Hook 失败`, `Failed to configure ${hostName} hook`), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      }
    });
  });
}

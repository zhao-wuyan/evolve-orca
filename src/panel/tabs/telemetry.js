function renderTelemetryTab(body, d, counts) {
  const lint = d && d.lint;
  const analytics = d && d.analytics;
  const topQ = (analytics && analytics.queries && analytics.queries.top_queries) || [];
  const findings = (lint && lint.findings) || [];
  const telConflicts = (d && Array.isArray(d.conflicts)) ? d.conflicts : [];
  const telLineage = (d && Array.isArray(d.lineage)) ? d.lineage : [];
  const exporters = Array.isArray(state.data.exporters) && state.data.exporters.length
    ? state.data.exporters
    : [{ name: 'json', description: 'JSON IR' }, { name: 'markdown', description: 'Markdown bundle' }];
  const busyExp = state.runningKey === 'export';
  const busyLint = state.runningKey === 'sync-lint';
  const hasTierMetrics = Boolean(lint && lint.summary && typeof lint.summary.episodic_hot === 'number');
  const canConsolidate = isFeatureSupported('memoryConsolidate');
  const busyConsolidate = (state.activity.tasks || []).some(
    (t) => t.status === 'running' && (t.action === 'kb-consolidate' || t.action === 'kb/consolidate'),
  );
  const startConsolidateTask = async ({ dryRun, forceFold }) => {
    const scope = state.telemetryScope === 'global' ? 'global' : 'project';
    const mode = state.consolidateMode || 'auto';
    const label = dryRun ? tr('记忆聚簇整理预演', 'Consolidate Dry-Run') : tr('记忆聚簇整理', 'Consolidate Memories');
    try {
      const res = await window.orca.plugin.request('panel.startAction', {
        action: 'kb-consolidate',
        scope,
        mode,
        dryRun: Boolean(dryRun),
        forceFold: Boolean(forceFold),
      }, { timeoutMs: 15000 });
      if (res && res.taskId) {
        state.activity.watched[res.taskId] = label;
      }
      state.notice = {
        tone: 'ok',
        title: tr(`已启动${label}`, `Started ${label}`),
        detail: tr(
          `模式: ${mode}${dryRun ? ' · 仅预演（不写入）' : ''}${forceFold ? ' · 强制折叠' : ''}，可在右上角「任务」查看进度。`,
          `Mode: ${mode}${dryRun ? ' · dry-run (no writes)' : ''}${forceFold ? ' · force-fold' : ''}. Track progress in Tasks.`,
        ),
      };
      renderBody();
      void loadActivityTasks();
    } catch (err) {
      state.notice = {
        tone: 'err',
        title: tr(`启动${label}失败`, `Failed to start ${label}`),
        detail: err instanceof Error ? err.message : String(err),
      };
      renderBody();
    }
  };
  const labelIndex = (telConflicts.length || telLineage.length) ? buildKnowledgeLabelIndex() : null;
  const renderConflictGroupsHtml = () => {
    if (state.telemetryGraphFilter === 'lineage' || !telConflicts.length) return '';
    const byTarget = new Map();
    for (const c of telConflicts) {
      if (!c || !c.right_id) continue;
      const tid = String(c.right_id);
      let g = byTarget.get(tid);
      if (!g) {
        g = { targetId: tid, rightKind: c.right_kind || '', conflicts: 0, overlaps: 0, items: [] };
        byTarget.set(tid, g);
      }
      const isOverlap = String(c.relation || '').toLowerCase() === 'overlap';
      if (isOverlap) g.overlaps += 1;
      else g.conflicts += 1;
      g.items.push(c);
    }
    const groups = Array.from(byTarget.values()).sort((a, b) => (b.conflicts * 10 + b.overlaps) - (a.conflicts * 10 + a.overlaps));
    if (!groups.length) return '';
    return `<div class="graph-groups">
      ${groups.slice(0, 8).map((g) => {
        const tMeta = resolveKnowledgeNodeMeta(g.targetId, { kind: g.rightKind }, labelIndex);
        return `<details class="graph-group">
          <summary>
            <span class="graph-group-title" title="${escapeHtml(`${tMeta.label} (${g.targetId})`)}">
              <span class="graph-group-title-text">${escapeHtml(tMeta.label)}</span>
            </span>
            <span class="graph-group-aside">
              ${g.conflicts ? `<span class="pill err">${tRel('conflict')} ${g.conflicts}</span>` : ''}
              ${g.overlaps ? `<span class="pill warn">${tRel('overlap')} ${g.overlaps}</span>` : ''}
              <button type="button" class="btn sm ghost" data-lint-target="${escapeHtml(g.targetId)}" data-lint-scope="${escapeHtml(state.telemetryScope || 'local')}" data-stop-summary>${tr('查看', 'Open')}</button>
              <button type="button" class="btn sm" data-jump-triage-conflicts="1" data-stop-summary>${tr('去裁决', 'Resolve')}</button>
            </span>
          </summary>
          <div class="graph-group-list">
            ${g.items.slice(0, 12).map((c) => {
              const isOverlap = String(c.relation || '').toLowerCase() === 'overlap';
              const lMeta = resolveKnowledgeNodeMeta(c.left_id, { kind: c.left_kind, reason: c.reason }, labelIndex);
              return `<div class="graph-group-item">
                <div class="graph-group-item-main">
                  <span class="clamp-2" title="${escapeHtml(c.left_id)}">${escapeHtml(lMeta.label)}</span>
                  ${c.reason ? `<span class="muted" style="font-size:10.5px;">${escapeHtml(shortLabel(c.reason, 90))}</span>` : ''}
                </div>
                <span class="pill ${isOverlap ? 'warn' : 'err'}">${escapeHtml(tRel(isOverlap ? 'overlap' : 'conflict'))}</span>
              </div>`;
            }).join('')}
            ${g.items.length > 12 ? `<div class="muted" style="font-size:10.5px;padding-top:2px;">${tr(`还有 ${g.items.length - 12} 条，点击「去裁决」在待处理中查看全部`, `${g.items.length - 12} more — click Resolve to view all in Inbox`)}</div>` : ''}
          </div>
        </details>`;
      }).join('')}
    </div>`;
  };
  const modDefs = {};
  const addTelSection = (secId, titleHtml, controlsHtml, bodyHtml, tag = 'div', extraAttrs = '') => {
    modDefs[secId] = { id: secId, titleHtml, controlsHtml, bodyHtml, tag, extraAttrs };
  };
  addTelSection(
    'overview',
    tr('健康度可视化', 'Health Overview'),
    lint && lint.summary ? `<span class="pill">P0:${lint.summary.p0} · P1:${lint.summary.p1} · P2:${lint.summary.p2}</span>` : '<span class="pill">SVG</span>',
    `${lint && analytics
      ? renderFreshnessChart(lint.freshness.wiki_avg, lint.freshness.episodic_avg, analytics.queries.total, analytics.queries.zero_hit_total)
      : `<div class="muted">${tr('暂无遥测数据', 'No telemetry data yet')}</div>`}
    ${hasTierMetrics ? renderMemoryTierBar(lint.summary) : ''}`,
  );
  if (canConsolidate) {
    addTelSection(
      'consolidate',
      `${tr('分层记忆聚簇整理', 'Fuzzy Memory Consolidation')} ${helpIcon(tr('将非冲突冷记忆下沉至深层（不删除原文）并合成模糊记忆摘要，支持先预演再执行。', 'Folds non-conflicting cold memories to deep tier without deleting originals and synthesizes fuzzy summary indices.'))}`,
      `<span class="pill">${tScope(state.telemetryScope === 'global' ? 'global' : 'project')}</span>`,
      `<div class="field-row" style="flex-wrap:wrap;justify-content:space-between;gap:6px;">
        <div class="field-row" style="gap:6px;">
          <select id="tel-consolidate-mode" class="select sm" style="width:118px;" aria-label="${tr('整理模式', 'Consolidation mode')}">
            <option value="auto" ${state.consolidateMode === 'auto' ? 'selected' : ''}>${tr('自动 (auto)', 'Auto')}</option>
            <option value="extractive" ${state.consolidateMode === 'extractive' ? 'selected' : ''}>${tr('抽取式 (无LLM)', 'Extractive')}</option>
            <option value="llm" ${state.consolidateMode === 'llm' ? 'selected' : ''}>${tr('LLM 精炼', 'LLM')}</option>
          </select>
          <label style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;white-space:nowrap;" data-tip="${tr('忽略冷却与新鲜度阈值，强制折叠所有符合条件的非冲突记忆。', 'Fold eligible non-conflicting memories regardless of decay threshold.')}">
            <input type="checkbox" id="tel-consolidate-force" ${state.consolidateForceFold ? 'checked' : ''} /> ${tr('强制折叠', 'Force fold')}
          </label>
        </div>
        <div class="field-row" style="gap:4px;">
          <button id="btn-consolidate-dry" class="btn sm" type="button" ${busyConsolidate ? 'disabled' : ''}>${busyConsolidate ? tr('整理中…', 'Running…') : tr('预演整理', 'Dry Run')}</button>
          <button id="btn-consolidate-run" class="btn sm primary" type="button" ${busyConsolidate ? 'disabled' : ''}>${busyConsolidate ? tr('整理中…', 'Running…') : tr('执行聚簇整理', 'Consolidate')}</button>
        </div>
      </div>`,
    );
  }
  addTelSection(
    'queries',
    tr('查询热点', 'Top Queries'),
    `<span class="pill">${topQ.length}</span>`,
    topQ.length ? topQ.slice(0, 8).map((q) => `<div class="row-item">
      <div class="row-main">
        <div class="row-body"><span class="row-title mono">${escapeHtml(q.query)}</span></div>
        <div class="row-aside"><span class="pill">${q.count} ${tr('命中', 'hits')} · ${q.zero_hits} ${tr('空命中', 'miss')}</span></div>
      </div>
    </div>`).join('') : `<div class="muted">${tr('暂无检索记录', 'No query telemetry yet')}</div>`,
  );
  addTelSection(
    'lint',
    tr('健康告警 Lint', 'Lint Findings'),
    `<span class="pill">${findings.length}</span>`,
    findings.length ? findings.slice(0, 12).map((f) => {
      const targets = Array.isArray(f.targets) ? f.targets : [];
      return `<div class="row-item">
        <div class="row-main">
          <div class="row-body">
            <div class="row-title">${escapeHtml(f.message || f.evidence || targets.join(', '))}</div>
            <div class="mono muted">${escapeHtml(tLintCat(f.category))}${tLintCat(f.category) !== f.category ? ` · ${escapeHtml(f.category)}` : ''}</div>
          </div>
          <div class="row-aside">
            <span class="pill ${f.severity === 'P0' ? 'err' : 'warn'}">${escapeHtml(f.severity)}</span>
          </div>
        </div>
        ${f.category === 'consolidation_candidate' && canConsolidate ? `<div class="chip-bar" style="margin-top:4px;">
          <button type="button" class="btn sm" data-lint-consolidate="dry" ${busyConsolidate ? 'disabled' : ''}>${tr('预演整理', 'Preview Consolidate')}</button>
          <button type="button" class="btn sm primary" data-lint-consolidate="run" ${busyConsolidate ? 'disabled' : ''}>${tr('立即聚簇整理', 'Consolidate Now')}</button>
        </div>` : ''}
        ${targets.length ? `<div class="chip-bar" style="margin-top:3px;">
          ${targets.map((tid) => `<button type="button" class="link-chip" data-lint-target="${escapeHtml(tid)}" data-lint-scope="${escapeHtml(f.scope || 'project')}">${tr('查看', 'Open')} ${escapeHtml(String(tid).slice(0, 26))}</button>`).join('')}
        </div>` : ''}
      </div>`;
    }).join('') : `<div class="muted">${tr('无异常告警', 'No lint issues')}</div>`,
  );
  if (telConflicts.length || telLineage.length) {
    addTelSection(
      'graph',
      `${tr('知识血缘与冲突图谱', 'Lineage & Conflicts Graph')} ${helpIcon(tr('将知识演化的取代/合并/晋升血缘边与冲突边绘成拓扑图，点击任意节点直达该知识详情。', 'Interactive graph of knowledge lineage and conflict edges. Click any node to inspect.'))}`,
      `<span class="pill">${telLineage.length} ${tr('血缘', 'edges')} · ${telConflicts.length} ${tr('冲突', 'conflicts')}</span>`,
      `<div class="chip-bar">
        ${[
          { id: 'all', label: tr('全部关系', 'All') },
          { id: 'lineage', label: `${tr('血缘边', 'Lineage')} (${telLineage.length})` },
          { id: 'conflicts', label: `${tr('冲突边', 'Conflicts')} (${telConflicts.length})` },
        ].map((m) => `<button type="button" class="chip ${state.telemetryGraphFilter === m.id ? 'active' : ''}" data-tel-graph-filter="${m.id}">${m.label}</button>`).join('')}
      </div>
      ${renderKnowledgeLineageSvg(telLineage, telConflicts, state.telemetryGraphFilter) || `<div class="muted">${tr('当前过滤下暂无可绘制的节点关系边', 'No graph edges under current filter')}</div>`}
      ${renderConflictGroupsHtml()}
      ${state.telemetryGraphFilter !== 'conflicts' && telLineage.length ? `<details class="graph-group">
        <summary>
          <span class="graph-group-title"><span class="graph-group-title-text">${tr('血缘边明细', 'Lineage Edges')}</span></span>
          <span class="graph-group-aside"><span class="pill">${telLineage.length}</span></span>
        </summary>
        <div class="graph-group-list">
          ${telLineage.slice(0, 12).map((edge) => {
            const fromMeta = resolveKnowledgeNodeMeta(edge.from_id, {}, labelIndex);
            const toMeta = resolveKnowledgeNodeMeta(edge.to_id, {}, labelIndex);
            return `<div class="graph-group-item">
              <div class="chip-bar" style="flex:1;min-width:0;">
                <button type="button" class="link-chip" data-lint-target="${escapeHtml(edge.from_id)}" data-lint-scope="${escapeHtml(state.telemetryScope)}" title="${escapeHtml(edge.from_id)}">${escapeHtml(shortLabel(fromMeta.label, 24))}</button>
                <span class="pill">${escapeHtml(tRel(edge.relation))}</span>
                <button type="button" class="link-chip" data-lint-target="${escapeHtml(edge.to_id)}" data-lint-scope="${escapeHtml(state.telemetryScope)}" title="${escapeHtml(edge.to_id)}">${escapeHtml(shortLabel(toMeta.label, 24))}</button>
              </div>
            </div>`;
          }).join('')}
        </div>
      </details>` : ''}`,
    );
  }
  addTelSection(
    'export',
    tr('知识导出', 'Knowledge Export'),
    `<span class="pill">${exporters.length} ${tr('适配器', 'adapters')}</span>`,
    `<div class="field-row">
      <select class="select" name="target" style="flex:1;">
        ${exporters.map((ex) => `<option value="${escapeHtml(ex.name)}">${escapeHtml(ex.name)}${ex.description ? ` — ${escapeHtml(ex.description)}` : ''}</option>`).join('')}
      </select>
      <select class="select" name="scope" style="width:94px;">
        <option value="project" ${state.telemetryScope === 'project' ? 'selected' : ''}>${tScope('project')}</option>
        <option value="local" ${state.telemetryScope === 'local' ? 'selected' : ''}>${tScope('local')}</option>
        <option value="global" ${state.telemetryScope === 'global' ? 'selected' : ''}>${tScope('global')}</option>
      </select>
      <select class="select" name="kind" style="width:94px;">
        <option value="">${tr('全部类型', 'All kinds')}</option>
        <option value="constraint">${tKind('constraint')}</option>
        <option value="reference">${tKind('reference')}</option>
        <option value="episodic">${tKind('episodic')}</option>
      </select>
    </div>
    <div class="field-row">
      <input class="input" name="out" placeholder="${tr('可选导出路径（留空则仅返回预览）', 'Optional output path (leave blank for preview)')}" />
    </div>
    <div class="field-row" style="justify-content:space-between;">
      <div class="field-row">
        <label style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;white-space:nowrap;">
          <input type="checkbox" name="dryRun" checked /> ${tr('仅预演', 'Dry Run')}
        </label>
        <label style="display:inline-flex;align-items:center;gap:4px;font-size:11.5px;white-space:nowrap;">
          <input type="checkbox" name="includeDeprecated" /> ${tr('含已退役', 'Include deprecated')}
        </label>
      </div>
      <button class="btn primary sm" type="submit" ${busyExp ? 'disabled' : ''}>${busyExp ? tr('导出中…', 'Exporting…') : tr('执行导出', 'Export')}</button>
    </div>
    ${state.exportResult ? `<pre class="code-preview" style="max-height:180px;">${escapeHtml(JSON.stringify(state.exportResult, null, 2).slice(0, 4000))}</pre>` : ''}`,
    'form',
    'id="export-form"',
  );
  const { visibleIds: visibleSectionIds, html: sectionsHtml } = renderReorderableModules(modDefs, state.telemetryLayout, {
    modAttr: 'tel-sec',
    toggleAttr: 'tel-toggle-sec',
    moveAttr: 'tel-move',
    dirAttr: 'tel-dir',
  });
  const allVisibleCollapsed = visibleSectionIds.length > 0
    && visibleSectionIds.every((id) => Boolean(state.telemetryLayout.collapsed && state.telemetryLayout.collapsed[id]));
  body.innerHTML = `
    ${renderNoticeBanner()}
    <div class="toolbar-row">
      <div class="field-row">
        <select id="tel-scope-select" class="select sm" style="width:94px;" aria-label="${tr('作用域', 'Scope')}">
          <option value="local" ${state.telemetryScope === 'local' ? 'selected' : ''}>${tScope('local')}</option>
          <option value="project" ${state.telemetryScope === 'project' ? 'selected' : ''}>${tScope('project')}</option>
          <option value="global" ${state.telemetryScope === 'global' ? 'selected' : ''}>${tScope('global')}</option>
        </select>
        <select id="tel-since-select" class="select sm" style="width:94px;" aria-label="${tr('时间范围', 'Time range')}">
          <option value="" ${!state.telemetrySince ? 'selected' : ''}>${tr('全部时间', 'All time')}</option>
          <option value="7d" ${state.telemetrySince === '7d' ? 'selected' : ''}>${tr('近 7 天', 'Last 7d')}</option>
          <option value="30d" ${state.telemetrySince === '30d' ? 'selected' : ''}>${tr('近 30 天', 'Last 30d')}</option>
        </select>
      </div>
      <div class="field-row">
        ${visibleSectionIds.length >= 2 ? `<button class="btn sm ghost" type="button" id="btn-tel-toggle-all" data-tip="${allVisibleCollapsed ? tr('展开当前显示的所有卡片模块', 'Expand all visible cards') : tr('收起当前显示的所有卡片模块，方便浏览下方内容', 'Collapse all visible cards')}">${allVisibleCollapsed ? tr('全部展开', 'Expand All') : tr('全部收起', 'Collapse All')}</button>` : ''}
        <button id="btn-sync-lint" class="btn sm primary" type="button" ${busyLint ? 'disabled' : ''}>${busyLint ? tr('同步中…', 'Syncing…') : tr('运行体检并同步冲突', 'Run Lint & Sync')}</button>
      </div>
    </div>
    ${sectionsHtml}`;

  bindNoticeClose();
  bindReorderableModules(body, visibleSectionIds, state.telemetryLayout, {
    modAttr: 'tel-sec',
    toggleAttr: 'tel-toggle-sec',
    moveAttr: 'tel-move',
    dirAttr: 'tel-dir',
    storageKey: 'telemetryLayout',
    toggleAllBtnId: 'btn-tel-toggle-all',
  });
  $('tel-scope-select').addEventListener('change', (e) => {
    state.telemetryScope = e.target.value;
    void loadActiveTab();
  });
  $('tel-since-select').addEventListener('change', (e) => {
    state.telemetrySince = e.target.value;
    void loadActiveTab();
  });
  $('btn-sync-lint').addEventListener('click', async () => {
    state.runningKey = 'sync-lint';
    state.notice = null;
    renderBody();
    try {
      const sinceIso = state.telemetrySince === '7d'
        ? new Date(Date.now() - 7 * 86400_000).toISOString()
        : state.telemetrySince === '30d'
        ? new Date(Date.now() - 30 * 86400_000).toISOString()
        : undefined;
      const res = await api('GET', '/api/v1/telemetry', {
        query: {
          scope: state.telemetryScope,
          ...(sinceIso ? { since: sinceIso } : {}),
          syncLint: true,
        },
      });
      state.data.telemetry = res;
      state.notice = { tone: 'ok', title: tr('健康检查与冲突同步完成', 'Lint & conflict sync complete'), detail: tr(`发现 ${(res && res.lint && res.lint.findings ? res.lint.findings.length : 0)} 条诊断`, `${(res && res.lint && res.lint.findings ? res.lint.findings.length : 0)} finding(s)`) };
      await refreshAll();
    } catch (err) {
      state.notice = { tone: 'err', title: tr('运行检查失败', 'Lint failed'), detail: err instanceof Error ? err.message : String(err) };
      renderBody();
    } finally {
      state.runningKey = null;
    }
  });
  body.querySelectorAll('[data-tel-graph-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.telemetryGraphFilter = btn.dataset.telGraphFilter || 'all';
      renderBody();
    });
  });
  body.querySelectorAll('[data-lint-target]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      if (btn.hasAttribute('data-stop-summary')) {
        e.preventDefault();
        e.stopPropagation();
      }
      void openKbItem({ id: btn.dataset.lintTarget, scope: btn.dataset.lintScope || 'project' });
    });
  });
  body.querySelectorAll('[data-jump-triage-conflicts]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      if (btn.hasAttribute('data-stop-summary')) {
        e.preventDefault();
        e.stopPropagation();
      }
      state.tab = 'triage';
      state.triageFilter = 'conflicts';
      renderTabs();
      void loadActiveTab();
    });
  });
  const consModeSel = $('tel-consolidate-mode');
  if (consModeSel) {
    consModeSel.addEventListener('change', (e) => {
      state.consolidateMode = e.target.value || 'auto';
    });
  }
  const consForceCb = $('tel-consolidate-force');
  if (consForceCb) {
    consForceCb.addEventListener('change', (e) => {
      state.consolidateForceFold = Boolean(e.target.checked);
    });
  }
  const consDryBtn = $('btn-consolidate-dry');
  if (consDryBtn) {
    consDryBtn.addEventListener('click', () => {
      void startConsolidateTask({ dryRun: true, forceFold: state.consolidateForceFold });
    });
  }
  const consRunBtn = $('btn-consolidate-run');
  if (consRunBtn) {
    consRunBtn.addEventListener('click', () => {
      void startConsolidateTask({ dryRun: false, forceFold: state.consolidateForceFold });
    });
  }
  body.querySelectorAll('[data-lint-consolidate]').forEach((btn) => {
    btn.addEventListener('click', () => {
      void startConsolidateTask({ dryRun: btn.dataset.lintConsolidate === 'dry', forceFold: false });
    });
  });
  const expForm = $('export-form');
  if (expForm) {
    expForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(expForm);
      const target = String(fd.get('target') || 'json');
      const scope = String(fd.get('scope') || 'project');
      const kind = String(fd.get('kind') || '').trim();
      const outPath = String(fd.get('out') || '').trim();
      const dryRun = fd.get('dryRun') !== null;
      const includeDeprecated = fd.get('includeDeprecated') !== null;
      state.runningKey = 'export';
      state.notice = null;
      renderBody();
      try {
        const res = await api('POST', '/api/v1/export', {
          body: {
            target,
            scope,
            ...(kind ? { kind } : {}),
            dryRun,
            includeDeprecated,
            ...(outPath ? { out: outPath } : {}),
          },
        });
        state.exportResult = res;
        state.notice = { tone: 'ok', title: tr(`导出完成 (${target}${dryRun ? ' · 演练' : ''})`, `Export complete (${target}${dryRun ? ' · dry-run' : ''})`), detail: outPath || tr('结果已展示在下方预览', 'Preview shown below') };
      } catch (err) {
        state.notice = { tone: 'err', title: tr('导出失败', 'Export failed'), detail: err instanceof Error ? err.message : String(err) };
      } finally {
        state.runningKey = null;
        renderBody();
      }
    });
  }
  return;
}

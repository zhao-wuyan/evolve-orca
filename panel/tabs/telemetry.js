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
      <button id="btn-sync-lint" class="btn sm primary" type="button" ${busyLint ? 'disabled' : ''}>${busyLint ? tr('同步中…', 'Syncing…') : tr('运行体检并同步冲突', 'Run Lint & Sync')}</button>
    </div>
    <div class="card">
      <div class="card-head">
        <span class="card-title">${tr('健康度可视化', 'Health Overview')}</span>
        ${lint && lint.summary ? `<span class="pill">P0:${lint.summary.p0} · P1:${lint.summary.p1} · P2:${lint.summary.p2}</span>` : '<span class="pill">SVG</span>'}
      </div>
      ${lint && analytics
        ? renderFreshnessChart(lint.freshness.wiki_avg, lint.freshness.episodic_avg, analytics.queries.total, analytics.queries.zero_hit_total)
        : `<div class="muted">${tr('暂无遥测数据', 'No telemetry data yet')}</div>`}
    </div>
    <div class="card">
      <div class="card-head"><span class="card-title">${tr('查询热点', 'Top Queries')}</span><span class="pill">${topQ.length}</span></div>
      ${topQ.length ? topQ.slice(0, 8).map((q) => `<div class="row-item">
        <div class="row-main">
          <div class="row-body"><span class="row-title mono">${escapeHtml(q.query)}</span></div>
          <div class="row-aside"><span class="pill">${q.count} ${tr('命中', 'hits')} · ${q.zero_hits} ${tr('空命中', 'miss')}</span></div>
        </div>
      </div>`).join('') : `<div class="muted">${tr('暂无检索记录', 'No query telemetry yet')}</div>`}
    </div>
    <div class="card">
      <div class="card-head"><span class="card-title">${tr('健康告警 Lint', 'Lint Findings')}</span><span class="pill">${findings.length}</span></div>
      ${findings.length ? findings.slice(0, 12).map((f) => {
        const targets = Array.isArray(f.targets) ? f.targets : [];
        return `<div class="row-item">
          <div class="row-main">
            <div class="row-body">
              <div class="row-title">${escapeHtml(f.message || targets.join(', '))}</div>
              <div class="mono muted">${escapeHtml(f.category)}</div>
            </div>
            <div class="row-aside">
              <span class="pill ${f.severity === 'P0' ? 'err' : 'warn'}">${escapeHtml(f.severity)}</span>
            </div>
          </div>
          ${targets.length ? `<div class="chip-bar" style="margin-top:3px;">
            ${targets.map((tid) => `<button type="button" class="link-chip" data-lint-target="${escapeHtml(tid)}" data-lint-scope="${escapeHtml(f.scope || 'project')}">${tr('查看', 'Open')} ${escapeHtml(String(tid).slice(0, 26))}</button>`).join('')}
          </div>` : ''}
        </div>`;
      }).join('') : `<div class="muted">${tr('无异常告警', 'No lint issues')}</div>`}
    </div>
    ${(telConflicts.length || telLineage.length) ? `<div class="card">
      <div class="card-head">
        <span class="card-title">${tr('知识血缘与冲突图谱', 'Lineage & Conflicts Graph')} ${helpIcon(tr('将知识演化的取代/合并/晋升血缘边与冲突边绘成拓扑图，点击任意节点直达该知识详情。', 'Interactive graph of knowledge lineage and conflict edges. Click any node to inspect.'))}</span>
        <span class="pill">${telLineage.length} ${tr('血缘', 'edges')} · ${telConflicts.length} ${tr('冲突', 'conflicts')}</span>
      </div>
      <div class="chip-bar">
        ${[
          { id: 'all', label: tr('全部关系', 'All') },
          { id: 'lineage', label: `${tr('血缘边', 'Lineage')} (${telLineage.length})` },
          { id: 'conflicts', label: `${tr('冲突边', 'Conflicts')} (${telConflicts.length})` },
        ].map((m) => `<button type="button" class="chip ${state.telemetryGraphFilter === m.id ? 'active' : ''}" data-tel-graph-filter="${m.id}">${m.label}</button>`).join('')}
      </div>
      ${renderKnowledgeLineageSvg(telLineage, telConflicts, state.telemetryGraphFilter) || `<div class="muted">${tr('当前过滤下暂无可绘制的节点关系边', 'No graph edges under current filter')}</div>`}
      ${telLineage.length ? `<details>
        <summary class="muted" style="cursor:pointer;font-size:11px;">${tr('展开血缘边明细', 'Show lineage edge list')} (${telLineage.length})</summary>
        ${telLineage.slice(0, 12).map((edge) => `<div class="row-item">
          <div class="chip-bar">
            <button type="button" class="link-chip" data-lint-target="${escapeHtml(edge.from_id)}" data-lint-scope="${escapeHtml(state.telemetryScope)}">${escapeHtml(shortLabel(edge.from_id, 22))}</button>
            <span class="pill">${escapeHtml(tRel(edge.relation))}</span>
            <button type="button" class="link-chip" data-lint-target="${escapeHtml(edge.to_id)}" data-lint-scope="${escapeHtml(state.telemetryScope)}">${escapeHtml(shortLabel(edge.to_id, 22))}</button>
          </div>
        </div>`).join('')}
      </details>` : ''}
    </div>` : ''}
    <form id="export-form" class="card">
      <div class="card-head"><span class="card-title">${tr('知识导出', 'Knowledge Export')}</span><span class="pill">${exporters.length} ${tr('适配器', 'adapters')}</span></div>
      <div class="field-row">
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
      ${state.exportResult ? `<pre class="code-preview" style="max-height:180px;">${escapeHtml(JSON.stringify(state.exportResult, null, 2).slice(0, 4000))}</pre>` : ''}
    </form>`;

  bindNoticeClose();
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
    btn.addEventListener('click', () => {
      void openKbItem({ id: btn.dataset.lintTarget, scope: btn.dataset.lintScope || 'project' });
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

function isTelemetryConflictUnresolved(c) {
  const st = String((c && c.status) || '').toLowerCase();
  return !st || st === 'open' || st === 'contested';
}

function extractTelemetryCurateSignals(telData) {
  const d = telData && typeof telData === 'object' ? telData : {};
  const lint = d.lint || null;
  const analytics = d.analytics || null;
  const topQ = (analytics && analytics.queries && Array.isArray(analytics.queries.top_queries)) ? analytics.queries.top_queries : [];
  const zeroHitQueries = topQ.filter((q) => (q.zero_hits || 0) > 0);
  const truncatedQueries = (analytics && analytics.queries && Array.isArray(analytics.queries.truncated_queries)) ? analytics.queries.truncated_queries : [];
  const promotionCandidates = (analytics && analytics.items && Array.isArray(analytics.items.promotion_candidates)) ? analytics.items.promotion_candidates : [];
  const highHitLowRead = (analytics && analytics.items && Array.isArray(analytics.items.high_hit_low_read)) ? analytics.items.high_hit_low_read : [];
  const findings = (lint && Array.isArray(lint.findings)) ? lint.findings : [];
  const rawTelConflicts = Array.isArray(d.conflicts) ? d.conflicts : [];
  const openTelConflicts = rawTelConflicts.filter(isTelemetryConflictUnresolved);
  return {
    lint,
    analytics,
    topQ,
    zeroHitQueries,
    truncatedQueries,
    promotionCandidates,
    highHitLowRead,
    findings,
    rawTelConflicts,
    openTelConflicts,
  };
}

function buildTelemetryCompositePrompt(selectedIds, ctx) {
  const ids = Array.isArray(selectedIds) ? selectedIds : [];
  if (!ids.length) return { prompt: '', scopeLabel: '' };
  const has = (id) => ids.includes(id);
  const findings = Array.isArray(ctx && ctx.findings) ? ctx.findings : [];
  const zeroHitQueries = Array.isArray(ctx && ctx.zeroHitQueries) ? ctx.zeroHitQueries : [];
  const promotionCandidates = Array.isArray(ctx && ctx.promotionCandidates) ? ctx.promotionCandidates : [];
  const highHitLowRead = Array.isArray(ctx && ctx.highHitLowRead) ? ctx.highHitLowRead : [];
  const truncatedQueries = Array.isArray(ctx && ctx.truncatedQueries) ? ctx.truncatedQueries : [];
  const openTelConflicts = Array.isArray(ctx && ctx.openTelConflicts) ? ctx.openTelConflicts : [];
  const lint = ctx && ctx.lint;
  const telScopeLabel = (ctx && ctx.telScopeLabel) || tScope(state.telemetryScope || 'local');
  const telSinceLabel = (ctx && ctx.telSinceLabel) || formatTelemetrySinceLabel(state.telemetrySince);
  const summaryLine = lint && lint.summary
    ? `P0:${lint.summary.p0 ?? 0}, P1:${lint.summary.p1 ?? 0}, P2:${lint.summary.p2 ?? 0}`
    : 'no summary';
  const findingLines = findings.slice(0, 14).map((f) => {
    const tgts = Array.isArray(f.targets) && f.targets.length ? ` -> ${f.targets.slice(0, 3).join(', ')}` : '';
    return `- [${f.severity || 'P2'}/${f.category || 'lint'}] ${shortLabel(String(f.message || f.evidence || '').replace(/\s+/g, ' '), 90)}${tgts}`;
  });
  const zeroLines = zeroHitQueries.slice(0, 8).map((q) => `- "${q.query}" (${q.count} hits, ${q.zero_hits} zero-hits)`);
  const promoLines = promotionCandidates.slice(0, 10).map((item) => {
    const id = String(item.id || item.item_id || '').slice(0, 16);
    const title = shortLabel(String(item.title || item.snippet || item.content || id).replace(/\s+/g, ' '), 84);
    const reads = item.read_count ?? item.reads ?? 0;
    const hits = item.search_hits ?? item.hits ?? 0;
    return `- ${id} (reads=${reads}, hits=${hits}) ${title}`;
  });
  const lowReadLines = highHitLowRead.slice(0, 6).map((item) => {
    const id = String(item.id || item.item_id || '').slice(0, 24);
    const title = shortLabel(String(item.title || item.snippet || id).replace(/\s+/g, ' '), 72);
    return `- ${id} (hits=${item.search_hits ?? item.hits ?? 0}, reads=${item.read_count ?? item.reads ?? 0}) ${title}`;
  });
  const truncLines = truncatedQueries.slice(0, 6).map((q) => `- "${q.query}" (truncated=${q.truncated ?? q.count ?? 1})`);

  if (ids.length === 1 && has('lint')) {
    const scopeLabel = tr(`${findings.length} 条 Lint 告警（${telScopeLabel}）`, `${findings.length} lint finding(s) (${telScopeLabel})`);
    const prompt = state.lang === 'en'
      ? [
          `Use ew-knowledge-curate and ew-knowledge to fix ${findings.length} knowledge Lint finding(s) (${summaryLine}, scope=${state.telemetryScope || 'local'}).`,
          '',
          'Lint findings:',
          ...findingLines,
          findings.length > findingLines.length ? `- (+${findings.length - findingLines.length} more; run \`evolve kb lint\`)` : '',
          '',
          'Steps:',
          '1. Inspect each finding target (`evolve kb get <id> --resolved`) prioritizing P0 -> P1 -> P2.',
          '2. Prepare minimal fixes (Wiki updates via `evolve kb propose`, never direct edits to `wiki/entries/`; stale/broken anchor updates; conflict or consolidation actions).',
          `3. ${workspaceScratchGuardrail()}`,
          '4. Present the fix plan for my approval before applying changes.',
        ].filter(Boolean).join('\n')
      : [
          `请按 ew-knowledge-curate 与 ew-knowledge 技能修复当前工作区的 ${findings.length} 条健康告警 Lint（${summaryLine}，作用域：${telScopeLabel}）。`,
          '',
          'Lint 告警摘要：',
          ...findingLines,
          findings.length > findingLines.length ? `- （另有 ${findings.length - findingLines.length} 条，可运行 \`evolve kb lint\` 查看全集）` : '',
          '',
          '请按以下步骤执行：',
          '1. 按 P0 → P1 → P2 优先级读取相关条目原文（`evolve kb get <id> --resolved`）并对照代码核实；',
          '2. 整理最小修复方案（涉及 Wiki 改动一律通过 `evolve kb propose`，严禁直接修改 `wiki/entries/`；失效锚点/过时内容更新或退役）；',
          `3. ${workspaceScratchGuardrail()}`,
          '4. 先给我输出修复清单，等我确认后再执行应用。',
        ].filter(Boolean).join('\n');
    return { prompt, scopeLabel };
  }

  const parts = [];
  const blocks = [];
  const steps = [];
  if (has('lint')) {
    parts.push(tr(`${findings.length} 条 Lint 告警`, `${findings.length} lint`));
    blocks.push(
      state.lang === 'en'
        ? [findings.length ? `Lint findings (${summaryLine}):` : 'No Lint findings currently reported.', ...findingLines].join('\n')
        : [findings.length ? `主要 Lint 告警（${summaryLine}）：` : '当前无 Lint 告警。', ...findingLines].join('\n'),
    );
    steps.push(
      state.lang === 'en'
        ? 'Inspect Lint findings in P0 -> P1 -> P2 order (`evolve kb lint`, `evolve kb get <id> --resolved`) and prepare minimal fixes.'
        : '按 P0 → P1 → P2 优先级核查 Lint 告警（`evolve kb lint`、`evolve kb get <id> --resolved`），准备最小修复方案；',
    );
  }
  if (has('zero_hits')) {
    parts.push(tr(`${zeroHitQueries.length} 零命中热点`, `${zeroHitQueries.length} zero-hit`));
    blocks.push(
      state.lang === 'en'
        ? [zeroLines.length ? 'Zero-hit query hotspots:' : 'No zero-hit query hotspots.', ...zeroLines].join('\n')
        : [zeroLines.length ? '零命中查询热点：' : '当前无零命中查询热点。', ...zeroLines].join('\n'),
    );
    steps.push(
      state.lang === 'en'
        ? 'Review repeated zero-hit queries (`evolve kb analytics`) and propose missing Wiki references or alias keywords via `evolve kb propose`.'
        : '针对高频零命中查询词（`evolve kb analytics`），补齐缺失的 Wiki 入口或检索关键词（通过 `evolve kb propose`）；',
    );
  }
  if (has('promotions')) {
    parts.push(tr(`${promotionCandidates.length} 条待晋升记忆`, `${promotionCandidates.length} promotion candidate(s)`));
    blocks.push(
      state.lang === 'en'
        ? [
            promotionCandidates.length ? 'Promotion candidates from `kb analytics` (`promotion_candidates`):' : 'No promotion candidates currently reported.',
            ...promoLines,
            promotionCandidates.length > promoLines.length ? `- (+${promotionCandidates.length - promoLines.length} more; run \`evolve kb analytics --format compact\`)` : '',
          ].filter(Boolean).join('\n')
        : [
            promotionCandidates.length ? '待晋升高频记忆（来自 `kb analytics` 的 `promotion_candidates`）：' : '当前无待晋升记忆候选。',
            ...promoLines,
            promotionCandidates.length > promoLines.length ? `- （另有 ${promotionCandidates.length - promoLines.length} 条，可运行 \`evolve kb analytics --format compact\` 查看）` : '',
          ].filter(Boolean).join('\n'),
    );
    steps.push(
      state.lang === 'en'
        ? 'Inspect `promotion_candidates` with `evolve kb get <id>` and `evolve kb sources <id>`; for verified durable lessons, stage Wiki updates via `evolve kb propose` with `promoted_from: ["memory:<id>"]` (prefer folding into existing cohesive Wiki entries over fragmenting into extra pages; never invent rules just to pad counts);'
        : '用 `evolve kb get <id>` 与 `evolve kb sources <id>` 核对 `promotion_candidates` 原文与证据，对值得长期固化的结论通过 `evolve kb propose` 附 `promoted_from: ["memory:<id>"]` 合并进现有 Wiki 或新建条目（禁止为凑数量硬拆条目）；',
    );
  }
  if (has('freshness')) {
    parts.push(tr('遥测信号与冷记忆巡检', 'Signals & consolidation'));
    if (lowReadLines.length) {
      blocks.push(
        state.lang === 'en'
          ? ['High-hit low-read entries (`high_hit_low_read`):', ...lowReadLines].join('\n')
          : ['高命中低阅读条目（`high_hit_low_read`）：', ...lowReadLines].join('\n'),
      );
    }
    if (truncLines.length) {
      blocks.push(
        state.lang === 'en'
          ? ['Truncated constraint queries (`truncated_queries`):', ...truncLines].join('\n')
          : ['高截断约束查询（`truncated_queries`）：', ...truncLines].join('\n'),
      );
    }
    steps.push(
      state.lang === 'en'
        ? 'Audit `high_hit_low_read`, `truncated_queries`, `evolve kb lineage`, and non-conflicting cold memory folding via `evolve kb consolidate --mode auto --dry-run` (fold cold memories into `deep`/`fuzzy` without deleting originals; only supersede/retire conflicting or invalidated records);'
        : '结合 `evolve kb analytics` 与 `evolve kb lineage` 巡检高命中低阅读（`high_hit_low_read`）、约束截断查询（`truncated_queries`）及冷记忆聚合候选（先运行 `evolve kb consolidate --mode auto --dry-run` 预演，非冲突冷记忆折叠不删除，仅对冲突/证伪记录做替换退役）；',
    );
  }
  if (has('conflicts')) {
    parts.push(tr(`${openTelConflicts.length} 条未决冲突`, `${openTelConflicts.length} open conflict(s)`));
    steps.push(
      state.lang === 'en'
        ? `Triage ${openTelConflicts.length} open conflict(s) (\`evolve kb conflicts --status unresolved\`) and fold incremental points into minimal proposals.`
        : `联动排查 ${openTelConflicts.length} 条未决冲突（\`evolve kb conflicts --status unresolved\`），将增量要点并入提案并清理纯重叠；`,
    );
  }

  const scopeLabel = `${telScopeLabel} · ${telSinceLabel}（${parts.join(' · ')}）`;
  const prompt = state.lang === 'en'
    ? [
        `Use ew-knowledge-curate (and ew-knowledge where Wiki updates apply) to run a health curation pass (scope=${state.telemetryScope || 'local'}, range=${telSinceLabel}; ${parts.join(', ')}).`,
        '',
        ...blocks,
        '',
        'Steps:',
        ...steps.map((s, idx) => `${idx + 1}. ${s}`),
        `${steps.length + 1}. ${workspaceScratchGuardrail()}`,
        `${steps.length + 2}. Present a prioritized action plan and wait for my explicit confirmation before mutating Wiki (\`evolve kb propose\` -> \`apply\`, never edit \`wiki/entries/\` directly) or KB records.`,
      ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === '')).join('\n')
    : [
        `请按 ew-knowledge-curate（涉及 Wiki 更新时遵循 ew-knowledge）对当前知识库做一次健康整理（作用域：${telScopeLabel}，时间范围：${telSinceLabel}；范围：${parts.join('、')}）。`,
        '',
        ...blocks,
        '',
        '请按以下步骤执行：',
        ...steps.map((s, idx) => `${idx + 1}. ${s}`),
        `${steps.length + 1}. ${workspaceScratchGuardrail()}`,
        `${steps.length + 2}. 先输出按优先级排序的整理方案，等我确认后再执行写入与应用（Wiki 改动一律走 \`evolve kb propose\` → \`apply\`，严禁直接修改 \`wiki/entries/\`）。`,
      ].filter((line, idx, arr) => !(line === '' && arr[idx - 1] === '')).join('\n');

  return { prompt, scopeLabel };
}

function openTelemetryCurateLaunchModal(telData, preset) {
  const d = telData || (state.data && state.data.telemetry) || {};
  const {
    lint,
    zeroHitQueries,
    truncatedQueries,
    promotionCandidates,
    highHitLowRead,
    findings,
    openTelConflicts,
  } = extractTelemetryCurateSignals(d);
  const telScopeLabel = tScope(state.telemetryScope || 'local');
  const telSinceLabel = formatTelemetrySinceLabel(state.telemetrySince);

  const options = [];
  if (findings.length) {
    options.push({
      id: 'lint',
      label: tr('Lint 告警', 'Lint Findings'),
      count: findings.length,
      badgeTone: lint && lint.summary && lint.summary.p0 > 0 ? 'err' : 'warn',
      skills: ['ew-knowledge-curate', 'ew-knowledge'],
      desc: tr('按 P0/P1/P2 优先级核查并修复失效锚点、过期规则与告警', 'Fix P0/P1/P2 lint findings and broken anchors'),
    });
  }
  if (zeroHitQueries.length) {
    options.push({
      id: 'zero_hits',
      label: tr('零命中热点', 'Zero-Hit Queries'),
      count: zeroHitQueries.length,
      badgeTone: 'warn',
      skill: 'ew-knowledge-curate',
      desc: tr('为高频零命中检索词补齐 Wiki 参考或别名入口', 'Fill missing Wiki coverage for repeated zero-hit queries'),
    });
  }
  if (promotionCandidates.length) {
    options.push({
      id: 'promotions',
      label: tr('待晋升记忆', 'Promotion Candidates'),
      count: promotionCandidates.length,
      badgeTone: 'warn',
      skills: ['ew-knowledge-curate', 'ew-knowledge'],
      desc: tr('核对 kb analytics 识别的高频记忆，决定是否通过 promoted_from 合并或晋升到 Wiki', 'Review high-use episodic memories from kb analytics for promoted_from Wiki promotion or merge'),
    });
  }
  const signalAuditCount = highHitLowRead.length + truncatedQueries.length;
  options.push({
    id: 'freshness',
    label: tr('遥测信号与冷记忆巡检', 'Signals & Consolidation'),
    ...(signalAuditCount > 0 ? { count: signalAuditCount, badgeTone: 'warn' } : {}),
    skill: 'ew-knowledge-curate',
    desc: tr('检查高命中低阅读、约束截断、血缘及非冲突冷记忆聚簇折叠机会', 'Audit high-hit low-read, truncated queries, lineage, and cold-memory consolidation'),
  });
  if (openTelConflicts.length) {
    options.push({
      id: 'conflicts',
      label: tr('未决冲突联动', 'Open Conflicts'),
      count: openTelConflicts.length,
      badgeTone: 'warn',
      skill: 'ew-knowledge-curate',
      desc: tr('同步处理健康图谱中挂起的未决知识冲突', 'Include unresolved conflicts shown in telemetry graph'),
    });
  }

  const defaultSelected = new Set();
  if (preset === 'lint' && findings.length) {
    defaultSelected.add('lint');
  } else {
    if (findings.length) defaultSelected.add('lint');
    if (zeroHitQueries.length) defaultSelected.add('zero_hits');
    if (promotionCandidates.length) defaultSelected.add('promotions');
    defaultSelected.add('freshness');
  }

  const ctx = {
    findings,
    zeroHitQueries,
    promotionCandidates,
    highHitLowRead,
    truncatedQueries,
    openTelConflicts,
    lint,
    telScopeLabel,
    telSinceLabel,
  };
  openLaunchAgentModal({
    title: preset === 'lint'
      ? tr('Agent 修复健康告警 Lint', 'Fix Lint Findings w/ Agent')
      : tr('Agent 健康度巡检整理', 'Health Curation w/ Agent'),
    scopeOptions: options.map((o) => ({ ...o, selected: defaultSelected.has(o.id) })),
    promptBuilder: (selectedIds) => buildTelemetryCompositePrompt(selectedIds, ctx),
  });
}

function renderTelemetryTab(body, d, counts) {
  const {
    lint,
    analytics,
    topQ,
    promotionCandidates,
    findings,
    rawTelConflicts,
    openTelConflicts,
  } = extractTelemetryCurateSignals(d);
  const resolvedTelConflicts = rawTelConflicts.filter((c) => !isTelemetryConflictUnresolved(c));
  const showResolvedConflicts = Boolean(state.telemetryShowResolvedConflicts);
  const visibleTelConflicts = showResolvedConflicts ? rawTelConflicts : openTelConflicts;
  const telLineage = (d && Array.isArray(d.lineage)) ? d.lineage : [];
  const telCurateBtnHtml = renderSkillActionButton({
    id: 'telemetry-curate',
    label: tr('健康整理', 'Curate'),
    tip: tr('打开 Agent 弹框按 ew-knowledge-curate 自由组合 Lint 告警、零命中热点、待晋升记忆与遥测巡检', 'Open Agent modal to combine Lint, zero-hit hotspots, promotion candidates, and analytics curation'),
  });
  const lintFixBtnHtml = findings.length ? renderSkillActionButton({
    id: 'telemetry-lint-fix',
    label: tr('修复告警', 'Fix Lint'),
    tip: tr('拉起 Agent 聚焦当前 P0/P1/P2 Lint 告警诊断修复（可在弹框中叠加零命中与巡检）', 'Launch Agent to fix current P0/P1/P2 lint findings (combinable in modal)'),
  }) : '';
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
  const labelIndex = (visibleTelConflicts.length || telLineage.length) ? buildKnowledgeLabelIndex() : null;
  const renderConflictGroupsHtml = () => {
    if (state.telemetryGraphFilter === 'lineage' || !visibleTelConflicts.length) return '';
    const byTarget = new Map();
    for (const c of visibleTelConflicts) {
      if (!c || !c.right_id) continue;
      const tid = String(c.right_id);
      let g = byTarget.get(tid);
      if (!g) {
        g = { targetId: tid, rightKind: c.right_kind || '', conflicts: 0, overlaps: 0, resolved: 0, items: [] };
        byTarget.set(tid, g);
      }
      if (!isTelemetryConflictUnresolved(c)) {
        g.resolved += 1;
      } else {
        const isOverlap = String(c.relation || '').toLowerCase() === 'overlap';
        if (isOverlap) g.overlaps += 1;
        else g.conflicts += 1;
      }
      g.items.push(c);
    }
    const groups = Array.from(byTarget.values()).sort(
      (a, b) => (b.conflicts * 100 + b.overlaps * 10 + b.resolved) - (a.conflicts * 100 + a.overlaps * 10 + a.resolved),
    );
    if (!groups.length) return '';
    return `<div class="graph-groups">
      ${groups.slice(0, 8).map((g) => {
        const tMeta = resolveKnowledgeNodeMeta(g.targetId, { kind: g.rightKind }, labelIndex);
        const hasOpen = g.conflicts + g.overlaps > 0;
        return `<details class="graph-group">
          <summary>
            <span class="graph-group-title" data-tip="${escapeHtml(`${tMeta.label} (${g.targetId})`)}">
              <span class="graph-group-title-text">${escapeHtml(tMeta.label)}</span>
            </span>
            <span class="graph-group-aside">
              ${g.conflicts ? `<span class="pill err">${tRel('conflict')} ${g.conflicts}</span>` : ''}
              ${g.overlaps ? `<span class="pill warn">${tRel('overlap')} ${g.overlaps}</span>` : ''}
              ${g.resolved ? `<span class="pill ok">${tr('已裁决', 'Resolved')} ${g.resolved}</span>` : ''}
              <button type="button" class="btn sm ghost" data-lint-target="${escapeHtml(g.targetId)}" data-lint-scope="${escapeHtml(state.telemetryScope || 'local')}" data-stop-summary>${tr('查看', 'Open')}</button>
              ${hasOpen ? `<button type="button" class="btn sm" data-jump-triage-conflicts="1" data-stop-summary data-tip="${tr('跳转到「待处理 → 冲突」对未决冲突进行裁决或交给 Agent 处理', 'Jump to Inbox → Conflicts to resolve or delegate open conflicts')}">${tr('去裁决', 'Resolve')}</button>` : ''}
            </span>
          </summary>
          <div class="graph-group-list">
            ${g.items.slice(0, 12).map((c) => {
              const unresolved = isTelemetryConflictUnresolved(c);
              const isOverlap = String(c.relation || '').toLowerCase() === 'overlap';
              const lMeta = resolveKnowledgeNodeMeta(c.left_id, { kind: c.left_kind, reason: c.reason }, labelIndex);
              const st = String(c.status || '').toLowerCase();
              const pillCls = unresolved
                ? (isOverlap ? 'warn' : 'err')
                : (st === 'resolved_merged' || st === 'resolved_superseded' ? 'ok' : '');
              const pillText = unresolved
                ? tRel(isOverlap ? 'overlap' : 'conflict')
                : (tStatus(st) || tr('已裁决', 'Resolved'));
              const detailText = unresolved ? c.reason : (c.resolution_rationale || c.reason);
              return `<div class="graph-group-item">
                <div class="graph-group-item-main">
                  <span class="clamp-2" data-tip="${escapeHtml(c.left_id)}">${escapeHtml(lMeta.label)}</span>
                  ${detailText ? `<span class="muted" style="font-size:10.5px;">${escapeHtml(shortLabel(detailText, 90))}</span>` : ''}
                </div>
                <span class="pill ${pillCls}">${escapeHtml(pillText)}</span>
              </div>`;
            }).join('')}
            ${g.items.length > 12 ? `<div class="muted" style="font-size:10.5px;padding-top:2px;">${hasOpen
              ? tr(`还有 ${g.items.length - 12} 条，点击「去裁决」在待处理中查看全部`, `${g.items.length - 12} more — click Resolve to view all in Inbox`)
              : tr(`另有 ${g.items.length - 12} 条已裁决历史记录`, `${g.items.length - 12} more resolved record(s)`)}</div>` : ''}
          </div>
        </details>`;
      }).join('')}
    </div>`;
  };
  const modDefs = {};
  const addTelSection = (secId, titleHtml, controlsHtml, bodyHtml, tag = 'div', extraAttrs = '', badgeHtml = '') => {
    modDefs[secId] = { id: secId, titleHtml, badgeHtml, controlsHtml, bodyHtml, tag, extraAttrs };
  };
  const hasScopedLintCounts = Boolean(
    lint && lint.summary && typeof lint.summary.episodic_total === 'number' && typeof lint.summary.wiki_total === 'number',
  );
  const canFallbackOverviewCounts = !state.telemetryScope || state.telemetryScope === 'local';
  const wikiTotalCount = hasScopedLintCounts
    ? (typeof lint.summary.wiki_active === 'number' ? lint.summary.wiki_active : lint.summary.wiki_total)
    : (canFallbackOverviewCounts && counts ? (Number(counts.constraints) || 0) + (Number(counts.references) || 0) : null);
  const episodicTotalCount = hasScopedLintCounts
    ? lint.summary.episodic_total
    : (canFallbackOverviewCounts && counts ? (Number(counts.episodic) || 0) : null);
  const promotionHintHtml = promotionCandidates.length > 0
    ? `<div class="notice warn" style="margin-top:6px;" data-tel-promotion-warn="1">
        <div style="min-width:0;flex:1;font-size:11.5px;">
          <strong>${tr(`发现 ${promotionCandidates.length} 条高频记忆可评估晋升为 Wiki`, `${promotionCandidates.length} high-use episodic memor${promotionCandidates.length === 1 ? 'y' : 'ies'} ready for Wiki promotion review`)}</strong>
          <div class="muted">${tr('来自 kb analytics（promotion_candidates）；建议通过右上角「健康整理」核对证据后合并进现有 Wiki 或新建条目（晋升建立 promotes_to 血缘后自动消除）。', 'Detected via kb analytics (promotion_candidates). Use "Curate" above to fold verified lessons into existing or new Wiki entries via promoted_from.')}</div>
        </div>
      </div>`
    : (wikiTotalCount === 0 && typeof episodicTotalCount === 'number' && episodicTotalCount >= 20)
      ? `<div class="notice warn" style="margin-top:6px;" data-tel-imbalance-warn="1">
          <div style="min-width:0;flex:1;font-size:11.5px;">
            <strong>${tr(`尚未建立正式 Wiki：记忆 ${episodicTotalCount} 条 vs Wiki 0 条`, `No formal Wiki entries yet: ${episodicTotalCount} episodic vs 0 Wiki`)}</strong>
            <div class="muted">${tr('建议通过右上角「健康整理」结合 kb analytics 提纯高价值共性约束与参考手册为首批 Wiki 条目。', 'Use "Curate" above to synthesize recurring high-value episodic memories into initial Wiki entries.')}</div>
          </div>
        </div>`
      : '';
  const allZeroHitWarnHtml = (analytics && analytics.queries && analytics.queries.total > 0 && analytics.queries.zero_hit_total === analytics.queries.total)
    ? `<div class="notice warn" style="margin-top:6px;" data-tel-zero-hit-warn="1">
        <div style="min-width:0;flex:1;font-size:11.5px;">
          <strong>${tr(`当前检索全部零命中 (${analytics.queries.zero_hit_total}/${analytics.queries.total})`, `100% zero-hit searches (${analytics.queries.zero_hit_total}/${analytics.queries.total})`)}</strong>
          <div class="muted">${tr('请检查检索后端是否已同步或工作正常，并为核心高频词补充 Wiki 入口。', 'Verify your search backend is healthy/synced and consider adding Wiki entries for recurring queries.')}</div>
        </div>
      </div>`
    : '';
  addTelSection(
    'overview',
    tr('健康度可视化', 'Health Overview'),
    '',
    `${lint && lint.freshness && analytics && analytics.queries
      ? renderFreshnessChart(lint.freshness.wiki_avg, lint.freshness.episodic_avg, analytics.queries.total, analytics.queries.zero_hit_total)
      : `<div class="muted">${tr('暂无遥测数据', 'No telemetry data yet')}</div>`}
    ${hasTierMetrics ? renderMemoryTierBar(lint.summary) : ''}
    ${allZeroHitWarnHtml}
    ${promotionHintHtml}`,
    'div',
    '',
    lint && lint.summary ? `<span class="pill">P0:${lint.summary.p0 ?? 0} · P1:${lint.summary.p1 ?? 0} · P2:${lint.summary.p2 ?? 0}</span>` : '<span class="pill">SVG</span>',
  );
  if (canConsolidate) {
    addTelSection(
      'consolidate',
      `${tr('分层记忆聚簇整理', 'Fuzzy Memory Consolidation')} ${helpIcon(tr('将非冲突冷记忆下沉至深层（不删除原文）并合成模糊记忆摘要，支持先预演再执行。', 'Folds non-conflicting cold memories to deep tier without deleting originals and synthesizes fuzzy summary indices.'))}`,
      `<button id="btn-consolidate-dry" class="btn sm ghost" type="button" ${busyConsolidate ? 'disabled' : ''} data-tip="${tr('仅预览将被折叠的冷记忆与聚簇摘要，不写入数据库', 'Preview which cold memories would be folded without writing to DB')}">${busyConsolidate ? tr('整理中…', 'Running…') : tr('预演整理', 'Dry Run')}</button>
      <button id="btn-consolidate-run" class="btn sm" type="button" ${busyConsolidate ? 'disabled' : ''} data-tip="${tr('在后台把非冲突冷记忆折叠至深层并合成模糊摘要（不删除原文）', 'Fold non-conflicting cold memories to deep tier and synthesize fuzzy summaries in background (originals preserved)')}">${busyConsolidate ? tr('整理中…', 'Running…') : tr('执行聚簇整理', 'Consolidate')}</button>`,
      `<div class="field-row" style="flex-wrap:wrap;gap:8px;">
        <select id="tel-consolidate-mode" class="select sm" style="width:128px;" aria-label="${tr('整理模式', 'Consolidation mode')}">
          <option value="auto" ${state.consolidateMode === 'auto' ? 'selected' : ''}>${tr('自动 (auto)', 'Auto')}</option>
          <option value="extractive" ${state.consolidateMode === 'extractive' ? 'selected' : ''}>${tr('抽取式 (无LLM)', 'Extractive')}</option>
          <option value="llm" ${state.consolidateMode === 'llm' ? 'selected' : ''}>${tr('LLM 精炼', 'LLM')}</option>
        </select>
        <label class="check-label" data-tip="${tr('忽略冷却与新鲜度阈值，强制折叠所有符合条件的非冲突记忆。', 'Fold eligible non-conflicting memories regardless of decay threshold.')}">
          <input type="checkbox" id="tel-consolidate-force" ${state.consolidateForceFold ? 'checked' : ''} /> ${tr('强制折叠', 'Force fold')}
        </label>
      </div>`,
      'div',
      '',
      `<span class="pill">${tScope(state.telemetryScope === 'global' ? 'global' : 'project')}</span>`,
    );
  }
  addTelSection(
    'queries',
    tr('查询热点', 'Top Queries'),
    '',
    topQ.length ? topQ.slice(0, 8).map((q) => `<div class="row-item">
      <div class="row-main">
        <div class="row-body"><span class="row-title mono">${escapeHtml(q.query)}</span></div>
        <div class="row-aside"><span class="pill">${q.count} ${tr('命中', 'hits')} · ${q.zero_hits} ${tr('空命中', 'miss')}</span></div>
      </div>
    </div>`).join('') : `<div class="muted">${tr('暂无检索记录', 'No query telemetry yet')}</div>`,
    'div',
    '',
    `<span class="pill">${topQ.length}</span>`,
  );
  addTelSection(
    'lint',
    tr('健康告警 Lint', 'Lint Findings'),
    lintFixBtnHtml,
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
          <button type="button" class="btn sm ghost" data-lint-consolidate="dry" ${busyConsolidate ? 'disabled' : ''} data-tip="${tr('仅预览将被折叠的冷记忆与聚簇摘要，不写入数据库', 'Preview consolidation candidates without modifying DB')}">${tr('预演整理', 'Preview Consolidate')}</button>
          <button type="button" class="btn sm" data-lint-consolidate="run" ${busyConsolidate ? 'disabled' : ''} data-tip="${tr('立即在后台执行记忆聚簇整理并合成模糊摘要', 'Run fuzzy memory consolidation in background now')}">${tr('立即聚簇整理', 'Consolidate Now')}</button>
        </div>` : ''}
        ${targets.length ? `<div class="chip-bar" style="margin-top:3px;">
          ${targets.map((tid) => `<button type="button" class="link-chip" data-lint-target="${escapeHtml(tid)}" data-lint-scope="${escapeHtml(f.scope || 'project')}">${tr('查看', 'Open')} ${escapeHtml(String(tid).slice(0, 26))}</button>`).join('')}
        </div>` : ''}
      </div>`;
    }).join('') : `<div class="muted">${tr('无异常告警', 'No lint issues')}</div>`,
    'div',
    '',
    `<span class="pill">${findings.length}</span>`,
  );
  if (rawTelConflicts.length || telLineage.length) {
    const graphSvgHtml = renderKnowledgeLineageSvg(telLineage, visibleTelConflicts, state.telemetryGraphFilter);
    const graphEmptyMsg = (!showResolvedConflicts && resolvedTelConflicts.length > 0 && state.telemetryGraphFilter !== 'lineage')
      ? tr(
          `当前无未决冲突（另有 ${resolvedTelConflicts.length} 条已裁决历史，可点击上方「显示已裁决历史」回看）`,
          `No open conflicts (${resolvedTelConflicts.length} resolved in history — toggle "Show Resolved" above to inspect)`,
        )
      : tr('当前过滤下暂无可绘制的节点关系边', 'No graph edges under current filter');
    const graphBadgeHtml = resolvedTelConflicts.length > 0
      ? `<span class="pill">${telLineage.length} ${tr('血缘', 'edges')} · ${openTelConflicts.length} ${tr('未决', 'open')} · ${resolvedTelConflicts.length} ${tr('已裁决', 'resolved')}</span>`
      : `<span class="pill">${telLineage.length} ${tr('血缘', 'edges')} · ${openTelConflicts.length} ${tr('冲突', 'conflicts')}</span>`;
    addTelSection(
      'graph',
      `${tr('知识血缘与冲突图谱', 'Lineage & Conflicts Graph')} ${helpIcon(tr('将知识演化的取代/合并/晋升血缘边与冲突边绘成拓扑图，默认仅展示未决冲突，可按需展开已裁决历史。', 'Interactive graph of knowledge lineage and conflict edges. Shows open conflicts by default; toggle resolved history when needed.'))}`,
      '',
      `<div class="chip-bar" style="justify-content:space-between;align-items:center;">
        <div class="chip-bar">
          ${[
            { id: 'all', label: tr('全部关系', 'All') },
            { id: 'lineage', label: `${tr('血缘边', 'Lineage')} (${telLineage.length})` },
            { id: 'conflicts', label: `${tr('冲突边', 'Conflicts')} (${visibleTelConflicts.length})` },
          ].map((m) => `<button type="button" class="chip ${state.telemetryGraphFilter === m.id ? 'active' : ''}" data-tel-graph-filter="${m.id}">${m.label}</button>`).join('')}
        </div>
        ${resolvedTelConflicts.length > 0 ? `<button type="button" class="chip ${showResolvedConflicts ? 'active' : ''}" id="btn-tel-graph-resolved" data-tel-graph-resolved="1" aria-pressed="${showResolvedConflicts ? 'true' : 'false'}">${tr(`显示已裁决历史 (${resolvedTelConflicts.length})`, `Show Resolved (${resolvedTelConflicts.length})`)}</button>` : ''}
      </div>
      ${graphSvgHtml || `<div class="muted">${graphEmptyMsg}</div>`}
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
                <button type="button" class="link-chip" data-lint-target="${escapeHtml(edge.from_id)}" data-lint-scope="${escapeHtml(state.telemetryScope)}" data-tip="${escapeHtml(edge.from_id)}">${escapeHtml(shortLabel(fromMeta.label, 24))}</button>
                <span class="pill">${escapeHtml(tRel(edge.relation))}</span>
                <button type="button" class="link-chip" data-lint-target="${escapeHtml(edge.to_id)}" data-lint-scope="${escapeHtml(state.telemetryScope)}" data-tip="${escapeHtml(edge.to_id)}">${escapeHtml(shortLabel(toMeta.label, 24))}</button>
              </div>
            </div>`;
          }).join('')}
        </div>
      </details>` : ''}`,
      'div',
      '',
      graphBadgeHtml,
    );
  }
  addTelSection(
    'export',
    tr('知识导出', 'Knowledge Export'),
    '',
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
      <div class="field-row" style="gap:10px;">
        <label class="check-label">
          <input type="checkbox" name="dryRun" checked /> ${tr('仅预演', 'Dry Run')}
        </label>
        <label class="check-label">
          <input type="checkbox" name="includeDeprecated" /> ${tr('含已退役', 'Include deprecated')}
        </label>
      </div>
      <button class="btn primary sm" type="submit" ${busyExp ? 'disabled' : ''} data-tip="${tr('按所选适配器与作用域生成知识导出包（勾选「仅预演」时不写磁盘）', 'Export knowledge bundle with selected adapter and scope (Dry Run previews without writing files)')}">${busyExp ? tr('导出中…', 'Exporting…') : tr('执行导出', 'Export')}</button>
    </div>
    ${state.exportResult ? `<pre class="code-preview" style="max-height:180px;">${escapeHtml(JSON.stringify(state.exportResult, null, 2).slice(0, 4000))}</pre>` : ''}`,
    'form',
    'id="export-form"',
    `<span class="pill">${exporters.length} ${tr('适配器', 'adapters')}</span>`,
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
        ${telCurateBtnHtml}
        <button id="btn-sync-lint" class="btn sm" type="button" ${busyLint ? 'disabled' : ''} data-tip="${tr('运行完整健康体检（Lint），并将最新检测到的冲突同步至待处理台账', 'Run a full Lint health check and sync newly detected conflicts to the inbox')}">${busyLint ? tr('体检中…', 'Linting…') : tr('立即体检', 'Run Lint')}</button>
      </div>
    </div>
    ${sectionsHtml}`;

  bindNoticeClose();
  bindSkillActionButtons(body, {
    'telemetry-curate': () => openTelemetryCurateLaunchModal(d, 'all'),
    'telemetry-lint-fix': () => openTelemetryCurateLaunchModal(d, 'lint'),
  });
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
      const sinceIso = resolveTelemetrySinceIso(state.telemetrySince);
      const res = await api('GET', '/api/v1/telemetry', {
        query: {
          scope: state.telemetryScope,
          ...(sinceIso ? { since: sinceIso } : {}),
          syncLint: true,
        },
      });
      state.data.telemetry = res;
      state.runningKey = null;
      state.notice = { tone: 'ok', title: tr('健康检查与冲突同步完成', 'Lint & conflict sync complete'), detail: tr(`发现 ${(res && res.lint && res.lint.findings ? res.lint.findings.length : 0)} 条诊断`, `${(res && res.lint && res.lint.findings ? res.lint.findings.length : 0)} finding(s)`) };
      await refreshAll(true);
    } catch (err) {
      state.runningKey = null;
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
  const telResolvedBtn = $('btn-tel-graph-resolved');
  if (telResolvedBtn) {
    telResolvedBtn.addEventListener('click', () => {
      state.telemetryShowResolvedConflicts = !state.telemetryShowResolvedConflicts;
      renderBody();
    });
  }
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

function renderKnowledgeLineageSvg(lineage, conflicts, filterMode = 'all') {
  const edges = [];
  if (filterMode !== 'conflicts' && Array.isArray(lineage)) {
    for (const e of lineage) {
      if (e && e.from_id && e.to_id) {
        edges.push({
          from: String(e.from_id),
          to: String(e.to_id),
          label: String(e.relation || 'lineage'),
          kind: String(e.relation || 'lineage'),
        });
      }
    }
  }
  if (filterMode !== 'lineage' && Array.isArray(conflicts)) {
    for (const c of conflicts) {
      if (c && c.left_id && c.right_id) {
        edges.push({
          from: String(c.left_id),
          to: String(c.right_id),
          label: c.status === 'open' || c.status === 'contested' ? 'conflict' : `conflict(${c.status})`,
          kind: 'conflict',
        });
      }
    }
  }
  if (!edges.length) return '';
  const edgeList = edges.slice(0, 18);
  const nodeSet = new Set();
  for (const e of edgeList) {
    nodeSet.add(e.from);
    nodeSet.add(e.to);
  }
  const nodeIds = Array.from(nodeSet).slice(0, 12);
  if (nodeIds.length < 2) return '';
  const W = 540;
  const H = nodeIds.length <= 4 ? 160 : 226;
  const cx = Math.round(W / 2);
  const cy = Math.round(H / 2);
  const rx = nodeIds.length <= 4 ? 176 : 194;
  const ry = nodeIds.length <= 4 ? 52 : 84;
  const nodeW = 136;
  const nodeH = 24;
  const pos = new Map();
  if (nodeIds.length === 2) {
    pos.set(nodeIds[0], { x: Math.round(W * 0.25), y: cy });
    pos.set(nodeIds[1], { x: Math.round(W * 0.75), y: cy });
  } else {
    nodeIds.forEach((id, i) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * i) / nodeIds.length;
      pos.set(id, {
        x: Math.round(cx + rx * Math.cos(angle)),
        y: Math.round(cy + ry * Math.sin(angle)),
      });
    });
  }
  const colorFor = (kind) => {
    if (kind === 'conflict') return '#ef4444';
    if (kind === 'promotes_to') return '#22c55e';
    if (kind === 'supersedes') return '#f59e0b';
    return '#60a5fa';
  };
  const edgesSvg = edgeList
    .filter((e) => pos.has(e.from) && pos.has(e.to))
    .map((e, idx) => {
      const p1 = pos.get(e.from);
      const p2 = pos.get(e.to);
      const offset = (idx % 2 === 0 ? -1 : 1) * 14;
      const mx = Math.round((p1.x + p2.x) / 2);
      const my = Math.round((p1.y + p2.y) / 2 + offset);
      const stroke = colorFor(e.kind);
      const dash = e.kind === 'conflict' ? ' stroke-dasharray="4 3"' : '';
      return `<g>
        <path d="M ${p1.x} ${p1.y} Q ${mx} ${my}, ${p2.x} ${p2.y}" fill="none" stroke="${stroke}" stroke-opacity="0.78" stroke-width="1.5"${dash} marker-end="url(#kb-lin-arrow)" />
        <text x="${mx}" y="${my - 2}" text-anchor="middle" fill="${stroke}" font-size="9.5" font-family="var(--font-mono)">${escapeHtml(shortLabel(e.label, 14))}</text>
      </g>`;
    }).join('');
  const nodesSvg = nodeIds.map((id) => {
    const pt = pos.get(id);
    const x = Math.max(6, Math.min(W - nodeW - 6, pt.x - Math.round(nodeW / 2)));
    const y = Math.max(6, Math.min(H - nodeH - 6, pt.y - Math.round(nodeH / 2)));
    return `<g class="cg-node" data-lint-target="${escapeHtml(id)}" data-lint-scope="${escapeHtml(state.telemetryScope || 'local')}">
      <title>${escapeHtml(id)}</title>
      <rect x="${x}" y="${y}" width="${nodeW}" height="${nodeH}" rx="5" fill="var(--card)" stroke="var(--border)" stroke-width="1" />
      <text x="${x + nodeW / 2}" y="${y + 15.5}" text-anchor="middle" fill="var(--fg)" font-size="10.5" font-family="var(--font-mono)">${escapeHtml(shortLabel(id, 18))}</text>
    </g>`;
  }).join('');
  return `<div class="cg-graph-wrap">
    <svg class="cg-graph-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="知识血缘与冲突关系图">
      <defs>
        <marker id="kb-lin-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 7 4 L 0 7 z" fill="var(--muted-fg)" fill-opacity="0.8" />
        </marker>
      </defs>
      ${edgesSvg}
      ${nodesSvg}
    </svg>
  </div>
  <div class="chip-bar" style="gap:8px;font-size:10.5px;color:var(--muted-fg);">
    <span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:8px;height:2px;background:#22c55e;display:inline-block;"></span>${tRel('promotes_to')}</span>
    <span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:8px;height:2px;background:#f59e0b;display:inline-block;"></span>${tRel('supersedes')}</span>
    <span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:8px;height:2px;background:#60a5fa;display:inline-block;"></span>${tr('合并/拆分', 'Merges/Splits')}</span>
    <span style="display:inline-flex;align-items:center;gap:4px;"><span style="width:8px;height:2px;border-top:2px dashed #ef4444;display:inline-block;"></span>${tRel('conflict')}</span>
  </div>`;
}

function renderKindDistributionSvg(kindCounts) {
  if (!Array.isArray(kindCounts) || kindCounts.length === 0) return '';
  const total = kindCounts.reduce((acc, item) => acc + (item.count || 0), 0);
  if (total <= 0) return '';
  const palette = ['#60a5fa', '#34d399', '#fbbf24', '#a78bfa', '#f472b6', '#38bdf8', '#94a3b8'];
  const top = kindCounts.slice(0, 6);
  const rest = kindCounts.slice(6).reduce((acc, item) => acc + (item.count || 0), 0);
  const segments = rest > 0 ? [...top, { kind: 'other', count: rest }] : top;
  let cursor = 0;
  const barW = 340;
  const rects = segments.map((seg, idx) => {
    const w = Math.max(4, Math.round((seg.count / total) * barW));
    const x = cursor;
    cursor += w;
    const clampedW = Math.max(0, Math.min(w, barW - x));
    return `<rect x="${x}" y="0" width="${clampedW}" height="8" fill="${palette[idx % palette.length]}"><title>${escapeHtml(seg.kind)}: ${seg.count}</title></rect>`;
  }).join('');
  const legend = segments.map((seg, idx) =>
    `<span style="display:inline-flex;align-items:center;gap:4px;font-size:11px;color:var(--muted-fg);font-family:var(--font-mono);">
      <span style="width:7px;height:7px;border-radius:2px;background:${palette[idx % palette.length]};display:inline-block;"></span>
      ${escapeHtml(seg.kind)} ${seg.count}
    </span>`
  ).join('');
  return `<div style="display:flex;flex-direction:column;gap:6px;">
    <svg class="chart-svg" viewBox="0 0 ${barW} 8" preserveAspectRatio="none" role="img" aria-label="符号类型分布" style="width:100%;height:8px;border-radius:4px;overflow:hidden;">
      <rect x="0" y="0" width="${barW}" height="8" fill="var(--muted)"></rect>
      ${rects}
    </svg>
    <div class="chip-bar" style="gap:8px;">${legend}</div>
  </div>`;
}

function symbolLabel(sym, fallbackId) {
  if (!sym || typeof sym !== 'object') return String(fallbackId || '');
  return String(sym.qualifiedName || sym.title || sym.name || fallbackId || sym.id || '');
}

function renderFileDepGraphSvg(files, fileEdges) {
  if (!Array.isArray(fileEdges) || fileEdges.length === 0) return '';
  const edgeList = fileEdges.slice(0, 14);
  const nodeSet = new Set();
  for (const e of edgeList) {
    if (e.from) nodeSet.add(e.from);
    if (e.to) nodeSet.add(e.to);
  }
  const nodePaths = Array.from(nodeSet).slice(0, 10);
  if (nodePaths.length < 2) return '';
  const fileMap = new Map((files || []).map((f) => [f.path, f]));
  const W = 540;
  const H = nodePaths.length <= 3 ? 132 : 196;
  const cx = Math.round(W / 2);
  const cy = Math.round(H / 2);
  const rx = nodePaths.length <= 3 ? 172 : 190;
  const ry = nodePaths.length <= 3 ? 44 : 74;
  const nodeW = 136;
  const nodeH = 24;
  const pos = new Map();
  if (nodePaths.length === 2) {
    pos.set(nodePaths[0], { x: Math.round(W * 0.25), y: cy });
    pos.set(nodePaths[1], { x: Math.round(W * 0.75), y: cy });
  } else {
    nodePaths.forEach((p, i) => {
      const angle = -Math.PI / 2 + (2 * Math.PI * i) / nodePaths.length;
      const x = Math.round(cx + rx * Math.cos(angle));
      const y = Math.round(cy + ry * Math.sin(angle));
      pos.set(p, { x, y });
    });
  }
  const edgesSvg = edgeList
    .filter((e) => pos.has(e.from) && pos.has(e.to))
    .map((e) => {
      const p1 = pos.get(e.from);
      const p2 = pos.get(e.to);
      const mx = Math.round((p1.x + p2.x) / 2);
      const my = Math.round((p1.y + p2.y) / 2 - 10);
      return `<g>
        <path d="M ${p1.x} ${p1.y} Q ${mx} ${my}, ${p2.x} ${p2.y}" fill="none" stroke="var(--muted-fg)" stroke-opacity="0.55" stroke-width="${Math.min(2.2, 1 + (e.weight || 1) * 0.12)}" marker-end="url(#cg-dep-arrow)" />
        <text x="${mx}" y="${my - 2}" text-anchor="middle" fill="var(--muted-fg)" font-size="10.5" font-family="var(--font-mono)">${e.weight}</text>
      </g>`;
    }).join('');
  const nodesSvg = nodePaths.map((p) => {
    const pt = pos.get(p);
    const base = p.split('/').pop() || p;
    const meta = fileMap.get(p);
    const x = Math.max(6, Math.min(W - nodeW - 6, pt.x - Math.round(nodeW / 2)));
    const y = Math.max(6, Math.min(H - nodeH - 6, pt.y - Math.round(nodeH / 2)));
    return `<g class="cg-node" data-filter-file="${escapeHtml(p)}">
      <title>${escapeHtml(p)}${meta ? ` (${meta.symbols} symbols)` : ''}</title>
      <rect x="${x}" y="${y}" width="${nodeW}" height="${nodeH}" rx="5" fill="var(--card)" stroke="var(--border)" stroke-width="1" />
      <text x="${x + nodeW / 2}" y="${y + 15.5}" text-anchor="middle" fill="var(--fg)" font-size="11" font-family="var(--font-mono)">${escapeHtml(shortLabel(base, 18))}</text>
    </g>`;
  }).join('');
  return `<div class="cg-graph-wrap">
    <svg class="cg-graph-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="文件依赖拓扑图">
      <defs>
        <marker id="cg-dep-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 7 4 L 0 7 z" fill="var(--muted-fg)" fill-opacity="0.75" />
        </marker>
      </defs>
      ${edgesSvg}
      ${nodesSvg}
    </svg>
  </div>`;
}

function renderCallGraphSvg(symbol, callers, callees) {
  const MAX_SIDE = 6;
  const leftNodes = callers.slice(0, MAX_SIDE);
  const rightNodes = callees.slice(0, MAX_SIDE);
  const rows = Math.max(1, leftNodes.length, rightNodes.length);
  const W = 540;
  const rowH = 30;
  const topY = 26;
  const bottomPad = (callers.length > MAX_SIDE || callees.length > MAX_SIDE) ? 20 : 12;
  const height = Math.max(78, topY + rows * rowH + bottomPad);
  const sideW = 152;
  const centerW = 156;
  const nodeH = 24;
  const leftX = 10;
  const centerX = Math.round((W - centerW) / 2);
  const rightX = W - sideW - 10;
  const bodyHeight = height - topY - bottomPad;
  const centerY = Math.round(topY + (bodyHeight - nodeH) / 2);
  const centerMidY = centerY + nodeH / 2;

  const placeColumn = (nodes, x) => {
    const totalH = nodes.length * rowH;
    const startY = Math.round(topY + (bodyHeight - totalH) / 2 + (rowH - nodeH) / 2);
    return nodes.map((node, i) => ({
      node,
      x,
      y: startY + i * rowH,
      midY: startY + i * rowH + nodeH / 2,
    }));
  };

  const leftPlaced = placeColumn(leftNodes, leftX);
  const rightPlaced = placeColumn(rightNodes, rightX);

  const edges = [
    ...leftPlaced.map((p) => {
      const x1 = p.x + sideW;
      const x2 = centerX - 3;
      const cx = Math.round((x1 + x2) / 2);
      return `<path d="M ${x1} ${p.midY} C ${cx} ${p.midY}, ${cx} ${centerMidY}, ${x2} ${centerMidY}" fill="none" stroke="var(--muted-fg)" stroke-opacity="0.6" stroke-width="1.2" marker-end="url(#cg-arrow)" />`;
    }),
    ...rightPlaced.map((p) => {
      const x1 = centerX + centerW;
      const x2 = p.x - 3;
      const cx = Math.round((x1 + x2) / 2);
      return `<path d="M ${x1} ${centerMidY} C ${cx} ${centerMidY}, ${cx} ${p.midY}, ${x2} ${p.midY}" fill="none" stroke="var(--muted-fg)" stroke-opacity="0.6" stroke-width="1.2" marker-end="url(#cg-arrow)" />`;
    }),
  ].join('');

  const renderNode = (p, w) => {
    const full = symbolLabel(p.node, p.node.id);
    const label = shortLabel(full, 20);
    return `<g class="cg-node" data-symbol-id="${escapeHtml(p.node.id)}" data-symbol-file="${escapeHtml(p.node.filePath || '')}">
      <title>${escapeHtml(full)}</title>
      <rect x="${p.x}" y="${p.y}" width="${w}" height="${nodeH}" rx="5" fill="var(--card)" stroke="var(--border)" stroke-width="1" />
      <text x="${p.x + w / 2}" y="${p.y + 15.5}" text-anchor="middle" fill="var(--fg)" font-size="11" font-family="var(--font-mono)">${escapeHtml(label)}</text>
    </g>`;
  };

  const centerFull = symbolLabel(symbol, symbol.id);
  const centerLabel = shortLabel(centerFull, 20);
  return `<div class="cg-graph-wrap">
    <svg class="cg-graph-svg" viewBox="0 0 ${W} ${height}" role="img" aria-label="调用关系图">
      <defs>
        <marker id="cg-arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 0 1 L 7 4 L 0 7 z" fill="var(--muted-fg)" fill-opacity="0.75" />
        </marker>
      </defs>
      <text x="${leftX + sideW / 2}" y="15" text-anchor="middle" fill="var(--muted-fg)" font-size="11">${tr('调用方', 'Callers')} (${callers.length})</text>
      <text x="${W / 2}" y="15" text-anchor="middle" fill="var(--muted-fg)" font-size="11">${tr('当前符号', 'Current')}</text>
      <text x="${rightX + sideW / 2}" y="15" text-anchor="middle" fill="var(--muted-fg)" font-size="11">${tr('被调方', 'Callees')} (${callees.length})</text>
      ${edges}
      ${leftPlaced.map((p) => renderNode(p, sideW)).join('')}
      ${rightPlaced.map((p) => renderNode(p, sideW)).join('')}
      <g class="cg-node cg-node-center">
        <title>${escapeHtml(centerFull)}</title>
        <rect x="${centerX}" y="${centerY}" width="${centerW}" height="${nodeH}" rx="5" fill="var(--primary)" stroke="var(--primary)" stroke-width="1.2" />
        <text x="${centerX + centerW / 2}" y="${centerY + 15.5}" text-anchor="middle" fill="var(--primary-fg)" font-size="11" font-weight="600" font-family="var(--font-mono)">${escapeHtml(centerLabel)}</text>
      </g>
      ${callers.length > MAX_SIDE ? `<text x="${leftX + sideW / 2}" y="${height - 5}" text-anchor="middle" fill="var(--muted-fg)" font-size="10">+${callers.length - MAX_SIDE} ${tr('更多', 'more')}</text>` : ''}
      ${callees.length > MAX_SIDE ? `<text x="${rightX + sideW / 2}" y="${height - 5}" text-anchor="middle" fill="var(--muted-fg)" font-size="10">+${callees.length - MAX_SIDE} ${tr('更多', 'more')}</text>` : ''}
    </svg>
  </div>`;
}

function renderFreshnessChart(wikiAvg, episodicAvg, queriesTotal, zeroHits) {
  const wPct = Math.max(0, Math.min(100, Math.round((wikiAvg || 0) * 100)));
  const ePct = Math.max(0, Math.min(100, Math.round((episodicAvg || 0) * 100)));
  const hitPct = queriesTotal > 0 ? Math.max(0, Math.min(100, Math.round(((queriesTotal - zeroHits) / queriesTotal) * 100))) : 100;
  const bars = [
    { label: tr('Wiki 新鲜度', 'Wiki Fresh'), pct: wPct, color: 'var(--ok)' },
    { label: tr('记忆新鲜度', 'Mem Fresh'), pct: ePct, color: 'var(--primary)' },
    { label: tr('检索命中率', 'Hit Rate'), pct: hitPct, color: hitPct < 70 ? 'var(--warn)' : 'var(--ok)' },
  ];
  return `<div class="health-bars" role="img" aria-label="${tr('知识健康度分布', 'Knowledge health overview')}">
    ${bars.map((b) => `<div class="health-row">
      <span class="health-label">${b.label}</span>
      <svg class="chart-svg" viewBox="0 0 200 8" preserveAspectRatio="none" style="width:100%;height:8px;border-radius:4px;overflow:hidden;">
        <rect x="0" y="0" width="200" height="8" fill="var(--muted)"></rect>
        <rect x="0" y="0" width="${Math.round((b.pct / 100) * 200)}" height="8" fill="${b.color}"></rect>
      </svg>
      <span class="health-val">${b.pct}%</span>
    </div>`).join('')}
  </div>`;
}

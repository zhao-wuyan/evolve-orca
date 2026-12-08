const KB_CHEVRON_SVG = '<svg class="row-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 6 8 10 12 6"/></svg>';
const KB_TOPIC_CARET_SVG = '<svg class="topic-caret" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 6 8 10 12 6"/></svg>';

function renderKbLineageRow(label, rows, idPicker) {
  if (!Array.isArray(rows) || rows.length === 0) return '';
  return `<div class="field-row">
    <span class="muted">${label}:</span>
    ${rows.map((r) => {
      const targetId = typeof r === 'string' ? r : idPicker(r);
      return targetId
        ? `<button type="button" class="link-chip" data-open-kb="${escapeHtml(targetId)}">${escapeHtml(String(targetId).slice(0, 28))}</button>`
        : '';
    }).join('')}
  </div>`;
}

function matchesKbDetailEntry(detail, itemId) {
  if (!detail) return false;
  if (detail.id === itemId) return true;
  const rec = detail.data && detail.data.record;
  return Boolean(rec && (rec.rawId === itemId || rec.id === itemId));
}

function renderKbDetailInner(detail) {
  if (!detail) return '';
  if (detail.loading) {
    return `<div class="muted">${tr('正在加载详情…', 'Loading details…')}</div>`;
  }
  if (detail.error) {
    return `<div class="muted" style="color:var(--danger);">${escapeHtml(detail.error)}</div>`;
  }
  if (!detail.data || !detail.data.record) return '';
  const rec = detail.data.record;
  const sources = detail.data.sources || [];
  const history = detail.data.history || [];
  const backlinks = detail.data.backlinks || [];
  const lineage = detail.data.lineage || {};
  const isEpisodic = rec.kind === 'episodic' || rec.storageKind === 'memory';
  const recId = rec.rawId || rec.id;
  const lineageHtml = [
    renderKbLineageRow(tr('取代', 'Supersedes'), lineage.supersedes, (r) => r.target_id || r.to_id || r.id),
    renderKbLineageRow(tr('被取代', 'Superseded by'), lineage.superseded_by, (r) => r.source_id || r.from_id || r.id),
    renderKbLineageRow(tr('合并', 'Merges'), lineage.merges, (r) => r.target_id || r.to_id || r.id),
    renderKbLineageRow(tr('并入', 'Merged into'), lineage.merged_into, (r) => r.source_id || r.from_id || r.id),
    renderKbLineageRow(tr('晋升至', 'Promotes to'), lineage.promotes_to, (r) => r.target_id || r.to_id || r.id),
    renderKbLineageRow(tr('晋升自', 'Promoted from'), lineage.promoted_from, (r) => r.source_id || r.from_id || r.id),
    renderKbLineageRow(tr('聚簇折叠成员', 'Consolidates'), lineage.consolidates, (r) => r.target_id || r.to_id || r.id),
    renderKbLineageRow(tr('归属模糊记忆', 'Consolidated into'), lineage.consolidated_into, (r) => r.source_id || r.from_id || r.id),
    renderKbLineageRow(tr('层级升温', 'Tier promotions'), lineage.tier_promotions, (r) => (r.to_id === recId ? r.from_id : r.to_id) || r.id),
    renderKbLineageRow(tr('关联冲突', 'Conflicts'), lineage.conflicts, (r) => r.right_id === recId ? r.left_id : (r.right_id || r.left_id)),
  ].filter(Boolean).join('');
    const isFuzzy = rec.recordKind === 'fuzzy' || rec.tier === 'fuzzy';
    const fuzzyMembers = Array.isArray(rec.fuzzyMembers) ? rec.fuzzyMembers : [];
    const parentFuzzyIds = Array.isArray(rec.parentFuzzyIds) ? rec.parentFuzzyIds : [];
    return `
      <div class="card-head">
        <div class="meta-line" style="flex:1;">
          <span class="pill ${statusPillClass(rec.status)}">${escapeHtml(isFuzzy ? tKind('fuzzy') : tKind(rec.kind || rec.storageKind || 'kb'))}</span>
          ${rec.tier ? `<span class="pill">${escapeHtml(tTier(rec.tier))}</span>` : ''}
          ${rec.topic ? `<span class="pill" data-tip="${escapeHtml(rec.topic)}">${escapeHtml(formatTopicLabel(rec.topic, 28))}</span>` : ''}
          <span>${escapeHtml([tScope(rec.scope || 'project'), tStatus(rec.status || 'active'), tEpiType(rec.type), rec.scene, rec.synthesisMode ? `mode:${rec.synthesisMode}` : '', rec.version ? `v${rec.version}` : ''].filter(Boolean).join(' · '))}</span>
          ${(rec.categories || []).map((cat) => `<span class="pill">${escapeHtml(cat)}</span>`).join('')}
          ${(rec.tags || []).map((tg) => `<span class="pill">#${escapeHtml(tg)}</span>`).join('')}
        </div>
        <div style="display:flex;gap:4px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end;">
          ${isFuzzy && isFeatureSupported('kbTierFilter') ? `<button class="btn sm" type="button" data-drill-fuzzy="${escapeHtml(recId)}" data-drill-label="${escapeHtml(formatKbTitle(rec))}" data-tip="${tr('进入该模糊摘要节点，查看被折叠进来的底层成员记忆', 'Drill into this fuzzy summary to inspect its folded member memories')}">${tr('簇内下钻', 'Drill Down')}</button>` : ''}
          ${isEpisodic ? `<button class="btn sm" type="button" id="btn-kb-edit">${detail.editing ? tr('取消编辑', 'Cancel') : tr('编辑', 'Edit')}</button>` : ''}
          ${isEpisodic ? `<button class="btn sm danger" type="button" id="btn-kb-del-toggle">${tr('删除', 'Delete')}</button>` : ''}
          ${!isEpisodic && rec.scope === 'project' ? `<button class="btn sm ghost" type="button" data-open-file="wiki/${escapeHtml(recId)}.md">${tr('打开文件', 'Open File')}</button>` : ''}
          ${!isEpisodic ? `<button class="btn sm" type="button" data-wiki-quick="update" data-tip="${tr('基于当前条目起草受治理的 Wiki 内容更新草案', 'Draft a governed Wiki content update based on this entry')}">${tr('起草更新', 'Update')}</button>` : ''}
          ${!isEpisodic && rec.kind === 'reference' ? `<button class="btn sm" type="button" data-wiki-quick="promote" data-tip="${tr('将该参考条目晋升为必须遵守的硬约束（constraint）草案', 'Propose promoting this reference into an enforceable constraint')}">${tr('晋升约束', 'Promote')}</button>` : ''}
          ${!isEpisodic && rec.status !== 'deprecated' ? `<button class="btn sm danger" type="button" data-wiki-quick="retire" data-tip="${tr('起草该条目的退役草案，审核应用后不再作为活跃规则注入', 'Draft retiring this entry so it is no longer injected as active guidance')}">${tr('起草退役', 'Retire')}</button>` : ''}
        </div>
      </div>
      <div class="muted mono" style="word-break:break-all;font-size:10.5px;">ID ${escapeHtml(recId)}${rec.authority ? ` · ${escapeHtml(rec.authority)}` : ''}</div>
      ${detail.confirmDelete ? `<div class="inline-form">
        <div style="color:var(--danger);font-weight:500;">${tr('确认删除这条情景记忆？（历史版本会归档至 memory_history）', 'Delete this episodic memory? (Previous versions stay archived in memory_history)')}</div>
        <div class="field-row" style="justify-content:flex-end;">
          <button class="btn sm ghost" type="button" id="btn-kb-del-cancel">${tr('取消', 'Cancel')}</button>
          <button class="btn sm danger" type="button" id="btn-kb-del-confirm">${tr('确认删除', 'Confirm Delete')}</button>
        </div>
      </div>` : ''}
      ${detail.editing ? `<form id="kb-edit-form" class="inline-form">
        <div><label class="field-label">${tr('记忆内容', 'Content')}</label><textarea class="textarea" name="content" required>${escapeHtml(rec.content || '')}</textarea></div>
        <div class="field-row">
          <select class="select" name="type" style="flex:1;">
            ${EPISODIC_MEMORY_TYPES.map((tp) => `<option value="${tp}" ${rec.type === tp ? 'selected' : ''}>${escapeHtml(tEpiType(tp))}</option>`).join('')}
          </select>
          <input class="input" name="scene" placeholder="${tr('场景（如 debug / execute）', 'Scene (e.g. debug / execute)')}" value="${escapeHtml(rec.scene || '')}" />
        </div>
        ${isFeatureSupported('kbClassificationFields') ? `<div class="field-row">
          <input class="input" name="topic" placeholder="${tr('动态主题（可选，留空自动分类）', 'Topic (optional, auto-classified if blank)')}" value="${escapeHtml(rec.topic || '')}" style="flex:1;" />
          <input class="input" name="tags" placeholder="${tr('标签（逗号分隔，可选）', 'Tags (comma-separated, optional)')}" value="${escapeHtml((rec.tags || []).join(', '))}" style="flex:1;" />
        </div>` : ''}
        <div><label class="field-label">${tr('来源证据（留空保持现有，逗号分隔）', 'Evidence sources (leave blank to keep, comma-separated)')}</label><input class="input" name="sources" value="${escapeHtml((rec.sources || []).join(', '))}" /></div>
        <div class="field-row" style="justify-content:flex-end;">
          <button class="btn sm ghost" type="button" id="btn-kb-edit-cancel">${tr('取消', 'Cancel')}</button>
          <button class="btn sm primary" type="submit">${tr('保存更新', 'Save')}</button>
        </div>
      </form>` : `<div class="detail-body">${escapeHtml(rec.content || rec.snippet || '')}</div>`}
      <div class="field-row">
        <span class="muted" style="font-size:11px;">${tr('使用反馈', 'Feedback')}</span>
        <button class="btn sm" type="button" data-kb-feedback="adopted">${tr('采纳', 'Adopted')}</button>
        <button class="btn sm" type="button" data-kb-feedback="helpful">${tr('有帮助', 'Helpful')}</button>
        <button class="btn sm" type="button" data-kb-feedback="ineffective">${tr('无效', 'Ineffective')}</button>
        <button class="btn sm" type="button" data-kb-feedback="not_applicable">${tr('不适用', 'N/A')}</button>
        <button class="btn sm danger" type="button" data-kb-feedback="conflict">${tr('冲突', 'Conflict')}</button>
      </div>
      ${fuzzyMembers.length ? `<div class="lineage-grid">
        <div class="muted">${tr('折叠成员记忆', 'Folded Member Memories')} (${fuzzyMembers.length}):</div>
        ${fuzzyMembers.map((m) => {
          const mRec = m.member || {};
          const preview = String(mRec.content || mRec.snippet || '').replace(/\s+/g, ' ').trim().slice(0, 120);
          return `<div class="row-item" style="padding:4px 0;">
            <div class="chip-bar" style="gap:4px;align-items:center;">
              <button type="button" class="link-chip" data-open-kb="${escapeHtml(m.memberId)}">${escapeHtml(String(m.memberId).slice(0, 16))}</button>
              <span class="pill">${escapeHtml(tStatus(m.state || 'folded'))}</span>
              ${mRec.tier ? `<span class="pill">${escapeHtml(tTier(mRec.tier))}</span>` : ''}
            </div>
            ${preview ? `<div class="muted clamp-2" style="font-size:11px;margin-top:2px;">${escapeHtml(preview)}</div>` : ''}
          </div>`;
        }).join('')}
      </div>` : ''}
      ${parentFuzzyIds.length ? `<div class="lineage-grid">
        <div class="field-row">
          <span class="muted">${tr('归属模糊记忆', 'Parent Fuzzy')}:</span>
          ${parentFuzzyIds.map((fid) => `<button type="button" class="link-chip" data-open-kb="${escapeHtml(fid)}">${escapeHtml(String(fid).slice(0, 22))}</button>`).join('')}
        </div>
      </div>` : ''}
      ${backlinks.length ? `<div class="lineage-grid">
        <div class="field-row">
          <span class="muted">${tr('反向引用', 'Backlinks')}:</span>
          ${backlinks.map((bl) => `<button type="button" class="link-chip" data-open-kb="${escapeHtml(bl)}">${escapeHtml(bl)}</button>`).join('')}
        </div>
      </div>` : ''}
      ${lineageHtml ? `<div class="lineage-grid">${lineageHtml}</div>` : ''}
      ${(rec.sources && rec.sources.length) || sources.length ? `<div class="lineage-grid">
        <div class="muted">${tr('来源证据', 'Sources')}:</div>
        ${(rec.sources || []).map((src) => `<div class="mono muted" style="word-break:break-all;">• ${escapeHtml(src)}</div>`).join('')}
        ${sources.map((src) => `<div class="mono muted" style="word-break:break-all;">• ${escapeHtml(src.source_ref || src.session_id || JSON.stringify(src))}</div>`).join('')}
      </div>` : ''}
      ${history.length ? `<div class="lineage-grid">
        <div class="muted">${tr('修订历史', 'History')} (${history.length}):</div>
        ${history.slice(0, 5).map((h) => `<div class="muted" style="font-size:11px;"><span class="mono">v${h.version ?? '?'}</span>${h.reason ? ` · ${escapeHtml(h.reason)}` : ''} · <span class="mono">${escapeHtml(h.archivedAt || h.archived_at || h.updated_at || '')}</span>${h.content ? `<div class="muted clamp-2" style="padding-left:8px;">${escapeHtml(String(h.content).slice(0, 140))}</div>` : ''}</div>`).join('')}
      </div>` : ''}`;
}

function renderKbFormsHtml(wd, stagedCh) {
  const stagedHtml = stagedCh
    ? `<div class="drawer-card">
        <div class="card-head">
          <span class="card-title">${tr('待审 Wiki 草案对比', 'Staged Wiki Diff')} (${escapeHtml(tOp(stagedCh.operation || 'propose'))})</span>
          <button class="btn sm ghost" type="button" id="btn-close-staged">${tr('关闭', 'Close')}</button>
        </div>
        <div class="meta-line">
          <span>${escapeHtml(stagedCh.entry)}</span>
          <span>change:${escapeHtml(String(stagedCh.id || '').slice(0, 12))}</span>
          <span>${shortHash(stagedCh.beforeSha256)} → ${shortHash(stagedCh.afterSha256)}</span>
        </div>
        ${renderInlineDiff(stagedCh.before, stagedCh.after)}
        <div class="field-row" style="justify-content:flex-end;">
          <button class="btn sm" type="button" id="btn-staged-to-triage" data-tip="${tr('暂不立即写入，保留在「待处理」标签页稍后审核', 'Keep this staged proposal in the Inbox for later review')}">${tr('留待「待处理」', 'Keep in Inbox')}</button>
          <button class="btn sm primary" type="button" id="btn-staged-apply" ${state.runningKey === 'kb-staged-apply' ? 'disabled' : ''} data-tip="${tr('确认 Diff 无误，立即写入 wiki/ 并刷新索引', 'Approve this diff, write to wiki/, and refresh the index now')}">${state.runningKey === 'kb-staged-apply' ? tr('应用中…', 'Applying…') : tr('立即批准并应用', 'Approve & Apply')}</button>
        </div>
      </div>`
    : '';
  const createFormHtml = state.kbFormMode === 'episodic'
    ? `<form id="kb-create-episodic" class="card">
        <div class="card-head">
          <span class="card-title">${tr('新建情景记忆', 'New Episodic Memory')}</span>
          <button class="btn sm ghost" type="button" data-close-kb-form>${tr('取消', 'Cancel')}</button>
        </div>
        <div><label class="field-label">${tr('内容', 'Content')}</label><textarea class="textarea" name="content" placeholder="${tr('记录确认的决策、根因或验证过的方法…', 'Record confirmed decision, root cause, or verified method…')}" required></textarea></div>
        <div class="field-row">
          <select class="select" name="type" style="flex:1;">
            ${EPISODIC_MEMORY_TYPES.map((tp) => `<option value="${tp}">${escapeHtml(tEpiType(tp))}</option>`).join('')}
          </select>
          <input class="input" name="scene" placeholder="${tr('场景（如 debug）', 'Scene (e.g. debug)')}" value="debug" style="flex:1;" />
          <select class="select" name="scope" style="width:92px;">
            <option value="project" ${state.kbScope !== 'global' ? 'selected' : ''}>${tScope('project')}</option>
            <option value="global" ${state.kbScope === 'global' ? 'selected' : ''}>${tScope('global')}</option>
          </select>
        </div>
        ${isFeatureSupported('kbClassificationFields') ? `<div class="field-row">
          <input class="input" name="topic" placeholder="${tr('动态主题（可选，留空自动分类）', 'Topic (optional, auto-classified)')}" style="flex:1;" />
          <input class="input" name="tags" placeholder="${tr('标签（逗号分隔，可选）', 'Tags (comma-separated, optional)')}" style="flex:1;" />
        </div>` : ''}
        <div><input class="input" name="evidence" placeholder="${tr('来源证据（逗号分隔，如 file:src/worker.ts）', 'Evidence sources (comma-separated, e.g. file:src/worker.ts)')}" /></div>
        <div class="field-row" style="justify-content:flex-end;">
          <button class="btn sm ghost" type="button" data-close-kb-form>${tr('取消', 'Cancel')}</button>
          <button class="btn sm primary" type="submit">${tr('保存记忆', 'Save Memory')}</button>
        </div>
      </form>`
    : state.kbFormMode === 'wiki-propose'
    ? `<form id="kb-propose-wiki" class="card">
        <div class="card-head">
          <span class="card-title">${tr('提议 Wiki 变更（受治理暂存）', 'Propose Wiki Change (Governed Stage)')}</span>
          <button class="btn sm ghost" type="button" data-close-kb-form>${tr('取消', 'Cancel')}</button>
        </div>
        <div class="field-row">
          <select class="select" name="operation" id="wiki-op-select" style="width:96px;">
            ${['create', 'update', 'promote', 'retire'].map((op) => `<option value="${op}" ${wd.operation === op ? 'selected' : ''}>${escapeHtml(tOp(op))}</option>`).join('')}
          </select>
          <select class="select" name="mode" style="width:108px;">
            <option value="reference" ${wd.mode === 'reference' ? 'selected' : ''}>${tKind('reference')}</option>
            <option value="constraint" ${wd.mode === 'constraint' ? 'selected' : ''}>${tKind('constraint')}</option>
          </select>
          <select class="select" name="scope" style="width:90px;">
            <option value="project" ${wd.scope !== 'global' ? 'selected' : ''}>${tScope('project')}</option>
            <option value="global" ${wd.scope === 'global' ? 'selected' : ''}>${tScope('global')}</option>
          </select>
        </div>
        <div><label class="field-label">${tr('条目路径（entries/slug）', 'Entry Path (entries/slug)')}</label><input class="input mono" name="entry" placeholder="entries/my-topic" value="${escapeHtml(wd.entry || '')}" required /></div>
        ${wd.operation !== 'retire' ? `<div><label class="field-label">${tr('标题', 'Title')}</label><input class="input" name="title" placeholder="${tr('条目标题', 'Entry title')}" value="${escapeHtml(wd.title || '')}" ${wd.operation === 'create' ? 'required' : ''} /></div>
        <div class="field-row">
          <input class="input" name="categories" placeholder="${tr('分类（coding,arch,debug,test,review,learning,ui）', 'Categories (coding,arch,debug,test,review,learning,ui)')}" value="${escapeHtml(wd.categories || 'coding')}" />
          <input class="input" name="entryScope" placeholder="${tr('适用范围（project）', 'Scope (project)')}" value="${escapeHtml(wd.entryScope || 'project')}" />
        </div>
        <div><label class="field-label">${tr('正文（Markdown）', 'Body (Markdown)')}</label><textarea class="textarea" name="body" placeholder="${tr('附日期与代码锚点的事实/规范正文…', 'Facts or rules with dates and code anchors…')}" ${wd.operation === 'create' || wd.operation === 'update' ? 'required' : ''}>${escapeHtml(wd.body || '')}</textarea></div>` : ''}
        <div><input class="input" name="evidence" placeholder="${tr('证据锚点（必填，逗号分隔）', 'Evidence anchors (required, comma-separated)')}" value="${escapeHtml(wd.evidence || 'manual:evolve-studio')}" required /></div>
        <div class="field-row" style="justify-content:flex-end;">
          <button class="btn sm ghost" type="button" data-close-kb-form>${tr('取消', 'Cancel')}</button>
          <button class="btn sm primary" type="submit">${tr('生成草案', 'Stage Proposal')}</button>
        </div>
      </form>`
    : '';
  return { stagedHtml, createFormHtml };
}

function formatKbTopicBreakdown(tp) {
  if (!tp || typeof tp !== 'object') return '';
  const parts = [];
  if (tp.hot > 0) parts.push(`${tr('热', 'hot:')}${tp.hot}`);
  if (tp.warm > 0) parts.push(`${tr('温', 'warm:')}${tp.warm}`);
  if (tp.fuzzy > 0) parts.push(`${tr('模糊', 'fuzzy:')}${tp.fuzzy}`);
  if (tp.deep > 0) parts.push(`${tr('深层', 'deep:')}${tp.deep}`);
  return parts.join(' · ');
}

function renderKbTopicOptionsHtml(sortedTopics, filterText) {
  const q = String(filterText || '').trim().toLowerCase();
  const matched = sortedTopics.filter((tp) => {
    if (!tp || !tp.topic) return false;
    if (!q) return true;
    const raw = String(tp.topic).toLowerCase();
    const label = formatTopicLabel(tp.topic).toLowerCase();
    return raw.includes(q) || label.includes(q);
  });
  const rows = [];
  if (!q) {
    rows.push(`<button type="button" class="topic-option ${!state.kbTopic ? 'active' : ''}" data-kb-topic="" role="option" aria-selected="${!state.kbTopic ? 'true' : 'false'}">
      <span class="topic-option-main"><span class="topic-option-name">${tr('全部主题', 'All Topics')}</span></span>
      <span class="topic-option-count">${sortedTopics.length}</span>
    </button>`);
  }
  for (const tp of matched) {
    const display = formatTopicLabel(tp.topic);
    const breakdown = formatKbTopicBreakdown(tp);
    const active = state.kbTopic === tp.topic;
    rows.push(`<button type="button" class="topic-option ${active ? 'active' : ''}" data-kb-topic="${escapeHtml(tp.topic)}" data-tip="${escapeHtml(tp.topic)}" role="option" aria-selected="${active ? 'true' : 'false'}">
      <span class="topic-option-main">
        <span class="topic-option-name clamp-2">${escapeHtml(display)}</span>
        ${breakdown ? `<span class="topic-option-meta">${escapeHtml(breakdown)}</span>` : ''}
      </span>
      <span class="topic-option-count">${Number(tp.total) || 0}</span>
    </button>`);
  }
  if (!rows.length) {
    return `<div class="topic-empty">${tr('无匹配主题', 'No matching topics')}</div>`;
  }
  return rows.join('');
}

function buildKbCuratePrompt(visibleItems, kbScopeSummaryText) {
  const sampleItems = visibleItems.slice(0, 18).map((item) => {
    const itemId = String(item.rawId || item.id || '');
    const headline = shortLabel(formatKbTitle(item).replace(/\s+/g, ' '), 72);
    const kindTag = String(item.type || item.kind || item.storageKind || 'kb');
    const tierTag = item.tier ? `/${item.tier}` : '';
    return `- ${itemId} [${kindTag}${tierTag}] ${headline}`;
  });
  const more = Math.max(0, visibleItems.length - sampleItems.length);
  if (state.lang === 'en') {
    return [
      `Use ew-knowledge / ew-knowledge-curate to govern and clean up the current Knowledge Base view (${kbScopeSummaryText}).`,
      `Filters: scope=${state.kbScope || 'local'}, status=${state.kbStatus || 'active'}, kind=${state.kbKind || 'all'}, tier=${state.kbTier || 'top'}${state.kbTopic ? `, topic=${state.kbTopic}` : ''}${state.kbQuery ? `, query="${state.kbQuery}"` : ''}${state.kbWithinFuzzyId ? `, withinFuzzy=${state.kbWithinFuzzyId}` : ''}.`,
      '',
      sampleItems.length ? `Current page sample (${visibleItems.length} shown):` : 'No items currently listed under this filter.',
      ...sampleItems,
      more ? `- (+${more} more on this page)` : '',
      '',
      'Steps:',
      '1. Inspect the relevant entries (`evolve kb get <id> --resolved` / `evolve search`) and check for stale, duplicate, conflicting, or `needs_review` items.',
      '2. Propose concrete governance actions: merge/update Wiki entries via `evolve kb propose` (never write `wiki/entries/` directly); supersede/retire only conflicting or invalidated memories; for non-conflicting cold or redundant episodic memories, prefer `evolve kb consolidate --mode auto --dry-run` (fold without deleting originals).',
      `3. ${workspaceScratchGuardrail()}`,
      '4. Present a concise review table and wait for my confirmation before applying any changes.',
    ].filter(Boolean).join('\n');
  }
  return [
    `请按 ew-knowledge 与 ew-knowledge-curate 技能治理当前知识库视图（${kbScopeSummaryText}）。`,
    `当前筛选条件：scope=${state.kbScope || 'local'}，status=${state.kbStatus || 'active'}，kind=${state.kbKind || 'all'}，tier=${state.kbTier || 'top'}${state.kbTopic ? `，topic=${state.kbTopic}` : ''}${state.kbQuery ? `，query="${state.kbQuery}"` : ''}${state.kbWithinFuzzyId ? `，withinFuzzy=${state.kbWithinFuzzyId}` : ''}。`,
    '',
    sampleItems.length ? `当前页条目样本（本页 ${visibleItems.length} 条）：` : '当前筛选下暂无条目。',
    ...sampleItems,
    more ? `- （本页另有 ${more} 条）` : '',
    '',
    '请按以下步骤执行：',
    '1. 按需读取相关条目原文（`evolve kb get <id> --resolved` / `evolve search`），识别重复、冲突、过时或待复核（`needs_review`）的内容；',
    '2. 整理治理建议：Wiki 修订或合并走 `evolve kb propose` 提案（严禁直接写 `wiki/entries/`）；仅对冲突或已证伪记忆做替换退役（`--supersedes`），非冲突冷/冗余记忆优先用 `evolve kb consolidate --mode auto --dry-run` 聚簇折叠而不删除原文；',
    `3. ${workspaceScratchGuardrail()}`,
    '4. 先给我输出精简治理清单，等我确认后再执行写入、应用或折叠操作。',
  ].filter(Boolean).join('\n');
}

function renderKbTab(body, d, counts) {
  const items = (d && d.results) || [];
  const detail = state.kbDetail;
  const visibleItems = items.slice(0, 40);
  const detailMatchedInline = Boolean(detail && visibleItems.some((item) => matchesKbDetailEntry(detail, item.rawId || item.id)));
  const fallbackDetailHtml = (detail && !detailMatchedInline)
    ? `<div class="drawer-card">
        <div class="card-head">
          <span class="card-title clamp-2" style="flex:1;">${escapeHtml(detail.data && detail.data.record ? formatKbTitle(detail.data.record) : (detail.loading ? tr('条目详情', 'Entry Details') : tr('加载详情失败', 'Failed to load details')))}</span>
          <button class="btn sm ghost" type="button" id="btn-kb-detail-close">${tr('收起', 'Close')}</button>
        </div>
        ${renderKbDetailInner(detail)}
      </div>`
    : '';

  const wd = state.kbWikiDraft || { operation: 'create', mode: 'reference', scope: state.kbScope === 'global' ? 'global' : 'project', entry: '', title: '', categories: 'coding', entryScope: 'project', body: '', evidence: 'manual:evolve-studio' };
  const { stagedHtml, createFormHtml } = renderKbFormsHtml(wd, state.kbStagedChange);
  const pag = state.kbPagination;
  const ctxSum = state.kbContextSummary;
  const localKbTotal = counts
    ? (Number(counts.constraints) || 0) + (Number(counts.references) || 0) + (Number(counts.episodic) || 0)
    : 0;
  const activeSearchBackend = state.kbQuery && state.kbSearchBackend && state.kbSearchBackend.active
    ? String(state.kbSearchBackend.active)
    : '';
  const remoteSearchEmptyWarnHtml = (
    state.kbQuery
    && visibleItems.length === 0
    && activeSearchBackend
    && activeSearchBackend !== 'local'
    && localKbTotal > 0
  )
    ? `<div class="notice warn" data-kb-backend-warn="1">
        <div style="min-width:0;flex:1;">
          <div style="font-weight:600;margin-bottom:2px;">${tr(`检索后端 (${escapeHtml(activeSearchBackend)}) 返回 0 条结果`, `Search backend (${escapeHtml(activeSearchBackend)}) returned 0 hits`)}</div>
          <div class="muted">${tr(
            `本地知识库当前仍有 ${localKbTotal} 条记录未命中；请检查外部检索后端是否已完成同步，或切换回本地检索模式。`,
            `Local store still holds ${localKbTotal} record(s); verify external search backend sync or switch back to local retrieval.`,
          )}</div>
        </div>
      </div>`
    : '';
  const showTierControls = (state.kbKind === 'all' || state.kbKind === 'episodic') && isFeatureSupported('kbTierFilter');
  const topicList = Array.isArray(state.kbTopics) ? state.kbTopics : [];
  const sortedTopics = [...topicList].sort((a, b) => (Number(b && b.total) || 0) - (Number(a && a.total) || 0));
  const activeTopicDisplay = state.kbTopic ? formatTopicLabel(state.kbTopic, 22) : '';
  const showTopicPicker = showTierControls && !state.kbWithinFuzzyId && (sortedTopics.length > 0 || Boolean(state.kbTopic));
  const kbViewSummaryParts = [
    tScope(state.kbScope || 'local'),
    tStatus(state.kbStatus || 'active'),
    state.kbKind && state.kbKind !== 'all' ? tKind(state.kbKind) : tr('全部类型', 'All kinds'),
    state.kbTopic ? `${tr('主题', 'Topic')}:${shortLabel(state.kbTopic, 18)}` : '',
    state.kbQuery ? `${tr('词', 'Q')}:"${shortLabel(state.kbQuery, 16)}"` : '',
  ].filter(Boolean);
  const kbScopeSummaryText = kbViewSummaryParts.join(' · ');
  const kbCurateBtnHtml = renderSkillActionButton({
    id: 'kb-curate',
    label: tr('治理知识', 'Curate'),
    variant: 'primary',
    tip: tr(`拉起 Agent 按 ew-knowledge / curate 治理当前视图（${kbScopeSummaryText}）`, `Launch Agent to curate current KB view (${kbScopeSummaryText})`),
  });
  body.innerHTML = `
    ${renderNoticeBanner()}
    <div class="kb-filters">
      <form id="kb-form" class="search-row">
        <input id="kb-input" class="input" type="search" placeholder="${state.kbWithinFuzzyId ? tr('在此模糊记忆簇内搜索…', 'Search within this fuzzy cluster…') : tr('检索 Wiki 与工作记忆…', 'Search Wiki & episodic memory…')}" value="${escapeHtml(state.kbQuery)}" />
        <button class="btn" type="submit">${tr('搜索', 'Search')}</button>
      </form>
      ${state.kbWithinFuzzyId ? `<div class="notice ok" style="padding:6px 10px;">
        <div style="flex:1;min-width:0;">
          <span style="font-weight:600;">${tr('簇内下钻模式', 'Fuzzy Cluster Drill-Down')}:</span>
          <span class="mono">${escapeHtml(state.kbWithinFuzzyLabel || state.kbWithinFuzzyId)}</span>
        </div>
        <button class="btn sm ghost" type="button" id="btn-exit-fuzzy-drill">${tr('退出下钻', 'Exit Drill-Down')}</button>
      </div>` : ''}
      <div class="toolbar-row">
        <div class="chip-bar">
          <button type="button" class="chip ${state.kbSearchMode === 'merged' ? 'active' : ''}" data-kb-mode="merged">${tr('合并排序', 'Merged')}</button>
          <button type="button" class="chip ${state.kbSearchMode === 'context' ? 'active' : ''}" data-kb-mode="context" data-tip="${tr('模拟 Agent Knowledge Gate：按约束/参考/记忆三层返回当前上下文命中。', 'Simulates Agent Knowledge Gate: returns constraints, references, and episodic hits.')}">${tr('上下文门禁', 'Context Gate')}</button>
        </div>
        <div class="field-row">
          <select id="kb-status-select" class="select sm" style="width:94px;" aria-label="${tr('条目状态筛选', 'Filter by status')}">
            <option value="active" ${state.kbStatus === 'active' ? 'selected' : ''}>${tStatus('active')}</option>
            <option value="needs_review" ${state.kbStatus === 'needs_review' ? 'selected' : ''}>${tStatus('needs_review')}</option>
            <option value="deprecated" ${state.kbStatus === 'deprecated' ? 'selected' : ''}>${tStatus('deprecated')}</option>
            <option value="all" ${state.kbStatus === 'all' ? 'selected' : ''}>${tStatus('all')}</option>
          </select>
          <select id="kb-scope-select" class="select sm" style="width:94px;" aria-label="${tr('知识库作用域', 'Knowledge scope')}">
            <option value="local" ${state.kbScope === 'local' ? 'selected' : ''}>${tScope('local')}</option>
            <option value="project" ${state.kbScope === 'project' ? 'selected' : ''}>${tScope('project')}</option>
            <option value="global" ${state.kbScope === 'global' ? 'selected' : ''}>${tScope('global')}</option>
          </select>
        </div>
      </div>
      <div class="toolbar-row">
        <div class="chip-bar">
          ${[
            { id: 'all', label: tr('全部', 'All') },
            { id: 'constraint', label: tKind('constraint') },
            { id: 'reference', label: tKind('reference') },
            { id: 'episodic', label: tKind('episodic') },
          ].map((k) => `<button type="button" class="chip ${state.kbKind === k.id ? 'active' : ''}" data-kb-kind="${k.id}">${k.label}</button>`).join('')}
        </div>
        <div class="field-row">
          ${kbCurateBtnHtml}
          <button class="btn sm" type="button" id="btn-new-episodic" data-tip="${tr('手动录入一条情景记忆（经验、决策或已验证修复）', 'Manually record an episodic memory (decision, root cause, or verified fix)')}">${tr('+ 新建记忆', '+ Memory')}</button>
          <button class="btn sm" type="button" id="btn-new-wiki" data-tip="${tr('起草受治理的 Wiki 变更草案（走 propose → 审核 → apply 流程）', 'Draft a governed Wiki change proposal (propose → review → apply)')}">${tr('+ 提议 Wiki', '+ Wiki')}</button>
        </div>
      </div>
      ${showTierControls && !state.kbWithinFuzzyId ? `<div class="kb-subbar">
        <div class="kb-tier-group">
          <span class="kb-filter-label">${tr('层级', 'Tier')}</span>
          <div class="tier-pills" role="group" aria-label="${tr('记忆层级筛选', 'Memory tier filter')}">
            ${[
              { id: 'top', label: tTier('top') },
              { id: 'hot', label: tTier('hot') },
              { id: 'warm', label: tTier('warm') },
              { id: 'fuzzy', label: tTier('fuzzy') },
              { id: 'deep', label: tTier('deep') },
              { id: 'all', label: tTier('all') },
            ].map((t) => `<button type="button" class="tier-pill ${state.kbTier === t.id ? 'active' : ''}" data-kb-tier="${t.id}" aria-pressed="${state.kbTier === t.id ? 'true' : 'false'}">${t.label}</button>`).join('')}
          </div>
        </div>
        ${(showTopicPicker || state.kbQuery) ? `<div class="kb-subbar-right">
          ${state.kbQuery ? `<label class="check-label" style="font-size:11px;" data-tip="${tr('搜索命中模糊记忆时自动展开最相关的折叠成员。', 'Automatically expand top matching folded members for fuzzy hits.')}">
            <input type="checkbox" id="kb-expand-fuzzy" ${state.kbExpandFuzzy ? 'checked' : ''} /> ${tr('展开模糊成员', 'Expand fuzzy')}
          </label>` : ''}
          ${showTopicPicker ? `<div id="kb-topic-picker" class="topic-picker ${state.kbTopic ? 'has-value' : ''}">
            <button type="button" id="kb-topic-trigger" class="topic-trigger ${state.kbTopicDropdownOpen ? 'open' : ''} ${state.kbTopic ? 'active-val' : ''}" aria-haspopup="listbox" aria-expanded="${state.kbTopicDropdownOpen ? 'true' : 'false'}" ${state.kbTopic ? `data-tip="${escapeHtml(state.kbTopic)}"` : ''}>
              <span class="topic-trigger-prefix">${tr('主题', 'Topic')}</span>
              <span class="topic-trigger-label">${state.kbTopic ? escapeHtml(activeTopicDisplay) : tr('全部', 'All')}</span>
              ${!state.kbTopic && sortedTopics.length ? `<span class="topic-trigger-count">${sortedTopics.length}</span>` : ''}
              ${KB_TOPIC_CARET_SVG}
            </button>
            ${state.kbTopic ? `<button type="button" id="kb-topic-clear" class="topic-clear" aria-label="${tr('清除主题筛选', 'Clear topic filter')}" data-tip="${tr('清除主题筛选', 'Clear topic filter')}">×</button>` : ''}
            ${state.kbTopicDropdownOpen ? `<div id="kb-topic-popover" class="topic-popover" role="listbox" aria-label="${tr('按主题筛选', 'Filter by topic')}">
              <div class="topic-popover-head">
                <input id="kb-topic-search" class="input" type="search" placeholder="${tr('搜索主题…', 'Filter topics…')}" value="${escapeHtml(state.kbTopicFilter)}" autocomplete="off" />
              </div>
              <div id="kb-topic-list" class="topic-popover-list">
                ${renderKbTopicOptionsHtml(sortedTopics, state.kbTopicFilter)}
              </div>
            </div>` : ''}
          </div>` : ''}
        </div>` : ''}
      </div>` : ''}
    </div>
    ${ctxSum ? `<div class="ctx-summary">${tr('上下文门禁', 'Context Gate')}: ${ctxSum.constraints} ${tKind('constraint')} / ${ctxSum.references} ${tKind('reference')} / ${ctxSum.episodic} ${tKind('episodic')}${ctxSum.notice ? ` · ${escapeHtml(ctxSum.notice)}` : ''}</div>` : ''}
    ${remoteSearchEmptyWarnHtml}
    ${stagedHtml}
    ${createFormHtml}
    ${fallbackDetailHtml}
    <div class="card" id="kb-items-card">
      <div class="card-head">
        <span class="card-title">${tr('知识条目', 'Knowledge Items')}</span>
        <div style="display:flex;gap:4px;align-items:center;">
          ${pag && (pag.previousPage || pag.nextPage) ? `
            <button class="btn sm ghost" type="button" id="btn-kb-prev" data-kb-page-dir="prev" ${pag.previousPage ? '' : 'disabled'}>${tr('上一页', 'Prev')}</button>
            <span class="pill">P${pag.page || state.kbPage}</span>
            <button class="btn sm ghost" type="button" id="btn-kb-next" data-kb-page-dir="next" ${pag.nextPage ? '' : 'disabled'}>${tr('下一页', 'Next')}</button>
          ` : ''}
          <span class="pill">${items.length}</span>
        </div>
      </div>
      ${visibleItems.length ? visibleItems.map((item) => {
        const itemId = item.rawId || item.id;
        const headline = formatKbTitle(item);
        const isFuzzyItem = item.recordKind === 'fuzzy' || item.tier === 'fuzzy';
        const badge = isFuzzyItem
          ? (typeof item.fuzzyMemberCount === 'number' ? `${tKind('fuzzy')} · ${item.fuzzyMemberCount}` : tKind('fuzzy'))
          : (tEpiType(item.type) || tKind(item.kind || item.storageKind) || 'kb');
        const tierPill = !isFuzzyItem && (item.tier === 'warm' || item.tier === 'deep')
          ? `<span class="pill">${escapeHtml(tTier(item.tier))}</span>`
          : '';
        const topicPill = item.topic ? `<span class="pill" data-tip="${escapeHtml(item.topic)}">${escapeHtml(formatTopicLabel(item.topic, 18))}</span>` : '';
        const isOpen = matchesKbDetailEntry(detail, itemId);
        const expandedPreview = !isOpen && Array.isArray(item.expandedMembers) && item.expandedMembers.length
          ? `<div style="margin-top:4px;padding-left:8px;border-left:2px solid var(--border);">
              ${item.expandedMembers.slice(0, 3).map((em) => `<div class="muted clamp-2" style="font-size:11px;">↳ <span class="mono">${escapeHtml(String(em.rawId || em.id).slice(0, 12))}</span>: ${escapeHtml(String(em.content || em.snippet || '').slice(0, 100))}</div>`).join('')}
            </div>`
          : '';
        return `<div class="row-item accordion ${isOpen ? 'expanded' : ''}">
          <div class="row-main row-toggle" data-kb-id="${escapeHtml(itemId)}" data-kb-scope="${escapeHtml(item.scope || state.kbScope)}" data-kb-kind="${escapeHtml(item.kind || '')}" aria-expanded="${isOpen ? 'true' : 'false'}">
            <div class="row-body">
              <span class="row-title clamp-2">${escapeHtml(headline)}</span>
              ${isOpen ? '' : `<div class="muted clamp-2" style="font-size:11.5px;">${escapeHtml((item.snippet || item.content || '').slice(0, 160))}</div>`}
              ${expandedPreview}
            </div>
            <div class="row-aside">
              <span class="pill ${isFuzzyItem ? 'warn' : ''}">${escapeHtml(badge)}</span>
              ${tierPill}
              ${topicPill}
              ${item.scope && item.scope !== 'project' ? `<span class="pill">${escapeHtml(tScope(item.scope))}</span>` : ''}
              ${KB_CHEVRON_SVG}
            </div>
          </div>
          ${isOpen ? `<div class="row-expand">${renderKbDetailInner(detail)}</div>` : ''}
        </div>`;
      }).join('') : `<div class="muted">${tr('暂无匹配的知识条目', 'No matching knowledge records')}</div>`}
      ${pag && (pag.previousPage || pag.nextPage) ? `<div class="card-foot">
        <span class="muted mono" style="font-size:11px;">${tr(`第 ${pag.page || state.kbPage} 页 · 本页 ${items.length} 条`, `Page ${pag.page || state.kbPage} · ${items.length} items`)}</span>
        <div style="display:flex;gap:4px;align-items:center;">
          <button class="btn sm ghost" type="button" data-kb-page-dir="prev" ${pag.previousPage ? '' : 'disabled'}>${tr('上一页', 'Prev')}</button>
          <span class="pill">P${pag.page || state.kbPage}</span>
          <button class="btn sm ghost" type="button" data-kb-page-dir="next" ${pag.nextPage ? '' : 'disabled'}>${tr('下一页', 'Next')}</button>
        </div>
      </div>` : ''}
    </div>`;

  bindKbTabEvents(body, { visibleItems, kbScopeSummaryText, sortedTopics, wd, pag });
}

function bindKbTabEvents(body, ctx) {
  const { visibleItems, kbScopeSummaryText, sortedTopics, wd, pag } = ctx;
  bindNoticeClose();
  bindSkillActionButtons(body, {
    'kb-curate': () => {
      openLaunchAgentModal({
        title: tr('Agent 治理知识库', 'Curate Knowledge Base w/ Agent'),
        scopeLabel: `${kbScopeSummaryText}（${tr(`本页 ${visibleItems.length} 条`, `${visibleItems.length} shown`)}）`,
        prompt: buildKbCuratePrompt(visibleItems, kbScopeSummaryText),
      });
    },
  });
  $('kb-form').addEventListener('submit', (e) => {
    e.preventDefault();
    state.kbQuery = $('kb-input').value.trim();
    state.kbPage = 1;
    void loadActiveTab();
  });
  $('kb-input').addEventListener('search', () => {
    if (!$('kb-input').value.trim() && state.kbQuery) {
      state.kbQuery = '';
      state.kbPage = 1;
      void loadActiveTab();
    }
  });
  body.querySelectorAll('[data-kb-mode]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.kbSearchMode = btn.dataset.kbMode === 'context' ? 'context' : 'merged';
      state.kbPage = 1;
      if (state.kbQuery) void loadActiveTab();
      else renderBody();
    });
  });
  $('kb-status-select').addEventListener('change', (e) => {
    state.kbStatus = e.target.value;
    state.kbPage = 1;
    void loadActiveTab();
  });
  $('kb-scope-select').addEventListener('change', (e) => {
    state.kbScope = e.target.value;
    state.kbTopicDropdownOpen = false;
    state.kbTopicFilter = '';
    state.kbPage = 1;
    void loadActiveTab();
  });
  body.querySelectorAll('[data-kb-kind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.kbKind = btn.dataset.kbKind;
      state.kbTopicDropdownOpen = false;
      state.kbTopicFilter = '';
      state.kbPage = 1;
      void loadActiveTab();
    });
  });
  body.querySelectorAll('[data-kb-tier]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.kbTier = btn.dataset.kbTier || 'top';
      state.kbTopicDropdownOpen = false;
      state.kbTopicFilter = '';
      state.kbPage = 1;
      void loadActiveTab();
    });
  });
  const topicTrigger = $('kb-topic-trigger');
  if (topicTrigger) {
    topicTrigger.addEventListener('click', (e) => {
      e.stopPropagation();
      hideTooltip();
      state.kbTopicDropdownOpen = !state.kbTopicDropdownOpen;
      if (!state.kbTopicDropdownOpen) state.kbTopicFilter = '';
      renderBody();
    });
  }
  const topicClear = $('kb-topic-clear');
  if (topicClear) {
    topicClear.addEventListener('click', (e) => {
      e.stopPropagation();
      hideTooltip();
      state.kbTopic = '';
      state.kbTopicDropdownOpen = false;
      state.kbTopicFilter = '';
      state.kbPage = 1;
      void loadActiveTab();
    });
  }
  const topicPopover = $('kb-topic-popover');
  const topicSearch = $('kb-topic-search');
  const topicListEl = $('kb-topic-list');
  if (state.kbTopicDropdownOpen && topicPopover) {
    if (typeof topicPopover.getBoundingClientRect === 'function') {
      const rect = topicPopover.getBoundingClientRect();
      if (rect && rect.left < 8) {
        topicPopover.classList.add('align-left');
      }
    }
    if (topicSearch) {
      if (typeof topicSearch.focus === 'function') {
        requestAnimationFrame(() => topicSearch.focus());
      }
      topicSearch.addEventListener('input', (e) => {
        state.kbTopicFilter = e.target.value || '';
        if (topicListEl) topicListEl.innerHTML = renderKbTopicOptionsHtml(sortedTopics, state.kbTopicFilter);
      });
      topicSearch.addEventListener('keydown', (e) => {
        if (e.key === 'ArrowDown' && topicListEl) {
          e.preventDefault();
          const first = topicListEl.querySelector('[data-kb-topic]');
          if (first && typeof first.focus === 'function') first.focus();
        } else if (e.key === 'Enter' && topicListEl) {
          e.preventDefault();
          const first = topicListEl.querySelector('[data-kb-topic]');
          if (first) first.click();
        }
      });
    }
    if (topicListEl) {
      topicListEl.addEventListener('click', (e) => {
        const btn = e.target && e.target.closest ? e.target.closest('[data-kb-topic]') : null;
        if (!btn) return;
        state.kbTopic = btn.dataset.kbTopic || '';
        state.kbTopicDropdownOpen = false;
        state.kbTopicFilter = '';
        state.kbPage = 1;
        void loadActiveTab();
      });
      topicListEl.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
        const opts = Array.from(topicListEl.querySelectorAll('[data-kb-topic]'));
        if (!opts.length) return;
        const idx = opts.indexOf(document.activeElement);
        e.preventDefault();
        if (e.key === 'ArrowDown') {
          const next = opts[(idx + 1 + opts.length) % opts.length];
          if (next && typeof next.focus === 'function') next.focus();
        } else {
          if (idx <= 0 && topicSearch && typeof topicSearch.focus === 'function') {
            topicSearch.focus();
          } else {
            const prev = opts[(idx - 1 + opts.length) % opts.length];
            if (prev && typeof prev.focus === 'function') prev.focus();
          }
        }
      });
    }
  }
  const expandFuzzyCb = $('kb-expand-fuzzy');
  if (expandFuzzyCb) {
    expandFuzzyCb.addEventListener('change', (e) => {
      state.kbExpandFuzzy = Boolean(e.target.checked);
      if (state.kbQuery) void loadActiveTab();
    });
  }
  const exitDrillBtn = $('btn-exit-fuzzy-drill');
  if (exitDrillBtn) {
    exitDrillBtn.addEventListener('click', () => {
      state.kbWithinFuzzyId = '';
      state.kbWithinFuzzyLabel = '';
      state.kbPage = 1;
      void loadActiveTab();
    });
  }
  body.querySelectorAll('[data-drill-fuzzy]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      state.kbWithinFuzzyId = btn.dataset.drillFuzzy || '';
      state.kbWithinFuzzyLabel = btn.dataset.drillLabel || state.kbWithinFuzzyId;
      state.kbDetail = null;
      state.kbPage = 1;
      void loadActiveTab();
    });
  });
  body.querySelectorAll('[data-kb-page-dir]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const dir = btn.dataset.kbPageDir;
      const targetPage = dir === 'prev' ? (pag && pag.previousPage) : (pag && pag.nextPage);
      if (!targetPage) return;
      state.kbPage = targetPage;
      const cardEl = $('kb-items-card');
      if (cardEl && typeof cardEl.scrollIntoView === 'function') {
        cardEl.scrollIntoView({ block: 'start' });
      } else if (body && typeof body.scrollTop === 'number') {
        body.scrollTop = 0;
      }
      void loadActiveTab();
    });
  });
  $('btn-new-episodic').addEventListener('click', () => {
    state.kbStagedChange = null;
    state.kbFormMode = state.kbFormMode === 'episodic' ? null : 'episodic';
    renderBody();
  });
  $('btn-new-wiki').addEventListener('click', () => {
    state.kbStagedChange = null;
    state.kbWikiDraft = {
      operation: 'create',
      mode: 'reference',
      scope: state.kbScope === 'global' ? 'global' : 'project',
      entry: 'entries/',
      title: '',
      categories: 'coding',
      entryScope: 'project',
      body: '',
      evidence: 'manual:evolve-studio',
    };
    state.kbFormMode = state.kbFormMode === 'wiki-propose' ? null : 'wiki-propose';
    renderBody();
  });
  body.querySelectorAll('[data-wiki-quick]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const rec = state.kbDetail && state.kbDetail.data && state.kbDetail.data.record;
      if (!rec) return;
      const op = btn.dataset.wikiQuick || 'update';
      state.kbStagedChange = null;
      state.kbWikiDraft = {
        operation: op,
        mode: op === 'promote' ? 'constraint' : (rec.kind === 'constraint' ? 'constraint' : 'reference'),
        scope: rec.scope === 'global' ? 'global' : 'project',
        entry: rec.rawId || rec.id || 'entries/',
        title: rec.title || '',
        categories: (rec.categories || []).join(', ') || 'coding',
        entryScope: (rec.entryScope || []).join(', ') || 'project',
        body: rec.content || '',
        evidence: (rec.sources || []).join(', ') || 'manual:evolve-studio',
      };
      state.kbFormMode = 'wiki-propose';
      renderBody();
    });
  });
  body.querySelectorAll('[data-open-file]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      void openFileInOrca(btn.dataset.openFile);
    });
  });
  const wikiOpSel = $('wiki-op-select');
  if (wikiOpSel) {
    wikiOpSel.addEventListener('change', () => {
      const form = $('kb-propose-wiki');
      if (form) {
        const fd = new FormData(form);
        state.kbWikiDraft = {
          operation: wikiOpSel.value,
          mode: String(fd.get('mode') || wd.mode || 'reference'),
          scope: String(fd.get('scope') || wd.scope || 'project'),
          entry: String(fd.get('entry') || wd.entry || ''),
          title: fd.has('title') ? String(fd.get('title') || '') : (wd.title || ''),
          categories: fd.has('categories') ? String(fd.get('categories') || '') : (wd.categories || 'coding'),
          entryScope: fd.has('entryScope') ? String(fd.get('entryScope') || '') : (wd.entryScope || 'project'),
          body: fd.has('body') ? String(fd.get('body') || '') : (wd.body || ''),
          evidence: String(fd.get('evidence') || wd.evidence || 'manual:evolve-studio'),
        };
      }
      renderBody();
    });
  }
  body.querySelectorAll('[data-close-kb-form]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.kbFormMode = null;
      renderBody();
    });
  });
  const closeStagedBtn = $('btn-close-staged');
  if (closeStagedBtn) {
    closeStagedBtn.addEventListener('click', () => {
      state.kbStagedChange = null;
      renderBody();
    });
  }
  const stagedTriageBtn = $('btn-staged-to-triage');
  if (stagedTriageBtn) {
    stagedTriageBtn.addEventListener('click', () => {
      state.kbStagedChange = null;
      state.tab = 'triage';
      state.triageFilter = 'changes';
      renderTabs();
      void loadActiveTab();
    });
  }
  const stagedApplyBtn = $('btn-staged-apply');
  if (stagedApplyBtn && state.kbStagedChange) {
    stagedApplyBtn.addEventListener('click', async () => {
      const ch = state.kbStagedChange;
      state.runningKey = 'kb-staged-apply';
      state.notice = null;
      renderBody();
      try {
        const res = await api('POST', '/api/v1/wiki/apply', {
          body: {
            id: ch.id,
            scope: ch._scope === 'global' ? 'global' : 'project',
            expectedBaselineSha256: ch.beforeSha256 ?? null,
          },
        });
        state.kbStagedChange = null;
        state.runningKey = null;
        state.notice = {
          tone: 'ok',
          title: tr(`已发布 Wiki 条目 ${(res && res.entry) || ch.entry}`, `Published Wiki entry ${(res && res.entry) || ch.entry}`),
          detail: res && res.replayed ? tr('此前已应用（幂等重放）', 'Already applied (idempotent replay)') : `change:${String(ch.id || '').slice(0, 12)}`,
        };
        await refreshAll();
      } catch (err) {
        state.runningKey = null;
        state.notice = { tone: 'err', title: tr('应用 Wiki 草案失败', 'Failed to apply Wiki proposal'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      } finally {
        state.runningKey = null;
      }
    });
  }
  const epForm = $('kb-create-episodic');
  if (epForm) {
    epForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(epForm);
      const content = String(fd.get('content') || '').trim();
      if (!content) return;
      const evidenceRaw = String(fd.get('evidence') || '').trim();
      const sources = evidenceRaw ? evidenceRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
      const sceneVal = String(fd.get('scene') || '').trim();
      const topicVal = String(fd.get('topic') || '').trim();
      const tagsRaw = String(fd.get('tags') || '').trim();
      const tags = tagsRaw ? tagsRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
      try {
        await api('POST', '/api/v1/kb/episodic', {
          body: {
            content,
            type: String(fd.get('type') || 'work_fact'),
            ...(sceneVal ? { scene: sceneVal } : {}),
            ...(topicVal ? { topic: topicVal } : {}),
            ...(tags.length ? { tags } : {}),
            scope: String(fd.get('scope') || 'project'),
            ...(sources.length ? { sources } : {}),
          },
        });
        state.kbFormMode = null;
        state.notice = { tone: 'ok', title: tr('已保存情景记忆', 'Episodic memory saved'), detail: content.slice(0, 120) };
        await refreshAll();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('保存记忆失败', 'Failed to save memory'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      }
    });
  }
  const wikiForm = $('kb-propose-wiki');
  if (wikiForm) {
    wikiForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(wikiForm);
      const operation = String(fd.get('operation') || 'create');
      const scopeVal = String(fd.get('scope') || 'project') === 'global' ? 'global' : 'project';
      const entry = String(fd.get('entry') || '').trim();
      const title = String(fd.get('title') || '').trim();
      const bodyText = String(fd.get('body') || '').trim();
      const evidence = String(fd.get('evidence') || '').split(',').map((s) => s.trim()).filter(Boolean);
      const categories = String(fd.get('categories') || '').split(',').map((s) => s.trim()).filter(Boolean);
      const entryScope = String(fd.get('entryScope') || '').split(',').map((s) => s.trim()).filter(Boolean);
      if (!entry || !evidence.length) return;
      try {
        const res = await api('POST', '/api/v1/wiki/propose', {
          body: {
            operation,
            ...(operation === 'create' || operation === 'update' ? { mode: String(fd.get('mode') || 'reference') } : {}),
            scope: scopeVal,
            entry,
            ...(operation !== 'retire' && title ? { title } : {}),
            ...(operation !== 'retire' && categories.length ? { categories } : {}),
            ...(operation !== 'retire' && entryScope.length ? { entryScope } : {}),
            ...(operation !== 'retire' && bodyText ? { body: bodyText } : {}),
            evidence,
          },
        });
        state.kbFormMode = null;
        state.kbStagedChange = res && typeof res === 'object' ? { ...res, _scope: scopeVal } : null;
        state.notice = {
          tone: 'ok',
          title: tr('Wiki 变更草案已生成，请核对 Diff 后批准应用', 'Wiki proposal staged — review diff and apply'),
          detail: `${entry} (change:${String((res && res.id) || '').slice(0, 12)})`,
        };
        await refreshAll();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('提交 Wiki 提案失败', 'Failed to stage Wiki proposal'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      }
    });
  }
  body.querySelectorAll('[data-kb-id]').forEach((el) => {
    el.addEventListener('click', () => {
      const clickedId = el.dataset.kbId;
      if (matchesKbDetailEntry(state.kbDetail, clickedId)) {
        state.kbDetail = null;
        renderBody();
        return;
      }
      void openKbItem({
        id: clickedId,
        scope: el.dataset.kbScope || state.kbScope,
        kind: el.dataset.kbKind || undefined,
      });
    });
  });
  body.querySelectorAll('[data-open-kb]').forEach((el) => {
    el.addEventListener('click', () => {
      void openKbItem({ id: el.dataset.openKb, scope: state.kbScope });
    });
  });
  const closeDetailBtn = $('btn-kb-detail-close');
  if (closeDetailBtn) {
    closeDetailBtn.addEventListener('click', () => {
      state.kbDetail = null;
      renderBody();
    });
  }
  const editBtn = $('btn-kb-edit');
  if (editBtn && state.kbDetail) {
    editBtn.addEventListener('click', () => {
      state.kbDetail.editing = !state.kbDetail.editing;
      state.kbDetail.confirmDelete = false;
      renderBody();
    });
  }
  const editCancelBtn = $('btn-kb-edit-cancel');
  if (editCancelBtn && state.kbDetail) {
    editCancelBtn.addEventListener('click', () => {
      state.kbDetail.editing = false;
      renderBody();
    });
  }
  const editForm = $('kb-edit-form');
  if (editForm && state.kbDetail && state.kbDetail.data && state.kbDetail.data.record) {
    editForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const rec = state.kbDetail.data.record;
      const fd = new FormData(editForm);
      const content = String(fd.get('content') || '').trim();
      if (!content) return;
      const sceneVal = String(fd.get('scene') || '').trim();
      const topicVal = String(fd.get('topic') || '').trim();
      const tagsRaw = String(fd.get('tags') || '').trim();
      const tags = tagsRaw ? tagsRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
      const sourcesRaw = String(fd.get('sources') || '').trim();
      const sources = sourcesRaw ? sourcesRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
      try {
        await api('POST', '/api/v1/kb/episodic/update', {
          body: {
            id: rec.rawId || rec.id,
            content,
            type: String(fd.get('type') || rec.type || 'work_fact'),
            ...(sceneVal ? { scene: sceneVal } : {}),
            ...(topicVal ? { topic: topicVal } : {}),
            ...(tags.length ? { tags } : {}),
            ...(sources.length ? { sources } : {}),
            layerScope: rec.scope === 'global' ? 'global' : 'project',
          },
        });
        state.notice = { tone: 'ok', title: tr('记忆已更新', 'Memory updated'), detail: (rec.rawId || rec.id).slice(0, 12) };
        await openKbItem({ id: rec.rawId || rec.id, scope: rec.scope || state.kbScope, kind: 'episodic' });
        void loadActiveTab();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('更新记忆失败', 'Failed to update memory'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      }
    });
  }
  const delToggleBtn = $('btn-kb-del-toggle');
  if (delToggleBtn && state.kbDetail) {
    delToggleBtn.addEventListener('click', () => {
      state.kbDetail.confirmDelete = !state.kbDetail.confirmDelete;
      state.kbDetail.editing = false;
      renderBody();
    });
  }
  const delCancelBtn = $('btn-kb-del-cancel');
  if (delCancelBtn && state.kbDetail) {
    delCancelBtn.addEventListener('click', () => {
      state.kbDetail.confirmDelete = false;
      renderBody();
    });
  }
  const delConfirmBtn = $('btn-kb-del-confirm');
  if (delConfirmBtn && state.kbDetail && state.kbDetail.data && state.kbDetail.data.record) {
    delConfirmBtn.addEventListener('click', async () => {
      const rec = state.kbDetail.data.record;
      try {
        await api('POST', '/api/v1/kb/episodic/delete', {
          body: {
            id: rec.rawId || rec.id,
            layerScope: rec.scope === 'global' ? 'global' : 'project',
          },
        });
        state.kbDetail = null;
        state.notice = { tone: 'ok', title: tr('记忆已删除', 'Memory deleted'), detail: tr('旧版本已归档至 memory_history', 'Previous version archived to memory_history') };
        await refreshAll();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('删除记忆失败', 'Failed to delete memory'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      }
    });
  }
  body.querySelectorAll('[data-kb-feedback]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!state.kbDetail || !state.kbDetail.data || !state.kbDetail.data.record) return;
      const rec = state.kbDetail.data.record;
      const outcome = btn.dataset.kbFeedback;
      btn.disabled = true;
      try {
        await api('POST', '/api/v1/kb/feedback', {
          body: {
            id: rec.rawId || rec.id,
            outcome,
            scope: rec.scope || state.kbScope,
          },
        });
        state.notice = { tone: 'ok', title: tr(`已记录反馈 (${tStatus(outcome)})`, `Feedback recorded (${tStatus(outcome)})`), detail: rec.title || rec.id };
        if ((outcome === 'adopted' || outcome === 'helpful') && (rec.kind === 'episodic' || rec.storageKind === 'memory')) {
          await openKbItem({ id: rec.rawId || rec.id, scope: rec.scope || state.kbScope, kind: 'episodic' });
          void loadActiveTab();
        } else {
          renderBody();
        }
      } catch (err) {
        state.notice = { tone: 'err', title: tr('记录反馈失败', 'Failed to record feedback'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      }
    });
  });
  return;
}

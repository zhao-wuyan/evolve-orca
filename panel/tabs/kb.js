function renderKbTab(body, d, counts) {
  const items = (d && d.results) || [];
  const detail = state.kbDetail;
  const renderLineageRow = (label, rows, idPicker) => {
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
  };
  const CHEVRON_SVG = '<svg class="row-chevron" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="4 6 8 10 12 6"/></svg>';
  const renderKbDetailInner = () => {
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
      renderLineageRow(tr('取代', 'Supersedes'), lineage.supersedes, (r) => r.target_id || r.to_id || r.id),
      renderLineageRow(tr('被取代', 'Superseded by'), lineage.superseded_by, (r) => r.source_id || r.from_id || r.id),
      renderLineageRow(tr('合并', 'Merges'), lineage.merges, (r) => r.target_id || r.to_id || r.id),
      renderLineageRow(tr('并入', 'Merged into'), lineage.merged_into, (r) => r.source_id || r.from_id || r.id),
      renderLineageRow(tr('晋升至', 'Promotes to'), lineage.promotes_to, (r) => r.target_id || r.to_id || r.id),
      renderLineageRow(tr('晋升自', 'Promoted from'), lineage.promoted_from, (r) => r.source_id || r.from_id || r.id),
      renderLineageRow(tr('关联冲突', 'Conflicts'), lineage.conflicts, (r) => r.right_id === recId ? r.left_id : (r.right_id || r.left_id)),
    ].filter(Boolean).join('');
    return `
      <div class="card-head">
        <div class="meta-line" style="flex:1;">
          <span class="pill ${statusPillClass(rec.status)}">${escapeHtml(tKind(rec.kind || rec.storageKind || 'kb'))}</span>
          <span>${escapeHtml([tScope(rec.scope || 'project'), tStatus(rec.status || 'active'), tEpiType(rec.type), rec.scene, rec.version ? `v${rec.version}` : ''].filter(Boolean).join(' · '))}</span>
          ${(rec.categories || []).map((cat) => `<span class="pill">${escapeHtml(cat)}</span>`).join('')}
        </div>
        <div style="display:flex;gap:4px;flex-shrink:0;flex-wrap:wrap;justify-content:flex-end;">
          ${isEpisodic ? `<button class="btn sm" type="button" id="btn-kb-edit">${detail.editing ? tr('取消编辑', 'Cancel') : tr('编辑', 'Edit')}</button>` : ''}
          ${isEpisodic ? `<button class="btn sm danger" type="button" id="btn-kb-del-toggle">${tr('删除', 'Delete')}</button>` : ''}
          ${!isEpisodic && rec.scope === 'project' ? `<button class="btn sm ghost" type="button" data-open-file="wiki/${escapeHtml(recId)}.md">${tr('打开文件', 'Open File')}</button>` : ''}
          ${!isEpisodic ? `<button class="btn sm" type="button" data-wiki-quick="update">${tr('起草更新', 'Update')}</button>` : ''}
          ${!isEpisodic && rec.kind === 'reference' ? `<button class="btn sm primary" type="button" data-wiki-quick="promote">${tr('晋升约束', 'Promote')}</button>` : ''}
          ${!isEpisodic && rec.status !== 'deprecated' ? `<button class="btn sm danger" type="button" data-wiki-quick="retire">${tr('起草退役', 'Retire')}</button>` : ''}
        </div>
      </div>
      <div class="muted mono" style="word-break:break-all;font-size:10.5px;">ID ${escapeHtml(recId)}${rec.authority ? ` · ${escapeHtml(rec.authority)}` : ''}</div>
      ${detail.confirmDelete ? `<div class="inline-form">
        <div style="color:var(--danger);font-weight:500;">${tr('确认删除这条情景记忆？（历史版本会归档至 memory_history）', 'Delete this episodic memory? (Previous versions stay archived in memory_history)')}</div>
        <div class="field-row" style="justify-content:flex-end;">
          <button class="btn sm" type="button" id="btn-kb-del-cancel">${tr('取消', 'Cancel')}</button>
          <button class="btn sm danger" type="button" id="btn-kb-del-confirm">${tr('确认删除', 'Confirm Delete')}</button>
        </div>
      </div>` : ''}
      ${detail.editing ? `<form id="kb-edit-form" class="inline-form">
        <div><label class="field-label">${tr('记忆内容', 'Content')}</label><textarea class="textarea" name="content" required>${escapeHtml(rec.content || '')}</textarea></div>
        <div class="field-row">
          <select class="select" name="type" style="flex:1;">
            ${['verified_fix', 'work_fact', 'work_method', 'decision', 'error', 'correction', 'preference'].map((tp) => `<option value="${tp}" ${rec.type === tp ? 'selected' : ''}>${escapeHtml(tEpiType(tp))}</option>`).join('')}
          </select>
          <input class="input" name="scene" placeholder="${tr('场景（如 debug / execute）', 'Scene (e.g. debug / execute)')}" value="${escapeHtml(rec.scene || '')}" />
        </div>
        <div><label class="field-label">${tr('来源证据（留空保持现有，逗号分隔）', 'Evidence sources (leave blank to keep, comma-separated)')}</label><input class="input" name="sources" value="${escapeHtml((rec.sources || []).join(', '))}" /></div>
        <div class="field-row" style="justify-content:flex-end;">
          <button class="btn sm" type="button" id="btn-kb-edit-cancel">${tr('取消', 'Cancel')}</button>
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
  };
  const matchesKbDetail = (itemId) => {
    if (!detail) return false;
    if (detail.id === itemId) return true;
    const rec = detail.data && detail.data.record;
    return Boolean(rec && (rec.rawId === itemId || rec.id === itemId));
  };
  const visibleItems = items.slice(0, 40);
  const detailMatchedInline = Boolean(detail && visibleItems.some((item) => matchesKbDetail(item.rawId || item.id)));
  const fallbackDetailHtml = (detail && !detailMatchedInline)
    ? `<div class="drawer-card">
        <div class="card-head">
          <span class="card-title clamp-2" style="flex:1;">${escapeHtml(detail.data && detail.data.record ? formatKbTitle(detail.data.record) : (detail.loading ? tr('条目详情', 'Entry Details') : tr('加载详情失败', 'Failed to load details')))}</span>
          <button class="btn sm ghost" type="button" id="btn-kb-detail-close">${tr('收起', 'Close')}</button>
        </div>
        ${renderKbDetailInner()}
      </div>`
    : '';

  const wd = state.kbWikiDraft || { operation: 'create', mode: 'reference', scope: state.kbScope === 'global' ? 'global' : 'project', entry: '', title: '', categories: 'coding', entryScope: 'project', body: '', evidence: 'manual:evolve-studio' };
  const stagedCh = state.kbStagedChange;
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
          <button class="btn sm" type="button" id="btn-staged-to-triage">${tr('留待「待处理」', 'Keep in Inbox')}</button>
          <button class="btn sm primary" type="button" id="btn-staged-apply" ${state.runningKey === 'kb-staged-apply' ? 'disabled' : ''}>${state.runningKey === 'kb-staged-apply' ? tr('应用中…', 'Applying…') : tr('立即批准并应用', 'Approve & Apply')}</button>
        </div>
      </div>`
    : '';
  const createFormHtml = state.kbFormMode === 'episodic'
    ? `<form id="kb-create-episodic" class="card">
        <div class="card-head">
          <span class="card-title">${tr('新建情景记忆', 'New Episodic Memory')}</span>
          <button class="btn sm" type="button" data-close-kb-form>${tr('取消', 'Cancel')}</button>
        </div>
        <div><label class="field-label">${tr('内容', 'Content')}</label><textarea class="textarea" name="content" placeholder="${tr('记录确认的决策、根因或验证过的方法…', 'Record confirmed decision, root cause, or verified method…')}" required></textarea></div>
        <div class="field-row">
          <select class="select" name="type" style="flex:1;">
            ${['work_fact', 'verified_fix', 'work_method', 'decision', 'error', 'correction'].map((tp) => `<option value="${tp}">${escapeHtml(tEpiType(tp))}</option>`).join('')}
          </select>
          <input class="input" name="scene" placeholder="${tr('场景（如 debug）', 'Scene (e.g. debug)')}" value="debug" style="flex:1;" />
          <select class="select" name="scope" style="width:92px;">
            <option value="project" ${state.kbScope !== 'global' ? 'selected' : ''}>${tScope('project')}</option>
            <option value="global" ${state.kbScope === 'global' ? 'selected' : ''}>${tScope('global')}</option>
          </select>
        </div>
        <div><input class="input" name="evidence" placeholder="${tr('来源证据（逗号分隔，如 file:src/worker.ts）', 'Evidence sources (comma-separated, e.g. file:src/worker.ts)')}" /></div>
        <div class="field-row" style="justify-content:flex-end;">
          <button class="btn sm" type="button" data-close-kb-form>${tr('取消', 'Cancel')}</button>
          <button class="btn sm primary" type="submit">${tr('保存记忆', 'Save Memory')}</button>
        </div>
      </form>`
    : state.kbFormMode === 'wiki-propose'
    ? `<form id="kb-propose-wiki" class="card">
        <div class="card-head">
          <span class="card-title">${tr('提议 Wiki 变更（受治理暂存）', 'Propose Wiki Change (Governed Stage)')}</span>
          <button class="btn sm" type="button" data-close-kb-form>${tr('取消', 'Cancel')}</button>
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
          <button class="btn sm" type="button" data-close-kb-form>${tr('取消', 'Cancel')}</button>
          <button class="btn sm primary" type="submit">${tr('生成草案', 'Stage Proposal')}</button>
        </div>
      </form>`
    : '';

  const pag = state.kbPagination;
  const ctxSum = state.kbContextSummary;
  body.innerHTML = `
    ${renderNoticeBanner()}
    <form id="kb-form" class="search-row">
      <input id="kb-input" class="input" type="search" placeholder="${tr('检索 Wiki 与工作记忆…', 'Search Wiki & episodic memory…')}" value="${escapeHtml(state.kbQuery)}" />
      <button class="btn" type="submit">${tr('搜索', 'Search')}</button>
    </form>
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
        <button class="btn sm" type="button" id="btn-new-episodic">${tr('+ 新建记忆', '+ Memory')}</button>
        <button class="btn sm" type="button" id="btn-new-wiki">${tr('+ 提议 Wiki', '+ Wiki')}</button>
      </div>
    </div>
    ${ctxSum ? `<div class="ctx-summary">${tr('上下文门禁', 'Context Gate')}: ${ctxSum.constraints} ${tKind('constraint')} / ${ctxSum.references} ${tKind('reference')} / ${ctxSum.episodic} ${tKind('episodic')}${ctxSum.notice ? ` · ${escapeHtml(ctxSum.notice)}` : ''}</div>` : ''}
    ${stagedHtml}
    ${createFormHtml}
    ${fallbackDetailHtml}
    <div class="card">
      <div class="card-head">
        <span class="card-title">${tr('知识条目', 'Knowledge Items')}</span>
        <div style="display:flex;gap:4px;align-items:center;">
          ${pag && (pag.previousPage || pag.nextPage) ? `
            <button class="btn sm ghost" type="button" id="btn-kb-prev" ${pag.previousPage ? '' : 'disabled'}>${tr('上一页', 'Prev')}</button>
            <span class="pill">P${pag.page || state.kbPage}</span>
            <button class="btn sm ghost" type="button" id="btn-kb-next" ${pag.nextPage ? '' : 'disabled'}>${tr('下一页', 'Next')}</button>
          ` : ''}
          <span class="pill">${items.length}</span>
        </div>
      </div>
      ${visibleItems.length ? visibleItems.map((item) => {
        const itemId = item.rawId || item.id;
        const headline = formatKbTitle(item);
        const badge = tEpiType(item.type) || tKind(item.kind || item.storageKind) || 'kb';
        const isOpen = matchesKbDetail(itemId);
        return `<div class="row-item accordion ${isOpen ? 'expanded' : ''}">
          <div class="row-main row-toggle" data-kb-id="${escapeHtml(itemId)}" data-kb-scope="${escapeHtml(item.scope || state.kbScope)}" data-kb-kind="${escapeHtml(item.kind || '')}" aria-expanded="${isOpen ? 'true' : 'false'}">
            <div class="row-body">
              <span class="row-title clamp-2">${escapeHtml(headline)}</span>
              ${isOpen ? '' : `<div class="muted clamp-2" style="font-size:11.5px;">${escapeHtml((item.snippet || item.content || '').slice(0, 160))}</div>`}
            </div>
            <div class="row-aside">
              <span class="pill">${escapeHtml(badge)}</span>
              ${item.scope && item.scope !== 'project' ? `<span class="pill">${escapeHtml(tScope(item.scope))}</span>` : ''}
              ${CHEVRON_SVG}
            </div>
          </div>
          ${isOpen ? `<div class="row-expand">${renderKbDetailInner()}</div>` : ''}
        </div>`;
      }).join('') : `<div class="muted">${tr('暂无匹配的知识条目', 'No matching knowledge records')}</div>`}
    </div>`;

  bindNoticeClose();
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
    state.kbPage = 1;
    void loadActiveTab();
  });
  body.querySelectorAll('[data-kb-kind]').forEach((btn) => {
    btn.addEventListener('click', () => {
      state.kbKind = btn.dataset.kbKind;
      state.kbPage = 1;
      void loadActiveTab();
    });
  });
  const kbPrevBtn = $('btn-kb-prev');
  if (kbPrevBtn && pag && pag.previousPage) {
    kbPrevBtn.addEventListener('click', () => {
      state.kbPage = pag.previousPage;
      void loadActiveTab();
    });
  }
  const kbNextBtn = $('btn-kb-next');
  if (kbNextBtn && pag && pag.nextPage) {
    kbNextBtn.addEventListener('click', () => {
      state.kbPage = pag.nextPage;
      void loadActiveTab();
    });
  }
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
        state.notice = {
          tone: 'ok',
          title: tr(`已发布 Wiki 条目 ${(res && res.entry) || ch.entry}`, `Published Wiki entry ${(res && res.entry) || ch.entry}`),
          detail: res && res.replayed ? tr('此前已应用（幂等重放）', 'Already applied (idempotent replay)') : `change:${String(ch.id || '').slice(0, 12)}`,
        };
        await refreshAll();
      } catch (err) {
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
      try {
        await api('POST', '/api/v1/kb/episodic', {
          body: {
            content,
            type: String(fd.get('type') || 'work_fact'),
            ...(sceneVal ? { scene: sceneVal } : {}),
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
      if (matchesKbDetail(clickedId)) {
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
      const sourcesRaw = String(fd.get('sources') || '').trim();
      const sources = sourcesRaw ? sourcesRaw.split(',').map((s) => s.trim()).filter(Boolean) : [];
      try {
        await api('POST', '/api/v1/kb/episodic/update', {
          body: {
            id: rec.rawId || rec.id,
            content,
            type: String(fd.get('type') || rec.type || 'work_fact'),
            ...(sceneVal ? { scene: sceneVal } : {}),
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
        renderBody();
      } catch (err) {
        state.notice = { tone: 'err', title: tr('记录反馈失败', 'Failed to record feedback'), detail: err instanceof Error ? err.message : String(err) };
        renderBody();
      }
    });
  });
  return;
}

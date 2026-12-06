let cmdDebounceTimer = null;
function getCmdFlatItems() {
  const items = [];
  for (const hit of state.cmdBar.kbHits) {
    items.push({ source: 'kb', item: hit });
  }
  for (const hit of state.cmdBar.codeHits) {
    items.push({ source: 'code', item: hit });
  }
  return items;
}

function renderCommandBarList() {
  const listEl = $('cmd-list');
  if (!listEl) return;
  const cb = state.cmdBar;
  if (cb.error) {
    listEl.innerHTML = `<div class="muted" style="padding:10px;color:var(--danger);">${escapeHtml(cb.error)}</div>`;
    return;
  }
  if (cb.loading) {
    listEl.innerHTML = `<div class="muted" style="padding:12px;text-align:center;">${tr('正在检索知识库与代码图谱…', 'Searching Knowledge & CodeGraph…')}</div>`;
    return;
  }
  if (!cb.query) {
    listEl.innerHTML = `<div class="muted" style="padding:12px;text-align:center;">${tr('输入关键词即时检索 Wiki、工作记忆与代码图谱符号', 'Type keywords to search Wiki, Memory & CodeGraph symbols')}</div>`;
    return;
  }
  const flat = getCmdFlatItems();
  if (flat.length === 0) {
    listEl.innerHTML = `<div class="muted" style="padding:12px;text-align:center;">${tr('未找到匹配条目或代码符号', 'No matching knowledge items or code symbols')}</div>`;
    return;
  }
  if (cb.activeIndex >= flat.length) cb.activeIndex = 0;
  let idx = 0;
  let html = '';
  if (cb.kbHits.length) {
    html += `<div class="cmd-group-label">${tr('知识库（Wiki 与记忆）', 'Knowledge (Wiki & Memory)')}</div>`;
    html += cb.kbHits.map((h) => {
      const i = idx++;
      const sel = i === cb.activeIndex ? 'selected' : '';
      return `<div class="cmd-item ${sel}" data-cmd-idx="${i}">
        <div class="row-main">
          <div class="row-body">
            <span class="row-title clamp-2">${escapeHtml(formatKbTitle(h))}</span>
            <div class="muted clamp-2" style="font-size:11px;">${escapeHtml((h.snippet || h.content || '').slice(0, 100))}</div>
          </div>
          <div class="row-aside">
            <span class="pill">${escapeHtml(tEpiType(h.type) || tKind(h.kind || h.storageKind) || 'kb')}</span>
          </div>
        </div>
      </div>`;
    }).join('');
  }
  if (cb.codeHits.length) {
    html += `<div class="cmd-group-label">${tr('代码图谱（CodeGraph）', 'CodeGraph Symbols')}</div>`;
    html += cb.codeHits.map((h) => {
      const i = idx++;
      const sel = i === cb.activeIndex ? 'selected' : '';
      return `<div class="cmd-item ${sel}" data-cmd-idx="${i}">
        <div class="row-main">
          <div class="row-body">
            <span class="row-title mono">${escapeHtml(h.qualifiedName || h.name || h.id)}</span>
            <div class="muted mono">${escapeHtml(h.filePath || '')}${h.startLine ? `:L${h.startLine}` : ''}</div>
          </div>
          <div class="row-aside">
            <span class="pill">${escapeHtml(h.kind || 'symbol')}</span>
          </div>
        </div>
      </div>`;
    }).join('');
  }
  listEl.innerHTML = html;
  listEl.querySelectorAll('[data-cmd-idx]').forEach((el) => {
    el.addEventListener('click', () => {
      selectCmdItem(Number(el.dataset.cmdIdx));
    });
  });
}

function selectCmdItem(index) {
  const flat = getCmdFlatItems();
  const entry = flat[index];
  if (!entry) return;
  closeCommandBar();
  if (entry.source === 'kb') {
    const h = entry.item;
    void openKbItem({ id: h.rawId || h.id, scope: h.scope || state.kbScope, kind: h.kind });
  } else {
    const h = entry.item;
    void openCodeSymbol(h.id, h.filePath);
  }
}

async function runCommandBarSearch(query) {
  const trimmed = query.trim();
  state.cmdBar.query = trimmed;
  state.cmdBar.activeIndex = 0;
  state.cmdBar.error = null;
  if (!trimmed) {
    state.cmdBar.loading = false;
    state.cmdBar.kbHits = [];
    state.cmdBar.codeHits = [];
    renderCommandBarList();
    return;
  }
  state.cmdBar.loading = true;
  renderCommandBarList();
  try {
    const [kbRes, codeRes] = await Promise.allSettled([
      api('GET', '/api/v1/kb/search', { query: { q: trimmed, mode: 'merged', scope: state.kbScope, limit: 8 } }),
      api('GET', '/api/v1/code/search', { query: { q: trimmed, limit: 8 } }),
    ]);
    if (state.cmdBar.query !== trimmed) return;
    if (kbRes.status === 'rejected' && codeRes.status === 'rejected') {
      const err = kbRes.reason || codeRes.reason;
      state.cmdBar.error = err instanceof Error ? err.message : String(err);
      state.cmdBar.kbHits = [];
      state.cmdBar.codeHits = [];
    } else {
      state.cmdBar.kbHits = kbRes.status === 'fulfilled' && kbRes.value && Array.isArray(kbRes.value.results)
        ? kbRes.value.results
        : [];
      state.cmdBar.codeHits = codeRes.status === 'fulfilled' && Array.isArray(codeRes.value)
        ? codeRes.value
        : [];
    }
  } catch (err) {
    state.cmdBar.error = err instanceof Error ? err.message : String(err);
  } finally {
    if (state.cmdBar.query === trimmed) {
      state.cmdBar.loading = false;
      renderCommandBarList();
    }
  }
}

function openCommandBar() {
  state.cmdBar.open = true;
  const backdrop = $('cmd-backdrop');
  backdrop.hidden = false;
  const input = $('cmd-input');
  input.value = state.cmdBar.query;
  renderCommandBarList();
  requestAnimationFrame(() => {
    input.focus();
    input.select();
  });
}

function closeCommandBar() {
  state.cmdBar.open = false;
  $('cmd-backdrop').hidden = true;
  if (state.sseRefreshPending && !isInteractiveFormActive()) {
    state.sseRefreshPending = false;
    void refreshAll();
  }
}

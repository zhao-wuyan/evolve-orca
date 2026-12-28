const READER_META_RE = /^<!--\s*EVOLVE_READER_META:(\{[\s\S]*?\})\s*-->\r?\n?/;
const READER_WIKI_ICON_SVG = '<svg class="storage-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 2.5h5.2L12.5 5.8V13.5H4V2.5z"/><path d="M9 2.5v3.5h3.5"/><path d="M6.2 8.8h3.6M6.2 11h2.4"/></svg>';
const READER_DB_ICON_SVG = '<svg class="storage-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="8" cy="4.2" rx="4.5" ry="1.8"/><path d="M3.5 4.2v7.6c0 1 2 1.8 4.5 1.8s4.5-.8 4.5-1.8V4.2"/><path d="M3.5 8c0 1 2 1.8 4.5 1.8s4.5-.8 4.5-1.8"/></svg>';

const state = {
  langPref: 'auto',
  lang: resolveUiLang('auto'),
};

const readerState = {
  loading: true,
  error: null,
  id: '',
  title: 'Evolve Reader',
  meta: '',
  storage: '',
  kbId: '',
  kbScope: 'local',
  sourcePath: '',
  sessionId: '',
  runId: '',
  artifactPath: '',
  artifactMap: [],
  previewPath: '',
  text: '',
  rawMode: false,
  fullWidth: false,
  targetLang: '',
  view: 'original',
  translating: false,
  translateError: null,
  translations: {},
  copied: false,
  history: [],
};

let readerCopyTimer = null;
let readerHeartbeatTimer = null;
let readerCleanupSent = false;
let readerNavSeq = 0;

function $(id) {
  return document.getElementById(id);
}

function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function shortLabel(str, maxLen) {
  const s = String(str || '');
  if (!maxLen || s.length <= maxLen) return s;
  return `${s.slice(0, maxLen - 1)}…`;
}

function getDefaultTargetLang() {
  return state.lang === 'en' ? 'en' : 'zh-CN';
}

function langShortLabel(code) {
  if (code === 'zh-CN') return state.lang === 'en' ? 'Chinese' : '中文';
  if (code === 'en') return state.lang === 'en' ? 'English' : '英文';
  if (code === 'ja') return state.lang === 'en' ? 'Japanese' : '日文';
  if (code === 'ko') return state.lang === 'en' ? 'Korean' : '韩文';
  return code;
}

function parseReaderDocumentText(rawDocText) {
  const src = String(rawDocText || '');
  const match = READER_META_RE.exec(src);
  if (!match) {
    return { meta: {}, body: src };
  }
  let meta = {};
  try {
    const parsed = JSON.parse(match[1]);
    if (parsed && typeof parsed === 'object') meta = parsed;
  } catch {
    meta = {};
  }
  return { meta, body: src.slice(match[0].length) };
}

function snapshotCurrentEntry() {
  return {
    id: readerState.id,
    title: readerState.title,
    meta: readerState.meta,
    storage: readerState.storage,
    kbId: readerState.kbId,
    kbScope: readerState.kbScope,
    sourcePath: readerState.sourcePath,
    sessionId: readerState.sessionId,
    runId: readerState.runId,
    artifactPath: readerState.artifactPath,
    artifactMap: readerState.artifactMap,
    text: readerState.text,
    rawMode: readerState.rawMode,
    view: readerState.view,
    translations: readerState.translations,
  };
}

function sendPreviewHeartbeat() {
  if (!readerState.previewPath || readerCleanupSent) return;
  if (!window.orca || !window.orca.plugin || typeof window.orca.plugin.request !== 'function') return;
  const wsPath = (readerState.mediaScope && readerState.mediaScope.path) || '';
  void window.orca.plugin.request(
    'panel.previewHeartbeat',
    { path: readerState.previewPath, ...(wsPath ? { workspacePath: wsPath } : {}) },
    { timeoutMs: 5000 },
  ).catch(() => {});
}

function startPreviewHeartbeat(previewPath) {
  const clean = String(previewPath || '').trim();
  if (!clean) return;
  readerState.previewPath = clean;
  readerCleanupSent = false;
  sendPreviewHeartbeat();
  if (readerHeartbeatTimer) clearInterval(readerHeartbeatTimer);
  readerHeartbeatTimer = setInterval(sendPreviewHeartbeat, 15000);
}

function triggerPreviewCleanup() {
  if (readerCleanupSent || !readerState.previewPath) return;
  readerCleanupSent = true;
  if (readerHeartbeatTimer) {
    clearInterval(readerHeartbeatTimer);
    readerHeartbeatTimer = null;
  }
  if (!window.orca || !window.orca.plugin || typeof window.orca.plugin.request !== 'function') return;
  try {
    const wsPath = (readerState.mediaScope && readerState.mediaScope.path) || '';
    void window.orca.plugin.request(
      'panel.cleanupPreview',
      { path: readerState.previewPath, ...(wsPath ? { workspacePath: wsPath } : {}) },
      { timeoutMs: 3000 },
    ).catch(() => {});
  } catch {}
}

function applyEntryToReader(entry, opts = {}) {
  readerState.loading = false;
  readerState.error = null;
  readerState.id = String(entry.id || entry.kbId || 'document');
  readerState.title = String(entry.title || entry.id || 'Evolve Reader');
  readerState.meta = String(entry.meta || '');
  readerState.storage = String(entry.storage || '');
  readerState.kbId = String(entry.kbId || '');
  readerState.kbScope = String(entry.kbScope || 'local');
  readerState.sourcePath = String(entry.sourcePath || '');
  readerState.sessionId = String(entry.sessionId || '');
  readerState.runId = String(entry.runId || '');
  readerState.artifactPath = String(entry.artifactPath || '');
  readerState.artifactMap = Array.isArray(entry.artifactMap) ? entry.artifactMap : [];
  readerState.text = String(entry.text || '');
  readerState.rawMode = Boolean(entry.rawMode);
  readerState.view = entry.view === 'translated' ? 'translated' : 'original';
  readerState.translating = false;
  readerState.translateError = null;
  readerState.translations = entry.translations && typeof entry.translations === 'object' ? entry.translations : {};
  readerState.copied = false;
  if (!readerState.targetLang) readerState.targetLang = getDefaultTargetLang();
  if (opts.scrollTop !== false) {
    const sc = $('reader-scroll');
    if (sc && typeof sc.scrollTop === 'number') sc.scrollTop = 0;
  }
  renderReader();
}

function applyRawDocument(docText) {
  if (typeof disposeRichMedia === 'function') disposeRichMedia();
  const { meta, body } = parseReaderDocumentText(docText);
  readerState.history = [];
  readerState.mediaScope = meta.mediaScope || null;
  if (meta.previewPath) {
    startPreviewHeartbeat(meta.previewPath);
  }
  applyEntryToReader({
    id: meta.id || meta.kbId || 'document',
    title: meta.title || meta.id || tr('Markdown 阅读器', 'Markdown Reader'),
    meta: meta.meta || '',
    storage: meta.storage || '',
    kbId: meta.kbId || '',
    kbScope: meta.kbScope || 'local',
    sourcePath: meta.sourcePath || '',
    sessionId: meta.sessionId || '',
    runId: meta.runId || '',
    artifactPath: meta.artifactPath || '',
    artifactMap: Array.isArray(meta.artifactMap) ? meta.artifactMap : [],
    text: body,
    rawMode: Boolean(meta.rawMode),
    view: 'original',
    translations: {},
  });
}

function renderReader() {
  const targetLang = readerState.targetLang || getDefaultTargetLang();
  readerState.targetLang = targetLang;
  const cachedTrans = (readerState.translations && readerState.translations[targetLang]) || null;
  const showingTranslated = readerState.view === 'translated' && Boolean(cachedTrans && cachedTrans.text);
  const displayText = showingTranslated && cachedTrans ? cachedTrans.text : (readerState.text || '');
  const parsedJson = (!readerState.loading && !readerState.error && displayText && typeof parseJsonArtifact === 'function')
    ? parseJsonArtifact(readerState.title, readerState.meta, displayText)
    : null;
  const useJsonRender = Boolean(parsedJson) && !readerState.rawMode;
  const useMdRender = Boolean(!readerState.loading && !readerState.error && displayText && !parsedJson && !readerState.rawMode);

  const backBtn = $('reader-back-btn');
  const badgeEl = $('reader-storage-badge');
  const titleEl = $('reader-title');
  const metaEl = $('reader-meta');
  const langSel = $('reader-target-lang');
  const transBtn = $('reader-translate-btn');
  const transLabel = $('reader-translate-label');
  const toggleViewBtn = $('reader-toggle-view');
  const widthBtn = $('reader-toggle-width');
  const rawBtn = $('reader-toggle-raw');
  const copyBtn = $('reader-copy-btn');
  const sourceBtn = $('reader-source-btn');
  const locateBtn = $('reader-locate-btn');
  const bannerEl = $('reader-banner');
  const bodyEl = $('reader-body');

  if (backBtn) {
    backBtn.hidden = readerState.history.length === 0;
    backBtn.textContent = tr('← 返回', '← Back');
  }
  if (badgeEl) {
    if (readerState.storage === 'wiki' || readerState.storage === 'memory') {
      const isWiki = readerState.storage === 'wiki';
      badgeEl.hidden = false;
      badgeEl.className = `storage-badge ${isWiki ? 'is-wiki' : 'is-db'}`;
      badgeEl.innerHTML = `${isWiki ? READER_WIKI_ICON_SVG : READER_DB_ICON_SVG}<span>${isWiki ? 'Wiki' : 'DB'}</span>`;
      badgeEl.dataset.tip = isWiki
        ? tr('Wiki Markdown 文件（wiki/entries/*.md）', 'Wiki Markdown file (wiki/entries/*.md)')
        : tr('SQLite 数据库记忆（memory.db）', 'SQLite database memory (memory.db)');
    } else {
      badgeEl.hidden = true;
      badgeEl.innerHTML = '';
    }
  }
  if (titleEl) {
    titleEl.textContent = readerState.title || 'Evolve Reader';
    titleEl.dataset.tip = readerState.title || '';
  }
  if (metaEl) {
    metaEl.textContent = readerState.meta || '';
    metaEl.hidden = !readerState.meta;
  }
  if (langSel) {
    if (langSel.value !== targetLang) langSel.value = targetLang;
    langSel.disabled = Boolean(readerState.loading || readerState.translating);
  }
  if (transBtn && transLabel) {
    const langShort = langShortLabel(targetLang);
    transBtn.disabled = Boolean(readerState.loading || readerState.translating || !readerState.text);
    transBtn.dataset.tip = tr(
      `使用已配置的外部模型将内容只读翻译为${langShort}展示，绝不修改源文件`,
      `Read-only LLM translation into ${langShort}; source content is never modified`,
    );
    if (readerState.translating) {
      transLabel.textContent = tr('翻译中…', 'Translating…');
    } else if (cachedTrans) {
      transLabel.textContent = tr(`已译(${langShort})`, `Translated (${langShort})`);
    } else {
      transLabel.textContent = tr(`译成${langShort}`, `To ${langShort}`);
    }
  }
  if (toggleViewBtn) {
    if (cachedTrans && !readerState.loading) {
      toggleViewBtn.hidden = false;
      toggleViewBtn.textContent = showingTranslated ? tr('看原文', 'Original') : tr('看译文', 'Translated');
    } else {
      toggleViewBtn.hidden = true;
    }
  }
  if (widthBtn) {
    widthBtn.textContent = readerState.fullWidth ? tr('居中', 'Centered') : tr('全宽', 'Full Width');
    widthBtn.dataset.tip = readerState.fullWidth
      ? tr('切换回居中标准栏宽（适合长文精读）', 'Switch back to centered reading measure')
      : tr('铺满整个主工作区可视宽度（适合宽表格与长代码）', 'Expand to full viewport width (great for wide tables)');
  }
  if (rawBtn) {
    rawBtn.disabled = Boolean(readerState.loading || !readerState.text);
    rawBtn.textContent = readerState.rawMode
      ? (parsedJson ? tr('树形', 'Tree') : tr('排版', 'Rendered'))
      : tr('源码', 'Raw');
    rawBtn.dataset.tip = readerState.rawMode
      ? (parsedJson ? tr('切换回可折叠 JSON 树视图', 'Switch back to collapsible JSON tree') : tr('切换回 Markdown 排版视图', 'Switch back to Markdown rendered view'))
      : tr('查看原始纯文本', 'Inspect raw source text');
  }
  if (copyBtn) {
    copyBtn.disabled = Boolean(readerState.loading || !readerState.text);
    copyBtn.textContent = readerState.copied ? tr('已复制', 'Copied') : tr('复制', 'Copy');
    copyBtn.dataset.tip = tr('复制当前显示的原文或译文内容', 'Copy currently displayed content');
  }
  if (sourceBtn) {
    sourceBtn.hidden = !readerState.sourcePath;
    sourceBtn.textContent = tr('打开源文件', 'Open Source');
    sourceBtn.dataset.tip = readerState.sourcePath
      ? tr(`在 Orca 编辑器中打开原始文件：${readerState.sourcePath}`, `Open source file in Orca editor: ${readerState.sourcePath}`)
      : '';
  }
  if (locateBtn) {
    locateBtn.hidden = !readerState.kbId;
    locateBtn.textContent = tr('侧栏定位', 'Locate');
    locateBtn.dataset.tip = tr('在右侧 Evolve Studio 知识库面板中定位此条目', 'Reveal this entry in the Evolve Studio sidebar');
  }
  if (bannerEl) {
    if (readerState.translateError) {
      bannerEl.hidden = false;
      bannerEl.className = 'artifact-modal-banner err';
      bannerEl.innerHTML = `<span>${escapeHtml(tr('翻译失败：', 'Translation failed: ') + readerState.translateError)}</span>`;
    } else if (showingTranslated && cachedTrans) {
      bannerEl.hidden = false;
      bannerEl.className = 'artifact-modal-banner';
      const modelTag = cachedTrans.model ? ` (${cachedTrans.model})` : '';
      const cacheTag = cachedTrans.cached ? tr(' · 命中缓存', ' · cached') : '';
      bannerEl.innerHTML = `<span>${escapeHtml(tr(
        `只读译文${modelTag}${cacheTag} · 仅用于展示，未修改源文件`,
        `Read-only translation${modelTag}${cacheTag} · Display only, source file untouched`,
      ))}</span>`;
    } else {
      bannerEl.hidden = true;
      bannerEl.innerHTML = '';
    }
  }
  if (bodyEl) {
    if (bodyEl.classList && typeof bodyEl.classList.toggle === 'function') {
      bodyEl.classList.toggle('is-full-width', Boolean(readerState.fullWidth));
    }
    if (readerState.loading) {
      bodyEl.innerHTML = `<div class="muted">${tr('正在加载文档…', 'Loading document…')}</div>`;
    } else if (readerState.error) {
      bodyEl.innerHTML = `<div class="reader-error">${escapeHtml(readerState.error)}</div>`;
    } else if (useJsonRender && typeof renderJsonTree === 'function') {
      bodyEl.innerHTML = renderJsonTree(parsedJson.value);
    } else if (useMdRender) {
      bodyEl.innerHTML = renderArtifactMarkdown(displayText, {
        wikilinks: true, basePath: readerState.sourcePath,
        scope: readerState.kbScope === 'global' ? null : readerState.mediaScope,
      });
    } else {
      bodyEl.innerHTML = `<pre class="reader-raw-pre${showingTranslated ? ' is-translated' : ''}">${escapeHtml(displayText)}</pre>`;
    }
  }
}

async function translateReaderDocument() {
  if (readerState.loading || readerState.translating || !readerState.text) return;
  const targetLang = readerState.targetLang || getDefaultTargetLang();
  if (readerState.translations && readerState.translations[targetLang]) {
    readerState.view = 'translated';
    readerState.translateError = null;
    renderReader();
    return;
  }
  if (!window.orca || !window.orca.plugin || typeof window.orca.plugin.request !== 'function') return;
  const seq = readerNavSeq;
  readerState.translating = true;
  readerState.translateError = null;
  renderReader();
  try {
    const res = await window.orca.plugin.request(
      'panel.translateText',
      { text: readerState.text, targetLang, title: readerState.title || readerState.id },
      { timeoutMs: 120000 },
    );
    if (seq !== readerNavSeq) return;
    if (res && res.translated && typeof res.text === 'string') {
      readerState.translations = {
        ...(readerState.translations || {}),
        [targetLang]: { text: res.text, model: res.model || '', cached: Boolean(res.cached) },
      };
      readerState.view = 'translated';
      readerState.translateError = null;
    } else {
      readerState.translateError = (res && res.error) || tr('模型未返回译文', 'No translation returned by model');
    }
  } catch (err) {
    if (seq !== readerNavSeq) return;
    readerState.translateError = err instanceof Error ? err.message : String(err);
  } finally {
    if (seq === readerNavSeq) {
      readerState.translating = false;
      renderReader();
    }
  }
}

async function openLinkedArtifactInReader(hit) {
  if (!hit || !hit.id || !readerState.sessionId) return;
  if (!window.orca || !window.orca.plugin || typeof window.orca.plugin.request !== 'function') return;
  const prev = snapshotCurrentEntry();
  const seq = ++readerNavSeq;
  readerState.loading = true;
  readerState.error = null;
  renderReader();
  try {
    const res = await requestPanelData('panel.request', {
      method: 'GET',
      path: '/api/v1/sessions/artifact',
      query: { sessionId: readerState.sessionId, artifactId: hit.id },
    }, { timeoutMs: 30000 });
    if (seq !== readerNavSeq) return;
    const data = res && res.data;
    if (!data || typeof data !== 'object') {
      throw new Error(tr('未能读取目标会话产物', 'Failed to read linked session artifact'));
    }
    const text = typeof data.content === 'string' ? data.content : JSON.stringify(data, null, 2);
    const metaParts = [];
    if (data.path) metaParts.push(data.path);
    if (typeof data.sizeBytes === 'number') metaParts.push(`${data.sizeBytes} B`);
    if (data.sha256) metaParts.push(String(data.sha256).slice(0, 12));
    const targetRunId = String(hit.runId || readerState.runId || '');
    const logicalPath = String(data.path || hit.path || '');
    const cleanRel = logicalPath.replace(/\\/g, '/').replace(/^\.\//, '');
    const nextSourcePath = (readerState.sessionId && targetRunId && cleanRel && !cleanRel.startsWith('..'))
      ? `.evolve/runs/${readerState.sessionId}/${targetRunId}/${cleanRel}`
      : '';
    const title = hit.label || logicalPath || hit.id;
    const isMd = isMarkdownArtifact(title, metaParts.join(' · '), text);
    const isJson = !isMd && typeof parseJsonArtifact === 'function' && Boolean(parseJsonArtifact(title, metaParts.join(' · '), text));
    readerState.history.push(prev);
    applyEntryToReader({
      id: `${readerState.sessionId}-${hit.id}`,
      title,
      meta: metaParts.join(' · '),
      storage: '',
      kbId: '',
      kbScope: 'local',
      sourcePath: nextSourcePath,
      sessionId: readerState.sessionId,
      runId: targetRunId,
      artifactPath: logicalPath,
      artifactMap: readerState.artifactMap,
      text,
      rawMode: !(isMd || isJson),
      view: 'original',
      translations: {},
    });
  } catch (err) {
    if (seq !== readerNavSeq) return;
    readerState.loading = false;
    readerState.error = err instanceof Error ? err.message : String(err);
    renderReader();
  }
}

async function openLinkedKbInReader(targetId) {
  if (!targetId || String(targetId).startsWith('candidate:')) return;
  if (!window.orca || !window.orca.plugin || typeof window.orca.plugin.request !== 'function') return;
  const prev = snapshotCurrentEntry();
  const seq = ++readerNavSeq;
  readerState.loading = true;
  readerState.error = null;
  renderReader();
  try {
    const res = await requestPanelData('panel.request', {
      method: 'GET',
      path: '/api/v1/kb/item',
      query: { id: targetId, resolved: true, includeMembers: true, scope: readerState.kbScope || 'local' },
    }, { timeoutMs: 30000 });
    if (seq !== readerNavSeq) return;
    const data = res && res.data;
    const rec = data && data.record;
    if (!rec) {
      throw new Error(tr('未找到对应知识库条目', 'Knowledge entry not found'));
    }
    readerState.history.push(prev);
    const recId = rec.rawId || rec.id || targetId;
    const isWiki = rec.storageKind === 'wiki' || rec.kind === 'constraint' || rec.kind === 'reference' || String(recId).startsWith('entries/');
    const linkedSourcePath = isWiki && rec.scope === 'project'
      ? (rec.path || `wiki/${recId}.md`)
      : '';
    applyEntryToReader({
      id: recId,
      title: rec.title || recId,
      meta: `${isWiki ? 'Wiki' : 'DB'} · ${recId}`,
      storage: isWiki ? 'wiki' : 'memory',
      kbId: recId,
      kbScope: rec.scope || readerState.kbScope || 'local',
      sourcePath: linkedSourcePath,
      text: String(rec.content || rec.snippet || ''),
      rawMode: false,
      view: 'original',
      translations: {},
    });
  } catch (err) {
    if (seq !== readerNavSeq) return;
    readerState.loading = false;
    readerState.error = err instanceof Error ? err.message : String(err);
    renderReader();
  }
}

function bindReaderTooltips() {
  const tipEl = $('floating-tooltip');
  if (!tipEl) return;
  let activeTipTarget = null;
  const hide = () => {
    activeTipTarget = null;
    tipEl.hidden = true;
    tipEl.textContent = '';
  };
  const show = (target) => {
    const text = target && target.dataset ? target.dataset.tip : '';
    if (!text) { hide(); return; }
    activeTipTarget = target;
    tipEl.textContent = text;
    tipEl.hidden = false;
    const rect = target.getBoundingClientRect();
    const tRect = tipEl.getBoundingClientRect();
    const vw = window.innerWidth || 800;
    const vh = window.innerHeight || 600;
    let left = rect.left + (rect.width - tRect.width) / 2;
    left = Math.max(8, Math.min(vw - tRect.width - 8, left));
    let top = rect.bottom + 6;
    if (top + tRect.height > vh - 8) top = Math.max(8, rect.top - tRect.height - 6);
    tipEl.style.left = `${Math.round(left)}px`;
    tipEl.style.top = `${Math.round(top)}px`;
  };
  document.addEventListener('mouseover', (e) => {
    const t = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-tip]') : null;
    if (!t) { if (activeTipTarget) hide(); return; }
    if (t !== activeTipTarget) show(t);
  });
  document.addEventListener('mouseout', (e) => {
    if (!activeTipTarget) return;
    const next = e.relatedTarget && typeof e.relatedTarget.closest === 'function' ? e.relatedTarget.closest('[data-tip]') : null;
    if (next !== activeTipTarget) hide();
  });
  document.addEventListener('click', hide, true);
}

function bindReaderEvents() {
  const backBtn = $('reader-back-btn');
  if (backBtn) {
    backBtn.addEventListener('click', () => {
      if (!readerState.history.length) return;
      readerNavSeq += 1;
      const prev = readerState.history.pop();
      applyEntryToReader(prev);
    });
  }
  const langSel = $('reader-target-lang');
  if (langSel) {
    langSel.addEventListener('change', () => {
      const nextLang = langSel.value || getDefaultTargetLang();
      readerState.targetLang = nextLang;
      readerState.translateError = null;
      readerState.view = (readerState.translations && readerState.translations[nextLang]) ? 'translated' : 'original';
      renderReader();
    });
  }
  const transBtn = $('reader-translate-btn');
  if (transBtn) {
    transBtn.addEventListener('click', () => {
      void translateReaderDocument();
    });
  }
  const toggleViewBtn = $('reader-toggle-view');
  if (toggleViewBtn) {
    toggleViewBtn.addEventListener('click', () => {
      const lang = readerState.targetLang || getDefaultTargetLang();
      if (!readerState.translations || !readerState.translations[lang]) return;
      readerState.view = readerState.view === 'translated' ? 'original' : 'translated';
      renderReader();
    });
  }
  const widthBtn = $('reader-toggle-width');
  if (widthBtn) {
    widthBtn.addEventListener('click', () => {
      readerState.fullWidth = !readerState.fullWidth;
      renderReader();
      if (window.orca && window.orca.storage && typeof window.orca.storage.set === 'function') {
        void window.orca.storage.set('readerFullWidth', readerState.fullWidth).catch(() => {});
      }
    });
  }
  const rawBtn = $('reader-toggle-raw');
  if (rawBtn) {
    rawBtn.addEventListener('click', () => {
      readerState.rawMode = !readerState.rawMode;
      renderReader();
    });
  }
  const copyBtn = $('reader-copy-btn');
  if (copyBtn) {
    copyBtn.addEventListener('click', async () => {
      const lang = readerState.targetLang || getDefaultTargetLang();
      const cached = (readerState.translations && readerState.translations[lang]) || null;
      const content = (readerState.view === 'translated' && cached && cached.text) ? cached.text : readerState.text;
      if (await copyTextSilently(content)) {
        readerState.copied = true;
        renderReader();
        if (readerCopyTimer) clearTimeout(readerCopyTimer);
        readerCopyTimer = setTimeout(() => {
          readerCopyTimer = null;
          readerState.copied = false;
          renderReader();
        }, 1500);
      }
    });
  }
  const sourceBtn = $('reader-source-btn');
  if (sourceBtn) {
    sourceBtn.addEventListener('click', () => {
      if (!readerState.sourcePath) return;
      if (window.orca && window.orca.plugin && typeof window.orca.plugin.request === 'function') {
        const wsId = (readerState.mediaScope && readerState.mediaScope.workspaceId) || '';
        const wsPath = (readerState.mediaScope && readerState.mediaScope.path) || '';
        void window.orca.plugin.request('panel.openFile', {
          path: readerState.sourcePath,
          ...(wsId ? { workspaceId: wsId } : {}),
          ...(wsPath ? { workspacePath: wsPath } : {}),
        }).catch(() => {});
      }
    });
  }
  const locateBtn = $('reader-locate-btn');
  if (locateBtn) {
    locateBtn.addEventListener('click', () => {
      if (!readerState.kbId) return;
      if (window.orca && window.orca.plugin && typeof window.orca.plugin.request === 'function') {
        const wsId = (readerState.mediaScope && readerState.mediaScope.workspaceId) || '';
        const wsPath = (readerState.mediaScope && readerState.mediaScope.path) || '';
        void window.orca.plugin.request('panel.focusKb', {
          id: readerState.kbId,
          scope: readerState.kbScope || 'local',
          ...(wsId ? { workspaceId: wsId } : {}),
          ...(wsPath ? { workspacePath: wsPath } : {}),
        }).catch(() => {});
      }
    });
  }
  window.addEventListener('pagehide', triggerPreviewCleanup);
  window.addEventListener('beforeunload', triggerPreviewCleanup);
  const bodyEl = $('reader-body');
  if (bodyEl) {
    bodyEl.addEventListener('click', (e) => {
      const jsonActBtn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-json-tree-action]') : null;
      if (jsonActBtn && jsonActBtn.dataset && jsonActBtn.dataset.jsonTreeAction) {
        e.preventDefault();
        const act = jsonActBtn.dataset.jsonTreeAction;
        const nodes = bodyEl.querySelectorAll('details.json-node');
        nodes.forEach((el) => {
          if (act === 'expand-all') el.open = true;
          else if (act === 'collapse-all') el.open = el.dataset.jsonDepth === '0';
        });
        return;
      }
      const kbBtn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-open-kb]') : null;
      if (kbBtn && kbBtn.dataset && kbBtn.dataset.openKb) {
        e.preventDefault();
        void openLinkedKbInReader(kbBtn.dataset.openKb);
        return;
      }
      const mdFileBtn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-open-md-file]') : null;
      if (mdFileBtn && mdFileBtn.dataset && mdFileBtn.dataset.openMdFile) {
        e.preventDefault();
        const target = mdFileBtn.dataset.openMdFile;
        if (readerState.sessionId && typeof findMatchingSessionArtifact === 'function') {
          const matched = findMatchingSessionArtifact(readerState.artifactMap, target, readerState.artifactPath, readerState.runId);
          if (matched) {
            void openLinkedArtifactInReader(matched);
            return;
          }
        }
        if (window.orca && window.orca.plugin && typeof window.orca.plugin.request === 'function') {
          const wsId = (readerState.mediaScope && readerState.mediaScope.workspaceId) || '';
          const wsPath = (readerState.mediaScope && readerState.mediaScope.path) || '';
          void window.orca.plugin.request('panel.openFile', {
            path: target,
            basePath: readerState.sourcePath || '',
            ...(wsId ? { workspaceId: wsId } : {}),
            ...(wsPath ? { workspacePath: wsPath } : {}),
          }).then((res) => {
            if (res && !res.opened && res.reason) {
              readerState.translateError = res.reason;
              renderReader();
            }
          }).catch(() => {});
        }
        return;
      }
      const link = e.target && typeof e.target.closest === 'function' ? e.target.closest('a[data-ext-url]') : null;
      if (link && link.dataset && link.dataset.extUrl) {
        if (window.orca && window.orca.shell && typeof window.orca.shell.openExternal === 'function') {
          e.preventDefault();
          void window.orca.shell.openExternal(link.dataset.extUrl).catch(() => {});
        }
      }
    });
  }
  bindReaderTooltips();
}

async function initReader() {
  bindReaderEvents();
  try {
    const hasSettings = Boolean(window.orca && window.orca.settings && typeof window.orca.settings.get === 'function');
    const hasStorage = Boolean(window.orca && window.orca.storage && typeof window.orca.storage.get === 'function');
    const [settingLang, storedLang, storedFullWidth] = await Promise.all([
      hasSettings ? window.orca.settings.get('language').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('uiLanguage').catch(() => null) : Promise.resolve(null),
      hasStorage ? window.orca.storage.get('readerFullWidth').catch(() => null) : Promise.resolve(null),
    ]);
    if (typeof storedFullWidth === 'boolean') {
      readerState.fullWidth = storedFullWidth;
    }
    let savedLang = settingLang;
    if ((!savedLang || savedLang === 'auto') && (storedLang === 'zh-CN' || storedLang === 'en' || storedLang === 'auto')) {
      savedLang = storedLang;
    }
    if (savedLang === 'zh-CN' || savedLang === 'en' || savedLang === 'auto') {
      state.langPref = savedLang;
      state.lang = resolveUiLang(savedLang);
    }
  } catch {}
  readerState.targetLang = getDefaultTargetLang();
  renderReader();

  if (window.orca && window.orca.document) {
    const handleDoc = (doc) => {
      if (!doc || !doc.content) return;
      if (doc.content.kind === 'text') {
        applyRawDocument(doc.content.text);
      }
    };
    if (typeof window.orca.document.onDidChange === 'function') {
      window.orca.document.onDidChange(handleDoc);
    }
    if (typeof window.orca.document.get === 'function') {
      try {
        const doc = await window.orca.document.get();
        handleDoc(doc);
      } catch (err) {
        readerState.loading = false;
        readerState.error = err instanceof Error ? err.message : String(err);
        renderReader();
      }
    }
  }
}

void initReader();

// Extensible Markdown diagram renderer shell + beautiful-mermaid SVG engine adapter.
// Primary engine: vendored `beautiful-mermaid` (MIT, zero-DOM synchronous ELK layout,
// supports flowchart/graph, stateDiagram, sequenceDiagram, classDiagram, erDiagram, xychart-beta).
// Future diagram languages (e.g. sanitized svg, dot/plantuml adapters, or worker-rendered CLI SVGs)
// can plug into `registerDiagramRenderer()` and share the exact same toolbar, zoom, lightbox,
// diagram/source toggle, copy, and graceful code-block fallback.

let diagramRenderSeq = 0;
const DIAGRAM_RENDERERS = new Map();

function mmdEscape(s) {
  if (typeof escapeHtml === 'function') return escapeHtml(s);
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function mmdTr(zh, en) {
  if (typeof tr === 'function') return tr(zh, en);
  return zh;
}

function mmdCharWidth(ch) {
  const code = ch.charCodeAt(0);
  if (code > 0x2e7f) return 1.85;
  if (/[ilI1.,:;|!'`()[\]]/.test(ch)) return 0.56;
  if (/[mwMW@#%&]/.test(ch)) return 1.25;
  if (/[A-Z]/.test(ch)) return 1.05;
  if (ch === ' ') return 0.52;
  return 0.88;
}

function mmdMeasureUnits(str) {
  let w = 0;
  for (let i = 0; i < str.length; i += 1) {
    w += mmdCharWidth(str[i]);
  }
  return w;
}

function mmdSoftWrapLine(line, maxUnits) {
  const trimmed = String(line || '').trim();
  if (!trimmed || mmdMeasureUnits(trimmed) <= maxUnits) return trimmed;
  const tokens = trimmed.match(/[\u2e80-\uffff]|[^\s\u2e80-\uffff]+|\s+/g) || [trimmed];
  const out = [];
  let cur = '';
  let cw = 0;
  for (const tok of tokens) {
    if (/^\s+$/.test(tok)) {
      if (cur && cw + 0.52 <= maxUnits) {
        cur += ' ';
        cw += 0.52;
      }
      continue;
    }
    const tw = mmdMeasureUnits(tok);
    if (!cur || cw + tw <= maxUnits) {
      cur += tok;
      cw += tw;
    } else {
      out.push(cur.trim());
      cur = tok;
      cw = tw;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out.join('\\n');
}

function mmdPreprocessMermaid(rawCode) {
  const src = String(rawCode || '').replace(/\r\n?/g, '\n').trim();
  if (!src) return '';
  // Soft-wrap overly long single lines inside quoted flowchart/graph labels so wide Java/CJK
  // diagrams stay compact and readable while keeping raw source untouched for Source/Copy view.
  const firstMeaningful = src
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l && !l.startsWith('%%') && l !== '---');
  if (!firstMeaningful || !/^(?:flowchart|graph)\b/i.test(firstMeaningful)) {
    return src;
  }
  return src.replace(/"([^"\n]+)"/g, (full, inner) => {
    const parts = inner.split(/\\n|<br\s*\/?>/gi);
    const wrapped = parts.map((p) => mmdSoftWrapLine(p, 32)).join('\\n');
    return `"${wrapped}"`;
  });
}

function mmdDetectBadge(rawCode) {
  const lines = String(rawCode || '').replace(/\r\n?/g, '\n').split('\n');
  let inFrontmatter = false;
  for (let i = 0; i < lines.length; i += 1) {
    const t = lines[i].trim();
    if (!t || t.startsWith('%%')) continue;
    if (i === 0 && t === '---') {
      inFrontmatter = true;
      continue;
    }
    if (inFrontmatter) {
      if (t === '---') inFrontmatter = false;
      continue;
    }
    const flowM = /^(flowchart|graph)(?:\s+(LR|RL|TD|TB|BT))?\b/i.exec(t);
    if (flowM) return `${flowM[1].toLowerCase()} ${(flowM[2] || 'TD').toUpperCase()}`;
    const typeM = /^(sequenceDiagram|stateDiagram-v2|stateDiagram|classDiagram|erDiagram|xychart-beta)\b/i.exec(t);
    if (typeM) return typeM[1];
    return t.split(/\s+/)[0].slice(0, 24);
  }
  return 'diagram';
}

function mmdPostProcessSvg(rawSvg, uid) {
  let svg = String(rawSvg || '').trim();
  if (!svg.startsWith('<svg')) return null;

  const vbMatch = /viewBox="([\d.+-]+)\s+([\d.+-]+)\s+([\d.+-]+)\s+([\d.+-]+)"/.exec(svg);
  const width = vbMatch ? Math.ceil(Number(vbMatch[3])) : 0;
  const height = vbMatch ? Math.ceil(Number(vbMatch[4])) : 0;
  if (!(width > 0 && height > 0)) return null;

  // Strip external Google Fonts @import so Orca offline isolated frames never fire network fetches
  svg = svg
    .replace(/@import\s+url\([^)]*\);\s*/gi, '')
    .replace(/'Inter',\s*system-ui,\s*sans-serif/g, 'var(--font-sans, system-ui, sans-serif)')
    .replace(/'JetBrains Mono',\s*[^;]+/g, 'var(--font-mono, monospace)');

  // Scope SVG internal marker/gradient/clip IDs per diagram instance to avoid cross-diagram clashes
  const refIds = new Set();
  svg.replace(/url\(#([^)]+)\)/g, (_, id) => {
    if (id) refIds.add(id);
    return _;
  });
  for (const id of refIds) {
    const scoped = `${id}-mmd-${uid}`;
    const escapedId = id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    svg = svg
      .replace(new RegExp(`\\bid="${escapedId}"`, 'g'), `id="${scoped}"`)
      .replace(new RegExp(`url\\(#${escapedId}\\)`, 'g'), `url(#${scoped})`);
  }

  // Ensure consistent responsive class on root <svg>
  if (/^<svg\b[^>]*\bclass="/.test(svg)) {
    svg = svg.replace(/^<svg\b([^>]*\bclass=")([^"]*)"/, '<svg$1$2 mmd-svg"');
  } else {
    svg = svg.replace(/^<svg\b/, '<svg class="mmd-svg"');
  }

  return { svg, width, height };
}

function renderMermaidToSvg(rawCode) {
  const engine = typeof globalThis !== 'undefined' && globalThis.__evolveMermaidEngine;
  if (!engine || typeof engine.renderMermaidSVG !== 'function') return null;
  const prepared = mmdPreprocessMermaid(rawCode);
  if (!prepared) return null;

  const uid = ++diagramRenderSeq;
  try {
    const rawSvg = engine.renderMermaidSVG(prepared, {
      bg: 'var(--orca-background)',
      fg: 'var(--orca-foreground)',
      surface: 'var(--orca-card)',
      border: 'var(--orca-border)',
      muted: 'var(--orca-muted-foreground)',
      line: 'var(--orca-muted-foreground)',
      accent: 'var(--orca-primary)',
      font: 'Inter',
      padding: 24,
      nodeSpacing: 26,
      layerSpacing: 44,
      transparent: true,
    });
    const processed = mmdPostProcessSvg(rawSvg, uid);
    if (!processed) return null;
    return {
      badge: `mermaid · ${mmdDetectBadge(rawCode)}`,
      ...processed,
    };
  } catch {
    return null;
  }
}

function registerDiagramRenderer(langs, rendererFn) {
  if (typeof rendererFn !== 'function') return;
  const list = Array.isArray(langs) ? langs : [langs];
  for (const lang of list) {
    const key = String(lang || '').trim().toLowerCase();
    if (key) DIAGRAM_RENDERERS.set(key, rendererFn);
  }
}

function renderDiagramBlock(lang, rawCode) {
  const key = String(lang || '').trim().toLowerCase();
  const renderer = DIAGRAM_RENDERERS.get(key);
  if (!renderer) return null;
  const rendered = renderer(rawCode);
  if (!rendered || !rendered.svg) return null;

  const safeCode = mmdEscape(rawCode);
  const badgeText = rendered.badge || key;
  return `<div class="md-mermaid-block" data-mmd-zoom="100" data-mmd-view="diagram" data-diagram-lang="${mmdEscape(key)}">
    <div class="md-mermaid-bar">
      <span class="md-mermaid-badge">${mmdEscape(badgeText)}</span>
      <div class="md-mermaid-actions">
        <button type="button" class="md-mmd-btn" data-mmd-action="zoom-out" data-tip="${mmdEscape(mmdTr('缩小图表', 'Zoom out'))}">−</button>
        <button type="button" class="md-mmd-btn md-mmd-zoom-val" data-mmd-action="zoom-reset" data-tip="${mmdEscape(mmdTr('重置缩放比例', 'Reset zoom'))}">100%</button>
        <button type="button" class="md-mmd-btn" data-mmd-action="zoom-in" data-tip="${mmdEscape(mmdTr('放大图表', 'Zoom in'))}">+</button>
        <button type="button" class="md-mmd-btn" data-mmd-action="expand" data-tip="${mmdEscape(mmdTr('灯箱全屏查看（支持滚轮缩放与拖拽）', 'Open full-screen lightbox (wheel zoom & drag pan)'))}">${mmdEscape(mmdTr('放大', 'Expand'))}</button>
        <button type="button" class="md-mmd-btn" data-mmd-action="toggle-view" data-tip="${mmdEscape(mmdTr('在图表与源码间切换', 'Toggle between diagram and source'))}">${mmdEscape(mmdTr('源码', 'Source'))}</button>
        <button type="button" class="md-mmd-btn" data-mmd-action="copy" data-tip="${mmdEscape(mmdTr('复制图表源码', 'Copy diagram source'))}">${mmdEscape(mmdTr('复制', 'Copy'))}</button>
      </div>
    </div>
    <div class="md-mermaid-stage" data-mmd-nat-w="${rendered.width}" data-mmd-nat-h="${rendered.height}">
      <div class="md-mermaid-canvas">${rendered.svg}</div>
    </div>
    <pre class="md-mermaid-source" hidden><code>${safeCode}</code></pre>
  </div>`;
}

function renderMermaidBlock(rawCode) {
  return renderDiagramBlock('mermaid', rawCode);
}

registerDiagramRenderer(['mermaid', 'mmd'], renderMermaidToSvg);

// ---------- Delegated Interactions & Lightbox ----------

let mmdInteractionsBound = false;
let mmdLightboxState = null;

function applyMermaidBlockZoom(block, nextPct) {
  const clamped = Math.max(50, Math.min(300, Math.round(nextPct)));
  block.dataset.mmdZoom = String(clamped);
  const valBtn = block.querySelector('.md-mmd-zoom-val');
  if (valBtn) valBtn.textContent = `${clamped}%`;
  const stage = block.querySelector('.md-mermaid-stage');
  const svg = block.querySelector('.md-mermaid-canvas svg');
  if (!stage || !svg) return;
  const natW = Number(stage.dataset.mmdNatW) || 0;
  if (clamped === 100) {
    svg.style.width = '';
    svg.style.maxWidth = '100%';
    svg.style.height = 'auto';
  } else if (natW > 0) {
    svg.style.maxWidth = 'none';
    svg.style.width = `${Math.round((natW * clamped) / 100)}px`;
    svg.style.height = 'auto';
  }
}

function openMediaLightbox({ label, trigger, image = false, onClose }) {
  if (typeof document === 'undefined' || !document.body) return null;
  mmdLightboxState?.close(false);

  const overlay = document.createElement('dialog');
  overlay.className = 'md-mmd-lightbox';
  overlay.setAttribute('aria-label', label);
  const button = (action, text, zh, en, cls = '') => {
    const tip = mmdEscape(mmdTr(zh, en));
    return `<button type="button" class="md-mmd-btn${cls}" data-lb-act="${action}" data-tip="${tip}" aria-label="${tip}">${text}</button>`;
  };
  overlay.innerHTML = `<div class="md-mmd-lb-panel">
    <div class="md-mmd-lb-bar">
      <span class="md-mermaid-badge">${mmdEscape(label)}</span>
      <div class="md-mermaid-actions">
        ${button('out', '−', '缩小', 'Zoom out')}
        ${button('reset', '100%', '重置视图', 'Reset view', ' md-mmd-zoom-val')}
        ${button('in', '+', '放大', 'Zoom in')}
        ${button('close', '✕', '关闭 (Esc)', 'Close (Esc)')}
      </div>
    </div>
    <div class="md-mmd-lb-viewport"><div class="md-mmd-lb-inner"></div></div>
  </div>`;

  const inner = overlay.querySelector('.md-mmd-lb-inner');
  const viewport = overlay.querySelector('.md-mmd-lb-viewport');
  const zoomValue = overlay.querySelector('[data-lb-act="reset"]');
  const closeButton = overlay.querySelector('[data-lb-act="close"]');
  const zoomButtons = overlay.querySelectorAll('[data-lb-act]:not([data-lb-act="close"])');
  const st = { overlay, close, show, status, trigger };
  const fitFloor = image ? 0.02 : 0.35;
  let scale = 1, fit = 1, tx = 0, ty = 0, pointer = null, sx = 0, sy = 0;
  let ready = false;
  mmdLightboxState = st;

  function close(restoreFocus = true) {
    if (mmdLightboxState !== st) return;
    mmdLightboxState = null;
    overlay.close();
    overlay.remove();
    inner.replaceChildren();
    onClose?.();
    if (restoreFocus && trigger?.isConnected) trigger.focus({ preventScroll: true });
  }
  function updateTransform() {
    inner.style.transform = `translate(${Math.round(tx)}px, ${Math.round(ty)}px) scale(${scale.toFixed(3)})`;
    zoomValue.textContent = `${Math.round(scale * 100)}%`;
  }
  function reset(nextScale) {
    scale = nextScale;
    tx = ty = 0;
    updateTransform();
  }
  function setReady(value) {
    ready = value;
    viewport.classList.toggle('is-ready', value);
    for (const control of zoomButtons) control.disabled = !value;
  }
  function show(content, width, height) {
    if (mmdLightboxState !== st) return;
    inner.replaceChildren(content);
    setReady(true);
    const { width: vw, height: vh } = viewport.getBoundingClientRect();
    fit = vw > 80 && vh > 80 && width > 0 && height > 0
      ? Math.max(fitFloor, Math.min(1, (vw - 48) / width, (vh - 48) / height)) : 1;
    reset(fit);
  }
  function status(message) {
    if (mmdLightboxState !== st) return;
    const text = document.createElement('span');
    text.className = 'md-mmd-lb-status';
    text.setAttribute('role', 'status');
    text.textContent = message;
    inner.replaceChildren(text);
    setReady(false);
    reset(1);
  }
  function zoom(factor) {
    if (!ready) return;
    scale = Math.max(Math.min(0.25, fit), Math.min(4, scale * factor));
    updateTransform();
  }

  overlay.addEventListener('cancel', (e) => { e.preventDefault(); close(); });
  overlay.addEventListener('click', (e) => {
    e.stopPropagation();
    if (e.target === overlay) return close();
    const act = e.target?.closest?.('[data-lb-act]')?.dataset.lbAct;
    if (act === 'close') close();
    else if (act === 'in') zoom(1.2);
    else if (act === 'out') zoom(1 / 1.2);
    else if (act === 'reset') reset(image ? fit : 1);
  });
  viewport.addEventListener('wheel', (e) => {
    e.preventDefault();
    if (e.deltaY) zoom(e.deltaY < 0 ? 1.12 : 1 / 1.12);
  }, { passive: false });
  viewport.addEventListener('pointerdown', (e) => {
    if (!ready || e.button !== 0 || pointer !== null) return;
    pointer = e.pointerId;
    sx = e.clientX - tx;
    sy = e.clientY - ty;
    viewport.classList.add('is-dragging');
    viewport.setPointerCapture(pointer);
  });
  viewport.addEventListener('pointermove', (e) => {
    if (e.pointerId !== pointer) return;
    tx = e.clientX - sx;
    ty = e.clientY - sy;
    updateTransform();
  });
  const endDrag = (e) => {
    if (e.pointerId !== pointer) return;
    pointer = null;
    viewport.classList.remove('is-dragging');
  };
  viewport.addEventListener('pointerup', endDrag);
  viewport.addEventListener('pointercancel', endDrag);
  viewport.addEventListener('lostpointercapture', endDrag);
  setReady(false);
  document.body.appendChild(overlay);
  overlay.showModal();
  closeButton.focus({ preventScroll: true });
  return st;
}

function closeMediaLightboxIn(root) {
  if (!root || (mmdLightboxState?.trigger && root.contains(mmdLightboxState.trigger))) {
    mmdLightboxState?.close(false);
  }
}

function openMermaidLightbox(block, trigger) {
  const svg = block.querySelector('.md-mermaid-canvas svg');
  if (!svg) return;
  const badge = block.querySelector('.md-mermaid-badge');
  const stage = block.querySelector('.md-mermaid-stage');
  const lightbox = openMediaLightbox({ label: badge?.textContent || 'diagram', trigger });
  if (!lightbox) return;
  const cloned = svg.cloneNode(true);
  cloned.style.width = '';
  cloned.style.maxWidth = 'none';
  cloned.style.height = 'auto';
  lightbox.show(cloned, Number(stage?.dataset.mmdNatW), Number(stage?.dataset.mmdNatH));
}

function initMermaidInteractions() {
  if (mmdInteractionsBound) return;
  if (typeof document === 'undefined' || typeof document.addEventListener !== 'function') return;
  mmdInteractionsBound = true;
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) closeMediaLightboxIn();
  });

  document.addEventListener('click', (e) => {
    const btn = e.target && typeof e.target.closest === 'function' ? e.target.closest('[data-mmd-action]') : null;
    if (!btn) return;
    const block = btn.closest('.md-mermaid-block');
    if (!block) return;
    e.preventDefault();
    const act = btn.dataset.mmdAction;

    if (act === 'toggle-view') {
      const showingSource = block.dataset.mmdView === 'source';
      const stage = block.querySelector('.md-mermaid-stage');
      const srcEl = block.querySelector('.md-mermaid-source');
      if (stage) stage.hidden = !showingSource;
      if (srcEl) srcEl.hidden = showingSource;
      block.dataset.mmdView = showingSource ? 'diagram' : 'source';
      btn.textContent = showingSource ? mmdTr('源码', 'Source') : mmdTr('图表', 'Diagram');
      return;
    }
    if (act === 'zoom-in') {
      const cur = Number(block.dataset.mmdZoom) || 100;
      applyMermaidBlockZoom(block, cur + 25);
      return;
    }
    if (act === 'zoom-out') {
      const cur = Number(block.dataset.mmdZoom) || 100;
      applyMermaidBlockZoom(block, cur - 25);
      return;
    }
    if (act === 'zoom-reset') {
      applyMermaidBlockZoom(block, 100);
      return;
    }
    if (act === 'expand') {
      openMermaidLightbox(block, btn);
      return;
    }
    if (act === 'copy') {
      const codeEl = block.querySelector('.md-mermaid-source code');
      const raw = codeEl ? codeEl.textContent : '';
      if (raw && typeof copyTextSilently === 'function') {
        void copyTextSilently(raw).then((ok) => {
          if (!ok) return;
          btn.textContent = mmdTr('已复制', 'Copied');
          setTimeout(() => {
            btn.textContent = mmdTr('复制', 'Copy');
          }, 1400);
        });
      }
    }
  });

  let consumedEscape = false;
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!mmdLightboxState && !(e.repeat && consumedEscape)) {
      consumedEscape = false;
      return;
    }
    consumedEscape = true;
    e.preventDefault();
    e.stopImmediatePropagation();
    mmdLightboxState?.close();
  }, true);
  document.addEventListener('keyup', (e) => {
    if (e.key === 'Escape') consumedEscape = false;
  }, true);
}

initMermaidInteractions();

function isMarkdownArtifact(title, meta, text) {
  const hint = `${title || ''} ${meta || ''}`.toLowerCase();
  if (/\.(?:md|markdown|mdx)\b/.test(hint)) return true;
  if (/\.(?:json|jsonl|yaml|yml|toml|log|txt|xml|csv|ts|js|css|html)\b/.test(hint)) return false;
  const src = String(text || '').trim();
  if (!src) return false;
  if (/^(?:<svg\b|<img\s|```(?:svg|mermaid|mmd)\b|!\[[^\]\n]*\]\()/im.test(src)) return true;
  if (/^\s*[\[{]/.test(src)) {
    try { JSON.parse(src); return false; } catch {}
  }
  if (/^---\r?\n[\s\S]+?\r?\n---\r?\n[\s\S]*^#{1,6}\s+/m.test(src)) return true;
  let signals = 0;
  if (/^#{1,6}\s+\S/m.test(src)) signals += 2;
  if (/^```/m.test(src)) signals += 1;
  if (/^\s*[-*+]\s+\S/m.test(src)) signals += 1;
  if (/^\s*\d+\.\s+\S/m.test(src)) signals += 1;
  if (/\*\*[^*\n]+\*\*/.test(src)) signals += 1;
  if (/`[^`\n]+`/.test(src)) signals += 1;
  return signals >= 2;
}

function normalizeWikiLinkTarget(rawTarget) {
  const clean = String(rawTarget || '').trim();
  if (!clean) return '';
  if (clean.includes('/')) return clean;
  if (/^entry-/i.test(clean)) return `entries/${clean}`;
  return clean;
}

// The panel and the wide reader use the same renderer. A reader is bound to the
// workspace that created its document, never to a subsequently focused project.
function panelMediaScope() {
  if (typeof getCurrentWsId !== 'function' || typeof getCurrentWsPath !== 'function') return null;
  const ws = state.status?.workspace;
  if ((ws?.hostId && ws.hostId !== 'local') || (ws?.hostKind && ws.hostKind !== 'local')) return null;
  const path = getCurrentWsPath();
  return path ? { workspaceId: getCurrentWsId(), path } : null;
}

function richImageSource(src, basePath) {
  if (/^(?:data:image\/|<svg\b)/i.test(src)) return { kind: 'inline', src };
  if (/^(?:[a-z][\w+.-]*:|[\\/]{2})/i.test(src) && !/^(?:file:\/\/|[a-z]:[\\/])/i.test(src)) return null;
  return { kind: 'file', path: src, basePath: basePath || '' };
}

function renderMessageImages(images, opts) {
  if (!images?.length || typeof renderRichImage !== 'function') return '';
  const items = images.map(image => {
    const source = image.id && opts.target ? { kind: 'omp', target: opts.target, id: image.id }
      : image.src && richImageSource(image.src, opts.basePath);
    return source ? renderRichImage(source, image.alt || tr('图片', 'Image'), opts) : '';
  }).join('');
  return items ? `<div class="message-images">${items}</div>` : '';
}

function renderRichMessage(message, opts = {}) {
  const options = { compact: true, wikilinks: false, ...opts };
  const text = message.text ? renderArtifactMarkdown(message.text, options) : '';
  return text + renderMessageImages(message.images, options);
}

function markdownLink(label, url, full) {
  const safeLabel = escapeHtml(label);
  const safeUrl = escapeHtml(url);
  if (/^(?:https?:|mailto:)/i.test(url)) {
    return `<a href="${safeUrl}" target="_blank" rel="noopener noreferrer" data-ext-url="${safeUrl}">${safeLabel}</a>`;
  }
  if (!/^file:\/\//i.test(url) && /^(?:#|\/\/|[a-zA-Z][a-zA-Z0-9+.-]*:)/.test(url)) return escapeHtml(full);
  let tip = url;
  if (/^file:\/\//i.test(url)) {
    try { tip = decodeURIComponent(url.replace(/^file:\/+/i, (m) => (m.length >= 8 ? '/' : '')).replace(/^\/([a-zA-Z]:\/)/, '$1')); } catch {}
  }
  return `<button type="button" class="md-filelink" data-open-md-file="${safeUrl}" data-tip="${escapeHtml(tip)}">${safeLabel}</button>`;
}

// Match source text only. Never run emphasis or link substitutions inside
// generated attributes, image payloads, inline code or other interactive nodes.
const MD_INLINE_TOKEN = /`([^`\n]+)`|\[\[([^\]|\n]+?)(?:\|([^\]\n]+?))?\]\]|(!?)\[([^\]\n]*)\]\((?:<([^>\n]+)>|((?:[^()\s]|\([^()\n]*\))+))(?:\s+"[^"\n]*")?\)|<img\s+[^>\n]*>|<svg\b[^\n]*?<\/svg\s*>/gi;

function markdownImageParts(match) {
  if (match[4] === '!') return { alt: match[5], src: match[6] || match[7] };
  if (/^<svg\b/i.test(match[0])) return { src: match[0], alt: 'SVG' };
  if (!/^<img\s/i.test(match[0])) return null;
  const src = /\ssrc\s*=\s*(["'])(.*?)\1/i.exec(match[0])?.[2];
  return src ? { src, alt: /\salt\s*=\s*(["'])(.*?)\1/i.exec(match[0])?.[2] || '' } : null;
}

// Avoid leaking XML, fenced diagrams or encoded bytes into single-line previews.
function richMessagePreview(text) {
  const excerpt = String(text || '').slice(0, 640)
    .replace(/```(?:svg|mermaid|mmd)\b[\s\S]*?(?:```|$)/gi, ' ')
    .replace(/<svg\b[\s\S]*?(?:<\/svg\s*>|$)|<img\s[^>]*(?:>|$)/gi, ' ')
    .replace(/!\[([^\]\n]*)\]\([^\n]*(?:\)|$)/g, ' $1 ')
    .replace(/data:image\/\S+/gi, '');
  return stripMarkdownPreview(excerpt, 150);
}

function richMessageThumbnails(message, opts) {
  if (!message || typeof renderRichImage !== 'function') return '';
  const images = message.images?.slice(0, 2) || [];
  if (images.length < 2 && message.text) {
    const excerpt = message.text.slice(0, 1200).replace(/```([^\n]*)\n([\s\S]*?)(?:```|$)/g, (_, lang, code) =>
      lang.trim().toLowerCase() === 'svg' ? code.replace(/\n/g, ' ') : '');
    for (const match of excerpt.matchAll(MD_INLINE_TOKEN)) {
      const image = markdownImageParts(match);
      if (!image || !richImageSource(image.src)) continue;
      if (image.alt === 'SVG' && images.some(img => img.mime === 'image/svg+xml')) continue;
      images.push(image);
      if (images.length === 2) break;
    }
  }
  return renderMessageImages(images, opts);
}

function markdownEmphasis(text) {
  return escapeHtml(text).replace(/\*\*([^*\n]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/~~([^~\n]+?)~~/g, '<del>$1</del>')
    .replace(/(^|[^*\w])\*([^*\n]+?)\*(?!\*)/g, '$1<em>$2</em>');
}

function renderMarkdownInline(raw, opts = {}) {
  const line = String(raw || '');
  let html = '', start = 0;
  for (const match of line.matchAll(MD_INLINE_TOKEN)) {
    html += markdownEmphasis(line.slice(start, match.index));
    start = match.index + match[0].length;
    const [full, code, wiki, alias, mark, label, path, url] = match;
    if (code) html += `<code>${escapeHtml(code)}</code>`;
    else if (wiki && opts.wikilinks !== false) {
      const target = normalizeWikiLinkTarget(wiki);
      let display = (alias || wiki).trim();
      if (!alias && typeof resolveKnowledgeNodeMeta === 'function') {
        const meta = resolveKnowledgeNodeMeta(target);
        if (meta?.label && !meta.isFallbackHash) display = shortLabel(meta.label, 42);
      }
      html += target ? `<button type="button" class="md-wikilink" data-open-kb="${escapeHtml(target)}" data-tip="${escapeHtml(target)}">${escapeHtml(display)}</button>` : escapeHtml(full);
    } else if (mark === '') html += markdownLink(label, path || url, full);
    else {
      const image = markdownImageParts(match);
      if (!image || typeof renderRichImage !== 'function') { html += escapeHtml(full); continue; }
      const source = richImageSource(image.src, opts.basePath);
      html += source ? renderRichImage(source, image.alt || tr('图片', 'Image'), opts)
        : `<span class="muted">${escapeHtml(image.alt || tr('图片', 'Image'))} · ${tr('不加载外部图片', 'External image not loaded')}</span>`;
    }
  }
  return html + markdownEmphasis(line.slice(start));
}

function splitMarkdownTableRow(line) {
  const trimmed = line.trim().replace(/^\|/, '').replace(/\|$/, '');
  return trimmed.split('|').map((cell) => cell.trim());
}

function renderArtifactMarkdown(rawText, opts = {}) {
  let src = String(rawText || '').replace(/\r\n?/g, '\n');
  const blocks = [];
  const fmMatch = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(src);
  if (fmMatch && /:/.test(fmMatch[1])) {
    const fmBody = fmMatch[1].trim();
    const fmLines = fmBody ? fmBody.split('\n').length : 0;
    blocks.push(
      `<details class="md-frontmatter"><summary>YAML Frontmatter (${fmLines} ${tr('行', 'lines')})</summary><pre>${escapeHtml(fmBody)}</pre></details>`,
    );
    src = src.slice(fmMatch[0].length);
  }

  const lines = src.split('\n');
  let i = 0;
  let scanSvg = typeof renderRichImage === 'function';
  const isSpecialStart = (ln, nextLn) => {
    const t = ln.trim();
    if (!t) return true;
    if (/^```/.test(t) || (scanSvg && /^<svg\b/i.test(t))) return true;
    if (/^#{1,6}\s+/.test(t)) return true;
    if (/^(?:---+|\*\*\*+|___+)\s*$/.test(t)) return true;
    if (/^>\s?/.test(t)) return true;
    if (/^\s*[-*+]\s+/.test(ln) || /^\s*\d+\.\s+/.test(ln)) return true;
    if (ln.includes('|') && typeof nextLn === 'string' && /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(nextLn.trim())) return true;
    return false;
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();
    if (!trimmed) {
      i += 1;
      continue;
    }
    if (scanSvg && /^<svg\b/i.test(trimmed)) {
      let end = i;
      while (end < lines.length && !/<\/svg\s*>/i.test(lines[end])) end++;
      if (end < lines.length) {
        const svg = lines.slice(i, end + 1).join('\n').trim();
        if (/<\/svg\s*>$/i.test(svg)) {
          blocks.push(renderRichImage({ kind: 'inline', src: svg }, 'SVG', opts));
          i = end + 1;
          continue;
        }
        blocks.push(`<p>${renderMarkdownInline(trimmed, opts)}</p>`);
        i++;
        continue;
      }
      scanSvg = false;
    }
    const fenceMatch = /^```([^\s`]*)/.exec(trimmed);
    if (fenceMatch) {
      const lang = fenceMatch[1] || '';
      const codeLines = [];
      i += 1;
      while (i < lines.length && !/^```\s*$/.test(lines[i].trim())) {
        codeLines.push(lines[i]);
        i += 1;
      }
      const closed = i < lines.length;
      if (closed) i += 1;
      const codeBody = codeLines.join('\n');
      if (closed && /^svg$/i.test(lang) && typeof renderRichImage === 'function' && /^<svg\b/i.test(codeBody.trim())) {
        blocks.push(renderRichImage({ kind: 'inline', src: codeBody.trim() }, 'SVG', opts));
        continue;
      }
      const allowDiagram = closed && codeBody.length <= 32768 && codeLines.length <= 400;
      if (allowDiagram && lang && typeof renderDiagramBlock === 'function') {
        const diagramHtml = renderDiagramBlock(lang, codeBody);
        if (diagramHtml) {
          blocks.push(diagramHtml);
          continue;
        }
      } else if (allowDiagram && lang.toLowerCase() === 'mermaid' && typeof renderMermaidBlock === 'function') {
        const diagramHtml = renderMermaidBlock(codeBody);
        if (diagramHtml) {
          blocks.push(diagramHtml);
          continue;
        }
      }
      blocks.push(
        `<div class="md-code-block">${lang ? `<div class="md-code-lang">${escapeHtml(lang)}</div>` : ''}<pre><code>${escapeHtml(codeBody)}</code></pre></div>`,
      );
      continue;
    }
    const headMatch = /^(#{1,6})\s+(.+?)\s*#*$/.exec(trimmed);
    if (headMatch) {
      const level = headMatch[1].length;
      blocks.push(`<h${level}>${renderMarkdownInline(headMatch[2], opts)}</h${level}>`);
      i += 1;
      continue;
    }
    if (/^(?:---+|\*\*\*+|___+)\s*$/.test(trimmed)) {
      blocks.push('<hr/>');
      i += 1;
      continue;
    }
    if (/^>\s?/.test(trimmed)) {
      const qLines = [];
      while (i < lines.length && /^>\s?/.test(lines[i].trim())) {
        qLines.push(renderMarkdownInline(lines[i].trim().replace(/^>\s?/, ''), opts));
        i += 1;
      }
      blocks.push(`<blockquote>${qLines.join('<br/>')}</blockquote>`);
      continue;
    }
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|?\s*$/.test(lines[i + 1].trim())
    ) {
      const headers = splitMarkdownTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        rows.push(splitMarkdownTableRow(lines[i]));
        i += 1;
      }
      const colClasses = headers.map((h, ci) => {
        const plainH = stripMarkdownPreview(h, 0);
        let maxCellLen = plainH.length;
        for (const r of rows) {
          const cellLen = stripMarkdownPreview(r[ci] || '', 0).length;
          if (cellLen > maxCellLen) maxCellLen = cellLen;
        }
        if (maxCellLen <= 14) return ' class="md-col-compact"';
        if (maxCellLen <= 28) return ' class="md-col-med"';
        return '';
      });
      const thead = `<thead><tr>${headers.map((h, ci) => `<th${colClasses[ci]}>${renderMarkdownInline(h, opts)}</th>`).join('')}</tr></thead>`;
      const tbody = rows.length
        ? `<tbody>${rows.map((r) => `<tr>${headers.map((_, ci) => `<td${colClasses[ci]}>${renderMarkdownInline(r[ci] || '', opts)}</td>`).join('')}</tr>`).join('')}</tbody>`
        : '';
      blocks.push(`<div class="md-table-wrap"><table class="md-table">${thead}${tbody}</table></div>`);
      continue;
    }
    const ulMatch = /^(\s*)[-*+]\s+(.+)$/.exec(line);
    if (ulMatch) {
      const items = [];
      while (i < lines.length) {
        const m = /^(\s*)[-*+]\s+(.+)$/.exec(lines[i]);
        if (!m) break;
        const pad = Math.min(Math.floor(m[1].length / 2), 3) * 14;
        items.push(`<li${pad ? ` style="margin-left:${pad}px;"` : ''}>${renderMarkdownInline(m[2], opts)}</li>`);
        i += 1;
      }
      blocks.push(`<ul>${items.join('')}</ul>`);
      continue;
    }
    const olMatch = /^(\s*)\d+\.\s+(.+)$/.exec(line);
    if (olMatch) {
      const items = [];
      while (i < lines.length) {
        const m = /^(\s*)\d+\.\s+(.+)$/.exec(lines[i]);
        if (!m) break;
        const pad = Math.min(Math.floor(m[1].length / 2), 3) * 14;
        items.push(`<li${pad ? ` style="margin-left:${pad}px;"` : ''}>${renderMarkdownInline(m[2], opts)}</li>`);
        i += 1;
      }
      blocks.push(`<ol>${items.join('')}</ol>`);
      continue;
    }
    const paraLines = [];
    while (i < lines.length && !isSpecialStart(lines[i], lines[i + 1])) {
      paraLines.push(renderMarkdownInline(lines[i], opts));
      i += 1;
    }
    if (paraLines.length) {
      blocks.push(`<p>${paraLines.join('<br/>')}</p>`);
    } else {
      i += 1;
    }
  }
  const extraClass = opts && opts.compact ? ' kb-md-view' : '';
  return `<div class="md-view${extraClass}">${blocks.join('')}</div>`;
}

function stripMarkdownPreview(rawText, maxLen = 160) {
  let src = String(rawText || '').replace(/\r\n?/g, '\n');
  src = src.replace(/^---\n[\s\S]*?\n---(?:\n|$)/, '');
  src = src
    .replace(/```[^\n]*\n([\s\S]*?)```/g, ' $1 ')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .replace(/^\s*[-*+]\s+/gm, '· ')
    .replace(/\[\[([^\]|\n]+?)\|([^\]\n]+?)\]\]/g, '$2')
    .replace(/\[\[([^\]\n]+?)\]\]/g, '$1')
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, '$1')
    .replace(/\*\*([^*\n]+?)\*\*/g, '$1')
    .replace(/~~([^~\n]+?)~~/g, '$1')
    .replace(/(^|[^*\w])\*([^*\n]+?)\*(?!\*)/g, '$1$2')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
  if (!maxLen || src.length <= maxLen) return src;
  return `${src.slice(0, maxLen - 1)}…`;
}

async function copyTextSilently(text) {
  const value = String(text || '');
  if (!value) return false;
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(value);
      return true;
    }
    if (typeof document !== 'undefined' && typeof document.createElement === 'function' && document.body) {
      const ta = document.createElement('textarea');
      ta.value = value;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
      ta.remove();
      return Boolean(ok);
    }
  } catch {
    // Ignore clipboard rejection in restricted frames
  }
  return false;
}

function normalizePosixSegments(raw) {
  const parts = String(raw || '').replace(/\\/g, '/').split('/');
  const out = [];
  for (const seg of parts) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (out.length) out.pop();
    } else {
      out.push(seg);
    }
  }
  return out.join('/');
}

function resolveLogicalRelativePath(baseFilePath, rawLink) {
  let clean = String(rawLink || '').trim();
  const hashIdx = clean.indexOf('#');
  if (hashIdx >= 0) clean = clean.slice(0, hashIdx);
  const queryIdx = clean.indexOf('?');
  if (queryIdx >= 0) clean = clean.slice(0, queryIdx);
  clean = clean.replace(/\\/g, '/');
  if (!clean) return '';
  const baseNorm = normalizePosixSegments(baseFilePath || '');
  const baseDir = baseNorm.includes('/') ? baseNorm.slice(0, baseNorm.lastIndexOf('/')) : '';
  return normalizePosixSegments(baseDir ? `${baseDir}/${clean}` : clean);
}

function findMatchingSessionArtifact(artifactMap, rawLink, currentArtifactPath, currentRunId) {
  if (!Array.isArray(artifactMap) || artifactMap.length === 0) return null;
  let clean = String(rawLink || '').trim();
  if (!clean || /^file:\/\//i.test(clean) || /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(clean)) return null;
  const hashIdx = clean.indexOf('#');
  if (hashIdx >= 0) clean = clean.slice(0, hashIdx);
  const queryIdx = clean.indexOf('?');
  if (queryIdx >= 0) clean = clean.slice(0, queryIdx);
  const direct = normalizePosixSegments(clean);
  const relativeToCurrent = resolveLogicalRelativePath(currentArtifactPath || '', clean);
  const targets = [relativeToCurrent, direct].filter(Boolean);
  if (!targets.length) return null;

  const matchesPath = (a) => {
    const p = normalizePosixSegments(a && a.path ? a.path : '');
    return Boolean(p && targets.includes(p));
  };
  if (currentRunId) {
    const sameRun = artifactMap.find((a) => a && a.runId === currentRunId && matchesPath(a));
    if (sameRun) return sameRun;
  }
  const allHits = artifactMap.filter(matchesPath);
  if (allHits.length === 1) return allHits[0];
  return null;
}

function parseJsonArtifact(title, meta, text) {
  const src = String(text || '').trim();
  if (!src || src.length > 1500000) return null;
  const first = src[0];
  if (first !== '{' && first !== '[') return null;
  try {
    return { ok: true, value: JSON.parse(src) };
  } catch {
    return null;
  }
}

function renderJsonTree(value, opts = {}) {
  const defaultOpenDepth = typeof opts.defaultOpenDepth === 'number' ? opts.defaultOpenDepth : 2;
  const maxNodes = typeof opts.maxNodes === 'number' ? opts.maxNodes : 2500;
  let renderedCount = 0;
  let truncated = false;

  const renderPrimitive = (v) => {
    if (v === null) return '<span class="json-null">null</span>';
    if (typeof v === 'boolean') return `<span class="json-bool">${v ? 'true' : 'false'}</span>`;
    if (typeof v === 'number') return `<span class="json-num">${escapeHtml(String(v))}</span>`;
    return `<span class="json-str">"${escapeHtml(String(v))}"</span>`;
  };

  const buildNode = (val, keyLabel, depth) => {
    renderedCount += 1;
    if (renderedCount > maxNodes) {
      truncated = true;
      return '';
    }
    const keyHtml = keyLabel !== null
      ? `<span class="json-key">"${escapeHtml(String(keyLabel))}"</span><span class="json-punct">: </span>`
      : '';
    if (val === null || typeof val !== 'object') {
      return `<div class="json-leaf">${keyHtml}${renderPrimitive(val)}</div>`;
    }
    const isArr = Array.isArray(val);
    const entries = isArr ? val.map((item, idx) => [idx, item]) : Object.entries(val);
    const openChar = isArr ? '[' : '{';
    const closeChar = isArr ? ']' : '}';
    if (entries.length === 0) {
      return `<div class="json-leaf">${keyHtml}<span class="json-punct">${openChar}${closeChar}</span></div>`;
    }
    const countLabel = isArr
      ? tr(`${entries.length} 项`, `${entries.length} items`)
      : tr(`${entries.length} 键`, `${entries.length} keys`);
    const previewHint = !isArr && depth > 0
      ? entries.slice(0, 3).map(([k]) => String(k)).join(', ') + (entries.length > 3 ? ', …' : '')
      : '';
    const isOpen = depth < defaultOpenDepth;
    const childrenHtml = entries.map(([k, child]) => buildNode(child, isArr ? null : k, depth + 1)).join('');
    return `<details class="json-node" data-json-depth="${depth}"${isOpen ? ' open' : ''}>
      <summary class="json-summary">${keyHtml}<span class="json-punct">${openChar}</span><span class="json-meta">${escapeHtml(countLabel)}${previewHint ? ` · ${escapeHtml(previewHint)}` : ''}</span><span class="json-punct json-close-inline">${closeChar}</span></summary>
      <div class="json-children">${childrenHtml}</div>
      <div class="json-close-line"><span class="json-punct">${closeChar}</span></div>
    </details>`;
  };

  const rootSummary = Array.isArray(value)
    ? `JSON Array · ${tr(`${value.length} 项`, `${value.length} items`)}`
    : (value && typeof value === 'object')
      ? `JSON Object · ${tr(`${Object.keys(value).length} 键`, `${Object.keys(value).length} keys`)}`
      : 'JSON';
  const treeBody = buildNode(value, null, 0);
  const truncBanner = truncated
    ? `<div class="muted json-trunc-note">${tr(`节点超过 ${maxNodes} 个已截断，可点击右上角「源码」查看完整 JSON。`, `Truncated after ${maxNodes} nodes; switch to Raw to inspect the full JSON.`)}</div>`
    : '';
  return `<div class="json-view">
    <div class="json-toolbar">
      <span class="muted mono json-root-meta">${escapeHtml(rootSummary)}</span>
      <div class="json-toolbar-actions">
        <button type="button" class="btn sm ghost" data-json-tree-action="expand-all">${tr('全部展开', 'Expand All')}</button>
        <button type="button" class="btn sm ghost" data-json-tree-action="collapse-all">${tr('全部折叠', 'Collapse')}</button>
      </div>
    </div>
    <div class="json-tree-root">${treeBody}</div>
    ${truncBanner}
  </div>`;
}

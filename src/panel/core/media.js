// Shared by the sidebar and reader. Only validated, bounded image data reaches an <img>.
const RICH_PREVIEW_BYTES = 128 * 1024;
const RICH_TEXT_BYTES = 256 * 1024;
const RICH_IMAGE_BYTES = 5 * 1024 * 1024;
const RICH_RASTER_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const RICH_SVG_TYPE = 'image/svg+xml';
const RICH_TEXT_TYPES = new Set(['text/markdown', 'text/plain']);
const RICH_FAILURES = new Set(['unavailable', 'changed', 'unsupported', 'large']);

function createRichLimiter(limit) {
  const queue = [];
  let active = 0;
  function drain() {
    // The host request has no AbortSignal: keep its slot until it actually settles.
    while (active < limit && queue.length) {
      const job = queue.shift();
      job.signal?.removeEventListener('abort', job.cancel);
      active++;
      void job.run().then(job.resolve, job.reject).finally(() => {
        active--;
        drain();
      });
    }
  }
  return (run, signal) => new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('unavailable'));
    const job = { run, signal, resolve, reject, cancel() {
      queue.splice(queue.indexOf(job), 1);
      reject(new Error('unavailable'));
    } };
    signal?.addEventListener('abort', job.cancel, { once: true });
    queue.push(job);
    drain();
  });
}

const queueRichRead = createRichLimiter(3);
const queueRichImage = createRichLimiter(2);

function richByteLimit(mime, preview) {
  const limit = RICH_RASTER_TYPES.has(mime) ? RICH_IMAGE_BYTES
    : mime === RICH_SVG_TYPE || RICH_TEXT_TYPES.has(mime) ? RICH_TEXT_BYTES : 0;
  return preview ? Math.min(limit, RICH_PREVIEW_BYTES) : limit;
}

// Validate length and padding without decoding and copying each chunk.
function richBase64Length(data) {
  if (typeof data !== 'string' || data.length % 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(data)) {
    throw new Error('unsupported');
  }
  return data.length * 0.75 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
}

async function readRichAsset(source, scope, preview = false, signal) {
  if (signal?.aborted) throw new Error('unavailable');
  if (source?.kind === 'inline') return decodeInlineRichAsset(source.src, preview);
  if ((source?.kind !== 'file' && source?.kind !== 'omp') || !scope?.workspaceId || !scope.path) {
    throw new Error('unavailable');
  }
  return queueRichRead(async () => {
    let offset = 0;
    let first;
    let chunks;
    do {
      if (signal?.aborted) throw new Error('unavailable');
      const input = { scope, source, preview };
      if (first) Object.assign(input, { offset, revision: first.revision });
      let reply;
      try {
        reply = await window.orca.plugin.request('panel.readRichAsset', input, { timeoutMs: 10000 });
      } catch {
        throw new Error('unavailable');
      }
      if (signal?.aborted) throw new Error('unavailable');
      if (reply?.ok !== true) throw new Error(RICH_FAILURES.has(reply?.reason) ? reply.reason : 'unavailable');
      if (first && (reply.revision !== first.revision || reply.mime !== first.mime || reply.total !== first.total)) {
        throw new Error('changed');
      }
      const limit = richByteLimit(reply.mime, preview);
      if (!limit || !Number.isSafeInteger(reply.total) || reply.total < 0 || typeof reply.revision !== 'string' || !reply.revision) {
        throw new Error('unsupported');
      }
      if (reply.total > limit) throw new Error('large');
      if (typeof reply.data !== 'string' || reply.data.length > 4 * Math.ceil((reply.total - offset) / 3)) {
        throw new Error('unsupported');
      }
      const size = richBase64Length(reply.data);
      offset += size;
      if (offset > reply.total || (offset < reply.total && (!size || size % 3 || reply.data.endsWith('=')))) {
        throw new Error('unsupported');
      }
      if (!first && offset === reply.total) return { mime: reply.mime, data: reply.data };
      first ??= reply;
      (chunks ??= []).push(reply.data);
    } while (offset < first.total);
    return { mime: first.mime, data: chunks.join('') };
  }, signal);
}

function richEncodeBytes(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(binary);
}

function richDataUrl(src) {
  return /^data:(image\/(?:png|jpeg|webp|svg\+xml))(?:;charset=utf-8)?(;base64)?,/i.exec(src);
}

function decodeInlineRichAsset(src, preview) {
  if (typeof src !== 'string') throw new Error('unsupported');
  const dataUrl = richDataUrl(src);
  const mime = dataUrl ? dataUrl[1].toLowerCase() : RICH_SVG_TYPE;
  const limit = richByteLimit(mime, preview);
  if (dataUrl?.[2]) {
    const start = dataUrl[0].length;
    if (src.length - start > 4 * Math.ceil(limit / 3)) throw new Error('large');
    const data = src.slice(start);
    if (richBase64Length(data) > limit) throw new Error('large');
    return { mime, data };
  }
  if (!dataUrl && !/^\s*(?:<\?xml\s|<svg[\s/>])/.test(src)) throw new Error('unsupported');
  const start = dataUrl?.[0].length ?? 0;
  if (src.length - start > (dataUrl ? 3 : 1) * limit) throw new Error('large');
  if (mime !== RICH_SVG_TYPE) {
    const encoded = src.slice(start);
    if (/%(?![\da-f]{2})|[^\x21-\x7e]/i.test(encoded)) throw new Error('unsupported');
    const raw = encoded.replace(/%([\da-f]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
    if (raw.length > limit) throw new Error('large');
    return { mime, data: btoa(raw) };
  }
  let text;
  try {
    text = dataUrl ? decodeURIComponent(src.slice(start)) : src;
  } catch {
    throw new Error('unsupported');
  }
  const bytes = new TextEncoder().encode(text);
  if (bytes.length > limit) throw new Error('large');
  return { mime, data: richEncodeBytes(bytes) };
}

function richDimensions(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 1 || height < 1) throw new Error('unsupported');
  if (width > 8192 || height > 8192 || width * height > 24 * 1024 * 1024) throw new Error('large');
  return { width, height };
}

function richRasterDimensions(mime, raw) {
  const byte = (i) => raw.charCodeAt(i);
  const be16 = (i) => byte(i) * 256 + byte(i + 1);
  const be32 = (i) => be16(i) * 65536 + be16(i + 2);
  const le16 = (i) => byte(i) + 256 * byte(i + 1);
  const le24 = (i) => le16(i) + 65536 * byte(i + 2);
  const le32 = (i) => le16(i) + 65536 * le16(i + 2);

  if (mime === 'image/png' && raw.startsWith('\x89PNG\r\n\x1a\n') && be32(8) === 13 && raw.startsWith('IHDR', 12)) {
    let hasData = false;
    for (let p = 33; p + 12 <= raw.length;) {
      const end = p + 12 + be32(p);
      if (end > raw.length || raw.startsWith('acTL', p + 4)) break;
      if (raw.startsWith('IDAT', p + 4)) hasData = true;
      if (raw.startsWith('IEND', p + 4) && hasData) return richDimensions(be32(16), be32(20));
      p = end;
    }
  }
  if (mime === 'image/jpeg' && raw.startsWith('\xff\xd8')) {
    for (let p = 2; p < raw.length && byte(p++) === 0xff;) {
      while (byte(p) === 0xff) p++;
      const tag = byte(p++);
      const length = be16(p);
      if (tag === 0xda || !(length >= 2 && p + length <= raw.length)) break;
      if (tag >= 0xc0 && tag <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(tag) && length >= 8) {
        return richDimensions(be16(p + 5), be16(p + 3));
      }
      p += length;
    }
  }
  if (mime === 'image/webp' && raw.startsWith('RIFF') && raw.startsWith('WEBP', 8) && le32(4) === raw.length - 8) {
    let canvas;
    let bitmap;
    let p = 12;
    for (; p + 8 <= raw.length;) {
      const tag = raw.slice(p, p + 4);
      const size = le32(p + 4);
      const start = p + 8;
      p = start + size + size % 2;
      if (p > raw.length || tag === 'ANIM' || tag === 'ANMF') throw new Error('unsupported');
      if (tag === 'VP8X' && size === 10 && start === 20 && !(byte(start) & 2)) {
        canvas = richDimensions(le24(start + 4) + 1, le24(start + 7) + 1);
      } else if (tag === 'VP8 ' && size >= 10 && raw.startsWith('\x9d\x01\x2a', start + 3) && !bitmap) {
        bitmap = richDimensions(le16(start + 6) & 0x3fff, le16(start + 8) & 0x3fff);
      } else if (tag === 'VP8L' && size >= 5 && byte(start) === 0x2f && !bitmap) {
        const dimensions = le32(start + 1);
        bitmap = richDimensions((dimensions & 0x3fff) + 1, ((dimensions >>> 14) & 0x3fff) + 1);
      } else if (tag === 'VP8X' || tag === 'VP8 ' || tag === 'VP8L') {
        throw new Error('unsupported');
      }
    }
    if (p === raw.length && bitmap && (!canvas || (canvas.width === bitmap.width && canvas.height === bitmap.height))) return bitmap;
  }
  throw new Error('unsupported');
}

const RICH_SVG_NS = 'http://www.w3.org/2000/svg';
const RICH_SVG_TAGS = new Set('svg g defs path rect circle ellipse line polyline polygon text tspan title desc linearGradient radialGradient stop marker clipPath'.split(' '));
const RICH_SVG_GEOMETRY = new Set(('viewBox width height x y x1 x2 y1 y2 cx cy r rx ry fx fy fr dx dy points d pathLength ' +
  'stroke-width stroke-dasharray stroke-dashoffset stroke-miterlimit stroke-opacity fill-opacity opacity stop-opacity ' +
  'font-size letter-spacing word-spacing textLength rotate transform gradientTransform refX refY markerWidth markerHeight offset').split(' '));
const RICH_SVG_PRESENTATION = new Set(('preserveAspectRatio fill-rule clip-rule stroke-linejoin stroke-linecap vector-effect ' +
  'text-anchor dominant-baseline alignment-baseline font-family font-style font-weight lengthAdjust ' +
  'gradientUnits spreadMethod markerUnits orient clipPathUnits shape-rendering text-rendering').split(' '));
const RICH_SVG_PAINT = new Set(['color', 'fill', 'stroke', 'stop-color']);
const RICH_SVG_REFS = new Set(['marker-start', 'marker-mid', 'marker-end', 'clip-path']);
const RICH_SVG_STYLE = new Set([...RICH_SVG_PAINT, ...RICH_SVG_REFS, ...RICH_SVG_PRESENTATION,
  ...Array.from(RICH_SVG_GEOMETRY).filter(name => /^(?:stroke-|fill-|font-|opacity$|stop-|letter-|word-)/.test(name))]);
const RICH_SVG_NUMBER = /[+-]?(?:\d*\.\d+|\d+\.?\d*)(?:e[+-]?\d+)?/gi;
const RICH_PALETTE = ['#60a5fa', '#34d399', '#fbbf24', '#a78bfa', '#f472b6', '#38bdf8'];
const RICH_THEME = { fg: '--fg', accent: '--primary', muted: '--muted-fg', surface: '--card', border: '--border',
  success: '--ok', warning: '--warn', error: '--danger' };
const RICH_SVG_THEME_VAR = /^var\(\s*--(fg|accent|muted|surface|border|success|warning|error|c[1-6])\s*\)$/;
const RICH_COLOR = /^(?:#[0-9a-f]{3,8}|[a-z]+|(?:rgba?|hsla?|oklch|oklab|lab|lch|color)\([\w.+%/,\s-]+\))$/i;
const RICH_LOCAL_REF = /^url\(\s*(['"]?)#([\w.:-]{1,80})\1\s*\)$/;

function richSvgPaint(value) {
  return RICH_COLOR.test(value) && CSS.supports('color', value);
}

function sanitizeRichSvg(raw, themeOwner) {
  // Refuse DTDs, processing instructions other than the XML declaration, and entity expansion.
  if (/<!(?:DOCTYPE|ENTITY)\b/i.test(raw) || /<\?(?!xml\s)/i.test(raw)) throw new Error('unsupported');
  const root = new DOMParser().parseFromString(raw, 'image/svg+xml').documentElement;
  if (root.localName !== 'svg' || (root.namespaceURI !== null && root.namespaceURI !== RICH_SVG_NS)) {
    throw new Error('unsupported');
  }
  const output = document.implementation.createDocument(RICH_SVG_NS, 'svg');
  const sanitized = output.documentElement;
  const references = new Map();
  const targets = new Map();
  const colors = new Map();
  let computed;
  let count = 0;
  let commands = 0;
  let markers = 0;
  let markerNodes = 0;
  let markerCommands = 0;
  let clipCommands = 0;
  let referencedCommands = 0;
  let usesCurrentColor = false;

  function paint(value) {
    const key = RICH_SVG_THEME_VAR.exec(value)?.[1];
    if (!key) return richSvgPaint(value) ? value : '';
    if (!colors.has(key)) {
      computed ??= getComputedStyle(themeOwner || document.documentElement);
      const fallback = key[0] === 'c' ? RICH_PALETTE[Number(key[1]) - 1] : '';
      const color = computed.getPropertyValue(`--${key}`).trim();
      const alias = computed.getPropertyValue(RICH_THEME[key] ?? `--${key}`).trim();
      const mapped = key === 'accent' || key === 'muted' ? alias : color;
      colors.set(key, richSvgPaint(mapped) ? mapped : richSvgPaint(alias) ? alias : fallback);
    }
    return colors.get(key);
  }
  function setAttribute(dest, name, value, definition) {
    const color = RICH_SVG_PAINT.has(name);
    const reference = RICH_SVG_REFS.has(name);
    if (color || reference) {
      const local = definition ? null : RICH_LOCAL_REF.exec(value);
      const strokeOrFill = name === 'fill' || name === 'stroke';
      if (local && (reference || strokeOrFill)) {
        let refs = references.get(dest);
        if (!refs) references.set(dest, refs = new Map());
        refs.set(name, local[2]);
      } else {
        const lower = value.toLowerCase();
        const safe = (strokeOrFill || reference) && lower === 'none' ? 'none'
          : strokeOrFill && (lower === 'context-fill' || lower === 'context-stroke') ? lower
          : color ? paint(value) : '';
        if (safe) {
          references.get(dest)?.delete(name);
          usesCurrentColor ||= safe.toLowerCase() === 'currentcolor';
          dest.setAttribute(name, safe);
        }
      }
      return;
    }
    if (RICH_SVG_PRESENTATION.has(name)) {
      if (value.length <= 120 && /^[\p{L}\d.,%\s'"+-]+$/u.test(value)) dest.setAttribute(name, value);
      return;
    }
    if (!RICH_SVG_GEOMETRY.has(name) || !value || value.length > 65536 || !/^[\w.,%()+\s-]+$/.test(value)) return;
    if (name === 'd' || name === 'points') {
      commands += value.length;
      if (definition === 'marker') markerCommands += value.length;
      if (definition === 'clipPath') clipCommands += value.length;
      if (commands > 100 * 1024 || markerCommands > 4096 || clipCommands > 12 * 1024) throw new Error('large');
    }
    for (const match of value.matchAll(RICH_SVG_NUMBER)) {
      if (Math.abs(Number(match[0])) > 100000) throw new Error('large');
    }
    dest.setAttribute(name, value);
  }
  function copy(src, dest, depth, definition) {
    if (++count > 2500 || depth > 24) throw new Error('large');
    if (dest.localName === 'marker') {
      if (++markers > 24) throw new Error('large');
      definition = 'marker';
    } else if (dest.localName === 'clipPath') {
      definition = 'clipPath';
    }
    if (definition === 'marker' && ++markerNodes > 96) throw new Error('large');
    for (const { name, value, namespaceURI } of src.attributes) {
      const trimmed = value.trim();
      if (namespaceURI === 'http://www.w3.org/XML/1998/namespace' && name === 'xml:space' &&
          (trimmed === 'default' || trimmed === 'preserve')) {
        dest.setAttributeNS(namespaceURI, name, trimmed);
      } else if (namespaceURI === null) {
        if (name === 'id' && /^[\w.:-]{1,80}$/.test(trimmed) && !targets.has(trimmed)) {
          targets.set(trimmed, dest.localName);
          dest.setAttribute('id', trimmed);
        } else if (name !== 'style') {
          setAttribute(dest, name, trimmed, definition);
        }
      }
    }
    const style = src.getAttribute('style');
    if (style) {
      for (const declaration of style.split(';')) {
        const colon = declaration.indexOf(':');
        if (colon < 0) continue;
        const property = declaration.slice(0, colon).trim();
        const val = declaration.slice(colon + 1).trim();
        if (RICH_SVG_STYLE.has(property)) setAttribute(dest, property, val, definition);
        else if (depth === 0 && (property === 'background' || property === 'background-color')) {
          const safe = paint(val);
          if (safe) dest.setAttribute('style', `background-color:${safe}`);
        }
      }
    }
    if (dest.localName === 'marker') {
      // Prevent marker geometry from inheriting another marker and expanding recursively.
      for (const position of ['start', 'mid', 'end']) dest.setAttribute(`marker-${position}`, 'none');
    }
    for (const child of src.childNodes) {
      if ((child.nodeType === 3 || child.nodeType === 4) && /^(?:text|tspan|title|desc)$/.test(src.localName)) {
        dest.appendChild(output.createTextNode(child.nodeValue));
      } else if (child.nodeType === 1 && child.namespaceURI === root.namespaceURI && RICH_SVG_TAGS.has(child.localName)) {
        if ((child.localName === 'svg') || (definition && !/^(?:g|path|rect|circle|ellipse|line|polyline|polygon)$/.test(child.localName))) continue;
        const node = output.createElementNS(RICH_SVG_NS, child.localName);
        copy(child, node, depth + 1, definition);
        dest.appendChild(node);
      }
    }
  }
  copy(root, sanitized, 0, '');
  if (usesCurrentColor && !sanitized.hasAttribute('color')) {
    const fg = paint('var(--fg)');
    if (fg) sanitized.setAttribute('color', fg);
  }
  for (const [dest, refs] of references) {
    for (const [name, id] of refs) {
      const target = targets.get(id);
      if (name.startsWith('marker-') ? target !== 'marker' : name === 'clip-path' ? target !== 'clipPath'
        : target !== 'linearGradient' && target !== 'radialGradient') continue;
      if (name === 'marker-mid') {
        // Unlike start/end arrows, mid markers multiply by every vertex.
        if (!/^(?:path|polyline|polygon)$/.test(dest.localName)) continue;
        referencedCommands += (dest.getAttribute('d') ?? dest.getAttribute('points') ?? '').length;
        if (referencedCommands > 8192) throw new Error('large');
      }
      dest.setAttribute(name, `url(#${id})`);
    }
  }
  const vb = (sanitized.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  const validViewBox = vb.length === 4 && vb.every(Number.isFinite) && vb[2] > 0 && vb[3] > 0;
  if (!validViewBox) sanitized.removeAttribute('viewBox');
  const px = (attr) => {
    const value = sanitized.getAttribute(attr);
    return value && /^\d*\.?\d+(?:px)?$/.test(value) ? parseFloat(value) : undefined;
  };
  const widthAttr = px('width');
  const heightAttr = px('height');
  const ratio = validViewBox ? vb[2] / vb[3] : 0;
  const size = richDimensions(widthAttr ?? (heightAttr && ratio ? heightAttr * ratio : validViewBox ? vb[2] : 300),
    heightAttr ?? (widthAttr && ratio ? widthAttr / ratio : validViewBox ? vb[3] : 150));
  sanitized.setAttribute('width', String(size.width));
  sanitized.setAttribute('height', String(size.height));
  return { ...size, src: `data:${RICH_SVG_TYPE},${encodeURIComponent(new XMLSerializer().serializeToString(sanitized))}` };
}

function validateRichImage(asset, owner) {
  if (!RICH_RASTER_TYPES.has(asset.mime) && asset.mime !== RICH_SVG_TYPE) throw new Error('unsupported');
  const raw = atob(asset.data);
  if (asset.mime === RICH_SVG_TYPE) {
    const bytes = Uint8Array.from(raw, c => c.charCodeAt(0));
    try {
      return sanitizeRichSvg(new TextDecoder('utf-8', { fatal: true }).decode(bytes), owner);
    } catch (error) {
      throw new Error(error.message === 'large' ? 'large' : 'unsupported');
    }
  }
  const size = richRasterDimensions(asset.mime, raw);
  return { ...size, src: `data:${asset.mime};base64,${asset.data}` };
}

function richImageLabel(alt, reason) {
  let message;
  switch (reason) {
    case 'loading': message = tr('正在加载图片…', 'Loading image…'); break;
    case 'offer': message = tr('打开大图', 'Open large image'); break;
    case 'large': message = tr('图片超出预览限制', 'Image exceeds preview limits'); break;
    case 'unsupported': message = tr('不支持此图片', 'Unsupported image'); break;
    case 'changed': message = tr('图片已更改', 'Image changed'); break;
    case 'open': message = tr('查看图片', 'View image'); break;
    default: message = tr('图片不可用', 'Image unavailable');
  }
  return alt ? `${message} · ${alt}` : message;
}

function renderRichImage(source, alt, opts = {}) {
  const label = String(alt ?? '').slice(0, 240);
  const scope = opts.scope ?? null;
  const css = opts.compact ? ' class="is-compact"' : '';
  const fallback = (reason) => `<span class="rich-image-status" data-rich-state="${reason}">${escapeHtml(richImageLabel(label, reason))}</span>`;
  if (source?.kind !== 'file' && source?.kind !== 'omp' && source?.kind !== 'inline') return fallback('unsupported');
  if (source.kind !== 'inline' && (!scope?.path || !scope.workspaceId)) return fallback('unavailable');
  if (source.kind === 'inline') {
    if (typeof source.src !== 'string') return fallback('unsupported');
    const url = richDataUrl(source.src);
    if (!url && !/^\s*(?:<\?xml\s|<svg[\s/>])/.test(source.src)) return fallback('unsupported');
    const limit = richByteLimit(url ? url[1].toLowerCase() : RICH_SVG_TYPE, false);
    const payloadSize = source.src.length - (url?.[0].length ?? 0);
    if (payloadSize > (url?.[2] ? 4 * Math.ceil(limit / 3) : url ? 3 * limit : limit)) return fallback('large');
  }
  if (typeof customElements === 'undefined' || !customElements.get('evolve-rich-image')) return fallback('unavailable');
  return `<evolve-rich-image${css} data-input="${escapeHtml(JSON.stringify({ source, scope, label }))}">${fallback('loading')}</evolve-rich-image>`;
}

const richMediaElements = new Set();
let richPreviewObserver;

// Call before replacing a retained workspace or tab subtree. Detached content self-disposes.
function disposeRichMedia(root) {
  closeMediaLightboxIn(root);
  for (const item of richMediaElements) {
    if (!root || root.contains(item)) item.release(true);
  }
}

if (typeof document !== 'undefined' && typeof HTMLElement !== 'undefined' && typeof customElements !== 'undefined' &&
    !customElements.get('evolve-rich-image')) {
  customElements.define('evolve-rich-image', class extends HTMLElement {
    connectedCallback() {
      if (this.disposed || richMediaElements.has(this)) return;
      richMediaElements.add(this);
      // Parser-created elements may be connected before their fallback child is parsed.
      queueMicrotask(() => {
        if (!this.isConnected || this.disposed) return;
        if (!this.input) {
          try { this.input = JSON.parse(this.getAttribute('data-input')); } catch { return; }
          this.removeAttribute('data-input');
        }
        if (!this.input?.source) return;
        if (!this.firstChild) this.showStatus('loading');
        this.schedulePreview();
      });
    }

    disconnectedCallback() {
      this.release();
    }

    schedulePreview() {
      if (!this.input?.source || document.hidden || this.mode || this.pending) return;
      if (typeof IntersectionObserver === 'undefined') {
        void this.preview();
        return;
      }
      richPreviewObserver ??= new IntersectionObserver(entries => {
        for (const { target, isIntersecting } of entries) {
          if (isIntersecting && target.isConnected && richMediaElements.has(target)) {
            richPreviewObserver.unobserve(target);
            void target.preview();
          }
        }
      });
      richPreviewObserver.observe(this);
    }

    release(permanent = false) {
      richPreviewObserver?.unobserve(this);
      richMediaElements.delete(this);
      this.suspend();
      this.previewAsset = null;
      this.mode = null;
      this.disposed ||= permanent;
      if (permanent) {
        this.input = null;
        this.removeAttribute('data-input');
      }
      this.replaceChildren();
    }

    suspend() {
      this.lightbox?.close(false);
      this.lightbox = null;
      this.pending?.abort();
      this.pending = null;
      // Never retain full-size bytes when the document is backgrounded or the view is disposed.
      this.fullAsset = null;
      this.fullFailure = null;
    }

    showStatus(reason) {
      const status = document.createElement('span');
      status.className = 'rich-image-status';
      status.dataset.richState = reason;
      status.textContent = richImageLabel(this.input.label, reason);
      this.replaceChildren(status);
    }

    makeImage(asset) {
      const img = document.createElement('img');
      img.alt = this.input.label;
      img.draggable = false;
      img.decoding = 'async';
      img.width = Math.round(asset.width);
      img.height = Math.round(asset.height);
      img.src = asset.src;
      return img;
    }

    showButton(asset) {
      const button = document.createElement('button');
      const reason = asset ? 'open' : 'offer';
      button.type = 'button';
      button.className = `rich-image-trigger${asset ? ' has-thumbnail' : ''}`;
      button.dataset.richAction = reason;
      button.setAttribute('aria-label', richImageLabel(this.input.label, reason));
      if (asset) button.appendChild(asset.img);
      else button.textContent = richImageLabel(this.input.label, reason);
      button.addEventListener('click', (e) => {
        e.stopPropagation();
        this.open(button);
      });
      this.replaceChildren(button);
    }

    load(preview, controller) {
      const { signal } = controller;
      return queueRichImage(async () => {
        const { source, scope } = this.input;
        let payload;
        try {
          payload = await readRichAsset(source, scope, preview, signal);
        } catch (error) {
          if (preview && error.message === 'large') throw new Error('offer');
          throw error;
        }
        if (signal.aborted) throw new Error('unavailable');
        const asset = validateRichImage(payload, this);
        if (preview && asset.width * asset.height > 4 * 1024 * 1024) throw new Error('offer');
        const img = this.makeImage(asset);
        const clearImage = () => img.removeAttribute('src');
        signal.addEventListener('abort', clearImage, { once: true });
        try {
          await img.decode();
        } catch {
          throw new Error('unsupported');
        } finally {
          signal.removeEventListener('abort', clearImage);
        }
        if (signal.aborted) throw new Error('unavailable');
        const size = richDimensions(img.naturalWidth, img.naturalHeight);
        if (preview && size.width * size.height > 4 * 1024 * 1024) throw new Error('offer');
        return { src: asset.src, ...size, img };
      }, signal);
    }

    async preview() {
      if (document.hidden || this.mode || this.pending) return;
      const controller = this.pending = new AbortController();
      try {
        const asset = await this.load(true, controller);
        if (this.pending !== controller) return;
        this.previewAsset = asset;
        this.mode = 'preview';
        this.showButton(asset);
      } catch (error) {
        if (this.pending !== controller) return;
        // Byte/pixel preview limits can be bypassed by an explicit click, never the full limits.
        if (error.message === 'offer') {
          this.mode = 'offer';
          this.showButton(null);
        } else {
          this.mode = 'failed';
          this.showStatus(error.message);
        }
      } finally {
        if (this.pending === controller) this.pending = null;
      }
    }

    open(trigger) {
      if (document.hidden || !this.isConnected) return;
      const label = this.input.label || tr('图片预览', 'Image preview');
      const lightbox = this.lightbox = openMediaLightbox({ label, trigger, image: true, onClose: () => {
        this.lightbox = null;
      } });
      if (!lightbox) return;
      const cached = this.previewAsset || this.fullAsset;
      if (cached) this.showInLightbox(cached);
      else if (this.fullFailure) lightbox.status(richImageLabel(this.input.label, this.fullFailure));
      else {
        lightbox.status(richImageLabel('', 'loading'));
        if (!this.pending) void this.loadFull();
      }
    }

    showInLightbox(asset) {
      if (!this.lightbox?.overlay.isConnected) return;
      const img = this.makeImage(asset);
      img.className = 'rich-image-expanded';
      this.lightbox.show(img, asset.width, asset.height);
    }

    async loadFull() {
      const controller = this.pending = new AbortController();
      try {
        const { src, width, height } = await this.load(false, controller);
        if (this.pending !== controller) return;
        this.fullAsset = { src, width, height };
        this.showInLightbox(this.fullAsset);
      } catch (error) {
        if (this.pending !== controller) return;
        this.fullFailure = RICH_FAILURES.has(error.message) ? error.message : 'unsupported';
        this.lightbox?.status(richImageLabel(this.input.label, this.fullFailure));
      } finally {
        if (this.pending === controller) this.pending = null;
      }
    }
  });

  document.addEventListener('visibilitychange', () => {
    for (const item of richMediaElements) {
      if (document.hidden) {
        richPreviewObserver?.unobserve(item);
        item.suspend();
      } else {
        item.schedulePreview();
      }
    }
  });
}

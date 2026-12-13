// Reading preferences are local to this panel. Never persist transcripts or translations.
const terminalReadingPreferences = new Map();
const terminalReadingFullText = new Map();
const TERMINAL_READING_CONCURRENCY = 2;
const TERMINAL_BATCH_SIZE = 48;
const TERMINAL_BATCH_CHARS = 6000;
const TERMINAL_SEGMENT_CHARS = 2000;
let terminalSentenceSegmenter;
let terminalReadingActive = 0;
let terminalReadingView = null;

function rememberTerminalReading(map, key, value, limit) {
  map.delete(key);
  map.set(key, value);
  if (map.size > limit) map.delete(map.keys().next().value);
  return value;
}

function terminalReadingSessionId(row) {
  return row.omp?.sessionId || row.agy?.sessionId || row.term?.orcaSessionId || '';
}

function terminalReadingPrefs(row, scope = terminalScope()) {
  const key = terminalReadingKey(row, scope);
  const prefs = terminalReadingPreferences.get(key) || { autoTranslate: false, showThinking: true, opened: new Map() };
  return rememberTerminalReading(terminalReadingPreferences, key, prefs, 64);
}

function terminalReadingKey(row, scope) {
  return JSON.stringify([scope.workspaceId, scope.path, terminalReadingSessionId(row), row.omp?.agentId || '', row.omp?.provider || '']);
}

function terminalReadingLanguage() {
  return state.lang === 'en' ? 'en' : 'zh-CN';
}

function stopTerminalReading() {
  const view = terminalReadingView;
  terminalReadingView = null;
  if (!view) return;
  for (const job of view.jobs.values()) job.controller?.abort();
  view.jobs.clear();
}

function invalidateTerminalTranslations() {
  const view = terminalReadingView;
  if (!view) return;
  view.noModel = false;
  for (const [key, job] of view.jobs) {
    if (job.part === 'full') continue;
    job.controller?.abort();
    view.jobs.delete(key);
  }
}

function beginTerminalReading(log, row, isCurrent, refresh) {
  const scope = terminalScope();
  const sessionId = terminalReadingSessionId(row);
  const targetLang = terminalReadingLanguage();
  const key = terminalReadingKey(row, scope);
  let view = terminalReadingView;
  if (view?.log !== log || view.key !== key || view.targetLang !== targetLang) {
    stopTerminalReading();
    view = { log, key, scope, sessionId, targetLang, jobs: new Map(), wanted: new Set(), noModel: false };
    terminalReadingView = view;
  }
  view.isCurrent = () => {
    const focused = terminalScope();
    return terminalReadingView === view && isCurrent() && terminalReadingLanguage() === targetLang &&
      scope.workspaceId === focused.workspaceId && scope.path === focused.path;
  };
  view.refresh = refresh;
  view.wanted.clear();
  view.segmentCount = 0;
  view.segmentChars = 0;
  return view;
}

function requestTerminalFullText(view, source, run) {
  const key = `full\0${source}`;
  const cacheKey = `${view.key}\0${key}`;
  const cached = terminalReadingFullText.get(cacheKey);
  if (cached !== undefined) return { status: 'ready', text: cached };
  view.wanted.add(key);
  let job = view.jobs.get(key);
  if (!job) {
    job = { part: 'full', status: 'pending', cacheKey, run };
    view.jobs.set(key, job);
  }
  return job;
}

// A view holds only the rows needed by its current snapshot. Reuse across
// snapshots and reopens belongs to the worker, after scope and model checks.
function requestTerminalTranslation(view, part, text) {
  if (view.noModel) return { status: 'not-configured' };
  if (text.length > TERMINAL_SEGMENT_CHARS) return { status: 'failed' };
  const key = `segment\0${text}`;
  if (!view.wanted.has(key)) {
    if (view.segmentCount >= 512 || view.segmentChars + text.length > 64000) return { status: 'failed' };
    view.segmentCount++;
    view.segmentChars += text.length;
    view.wanted.add(key);
  }
  let job = view.jobs.get(key);
  if (!job) {
    job = { part, source: text, status: 'pending' };
    view.jobs.set(key, job);
  }
  return job;
}

function finishTerminalReadingUpdate(view) {
  for (const [key, job] of view.jobs) {
    if (!view.wanted.has(key)) {
      job.controller?.abort();
      view.jobs.delete(key);
    }
  }
  if (!view.isCurrent()) return;
  // Resolve complete Markdown before assembling the first translation batch.
  let reading = false;
  for (const job of view.jobs.values()) {
    if (job.part !== 'full' || job.status !== 'pending') continue;
    reading = true;
    if (!job.controller && terminalReadingActive < TERMINAL_READING_CONCURRENCY) void runTerminalReadingWork(view, [job]);
  }
  if (reading || view.noModel) return;
  let batch = [], size = 0;
  for (const key of view.wanted) {
    const job = view.jobs.get(key);
    if (job.part === 'full' || job.status !== 'pending') continue;
    // A hidden thinking block can cancel a mixed batch. Keep its wanted rows.
    if (job.controller?.signal.aborted) job.controller = null;
    if (job.controller || terminalReadingActive >= TERMINAL_READING_CONCURRENCY) continue;
    if (batch.length >= TERMINAL_BATCH_SIZE || size + job.source.length > TERMINAL_BATCH_CHARS) {
      void runTerminalReadingWork(view, batch);
      if (terminalReadingActive >= TERMINAL_READING_CONCURRENCY) return;
      batch = [];
      size = 0;
    }
    batch.push(job);
    size += job.source.length;
  }
  if (batch.length) void runTerminalReadingWork(view, batch);
}

async function runTerminalReadingWork(view, batch) {
  const controller = new AbortController();
  const { signal } = controller;
  for (const job of batch) job.controller = controller;
  terminalReadingActive++;
  try {
    const first = batch[0];
    if (first.part === 'full') {
      const result = await first.run(signal);
      if (signal.aborted || !view.isCurrent()) return;
      first.status = result.status;
      if (result.status === 'ready') rememberTerminalReading(terminalReadingFullText, first.cacheKey, result.text, 16);
      return;
    }
    const { scope, sessionId, targetLang } = view;
    const items = batch.map(job => ({ part: job.part, text: job.source }));
    const res = await window.orca.plugin.request('panel.translateText', {
      targetLang, terminal: { scope, sessionId, items },
    }, { signal, timeoutMs: 120000 });
    if (signal.aborted || !view.isCurrent()) return;
    if (/not configured/i.test(res?.error || '')) view.noModel = true;
    for (const job of batch) job.status = 'failed';
    if (res?.translated) for (const { id, text } of res.items) {
      batch[id].status = 'ready';
      batch[id].text = text;
    }
  } catch {
    if (!signal.aborted && view.isCurrent()) for (const job of batch) job.status = 'failed';
  } finally {
    terminalReadingActive--;
    // A cancelled request owns its slot until the host promise settles.
    if (terminalReadingView?.isCurrent()) terminalReadingView.refresh();
  }
}

// Strip nested SVG and other media markup without touching nearby prose.
function stripTerminalMediaTags(text) {
  const tags = /(?:<\?xml[^>]*\?>\s*)?<(\/?)(svg|picture|video|audio|img|source|track|image)(?=[\s/>])(?:[^<>\x22\x27]|\x22[^\x22]*\x22|\x27[^\x27]*\x27)*(?:>|$)/gi;
  let clean = '', offset = 0, parent = '', depth = 0;
  for (const match of text.matchAll(tags)) {
    const tag = match[2].toLowerCase();
    const close = Boolean(match[1]);
    const paired = !/^(?:img|source|track|image)$/.test(tag) && !/\/\s*>$/.test(match[0]);
    if (!depth) {
      clean += text.slice(offset, match.index);
      parent = tag;
      if (!close && paired) depth = 1;
    } else if (tag === parent) {
      if (close) depth--;
      else if (paired) depth++;
    }
    offset = match.index + match[0].length;
  }
  return depth ? clean : clean + text.slice(offset);
}

function stripTerminalMarkdownImages(text) {
  const refs = new Set();
  let clean = '', offset = 0;
  function endOfGroup(start, close) {
    const open = text[start];
    let depth = 1, i = start + 1, quote = '';
    while (i < text.length && text[i] !== '\n') {
      const char = text[i++];
      if (char === '\\' && i < text.length && text[i] !== '\n') i++;
      else if (quote) {
        if (char === quote) quote = '';
      } else if (open === '(' && char === '<') quote = '>';
      else if (open === '(' && (char === '"' || char === "'") && /\s/.test(text[i - 2])) quote = char;
      else if (char === open) depth++;
      else if (char === close && !--depth) return i;
    }
    return i;
  }
  for (let start = text.indexOf('!['); start !== -1; start = text.indexOf('![', offset)) {
    clean += text.slice(offset, start);
    const altEnd = endOfGroup(start + 1, ']');
    if (text[altEnd - 1] !== ']') {
      clean += text.slice(start, altEnd);
      offset = altEnd;
      continue;
    }
    offset = altEnd;
    if (text[offset] === '(') offset = endOfGroup(offset, ')');
    else {
      if (text[offset] === '[') offset = endOfGroup(offset, ']');
      const label = offset > altEnd + 2 ? text.slice(altEnd + 1, offset - 1) : text.slice(start + 2, altEnd - 1);
      refs.add(label.trim().toLowerCase());
    }
  }
  clean += text.slice(offset);
  return refs.size ? clean.replace(/^[\t ]*\[([^\]\n]+)\]:[^\n]*(?:\n|$)/gm,
    (line, label) => refs.has(label.trim().toLowerCase()) ? '' : line) : clean;
}

function terminalTranslationText(text) {
  let clean = text.replace(/^[\t ]*(\x60{3,}|~{3,})[\t ]*(?:svg|mermaid|mmd|image)\b[^\n]*(?:\n|$)[\s\S]*?(?:^[\t ]*\1[\t ]*$|(?![\s\S]))/gim, '');
  clean = stripTerminalMarkdownImages(stripTerminalMediaTags(clean))
    .replace(/data:[^,\s<>\x22\x27\x60]+,[^\s<>\x22\x27\x60\])}]*/gi, '')
    .replace(/\[Inline image\]|\binline-image-omitted\b/gi, '')
    .replace(/^[\t ]*(\x60{3,}|~{3,})[\t \w-]*\n\s*\1[\t ]*$/gm, '')
    .trim();
  return /[\p{L}\p{N}]/u.test(clean) ? clean : '';
}

// Work on the existing Markdown DOM. Never parse model output as markup, replace
// code or links' destinations, or recreate image/diagram controls on a poll.
function terminalProseRuns(root) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const runs = [];
  for (let node; (node = walker.nextNode());) {
    if (node.parentElement.closest('pre, code, button, svg, evolve-rich-image, .md-mermaid-block, .md-frontmatter, .md-code-block, .muted')) continue;
    const original = node.data;
    if (!original.trim() || terminalTranslationText(original) !== original.trim()) continue;
    terminalSentenceSegmenter ||= new Intl.Segmenter(undefined, { granularity: 'sentence' });
    const segments = [];
    for (const { segment, index } of terminalSentenceSegmenter.segment(original)) {
      const text = segment.trim();
      if (!/\p{L}/u.test(text) || /^(?:https?:\/\/|file:|mailto:|[a-z]:[\\/]|\.{0,2}\/)/i.test(text)) continue;
      const start = index + segment.length - segment.trimStart().length;
      segments.push({ text, start, end: start + text.length });
    }
    if (segments.length) runs.push({ node, original, segments });
  }
  return runs;
}

function updateTerminalProse(root, view, part, stats) {
  if (!view) {
    if (root._runs) for (const { node, original } of root._runs) if (node.data !== original) node.data = original;
    return;
  }
  root._runs ||= terminalProseRuns(root);
  for (const { node, original, segments } of root._runs) {
    let value = '', offset = 0;
    for (const { text, start, end } of segments) {
      if (view.targetLang === 'zh-CN' && /\p{Script=Han}/u.test(text) && !/[a-z]{3,}\s+[a-z]{2,}/i.test(text)) continue;
      if (view.targetLang === 'en' && !/[^\x00-\x7f]/u.test(text)) continue;
      const result = requestTerminalTranslation(view, part, text);
      if (result.status === 'ready') {
        value += original.slice(offset, start) + result.text;
        offset = end;
      } else if (result.status === 'pending') stats.pending = true;
      else if (result.status === 'failed') stats.failed = true;
      else stats.notConfigured = true;
    }
    value += original.slice(offset);
    if (node.data !== value) node.data = value;
  }
}

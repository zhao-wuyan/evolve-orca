import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

const digest = (text, size = 40) => createHash('sha256').update(text).digest('hex').slice(0, size);
const signature = (value, token) => createHmac('sha256', token).update(JSON.stringify(value)).digest('hex');
const safeId = value => typeof value === 'string' && /^[A-Za-z0-9._:@/-]{1,256}$/.test(value);
const MAX_MESSAGES = 8;
const MAX_CHARS = 1200;
const MAX_THINKING_BLOCKS = 8;
const MAX_UNSIGNED_SNAPSHOT_BYTES = 64 * 1024 - (',"signature":""'.length + 64);
const ASSET_TTL = 10 * 60_000;
const MAX_IMAGES = 4;
const MAX_RASTER = 5 * 1024 * 1024;
const CHUNK_BYTES = 384 * 1024;
const MAX_MARKDOWN = 256 * 1024;
const MAX_BINDING_BYTES = 16 * 1024 * 1024;
const MAX_BINDING_FILES = MAX_MESSAGES * (MAX_IMAGES + 1);
const MAX_STORE_BYTES = 128 * 1024 * 1024;
const MAX_STORE_FILES = 512;
const PNG_HEADER = Buffer.from('\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR', 'latin1');
const IMAGE_MIME = /^image\/(?:png|jpeg|webp|svg\+xml)$/;
const UTF8 = new TextDecoder('utf-8', { fatal: true });
// Keep raw payloads (including malformed/oversized data URLs) out of every heartbeat.
const DATA_URL = /(?:!\[[^\]\r\n]*\]\(\s*)?(data:image\/[\w.+-]+(?:;[\w.+%=-]+)*,[^\s)<>"'`\]]*)\)?/gi;

function workspacePath(cwd) {
  const path = realpathSync(cwd).replace(/\\/g, '/');
  return process.platform === 'win32' ? path.toLowerCase() : path;
}

function writeRecord(path, value, token, snapshot = false, json = JSON.stringify(value)) {
  const mac = createHmac('sha256', token).update(json).digest('hex');
  const signed = `${json.slice(0, -1)},"signature":"${mac}"}`;
  const tmp = `${path}.tmp-${randomBytes(8).toString('hex')}`;
  let written = false;
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
    writeFileSync(tmp, signed, { mode: 0o600, flag: 'wx' });
    try {
      renameSync(tmp, path);
      written = true;
    } catch (error) {
      // A Windows reader can temporarily prevent replacement. Keep the old snapshot intact.
      if (!snapshot || process.platform !== 'win32' || error.code !== 'EPERM') throw error;
    }
    return written;
  } finally {
    if (!written) {
      try { unlinkSync(tmp); } catch {}
    }
  }
}

function removeAsset(file) {
  try { unlinkSync(file); } catch { /* Expired or locked by a concurrent reader. */ }
}

function sweepAssets(item, now) {
  item.lastSweep = now;
  const files = [];
  const folder = join(item.dir, 'media');
  try {
    for (const name of readdirSync(folder)) {
      if (!/^[a-f0-9]{40}\.bin$/.test(name)) continue;
      const file = join(folder, name);
      const st = lstatSync(file, { throwIfNoEntry: false });
      if (!st?.isFile()) continue;
      if (now - st.mtimeMs > ASSET_TTL) removeAsset(file);
      else files.push({ file, size: st.size, mtime: st.mtimeMs });
    }
  } catch { /* A new workspace may not have a media directory yet. */ }
  files.sort((a, b) => b.mtime - a.mtime);
  let bytes = 0;
  for (let i = 0; i < files.length; i++) {
    const entry = files[i];
    if (i >= MAX_STORE_FILES || bytes + entry.size > MAX_STORE_BYTES) removeAsset(entry.file);
    else bytes += entry.size;
  }
}

function saveAsset(item, mime, data) {
  if (item.assets.size >= MAX_BINDING_FILES || item.mediaBytes + data.length > MAX_BINDING_BYTES) return undefined;
  const { bridgeId, sessionId } = item.session;
  const id = randomBytes(16).toString('hex');
  const file = join(item.dir, 'media', `${digest(JSON.stringify([bridgeId, sessionId, id]))}.bin`);
  try {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, data, { flag: 'wx', mode: 0o600 });
    const chunks = [];
    for (let offset = 0; offset < data.length; offset += CHUNK_BYTES) {
      chunks.push(digest(data.subarray(offset, offset + CHUNK_BYTES), 64));
    }
    const expiresAt = Date.now() + ASSET_TTL;
    item.assets.set(id, { file, bytes: data.length });
    item.mediaBytes += data.length;
    item.mediaDirty = true;
    return { id, mime, chunks, bytes: data.length, expiresAt };
  } catch {
    removeAsset(file);
    return undefined;
  }
}

function imageBytes(mime, data) {
  if (typeof mime !== 'string' || !IMAGE_MIME.test(mime) || typeof data !== 'string') return null;
  const limit = mime === 'image/svg+xml' ? MAX_MARKDOWN : MAX_RASTER;
  if (data.length > Math.ceil(limit / 3) * 4 || !/^[a-z0-9+/]+={0,2}$/i.test(data) || data.length % 4 === 1) return null;
  const bytes = Buffer.from(data, 'base64');
  if (bytes.length > limit) return null;
  if (mime === 'image/svg+xml') {
    let text;
    try { text = UTF8.decode(bytes); } catch { return null; }
    return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)
      && /^\s*(?:<\?xml\s[^?]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<svg(?=[\s/>])[^>]*(?:\/>\s*$|>[\s\S]*<\/svg\s*>\s*$)/i.test(text) ? bytes : null;
  }
  if (mime === 'image/png') {
    return bytes.length >= 45 && bytes.subarray(0, 16).equals(PNG_HEADER)
      && bytes.readUInt32BE(16) && bytes.readUInt32BE(20) ? bytes : null;
  }
  if (mime === 'image/jpeg') return bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255 ? bytes : null;
  return bytes.length >= 16 && bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.readUInt32LE(4) + 8 === bytes.length
    && bytes.toString('ascii', 8, 12) === 'WEBP' && ['VP8 ', 'VP8L', 'VP8X'].includes(bytes.toString('ascii', 12, 16)) ? bytes : null;
}

// A collapsed row gets only a text excerpt. Store its first SVG separately so
// a cut-off fence never needs to be rendered or sent in full on every poll.
function svgThumbnail(item, text) {
  const start = text.search(/^[ \t]*<svg(?=[\s>])/im);
  if (start < 0) return;
  const prefix = text.slice(0, start);
  const fences = prefix.match(/^[ \t]*```[^\n]*/gm);
  if (fences?.length % 2 && !/^```svg$/i.test(fences.at(-1).trim())) return;
  const body = text.slice(start);
  const end = /<\/svg\s*>/i.exec(body);
  if (!end) return;
  const svg = body.slice(0, end.index + end[0].length);
  if (Buffer.byteLength(svg) > MAX_MARKDOWN) return;
  const asset = saveAsset(item, 'image/svg+xml', Buffer.from(svg));
  if (asset) return { ...asset, previewOnly: true };
}

function messagePreview(item, message, includeThinking = true) {
  const role = message?.role;
  if (role !== 'assistant' && role !== 'user' && role !== 'toolResult') return null;
  const images = [];
  function addImage(mime, data) {
    if (images.length >= MAX_IMAGES) return;
    const bytes = imageBytes(mime, data);
    const asset = bytes && saveAsset(item, mime, bytes);
    if (asset) images.push(asset);
  }
  let text = '';
  let truncated = false;
  let thinking;
  let thinkingRemaining = MAX_CHARS;
  let thinkingTruncated = false;
  // Keep image data out of both text channels. Markdown image markup with file
  // paths is only used by the renderer later; this extension never opens it.
  function append(value) {
    const clean = value.replace(DATA_URL, (_match, url) => {
      const comma = url.indexOf(',');
      const header = url.slice(0, comma).toLowerCase();
      if (header.endsWith(';base64') && images.length < MAX_IMAGES) {
        addImage(header.slice(5, -7), url.slice(comma + 1));
      }
      return '[Inline image]';
    });
    if (!clean) return;
    const separator = text ? '\n' : '';
    const remaining = MAX_MARKDOWN - text.length - separator.length;
    let end = Math.min(clean.length, Math.max(0, remaining));
    if (end < clean.length) {
      truncated = true;
      if (/[\ud800-\udbff]/.test(clean[end - 1])) end--;
    }
    if (end) text += separator + clean.slice(0, end);
  }
  if (Array.isArray(message.content)) {
    for (const part of message.content) {
      if (part?.type === 'image') addImage(part.mimeType, part.data);
      if (role !== 'toolResult' && part?.type === 'text' && typeof part.text === 'string') append(part.text);
      if (!includeThinking || role !== 'assistant' || part?.type !== 'thinking' || typeof part.thinking !== 'string'
        || part.redacted === true || part.hidden === true || part.visible === false) continue;
      const visible = part.thinking.trim();
      if (!visible) continue;
      if (!thinkingRemaining || thinking?.length === MAX_THINKING_BLOCKS) {
        thinkingTruncated = true;
        continue;
      }
      const clean = visible.replace(DATA_URL, '[Inline image]');
      let end = Math.min(clean.length, thinkingRemaining);
      if (end < clean.length) {
        thinkingTruncated = true;
        if (/[\ud800-\udbff]/.test(clean[end - 1])) end--;
      }
      if (end) (thinking ??= []).push(clean.slice(0, end));
      thinkingRemaining -= end;
    }
  } else if (role !== 'toolResult') {
    if (typeof message.content === 'string') append(message.content);
    else if (typeof message.text === 'string') append(message.text);
  }
  text = text.trim();
  if (!text && !images.length && !thinking) return null;
  if (role === 'assistant' && !images.length && text.includes('<svg')) {
    const preview = svgThumbnail(item, text);
    if (preview) images.push(preview);
  }
  let rich;
  let richTruncated = truncated;
  if (text.length > MAX_CHARS || truncated) {
    truncated = true;
    if (Buffer.byteLength(text) > MAX_MARKDOWN) {
      let end = Math.min(text.length, MAX_MARKDOWN);
      while (end > MAX_CHARS && Buffer.byteLength(text.slice(0, end)) > MAX_MARKDOWN) end = Math.floor(end * 0.75);
      if (/[\ud800-\udbff]/.test(text[end - 1])) end--;
      text = text.slice(0, end);
      richTruncated = true;
    }
    rich = saveAsset(item, 'text/markdown', Buffer.from(text));
    const end = /[\ud800-\udbff]/.test(text[MAX_CHARS - 2]) ? MAX_CHARS - 2 : MAX_CHARS - 1;
    text = text.slice(0, end) + '…';
  }
  return { role, text, ...(images.length ? { images } : {}), ...(rich ? { rich } : {}),
    ...(rich && richTruncated ? { richTruncated: true } : {}),
    ...(thinking ? { thinking } : {}), ...(thinking && thinkingTruncated ? { thinkingTruncated: true } : {}),
    ...(truncated ? { truncated: true } : {}), ...(Number.isFinite(message.timestamp) ? { timestamp: message.timestamp } : {}) };
}

const isReply = message => message.role === 'assistant' && Boolean(message.text || message.images?.length);
const isOutput = message => isReply(message) || (message.role === 'toolResult' && Boolean(message.images?.length));
const isThinkingOnly = message => !message.text && !message.images?.length && Boolean(message.thinking);

function recentMessages(item, entries = item.ctx.sessionManager.getBranch?.() || []) {
  const messages = [];
  let hasReply = false;
  let hasOutput = false;
  let thinkingOnlyCount = 0;
  for (let i = entries.length - 1; i >= 0; i--) {
    if (entries[i]?.type !== 'message') continue;
    const entry = entries[i].message;
    const full = messages.length === MAX_MESSAGES;
    // Refill the preview slots without adding older thinking or tool output.
    if (full && entry?.role !== 'assistant' && (hasOutput || entry?.role !== 'toolResult')) continue;
    const message = messagePreview(item, entry, !full);
    if (!message) continue;
    const reply = isReply(message);
    const output = isOutput(message);
    if (full) {
      if (!reply && (!output || hasOutput)) continue;
      messages.splice(messages.findLastIndex(isThinkingOnly), 1);
      thinkingOnlyCount--;
    }
    messages.push(message);
    hasReply ||= reply;
    hasOutput ||= output;
    if (isThinkingOnly(message)) thinkingOnlyCount++;
    if (messages.length === MAX_MESSAGES && (hasReply || !thinkingOnlyCount)) break;
  }
  return messages.reverse();
}

function removeUnusedAssets(item, now) {
  if (!item.assets.size) return;
  const keep = new Set();
  for (const message of item.session.messages) {
    if (message.rich?.expiresAt > now) keep.add(message.rich.id);
    for (const image of message.images || []) if (image.expiresAt > now) keep.add(image.id);
  }
  for (const [id, asset] of item.assets) {
    if (keep.has(id)) continue;
    removeAsset(asset.file);
    item.assets.delete(id);
    item.mediaBytes -= asset.bytes;
  }
}

function publish(item) {
  const now = Date.now();
  // Don't advertise known-expired refs in a fresh heartbeat. Keep their text
  // preview, and delay the unlink until after replacing the prior snapshot.
  for (const message of item.session.messages) {
    if (message.rich?.expiresAt <= now) {
      delete message.rich;
      delete message.richTruncated;
    }
    if (message.images?.some(image => image.expiresAt <= now)) {
      message.images = message.images.filter(image => image.expiresAt > now);
      if (!message.images.length) delete message.images;
    }
  }
  const snapshot = { ...item.session, heartbeatAt: now };
  // Reserve space for the signature field. In the uncommon oversized case,
  // prefer the reply/media and then the newest visible thinking.
  let json = JSON.stringify(snapshot);
  let bytes = Buffer.byteLength(json);
  if (bytes > MAX_UNSIGNED_SNAPSHOT_BYTES) {
    snapshot.messages = snapshot.messages.slice();
    for (let i = 0; i < snapshot.messages.length && bytes > MAX_UNSIGNED_SNAPSHOT_BYTES;) {
      const message = snapshot.messages[i];
      if (!message.thinking) { i++; continue; }
      if (isThinkingOnly(message)) snapshot.messages.splice(i, 1);
      else {
        const { thinking, ...body } = message;
        snapshot.messages[i++] = { ...body, thinkingTruncated: true };
      }
      json = JSON.stringify(snapshot);
      bytes = Buffer.byteLength(json);
    }
    while (bytes > MAX_UNSIGNED_SNAPSHOT_BYTES && snapshot.messages.length > 1) {
      const reply = snapshot.messages.findLastIndex(isReply);
      const output = snapshot.messages.findLastIndex(isOutput);
      let evict = 0;
      while (evict === reply || evict === output) evict++;
      if (evict >= snapshot.messages.length) evict = reply === 0 ? 1 : 0;
      snapshot.messages.splice(evict, 1);
      json = JSON.stringify(snapshot);
      bytes = Buffer.byteLength(json);
    }
  }
  if (bytes <= MAX_UNSIGNED_SNAPSHOT_BYTES && writeRecord(item.snapshot, snapshot, item.token, true, json)) {
    item.lastWrite = now;
    item.dirty = false;
    removeUnusedAssets(item, now);
    if (item.mediaDirty) {
      item.mediaDirty = false;
      sweepAssets(item, now);
    }
  } else {
    item.dirty = true;
  }
}

async function deliver(item, pi) {
  const claimed = `${item.inbox}.claim`;
  try { renameSync(item.inbox, claimed); } catch { return; }
  item.pending = true;
  try {
    if (statSync(claimed).size > 32768) return;
    const { signature: mac, ...command } = JSON.parse(readFileSync(claimed, 'utf8'));
    const { bridgeId, sessionId, agentId, workspace } = item.session;
    if (typeof mac !== 'string' || !/^[0-9a-f]{64}$/.test(mac)
      || !timingSafeEqual(Buffer.from(mac), Buffer.from(signature(command, item.token)))
      || command.version !== 1 || command.targetBridgeId !== bridgeId || command.targetSessionId !== sessionId
      || command.targetAgentId !== agentId || command.workspace !== workspace || !/^[0-9a-f]{32}$/.test(command.id)
      || !Number.isFinite(command.createdAt) || Math.abs(Date.now() - command.createdAt) > 20000
      || typeof command.text !== 'string' || !command.text.trim() || command.text.length > 4000) return;
    // The bound extension API targets this agent only. No slash-command expansion or terminal input.
    const receipt = { id: command.id, bridgeId, sessionId, agentId, workspace, accepted: false };
    try {
      if (!item.session.canSend) throw new Error('Session is read-only');
      const outcome = await pi.sendUserMessage(command.text, { deliverAs: 'steer' });
      if (outcome === 'unknown') return;
      if (outcome === 'queued') receipt.pending = true;
      receipt.accepted = true;
    } catch {
      receipt.error = 'Message refused. Check the selected session.';
    }
    writeRecord(join(item.dir, 'receipts', `${digest(command.id)}.json`), receipt, item.token);
  } finally {
    item.pending = false;
    try { unlinkSync(claimed); } catch {}
  }
}

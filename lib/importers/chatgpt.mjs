// 100% read-only parser for ChatGPT Web Export (conversations.json and .zip, zero external deps).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const CD_SIG = 0x02014b50;
const LFH_SIG = 0x04034b50;
const CHATGPT_CONV_FILE_RE = /^conversations(?:-\d+)?\.json$/i;

function readZipCentralEntries(buf) {
  if (buf.length < 22) throw new Error('INVALID_ZIP');
  const minPos = Math.max(0, buf.length - 65557);
  let eocdPos = -1;
  for (let i = buf.length - 22; i >= minPos; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) throw new Error('INVALID_ZIP');

  const totalEntries = buf.readUInt16LE(eocdPos + 10);
  const cdSize = buf.readUInt32LE(eocdPos + 12);
  const cdOffset = buf.readUInt32LE(eocdPos + 16);
  if (cdOffset + cdSize > buf.length) throw new Error('INVALID_ZIP');

  const entries = [];
  let pos = cdOffset;
  for (let i = 0; i < totalEntries && pos + 46 <= cdOffset + cdSize; i++) {
    if (buf.readUInt32LE(pos) !== CD_SIG) throw new Error('INVALID_ZIP');
    const method = buf.readUInt16LE(pos + 10);
    const compSize = buf.readUInt32LE(pos + 20);
    const uncompSize = buf.readUInt32LE(pos + 24);
    const nameLen = buf.readUInt16LE(pos + 28);
    const extraLen = buf.readUInt16LE(pos + 30);
    const commentLen = buf.readUInt16LE(pos + 32);
    const lfhOffset = buf.readUInt32LE(pos + 42);
    const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    pos += 46 + nameLen + extraLen + commentLen;
    entries.push({ name, base: path.posix.basename(name.replace(/\\/g, '/')), method, compSize, uncompSize, lfhOffset });
  }
  return entries;
}

function extractZipEntryText(buf, matched, maxUncompressedBytes) {
  if (matched.uncompSize > maxUncompressedBytes) throw new Error('ZIP_TOO_LARGE');
  if (matched.lfhOffset + 30 > buf.length || buf.readUInt32LE(matched.lfhOffset) !== LFH_SIG) {
    throw new Error('INVALID_ZIP');
  }
  const lfhNameLen = buf.readUInt16LE(matched.lfhOffset + 26);
  const lfhExtraLen = buf.readUInt16LE(matched.lfhOffset + 28);
  const dataStart = matched.lfhOffset + 30 + lfhNameLen + lfhExtraLen;
  const dataEnd = dataStart + matched.compSize;
  if (dataEnd > buf.length) throw new Error('INVALID_ZIP');

  const slice = buf.subarray(dataStart, dataEnd);
  let raw;
  if (matched.method === 0) {
    raw = slice;
  } else if (matched.method === 8) {
    raw = inflateRawSync(slice, { maxOutputLength: maxUncompressedBytes });
  } else {
    throw new Error(`ZIP_UNSUPPORTED_METHOD:${matched.method}`);
  }
  return raw.toString('utf8');
}

export function extractJsonFromZip(
  zipBuffer,
  targetBasename = 'conversations.json',
  { maxUncompressedBytes = 200 * 1024 * 1024 } = {},
) {
  const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer || []);
  const entries = readZipCentralEntries(buf);
  const want = String(targetBasename || 'conversations.json').toLowerCase();
  const matched = entries.find((e) => e.base.toLowerCase() === want);
  if (!matched) throw new Error('ZIP_ENTRY_NOT_FOUND');
  return extractZipEntryText(buf, matched, maxUncompressedBytes);
}

export function extractAllChatGptJsonFromZip(
  zipBuffer,
  { maxUncompressedBytes = 200 * 1024 * 1024 } = {},
) {
  const buf = Buffer.isBuffer(zipBuffer) ? zipBuffer : Buffer.from(zipBuffer || []);
  const entries = readZipCentralEntries(buf)
    .filter((e) => CHATGPT_CONV_FILE_RE.test(e.base))
    .sort((a, b) => a.base.localeCompare(b.base));
  if (!entries.length) throw new Error('ZIP_ENTRY_NOT_FOUND');
  let totalUncomp = 0;
  const all = [];
  for (const ent of entries) {
    totalUncomp += ent.uncompSize;
    if (totalUncomp > maxUncompressedBytes) throw new Error('ZIP_TOO_LARGE');
    const txt = extractZipEntryText(buf, ent, maxUncompressedBytes);
    let parsed;
    try { parsed = JSON.parse(txt); } catch { throw new Error('INVALID_CHATGPT_JSON'); }
    if (!Array.isArray(parsed)) throw new Error('INVALID_CHATGPT_JSON');
    all.push(...parsed);
  }
  return all;
}

export function zipHasChatGptConversations(filePath) {
  let fd;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile() || st.size < 22 || st.size > 50 * 1024 * 1024) return false;
    fd = fs.openSync(filePath, 'r');
    const tailLen = Math.min(st.size, 65557);
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, st.size - tailLen);
    let eocdPos = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIG) { eocdPos = i; break; }
    }
    if (eocdPos < 0) return false;
    const totalEntries = tail.readUInt16LE(eocdPos + 10);
    const cdSize = tail.readUInt32LE(eocdPos + 12);
    const cdOffset = tail.readUInt32LE(eocdPos + 16);
    if (cdOffset + cdSize > st.size || cdSize > 4 * 1024 * 1024) return false;
    const cdBuf = Buffer.alloc(cdSize);
    fs.readSync(fd, cdBuf, 0, cdSize, cdOffset);
    let pos = 0;
    for (let i = 0; i < totalEntries && pos + 46 <= cdBuf.length; i++) {
      if (cdBuf.readUInt32LE(pos) !== CD_SIG) return false;
      const nameLen = cdBuf.readUInt16LE(pos + 28);
      const extraLen = cdBuf.readUInt16LE(pos + 30);
      const commentLen = cdBuf.readUInt16LE(pos + 32);
      const name = cdBuf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
      pos += 46 + nameLen + extraLen + commentLen;
      const base = path.posix.basename(name.replace(/\\/g, '/'));
      if (CHATGPT_CONV_FILE_RE.test(base)) return true;
    }
    return false;
  } catch {
    return false;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
}

function jsonLooksLikeChatGptArray(filePath) {
  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const head = Buffer.alloc(256);
    const n = fs.readSync(fd, head, 0, 256, 0);
    const txt = head.subarray(0, n).toString('utf8').trimStart();
    return txt.startsWith('[') && txt.includes('{');
  } catch {
    return false;
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd); } catch { /* ignore */ } }
  }
}

export function findChatGptExports({ home = os.homedir(), maxResults = 3 } = {}) {
  const roots = [
    path.join(home, 'Downloads'),
    path.join(home, 'Desktop'),
    path.join(home, 'Documents'),
  ];
  const found = [];
  const seen = new Set();

  const addIfNew = (fp, st) => {
    const k = process.platform === 'win32' ? fp.toLowerCase() : fp;
    if (seen.has(k)) return;
    seen.add(k);
    found.push({ filePath: fp, fileName: path.basename(fp), sizeBytes: st.size, mtimeMs: st.mtimeMs });
  };

  for (const dir of roots) {
    if (!fs.existsSync(dir)) continue;
    let ents = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      try {
        if (e.isFile()) {
          const lower = e.name.toLowerCase();
          if (lower.endsWith('.zip')) {
            const st = fs.statSync(full);
            if (st.size <= 50 * 1024 * 1024 && zipHasChatGptConversations(full)) addIfNew(full, st);
          } else if (lower.endsWith('.json')) {
            if (CHATGPT_CONV_FILE_RE.test(e.name) || (/chatgpt/i.test(e.name) && jsonLooksLikeChatGptArray(full))) {
              const st = fs.statSync(full);
              if (st.size <= 50 * 1024 * 1024) addIfNew(full, st);
            }
          }
        } else if (e.isDirectory() && !e.name.startsWith('.')) {
          for (const candidate of ['conversations.json', 'conversations-000.json']) {
            const sub = path.join(full, candidate);
            if (fs.existsSync(sub)) {
              const st = fs.statSync(sub);
              if (st.isFile() && st.size <= 50 * 1024 * 1024) addIfNew(sub, st);
              break;
            }
          }
        }
      } catch { /* skip unreadable entry */ }
    }
  }
  found.sort((a, b) => (b.mtimeMs || 0) - (a.mtimeMs || 0));
  return found.slice(0, maxResults);
}

function toMs(sec) {
  if (typeof sec !== 'number' || !Number.isFinite(sec) || sec <= 0) return null;
  return sec > 1e12 ? Math.floor(sec) : Math.floor(sec * 1000);
}

function extractChatGptText(content) {
  if (!content || typeof content !== 'object') return { text: '', thoughts: '' };
  if (content.content_type === 'thoughts') {
    const tParts = [];
    if (Array.isArray(content.thoughts)) {
      for (const th of content.thoughts) {
        if (typeof th === 'string' && th.trim()) tParts.push(th.trim());
        else if (typeof th?.content === 'string' && th.content.trim()) tParts.push(th.content.trim());
        else if (typeof th?.summary === 'string' && th.summary.trim()) tParts.push(th.summary.trim());
      }
    }
    if (typeof content.text === 'string' && content.text.trim()) tParts.push(content.text.trim());
    return { text: '', thoughts: tParts.join('\n\n').trim() };
  }

  const out = [];
  if (Array.isArray(content.parts)) {
    for (const part of content.parts) {
      if (typeof part === 'string' && part.trim()) {
        out.push(part.trim());
      } else if (part && typeof part === 'object') {
        if (typeof part.text === 'string' && part.text.trim()) out.push(part.text.trim());
      }
    }
  } else if (typeof content.text === 'string' && content.text.trim()) {
    out.push(content.text.trim());
  }
  return { text: out.join('\n\n').trim(), thoughts: '' };
}

function collectBranchNodes(rawConv) {
  const mapping = rawConv?.mapping;
  if (!mapping || typeof mapping !== 'object') return [];

  if (typeof rawConv.current_node === 'string' && mapping[rawConv.current_node]) {
    const chain = [];
    const visited = new Set();
    let curId = rawConv.current_node;
    while (curId && mapping[curId] && !visited.has(curId)) {
      visited.add(curId);
      chain.push(mapping[curId]);
      curId = mapping[curId].parent;
    }
    chain.reverse();
    return chain;
  }

  // Fallback: sort mapping nodes by create_time
  return Object.values(mapping)
    .filter((n) => n && typeof n === 'object' && n.message)
    .sort((a, b) => (a.message?.create_time ?? 0) - (b.message?.create_time ?? 0));
}

export function parseChatGptConversation(rawConv) {
  if (!rawConv || typeof rawConv !== 'object') {
    throw new Error('INVALID_CHATGPT_CONVERSATION');
  }
  const nodes = collectBranchNodes(rawConv);
  const messages = [];
  let pendingThinking = '';
  let model = '';

  for (const node of nodes) {
    const msg = node?.message;
    if (!msg || typeof msg !== 'object') continue;
    if (msg.metadata?.is_visually_hidden_from_conversation === true) continue;

    const role = msg.author?.role;
    if (role !== 'user' && role !== 'assistant') continue;
    if (!model && typeof msg.metadata?.model_slug === 'string' && msg.metadata.model_slug.trim()) {
      model = msg.metadata.model_slug.trim();
    }

    const { text, thoughts } = extractChatGptText(msg.content);
    const ts = toMs(msg.create_time ?? msg.update_time);

    if (thoughts) {
      pendingThinking = pendingThinking ? `${pendingThinking}\n\n${thoughts}` : thoughts;
      if (!text) continue;
    }
    if (!text) continue;

    if (role === 'user') {
      pendingThinking = '';
      messages.push({
        role: 'user',
        text,
        ...(ts !== null ? { timestampMs: ts } : {}),
      });
    } else {
      const prev = messages[messages.length - 1];
      if (prev && prev.role === 'assistant') {
        prev.text = `${prev.text}\n\n${text}`;
        if (pendingThinking) {
          prev.thinking = prev.thinking ? `${prev.thinking}\n\n${pendingThinking}` : pendingThinking;
          pendingThinking = '';
        }
        if (ts !== null) prev.timestampMs = ts;
      } else {
        messages.push({
          role: 'assistant',
          text,
          ...(pendingThinking ? { thinking: pendingThinking } : {}),
          ...(ts !== null ? { timestampMs: ts } : {}),
        });
        pendingThinking = '';
      }
    }
  }

  const id = String(rawConv.id || rawConv.conversation_id || '').trim() || 'unknown';
  const title = String(rawConv.title || '').trim() || 'ChatGPT Conversation';
  const gizmoId = typeof rawConv.gizmo_id === 'string' && rawConv.gizmo_id.trim() ? rawConv.gizmo_id.trim() : '';

  return {
    source: 'chatgpt',
    sourceSessionId: id,
    title,
    gizmoId,
    cwd: '',
    model: model || 'chatgpt',
    createdAtMs: toMs(rawConv.create_time),
    updatedAtMs: toMs(rawConv.update_time),
    messages,
  };
}

export function parseChatGptExport({ filePath = '', buffer = null } = {}) {
  const warnings = [];
  let rawBuf = buffer;
  if (!rawBuf) {
    if (!filePath || !fs.existsSync(filePath)) {
      throw new Error('CHATGPT_EXPORT_NOT_FOUND');
    }
    rawBuf = fs.readFileSync(filePath);
  }
  const buf = Buffer.isBuffer(rawBuf) ? rawBuf : Buffer.from(rawBuf);
  const isZip = (buf.length >= 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04)
    || /\.zip$/i.test(String(filePath));

  let arr;
  if (isZip) {
    arr = extractAllChatGptJsonFromZip(buf);
  } else {
    const jsonText = buf.toString('utf8');
    try {
      arr = JSON.parse(jsonText);
    } catch {
      throw new Error('INVALID_CHATGPT_JSON');
    }
    if (!Array.isArray(arr)) {
      throw new Error('INVALID_CHATGPT_JSON');
    }
  }

  const conversations = [];
  const groups = new Map(); // groupKey -> { name, gizmoId, sessionCount }

  for (const item of arr) {
    try {
      const conv = parseChatGptConversation(item);
      conversations.push(conv);
      const gk = conv.gizmoId || 'chatgpt-standalone';
      const entry = groups.get(gk) ?? {
        source: 'chatgpt',
        gizmoId: conv.gizmoId,
        name: conv.gizmoId ? `ChatGPT (${conv.gizmoId})` : 'ChatGPT Export',
        cwd: '',
        pathKey: '',
        sessionCount: 0,
      };
      entry.sessionCount++;
      groups.set(gk, entry);
    } catch (err) {
      warnings.push({ source: 'chatgpt', code: 'conversation-parse-error', message: err?.message ?? String(err) });
    }
  }

  return {
    source: 'chatgpt',
    available: true,
    projects: [...groups.values()],
    conversations,
    warnings,
  };
}

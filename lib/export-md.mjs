// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/session-parser.mjs
// (formatConversationMarkdown, exportConversationMarkdown, hydrateTruncatedSteps and helpers).
// Reads transcript.jsonl directly (read-only) and renders a Markdown document.
import { closeSync, fstatSync, lstatSync, openSync, readSync } from 'node:fs';
import { basename, join } from 'node:path';

const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const MAX_EXPORT_BYTES = 32 * 1024 * 1024;
const WINDOWS_RESERVED_RE = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

const logsDir = (dir, id) => join(dir, 'brain', id, '.system_generated', 'logs');
const pad2 = v => String(v).padStart(2, '0');

function exportDate(now) {
  if (now instanceof Date && !Number.isNaN(now.getTime())) return now;
  if (typeof now === 'number' || typeof now === 'string') {
    const parsed = new Date(now);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date();
}

function sanitizeSegment(raw, maxChars = 64) {
  const firstLine = String(raw ?? '').split(/\r?\n/)[0] || '';
  let clean = firstLine
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/\.{2,}/g, ' ')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.\s_-]+|[.\s_-]+$/g, '');
  if (clean) clean = Array.from(clean).slice(0, maxChars).join('').replace(/[.\s_-]+$/g, '');
  if (clean && WINDOWS_RESERVED_RE.test(clean)) clean = `chat-${clean}`;
  return clean;
}

export function buildExportFilename(title, id = '', now = new Date()) {
  const d = exportDate(now);
  const stamp = `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}-${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  const safe = sanitizeSegment(title, 64) || sanitizeSegment(id, 32) || 'conversation';
  return `${safe}-${stamp}.md`;
}

export function wrapCodeFence(content, lang = '') {
  const body = String(content ?? '').replace(/\r\n?/g, '\n');
  let maxRun = 0;
  for (const match of body.matchAll(/`+/g)) if (match[0].length > maxRun) maxRun = match[0].length;
  const fence = '`'.repeat(Math.max(3, maxRun + 1));
  const safeLang = String(lang || '').replace(/[`\r\n]/g, '').trim();
  return `${fence}${safeLang}\n${body}\n${fence}`;
}

function inlineCode(content) {
  const text = String(content ?? '').replace(/\r?\n/g, ' ').trim();
  let maxRun = 0;
  for (const match of text.matchAll(/`+/g)) if (match[0].length > maxRun) maxRun = match[0].length;
  const ticks = '`'.repeat(maxRun + 1);
  const pad = text.startsWith('`') || text.endsWith('`') || (text.startsWith(' ') && text.endsWith(' ')) ? ' ' : '';
  return `${ticks}${pad}${text}${pad}${ticks}`;
}

export function closeUnbalancedFences(text) {
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n');
  let active = null;
  for (const line of normalized.split('\n')) {
    const match = line.match(/^[ ]{0,3}(`{3,}|~{3,})(.*)$/);
    if (!match) continue;
    const [, marker, rest] = match;
    if (!active) {
      if (marker[0] === '`' && rest.includes('`')) continue;
      active = { char: marker[0], len: marker.length };
    } else if (marker[0] === active.char && marker.length >= active.len && rest.trim() === '') {
      active = null;
    }
  }
  if (!active) return normalized;
  const closing = active.char.repeat(active.len);
  return normalized.endsWith('\n') ? `${normalized}${closing}` : `${normalized}\n${closing}`;
}

// ---- reading -------------------------------------------------------------------------------

function readCapped(path) {
  let fd;
  try {
    if (!lstatSync(path).isFile()) return '';
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    if (size > MAX_EXPORT_BYTES) return '';
    const buffer = Buffer.alloc(size);
    let total = 0;
    while (total < size) {
      const n = readSync(fd, buffer, total, size - total, total);
      if (n === 0) break;
      total += n;
    }
    return buffer.subarray(0, total).toString('utf8');
  } catch { return ''; }
  finally { if (fd !== undefined) closeSync(fd); }
}

function parseSteps(text) {
  const steps = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const step = JSON.parse(line);
      if (step && typeof step === 'object' && typeof step.type === 'string' && (step.content == null || typeof step.content === 'string')) steps.push(step);
    } catch { /* Partial or corrupt line. */ }
  }
  return steps;
}

// Steps whose content was cut in transcript.jsonl are restored from transcript_full.jsonl.
function hydrateTruncated(steps, readFull) {
  const needed = new Set();
  for (const step of steps) {
    if (step.type !== 'USER_INPUT' && step.type !== 'PLANNER_RESPONSE') continue;
    if (Array.isArray(step.truncated_fields) && step.truncated_fields.includes('content') && Number.isInteger(step.step_index)) needed.add(step.step_index);
  }
  if (!needed.size) return steps;
  const byIndex = new Map();
  for (const line of readFull().split('\n')) {
    if (!line || (!line.includes('"USER_INPUT"') && !line.includes('"PLANNER_RESPONSE"'))) continue;
    let rec;
    try { rec = JSON.parse(line); } catch { continue; }
    if (Number.isInteger(rec?.step_index) && needed.has(rec.step_index)) {
      byIndex.set(rec.step_index, rec);
      if (byIndex.size >= needed.size) break;
    }
  }
  if (!byIndex.size) return steps;
  return steps.map(step => {
    const full = byIndex.get(step.step_index);
    return full && typeof full.content === 'string' ? { ...step, content: full.content } : step;
  });
}

const cleanPrompt = content => {
  const raw = typeof content === 'string' ? content : '';
  return raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1]?.trim() || raw.trim();
};

function toolLine(call) {
  const name = String(call?.name || 'tool');
  const args = Object.fromEntries(Object.entries(call?.args || {}).map(([key, value]) => {
    if (typeof value === 'string' && value.startsWith('"')) { try { value = JSON.parse(value); } catch { /* keep raw */ } }
    return [key, value];
  }));
  const path = args.Path || args.AbsolutePath || args.DirectoryPath || args.TargetFile || '';
  let detail = '';
  if (/run_command|command_status/.test(name)) detail = args.toolSummary || args.CommandLine || '';
  else if (/read_file|view_file|list_dir|write_file|edit_file|replace_file/.test(name)) detail = basename(String(path).replace(/\\/g, '/'));
  else if (/search|find_by_name/.test(name)) detail = args.query || args.Query || args.Pattern || '';
  detail = String(detail).replace(/\s+/g, ' ').trim();
  if (detail.length > 160) detail = `${detail.slice(0, 159)}…`;
  return `- ${inlineCode(name)}${detail && detail !== name ? `: ${inlineCode(detail)}` : ''}`;
}

// Groups steps into turns: one prompt, its tool calls and the last planner answer.
function collectTurns(steps) {
  const turns = [];
  let turn = null;
  for (const step of steps) {
    if (step.type === 'USER_INPUT') {
      if (/^Error: The stream was interrupted/i.test(step.content || '')) continue;
      turn = { prompt: cleanPrompt(step.content), tools: [], answer: '', errors: [] };
      turns.push(turn);
    } else if (!turn) {
      continue;
    } else if (step.type === 'PLANNER_RESPONSE') {
      for (const call of Array.isArray(step.tool_calls) ? step.tool_calls : []) turn.tools.push(toolLine(call));
      if (typeof step.content === 'string' && step.content.trim()) turn.answer = step.content.trim();
    } else if (step.type === 'ERROR_MESSAGE' && typeof step.content === 'string' && step.content.trim()) {
      turn.errors.push(step.content.trim());
    }
  }
  return turns;
}

function formatMarkdown(turns, title, now) {
  const d = exportDate(now);
  const stamp = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const firstLine = turns[0]?.prompt.split(/\r?\n/)[0] || '';
  const rawTitle = [title, firstLine].find(v => typeof v === 'string' && v.trim()) || 'Conversation';
  const cleanTitle = rawTitle.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140) || 'Conversation';
  const blocks = [`# ${cleanTitle}`, `Xuất lúc: ${stamp} | Số lượt: ${turns.length} | Nguồn: Agy Lite (chuyển thể từ agy-powertools, MIT)`];
  turns.forEach((turn, i) => {
    blocks.push('---', `## Lượt ${i + 1}`);
    if (turn.prompt) blocks.push('### Bạn', closeUnbalancedFences(turn.prompt));
    const parts = [];
    if (turn.tools.length) parts.push(`#### Công cụ\n\n${turn.tools.join('\n')}`);
    if (turn.answer) parts.push(closeUnbalancedFences(turn.answer));
    for (const err of turn.errors) {
      parts.push(err.includes('\n') || err.includes('```') ? `> Lỗi:\n\n${wrapCodeFence(err)}` : `> Lỗi: ${err}`);
    }
    if (parts.length) blocks.push('### Trợ lý', ...parts);
  });
  return `${blocks.join('\n\n')}\n`;
}

const empty = () => Object.assign(new Error('Hội thoại chưa có nội dung để xuất'), { code: 'EMPTY_CONVERSATION' });

export function exportMarkdown(appData, id, { title = '', now = new Date() } = {}) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
    throw Object.assign(new Error('INVALID_PARAMS'), { code: 'INVALID_PARAMS' });
  }
  const compact = join(logsDir(appData, id), 'transcript.jsonl');
  const full = join(logsDir(appData, id), 'transcript_full.jsonl');
  let fullText;
  const readFull = () => (fullText ??= readCapped(full));
  let turns = [];
  for (const candidate of [compact, full]) {
    const text = candidate === full ? readFull() : readCapped(candidate);
    if (!text) continue;
    let steps = parseSteps(text);
    if (!steps.some(s => s.type === 'USER_INPUT')) continue;
    if (candidate === compact) steps = hydrateTruncated(steps, readFull);
    turns = collectTurns(steps);
    if (turns.length) break;
  }
  if (!turns.length) throw empty();
  const cleanTitle = typeof title === 'string' && title.trim() && title.trim() !== id
    ? title.trim()
    : (turns[0].prompt.split(/\r?\n/)[0] || '');
  return {
    filename: buildExportFilename(cleanTitle, id, now),
    markdown: formatMarkdown(turns, cleanTitle, now),
    turnCount: turns.length
  };
}

import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { readDatabase } from './database.mjs';

const CACHE_LIMIT = 2000;
const FILE_PATTERN = /^[\w-]+\.db$/;
// path -> { stamp, days: Map<YYYY-MM-DD, {input,output,cacheRead,requests,lastMs}> } (small per-day summary only)
const summaries = new Map();

const pad = n => String(n).padStart(2, '0');
const dayKey = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };

function stampOf(path) {
  const one = p => { try { const s = statSync(p); return `${s.mtimeMs}:${s.size}`; } catch { return ''; } };
  return `${one(path)}|${one(`${path}-wal`)}`;
}

function summarize(appData, id) {
  const data = readDatabase(appData, id, { force: true, cache: false });
  if (!data) return null;
  const created = new Map(data.steps.map(s => [s.idx, s.createdAtMs]));
  const days = new Map();
  for (const g of data.generations) {
    let ms = g.startedAtMs ?? g.finishedAtMs;
    if (ms == null) for (const i of g.stepIndices) { const c = created.get(i); if (c != null) { ms = c; break; } }
    if (ms == null) continue;
    const key = dayKey(ms);
    const day = days.get(key) || { input: 0, output: 0, cacheRead: 0, requests: 0, lastMs: 0 };
    day.input += g.usage.input || 0;
    day.output += g.usage.output || 0;
    day.cacheRead += g.usage.cacheRead || 0;
    day.requests += 1;
    day.lastMs = Math.max(day.lastMs, ms);
    days.set(key, day);
  }
  return days;
}

export function usageStats(appData, { range = 'all', now = Date.now(), top = 20 } = {}) {
  const from = range === 'today' ? dayKey(now)
    : range === '7d' ? (() => { const d = new Date(now); d.setDate(d.getDate() - 6); return dayKey(d.getTime()); })()
      : null;
  const dir = join(appData, 'conversations');
  let names = [];
  try { names = readdirSync(dir).filter(n => FILE_PATTERN.test(n)); } catch { /* No conversations directory. */ }
  const totals = { input: 0, output: 0, cacheRead: 0, total: 0, requests: 0 };
  const conversations = [];
  let scanned = 0, cached = 0;
  for (const name of names) {
    const id = name.slice(0, -3), path = join(dir, name);
    const stamp = stampOf(path);
    let entry = summaries.get(path);
    if (entry && entry.stamp === stamp) {
      summaries.delete(path); summaries.set(path, entry); cached++;
    } else {
      const days = summarize(appData, id);
      summaries.delete(path);
      if (!days) continue;
      entry = { stamp, days };
      if (summaries.size >= CACHE_LIMIT) summaries.delete(summaries.keys().next().value);
      summaries.set(path, entry);
    }
    scanned++;
    const c = { id, input: 0, output: 0, cacheRead: 0, total: 0, requests: 0, lastMs: 0 };
    for (const [key, day] of entry.days) {
      if (from !== null && (key < from || key > dayKey(now))) continue;
      c.input += day.input; c.output += day.output; c.cacheRead += day.cacheRead;
      c.requests += day.requests; c.lastMs = Math.max(c.lastMs, day.lastMs);
    }
    if (!c.requests) continue;
    c.total = c.input + c.output + c.cacheRead;
    for (const k of ['input', 'output', 'cacheRead', 'total', 'requests']) totals[k] += c[k];
    conversations.push(c);
  }
  conversations.sort((a, b) => b.total - a.total);
  return { range, totals, conversations: conversations.slice(0, top), scanned, cached };
}

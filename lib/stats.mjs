import { readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dayKey, scanFiles } from './stats-worker.mjs';

const CACHE_LIMIT = 2000;
const FILE_PATTERN = /^[\w-]+\.db$/;
const SCAN_TIMEOUT_MS = 120000;
// name -> { stamp, days } keyed per appData; only the small per-day summary is kept.
const summaries = new Map();
let inflight = null;

function stampOf(path) {
  const one = p => { try { const s = statSync(p); return `${s.mtimeMs}:${s.size}`; } catch { return ''; } };
  return `${one(path)}|${one(`${path}-wal`)}`;
}

// Scans in a short-lived child so native SQLite memory is returned to the OS when it exits.
export function forkScanner(appData, files, timeoutMs = SCAN_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    let child, done = false, timer;
    const finish = (fn, value) => { if (done) return; done = true; clearTimeout(timer); fn(value); };
    try {
      child = fork(fileURLToPath(new URL('./stats-worker.mjs', import.meta.url)), [], {
        execArgv: [], env: process.env, serialization: 'advanced', stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true
      });
    } catch (error) { reject(error); return; }
    timer = setTimeout(() => { try { child.kill(); } catch { /* gone */ } finish(resolve, { results: {}, errors: [], partial: true }); }, timeoutMs);
    child.once('message', msg => finish(resolve, msg));
    child.once('error', error => finish(reject, error));
    child.once('exit', code => finish(reject, new Error(`stats worker exited ${code}`)));
    child.send({ appData, files });
  });
}

async function run(appData, { range, now, top, scanner, timeoutMs }) {
  const from = range === 'today' ? dayKey(now)
    : range === '7d' ? (() => { const d = new Date(now); d.setDate(d.getDate() - 6); return dayKey(d.getTime()); })()
      : null;
  const dir = join(appData, 'conversations');
  let names = [];
  try { names = readdirSync(dir).filter(n => FILE_PATTERN.test(n)); } catch { /* No conversations directory. */ }
  const prefix = `${dir}\u0000`;
  const present = new Set(names.map(n => prefix + n));
  for (const key of [...summaries.keys()]) if (key.startsWith(prefix) && !present.has(key)) summaries.delete(key);

  let cached = 0;
  const stale = [];
  for (const name of names) {
    const stamp = stampOf(join(dir, name)), key = prefix + name, entry = summaries.get(key);
    if (entry && entry.stamp === stamp) { summaries.delete(key); summaries.set(key, entry); cached++; }
    else stale.push({ name, stamp });
  }
  let partial = false, inProcess = false;
  if (stale.length) {
    let out;
    try { out = await (scanner ? scanner(appData, stale, timeoutMs) : forkScanner(appData, stale, timeoutMs)); }
    catch { inProcess = true; out = scanFiles(appData, stale); }
    partial = !!out.partial;
    for (const [name, entry] of Object.entries(out.results || {})) {
      const key = prefix + name;
      summaries.delete(key);
      if (summaries.size >= CACHE_LIMIT) summaries.delete(summaries.keys().next().value);
      summaries.set(key, entry);
    }
  }
  const totals = { input: 0, output: 0, cacheRead: 0, total: 0, requests: 0 };
  const conversations = [];
  let scanned = 0;
  const last = dayKey(now);
  for (const name of names) {
    const entry = summaries.get(prefix + name);
    if (!entry) continue;
    scanned++;
    const c = { id: name.slice(0, -3), input: 0, output: 0, cacheRead: 0, total: 0, requests: 0, lastMs: 0 };
    for (const [key, day] of Object.entries(entry.days)) {
      if (from !== null && (key < from || key > last)) continue;
      c.input += day.input; c.output += day.output; c.cacheRead += day.cacheRead;
      c.requests += day.requests; c.lastMs = Math.max(c.lastMs, day.lastMs);
    }
    if (!c.requests) continue;
    c.total = c.input + c.output + c.cacheRead;
    for (const k of ['input', 'output', 'cacheRead', 'total', 'requests']) totals[k] += c[k];
    conversations.push(c);
  }
  conversations.sort((a, b) => b.total - a.total);
  const reply = { range, totals, conversations: conversations.slice(0, top), scanned, cached };
  if (partial) reply.partial = true;
  if (inProcess) reply.inProcess = true;
  return reply;
}

export function usageStats(appData, { range = 'all', now = Date.now(), top = 20, scanner = null, timeoutMs = SCAN_TIMEOUT_MS } = {}) {
  // One scan at a time: concurrent callers share the in-flight promise.
  if (inflight) return inflight;
  inflight = run(appData, { range, now, top, scanner, timeoutMs }).finally(() => { inflight = null; });
  return inflight;
}

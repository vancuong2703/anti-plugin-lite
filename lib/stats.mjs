import { readdirSync, readFileSync, renameSync, statSync, promises as fsp } from 'node:fs';
import { join, posix } from 'node:path';
import { parseWorkspaceUri } from './database.mjs';
import { randomBytes } from 'node:crypto';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dayKey, scanFiles } from './stats-worker.mjs';

const CACHE_LIMIT = 2000;
const FILE_PATTERN = /^[\w-]+\.db$/;
const SCAN_TIMEOUT_MS = 120000;
const LEDGER_FILE = 'machine-token-ledger.json';
const EXTERNAL_SESSIONS_FILE = 'external-sessions.json';
// name -> { stamp, days } keyed per appData; only the small per-day summary is kept.
const summaries = new Map();
const inflight = new Map();
const ledgerQueues = new Map();

function stampOf(path) {
  const one = p => { try { const s = statSync(p); return `${s.mtimeMs}:${s.size}`; } catch { return ''; } };
  return `${one(path)}|${one(`${path}-wal`)}`;
}

function hitRate(input, cacheRead) {
  const denom = input + cacheRead;
  return denom > 0 ? Math.round((cacheRead / denom) * 1000) / 10 : 0;
}

function readJsonBestEffort(filePath) {
  try { return JSON.parse(readFileSync(filePath, 'utf8')); } catch { return null; }
}

function readLedger(filePath) {
  let text;
  try { text = readFileSync(filePath, 'utf8'); }
  catch (err) { if (err?.code === 'ENOENT') return null; throw err; }
  try { return JSON.parse(text); }
  catch (err) {
    if (!(err instanceof SyntaxError)) throw err;
    renameSync(filePath, `${filePath}.corrupt-${Date.now()}`);
    return null;
  }
}

async function atomicWriteJson(filePath, data) {
  await fsp.mkdir(join(filePath, '..'), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await fsp.writeFile(tmp, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await fsp.rename(tmp, filePath);
        return;
      } catch (err) {
        if ((err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES') && attempt < 2) {
          await new Promise(r => setTimeout(r, 25 * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    try { await fsp.unlink(tmp); } catch { /* ignore */ }
    throw err;
  }
}

function withLedgerQueue(dataDir, fn) {
  const prev = ledgerQueues.get(dataDir) || Promise.resolve();
  const next = prev.then(fn, fn);
  const tail = next.catch(() => {});
  ledgerQueues.set(dataDir, tail);
  return next.finally(() => {
    if (ledgerQueues.get(dataDir) === tail) ledgerQueues.delete(dataDir);
  });
}

function buildDailyRange(now) {
  const end = new Date(now);
  end.setHours(12, 0, 0, 0);
  const daysSinceMonday = (end.getDay() + 6) % 7;
  const totalDays = 13 * 7 + daysSinceMonday + 1; // 92..98 entries (14 week columns)
  const start = new Date(end);
  start.setDate(end.getDate() - (totalDays - 1));
  const list = [];
  const byDate = new Map();
  for (let i = 0; i < totalDays; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const date = dayKey(d.getTime());
    const row = { date, input: 0, output: 0, cacheRead: 0, total: 0, requests: 0, cacheHitRate: 0 };
    list.push(row);
    byDate.set(date, row);
  }
  return { list, byDate };
}

function normalizeDay(d) {
  return {
    input: Math.max(0, Number(d?.input) || 0),
    output: Math.max(0, Number(d?.output) || 0),
    cacheRead: Math.max(0, Number(d?.cacheRead) || 0),
    requests: Math.max(0, Number(d?.requests) || 0),
    lastMs: Math.max(0, Number(d?.lastMs) || 0),
  };
}

const METRICS = ['input', 'output', 'cacheRead', 'requests'];
const unknown = '__unknown__';
function attribution(src, model = unknown, account = unknown) {
  const workspace = parseWorkspaceUri(src.workspace || src.cwd || '')?.path || '';
  const normalized = workspace ? posix.normalize(workspace) : '';
  const projectKey = /^[a-z]:/i.test(normalized) ? normalized.toLowerCase() : normalized;
  const parts = String(src.target || '').split('::');
  return {
    model, account: src.kind === 'external' ? '__external__' : account,
    providerId: src.kind === 'external' ? (src.providerId || (parts.length > 1 ? parts[0] : '') || src.providerName || 'external') : 'native',
    providerName: src.kind === 'external' ? (src.providerName || src.providerId || 'external') : 'Antigravity',
    projectKey: projectKey || '__none__', projectLabel: posix.basename(normalized) || '', workspace: normalized,
  };
}
function addBucket(day, attrs, values) {
  day.buckets ||= [];
  let b = day.buckets.find(b => ['model', 'account', 'providerId', 'projectKey'].every(k => b[k] === attrs[k]));
  if (!b) day.buckets.push(b = { ...attrs, ...normalizeDay({}) });
  for (const k of METRICS) b[k] += values[k] || 0;
  b.lastMs = Math.max(b.lastMs, values.lastMs || 0);
}
// Clamp each component independently: dimensions must reconcile even after a source shrinks.
function reconcile(day, src) {
  const remaining = normalizeDay(day);
  const old = Array.isArray(day.buckets) ? day.buckets : [];
  day.buckets = [];
  for (const b of old) {
    const v = normalizeDay(b);
    for (const k of METRICS) { v[k] = Math.min(v[k], remaining[k]); remaining[k] -= v[k]; }
    addBucket(day, { ...attribution(src), ...b }, v);
  }
  if (METRICS.some(k => remaining[k])) addBucket(day, attribution(src, src.model || unknown), remaining);
  return day;
}
function activeIdentity(dataDir) {
  const h = readJsonBestEffort(join(dataDir, 'account-history.json'));
  const q = readJsonBestEffort(join(dataDir, 'quota-meter.json'));
  const accounts = Array.isArray(h) ? h : h?.accounts || [];
  const email = h !== null
    ? (h.status === 'signed_out' ? '' : Object.hasOwn(h, 'activeEmail') ? h.activeEmail : accounts.find(a => a.status === 'active')?.email)
    : q?.activeAccount;
  const normalized = String(email || '').trim().toLowerCase();
  return { email: normalized, since: normalized ? Number(q?.activeAccountSince) || 0 : 0 };
}

async function syncLedger(dataDir, liveEntries, now) {
  return withLedgerQueue(dataDir, async () => {
    const ledgerPath = join(dataDir, LEDGER_FILE);
    const raw = readLedger(ledgerPath);
    const ledger = {
version: 2,
      updatedAt: Number(raw?.updatedAt) || 0,
      sources: raw?.sources && typeof raw.sources === 'object' && !Array.isArray(raw.sources) ? raw.sources : {},
    };
    let changed = raw?.version !== 2;
    const identity = activeIdentity(dataDir);
    for (const src of Object.values(ledger.sources)) {
      if (!src?.days) continue;
      for (const day of Object.values(src.days)) reconcile(day, src);
    }

    for (const { id, days, workspace } of liveEntries) {
      const key = `conv:${id}`;
      let src = ledger.sources[key];
      if (!src || typeof src !== 'object' || src.kind !== 'native' || typeof src.days !== 'object' || !src.days) {
        src = { kind: 'native', id, days: {} };
        ledger.sources[key] = src;
        changed = true;
      }
      src.workspace = workspace || src.workspace || '';
      for (const [dKey, rawDay] of Object.entries(days || {})) {
        const prev = src.days[dKey];
        const day = normalizeDay(rawDay);
        for (const k of [...METRICS, 'lastMs']) day[k] = Math.max(day[k], Number(prev?.[k]) || 0);
        day.buckets = prev?.buckets || [];
        const budget = { ...day };
        for (const b of day.buckets) for (const k of METRICS) budget[k] -= b[k] || 0;
        const candidates = rawDay.generations || Object.entries(rawDay.models || {}).map(([model, v]) => ({ model, ...v }));
        const seen = {};
        for (const g of candidates) {
          const model = g.model || unknown;
          const consumed = seen[model] ||= Object.fromEntries(METRICS.map(k => [k, day.buckets.filter(b => b.model === model).reduce((n, b) => n + (b[k] || 0), 0)]));
          const v = normalizeDay(g);
          for (const k of METRICS) {
            const skip = Math.min(consumed[k], v[k]); consumed[k] -= skip;
            v[k] = Math.max(0, Math.min(budget[k], v[k] - skip)); budget[k] -= v[k];
          }
          // Existing buckets stay intact; new deltas must also qualify at the account boundary.
          const account = identity.email && identity.since > 0 && g.lastMs >= identity.since ? identity.email : unknown;
          if (METRICS.some(k => v[k])) addBucket(day, attribution(src, model, account), v);
        }
        const account = identity.email && identity.since > 0 && rawDay.lastMs >= identity.since ? identity.email : unknown;
        if (METRICS.some(k => budget[k])) addBucket(day, attribution(src, unknown, account), budget);
        src.days[dKey] = reconcile(day, src);
        changed = true;
      }
    }

    const extRaw = readJsonBestEffort(join(dataDir, EXTERNAL_SESSIONS_FILE));
    const extList = Array.isArray(extRaw?.sessions) ? extRaw.sessions : [];
    for (const s of extList) {
      if (!s?.sessionId) continue;
      const usage = s.usage && typeof s.usage === 'object' ? s.usage : {};
      const rawInput = Math.max(0, Number(usage.input) || 0);
      const cacheRead = Math.max(0, Number(usage.cacheRead) || 0);
      const uncachedInput = Math.max(0, rawInput - cacheRead);
      const output = Math.max(0, Number(usage.output) || 0);
      const stepsCount = Array.isArray(s.steps) ? s.steps.length : Math.max(0, Number(s.steps) || 0);
      const requests = (rawInput > 0 || output > 0 || cacheRead > 0 || stepsCount > 0) ? Math.max(1, stepsCount) : 0;

      const key = `ext:${s.sessionId}`;
      const existing = ledger.sources[key];
      if (existing) {
        Object.assign(existing, { target: s.target, providerName: s.providerName, model: s.model || String(s.target || '').split('::')[1] || unknown, cwd: s.cwd });
        if (raw?.version !== 2) for (const day of Object.values(existing.days || {})) {
          day.buckets = [];
          addBucket(day, attribution(existing, existing.model), normalizeDay(day));
        }
      }
      const prevSnap = existing?.lastSnapshot && typeof existing.lastSnapshot === 'object'
        ? existing.lastSnapshot
        : { input: 0, output: 0, cacheRead: 0, requests: 0 };

      const dInput = Math.max(0, uncachedInput - (Number(prevSnap.input) || 0));
      const dOutput = Math.max(0, output - (Number(prevSnap.output) || 0));
      const dCache = Math.max(0, cacheRead - (Number(prevSnap.cacheRead) || 0));
      const dReq = Math.max(0, requests - (Number(prevSnap.requests) || 0));
      if (dInput === 0 && dOutput === 0 && dCache === 0 && dReq === 0) continue;

      let src = existing;
      if (!src || typeof src !== 'object' || src.kind !== 'external' || typeof src.days !== 'object' || !src.days) {
        src = {
          kind: 'external',
          id: s.sessionId,
          lastSnapshot: { input: 0, output: 0, cacheRead: 0, requests: 0 },
          days: {},
        };
        ledger.sources[key] = src;
      }
      Object.assign(src, { target: s.target, providerName: s.providerName, model: s.model || String(s.target || '').split('::')[1] || unknown, cwd: s.cwd });
      const ts = Number(s.updatedAt || s.createdAt || s.startedAt) || now;
      const dKey = dayKey(ts);
      const curDay = src.days[dKey] ? normalizeDay(src.days[dKey]) : { input: 0, output: 0, cacheRead: 0, requests: 0, lastMs: 0 };
      curDay.input += dInput;
      curDay.output += dOutput;
      curDay.cacheRead += dCache;
      curDay.requests += dReq;
      curDay.lastMs = Math.max(curDay.lastMs, ts);
      curDay.buckets = src.days[dKey]?.buckets || [];
      addBucket(curDay, attribution(src, src.model), { input: dInput, output: dOutput, cacheRead: dCache, requests: dReq, lastMs: ts });
      src.days[dKey] = reconcile(curDay, src);
      src.lastSnapshot = {
        input: Math.max(Number(prevSnap.input) || 0, uncachedInput),
        output: Math.max(Number(prevSnap.output) || 0, output),
        cacheRead: Math.max(Number(prevSnap.cacheRead) || 0, cacheRead),
        requests: Math.max(Number(prevSnap.requests) || 0, requests),
      };
      changed = true;
    }

    const asks = readJsonBestEffort(join(dataDir, 'external-ask-usage.json')) || {};
    for (const r of Object.values(asks)) {
      if (!r?.date) continue;
      const key = `extask:${r.date}:${r.providerId}:${r.model}`;
      const src = ledger.sources[key] ||= { kind: 'external', id: key, days: {} };
      Object.assign(src, { providerId: r.providerId, providerName: r.providerName, model: r.model || unknown, cwd: r.cwd || '' });
      const day = normalizeDay(r);
      for (const k of [...METRICS, 'lastMs']) day[k] = Math.max(day[k], src.days[r.date]?.[k] || 0);
      day.buckets = [];
      addBucket(day, attribution(src, src.model), day);
      src.days[r.date] = day;
      changed = true;
    }
    if (changed) {
      ledger.updatedAt = now;
      await atomicWriteJson(ledgerPath, ledger);
    }
    return ledger;
  });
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

async function run(appData, { range, now, top, scanner, timeoutMs, dataDir }) {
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

  let scanned = 0;
  const liveEntries = [];
  const liveNativeIds = new Set();
  for (const name of names) {
    const entry = summaries.get(prefix + name);
    if (!entry) continue;
    scanned++;
    const id = name.slice(0, -3);
    liveNativeIds.add(id);
    liveEntries.push({ kind: 'native', id, days: entry.days, workspace: entry.workspace });
  }

  const ledger = dataDir ? await syncLedger(dataDir, liveEntries, now) : null;
  const allSources = ledger
    ? Object.values(ledger.sources).filter(s => s && typeof s === 'object' && s.days && typeof s.days === 'object')
    : liveEntries;

  const last = dayKey(now);
  const daily = buildDailyRange(now);
  const nativeTotals = { input: 0, output: 0, cacheRead: 0, total: 0, requests: 0 };
  const externalTotals = { input: 0, output: 0, cacheRead: 0, total: 0, requests: 0 };
  const dimensions = { byModel: new Map(), byAccount: new Map(), byProvider: new Map(), byProject: new Map() };
  function collect(b, isExt) {
    const source = isExt ? 'external' : 'native';
    const defs = {
      byModel: { key: b.model, label: b.model, source },
      byAccount: { key: b.account, label: b.account, kind: b.account === '__external__' ? 'external' : b.account === unknown ? 'unknown' : 'account' },
      byProvider: { key: b.providerId, label: b.providerName, kind: source },
      byProject: { key: b.projectKey, label: b.projectLabel, workspace: b.workspace },
    };
    for (const [dim, attrs] of Object.entries(defs)) {
      const map = dimensions[dim];
      let row = map.get(attrs.key);
      if (!row) map.set(attrs.key, row = { ...attrs, input: 0, output: 0, cacheRead: 0, requests: 0 });
      if (dim === 'byModel' && row.source !== source) row.source = 'mixed';
      for (const k of METRICS) row[k] += b[k] || 0;
    }
  }
  const conversations = [];

  for (const src of allSources) {
    const isExt = src.kind === 'external';
    const c = { id: src.id, input: 0, output: 0, cacheRead: 0, total: 0, requests: 0, lastMs: 0 };
    for (const [key, rawDay] of Object.entries(src.days)) {
      const day = normalizeDay(rawDay);
      const dRow = daily.byDate.get(key);
      if (dRow) {
        dRow.input += day.input;
        dRow.output += day.output;
        dRow.cacheRead += day.cacheRead;
        dRow.requests += day.requests;
      }
      if (from !== null && (key < from || key > last)) continue;
      const detail = rawDay.buckets ? reconcile({ ...day, buckets: rawDay.buckets }, src) : { ...day, buckets: [] };
      if (!rawDay.buckets) {
        for (const [model, v] of Object.entries(rawDay.models || {})) addBucket(detail, attribution(src, model), v);
        reconcile(detail, src);
      }
      for (const b of detail.buckets) collect(b, isExt);
      c.input += day.input;
      c.output += day.output;
      c.cacheRead += day.cacheRead;
      c.requests += day.requests;
      c.lastMs = Math.max(c.lastMs, day.lastMs);
    }
    if (!c.requests && !c.input && !c.output && !c.cacheRead) continue;
    c.total = c.input + c.output + c.cacheRead;
    const bucket = isExt ? externalTotals : nativeTotals;
    for (const k of ['input', 'output', 'cacheRead', 'total', 'requests']) bucket[k] += c[k];
    if (!isExt) {
      c.cacheHitRate = hitRate(c.input, c.cacheRead);
      if (ledger && !liveNativeIds.has(c.id)) c.archived = true;
      conversations.push(c);
    }
  }

  for (const row of daily.list) {
    row.total = row.input + row.output + row.cacheRead;
    row.cacheHitRate = hitRate(row.input, row.cacheRead);
  }
  const activeDays = daily.list.filter(d => d.total > 0).length;

  const totals = {
    input: nativeTotals.input + externalTotals.input,
    output: nativeTotals.output + externalTotals.output,
    cacheRead: nativeTotals.cacheRead + externalTotals.cacheRead,
    total: nativeTotals.total + externalTotals.total,
    requests: nativeTotals.requests + externalTotals.requests,
  };
  const bySource = {
    native: { ...nativeTotals, cacheHitRate: hitRate(nativeTotals.input, nativeTotals.cacheRead) },
    external: { ...externalTotals, cacheHitRate: hitRate(externalTotals.input, externalTotals.cacheRead) },
  };
  conversations.sort((a, b) => b.total - a.total);

  const breakdowns = {};
  for (const [dim, map] of Object.entries(dimensions)) {
    let rows = [...map.values()].map(r => ({ ...r, total: r.input + r.output + r.cacheRead }));
    rows.sort((a, b) => b.total - a.total || String(a.key).localeCompare(String(b.key)));
    if (rows.length > 25) {
      const tail = rows.slice(24);
      const other = { ...tail[0], key: '__other__', label: 'Other', input: 0, output: 0, cacheRead: 0, total: 0, requests: 0 };
      if (dim === 'byModel') other.source = tail.every(r => r.source === tail[0].source) ? tail[0].source : 'mixed';
      if (dim === 'byProject') other.workspace = '';
      for (const r of tail) for (const k of [...METRICS, 'total']) other[k] += r[k];
      rows = [...rows.slice(0, 24), other].sort((a, b) => b.total - a.total || String(a.key).localeCompare(String(b.key)));
    }
    breakdowns[dim] = rows.map(r => ({ ...r, cacheHitRate: hitRate(r.input, r.cacheRead), share: totals.total ? Math.round(r.total / totals.total * 1000) / 10 : 0 }));
  }
  const reply = {
    ...breakdowns,
    range,
    totals,
    cacheHitRate: hitRate(totals.input, totals.cacheRead),
    machineCumulative: Boolean(dataDir),
    sourcesTracked: ledger ? Object.keys(ledger.sources).length : scanned,
    activeDays,
    bySource,
    daily: daily.list,
    conversations: conversations.slice(0, top),
    scanned,
    cached,
  };
  if (partial) reply.partial = true;
  if (inProcess) reply.inProcess = true;
  return reply;
}

export function usageStats(appData, { range = 'all', now = Date.now(), top = 10, scanner = null, timeoutMs = SCAN_TIMEOUT_MS, dataDir = null } = {}) {
  const key = `${appData}\0${dataDir || ''}\0${range}`;
  const existing = inflight.get(key);
  if (existing) return existing;
  const p = run(appData, { range, now, top, scanner, timeoutMs, dataDir }).finally(() => {
    if (inflight.get(key) === p) inflight.delete(key);
  });
  inflight.set(key, p);
  return p;
}

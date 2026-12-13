// Automatic per-account quota bar USD value meter (sidecar store + incremental SQLite scanner).
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { groupKey, sanitizeQuotaGroups } from './account-history.mjs';
import { readDatabase } from './database.mjs';
import {
  modelKey,
  resolvePricingKey,
  modelQuotaGroup,
  rateFor,
  estimateCostUsd,
  defaultPricingTable,
  sanitizePricingOverrides,
} from './pricing.mjs';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTROL_RE = /[\x00-\x1f\x7f]/;
const DB_FILE_RE = /^[\w-]+\.db$/;

export const MIN_QUOTA_DELTA = 0.001; // 0.1% minimum drop to record a run
export const EXHAUSTED_THRESHOLD = 0.005; // <= 0.5% remaining triggers exhausted finalize
export const RESET_JUMP_THRESHOLD = 0.015; // > 1.5% upward jump indicates cycle reset (when cycle not pinned)
export const BIG_RESET_JUMP_THRESHOLD = 0.15; // >= 15% upward jump triggers reset even with same resetAtIso
export const RESET_TIME_SHIFT_MS = 10 * 60 * 1000; // > 10 min resetAt shift indicates new cycle
export const WAL_GRACE_MS = 5000;
const MIN_REFILL_DRIFT = 0.0005; // 0.05% minimum upward drift to ignore float noise
const MAX_RUNS = 500;
const MAX_COUNTED_KEYS = 8000;
const RECENT_SEED_WINDOW_MS = 30 * 60 * 1000;
const VALID_WINDOWS = new Set(['5h', 'weekly']);
const VALID_REASONS = new Set(['exhausted', 'reset', 'account_switch', 'sign_out', 'manual']);

function cleanStr(v, max = 120) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!s || CONTROL_RE.test(s)) return '';
  return s.slice(0, max);
}

function emptyTokens() {
  return { input: 0, output: 0, cacheRead: 0, thinking: 0, requests: 0 };
}

function clampNum(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function sanitizeTokens(raw) {
  if (!raw || typeof raw !== 'object') return emptyTokens();
  return {
    input: clampNum(raw.input),
    output: clampNum(raw.output),
    cacheRead: clampNum(raw.cacheRead),
    thinking: clampNum(raw.thinking),
    requests: clampNum(raw.requests),
  };
}

function variantDisplayLabel(label, role = '', modelEnum = null) {
  const cleanLabel = cleanStr(label, 100) || 'unknown';
  if (Number(modelEnum) === 1669 && /^gemini\s*flash$/i.test(cleanLabel)) {
    return role === 'compaction' ? 'Gemini 4 Hydrogen (Orchestrator) · Compaction' : 'Gemini 4 Hydrogen (Orchestrator)';
  }
  if (role === 'execution' && /^orchestrator\b/i.test(cleanLabel)) {
    return `${cleanLabel} · Execution`;
  }
  if (role === 'compaction') {
    return `${cleanLabel} · Compaction`;
  }
  return cleanLabel;
}

function variantBucketKey(label, role = '', modelEnum = null) {
  const cleanLabel = cleanStr(label, 100) || 'unknown';
  const base = cleanLabel.toLowerCase()
    .replace(/[()]/g, ' ')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'unknown';
  if (Number(modelEnum) === 1669 && base === 'gemini-flash') {
    return role === 'compaction' ? 'gemini-4-hydrogen-orchestrator::compaction' : 'gemini-4-hydrogen-orchestrator';
  }
  if (role === 'execution' && /^orchestrator\b/i.test(cleanLabel)) return `${base}::execution`;
  if (role === 'compaction') return `${base}::compaction`;
  return base;
}

function sanitizeByModel(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    const key = cleanStr(k, 100).toLowerCase();
    if (!key || !v || typeof v !== 'object') continue;
    const t = sanitizeTokens(v);
    if (t.requests <= 0 && t.input + t.output + t.cacheRead <= 0) continue;
    const label = cleanStr(v.label, 120) || key;
    const role = cleanStr(v.role, 32);
    const enumNum = Number(v.modelEnum);
    const modelEnum = Number.isInteger(enumNum) && enumNum > 0 ? enumNum : null;
    const pricingKey = cleanStr(v.pricingKey, 80).toLowerCase()
      || resolvePricingKey(label, { role, modelEnum })
      || modelKey(label)
      || key;
    out[key] = {
      label,
      pricingKey,
      role,
      modelEnum,
      ...t,
    };
  }
  return out;
}

function addGenToBucket(tokens, byModel, gen) {
  tokens.input += clampNum(gen.input);
  tokens.output += clampNum(gen.output);
  tokens.cacheRead += clampNum(gen.cacheRead);
  tokens.thinking = (tokens.thinking || 0) + clampNum(gen.thinking);
  tokens.requests += 1;
  const k = gen.bucketKey || gen.modelKey || 'unknown';
  const entry = byModel[k] || (byModel[k] = {
    label: gen.label || k,
    pricingKey: gen.pricingKey || gen.modelKey || k,
    role: gen.role || '',
    modelEnum: gen.modelEnum ?? null,
    input: 0,
    output: 0,
    cacheRead: 0,
    thinking: 0,
    requests: 0,
  });
  entry.input += clampNum(gen.input);
  entry.output += clampNum(gen.output);
  entry.cacheRead += clampNum(gen.cacheRead);
  entry.thinking = (entry.thinking || 0) + clampNum(gen.thinking);
  entry.requests += 1;
}

function foldPendingIntoConfirmed(bar) {
  const p = bar.pendingTokens;
  if (!p || (p.requests <= 0 && p.input + p.output + p.cacheRead <= 0)) return false;
  bar.confirmedTokens.input += p.input;
  bar.confirmedTokens.output += p.output;
  bar.confirmedTokens.cacheRead += p.cacheRead;
  bar.confirmedTokens.thinking = (bar.confirmedTokens.thinking || 0) + (p.thinking || 0);
  bar.confirmedTokens.requests += p.requests;
  for (const [k, v] of Object.entries(bar.pendingByModel || {})) {
    const dst = bar.confirmedByModel[k] || (bar.confirmedByModel[k] = {
      label: v.label || k,
      pricingKey: v.pricingKey || k,
      role: v.role || '',
      modelEnum: v.modelEnum ?? null,
      input: 0,
      output: 0,
      cacheRead: 0,
      thinking: 0,
      requests: 0,
    });
    dst.input += v.input;
    dst.output += v.output;
    dst.cacheRead += v.cacheRead;
    dst.thinking = (dst.thinking || 0) + (v.thinking || 0);
    dst.requests += v.requests;
  }
  bar.pendingTokens = emptyTokens();
  bar.pendingByModel = {};
  return true;
}

function sanitizeActiveBar(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const email = cleanStr(raw.email, 200).toLowerCase();
  if (!email || !EMAIL_RE.test(email)) return null;
  const gk = cleanStr(raw.groupKey, 80).toLowerCase() || groupKey(raw.groupName);
  const win = VALID_WINDOWS.has(raw.window) ? raw.window : '5h';
  const startRem = Number(raw.startRemaining);
  const lastRem = Number(raw.lastRemaining);
  if (!Number.isFinite(startRem) || !Number.isFinite(lastRem)) return null;
  const confEndRaw = raw.confirmedEndRemaining != null ? Number(raw.confirmedEndRemaining) : NaN;
  return {
    id: cleanStr(raw.id, 64) || `bar_${randomBytes(4).toString('hex')}`,
    email,
    planName: cleanStr(raw.planName, 60),
    groupKey: gk,
    groupName: cleanStr(raw.groupName, 80) || (gk === 'claude' ? 'Claude & GPT' : 'Gemini'),
    window: win,
    startedAt: Number.isFinite(Number(raw.startedAt)) ? Number(raw.startedAt) : 0,
    lastUpdatedAt: Number.isFinite(Number(raw.lastUpdatedAt)) ? Number(raw.lastUpdatedAt) : 0,
    startRemaining: Math.min(1, Math.max(0, startRem)),
    lastRemaining: Math.min(1, Math.max(0, lastRem)),
    confirmedEndRemaining: Number.isFinite(confEndRaw) ? Math.min(1, Math.max(0, confEndRaw)) : null,
    resetAtIso: typeof raw.resetAtIso === 'string' && Number.isFinite(Date.parse(raw.resetAtIso)) ? raw.resetAtIso : null,
    confirmedQuotaUsed: Math.min(10, Math.max(0, Number(raw.confirmedQuotaUsed) || 0)),
    refillObserved: Math.min(10, clampNum(raw.refillObserved)),
    confirmedAt: Number.isFinite(Number(raw.confirmedAt)) ? Number(raw.confirmedAt) : 0,
    confirmedTokens: sanitizeTokens(raw.confirmedTokens),
    confirmedByModel: sanitizeByModel(raw.confirmedByModel),
    pendingTokens: sanitizeTokens(raw.pendingTokens),
    pendingByModel: sanitizeByModel(raw.pendingByModel),
    exhaustedRecorded: Boolean(raw.exhaustedRecorded),
  };
}

function sanitizeRun(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = cleanStr(raw.id, 64);
  const email = cleanStr(raw.email, 200).toLowerCase();
  if (!id || !email || !EMAIL_RE.test(email)) return null;
  const gk = cleanStr(raw.groupKey, 80).toLowerCase() || groupKey(raw.groupName);
  const win = VALID_WINDOWS.has(raw.window) ? raw.window : '5h';
  const quotaUsed = Number(raw.quotaUsed);
  if (!Number.isFinite(quotaUsed) || quotaUsed <= 0) return null;
  return {
    id,
    email,
    planName: cleanStr(raw.planName, 60),
    groupKey: gk,
    groupName: cleanStr(raw.groupName, 80) || (gk === 'claude' ? 'Claude & GPT' : 'Gemini'),
    window: win,
    startedAt: Number.isFinite(Number(raw.startedAt)) ? Number(raw.startedAt) : 0,
    endedAt: Number.isFinite(Number(raw.endedAt)) ? Number(raw.endedAt) : 0,
    endReason: VALID_REASONS.has(raw.endReason) ? raw.endReason : 'reset',
    startRemaining: Math.min(1, Math.max(0, Number(raw.startRemaining) || 0)),
    endRemaining: Math.min(1, Math.max(0, Number(raw.endRemaining) || 0)),
    quotaUsed: Math.min(10, Math.max(0, quotaUsed)),
    refillObserved: Math.min(10, clampNum(raw.refillObserved)),
    resetAtIso: typeof raw.resetAtIso === 'string' && Number.isFinite(Date.parse(raw.resetAtIso)) ? raw.resetAtIso : null,
    tokens: sanitizeTokens(raw.tokens),
    byModel: sanitizeByModel(raw.byModel),
  };
}

function makeFreshBar({ email, planName, groupKey: gk, groupName, window, remaining, resetAtIso, now, pendingTokens = null, pendingByModel = null }) {
  const rem = Math.min(1, Math.max(0, Number(remaining) || 0));
  return {
    id: `run_${randomBytes(5).toString('hex')}`,
    email,
    planName: cleanStr(planName, 60),
    groupKey: gk,
    groupName: cleanStr(groupName, 80) || (gk === 'claude' ? 'Claude & GPT' : 'Gemini'),
    window,
    startedAt: now,
    lastUpdatedAt: now,
    startRemaining: rem,
    lastRemaining: rem,
    confirmedEndRemaining: null,
    resetAtIso: resetAtIso || null,
    confirmedQuotaUsed: 0,
    refillObserved: 0,
    confirmedAt: 0,
    confirmedTokens: emptyTokens(),
    confirmedByModel: {},
    pendingTokens: pendingTokens ? sanitizeTokens(pendingTokens) : emptyTokens(),
    pendingByModel: pendingByModel ? sanitizeByModel(pendingByModel) : {},
    exhaustedRecorded: false,
  };
}

function finalizeBarToRun(bar, endReason, nowMs) {
  if (!bar || bar.exhaustedRecorded) return null;
  if (bar.confirmedQuotaUsed < MIN_QUOTA_DELTA) return null;
  if ((bar.confirmedTokens?.requests || 0) <= 0) return null;
  const endedAt = bar.confirmedAt > 0 ? bar.confirmedAt : (bar.lastUpdatedAt || nowMs);
  const endRemaining = Number.isFinite(bar.confirmedEndRemaining)
    ? Math.max(0, Math.min(1, bar.confirmedEndRemaining))
    : Math.max(0, Math.min(1, bar.lastRemaining));
  return {
    id: bar.id || `run_${randomBytes(5).toString('hex')}`,
    email: bar.email,
    planName: bar.planName || '',
    groupKey: bar.groupKey,
    groupName: bar.groupName,
    window: bar.window,
    startedAt: bar.startedAt || endedAt,
    endedAt: Math.max(bar.startedAt || 0, endedAt),
    endReason,
    startRemaining: bar.startRemaining,
    endRemaining,
    quotaUsed: bar.confirmedQuotaUsed,
    refillObserved: clampNum(bar.refillObserved),
    resetAtIso: bar.resetAtIso || null,
    tokens: { ...bar.confirmedTokens },
    byModel: JSON.parse(JSON.stringify(bar.confirmedByModel || {})),
  };
}

function evaluateByModel(byModel, atMs, overrides) {
  const date = new Date(Number.isFinite(atMs) && atMs > 0 ? atMs : Date.now());
  let totalCostUsd = 0;
  let pricedRequests = 0;
  let unpricedRequests = 0;
  const unpricedModels = [];
  const models = [];
  for (const [mKey, data] of Object.entries(byModel || {})) {
    const role = data.role || '';
    const modelEnum = data.modelEnum ?? null;
    const pKey = data.pricingKey || resolvePricingKey(data.label || mKey, { role, modelEnum }) || mKey;
    const rate = rateFor(pKey, date, overrides, { role, modelEnum });
    const input = data.input || 0;
    const output = data.output || 0;
    const cacheRead = data.cacheRead || 0;
    const thinking = data.thinking || 0;
    const inputCostUsd = rate ? (input * rate.input) / 1e6 : null;
    const cacheCostUsd = rate ? (cacheRead * rate.cache) / 1e6 : null;
    const outputCostUsd = rate ? (output * rate.output) / 1e6 : null;
    const costUsd = rate
      ? estimateCostUsd({ model: pKey, role, modelEnum, input, output, cacheRead }, date, overrides)
      : null;
    if (costUsd != null && Number.isFinite(costUsd)) {
      totalCostUsd += costUsd;
      pricedRequests += data.requests || 0;
    } else {
      unpricedRequests += data.requests || 0;
      unpricedModels.push(data.label || mKey);
    }
    models.push({
      modelKey: mKey,
      pricingKey: pKey,
      label: data.label || mKey,
      role,
      modelEnum,
      input,
      output,
      cacheRead,
      thinking,
      requests: data.requests || 0,
      rate: rate || null,
      inputCostUsd,
      cacheCostUsd,
      outputCostUsd,
      costUsd,
      priced: costUsd != null,
    });
  }
  models.sort((a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1) || b.requests - a.requests);
  return { totalCostUsd, pricedRequests, unpricedRequests, unpricedModels, models };
}

function decorateRun(run, overrides) {
  const ev = evaluateByModel(run.byModel, run.endedAt, overrides);
  const costUsd = ev.totalCostUsd;
  const estimatedFullBarUsd = run.quotaUsed > 0 ? costUsd / run.quotaUsed : null;
  return {
    ...run,
    costUsd,
    estimatedFullBarUsd,
    pricedRequests: ev.pricedRequests,
    unpricedRequests: ev.unpricedRequests,
    unpricedModels: ev.unpricedModels,
    models: ev.models,
  };
}

function decorateActiveBar(bar, overrides, nowMs) {
  const atMs = bar.lastUpdatedAt || nowMs;
  const confEv = evaluateByModel(bar.confirmedByModel, atMs, overrides);
  const pendEv = evaluateByModel(bar.pendingByModel, atMs, overrides);
  const confirmedCostUsd = confEv.totalCostUsd;
  const pendingCostUsd = pendEv.totalCostUsd;
  const liveEstimatedFullBarUsd = bar.confirmedQuotaUsed >= MIN_QUOTA_DELTA
    ? confirmedCostUsd / bar.confirmedQuotaUsed
    : null;
  return {
    ...bar,
    confirmedCostUsd,
    pendingCostUsd,
    liveEstimatedFullBarUsd,
    confirmedModels: confEv.models,
    pendingModels: pendEv.models,
    unpricedRequests: confEv.unpricedRequests + pendEv.unpricedRequests,
    canFinalize: !bar.exhaustedRecorded && bar.confirmedQuotaUsed >= MIN_QUOTA_DELTA && (bar.confirmedTokens?.requests || 0) > 0,
  };
}

function aggregateBucketSummaries(decoratedRuns, decoratedLiveBars) {
  const map = new Map();
  const ensure = (gk, groupName, win) => {
    const key = `${gk}::${win}`;
    let entry = map.get(key);
    if (!entry) {
      entry = {
        groupKey: gk,
        groupName: groupName || (gk === 'claude' ? 'Claude & GPT' : 'Gemini'),
        window: win,
        runCount: 0,
        fullRunCount: 0,
        partialRunCount: 0,
        totalQuotaUsed: 0,
        totalCostUsd: 0,
        weightedAvgFullBarUsd: null,
        simpleAvgFullBarUsd: null,
        minFullBarUsd: null,
        maxFullBarUsd: null,
        totalTokens: { input: 0, output: 0, cacheRead: 0, thinking: 0, requests: 0, unpricedRequests: 0 },
        models: [],
        live: null,
        _ests: [],
        _models: new Map(),
      };
      map.set(key, entry);
    }
    return entry;
  };

  for (const r of decoratedRuns) {
    const entry = ensure(r.groupKey, r.groupName, r.window);
    entry.runCount += 1;
    if (r.quotaUsed >= 0.85) entry.fullRunCount += 1;
    else entry.partialRunCount += 1;
    entry.totalQuotaUsed += r.quotaUsed;
    entry.totalCostUsd += r.costUsd;
    entry.totalTokens.input += r.tokens.input;
    entry.totalTokens.output += r.tokens.output;
    entry.totalTokens.cacheRead += r.tokens.cacheRead;
    entry.totalTokens.thinking += r.tokens.thinking || 0;
    entry.totalTokens.requests += r.tokens.requests;
    entry.totalTokens.unpricedRequests += r.unpricedRequests;
    if (r.estimatedFullBarUsd != null && Number.isFinite(r.estimatedFullBarUsd)) {
      entry._ests.push(r.estimatedFullBarUsd);
    }
    for (const m of r.models || []) {
      const mKey = m.modelKey || m.label || 'unknown';
      const agg = entry._models.get(mKey) || {
        modelKey: mKey,
        pricingKey: m.pricingKey || mKey,
        label: m.label || mKey,
        role: m.role || '',
        modelEnum: m.modelEnum ?? null,
        input: 0,
        output: 0,
        cacheRead: 0,
        thinking: 0,
        requests: 0,
        rate: m.rate || null,
        inputCostUsd: 0,
        cacheCostUsd: 0,
        outputCostUsd: 0,
        costUsd: 0,
        priced: Boolean(m.priced),
      };
      agg.input += m.input || 0;
      agg.output += m.output || 0;
      agg.cacheRead += m.cacheRead || 0;
      agg.thinking += m.thinking || 0;
      agg.requests += m.requests || 0;
      if (m.priced && m.costUsd != null) {
        agg.costUsd = (agg.costUsd ?? 0) + m.costUsd;
        agg.inputCostUsd = (agg.inputCostUsd ?? 0) + (m.inputCostUsd || 0);
        agg.cacheCostUsd = (agg.cacheCostUsd ?? 0) + (m.cacheCostUsd || 0);
        agg.outputCostUsd = (agg.outputCostUsd ?? 0) + (m.outputCostUsd || 0);
        agg.priced = true;
        if (m.rate) agg.rate = m.rate;
      } else if (!agg.priced) {
        agg.costUsd = null;
        agg.inputCostUsd = null;
        agg.cacheCostUsd = null;
        agg.outputCostUsd = null;
      }
      entry._models.set(mKey, agg);
    }
  }

  for (const lb of decoratedLiveBars) {
    const entry = ensure(lb.groupKey, lb.groupName, lb.window);
    entry.live = lb;
  }

  const out = [];
  for (const entry of map.values()) {
    entry.weightedAvgFullBarUsd = entry.totalQuotaUsed > 0 ? entry.totalCostUsd / entry.totalQuotaUsed : null;
    if (entry._ests.length) {
      let sum = 0;
      let min = Infinity;
      let max = -Infinity;
      for (const v of entry._ests) {
        sum += v;
        if (v < min) min = v;
        if (v > max) max = v;
      }
      entry.simpleAvgFullBarUsd = sum / entry._ests.length;
      entry.minFullBarUsd = min;
      entry.maxFullBarUsd = max;
    }
    entry.models = [...entry._models.values()].sort((a, b) => (b.costUsd ?? -1) - (a.costUsd ?? -1) || b.requests - a.requests);
    delete entry._ests;
    delete entry._models;
    out.push(entry);
  }

  const groupOrder = (gk) => (gk === 'gemini' ? 0 : gk === 'claude' ? 1 : 2);
  const winOrder = (w) => (w === '5h' ? 0 : 1);
  out.sort((a, b) => groupOrder(a.groupKey) - groupOrder(b.groupKey) || winOrder(a.window) - winOrder(b.window));
  return out;
}

export function createQuotaMeterStore({ dataDir, appData = '', deps = {} } = {}) {
  const filePath = path.join(dataDir, 'quota-meter.json');
  const readDb = deps.readDatabase ?? readDatabase;
  const readdirSync = deps.readdirSync ?? fs.readdirSync;
  const statSync = deps.statSync ?? fs.statSync;
  const nowFn = deps.now ?? Date.now;

  // In-memory incremental scanner state
  let seeded = false;
  const fileStamps = new Map();
  const countedKeys = new Set();

  function emptyState() {
    return {
      version: 2,
      pricingOverrides: {},
      activeAccount: '',
      activeAccountSince: 0,
      countedKeys: [],
      hasPersistedKeys: true,
      activeBars: {},
      runs: [],
    };
  }

  function sanitizeCountedKeys(raw) {
    if (!Array.isArray(raw)) return [];
    const seen = new Set();
    for (const item of raw) {
      const k = cleanStr(item, 200);
      if (!k) continue;
      if (seen.has(k)) seen.delete(k);
      seen.add(k);
    }
    const arr = [...seen];
    return arr.length > MAX_COUNTED_KEYS ? arr.slice(-MAX_COUNTED_KEYS) : arr;
  }

  function readState() {
    if (!fs.existsSync(filePath)) return emptyState();
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      try { fs.renameSync(filePath, `${filePath}.corrupt-${nowFn()}`); } catch { /* ignore */ }
      return emptyState();
    }
    try {
      const state = emptyState();
      state.pricingOverrides = sanitizePricingOverrides(parsed?.pricingOverrides);
      const act = cleanStr(parsed?.activeAccount, 200).toLowerCase();
      state.activeAccount = act && EMAIL_RE.test(act) ? act : '';
      state.activeAccountSince = Number.isFinite(Number(parsed?.activeAccountSince)) ? Number(parsed.activeAccountSince) : 0;
      state.hasPersistedKeys = Array.isArray(parsed?.countedKeys);
      state.countedKeys = state.hasPersistedKeys ? sanitizeCountedKeys(parsed.countedKeys) : [];
      if (parsed?.activeBars && typeof parsed.activeBars === 'object' && !Array.isArray(parsed.activeBars)) {
        for (const [k, v] of Object.entries(parsed.activeBars)) {
          const clean = sanitizeActiveBar(v);
          if (clean) state.activeBars[k] = clean;
        }
      }
      if (Array.isArray(parsed?.runs)) {
        const seen = new Set();
        for (const r of parsed.runs) {
          const clean = sanitizeRun(r);
          if (!clean || seen.has(clean.id)) continue;
          seen.add(clean.id);
          state.runs.push(clean);
          if (state.runs.length >= MAX_RUNS) break;
        }
      }
      return state;
    } catch {
      return emptyState();
    }
  }

  function writeState(state) {
    fs.mkdirSync(dataDir, { recursive: true });
    const payload = {
      version: 2,
      pricingOverrides: sanitizePricingOverrides(state.pricingOverrides),
      activeAccount: state.activeAccount || '',
      activeAccountSince: state.activeAccountSince || 0,
      countedKeys: sanitizeCountedKeys(state.countedKeys),
      activeBars: state.activeBars || {},
      runs: (state.runs || []).slice(0, MAX_RUNS),
    };
    const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
  }

  function markCounted(key) {
    if (countedKeys.has(key)) return false;
    if (countedKeys.size >= MAX_COUNTED_KEYS) {
      let drop = Math.floor(MAX_COUNTED_KEYS / 4);
      for (const old of countedKeys) {
        countedKeys.delete(old);
        if (--drop <= 0) break;
      }
    }
    countedKeys.add(key);
    return true;
  }

  function stampInfo(convDir, name) {
    const dbPath = path.join(convDir, name);
    const walPath = `${dbPath}-wal`;
    let dbMtime = 0, dbSize = 0, walMtime = 0, walSize = 0;
    try { const s = statSync(dbPath); dbMtime = s.mtimeMs || 0; dbSize = s.size || 0; } catch { return { stamp: '', maxMtime: 0 }; }
    try { const s = statSync(walPath); walMtime = s.mtimeMs || 0; walSize = s.size || 0; } catch { /* no wal */ }
    return { stamp: `${dbMtime}:${dbSize}|${walMtime}:${walSize}`, maxMtime: Math.max(dbMtime, walMtime) };
  }

  function genDedupKeys(convId, g, idx) {
    const local = Number.isInteger(g?.genIdx) ? `${convId}:g:${g.genIdx}` : `${convId}:idx:${idx}`;
    const reqId = cleanStr(g?.requestId, 160);
    return reqId ? [local, `req:${reqId}`] : [local];
  }

  function cpDedupKeys(convId, cp) {
    const local = `${convId}:cp:${cp.stepIndex}`;
    const reqId = cleanStr(cp?.requestId, 160);
    return reqId ? [local, `req:${reqId}`] : [local];
  }

  function listDbNames() {
    if (!appData) return [];
    const convDir = path.join(appData, 'conversations');
    try {
      return readdirSync(convDir).filter((n) => DB_FILE_RE.test(n));
    } catch {
      return [];
    }
  }

  function seedWatermarks(nowMs, { floorMs = nowMs - RECENT_SEED_WINDOW_MS } = {}) {
    seeded = true;
    fileStamps.clear();
    if (!appData) return;
    const convDir = path.join(appData, 'conversations');
    const names = listDbNames();
    for (const name of names) {
      const convId = name.slice(0, -3);
      const { stamp, maxMtime } = stampInfo(convDir, name);
      if (!stamp) continue;
      fileStamps.set(convId, stamp);
      if (maxMtime >= floorMs) {
        try {
          const data = readDb(appData, convId, { force: true, cache: false });
          if (data && Array.isArray(data.generations)) {
            data.generations.forEach((g, idx) => {
              const sum = clampNum(g?.usage?.input) + clampNum(g?.usage?.output) + clampNum(g?.usage?.cacheRead);
              if (sum <= 0) return;
              const ts = Number.isFinite(g?.finishedAtMs) ? g.finishedAtMs
                : (Number.isFinite(g?.startedAtMs) ? g.startedAtMs : null);
              if (ts !== null && floorMs > 0 && ts < floorMs - 5000) return;
              for (const k of genDedupKeys(convId, g, idx)) markCounted(k);
            });
          }
          if (data && Array.isArray(data.checkpointRequests)) {
            data.checkpointRequests.forEach((cp) => {
              const sum = clampNum(cp?.usage?.input) + clampNum(cp?.usage?.output) + clampNum(cp?.usage?.cacheRead);
              if (sum <= 0) return;
              const ts = Number.isFinite(cp?.finishedAtMs) ? cp.finishedAtMs
                : (Number.isFinite(cp?.startedAtMs) ? cp.startedAtMs : null);
              if (ts !== null && floorMs > 0 && ts < floorMs - 5000) return;
              for (const k of cpDedupKeys(convId, cp)) markCounted(k);
            });
          }
        } catch { /* ignore unreadable db */ }
      }
    }
  }

  function hydrateFromPersisted(persistedKeys, activeSinceMs, nowMs) {
    seeded = true;
    fileStamps.clear();
    countedKeys.clear();
    for (const k of persistedKeys || []) markCounted(k);
    if (!appData) return;
    const convDir = path.join(appData, 'conversations');
    const cutoff = (activeSinceMs > 0 ? activeSinceMs : nowMs) - 60_000;
    for (const name of listDbNames()) {
      const convId = name.slice(0, -3);
      const { stamp, maxMtime } = stampInfo(convDir, name);
      if (!stamp) continue;
      // Pre-stamp DBs untouched since before this account session so we never read them unnecessarily.
      // Active-session DBs remain unstamped so the first scan dedups against persisted countedKeys
      // and catches any generations written during a brief sidecar restart.
      if (maxMtime < cutoff) fileStamps.set(convId, stamp);
    }
  }

  function collectNewGenerations(nowMs, floorMs) {
    if (!appData) return { items: [], keysAdded: false };
    if (!seeded) {
      seedWatermarks(nowMs);
      return { items: [], keysAdded: countedKeys.size > 0 };
    }
    const convDir = path.join(appData, 'conversations');
    const names = listDbNames();
    const out = [];
    let keysAdded = false;

    const ingestRecord = (keys, rec, fallbackRole = '') => {
      const input = clampNum(rec?.usage?.input);
      const output = clampNum(rec?.usage?.output);
      const cacheRead = clampNum(rec?.usage?.cacheRead);
      const thinking = clampNum(rec?.usage?.thinking);
      // Skip 0-token in-flight rows BEFORE marking counted so they are counted once usage arrives.
      if (input + output + cacheRead <= 0) return;
      if (keys.some((k) => countedKeys.has(k))) return;
      for (const k of keys) {
        if (markCounted(k)) keysAdded = true;
      }
      const ts = Number.isFinite(rec?.finishedAtMs) ? rec.finishedAtMs
        : (Number.isFinite(rec?.startedAtMs) ? rec.startedAtMs : null);
      if (ts !== null && floorMs > 0 && ts < floorMs - 5000) return;
      const rawLabel = cleanStr(rec?.model, 100) || 'unknown';
      const role = cleanStr(rec?.role, 32) || fallbackRole;
      const enumNum = Number(rec?.modelEnum);
      const modelEnum = Number.isInteger(enumNum) && enumNum > 0 ? enumNum : null;
      const label = variantDisplayLabel(rawLabel, role, modelEnum);
      const bucketKey = variantBucketKey(rawLabel, role, modelEnum);
      const pKey = resolvePricingKey(rawLabel, { role, modelEnum }) || modelKey(rawLabel) || bucketKey;
      out.push({
        model: rawLabel,
        label,
        bucketKey,
        pricingKey: pKey,
        modelKey: pKey,
        role,
        modelEnum,
        groupKey: modelQuotaGroup(rawLabel || pKey),
        input,
        output,
        cacheRead,
        thinking,
        ts: ts ?? nowMs,
      });
    };

    for (const name of names) {
      const convId = name.slice(0, -3);
      const { stamp } = stampInfo(convDir, name);
      if (!stamp) continue;
      if (fileStamps.get(convId) === stamp) continue;
      fileStamps.set(convId, stamp);
      let data = null;
      try {
        data = readDb(appData, convId, { force: true, cache: false });
      } catch { data = null; }
      if (!data) continue;
      if (Array.isArray(data.generations)) {
        data.generations.forEach((g, idx) => ingestRecord(genDedupKeys(convId, g, idx), g, ''));
      }
      if (Array.isArray(data.checkpointRequests)) {
        data.checkpointRequests.forEach((cp) => ingestRecord(cpDedupKeys(convId, cp), cp, 'compaction'));
      }
    }
    return { items: out, keysAdded };
  }

  function buildPricingView(state, nowMs) {
    const defaults = defaultPricingTable(new Date(nowMs));
    const defaultKeys = new Set(defaults.map((d) => d.model));
    const discoveredMap = new Map();
    const scanByModel = (byModel) => {
      for (const [k, v] of Object.entries(byModel || {})) {
        const pKey = cleanStr(v?.pricingKey, 80).toLowerCase()
          || resolvePricingKey(v?.label || k, { role: v?.role, modelEnum: v?.modelEnum })
          || k;
        if (!pKey || defaultKeys.has(pKey)) continue;
        // Skip alias keys whose rate is already covered by defaults unless overridden
        if (rateFor(pKey, new Date(nowMs), null, { role: v?.role, modelEnum: v?.modelEnum }) && !state.pricingOverrides[pKey]) continue;
        if (!discoveredMap.has(pKey)) {
          discoveredMap.set(pKey, { model: pKey, label: v?.label || pKey, group: modelQuotaGroup(v?.label || pKey) });
        }
      }
    };
    for (const r of state.runs) scanByModel(r.byModel);
    for (const b of Object.values(state.activeBars)) {
      scanByModel(b.confirmedByModel);
      scanByModel(b.pendingByModel);
    }
    for (const k of Object.keys(state.pricingOverrides)) {
      if (!defaultKeys.has(k) && !discoveredMap.has(k)) {
        discoveredMap.set(k, { model: k, label: k, group: modelQuotaGroup(k) });
      }
    }
    return {
      defaults,
      overrides: { ...state.pricingOverrides },
      discoveredModels: [...discoveredMap.values()],
    };
  }

  function sync({ signedIn, email = '', planName = '', groups = null, now } = {}) {
    const ts = Number.isFinite(Number(now)) ? Number(now) : nowFn();
    const state = readState();
    let changed = false;
    let finalizedCount = 0;

    const normEmail = cleanStr(email, 200).toLowerCase();
    const validEmail = normEmail && EMAIL_RE.test(normEmail) ? normEmail : '';
    const cleanPlan = cleanStr(planName, 60);

    const finalizeAccountBars = (targetEmail, reason) => {
      for (const [barKey, bar] of Object.entries(state.activeBars)) {
        if (bar.email !== targetEmail) continue;
        const run = finalizeBarToRun(bar, reason, ts);
        if (run) {
          state.runs.unshift(run);
          finalizedCount++;
        }
        delete state.activeBars[barKey];
        changed = true;
      }
    };

    // 1. Account switch or sign-out
    if (signedIn === false) {
      if (state.activeAccount) {
        finalizeAccountBars(state.activeAccount, 'sign_out');
        state.activeAccount = '';
        state.activeAccountSince = ts;
        state.countedKeys = [];
        changed = true;
      }
      countedKeys.clear();
      seedWatermarks(ts);
      if (changed) writeState(state);
      return { ok: true, finalizedCount };
    }

    if (!validEmail) {
      return { ok: false, code: 'invalid-email', error: 'Email tài khoản không hợp lệ.' };
    }

    if (state.activeAccount && state.activeAccount !== validEmail) {
      finalizeAccountBars(state.activeAccount, 'account_switch');
      state.activeAccount = validEmail;
      state.activeAccountSince = ts;
      countedKeys.clear();
      seedWatermarks(ts);
      state.countedKeys = [...countedKeys];
      changed = true;
    } else if (!state.activeAccount) {
      state.activeAccount = validEmail;
      state.activeAccountSince = ts;
      countedKeys.clear();
      seedWatermarks(ts);
      state.countedKeys = [...countedKeys];
      changed = true;
    } else if (!seeded) {
      // Process restarted while same account stayed active
      if (state.hasPersistedKeys) {
        hydrateFromPersisted(state.countedKeys, state.activeAccountSince, ts);
      } else {
        // One-time upgrade from v1 quota-meter.json (no persisted countedKeys):
        // seed all DBs modified since activeAccountSince so they cannot be double-counted.
        countedKeys.clear();
        const v1Floor = state.activeAccountSince > 0
          ? Math.min(ts - RECENT_SEED_WINDOW_MS, state.activeAccountSince - 60_000)
          : ts - RECENT_SEED_WINDOW_MS;
        seedWatermarks(ts, { floorMs: v1Floor });
        state.countedKeys = [...countedKeys];
        changed = true;
      }
    }

    const cleanGroups = sanitizeQuotaGroups(groups);
    if (!cleanGroups.length) {
      if (changed) writeState(state);
      return { ok: true, finalizedCount };
    }

    // Phase A: Detect resets & ensure active bars exist before attributing newly scanned tokens
    for (const g of cleanGroups) {
      const gk = groupKey(g.name);
      for (const b of g.buckets || []) {
        const barKey = `${validEmail}::${gk}::${b.window}`;
        const bar = state.activeBars[barKey];
        if (bar) {
          const prevResetMs = bar.resetAtIso ? Date.parse(bar.resetAtIso) : NaN;
          const nextResetMs = b.resetAtIso ? Date.parse(b.resetAtIso) : NaN;
          const sameResetCycle = Number.isFinite(prevResetMs)
            && Number.isFinite(nextResetMs)
            && Math.abs(nextResetMs - prevResetMs) <= RESET_TIME_SHIFT_MS;
          const cycleShifted = Number.isFinite(prevResetMs)
            && Number.isFinite(nextResetMs)
            && (nextResetMs - prevResetMs > RESET_TIME_SHIFT_MS);
          const resetClearedToFull = Number.isFinite(prevResetMs)
            && !Number.isFinite(nextResetMs)
            && b.remaining > bar.lastRemaining + RESET_JUMP_THRESHOLD;
          const passedReset = Number.isFinite(prevResetMs)
            && ts >= prevResetMs + 60_000
            && b.remaining >= bar.lastRemaining - 0.001;
          const jumpedUp = sameResetCycle
            ? (b.remaining > bar.lastRemaining + BIG_RESET_JUMP_THRESHOLD)
            : (b.remaining > bar.lastRemaining + RESET_JUMP_THRESHOLD);
          if (jumpedUp || resetClearedToFull || cycleShifted || passedReset) {
            const run = finalizeBarToRun(bar, 'reset', ts);
            if (run) {
              state.runs.unshift(run);
              finalizedCount++;
            }
            state.activeBars[barKey] = makeFreshBar({
              email: validEmail,
              planName: cleanPlan || bar.planName,
              groupKey: gk,
              groupName: g.name,
              window: b.window,
              remaining: b.remaining,
              resetAtIso: b.resetAtIso,
              now: ts,
            });
            changed = true;
          }
        } else {
          state.activeBars[barKey] = makeFreshBar({
            email: validEmail,
            planName: cleanPlan,
            groupKey: gk,
            groupName: g.name,
            window: b.window,
            remaining: b.remaining,
            resetAtIso: b.resetAtIso,
            now: ts,
          });
          changed = true;
        }
      }
    }

    // Phase B: Collect new generations & checkpoints since last scan & attribute to matching active bars
    const { items: newGens, keysAdded } = collectNewGenerations(ts, state.activeAccountSince);
    if (keysAdded) {
      state.countedKeys = [...countedKeys];
      changed = true;
    }
    if (newGens.length) {
      const accountBars = Object.values(state.activeBars).filter((b) => b.email === validEmail && !b.exhaustedRecorded);
      for (const gen of newGens) {
        for (const bar of accountBars) {
          if (bar.groupKey !== gen.groupKey) continue;
          if (bar.startedAt > 0 && gen.ts < bar.startedAt - WAL_GRACE_MS) continue;
          if (bar.confirmedAt > 0 && gen.ts <= bar.confirmedAt + WAL_GRACE_MS && bar.confirmedQuotaUsed >= MIN_QUOTA_DELTA) {
            addGenToBucket(bar.confirmedTokens, bar.confirmedByModel, gen);
          } else {
            addGenToBucket(bar.pendingTokens, bar.pendingByModel, gen);
          }
          bar.lastUpdatedAt = ts;
          changed = true;
        }
      }
    }

    // Phase C: Align quota drop -> confirmed checkpoint, track rolling refill & check exhaustion
    for (const g of cleanGroups) {
      const gk = groupKey(g.name);
      for (const b of g.buckets || []) {
        const barKey = `${validEmail}::${gk}::${b.window}`;
        const bar = state.activeBars[barKey];
        if (!bar) continue;
        if (cleanPlan && bar.planName !== cleanPlan) { bar.planName = cleanPlan; changed = true; }
        if (b.resetAtIso && bar.resetAtIso !== b.resetAtIso) { bar.resetAtIso = b.resetAtIso; changed = true; }

        if (b.remaining < bar.lastRemaining - 1e-6) {
          const drop = bar.lastRemaining - b.remaining;
          bar.lastRemaining = b.remaining;
          bar.confirmedEndRemaining = b.remaining;
          foldPendingIntoConfirmed(bar);
          bar.confirmedQuotaUsed = Math.min(10, bar.confirmedQuotaUsed + drop);
          bar.confirmedAt = ts;
          bar.lastUpdatedAt = ts;
          changed = true;
        } else if (b.remaining > bar.lastRemaining + MIN_REFILL_DRIFT) {
          const refill = b.remaining - bar.lastRemaining;
          bar.refillObserved = Math.min(10, (bar.refillObserved || 0) + refill);
          bar.lastRemaining = b.remaining;
          bar.lastUpdatedAt = ts;
          changed = true;
        }

        if (!bar.exhaustedRecorded && b.remaining <= EXHAUSTED_THRESHOLD && bar.confirmedQuotaUsed >= MIN_QUOTA_DELTA && bar.confirmedTokens.requests > 0) {
          const run = finalizeBarToRun(bar, 'exhausted', ts);
          if (run) {
            state.runs.unshift(run);
            finalizedCount++;
          }
          bar.exhaustedRecorded = true;
          bar.lastUpdatedAt = ts;
          changed = true;
        }
      }
    }

    if (changed) writeState(state);
    return { ok: true, finalizedCount };
  }

  function buildAccountData(state, email, nowMs) {
    const norm = cleanStr(email, 200).toLowerCase();
    const runs = state.runs.filter((r) => r.email === norm).map((r) => decorateRun(r, state.pricingOverrides));
    const liveBars = Object.values(state.activeBars)
      .filter((b) => b.email === norm)
      .map((b) => decorateActiveBar(b, state.pricingOverrides, nowMs));
    liveBars.sort((a, b) => {
      const go = (k) => (k === 'gemini' ? 0 : k === 'claude' ? 1 : 2);
      const wo = (w) => (w === '5h' ? 0 : 1);
      return go(a.groupKey) - go(b.groupKey) || wo(a.window) - wo(b.window);
    });
    const summaries = aggregateBucketSummaries(runs, liveBars);
    const planName = liveBars.find((b) => b.planName)?.planName || runs.find((r) => r.planName)?.planName || '';
    const totalCostUsd = runs.reduce((s, r) => s + r.costUsd, 0);
    const lastActivityAt = Math.max(
      0,
      ...liveBars.map((b) => b.lastUpdatedAt || b.startedAt || 0),
      ...runs.map((r) => r.endedAt || 0),
    );
    return {
      email: norm,
      isActive: state.activeAccount === norm,
      planName,
      runCount: runs.length,
      totalCostUsd,
      lastActivityAt,
      liveBars,
      summaries,
      runs,
    };
  }

  function summary(nowMs = nowFn()) {
    const state = readState();
    const emails = new Set();
    if (state.activeAccount) emails.add(state.activeAccount);
    for (const b of Object.values(state.activeBars)) emails.add(b.email);
    for (const r of state.runs) emails.add(r.email);

    const accounts = [...emails].map((em) => {
      const data = buildAccountData(state, em, nowMs);
      return {
        email: data.email,
        isActive: data.isActive,
        planName: data.planName,
        runCount: data.runCount,
        totalCostUsd: data.totalCostUsd,
        lastActivityAt: data.lastActivityAt,
        liveBars: data.liveBars,
        summaries: data.summaries,
      };
    });
    accounts.sort((a, b) => Number(b.isActive) - Number(a.isActive) || b.lastActivityAt - a.lastActivityAt || a.email.localeCompare(b.email));

    return {
      ok: true,
      activeAccount: state.activeAccount || null,
      accounts,
      pricing: buildPricingView(state, nowMs),
    };
  }

  function accountDetail(email, nowMs = nowFn()) {
    const norm = cleanStr(email, 200).toLowerCase();
    if (!norm || !EMAIL_RE.test(norm)) {
      return { ok: false, code: 'invalid-email', error: 'Email tài khoản không hợp lệ.' };
    }
    const state = readState();
    const data = buildAccountData(state, norm, nowMs);
    return {
      ok: true,
      ...data,
      pricing: buildPricingView(state, nowMs),
    };
  }

  function finalizeNow({ email = '', groupKey: rawGk = '', window: rawWin = '', now } = {}) {
    const ts = Number.isFinite(Number(now)) ? Number(now) : nowFn();
    const state = readState();
    const targetEmail = cleanStr(email, 200).toLowerCase() || state.activeAccount;
    const filterGk = rawGk ? groupKey(rawGk) : '';
    const filterWin = VALID_WINDOWS.has(rawWin) ? rawWin : '';
    let finalizedCount = 0;
    const finalizedIds = [];

    for (const [barKey, bar] of Object.entries(state.activeBars)) {
      if (targetEmail && bar.email !== targetEmail) continue;
      if (filterGk && bar.groupKey !== filterGk) continue;
      if (filterWin && bar.window !== filterWin) continue;
      const run = finalizeBarToRun(bar, 'manual', ts);
      if (!run) continue;
      state.runs.unshift(run);
      finalizedIds.push(run.id);
      finalizedCount++;
      // Continue tracking seamlessly from current remaining, preserving unconfirmed pending tokens
      state.activeBars[barKey] = makeFreshBar({
        email: bar.email,
        planName: bar.planName,
        groupKey: bar.groupKey,
        groupName: bar.groupName,
        window: bar.window,
        remaining: bar.lastRemaining,
        resetAtIso: bar.resetAtIso,
        now: ts,
        pendingTokens: bar.pendingTokens,
        pendingByModel: bar.pendingByModel,
      });
    }

    if (finalizedCount > 0) writeState(state);
    return { ok: true, finalizedCount, finalizedIds };
  }

  function deleteRun(runId) {
    const id = cleanStr(runId, 64);
    if (!id) return { ok: false, code: 'invalid-id', error: 'Thiếu mã lượt đo.' };
    const state = readState();
    const next = state.runs.filter((r) => r.id !== id);
    if (next.length === state.runs.length) return { ok: true, removed: false };
    state.runs = next;
    writeState(state);
    return { ok: true, removed: true };
  }

  function clearAccount(email) {
    const norm = cleanStr(email, 200).toLowerCase();
    if (!norm || !EMAIL_RE.test(norm)) return { ok: false, code: 'invalid-email', error: 'Email tài khoản không hợp lệ.' };
    const state = readState();
    const prevRuns = state.runs.length;
    state.runs = state.runs.filter((r) => r.email !== norm);
    let removedBars = 0;
    for (const [k, b] of Object.entries(state.activeBars)) {
      if (b.email === norm) {
        delete state.activeBars[k];
        removedBars++;
      }
    }
    const removedRuns = prevRuns - state.runs.length;
    if (removedRuns > 0 || removedBars > 0) writeState(state);
    return { ok: true, removedRuns, removedBars };
  }

  function setPricing({ overrides = null, resetDefaults = false } = {}, nowMs = nowFn()) {
    const state = readState();
    if (resetDefaults === true) {
      state.pricingOverrides = {};
    } else if (overrides && typeof overrides === 'object' && !Array.isArray(overrides)) {
      const next = { ...state.pricingOverrides };
      for (const [rawKey, val] of Object.entries(overrides)) {
        const key = modelKey(rawKey);
        if (!key) continue;
        if (val === null) {
          delete next[key];
        } else {
          const clean = sanitizePricingOverrides({ [key]: val });
          if (clean[key]) next[key] = clean[key];
        }
      }
      state.pricingOverrides = sanitizePricingOverrides(next);
    } else {
      return { ok: false, code: 'invalid-pricing', error: 'Bảng giá không hợp lệ.' };
    }
    writeState(state);
    return {
      ok: true,
      pricing: buildPricingView(state, nowMs),
      summary: summary(nowMs),
    };
  }

  return {
    filePath,
    sync,
    summary,
    accountDetail,
    finalizeNow,
    deleteRun,
    clearAccount,
    setPricing,
  };
}

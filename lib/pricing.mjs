// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/pricing.mjs. Static USD table, no network.
// Official Standard API prices, USD per million tokens. Output includes thinking.
const baseline = [
  { model: 'gemini-4-carbon', group: 'gemini', input: 2, cache: .1, output: 10, until: '2026-12-01', next: { input: 4, cache: .2, output: 20 } },
  { model: 'gemini-4-argon', group: 'gemini', input: 2, cache: .1, output: 10, until: '2026-12-01', next: { input: 4, cache: .2, output: 20 } },
  { model: 'gemini-4-neon', group: 'gemini', input: 3, cache: .15, output: 15 },
  { model: 'gemini-4-hydrogen', group: 'gemini', input: 1.5, cache: .075, output: 7.5 },
  { model: 'gemini-3.8-flash', group: 'gemini', input: 0.5, cache: 0.05, output: 3 },
  { model: 'gemini-3.7-flash', group: 'gemini', input: 0.5, cache: 0.05, output: 3 },
  { model: 'gemini-3.6-flash', group: 'gemini', input: 0.3, cache: 0.03, output: 2.5 },
  { model: 'gemini-3.5-flash-lite', group: 'gemini', input: 0.1, cache: 0.01, output: 0.4 },
  { model: 'gemini-3.5-flash', group: 'gemini', input: 0.3, cache: 0.03, output: 2.5 },
  { model: 'gemini-3.1-pro', group: 'gemini', input: 2, cache: 0.2, output: 12 },
];
const partnerBaseline = [
  { model: 'claude-opus-5-5', group: 'claude', input: 4, output: 20, cache: .2 },
  { model: 'claude-sonnet-5-5', group: 'claude', input: 2, output: 10, cache: .1 },
  { model: 'claude-opus-4-6', group: 'claude', input: 5, output: 25, cache: 0.5 },
  { model: 'claude-sonnet-4-6', group: 'claude', input: 3, output: 15, cache: 0.3 },
  { model: 'gpt-oss-120b', group: 'claude', input: 0.15, output: 0.6, cache: 0.04 },
];
const ALIASES = new Map([
  ['orchestrator-neon', 'gemini-4-neon'],
  ['orchestrator-carbon', 'gemini-4-carbon'],
  ['orchestrator-argon', 'gemini-4-argon'],
  ['orchestrator-hydrogen', 'gemini-4-hydrogen'],
]);
const RATES = [...baseline, ...partnerBaseline];
const OVERRIDE_KEY_RE = /^[a-z0-9][a-z0-9._-]{0,79}$/;
const MAX_OVERRIDES = 100;
const MAX_RATE_USD = 10000;

export function modelKey(label) {
  let raw = String(label || '').toLowerCase().trim();
  if (!raw) return '';
  raw = raw.replace(/^orchestrator\s*\(([^)]+)\)/, (_, inner) => `orchestrator-${inner.trim()}`);
  return raw.replace(/\([^)]*\)/g, '').trim().replace(/\s+/g, '-')
    .replace(/(claude-(?:opus|sonnet|haiku)-\d+)\.(\d+)/, '$1-$2');
}

export function resolvePricingKey(model, { role = '', modelEnum = null } = {}) {
  if (Number(modelEnum) === 1669) return 'gemini-4-hydrogen';
  const raw = String(model || '').trim();
  if (!raw) return '';
  if (/orchestrator/i.test(raw)) {
    if (role === 'execution' && /^orchestrator\b/i.test(raw)) return 'gemini-4-hydrogen';
    const claude = raw.match(/claude[\s-]*(opus|sonnet|haiku)[\s-]*(\d+)[.-](\d+)/i);
    if (claude) return `claude-${claude[1].toLowerCase()}-${claude[2]}-${claude[3]}`;
    const gFlashLite = raw.match(/gemini[\s-]*(\d+(?:\.\d+)?)[\s-]*flash[\s-]*lite/i);
    if (gFlashLite) return `gemini-${gFlashLite[1]}-flash-lite`;
    const gFlash = raw.match(/gemini[\s-]*(\d+(?:\.\d+)?)[\s-]*flash/i);
    if (gFlash) return `gemini-${gFlash[1]}-flash`;
    if (/hydrogen/i.test(raw)) return 'gemini-4-hydrogen';
    if (/neon/i.test(raw)) return 'gemini-4-neon';
    if (/argon/i.test(raw)) return 'gemini-4-argon';
    if (/carbon/i.test(raw)) return 'gemini-4-carbon';
    if (role === 'execution') return 'gemini-4-hydrogen';
    return 'gemini-4-carbon';
  }
  const k = modelKey(raw);
  return ALIASES.get(k) || k;
}

export function modelQuotaGroup(model) {
  const s = String(model || '').toLowerCase();
  if (!s) return 'other';
  if (/claude|gpt|anthropic|openai/.test(s)) return 'claude';
  if (/gemini|orchestrator/.test(s)) return 'gemini';
  return 'other';
}

export function sanitizePricingOverrides(overrides) {
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) return {};
  const out = {};
  let count = 0;
  for (const [rawKey, val] of Object.entries(overrides)) {
    if (count >= MAX_OVERRIDES) break;
    const key = modelKey(rawKey);
    if (!key || !OVERRIDE_KEY_RE.test(key)) continue;
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue;
    const input = Number(val.input);
    const cache = Number(val.cache);
    const output = Number(val.output);
    if (!Number.isFinite(input) || input < 0 || input > MAX_RATE_USD) continue;
    if (!Number.isFinite(cache) || cache < 0 || cache > MAX_RATE_USD) continue;
    if (!Number.isFinite(output) || output < 0 || output > MAX_RATE_USD) continue;
    out[key] = { input, cache, output };
    count++;
  }
  return out;
}

function lookupOverride(key, overrides) {
  if (!overrides || typeof overrides !== 'object') return null;
  const direct = overrides[key];
  if (direct && Number.isFinite(Number(direct.input)) && Number.isFinite(Number(direct.cache)) && Number.isFinite(Number(direct.output))) {
    return { input: Number(direct.input), cache: Number(direct.cache), output: Number(direct.output) };
  }
  let bestKey = '';
  let bestVal = null;
  for (const [k, v] of Object.entries(overrides)) {
    if (!v || typeof v !== 'object') continue;
    if (key.startsWith(`${k}-`) && k.length > bestKey.length) {
      bestKey = k;
      bestVal = v;
    }
  }
  if (!bestVal) return null;
  const input = Number(bestVal.input), cache = Number(bestVal.cache), output = Number(bestVal.output);
  if (!Number.isFinite(input) || !Number.isFinite(cache) || !Number.isFinite(output)) return null;
  return { input, cache, output };
}

function resolveDay(date) {
  return (date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date()).toISOString().slice(0, 10);
}

export function rateFor(model, date = new Date(), overrides = null, opts = null) {
  const rawKey = modelKey(model);
  const resolvedKey = resolvePricingKey(model, opts || {});
  if (!rawKey && !resolvedKey) return null;

  if (overrides) {
    const isOrchExec = opts?.role === 'execution' && /^orchestrator\b/i.test(String(model || '').trim());
    const ov = isOrchExec
      ? lookupOverride(resolvedKey, overrides)
      : (lookupOverride(rawKey, overrides) || (resolvedKey && resolvedKey !== rawKey ? lookupOverride(resolvedKey, overrides) : null));
    if (ov) return ov;
  }

  let rate = RATES.find(r => r.model === resolvedKey);
  if (!rate && resolvedKey) {
    for (const r of RATES) {
      if (resolvedKey.startsWith(`${r.model}-`) && (!rate || r.model.length > rate.model.length)) rate = r;
    }
  }
  if (!rate) return null;
  const day = resolveDay(date);
  const active = rate.until && rate.next && day >= rate.until ? rate.next : rate;
  return { input: active.input, cache: active.cache, output: active.output };
}

export function defaultPricingTable(date = new Date()) {
  const day = resolveDay(date);
  return RATES.map(r => {
    const active = r.until && r.next && day >= r.until ? r.next : r;
    return { model: r.model, group: r.group, input: active.input, cache: active.cache, output: active.output };
  });
}

export function estimateCostUsd({ model, role = '', modelEnum = null, input, output, cacheRead } = {}, date, overrides = null) {
  const rate = rateFor(model, date, overrides, { role, modelEnum });
  if (!rate) return null;
  const n = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const cost = (n(input) * rate.input + n(cacheRead) * rate.cache + n(output) * rate.output) / 1e6;
  return Number.isFinite(cost) ? cost : null;
}

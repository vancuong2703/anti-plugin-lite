// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/pricing.mjs. Static USD table, no network.
// Official Standard API prices, USD per million tokens. Output includes thinking.
const baseline = [
  { model: 'gemini-4-carbon', input: 2, cache: .1, output: 10, until: '2026-12-01', next: { input: 4, cache: .2, output: 20 } },
  { model: 'gemini-4-argon', input: 2, cache: .1, output: 10, until: '2026-12-01', next: { input: 4, cache: .2, output: 20 } },
  { model: 'gemini-4-neon', input: 3, cache: .15, output: 15 },
  { model: 'gemini-4-hydrogen', input: 1.5, cache: .075, output: 7.5 }
];
const partnerBaseline = [
  { model: 'claude-opus-5-5', input: 4, output: 20, cache: .2 },
  { model: 'claude-sonnet-5-5', input: 2, output: 10, cache: .1 }
];
const RATES = [...baseline, ...partnerBaseline];

export function modelKey(label) {
  return String(label || '').toLowerCase().replace(/\([^)]*\)/g, '').trim().replace(/\s+/g, '-')
    .replace(/(claude-(?:opus|sonnet|haiku)-\d+)\.(\d+)/, '$1-$2');
}

export function rateFor(model, date = new Date()) {
  const key = modelKey(model);
  if (!key) return null;
  let rate = RATES.find(r => r.model === key);
  if (!rate) {
    for (const r of RATES) {
      if (key.startsWith(`${r.model}-`) && (!rate || r.model.length > rate.model.length)) rate = r;
    }
  }
  if (!rate) return null;
  const day = (date instanceof Date && Number.isFinite(date.getTime()) ? date : new Date()).toISOString().slice(0, 10);
  const active = rate.until && rate.next && day >= rate.until ? rate.next : rate;
  return { input: active.input, cache: active.cache, output: active.output };
}

export function estimateCostUsd({ model, input, output, cacheRead } = {}, date) {
  const rate = rateFor(model, date);
  if (!rate) return null;
  const n = v => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const cost = (n(input) * rate.input + n(cacheRead) * rate.cache + n(output) * rate.output) / 1e6;
  return Number.isFinite(cost) ? cost : null;
}

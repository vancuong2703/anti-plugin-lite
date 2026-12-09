// Capability detection of Antigravity internals (see docs/notes/probe-2.38.0.md).
import { getNativeSymbols } from './native-symbols.js';

const TRIGGER = '[data-testid="model-selector-trigger"]';

const SETTINGS = '[data-testid="settings-button"]';

export function providerValues(el) {
  const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
  const values = [];
  for (let f = key ? el[key] : null; f; f = f.return) {
    if (f.tag === 10 && f.memoizedProps && 'value' in f.memoizedProps) values.push(f.memoizedProps.value);
  }
  return values;
}

const isObj = (v) => v !== null && (typeof v === 'object' || typeof v === 'function');
const isStore = (s) => isObj(s) && ['getState', 'dispatch', 'subscribe'].every((k) => typeof s[k] === 'function');

// Each capability: finder(values, syms) -> value | null.
const fn = (o, k) => isObj(o) && typeof o[k] === 'function';

// 2.38: one object has retrieveUserQuotaSummary({forceRefresh}) plus the conversation methods.
// 2.39: the language-server client has the conversation methods; the quota call moved to
// {core, editor}.core.cloudCodeService.retrieveUserQuotaSummary(forceRefresh: boolean).
const isConversationService = (v) => fn(v, 'forkConversation') && fn(v, 'startCascade');
const quotaAdapters = new WeakMap();
function quotaAdapter(target, call) {
  let a = quotaAdapters.get(target);
  if (!a) { a = { retrieveUserQuotaSummary: call }; quotaAdapters.set(target, a); }
  return a;
}

const FINDERS = {
  service: (values) => values.find((v) => fn(v, 'retrieveUserQuotaSummary')) ?? values.find(isConversationService) ?? null,
  quota: (values) => {
    const legacy = values.find((v) => fn(v, 'retrieveUserQuotaSummary'));
    if (legacy) return quotaAdapter(legacy, (opts) => legacy.retrieveUserQuotaSummary(opts));
    const holder = values.find((v) => isObj(v) && fn(v.core?.cloudCodeService, 'retrieveUserQuotaSummary'));
    if (!holder) return null;
    const cloud = holder.core.cloudCodeService;
    return quotaAdapter(cloud, (opts) => cloud.retrieveUserQuotaSummary(Boolean(opts?.forceRefresh)));
  },
  store: (values) => values.find((v) => isObj(v) && isStore(v.store))?.store ?? null,
  router: (values) => values.find((v) => isObj(v) && typeof v.navigate === 'function' && typeof v.buildRouteTree === 'function') ?? null,
  cascadeSchema: (_v, syms) => (syms?.I?.CascadeConfigSchema && syms?.tc && syms?.Wb
    ? { I: syms.I, YF: syms.YF, tc: syms.tc, Wb: syms.Wb, resolve: syms.resolve, resolveName: syms.resolveName, segment: syms.segment, segmentName: syms.segmentName }
    : null),
  lexical: (_v, syms) => (syms?.HU && syms?.IJ && syms?.LN
    ? { HU: syms.HU, IJ: syms.IJ, LN: syms.LN, I: syms.I, YF: syms.YF, Wb: syms.Wb, MUa: syms.MUa, Shd: syms.Shd, Gy: syms.Gy }
    : null),
};

// The model trigger is absent on the landing page; the settings button is always there.
const safeValues = (el) => { try { return el ? providerValues(el) : []; } catch { return []; } };

// Re-resolves just the service object (it can be re-created after mount, e.g. after navigation).
export function resolveService(doc = globalThis.document) {
  try {
    const vals = safeValues(doc?.querySelector?.(TRIGGER)).concat(safeValues(doc?.querySelector?.(SETTINGS)));
    return FINDERS.service(vals);
  } catch { return null; }
}

export function resolveCapabilities(doc = globalThis.document, { scope = globalThis } = {}) {
  const names = Object.keys(FINDERS);
  const caps = {};
  const values = safeValues(doc?.querySelector?.(TRIGGER));
  let routerValues = values;
  if (!FINDERS.router(values)) routerValues = values.concat(safeValues(doc?.querySelector?.(SETTINGS)));
  let syms = null;
  try { syms = getNativeSymbols(scope); } catch { syms = null; }
  for (const n of names) {
    let v = null;
    try { v = FINDERS[n](n === 'router' ? routerValues : values, syms); } catch { v = null; }
    caps[n] = v;
  }
  return { caps, missing: names.filter((n) => !caps[n]) };
}

const slowSleepDefault = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });

// Waits for the trigger, resolves caps once and reports immediately via onCaps (never blocks
// the first apply on missing caps). Keeps re-resolving in the background, calling onCaps again
// only when a previously-missing capability appears. After the fast phase (`attempts`) it keeps
// polling slowly (`slowIntervalMs`) for the life of the page, so a chat screen reached later
// still resolves its capabilities; the returned promise settles after the fast phase.
export async function watchCapabilities({
  doc = globalThis.document,
  onCaps,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  slowSleep = slowSleepDefault,
  isDisposed = () => false,
  attempts = 30,
  intervalMs = 1000,
  slowIntervalMs = 5000,
  resolve = resolveCapabilities,
}) {
  let reported = null;
  // Returns true when every capability is resolved.
  function step() {
    if (!doc?.querySelector?.(TRIGGER) && !doc?.querySelector?.(SETTINGS)) return false;
    const r = resolve(doc);
    if (!reported || r.missing.length < reported.length) {
      reported = r.missing;
      onCaps(r);
    }
    return !r.missing.length;
  }
  for (let i = 0; i < attempts && !isDisposed(); i++) {
    if (step()) return;
    await sleep(intervalMs);
  }
  if (isDisposed()) return;
  // The trigger never appeared (e.g. a settings screen at boot): still apply once so that
  // features that need no capability (alwaysOn panel) mount.
  if (!reported) {
    onCaps({ caps: { service: null, quota: null, store: null, router: null, cascadeSchema: null, lexical: null }, missing: Object.keys(FINDERS) });
  }
  (async () => {
    while (!isDisposed()) {
      await slowSleep(slowIntervalMs);
      if (isDisposed() || step()) return;
    }
  })();
}

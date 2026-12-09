// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/native-bindings.js
// Resolves Antigravity internal symbols purely by function/object shape on globalThis (no hardcoded minified names).

const FORWARD_REF = Symbol.for('react.forward_ref');
const MEMO = Symbol.for('react.memo');

function unwrap(v) {
  try {
    let cur = v;
    for (let i = 0; i < 3 && cur && typeof cur === 'object'; i++) {
      if (cur.$$typeof === FORWARD_REF) cur = cur.render;
      else if (cur.$$typeof === MEMO) cur = cur.type;
      else break;
    }
    return cur;
  } catch {
    return null;
  }
}

function fnBody(fn) {
  try { return Function.prototype.toString.call(fn); } catch { return ''; }
}

function hasOwnProp(obj, prop) {
  try {
    return Boolean(obj && typeof obj === 'object' && Object.getOwnPropertyDescriptor(obj, prop)?.value);
  } catch {
    return false;
  }
}

export function resolveNativeSymbols(scope = globalThis) {
  const entries = [];
  if (scope && (typeof scope === 'object' || typeof scope === 'function')) {
    let descs = {};
    try { descs = Object.getOwnPropertyDescriptors(scope); } catch { descs = {}; }
    for (const [name, d] of Object.entries(descs)) {
      if (/^\d+$/.test(name)) continue; // skip cross-origin iframe window slots
      if (!('value' in d)) continue;
      entries.push({ name, value: d.value, writable: Boolean(d.writable || d.configurable) });
    }
  }

  function findUniqueFn(pred) {
    const matched = [];
    const seen = new Set();
    for (const e of entries) {
      const fn = unwrap(e.value);
      if (typeof fn !== 'function' || seen.has(fn)) continue;
      const s = fnBody(fn);
      if (!s) continue;
      if (pred(s, fn, e)) {
        seen.add(fn);
        matched.push({ name: e.name, fn, writable: e.writable });
      }
    }
    return matched.length === 1 ? matched[0] : null;
  }

  function findUniqueObj(prop) {
    const matched = entries.filter((e) => hasOwnProp(e.value, prop));
    return matched.length === 1 ? matched[0].value : null;
  }

  const huHit = findUniqueFn((s) => s.includes('sourceTrajectoryStepInfo?.stepIndex') && s.length < 150);
  const resolveHit = findUniqueFn((s) => s.includes('lookupCustomModelInfo') && s.includes('customModelInfoOverride') && s.includes('checkpointConfig=void 0') && s.length < 900);
  const segmentHit = findUniqueFn((s) => s.includes('getStepRendererConfig:') && s.includes('hasBeenCollapsed:') && s.includes('leadingSteps:'));
  const I = findUniqueObj('CascadeConfigSchema');
  const YF = findUniqueObj('ConversationAnnotationsSchema');

  let tc = null;
  if (resolveHit) {
    const m = fnBody(resolveHit.fn).match(/=([\w$]+)\([\w$]+\.CascadeConfigSchema,/);
    if (m) {
      const hit = entries.find((e) => e.name === m[1] && typeof e.value === 'function');
      if (hit) tc = hit.value;
    }
  }

  const wbHit = findUniqueFn((s) => s.includes('.$typeName=') && s.includes('.members') && s.includes('oneof') && s.includes('Object.create'));
  const ijHit = findUniqueFn((s) => s.includes('._dirtyElements') && s.includes('._dirtyLeaves') && s.includes('._parsed=!0') && s.includes('JSON.parse'));
  const lnHit = findUniqueFn((s) => s.includes('JSON.stringify') && s.includes('version:1') && ((s.includes('contextScope') && s.includes('chunk.case')) || (s.includes('singleParagraph') && s.includes('type:"root"'))));
  const muaHit = findUniqueFn((s) => s.includes('ContextScopeItemSchema') && s.includes('absoluteUri:') && !s.includes('switch(') && s.length < 220 && /^\s*function\s+[\w$]+\(\w+,\w+\)\{[\w$]+\(\w+,/.test(s));
  const shdHit = findUniqueFn((s) => s.includes('ContextScopeItemSchema') && /scopeItem:\{case:[A-Za-z_$]/.test(s) && s.includes('absoluteUri:') && !s.includes('switch(') && s.length < 200);
  const gyHit = findUniqueFn((s) => s.includes('.isCollapsed()') && s.includes('.insertNodes(') && s.includes('discrete:!0') && s.length < 300);

  return {
    HU: huHit?.fn ?? null,
    resolve: resolveHit?.fn ?? null,
    resolveName: resolveHit?.name ?? null,
    segment: segmentHit?.fn ?? null,
    segmentName: segmentHit?.name ?? null,
    I,
    YF,
    tc,
    Wb: wbHit?.fn ?? null,
    IJ: ijHit?.fn ?? null,
    LN: lnHit?.fn ?? null,
    MUa: muaHit?.fn ?? null,
    Shd: shdHit?.fn ?? null,
    Gy: gyHit?.fn ?? null,
  };
}

export const NATIVE_SCOPE_KEY = '__agyLiteNativeScope';

const NAME_KEYS = new Set(['resolveName', 'segmentName']);
const complete = (syms) => Object.entries(syms).every(([k, v]) => NAME_KEYS.has(k) || k === 'fromClosure' || v != null);

// 2.39: app internals live in the main.js IIFE scope; the sidecar exposes a snapshot of it as
// scope[NATIVE_SCOPE_KEY]. The scan costs ~150 ms and the snapshot never changes -> memoize per object.
let closureCache = new WeakMap();

function closureSymbols(inner) {
  let c = closureCache.get(inner);
  if (!c) {
    c = resolveNativeSymbols(inner);
    closureCache.set(inner, c);
  }
  return c;
}

export function resolveMergedSymbols(scope = globalThis) {
  const g = resolveNativeSymbols(scope);
  if (complete(g)) return g;
  let inner = null;
  try { inner = scope?.[NATIVE_SCOPE_KEY]; } catch { inner = null; }
  if (!inner || typeof inner !== 'object') return g;
  const c = closureSymbols(inner);
  const merged = {};
  let fromClosure = false;
  for (const key of Object.keys(g)) {
    if (NAME_KEYS.has(key)) { merged[key] = g[key]; continue; } // names only make sense for writable globals
    if (g[key] == null && c[key] != null) { merged[key] = c[key]; fromClosure = true; } else merged[key] = g[key];
  }
  merged.fromClosure = fromClosure;
  return merged;
}

let cachedScope = null;
let cachedSymbols = null;

export function getNativeSymbols(scope = globalThis) {
  if (cachedSymbols && cachedScope === scope) return cachedSymbols;
  const syms = resolveMergedSymbols(scope);
  // Cache only fully-resolved results: symbols in lazily loaded chunks may appear later.
  if (complete(syms)) {
    cachedScope = scope;
    cachedSymbols = syms;
  } else {
    cachedScope = null;
    cachedSymbols = null;
  }
  return syms;
}

export function resetNativeSymbolsCache() {
  cachedScope = null;
  cachedSymbols = null;
  closureCache = new WeakMap();
}

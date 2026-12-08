// Capability detection of Antigravity internals (see docs/notes/probe-2.38.0.md).
const TRIGGER = '[data-testid="model-selector-trigger"]';

function providerValues(el) {
  const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
  const values = [];
  for (let f = key ? el[key] : null; f; f = f.return) {
    if (f.tag === 10 && f.memoizedProps && 'value' in f.memoizedProps) values.push(f.memoizedProps.value);
  }
  return values;
}

const isObj = (v) => v !== null && (typeof v === 'object' || typeof v === 'function');
const isStore = (s) => isObj(s) && ['getState', 'dispatch', 'subscribe'].every((k) => typeof s[k] === 'function');

// Each capability: finder(values) -> value | null. Later plans add more entries.
const FINDERS = {
  service: (values) => values.find((v) => isObj(v) && typeof v.retrieveUserQuotaSummary === 'function') ?? null,
  store: (values) => values.find((v) => isObj(v) && isStore(v.store))?.store ?? null,
};

export function resolveCapabilities(doc = globalThis.document) {
  const names = Object.keys(FINDERS);
  const caps = {};
  const trigger = doc?.querySelector?.(TRIGGER);
  let values = [];
  if (trigger) {
    try { values = providerValues(trigger); } catch { values = []; }
  }
  for (const n of names) {
    let v = null;
    try { v = FINDERS[n](values); } catch { v = null; }
    caps[n] = v;
  }
  return { caps, missing: names.filter((n) => !caps[n]) };
}

// Waits for the trigger, resolves caps once and reports immediately via onCaps (never blocks
// the first apply on missing caps). Keeps re-resolving in the background (bounded), calling
// onCaps again only when a previously-missing capability appears.
export async function watchCapabilities({
  doc = globalThis.document,
  onCaps,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  isDisposed = () => false,
  attempts = 30,
  intervalMs = 1000,
  resolve = resolveCapabilities,
}) {
  let reported = null;
  for (let i = 0; i < attempts && !isDisposed(); i++) {
    if (doc?.querySelector?.(TRIGGER)) {
      const r = resolve(doc);
      if (!reported || r.missing.length < reported.length) {
        reported = r.missing;
        onCaps(r);
      }
      if (!r.missing.length) return;
    }
    await sleep(intervalMs);
  }
  // The trigger never appeared (e.g. a settings screen at boot): still apply once so that
  // features that need no capability (alwaysOn panel) mount.
  if (!reported && !isDisposed()) {
    onCaps({ caps: { service: null, store: null }, missing: Object.keys(FINDERS) });
  }
}

// Capability-gated feature registry.
const MAX_FAILURES = 3;

export function createFeatureRegistry(opts) {
  const entries = new Map(); // id -> {feature, unmount, failures, missing}

  function register(feature) {
    entries.set(feature.id, { feature, unmount: null, failures: 0, missing: [] });
  }

  function wanted(f, s) {
    if (f.alwaysOn) return true;
    if (!s?.enabled) return false;
    return f.settingKey == null || !!s[f.settingKey];
  }

  function extraSig(f, s) {
    return JSON.stringify((f.extraSettingKeys ?? []).map((k) => s?.[k] ?? null));
  }

  function unmountEntry(e) {
    const fn = e.unmount;
    e.unmount = null;
    e.onSettings = null;
    if (fn) { try { fn(); } catch { /* ignore */ } }
  }

  function apply(settings, ctx) {
    for (const e of entries.values()) {
      const f = e.feature;
      if (!wanted(f, settings)) { unmountEntry(e); e.missing = []; e.failures = 0; continue; }
      if (e.unmount && e.sig === extraSig(f, settings)) {
        // Same signature: live-only keys (liveSettingKeys) are pushed to the mounted feature in place.
        try { e.onSettings?.(settings); } catch { /* ignore */ }
        continue;
      }
      // A secondary setting key changed while mounted: re-mount so the feature re-reads settings.
      if (e.unmount) unmountEntry(e);
      e.onSettings = null;
      if (e.failures >= MAX_FAILURES) continue;
      const missing = (f.requires ?? []).filter((r) => !opts.caps?.[r]);
      e.missing = missing;
      if (missing.length) continue;
      while (!e.unmount && e.failures < MAX_FAILURES) {
        try {
          const un = f.mount({ ...ctx, settings, onSettings: (fn) => { e.onSettings = typeof fn === 'function' ? fn : null; } });
          e.unmount = typeof un === 'function' ? un : () => {};
          e.sig = extraSig(f, settings);
        } catch {
          e.failures++;
        }
      }
    }
  }

  function unavailable() {
    const out = [];
    for (const e of entries.values()) {
      if (e.failures >= MAX_FAILURES) out.push({ id: e.feature.id, missing: ['error'] });
      else if (e.missing.length) out.push({ id: e.feature.id, missing: [...e.missing] });
    }
    return out;
  }

  function disposeAll() {
    for (const e of entries.values()) unmountEntry(e);
  }

  function mounted() {
    return [...entries.values()].filter((e) => e.unmount).map((e) => e.feature.id);
  }

  // settingKeys (primary and extra) that some registered feature controls (used by the settings UI).
  function registeredKeys() {
    return [...entries.values()]
      .flatMap((e) => [e.feature.settingKey, ...(e.feature.extraSettingKeys ?? []), ...(e.feature.liveSettingKeys ?? [])])
      .filter((k) => k != null);
  }

  return { register, apply, unavailable, disposeAll, mounted, registeredKeys };
}

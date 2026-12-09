// Antigravity 2.39 wraps main.js in an IIFE, so app internals are no longer globals. We reach the IIFE
// scope over CDP ([[Scopes]] of a React component function) and expose a snapshot of its variables
// as a non-enumerable global that the renderer scans (renderer/core/native-symbols.js).
export const NATIVE_METHOD = 'native.exposeScope';
export const SCOPE_GLOBAL = '__agyLiteNativeScope';
export const MIN_SCOPE_KEYS = 1000;

// Returns up to 24 distinct component functions found on the fibers of well-known elements.
export const ANCHOR_EXPRESSION = `(() => {
  try {
    const out = [];
    const seen = new Set();
    for (const sel of ['[data-testid="settings-button"]', '[data-testid="model-selector-trigger"]', '[data-testid="agent-input-box"]']) {
      const el = document.querySelector(sel);
      if (!el) continue;
      const key = Object.keys(el).find((k) => k.startsWith('__reactFiber$'));
      let f = key ? el[key] : null;
      for (let d = 0; f && d < 200 && out.length < 24; d++, f = f.return) {
        let t = f.type;
        if (t && typeof t === 'object') t = t.render || t.type;
        if (typeof t === 'function' && !seen.has(t)) { seen.add(t); out.push(t); }
      }
    }
    return out;
  } catch { return []; }
})()`;

// Runs with this = a [[Scopes]] entry wrapper ({ description, object }).
export const EXPOSE_FUNCTION = `function (name, min) {
  try {
    const o = (this && this.object && typeof this.object === 'object') ? this.object : null;
    if (!o) return 0;
    const n = Object.keys(o).length;
    if (n < min) return 0;
    Object.defineProperty(globalThis, name, { value: o, configurable: true, enumerable: false, writable: false });
    return n;
  } catch { return 0; }
}`;

const isIndex = (n) => /^\d+$/.test(n);

export async function exposeNativeScope(client, contextId, { objectGroup = 'agy-lite-native', maxCandidates = 24 } = {}) {
  try {
    const ev = await client.send('Runtime.evaluate', { expression: ANCHOR_EXPRESSION, contextId, objectGroup });
    const arrayId = ev?.result?.objectId;
    if (!arrayId) return { ok: false, error: 'NO_ANCHOR' };
    const list = await client.send('Runtime.getProperties', { objectId: arrayId, ownProperties: true });
    const fns = (list?.result || [])
      .filter((p) => isIndex(p.name) && p.value?.type === 'function' && p.value.objectId)
      .slice(0, maxCandidates)
      .map((p) => p.value.objectId);
    if (!fns.length) return { ok: false, error: 'NO_ANCHOR' };
    for (const fnId of fns) {
      try {
        const props = await client.send('Runtime.getProperties', { objectId: fnId, ownProperties: true });
        const scopesId = (props?.internalProperties || []).find((p) => p.name === '[[Scopes]]')?.value?.objectId;
        if (!scopesId) continue;
        const scopes = await client.send('Runtime.getProperties', { objectId: scopesId, ownProperties: true });
        const closures = (scopes?.result || []).filter((p) => /^Closure/.test(p.value?.description || '') && p.value.objectId);
        const outer = closures[closures.length - 1];
        if (!outer) continue;
        const r = await client.send('Runtime.callFunctionOn', {
          objectId: outer.value.objectId,
          functionDeclaration: EXPOSE_FUNCTION,
          arguments: [{ value: SCOPE_GLOBAL }, { value: MIN_SCOPE_KEYS }],
          returnByValue: true,
        });
        const keys = r?.result?.value;
        if (typeof keys === 'number' && keys > 0) return { ok: true, keys };
      } catch { /* try the next candidate */ }
    }
    return { ok: false, error: 'NO_SCOPE' };
  } catch (e) {
    return { ok: false, error: e?.message || String(e) };
  } finally {
    try { await client.send('Runtime.releaseObjectGroup', { objectGroup }); } catch { /* ignore */ }
  }
}

// Asks the sidecar (over CDP) to expose the app's closure scope as globalThis.__agyLiteNativeScope.
import { NATIVE_SCOPE_KEY } from './native-symbols.js';

export function createNativeScopeRequester({ rpc, scope = globalThis, now = () => Date.now(), retryMs = 30000, timeoutMs = 20000 }) {
  let inflight = null;
  let failedAt = -Infinity;
  const present = () => { try { return Boolean(scope[NATIVE_SCOPE_KEY]); } catch { return false; } };
  return function request() {
    if (inflight) return inflight;
    if (present() || now() - failedAt < retryMs) return null;
    inflight = (async () => {
      let ok = false;
      try {
        const r = await rpc.call('native.exposeScope', {}, { timeoutMs });
        ok = Boolean(r?.ok) || present();
      } catch { ok = false; }
      if (!ok) failedAt = now();
      inflight = null;
      return ok;
    })();
    return inflight;
  };
}

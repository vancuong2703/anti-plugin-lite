import { createRpcClient } from './core/rpc.js';
import { watchCapabilities, resolveCapabilities } from './core/bindings.js';
import { createNativeScopeRequester } from './core/native-bridge.js';
import { createFeatureRegistry } from './core/features.js';
import { createTicker } from './core/ticker.js';
import { createSessionWatcher, currentConversationId } from './core/conversation.js';
import { syncTypography } from './core/typography.js';
import { FEATURES } from './features/index.js';

export async function boot() {
  const version = globalThis.__agyLiteVersion;
  const prev = globalThis.__agyLite;
  if (prev && prev.version !== version) {
    try { prev.dispose?.(); } catch { /* ignore */ }
  }

  let disposed = false;
  const rpc = createRpcClient({});
  const ticker = createTicker({});
  const session = createSessionWatcher({
    rpc,
    ticker,
    getId: () => currentConversationId(globalThis.location?.pathname),
  });
  const caps = { service: null, quota: null, store: null, router: null, cascadeSchema: null, lexical: null };
  const registry = createFeatureRegistry({ get caps() { return caps; } });
  for (const f of FEATURES) registry.register(f);

  let unsubTypo = null;
  const api = {
    registry,
    rpc,
    version,
    dispose() {
      disposed = true;
      unsubTypo?.();
      registry.disposeAll();
      ticker.stop();
      if (globalThis.__agyLite === api) delete globalThis.__agyLite;
    },
  };
  globalThis.__agyLite = api;

  let settings;
  try { settings = await rpc.call('settings.get'); } catch { settings = globalThis.__agyLiteInitialSettings ?? { enabled: false }; }

  // After a window reload the bundle runs before <body> exists: wait for the parser.
  if (document.readyState === 'loading') {
    await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
  }
  if (disposed) return api;

  syncTypography(document);
  unsubTypo = ticker.subscribe(() => syncTypography(document));

  const makeCtx =() => ({ rpc, caps, settings, session, ticker, registry, applySettings });
  // Live re-apply after the panel changed settings: features mount/unmount immediately.
  function applySettings(next) {
    settings = next;
    if (!disposed) registry.apply(settings, makeCtx());
  }
  // Mount capability-free features (alwaysOn panel) right away; capability-gated ones follow
  // as soon as the capabilities are resolved.
  registry.apply(settings, makeCtx());

  // 2.39: internals are closure-bound; ask the sidecar to expose the IIFE scope, then re-resolve.
  const requestScope = createNativeScopeRequester({ rpc });
  watchCapabilities({
    isDisposed: () => disposed,
    resolve: (doc) => {
      const r = resolveCapabilities(doc);
      if (r.missing.includes('cascadeSchema') || r.missing.includes('lexical')) {
        requestScope()?.then((ok) => {
          if (!ok || disposed) return;
          const r2 = resolveCapabilities(document);
          Object.assign(caps, r2.caps);
          registry.apply(settings, makeCtx());
        });
      }
      return r;
    },
    onCaps: (r) => {
      Object.assign(caps, r.caps);
      registry.apply(settings, makeCtx());
    },
  });
  return api;
}

if (typeof document !== 'undefined' && globalThis.__agyLiteHost) boot();

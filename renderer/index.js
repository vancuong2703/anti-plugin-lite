import { createRpcClient } from './core/rpc.js';
import { resolveCapabilities } from './core/bindings.js';
import { createFeatureRegistry } from './core/features.js';
import { createTicker } from './core/ticker.js';
import { createSessionWatcher, currentConversationId } from './core/conversation.js';
import { FEATURES } from './features/index.js';

const TRIGGER = '[data-testid="model-selector-trigger"]';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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
  let caps = { service: null, store: null };
  const registry = createFeatureRegistry({ get caps() { return caps; } });
  for (const f of FEATURES) registry.register(f);

  const api = {
    registry,
    rpc,
    version,
    dispose() {
      disposed = true;
      registry.disposeAll();
      ticker.stop();
      if (globalThis.__agyLite === api) delete globalThis.__agyLite;
    },
  };
  globalThis.__agyLite = api;

  let settings;
  try { settings = await rpc.call('settings.get'); } catch { settings = globalThis.__agyLiteInitialSettings ?? { enabled: false }; }

  for (let i = 0; i < 30 && !disposed; i++) {
    const hasTrigger = !!document.querySelector(TRIGGER);
    if (hasTrigger) {
      const r = resolveCapabilities(document);
      caps = r.caps;
      if (!r.missing.length) break;
    }
    await sleep(1000);
  }
  if (disposed) return api;

  // registry reads caps lazily via its opts getter.
  registry.apply(settings, { rpc, caps, settings, session, ticker });
  return api;
}

if (typeof document !== 'undefined' && globalThis.__agyLiteHost) boot();

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { boot } from '../renderer/index.js';

test('boot waits for DOMContentLoaded while the document is loading', async () => {
  const listeners = [];
  globalThis.document = {
    readyState: 'loading',
    addEventListener: (n, f) => { if (n === 'DOMContentLoaded') listeners.push(f); },
    querySelector: () => null,
  };
  globalThis.__agyLiteHost = (json) => {
    const { id } = JSON.parse(json);
    queueMicrotask(() => globalThis.__agyLiteReceive(id, JSON.stringify({ ok: true, result: { enabled: false } })));
  };
  globalThis.__agyLiteVersion = 'test';
  let done = false;
  const p = boot().then((api) => { done = true; return api; });
  for (let i = 0; i < 200 && !listeners.length; i++) await new Promise((r) => setTimeout(r, 1));
  assert.equal(listeners.length, 1, 'boot registered a DOMContentLoaded listener');
  const registry = globalThis.__agyLite.registry;
  let applies = 0;
  const orig = registry.apply;
  registry.apply = (...a) => { applies++; return orig(...a); };
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(applies, 0);
  assert.equal(done, false);
  listeners[0]();
  const api = await p;
  assert.ok(applies >= 1, 'features applied after the event');
  api.dispose();
  delete globalThis.document; delete globalThis.__agyLiteHost; delete globalThis.__agyLiteVersion;
});

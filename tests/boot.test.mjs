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

test('capability-free features mounted early see live store and router once resolved', async () => {
  const node = (tag) => ({
    nodeType: 1, tag, children: [], attrs: {},
    setAttribute(k, v) { this.attrs[k] = String(v); },
    getAttribute(k) { return this.attrs[k] ?? null; },
    append(...c) { this.children.push(...c); },
    remove() {},
  });
  const service = { retrieveUserQuotaSummary() {} };
  const store = { getState() {}, dispatch() {}, subscribe() {} };
  const router = { navigate() {}, buildRouteTree() {} };
  const prov = (value, ret) => ({ tag: 10, memoizedProps: { value }, return: ret });
  const triggerEl = { __reactFiber$x: { tag: 5, return: prov(service, prov({ store }, null)) } };
  const settingsEl = { __reactFiber$x: { tag: 5, return: prov(router, null) } };

  const head = node('head');
  const body = node('body');
  globalThis.document = {
    readyState: 'complete',
    head,
    documentElement: head,
    body,
    createElement: node,
    createElementNS: (_ns, t) => node(t),
    createTextNode: (t) => ({ nodeType: 3, textContent: String(t) }),
    getElementById: () => null,
    addEventListener: () => {},
    removeEventListener: () => {},
    querySelector: (sel) => (sel.includes('model-selector-trigger') ? triggerEl : sel.includes('settings-button') ? settingsEl : null),
  };

  let releaseSettings;
  const settingsReady = new Promise((r) => { releaseSettings = r; });
  globalThis.__agyLiteHost = (json) => {
    const { id } = JSON.parse(json);
    settingsReady.then(() => {
      globalThis.__agyLiteReceive(id, JSON.stringify({ ok: true, result: { enabled: false } }));
    });
  };
  globalThis.__agyLiteVersion = 'test-live-caps';

  let api;
  try {
    const p = boot();
    for (let i = 0; i < 200 && !globalThis.__agyLite; i++) await new Promise((r) => setTimeout(r, 1));
    let probeCtx = null;
    let initialStore;
    let initialRouter;
    let mounts = 0;
    globalThis.__agyLite.registry.register({
      id: 'probe-cap-free',
      settingKey: null,
      alwaysOn: true,
      requires: [],
      mount(ctx) {
        mounts++;
        probeCtx = ctx;
        initialStore = ctx.caps.store;
        initialRouter = ctx.caps.router;
        return () => {};
      },
    });
    releaseSettings();
    api = await p;
    assert.equal(mounts, 1);
    assert.equal(initialStore, null);
    assert.equal(initialRouter, null);
    assert.equal(probeCtx.caps.store, store);
    assert.equal(probeCtx.caps.router, router);
  } finally {
    api?.dispose();
    delete globalThis.document;
    delete globalThis.__agyLiteHost;
    delete globalThis.__agyLiteVersion;
  }
});

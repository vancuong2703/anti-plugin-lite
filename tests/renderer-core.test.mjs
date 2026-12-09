import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRpcClient } from '../renderer/core/rpc.js';
import { createFeatureRegistry } from '../renderer/core/features.js';
import { createTicker } from '../renderer/core/ticker.js';
import { currentConversationId, createSessionWatcher } from '../renderer/core/conversation.js';
import { resolveCapabilities } from '../renderer/core/bindings.js';

test('rpc: timeout rejects TIMEOUT', async () => {
  const rpc = createRpcClient({ host: () => {}, timeoutMs: 50 });
  await assert.rejects(rpc.call('health'), /TIMEOUT/);
});

test('rpc: receive resolves and rejects by id; sets global receiver', async () => {
  const sent = [];
  const rpc = createRpcClient({ host: (s) => sent.push(JSON.parse(s)), timeoutMs: 1000 });
  assert.equal(globalThis.__agyLiteReceive, rpc.receive);
  const p = rpc.call('settings.get', { a: 1 });
  assert.deepEqual(sent[0], { id: sent[0].id, method: 'settings.get', params: { a: 1 } });
  rpc.receive(sent[0].id, JSON.stringify({ ok: true, result: { x: 1 } }));
  assert.deepEqual(await p, { x: 1 });
  const q = rpc.call('x');
  rpc.receive(sent[1].id, JSON.stringify({ ok: false, error: 'X' }));
  await assert.rejects(q, /^Error: X$/);
});

const mk = (id, extra = {}) => ({ id, settingKey: 'a', requires: [], mount: () => () => {}, ...extra });
const on = { enabled: true, a: true };

test('registry: missing capability not mounted, others mount', () => {
  const reg = createFeatureRegistry({ caps: { service: {}, store: null } });
  let mounted = 0;
  reg.register(mk('needs-store', { requires: ['store'], mount: () => { mounted++; return () => {}; } }));
  reg.register(mk('ok', { requires: ['service'], mount: () => { mounted++; return () => {}; } }));
  reg.apply(on, {});
  assert.equal(mounted, 1);
  assert.deepEqual(reg.unavailable(), [{ id: 'needs-store', missing: ['store'] }]);
});

test('registry: disabling settingKey unmounts exactly once; gating rules', () => {
  const reg = createFeatureRegistry({ caps: {} });
  const log = [];
  const f = (id, o) => mk(id, { mount: () => { log.push('m:' + id); return () => log.push('u:' + id); }, ...o });
  reg.register(f('k'));
  reg.register(f('nokey', { settingKey: null }));
  reg.register(f('always', { alwaysOn: true, settingKey: null }));
  reg.apply(on, {});
  assert.deepEqual(log, ['m:k', 'm:nokey', 'm:always']);
  reg.apply({ enabled: true, a: false }, {});
  reg.apply({ enabled: true, a: false }, {});
  assert.deepEqual(log.slice(3), ['u:k']);
  reg.apply({ enabled: false, a: true }, {});
  assert.deepEqual(log.slice(4), ['u:nokey']);
  reg.disposeAll();
  assert.equal(log.at(-1), 'u:always');
});

test('registry: mount throwing 3 times becomes unavailable [error]', () => {
  const reg = createFeatureRegistry({ caps: {} });
  let n = 0;
  reg.register(mk('bad', { mount: () => { n++; throw new Error('boom'); } }));
  reg.apply(on, {});
  reg.apply(on, {});
  assert.equal(n, 3);
  assert.deepEqual(reg.unavailable(), [{ id: 'bad', missing: ['error'] }]);
});

test('currentConversationId', () => {
  assert.equal(currentConversationId('/c/abc-1'), 'abc-1');
  assert.equal(currentConversationId('/'), null);
});

const fakeTicker = () => {
  const subs = [];
  return { subscribe: (f) => subs.push(f), tick: async () => { for (const f of subs) await f(); await new Promise((r) => setImmediate(r)); } };
};

test('watcher: null id emits null and makes no RPC', async () => {
  const calls = [];
  const t = fakeTicker();
  const w = createSessionWatcher({ rpc: { call: async (m) => calls.push(m) }, getId: () => null, ticker: t });
  const seen = [];
  w.subscribe((s, id) => seen.push([s, id]));
  await t.tick();
  assert.equal(calls.length, 0);
  assert.deepEqual(seen, [[null, null]]);
});

test('watcher: unchanged stamp fetches state once over 3 ticks', async () => {
  const calls = [];
  const t = fakeTicker();
  const rpc = { call: async (m) => { calls.push(m); return m === 'session.stamp' ? { mtime: 1 } : { turns: [] }; } };
  const w = createSessionWatcher({ rpc, getId: () => 'abc', ticker: t });
  const seen = [];
  w.subscribe((s) => seen.push(s));
  await new Promise((r) => setImmediate(r));
  await t.tick(); await t.tick(); await t.tick();
  assert.equal(calls.filter((m) => m === 'session.state').length, 1);
  assert.deepEqual(seen, [{ turns: [] }]);
});

test('ticker: invisible skips onTick, visible runs', () => {
  let visible = false, n = 0;
  const t = createTicker({ intervalMs: 1000, isVisible: () => visible, onTick: () => n++ });
  t.tick();
  assert.equal(n, 0);
  visible = true;
  t.tick();
  assert.equal(n, 1);
  t.stop();
});

test('resolveCapabilities walks fiber providers', () => {
  const service = { retrieveUserQuotaSummary() {} };
  const store = { getState() {}, dispatch() {}, subscribe() {} };
  const prov = (value, ret) => ({ tag: 10, memoizedProps: { value }, return: ret });
  const fiber = { tag: 5, return: prov({ other: 1 }, prov(service, prov({ store }, null))) };
  const doc = { querySelector: () => ({ __reactFiber$x: fiber }) };
  const r = resolveCapabilities(doc);
  assert.equal(r.caps.service, service);
  assert.equal(r.caps.store, store);
  assert.deepEqual(r.missing, ['router', 'cascadeSchema', 'lexical']);
  assert.deepEqual(resolveCapabilities({ querySelector: () => null }).missing, ['service', 'quota', 'store', 'router', 'cascadeSchema', 'lexical']);
});

test('resolveCapabilities: router needs navigate and buildRouteTree; settings-button fallback', () => {
  const prov = (value, ret) => ({ tag: 10, memoizedProps: { value }, return: ret });
  const router = { navigate() {}, buildRouteTree() {} };
  const fiberOf = (chain) => ({ __reactFiber$x: { tag: 5, return: chain } });
  const trigger = fiberOf(prov({ navigate() {} }, null));
  const settings = fiberOf(prov({ navigate() {} }, prov(router, null)));
  const q = (sel) => (sel.includes('model-selector-trigger') ? trigger : sel.includes('settings-button') ? settings : null);
  assert.equal(resolveCapabilities({ querySelector: q }).caps.router, router);
  // trigger absent (landing page): found from settings-button only; others stay missing
  const r = resolveCapabilities({ querySelector: (s) => (s.includes('settings-button') ? settings : null) });
  assert.equal(r.caps.router, router);
  assert.deepEqual(r.missing, ['service', 'quota', 'store', 'cascadeSchema', 'lexical']);
  // only-navigate is skipped
  assert.equal(resolveCapabilities({ querySelector: () => trigger }).caps.router, null);
});

test('watchCapabilities: applies on first attempt even when store is permanently missing', async () => {
  const { watchCapabilities } = await import('../renderer/core/bindings.js');
  const service = {};
  const doc = { querySelector: () => ({}) };
  const resolve = () => ({ caps: { service, store: null }, missing: ['store'] });
  const opts = { caps: null };
  const reg2 = createFeatureRegistry(opts);
  const mounted = [];
  reg2.register(mk('svc', { requires: ['service'], mount: () => { mounted.push('svc'); return () => {}; } }));
  reg2.register(mk('st', { requires: ['store'], mount: () => { mounted.push('st'); return () => {}; } }));
  let sleeps = 0, applies = 0, firstApplySleeps = -1;
  await watchCapabilities({
    doc, resolve, attempts: 4, sleep: async () => { sleeps++; },
    onCaps: (r) => { applies++; if (firstApplySleeps < 0) firstApplySleeps = sleeps; opts.caps = r.caps; reg2.apply(on, {}); },
  });
  assert.equal(firstApplySleeps, 0);
  assert.equal(applies, 1);
  assert.deepEqual(mounted, ['svc']);
  assert.deepEqual(reg2.unavailable(), [{ id: 'st', missing: ['store'] }]);
});

test('watchCapabilities: re-reports when a missing capability appears later', async () => {
  const { watchCapabilities } = await import('../renderer/core/bindings.js');
  let n = 0;
  const resolve = () => (++n < 3 ? { caps: {}, missing: ['store'] } : { caps: {}, missing: [] });
  const calls = [];
  await watchCapabilities({ doc: { querySelector: () => ({}) }, resolve, sleep: async () => {}, onCaps: (r) => calls.push(r.missing.length) });
  assert.deepEqual(calls, [1, 0]);
});

test('watchCapabilities: applies once with empty caps when the trigger never appears', async () => {
  const { watchCapabilities } = await import('../renderer/core/bindings.js');
  const calls = [];
  await watchCapabilities({ doc: { querySelector: () => null }, attempts: 3, sleep: async () => {}, onCaps: (r) => calls.push(r) });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0].caps, { service: null, quota: null, store: null, router: null, cascadeSchema: null, lexical: null });
  assert.deepEqual(calls[0].missing, ['service', 'quota', 'store', 'router', 'cascadeSchema', 'lexical']);
  // alwaysOn feature (no requires) mounts from that apply
  const reg = createFeatureRegistry({ caps: calls[0].caps });
  const m = [];
  reg.register(mk('panel', { settingKey: null, alwaysOn: true, mount: () => { m.push('panel'); return () => {}; } }));
  reg.apply({ enabled: false }, {});
  assert.deepEqual(m, ['panel']);
});

test('watchCapabilities: no fallback apply when disposed', async () => {
  const { watchCapabilities } = await import('../renderer/core/bindings.js');
  const calls = [];
  await watchCapabilities({ doc: { querySelector: () => null }, attempts: 2, isDisposed: () => true, sleep: async () => {}, onCaps: (r) => calls.push(r) });
  assert.equal(calls.length, 0);
});

test('registry: mounted(), registeredKeys(), and unavailable() drops entries of switched-off features', () => {
  const opts = { caps: {} };
  const reg = createFeatureRegistry(opts);
  reg.register(mk('x', { requires: ['store'] }));
  reg.register(mk('p', { settingKey: null, alwaysOn: true }));
  reg.apply(on, {});
  assert.deepEqual(reg.mounted(), ['p']);
  assert.deepEqual(reg.unavailable(), [{ id: 'x', missing: ['store'] }]);
  assert.deepEqual(reg.registeredKeys(), ['a']);
  reg.apply({ enabled: true, a: false }, {});
  assert.deepEqual(reg.unavailable(), []);
  reg.apply({ enabled: false }, {});
  assert.deepEqual(reg.mounted(), ['p']);
});

test('registry: registeredKeys includes extraSettingKeys; extra key change re-mounts live', () => {
  const reg = createFeatureRegistry({ caps: {} });
  let mounts = 0; let unmounts = 0; let seen;
  reg.register(mk('t', { extraSettingKeys: ['x'], mount: (c) => { mounts++; seen = c.settings.x; return () => { unmounts++; }; } }));
  assert.deepEqual(reg.registeredKeys(), ['a', 'x']);
  reg.apply({ ...on, x: true }, {});
  reg.apply({ ...on, x: true }, {});
  assert.equal(mounts, 1);
  reg.apply({ ...on, x: false }, {});
  assert.deepEqual([mounts, unmounts, seen], [2, 1, false]);
  reg.apply({ ...on, x: true }, {});
  assert.deepEqual([mounts, unmounts, seen], [3, 2, true]);
  assert.deepEqual(reg.mounted(), ['t']);
});

test('registry: numeric and string extraSettingKeys re-mount live on value change', () => {
  const reg = createFeatureRegistry({ caps: {} });
  let mounts = 0; let seen = null;
  reg.register(mk('c', { extraSettingKeys: ['sec', 'color'], mount: (ctx) => { mounts++; seen = [ctx.settings.sec, ctx.settings.color]; return () => {}; } }));
  reg.apply({ ...on, sec: 30, color: '#22c55e' }, {});
  reg.apply({ ...on, sec: 30, color: '#22c55e' }, {});
  assert.equal(mounts, 1);
  reg.apply({ ...on, sec: 60, color: '#22c55e' }, {});
  assert.equal(mounts, 2);
  assert.deepEqual(seen, [60, '#22c55e']);
  reg.apply({ ...on, sec: 60, color: '#3b82f6' }, {});
  assert.equal(mounts, 3);
  assert.deepEqual(seen, [60, '#3b82f6']);
});

test('watchCapabilities: trigger appearing after the initial attempts still resolves service and re-reports', async () => {
  const { watchCapabilities } = await import('../renderer/core/bindings.js');
  let present = false;
  const doc = { querySelector: () => (present ? {} : null) };
  const service = {};
  const resolve = () => ({ caps: { service, store: null }, missing: ['store'] });
  const calls = [];
  let slowCalls = 0;
  await watchCapabilities({
    doc, resolve, attempts: 2, sleep: async () => {},
    slowSleep: async () => { slowCalls++; if (slowCalls === 2) present = true; if (slowCalls > 3) await new Promise(() => {}); },
    onCaps: (r) => calls.push({ service: r.caps.service, missing: r.missing }),
  });
  assert.equal(calls.length, 1); // fallback apply with empty caps
  assert.equal(calls[0].service, null);
  // wait for the background loop to find the trigger
  for (let i = 0; i < 20 && calls.length < 2; i++) await new Promise((r) => setImmediate(r));
  assert.equal(calls.length, 2);
  assert.equal(calls[1].service, service);
});

test('rpc: per-call timeoutMs overrides the default (E7)', async () => {
  const rpc = createRpcClient({ host: () => {}, timeoutMs: 1000 });
  const t0 = Date.now();
  await assert.rejects(rpc.call('health', {}, { timeoutMs: 30 }), /TIMEOUT/);
  assert.ok(Date.now() - t0 < 500);
});

test('registry: liveSettingKeys are registered, pushed via onSettings and never remount', () => {
  const reg = createFeatureRegistry({ caps: {} });
  let mounts = 0; const pushed = [];
  reg.register(mk('l', { liveSettingKeys: ['mode'], mount: (c) => { mounts++; c.onSettings((s) => pushed.push(s.mode)); return () => {}; } }));
  assert.deepEqual(reg.registeredKeys(), ['a', 'mode']);
  reg.apply({ ...on, mode: 'x' }, {});
  reg.apply({ ...on, mode: 'y' }, {});
  assert.equal(mounts, 1);
  assert.deepEqual(pushed, ['y']);
});

test('resolveCapabilities: 2.38 single object is service and quota (opts passed through)', () => {
  const calls = [];
  const svc = { retrieveUserQuotaSummary: (a) => { calls.push(a); return 'r'; }, forkConversation() {} };
  const prov = (value, ret) => ({ tag: 10, memoizedProps: { value }, return: ret });
  const doc = { querySelector: () => ({ __reactFiber$x: { tag: 5, return: prov(svc, null) } }) };
  const r = resolveCapabilities(doc);
  assert.equal(r.caps.service, svc);
  assert.equal(r.caps.quota.retrieveUserQuotaSummary({ forceRefresh: true }), 'r');
  assert.deepEqual(calls, [{ forceRefresh: true }]);
  assert.equal(resolveCapabilities(doc).caps.quota, r.caps.quota);
});

test('resolveCapabilities: 2.39 split - conversation client is service, quota from core.cloudCodeService (boolean)', () => {
  const calls = [];
  const cloud = { retrieveUserQuotaSummary: (b) => { calls.push(b); return 'q'; } };
  const client = { forkConversation() {}, startCascade() {} };
  const prov = (value, ret) => ({ tag: 10, memoizedProps: { value }, return: ret });
  const chain = prov({ other: 1 }, prov({ core: { cloudCodeService: cloud }, editor: {} }, prov(client, null)));
  const doc = { querySelector: () => ({ __reactFiber$x: { tag: 5, return: chain } }) };
  const r = resolveCapabilities(doc);
  assert.equal(r.caps.service, client);
  assert.equal(r.caps.quota.retrieveUserQuotaSummary({ forceRefresh: true }), 'q');
  assert.equal(r.caps.quota.retrieveUserQuotaSummary({}), 'q');
  assert.equal(r.caps.quota.retrieveUserQuotaSummary(), 'q');
  assert.deepEqual(calls, [true, false, false]);
  assert.equal(resolveCapabilities(doc).caps.quota, r.caps.quota);
  // quota-only holder without conversation client: service stays missing
  const doc2 = { querySelector: () => ({ __reactFiber$x: { tag: 5, return: prov({ core: { cloudCodeService: cloud } }, null) } }) };
  const r2 = resolveCapabilities(doc2);
  assert.equal(r2.caps.service, null);
  assert.ok(r2.caps.quota);
});

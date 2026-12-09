import test from 'node:test';
import assert from 'node:assert/strict';
import { createNativeScopeRequester } from '../renderer/core/native-bridge.js';

const mk = (impl, scope = {}) => {
  let t = 0;
  const calls = [];
  const rpc = { call: (...a) => { calls.push(a); return impl(); } };
  return { calls, scope, clock: { advance: (ms) => { t += ms; } }, request: createNativeScopeRequester({ rpc, scope, now: () => t, retryMs: 1000, timeoutMs: 77 }) };
};

test('one rpc call while in flight, resolves true on ok', async () => {
  const m = mk(async () => ({ ok: true, keys: 5 }));
  const p1 = m.request();
  const p2 = m.request();
  assert.equal(p1, p2);
  assert.equal(await p1, true);
  assert.equal(m.calls.length, 1);
  assert.deepEqual(m.calls[0], ['native.exposeScope', {}, { timeoutMs: 77 }]);
});

test('failure backs off for retryMs then retries', async () => {
  const m = mk(async () => ({ ok: false, error: 'NO_SCOPE' }));
  assert.equal(await m.request(), false);
  assert.equal(m.request(), null);
  m.clock.advance(999);
  assert.equal(m.request(), null);
  m.clock.advance(2);
  assert.equal(await m.request(), false);
  assert.equal(m.calls.length, 2);
});

test('rpc rejection resolves false and never rejects', async () => {
  const m = mk(async () => { throw new Error('TIMEOUT'); });
  assert.equal(await m.request(), false);
  assert.equal(m.request(), null);
});

test('returns null when the scope global is already present', () => {
  const m = mk(async () => ({ ok: true }), { __agyLiteNativeScope: {} });
  assert.equal(m.request(), null);
  assert.equal(m.calls.length, 0);
});

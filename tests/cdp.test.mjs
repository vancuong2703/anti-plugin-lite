import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readDevToolsPort, isHubTarget, isLoopbackWs, createHost } from '../lib/cdp.mjs';
const tmpDirs = [];const mkTmp = (prefix) => { const d = fs.mkdtempSync(prefix); tmpDirs.push(d); return d; };test.after(() => { for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true }); });

test('readDevToolsPort', () => {
  const d = mkTmp(path.join(os.tmpdir(), 'agy-cdp-'));
  const f = path.join(d, 'p');
  fs.writeFileSync(f, '59382\n/devtools/browser/x');
  assert.equal(readDevToolsPort(f), 59382);
  assert.equal(readDevToolsPort(path.join(d, 'missing')), null);
  fs.writeFileSync(f, 'abc');
  assert.equal(readDevToolsPort(f), null);
});

test('isHubTarget', () => {
  assert.equal(isHubTarget({ type: 'page', url: 'https://127.0.0.1:1234/c/abc', title: 'Antigravity' }), true);
  assert.equal(isHubTarget({ type: 'page', url: 'https://127.0.0.1:1234/c/abc', title: '(3) Antigravity' }), true);
  assert.equal(isHubTarget({ type: 'page', url: 'http://127.0.0.1:63292/c/abc', title: 'Phiên làm việc 4 - anti-mode-frontend - Antigravity' }), true);
  assert.equal(isHubTarget({ type: 'page', url: 'http://127.0.0.1:63292/', title: '(2) My Chat - repo - Antigravity' }), true);
  assert.equal(isHubTarget({ type: 'iframe', url: 'plugin://swarm--x', title: 'Antigravity' }), false);
  assert.equal(isHubTarget({ type: 'page', url: 'plugin://swarm--x', title: 'Antigravity' }), false);
  assert.equal(isHubTarget({ type: 'page', url: 'devtools://devtools/x', title: 'DevTools' }), false);
  assert.equal(isHubTarget({ type: 'iframe', url: 'https://127.0.0.1:1234/c/abc', title: 'Antigravity' }), false);
  assert.equal(isHubTarget({ type: 'page', url: 'http://evil.example/c/abc', title: 'Chat - Antigravity' }), false);
});

function fakeCdp() {
  const sent = []; const handlers = {};
  return {
    sent, handlers,
    send: async (method, params) => { sent.push({ method, params }); return {}; },
    on: (ev, fn) => { (handlers[ev] ||= []).push(fn); },
    emit(ev, p) { for (const fn of handlers[ev] || []) fn(p); },
    close() { this.closed = true; },
  };
}
const target = { id: 'T1', type: 'page', url: 'https://127.0.0.1:1/c/a', title: 'Antigravity', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/T1' };
const mkHost = (cdp, dispatch, extra = {}) => {
  const d = mkTmp(path.join(os.tmpdir(), 'agy-cdp-'));
  const portFile = path.join(d, 'p'); fs.writeFileSync(portFile, '1234\nx');
  return createHost({ portFile, getSource: () => 'SRC', dispatch, pollMs: 10, connect: async () => cdp, listTargets: async () => [target], ...extra });
};
const until = async (fn) => { for (let i = 0; i < 200 && !fn(); i++) await new Promise(r => setTimeout(r, 5)); };
const mainCtx = (id, extra = {}) => ({ context: { id, origin: 'https://127.0.0.1:1', auxData: { isDefault: true, frameId: 'T1', ...extra } } });
const decode = (expr, id) => JSON.parse(JSON.parse(new RegExp(`\\(${id},(.*)\\)$`).exec(expr)[1]));

test('host attaches in order and handles bindings', async () => {
  const cdp = fakeCdp();
  const host = mkHost(cdp, async (m) => { if (m === 'boom') throw new Error('bad'); return { m }; });
  host.start();
  await until(() => cdp.sent.length >= 8);
  assert.deepEqual(cdp.sent.map(s => s.method), ['Runtime.enable', 'Runtime.addBinding', 'Page.enable', 'Page.getFrameTree', 'Page.addScriptToEvaluateOnNewDocument', 'Runtime.evaluate', 'Runtime.addBinding', 'Page.createIsolatedWorld']);
  cdp.emit('Runtime.executionContextCreated', mainCtx(7));
  assert.deepEqual(cdp.sent[1].params, { name: '__agyLiteHost' });
  const call = async (payload) => {
    const n = cdp.sent.length;
    cdp.emit('Runtime.bindingCalled', { name: '__agyLiteHost', payload, executionContextId: 7 });
    await until(() => cdp.sent.length > n);
    return cdp.sent[n];
  };
  const ok = await call(JSON.stringify({ id: 1, method: 'x', params: {} }));
  assert.equal(ok.params.contextId, 7);
  assert.deepEqual(decode(ok.params.expression, 1), { ok: true, result: { m: 'x' } });
  const err = await call(JSON.stringify({ id: 2, method: 'boom' }));
  assert.deepEqual(decode(err.params.expression, 2), { ok: false, error: 'bad' });
  const big = await call(JSON.stringify({ id: 3, method: 'x', params: { s: 'a'.repeat(512 * 1024) } }));
  assert.deepEqual(decode(big.params.expression, 3), { ok: false, error: 'PAYLOAD_TOO_LARGE' });
  host.stop();
  assert.equal(cdp.closed, true);
});

test('host re-attaches after socket close', async () => {
  const cdp = fakeCdp();
  let connects = 0;
  const host = mkHost(cdp, async () => 1, { connect: async () => { connects++; return cdp; } });
  host.start();
  await until(() => connects === 1 && cdp.sent.length >= 8);
  cdp.emit('close');
  await until(() => connects === 2);
  host.stop();
  assert.equal(connects, 2);
});

async function attached(extraHost = {}) {
  const cdp = fakeCdp();
  cdp.send = async (method, params) => { cdp.sent.push({ method, params }); return method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'T1' } } } : {}; };
  const host = mkHost(cdp, async (m) => ({ m }), extraHost);
  host.start();
  await until(() => cdp.sent.length >= 8);
  const call = async (contextId, id) => {
    const n = cdp.sent.length;
    cdp.emit('Runtime.bindingCalled', { name: '__agyLiteHost', payload: JSON.stringify({ id, method: 'x', params: {} }), executionContextId: contextId });
    await new Promise(r => setTimeout(r, 30));
    return cdp.sent.slice(n);
  };
  return { cdp, host, call };
}

test('binding calls only from the top frame main world are answered, into that context', async () => {
  const { cdp, host, call } = await attached();
  cdp.emit('Runtime.executionContextCreated', mainCtx(7));
  cdp.emit('Runtime.executionContextCreated', mainCtx(8, { frameId: 'CHILD' })); // iframe default world
  cdp.emit('Runtime.executionContextCreated', mainCtx(9, { isDefault: false })); // isolated world of the main frame
  cdp.emit('Runtime.executionContextCreated', { context: { id: 10, origin: 'https://evil.example', auxData: { isDefault: true, frameId: 'T1' } } });
  assert.deepEqual(await call(8, 1), []);
  assert.deepEqual(await call(9, 2), []);
  assert.deepEqual(await call(10, 3), []);
  assert.deepEqual(await call(99, 4), []);
  const ok = await call(7, 5);
  assert.equal(ok.length, 1);
  assert.equal(ok[0].params.contextId, 7);
  assert.deepEqual(decode(ok[0].params.expression, 5), { ok: true, result: { m: 'x' } });
  host.stop();
});

test('contexts cleared then a new main context: old ids are dropped, new one works', async () => {
  const { cdp, host, call } = await attached();
  cdp.emit('Runtime.executionContextCreated', mainCtx(7));
  assert.equal((await call(7, 1)).length, 1);
  cdp.emit('Runtime.executionContextsCleared');
  assert.deepEqual(await call(7, 2), []);
  cdp.emit('Runtime.executionContextCreated', mainCtx(21));
  const r = await call(21, 3);
  assert.equal(r.length, 1);
  assert.equal(r[0].params.contextId, 21);
  cdp.emit('Runtime.executionContextDestroyed', { executionContextId: 21 });
  assert.deepEqual(await call(21, 4), []);
  host.stop();
});

test('refuses a non-loopback webSocketDebuggerUrl', async () => {
  const cdp = fakeCdp();
  let connects = 0;
  const bad = { ...target, webSocketDebuggerUrl: 'ws://evil.example:1/devtools/page/T1' };
  const host = mkHost(cdp, async () => 1, { connect: async () => { connects++; return cdp; }, listTargets: async () => [bad] });
  host.start();
  await new Promise(r => setTimeout(r, 60));
  host.stop();
  assert.equal(connects, 0);
  assert.equal(isLoopbackWs('ws://localhost:5/x'), true);
  assert.equal(isLoopbackWs('ws://[::1]:5/x'), true);
  assert.equal(isLoopbackWs('wss://127.0.0.1:5/x'), false);
  assert.equal(isLoopbackWs('ws://127.0.0.1.evil.com/x'), false);
  assert.equal(isLoopbackWs('garbage'), false);
});

test('oversized or unserializable replies become errors (I6)', async () => {
  const cdp = fakeCdp();
  cdp.send = async (method, params) => { cdp.sent.push({ method, params }); return method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'T1' } } } : {}; };
  const host = mkHost(cdp, async (m) => (m === 'huge' ? 'x'.repeat(5 * 1024 * 1024) : 10n));
  host.start();
  await until(() => cdp.sent.length >= 8);
  cdp.emit('Runtime.executionContextCreated', mainCtx(7));
  const call = async (id, method) => {
    const n = cdp.sent.length;
    cdp.emit('Runtime.bindingCalled', { name: '__agyLiteHost', payload: JSON.stringify({ id, method }), executionContextId: 7 });
    await until(() => cdp.sent.length > n);
    return cdp.sent[n];
  };
  const big = await call(1, 'huge');
  assert.ok(big.params.expression.length < 1000);
  assert.deepEqual(decode(big.params.expression, 1), { ok: false, error: 'REPLY_TOO_LARGE' });
  const bigint = await call(2, 'bigint');
  assert.deepEqual(decode(bigint.params.expression, 2), { ok: false, error: 'REPLY_UNSERIALIZABLE' });
  host.stop();
});

test('native.exposeScope goes to exposeNative, is cached per context and retried after 30 s on failure', async () => {
  let t = 1000;
  const results = [{ ok: false, error: 'NO_SCOPE' }, { ok: true, keys: 17000 }];
  const exposeCalls = [];
  const exposeNative = async (client, contextId) => { exposeCalls.push(contextId); return results[Math.min(exposeCalls.length - 1, results.length - 1)]; };
  const dispatched = [];
  const cdp = fakeCdp();
  cdp.send = async (method, params) => { cdp.sent.push({ method, params }); return method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'T1' } } } : {}; };
  const host = mkHost(cdp, async (m) => { dispatched.push(m); return null; }, { exposeNative, now: () => t });
  host.start();
  await until(() => cdp.sent.length >= 8);
  cdp.emit('Runtime.executionContextCreated', mainCtx(7));
  const call = async (id) => {
    const n = cdp.sent.length;
    cdp.emit('Runtime.bindingCalled', { name: '__agyLiteHost', payload: JSON.stringify({ id, method: 'native.exposeScope', params: {} }), executionContextId: 7 });
    await until(() => cdp.sent.length > n);
    return decode(cdp.sent[n].params.expression, id);
  };
  assert.deepEqual(await call(1), { ok: true, result: { ok: false, error: 'NO_SCOPE' } });
  t += 29000;
  assert.deepEqual(await call(2), { ok: true, result: { ok: false, error: 'NO_SCOPE' } });
  assert.equal(exposeCalls.length, 1);
  t += 2000; // > 30 s since the failure
  assert.deepEqual(await call(3), { ok: true, result: { ok: true, keys: 17000 } });
  assert.equal(exposeCalls.length, 2);
  t += 3600000; // success is cached forever
  assert.deepEqual(await call(4), { ok: true, result: { ok: true, keys: 17000 } });
  assert.equal(exposeCalls.length, 2);
  assert.deepEqual(dispatched, []);
  cdp.emit('Runtime.executionContextsCleared');
  cdp.emit('Runtime.executionContextCreated', mainCtx(7));
  await call(5);
  assert.equal(exposeCalls.length, 3);
  assert.deepEqual(exposeCalls, [7, 7, 7]);
  host.stop();
});

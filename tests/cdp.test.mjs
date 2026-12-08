import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readDevToolsPort, isHubTarget, createHost } from '../lib/cdp.mjs';

test('readDevToolsPort', () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cdp-'));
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
  assert.equal(isHubTarget({ type: 'iframe', url: 'plugin://swarm--x', title: 'Antigravity' }), false);
  assert.equal(isHubTarget({ type: 'page', url: 'plugin://swarm--x', title: 'Antigravity' }), false);
  assert.equal(isHubTarget({ type: 'page', url: 'devtools://devtools/x', title: 'DevTools' }), false);
  assert.equal(isHubTarget({ type: 'iframe', url: 'https://127.0.0.1:1234/c/abc', title: 'Antigravity' }), false);
});

function fakeCdp() {
  const sent = []; const handlers = {};
  return {
    sent, handlers,
    send: async (method, params) => { sent.push({ method, params }); return {}; },
    on: (ev, fn) => { handlers[ev] = fn; },
    close() { this.closed = true; },
  };
}
const target = { id: 'T1', type: 'page', url: 'https://127.0.0.1:1/c/a', title: 'Antigravity', webSocketDebuggerUrl: 'ws://x' };
const mkHost = (cdp, dispatch, extra = {}) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cdp-'));
  const portFile = path.join(d, 'p'); fs.writeFileSync(portFile, '1234\nx');
  return createHost({ portFile, getSource: () => 'SRC', dispatch, pollMs: 10, connect: async () => cdp, listTargets: async () => [target], ...extra });
};
const until = async (fn) => { for (let i = 0; i < 200 && !fn(); i++) await new Promise(r => setTimeout(r, 5)); };
const decode = (expr, id) => JSON.parse(JSON.parse(new RegExp(`\\(${id},(.*)\\)$`).exec(expr)[1]));

test('host attaches in order and handles bindings', async () => {
  const cdp = fakeCdp();
  const host = mkHost(cdp, async (m) => { if (m === 'boom') throw new Error('bad'); return { m }; });
  host.start();
  await until(() => cdp.sent.length >= 5);
  assert.deepEqual(cdp.sent.map(s => s.method), ['Runtime.enable', 'Runtime.addBinding', 'Page.enable', 'Page.addScriptToEvaluateOnNewDocument', 'Runtime.evaluate']);
  assert.deepEqual(cdp.sent[1].params, { name: '__agyLiteHost' });
  const call = async (payload) => {
    const n = cdp.sent.length;
    cdp.handlers['Runtime.bindingCalled']({ name: '__agyLiteHost', payload, executionContextId: 7 });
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
  await until(() => connects === 1 && cdp.sent.length >= 5);
  cdp.handlers.close();
  await until(() => connects === 2);
  host.stop();
  assert.equal(connects, 2);
});

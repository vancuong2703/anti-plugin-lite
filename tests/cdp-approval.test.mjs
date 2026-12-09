import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHost, APPROVAL_BINDING, APPROVAL_WORLD } from '../lib/cdp.mjs';

const tmpDirs = [];
test.after(() => { for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true }); });

const target = { id: 'T1', type: 'page', url: 'https://127.0.0.1:1/c/a', title: 'Antigravity', webSocketDebuggerUrl: 'ws://127.0.0.1:1/devtools/page/T1' };
const until = async (fn, n = 400) => { for (let i = 0; i < n && !fn(); i++) await new Promise((r) => setTimeout(r, 5)); };
const ORIGIN = 'https://127.0.0.1:1';

function fakeCdp({ worldIds = [50, 60, 70], evaluate } = {}) {
  const sent = []; const handlers = {};
  let w = 0;
  const cdp = {
    sent, handlers,
    async send(method, params) {
      sent.push({ method, params });
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'T1' } } };
      if (method === 'Page.createIsolatedWorld') return { executionContextId: worldIds[w++] };
      if (method === 'Runtime.evaluate' && params?.contextId !== undefined && evaluate) return evaluate(params);
      if (method === 'Runtime.evaluate' && params?.contextId !== undefined) return { result: { type: 'boolean', value: true } };
      return {};
    },
    on: (ev, fn) => { (handlers[ev] ||= []).push(fn); },
    emit(ev, p) { for (const fn of handlers[ev] || []) fn(p); },
    close() { this.closed = true; },
  };
  return cdp;
}

async function setup(opts = {}, hostOpts = {}) {
  const cdp = fakeCdp(opts);
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cdpa-')); tmpDirs.push(d);
  const portFile = path.join(d, 'p'); fs.writeFileSync(portFile, '1234\nx');
  const host = createHost({
    portFile, getSource: () => 'SRC', dispatch: async () => null, pollMs: 10,
    connect: async () => cdp, listTargets: async () => [target], inAppWaitMs: 80, ...hostOpts,
  });
  host.start();
  await until(() => cdp.sent.some((s) => s.method === 'Page.createIsolatedWorld'));
  return { cdp, host };
}

const world = (id, extra = {}, aux = {}) => ({ context: { id, origin: ORIGIN, name: APPROVAL_WORLD, auxData: { isDefault: false, type: 'isolated', frameId: 'T1', ...aux }, ...extra } });
const main = (id) => ({ context: { id, origin: ORIGIN, name: '', auxData: { isDefault: true, type: 'default', frameId: 'T1' } } });
const cardEvals = (cdp) => cdp.sent.filter((s) => s.method === 'Runtime.evaluate' && s.params?.contextId !== undefined && /"binding":"__agyLiteApproval"/.test(s.params.expression));
const reqIdOf = (s) => /"id":"([^"]+)"/.exec(s.params.expression)[1];
const answer = (cdp, contextId, id, choice, name = APPROVAL_BINDING) => cdp.emit('Runtime.bindingCalled', { name, executionContextId: contextId, payload: JSON.stringify({ id, choice }) });
const settled = (p) => Promise.race([p.then((v) => ({ v }), (e) => ({ e })), new Promise((r) => setTimeout(() => r('pending'), 30))]);

const REQ = { kind: 'path', title: 'T', message: 'M', detail: 'D', choices: ['once', 'deny'], lang: 'vi' };

test('attach sets up the approval binding (by world name) and an isolated world in the top frame', async () => {
  const { cdp, host } = await setup();
  const ab = cdp.sent.find((s) => s.method === 'Runtime.addBinding' && s.params.name === APPROVAL_BINDING);
  assert.deepEqual(ab.params, { name: '__agyLiteApproval', executionContextName: 'agy-lite-approval' });
  const iw = cdp.sent.find((s) => s.method === 'Page.createIsolatedWorld');
  assert.deepEqual(iw.params, { frameId: 'T1', worldName: 'agy-lite-approval' });
  assert.ok(cdp.sent.indexOf(ab) < cdp.sent.indexOf(iw), 'binding exists before the world is created');
  // The main-world binding is unchanged (no context name: the page's own world).
  assert.deepEqual(cdp.sent.find((s) => s.method === 'Runtime.addBinding').params, { name: '__agyLiteHost' });
  host.stop();
});

test('showInApp evaluates the card in the isolated world and resolves with the user choice', async () => {
  const { cdp, host } = await setup();
  cdp.emit('Runtime.executionContextCreated', main(7));
  cdp.emit('Runtime.executionContextCreated', world(50));
  const p = host.showInApp(REQ);
  await until(() => cardEvals(cdp).length === 1);
  const ev = cardEvals(cdp)[0];
  assert.equal(ev.params.contextId, 50);
  assert.equal(ev.params.returnByValue, true);
  assert.match(ev.params.expression, /"title":"T"/);
  assert.equal(await settled(p), 'pending');
  answer(cdp, 50, reqIdOf(ev), 'once');
  assert.deepEqual(await settled(p), { v: 'once' });
  host.stop();
});

test('only the isolated world we created, in the top frame, on loopback, can answer', async () => {
  const { cdp, host } = await setup();
  cdp.emit('Runtime.executionContextCreated', main(7));
  cdp.emit('Runtime.executionContextCreated', world(50));
  cdp.emit('Runtime.executionContextCreated', world(51, {}, { frameId: 'CHILD' })); // iframe, same world name
  cdp.emit('Runtime.executionContextCreated', world(52, { name: 'other-world' })); // wrong world name, top frame
  cdp.emit('Runtime.executionContextCreated', world(53)); // same name but not the id we created (e.g. an extension)
  cdp.emit('Runtime.executionContextCreated', world(54, { origin: 'https://evil.example' }));
  const p = host.showInApp(REQ);
  await until(() => cardEvals(cdp).length === 1);
  const id = reqIdOf(cardEvals(cdp)[0]);
  answer(cdp, 7, id, 'once'); // main world (page scripts)
  answer(cdp, 51, id, 'once');
  answer(cdp, 52, id, 'once');
  answer(cdp, 53, id, 'once');
  answer(cdp, 54, id, 'once');
  answer(cdp, 999, id, 'once');
  answer(cdp, 50, id, 'once', '__agyLiteHost'); // right world, wrong binding name
  answer(cdp, 50, 'wrong-id', 'once');
  answer(cdp, 50, id, 'always'); // not offered
  cdp.emit('Runtime.bindingCalled', { name: APPROVAL_BINDING, executionContextId: 50, payload: 'x'.repeat(5000) });
  cdp.emit('Runtime.bindingCalled', { name: APPROVAL_BINDING, executionContextId: 50, payload: '{bad json' });
  assert.equal(await settled(p), 'pending');
  answer(cdp, 50, id, 'deny');
  assert.deepEqual(await settled(p), { v: 'deny' });
  host.stop();
});

test('approval answers never reach the RPC dispatcher, and the main-world binding ignores the isolated world', async () => {
  const calls = [];
  const { cdp, host } = await setup({}, { dispatch: async (m) => { calls.push(m); return 1; } });
  cdp.emit('Runtime.executionContextCreated', world(50));
  cdp.emit('Runtime.bindingCalled', { name: '__agyLiteHost', executionContextId: 50, payload: JSON.stringify({ id: 1, method: 'settings.get' }) });
  cdp.emit('Runtime.bindingCalled', { name: APPROVAL_BINDING, executionContextId: 50, payload: JSON.stringify({ id: 1, method: 'settings.get' }) });
  await new Promise((r) => setTimeout(r, 30));
  assert.deepEqual(calls, []);
  host.stop();
});

test('NO_INAPP when no usable isolated world appears in time', async () => {
  const { cdp, host } = await setup();
  cdp.emit('Runtime.executionContextCreated', world(51, {}, { frameId: 'CHILD' }));
  const t0 = Date.now();
  await assert.rejects(host.showInApp(REQ), (e) => e.message === 'NO_INAPP' && e.code === 'NO_INAPP');
  assert.ok(Date.now() - t0 >= 70, 'waited for the world');
  assert.equal(cardEvals(cdp).length, 0);
  host.stop();
});

test('NO_INAPP with nothing attached at all, and a late world is still used within the wait', async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-cdpa-')); tmpDirs.push(d);
  const lone = createHost({ portFile: path.join(d, 'missing'), getSource: () => '', dispatch: async () => null, inAppWaitMs: 40 });
  await assert.rejects(lone.showInApp(REQ), /NO_INAPP/);

  const { cdp, host } = await setup({}, { inAppWaitMs: 1000 });
  const p = host.showInApp(REQ);
  await new Promise((r) => setTimeout(r, 20));
  cdp.emit('Runtime.executionContextCreated', world(50));
  await until(() => cardEvals(cdp).length === 1);
  answer(cdp, 50, reqIdOf(cardEvals(cdp)[0]), 'once');
  assert.deepEqual(await settled(p), { v: 'once' });
  host.stop();
});

test('NO_INAPP when the card cannot be mounted (exception or not true)', async () => {
  for (const evaluate of [
    () => ({ exceptionDetails: { text: 'boom' } }),
    () => ({ result: { type: 'boolean', value: false } }),
    () => { throw new Error('CDP_TIMEOUT:Runtime.evaluate'); },
  ]) {
    const { cdp, host } = await setup({ evaluate });
    cdp.emit('Runtime.executionContextCreated', world(50));
    await assert.rejects(host.showInApp(REQ), /NO_INAPP/);
    host.stop();
  }
});

test('top-frame navigation re-creates the world; the old one stops counting and its card is denied', async () => {
  const { cdp, host } = await setup();
  cdp.emit('Runtime.executionContextCreated', world(50));
  const p = host.showInApp(REQ);
  await until(() => cardEvals(cdp).length === 1);
  const oldId = reqIdOf(cardEvals(cdp)[0]);
  cdp.emit('Runtime.executionContextsCleared');
  cdp.emit('Page.frameNavigated', { frame: { id: 'T1', url: 'https://127.0.0.1:1/c/b' } });
  assert.deepEqual(await settled(p), { v: 'deny' }, 'pending card on a destroyed world is denied');
  await until(() => cdp.sent.filter((s) => s.method === 'Page.createIsolatedWorld').length === 2);
  const creates = cdp.sent.filter((s) => s.method === 'Page.createIsolatedWorld');
  assert.equal(creates.length, 2);
  assert.deepEqual(creates[1].params, { frameId: 'T1', worldName: 'agy-lite-approval' });
  // Child-frame navigations do not re-create anything.
  cdp.emit('Page.frameNavigated', { frame: { id: 'CHILD', parentId: 'T1', url: 'https://x' } });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(cdp.sent.filter((s) => s.method === 'Page.createIsolatedWorld').length, 2);
  // The old context id (50) no longer answers; the new world (60) does.
  cdp.emit('Runtime.executionContextCreated', world(50));
  cdp.emit('Runtime.executionContextCreated', world(60));
  const p2 = host.showInApp(REQ);
  await until(() => cardEvals(cdp).length === 2);
  const ev2 = cardEvals(cdp)[1];
  assert.equal(ev2.params.contextId, 60);
  const id2 = reqIdOf(ev2);
  answer(cdp, 50, id2, 'once');
  answer(cdp, 60, oldId, 'once');
  assert.equal(await settled(p2), 'pending');
  answer(cdp, 60, id2, 'once');
  assert.deepEqual(await settled(p2), { v: 'once' });
  host.stop();
});

test('the isolated world being destroyed denies its pending card', async () => {
  const { cdp, host } = await setup();
  cdp.emit('Runtime.executionContextCreated', world(50));
  const p = host.showInApp(REQ);
  await until(() => cardEvals(cdp).length === 1);
  cdp.emit('Runtime.executionContextDestroyed', { executionContextId: 50 });
  assert.deepEqual(await settled(p), { v: 'deny' });
  host.stop();
});

test('a card left unanswered times out as deny and is removed from the page', async () => {
  const { cdp, host } = await setup({}, { approvalTimeoutMs: 60 });
  cdp.emit('Runtime.executionContextCreated', world(50));
  const p = host.showInApp(REQ);
  await until(() => cardEvals(cdp).length === 1);
  const id = reqIdOf(cardEvals(cdp)[0]);
  assert.deepEqual(await p.then((v) => ({ v })), { v: 'deny' });
  await until(() => cdp.sent.some((s) => s.method === 'Runtime.evaluate' && s.params?.contextId === 50 && s.params.expression.includes('__agyLiteApprovalCards') && s.params.expression.includes(id) && !s.params.expression.includes('"binding"')));
  assert.ok(cdp.sent.some((s) => s.method === 'Runtime.evaluate' && s.params?.contextId === 50 && s.params.expression.includes('__agyLiteApprovalCards') && !s.params.expression.includes('"binding"')));
  host.stop();
});

test('host.stop() denies pending cards', async () => {
  const { cdp, host } = await setup();
  cdp.emit('Runtime.executionContextCreated', world(50));
  const p = host.showInApp(REQ);
  await until(() => cardEvals(cdp).length === 1);
  host.stop();
  assert.deepEqual(await settled(p), { v: 'deny' });
});

test('m2: the card carries its own expiry, and a failed mount is cancelled in the page', async () => {
  const { cdp, host } = await setup({}, { approvalTimeoutMs: 1000 });
  cdp.emit('Runtime.executionContextCreated', world(50));
  const p = host.showInApp(REQ);
  await until(() => cardEvals(cdp).length === 1);
  assert.match(cardEvals(cdp)[0].params.expression, /"expiresInMs":6000/);
  answer(cdp, 50, reqIdOf(cardEvals(cdp)[0]), 'deny');
  await p;
  host.stop();

  for (const evaluate of [() => ({ exceptionDetails: { text: 'boom' } }), () => ({ result: { type: 'boolean', value: false } })]) {
    const s = await setup({ evaluate: (params) => (params.expression.includes('"binding"') ? evaluate() : {}) });
    s.cdp.emit('Runtime.executionContextCreated', world(50));
    await assert.rejects(s.host.showInApp(REQ), /NO_INAPP/);
    const id = reqIdOf(cardEvals(s.cdp)[0]);
    await until(() => s.cdp.sent.some((x) => x.method === 'Runtime.evaluate' && x.params?.contextId === 50 && x.params.expression.includes('__agyLiteApprovalCards') && x.params.expression.includes(id) && !x.params.expression.includes('"binding"')));
    assert.ok(s.cdp.sent.some((x) => x.method === 'Runtime.evaluate' && !x.params.expression.includes('"binding"') && x.params.expression.includes(id)), 'cancel sent');
    s.host.stop();
  }
});

test('N3: showInApp respects a smaller per-request timeoutMs', async () => {
  const { cdp, host } = await setup({}, { approvalTimeoutMs: 5000 });
  cdp.emit('Runtime.executionContextCreated', world(50));
  const p = host.showInApp({ ...REQ, timeoutMs: 40 });
  await until(() => cardEvals(cdp).length === 1);
  assert.match(cardEvals(cdp)[0].params.expression, /"expiresInMs":5040/);
  assert.deepEqual(await p.then((v) => ({ v })), { v: 'deny' });
  host.stop();
});

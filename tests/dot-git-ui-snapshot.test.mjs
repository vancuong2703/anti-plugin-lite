import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { UI_SNAPSHOT_REGIONS, MAX_CONTEXT_CHARS, buildUiSnapshotExpression, sanitizeSnapshotPayload, captureLiveUiSnapshot } from '../lib/dot-git-ui-snapshot.mjs';
import { hasSecret } from '../scripts/dot-review-mcp.mjs';

function browserFixture() {
  const make = (tag, text = '', blocked = false, children = []) => ({
    tagName:tag, childNodes:[{ nodeType:3, nodeValue:text }], children, attributes:[],
    closest:()=>blocked, matches:()=>tag === 'BUTTON', getAttribute:()=>null,
    getBoundingClientRect:()=>({ x:1, y:2, width:100, height:30 }),
  });
  const root = make('DIV', 'private root prose', false, [
    make('BUTTON', 'Send'), make('BUTTON', 'Private conversation title'),
    make('TEXTAREA', 'private draft', true), make('DIV', 'private message', true),
    make('BUTTON', 'person@example.com C:\\Users\\name\\file'),
    ...Array.from({ length:60 }, () => make('DIV', 'private prose')),
  ]);
  root.parentElement = root;
  const style = { getPropertyValue:()=> 'rgb(1, 2, 3)', fontFamily:'sans-serif', color:'white' };
  return { document:{ documentElement:{}, querySelector:()=>root }, getComputedStyle:()=>style,
    innerWidth:1000, innerHeight:700, devicePixelRatio:2, matchMedia:()=>({ matches:true }) };
}

test('snapshot expressions are self-contained, bounded and never collect prose or input values', () => {
  assert.ok(Object.isFrozen(UI_SNAPSHOT_REGIONS));
  assert.equal(MAX_CONTEXT_CHARS, 6000);
  for (const region of UI_SNAPSHOT_REGIONS) {
    const expr = buildUiSnapshotExpression(region);
    assert.ok(expr.includes('[data-testid="conversation-view"]'));
    assert.ok(expr.includes('.agy-es-dtext'));
    const payload = vm.runInNewContext(expr, browserFixture());
    assert.equal(payload.nodes.length, 45);
    assert.equal(payload.nodes[1].label, 'Send');
    assert.equal(payload.nodes[2].label, undefined);
    assert.equal(payload.viewport.dpr, 2);
    assert.equal(payload.colorScheme, 'dark');
    assert.ok(!JSON.stringify(payload).includes('private'));
    assert.ok(!JSON.stringify(payload).includes('@'));
    assert.ok(!JSON.stringify(payload).includes('C:'));
  }
  assert.throws(() => buildUiSnapshotExpression('chat'));
});

test('snapshot sanitizer redacts home paths, strips controls, bounds valid JSON and rejects secrets before truncation', () => {
  const result = sanitizeSnapshotPayload({ paths:['C:\\Users\\Alice\\file', '/Users/Bob/file', '/home/carol/file'], text:'a\x00b\n\tc' });
  assert.deepEqual(JSON.parse(result.context).paths, ['~\\file','~/file','~/file']);
  assert.equal(JSON.parse(result.context).text, 'ab\n\tc');
  assert.equal(result.bytes, Buffer.byteLength(result.context, 'utf8'));
  assert.equal(result.truncated, false);
  for (const raw of [{ text:'😀'.repeat(100) }, { nodes:Array(60).fill({ tag:'div' }) }]) {
    const shortened = sanitizeSnapshotPayload(raw, { maxChars:80 });
    assert.ok(shortened.context.length <= 80);
    assert.doesNotThrow(() => JSON.parse(shortened.context));
    assert.equal(shortened.truncated, true);
  }
  assert.throws(() => sanitizeSnapshotPayload({ text:'x'.repeat(5000) + ' password=abc' }, { hasSecretFn:hasSecret }), /secret/);
});

const target = { type:'page', title:'Antigravity', url:'http://localhost:123/c/chat', webSocketDebuggerUrl:'ws://127.0.0.1:123/devtools/page/1' };
function captureFixture(extra = {}) {
  let closed = 0;
  const calls = [];
  return { calls, closed:()=>closed, options:{ region:'overview', readPort:()=>123,
    fetchFn:async () => ({ ok:true, json:async () => [target] }),
    connect:async () => ({ send:async (...args) => { calls.push(args); return { result:{ value:{ nodes:[], viewport:{ w:100 } } } }; }, close:()=>{ closed++; } }), ...extra } };
}

test('live capture evaluates read-only on hub and closes CDP', async () => {
  const f = captureFixture();
  const result = await captureLiveUiSnapshot(f.options);
  assert.equal(result.ok, true);
  assert.equal(result.region, 'overview');
  assert.equal(result.env.platform, process.platform);
  assert.equal(f.calls[0][0], 'Runtime.evaluate');
  assert.equal(f.calls[0][1].throwOnSideEffect, true);
  assert.equal(f.calls[0][1].returnByValue, true);
  assert.equal(f.closed(), 1);
});

test('missing port, network, non-hub, remote websocket and CDP failures return safe unavailable response', async () => {
  for (const extra of [
    { readPort:()=>null }, { readPort:()=>{ throw Error('private OS path'); } },
    { fetchFn:async () => { throw Error('private network'); } },
    { fetchFn:async () => ({ ok:false }) }, { isHub:()=>false },
    { fetchFn:async () => ({ ok:true, json:async () => [{ ...target, webSocketDebuggerUrl:'ws://remote.example/a' }] }) },
    { connect:async () => { throw Error('private CDP error'); } },
  ]) {
    const result = await captureLiveUiSnapshot(captureFixture(extra).options);
    assert.equal(result.status, 'unavailable');
    assert.ok(!JSON.stringify(result).includes('private'));
  }
  let closed = false;
  const f = captureFixture({ connect:async () => ({ send:async () => { throw Error('private'); }, close:()=>{ closed = true; } }) });
  assert.equal((await captureLiveUiSnapshot(f.options)).status, 'unavailable');
  assert.equal(closed, true);
  await assert.rejects(captureLiveUiSnapshot({ region:'chat' }), /region/);
});

test('live capture rejects secrets and still closes CDP', async () => {
  let closed = false;
  const f = captureFixture({ hasSecretFn:hasSecret, connect:async () => ({
    send:async () => ({ result:{ value:{ text:'password=abc' } } }), close:()=>{ closed = true; },
  }) });
  await assert.rejects(captureLiveUiSnapshot(f.options), /secret/);
  assert.equal(closed, true);
});

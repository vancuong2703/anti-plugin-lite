import test from 'node:test';
import assert from 'node:assert/strict';
import { exposeNativeScope, EXPOSE_FUNCTION, ANCHOR_EXPRESSION, SCOPE_GLOBAL, MIN_SCOPE_KEYS } from '../lib/native-bridge.mjs';

// handlers: method -> (params, calls) => result (may throw)
function fakeClient(handlers) {
  const calls = [];
  return { calls, send: async (method, params) => { calls.push({ method, params }); return handlers[method](params, calls); } };
}
const fnProp = (name, id) => ({ name, value: { type: 'function', objectId: id } });
const arrayProps = { result: [fnProp('0', 'f0'), fnProp('1', 'f1'), { name: 'length', value: { type: 'number', value: 2 } }] };
const scopesFor = (id) => ({ internalProperties: [{ name: '[[Scopes]]', value: { objectId: `S-${id}` } }] });
const scopeEntries = { result: [
  { name: '0', value: { description: 'Closure', objectId: 'c1' } },
  { name: '1', value: { description: 'Closure', objectId: 'c2' } },
  { name: '2', value: { description: 'Global', objectId: 'g' } },
] };

function base(over = {}) {
  return {
    'Runtime.evaluate': () => ({ result: { objectId: 'arr' } }),
    'Runtime.getProperties': ({ objectId }) => {
      if (objectId === 'arr') return arrayProps;
      if (objectId.startsWith('S-')) return scopeEntries;
      return scopesFor(objectId);
    },
    'Runtime.callFunctionOn': () => ({ result: { value: 17000 } }),
    'Runtime.releaseObjectGroup': () => ({}),
    ...over,
  };
}
const count = (c, m) => c.calls.filter((x) => x.method === m);

test('exposeNativeScope uses the outermost closure of the first candidate', async () => {
  const c = fakeClient(base());
  assert.deepEqual(await exposeNativeScope(c, 42), { ok: true, keys: 17000 });
  assert.equal(count(c, 'Runtime.evaluate')[0].params.contextId, 42);
  const [call] = count(c, 'Runtime.callFunctionOn');
  assert.equal(call.params.objectId, 'c2');
  assert.deepEqual(call.params.arguments, [{ value: SCOPE_GLOBAL }, { value: MIN_SCOPE_KEYS }]);
  assert.equal(count(c, 'Runtime.callFunctionOn').length, 1);
  assert.equal(count(c, 'Runtime.releaseObjectGroup').length, 1);
  assert.deepEqual(count(c, 'Runtime.releaseObjectGroup')[0].params, { objectGroup: 'agy-lite-native' });
});

test('exposeNativeScope skips candidates without [[Scopes]] or with a small scope', async () => {
  const c = fakeClient(base({
    'Runtime.getProperties': ({ objectId }) => {
      if (objectId === 'arr') return arrayProps;
      if (objectId.startsWith('S-')) return scopeEntries;
      return objectId === 'f0' ? { internalProperties: [] } : scopesFor(objectId);
    },
  }));
  assert.deepEqual(await exposeNativeScope(c, 1), { ok: true, keys: 17000 });
  const c2 = fakeClient(base({
    'Runtime.callFunctionOn': (_p, calls) => ({ result: { value: count({ calls }, 'Runtime.callFunctionOn').length === 1 ? 0 : 5000 } }),
  }));
  assert.deepEqual(await exposeNativeScope(c2, 1), { ok: true, keys: 5000 });
  assert.equal(count(c2, 'Runtime.callFunctionOn').length, 2);
});

test('exposeNativeScope reports NO_ANCHOR and still releases', async () => {
  const c = fakeClient(base({ 'Runtime.evaluate': () => ({ result: { type: 'undefined' } }) }));
  assert.deepEqual(await exposeNativeScope(c, 1), { ok: false, error: 'NO_ANCHOR' });
  assert.equal(count(c, 'Runtime.releaseObjectGroup').length, 1);
  const c2 = fakeClient(base({ 'Runtime.getProperties': () => ({ result: [{ name: 'length', value: { type: 'number' } }] }) }));
  assert.deepEqual(await exposeNativeScope(c2, 1), { ok: false, error: 'NO_ANCHOR' });
});

test('exposeNativeScope reports NO_SCOPE when every candidate fails', async () => {
  const c = fakeClient(base({ 'Runtime.callFunctionOn': () => { throw new Error('gone'); } }));
  assert.deepEqual(await exposeNativeScope(c, 1), { ok: false, error: 'NO_SCOPE' });
  assert.equal(count(c, 'Runtime.callFunctionOn').length, 2);
  assert.equal(count(c, 'Runtime.releaseObjectGroup').length, 1);
});

test('exposeNativeScope never throws: outer errors become ok:false and the group is released', async () => {
  const c = fakeClient(base({ 'Runtime.getProperties': () => { throw new Error('CDP_CLOSED'); }, 'Runtime.releaseObjectGroup': () => { throw new Error('x'); } }));
  assert.deepEqual(await exposeNativeScope(c, 1), { ok: false, error: 'CDP_CLOSED' });
  assert.equal(count(c, 'Runtime.releaseObjectGroup').length, 1);
});

test('EXPOSE_FUNCTION defines a non-enumerable global only for big scopes', () => {
  const fn = new Function('return ' + EXPOSE_FUNCTION)();
  const name = '__testScope_native_bridge';
  try {
    const big = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`k${i}`, i]));
    assert.equal(fn.call({ object: big }, name, 3), 5);
    assert.equal(globalThis[name], big);
    assert.equal(Object.keys(globalThis).includes(name), false);
    delete globalThis[name];
    assert.equal(fn.call({ object: { a: 1 } }, name, 3), 0);
    assert.equal(fn.call({}, name, 3), 0);
    assert.equal(fn.call(null, name, 3), 0);
    assert.equal(name in globalThis, false);
  } finally { delete globalThis[name]; }
});

test('ANCHOR_EXPRESSION collects distinct component functions from fibers', () => {
  const A = function A() {}; const B = function B() {}; const C = function C() {};
  const chain = (...types) => types.reduceRight((ret, type) => ({ type, return: ret }), null);
  const els = {
    '[data-testid="settings-button"]': { __reactFiber$x: chain('div', A, { render: B }, null) },
    '[data-testid="model-selector-trigger"]': null,
    '[data-testid="agent-input-box"]': { other: 1, __reactFiber$y: chain(A, { type: C }, C) },
  };
  const had = Object.getOwnPropertyDescriptor(globalThis, 'document');
  globalThis.document = { querySelector: (s) => els[s] };
  try {
    const out = new Function('return ' + ANCHOR_EXPRESSION)();
    assert.deepEqual(out, [A, B, C]);
    globalThis.document = { querySelector: () => { throw new Error('x'); } };
    assert.deepEqual(new Function('return ' + ANCHOR_EXPRESSION)(), []);
  } finally {
    if (had) Object.defineProperty(globalThis, 'document', had); else delete globalThis.document;
  }
});

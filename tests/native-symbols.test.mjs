import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveNativeSymbols, resolveMergedSymbols, getNativeSymbols, resetNativeSymbolsCache, NATIVE_SCOPE_KEY } from '../renderer/core/native-symbols.js';
import { resolveCapabilities } from '../renderer/core/bindings.js';

function makeFakeScope() {
  const I = { CascadeConfigSchema: { typeName: 'CascadeConfig' }, CortexStepStatus: { CLEARED: 5 } };
  const YF = { ConversationAnnotationsSchema: { typeName: 'Annotations' }, BaseTrajectoryIdentifierSchema: { typeName: 'BaseId' } };
  const ad = (schema, base) => ({ ...base, _cloned: schema.typeName });
  const scope = {
    // Numeric cross-origin window slot throwing SecurityError on access
    0: new Proxy({}, { get() { throw new Error('SecurityError: cross-origin'); }, getOwnPropertyDescriptor() { throw new Error('SecurityError'); } }),
    crossWin: new Proxy({}, { get() { throw new Error('SecurityError: cross-origin'); }, getOwnPropertyDescriptor() { throw new Error('SecurityError'); } }),
    M: I,
    Sf: YF,
    ad,
    IN: new Function('m', 'return m?.sourceTrajectoryStepInfo?.stepIndex ?? -1;'),
    Y5c: new Function('a', 'var checkpointConfig=void 0; lookupCustomModelInfo(a); customModelInfoOverride(a); var x=ad(M.CascadeConfigSchema,a); return x;'),
    ogd: new Function('a', 'return { getStepRendererConfig: a, hasBeenCollapsed: false, leadingSteps: [] };'),
    vc: new Function('s', 'i', 'var o = Object.create(null); o.$typeName=s; var m = s.members; var oneof = i; return o;'),
    tw: new Function('e', 'j', 'var x = JSON.parse(j); x._dirtyElements=1; x._dirtyLeaves=1; x._parsed=!0; return x;'),
    oB: new Function('items', 'var chunk = items[0]; return JSON.stringify({ version:1, contextScope: items, k: chunk.case });'),
    K0a: function K0a(e,u){fn(e,{ContextScopeItemSchema:1,absoluteUri:u});},
    QQd: new Function('k', 'u', 'return { ContextScopeItemSchema: 1, scopeItem:{case:k, value:{ absoluteUri: u }} };'),
    lB: new Function('e', 'n', 'if (e.isCollapsed()) e.insertNodes([n], { discrete:!0 });'),
  };
  return scope;
}

test('resolveNativeSymbols finds all symbols uniquely and survives cross-origin proxies', () => {
  const scope = makeFakeScope();
  const s = resolveNativeSymbols(scope);
  assert.equal(s.HU, scope.IN);
  assert.equal(s.resolve, scope.Y5c);
  assert.equal(s.resolveName, 'Y5c');
  assert.equal(s.segment, scope.ogd);
  assert.equal(s.segmentName, 'ogd');
  assert.equal(s.I, scope.M);
  assert.equal(s.YF, scope.Sf);
  assert.equal(s.tc, scope.ad);
  assert.equal(s.Wb, scope.vc);
  assert.equal(s.IJ, scope.tw);
  assert.equal(s.LN, scope.oB);
  assert.equal(s.MUa, scope.K0a);
  assert.equal(s.Shd, scope.QQd);
  assert.equal(s.Gy, scope.lB);
});

test('resolveNativeSymbols returns null when two functions match the same shape', () => {
  const scope = makeFakeScope();
  scope.DUP_HU = new Function('x', 'return x?.sourceTrajectoryStepInfo?.stepIndex ?? 0;');
  const s = resolveNativeSymbols(scope);
  assert.equal(s.HU, null);
});

test('resolveCapabilities populates cascadeSchema and lexical when scope has native symbols', () => {
  resetNativeSymbolsCache();
  const scope = makeFakeScope();
  assert.equal(getNativeSymbols(scope), getNativeSymbols(scope));
  const r = resolveCapabilities({ querySelector: () => null }, { scope });
  assert.ok(r.caps.cascadeSchema);
  assert.equal(r.caps.cascadeSchema.resolveName, 'Y5c');
  assert.equal(r.caps.cascadeSchema.segmentName, 'ogd');
  assert.ok(r.caps.lexical);
  assert.equal(r.caps.lexical.HU, scope.IN);
  assert.deepEqual(r.missing, ['service', 'quota', 'store', 'router']);
  resetNativeSymbolsCache();
});

test('getNativeSymbols does not cache incomplete results (E1)', () => {
  resetNativeSymbolsCache();
  const scope = makeFakeScope();
  const lateLN = scope.oB;
  delete scope.oB;
  const first = getNativeSymbols(scope);
  assert.equal(first.LN, null);
  scope.oB = lateLN; // lazy chunk loaded later
  const second = getNativeSymbols(scope);
  assert.equal(second.LN, lateLN);
  assert.equal(getNativeSymbols(scope), second); // complete -> cached
  resetNativeSymbolsCache();
});

test('resolveMergedSymbols falls back to the closure snapshot with null names (2.39)', () => {
  resetNativeSymbolsCache();
  const inner = makeFakeScope();
  const scope = { [NATIVE_SCOPE_KEY]: inner };
  const s = resolveMergedSymbols(scope);
  const ref = resolveNativeSymbols(inner);
  for (const k of Object.keys(ref)) if (k !== 'resolveName' && k !== 'segmentName') assert.equal(s[k], ref[k], k);
  assert.ok(s.HU && s.I && s.tc && s.Wb && s.IJ && s.LN);
  assert.equal(s.resolveName, null);
  assert.equal(s.segmentName, null);
  assert.equal(s.fromClosure, true);
  resetNativeSymbolsCache();
});

test('resolveMergedSymbols keeps the plain global resolution when it is complete (2.38)', () => {
  resetNativeSymbolsCache();
  const scope = makeFakeScope();
  scope[NATIVE_SCOPE_KEY] = makeFakeScope();
  const s = resolveMergedSymbols(scope);
  assert.deepEqual(s, resolveNativeSymbols(scope));
  assert.equal(s.resolveName, 'Y5c');
  assert.equal(s.segmentName, 'ogd');
  assert.equal('fromClosure' in s, false);
  resetNativeSymbolsCache();
});

test('getNativeSymbols caches the merged result although names are null', () => {
  resetNativeSymbolsCache();
  const scope = { [NATIVE_SCOPE_KEY]: makeFakeScope() };
  const a = getNativeSymbols(scope);
  assert.equal(a.fromClosure, true);
  assert.equal(getNativeSymbols(scope), a);
  resetNativeSymbolsCache();
});

test('the closure snapshot is scanned once', () => {
  resetNativeSymbolsCache();
  let scans = 0;
  const inner = new Proxy(makeFakeScope(), { ownKeys(t) { scans++; return Reflect.ownKeys(t); } });
  const scope = { [NATIVE_SCOPE_KEY]: inner };
  resolveMergedSymbols(scope);
  const after = scans;
  assert.ok(after > 0);
  resolveMergedSymbols(scope);
  assert.equal(scans, after);
  resetNativeSymbolsCache();
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { navigateToConversation, jumpToTurn, jumpAfterNavigate } from '../renderer/core/navigate.js';

const prov = (value, ret) => ({ tag: 10, memoizedProps: { value }, return: ret });
const navDoc = (value, steps = []) => ({
  location: { pathname: '/c/abc' },
  querySelector: (s) => (s.includes('conversation-navigator') && value ? { __reactFiber$x: { tag: 5, return: prov(value, null) } } : null),
  querySelectorAll: () => steps,
});

test('navigateToConversation uses router.navigate', async () => {
  const calls = [];
  await navigateToConversation({ navigate: async (a) => calls.push(a) }, 'abc');
  assert.deepEqual(calls, [{ to: '/c/$cascadeId', params: { cascadeId: 'abc' } }]);
});

test('navigateToConversation falls back to location.assign', async () => {
  const assigned = [];
  const prev = globalThis.location;
  globalThis.location = { assign: (u) => assigned.push(u) };
  try {
    await navigateToConversation({ navigate: () => { throw new Error('x'); } }, 'abc');
    await navigateToConversation(null, 'def');
  } finally { globalThis.location = prev; }
  assert.deepEqual(assigned, ['/c/abc', '/c/def']);
});

test('jumpToTurn uses jumpTo(index) from navigator turns', () => {
  const jumped = [];
  const doc = navDoc({ turns: [{ startStepIndex: 0 }, { startStepIndex: 7 }], jumpTo: (i) => jumped.push(i) });
  assert.equal(jumpToTurn({ stepIndexStart: 7, turnNumber: 2 }, doc), true);
  assert.deepEqual(jumped, [1]);
});

test('jumpToTurn falls back to scrollIntoView on nth user step', () => {
  const calls = [];
  const steps = [{ scrollIntoView: () => calls.push(1) }, { scrollIntoView: (o) => calls.push(o) }];
  assert.equal(jumpToTurn({ stepIndexStart: 9, turnNumber: 2 }, navDoc(null, steps)), true);
  assert.deepEqual(calls, [{ block: 'start' }]);
});

test('jumpToTurn returns false when nothing is found', () => {
  assert.equal(jumpToTurn({ stepIndexStart: 1, turnNumber: 3 }, navDoc(null, [])), false);
});

test('jumpAfterNavigate retries on schedule then succeeds', async () => {
  const sleeps = [];
  let tries = 0;
  const steps = { get 2() { tries++; return tries > 2 ? { scrollIntoView() {} } : undefined; } };
  const doc = { location: { pathname: '/c/abc' }, querySelector: () => null, querySelectorAll: () => steps };
  const ok = await jumpAfterNavigate({ conversationId: 'abc', turnNumber: 3, stepIndexStart: 1 }, { doc, sleep: async (ms) => sleeps.push(ms) });
  assert.equal(ok, true);
  assert.deepEqual(sleeps, [150, 300]);
});

test('jumpAfterNavigate navigates when on another conversation and expires', async () => {
  const nav = [];
  const sleeps = [];
  const doc = { location: { pathname: '/c/zzz' }, querySelector: () => null, querySelectorAll: () => [] };
  const ok = await jumpAfterNavigate({ conversationId: 'abc', turnNumber: 1 }, { router: { navigate: async (a) => nav.push(a) }, doc, sleep: async (ms) => sleeps.push(ms) });
  assert.equal(ok, false);
  assert.equal(nav.length, 1);
  assert.equal(sleeps.reduce((a, b) => a + b, 0), 8000);
});

test('jumpAfterNavigate does not jump in stale DOM until the path is the target', async () => {
  let path = '/c/old';
  let scrolled = 0;
  const doc = { querySelector: () => null, querySelectorAll: () => [{ scrollIntoView() { scrolled++; } }] };
  let sleeps = 0;
  const ok = await jumpAfterNavigate({ conversationId: 'abc', turnNumber: 1 }, {
    router: { navigate: async () => {} }, doc, getPath: () => path,
    sleep: async () => { if (++sleeps === 2) { assert.equal(scrolled, 0); path = '/c/abc'; } },
  });
  assert.equal(ok, true);
  assert.equal(scrolled, 1);
});

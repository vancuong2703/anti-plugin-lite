import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stripBadge, badgeTitle, nextUnread, unreadBadgeFeature } from '../renderer/features/unread-badge.js';

const T = 'Chỉnh sửa giao diện - gemini-offer - Antigravity';

test('stripBadge/badgeTitle', () => {
  assert.equal(badgeTitle('Antigravity', 2), '(2) Antigravity');
  assert.equal(badgeTitle('(5) Antigravity', 0), 'Antigravity');
  assert.equal(stripBadge('(12) X'), 'X');
  assert.equal(stripBadge(`(4) ${T}`), T);
  assert.equal(badgeTitle(`(4) ${T}`, 1), `(1) ${T}`);
  assert.equal(stripBadge('(a) X'), '(a) X');
  assert.equal(stripBadge('X (3) Y'), 'X (3) Y');
  assert.equal(stripBadge('(3)X'), '(3)X');
});

const run = { status: 2 };
const idle = { status: 1, notFullyIdle: false };

test('nextUnread: running -> idle unfocused adds; focused does not', () => {
  const prev = new Map([['a', 2]]);
  const r1 = nextUnread(prev, { a: idle }, false, new Set());
  assert.deepEqual([...r1.unread], ['a']);
  assert.equal(r1.statuses.size, 0);
  const r2 = nextUnread(prev, { a: idle }, true, new Set());
  assert.equal(r2.unread.size, 0);
});

test('nextUnread: running rule and terminal reason', () => {
  const s = { a: { status: 1, notFullyIdle: true }, b: { status: 1, notFullyIdle: true, latestExecutorTerminationReason: 2 }, c: run };
  const r = nextUnread(new Map(), s, true, new Set());
  assert.deepEqual([...r.statuses.keys()].sort(), ['a', 'c']);
  const r2 = nextUnread(r.statuses, { a: idle, c: run }, false, new Set());
  assert.deepEqual([...r2.unread], ['a']);
});

test('nextUnread: open conversation cleared on focus; deleted ids ignored', () => {
  const r = nextUnread(new Map([['x', 2]]), {}, false, new Set(['a', 'b']));
  assert.deepEqual([...r.unread].sort(), ['a', 'b']);
  const f = nextUnread(new Map(), {}, true, new Set(['a', 'b']), 'a');
  assert.deepEqual([...f.unread], ['b']);
  const nf = nextUnread(new Map(), {}, false, new Set(['a']), 'a');
  assert.deepEqual([...nf.unread], ['a']);
});

test('feature: settingKey, badge, loop guard, clear on focus, unmount restores', async () => {
  assert.equal(unreadBadgeFeature.settingKey, 'unreadBadge');
  const docL = {}; const winL = {};
  let titleCb; let observed = 0; let disconnected = false;
  let sets = 0; let t = `(9) ${T}`;
  const doc = {
    visibilityState: 'visible', hasFocus: () => focused,
    get title() { return t; }, set title(v) { sets++; t = v; titleCb?.(); },
    querySelector: () => ({}),
    addEventListener: (n, f) => { docL[n] = f; }, removeEventListener: (n) => { delete docL[n]; },
  };
  let focused = false;
  globalThis.document = doc;
  globalThis.window = { addEventListener: (n, f) => { winL[n] = f; }, removeEventListener: (n) => { delete winL[n]; } };
  globalThis.location = { pathname: '/c/abc' };
  globalThis.MutationObserver = class { constructor(cb) { titleCb = cb; } observe() { observed++; } disconnect() { disconnected = true; } };
  let state = { trajectorySummaries: { summaries: { abc: run } } };
  let sub; let unsubbed = false;
  const store = { getState: () => state, subscribe: (f) => { sub = f; return () => { unsubbed = true; }; } };
  const un = unreadBadgeFeature.mount({ caps: { store } });
  assert.equal(observed, 1);
  assert.equal(t, T); // initial "(9)" stripped (no unread yet)
  state = { trajectorySummaries: { summaries: { abc: idle } } };
  sub(); sub(); sub();
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(t, `(1) ${T}`);
  const n = sets;
  titleCb(); titleCb();
  assert.equal(sets, n); // guard: no rewrite when already correct
  t = T; titleCb(); // app rewrites title
  assert.equal(t, `(1) ${T}`);
  focused = true; winL.focus();
  assert.equal(t, T);
  state = { trajectorySummaries: { summaries: { abc: run } } };
  sub(); await new Promise((r) => setTimeout(r, 300));
  focused = false;
  state = { trajectorySummaries: { summaries: { abc: idle } } };
  sub(); await new Promise((r) => setTimeout(r, 300));
  assert.equal(t, `(1) ${T}`);
  un();
  assert.equal(t, T);
  assert.ok(unsubbed && disconnected);
  assert.deepEqual([Object.keys(winL), Object.keys(docL)], [[], []]);
});

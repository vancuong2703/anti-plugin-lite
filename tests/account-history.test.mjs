import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createAccountHistoryStore,
  projectAccountRecovery,
  detectEarlyResets,
  groupKey,
  EARLY_RESET_MARGIN_MS,
} from '../lib/account-history.mjs';

const HOUR = 3600 * 1000;
const DAY = 24 * HOUR;

test('projectAccountRecovery predicts 100% recovery for signed-out accounts across 5h and weekly windows', () => {
  const t0 = Date.UTC(2026, 11, 8, 12, 0, 0);
  const reset5h = new Date(t0 + 2 * HOUR).toISOString();
  const resetWeek = new Date(t0 + 4 * DAY).toISOString();

  const acc = {
    email: 'user@example.com',
    status: 'signed_out',
    signedOutAt: t0,
    groups: [
      {
        name: 'Gemini Models',
        buckets: [
          { window: '5h', bucketId: 'gemini-5h', remaining: 0.4, resetAtIso: reset5h },
          { window: 'weekly', bucketId: 'gemini-weekly', remaining: 0.85, resetAtIso: resetWeek },
        ],
      },
    ],
  };

  // Immediately after sign-out: 4 days left to 100%
  const p0 = projectAccountRecovery(acc, t0);
  assert.equal(p0.recoveryState, 'recovering');
  assert.equal(p0.isReady, false);
  assert.equal(p0.fullReadyAtIso, resetWeek);
  assert.equal(p0.fullRemainingMs, 4 * DAY);
  assert.equal(p0.groups[0].buckets[0].projectedPercent, 40);
  assert.equal(p0.groups[0].buckets[1].projectedPercent, 85);

  // After 3 hours: 5h bucket recovered to 100%, weekly still recovering
  const p1 = projectAccountRecovery(acc, t0 + 3 * HOUR);
  assert.equal(p1.recoveryState, 'recovering');
  assert.equal(p1.groups[0].buckets[0].projectedPercent, 100);
  assert.equal(p1.groups[0].buckets[0].recovered, true);
  assert.equal(p1.groups[0].buckets[1].projectedPercent, 85);
  assert.equal(p1.groups[0].buckets[1].recovered, false);

  // After 4 days + 1 minute: all buckets 100% -> automatically Ready!
  const p2 = projectAccountRecovery(acc, t0 + 4 * DAY + 60_000);
  assert.equal(p2.recoveryState, 'ready');
  assert.equal(p2.isReady, true);
  assert.equal(p2.fullRemainingMs, 0);
  assert.equal(p2.groups[0].buckets[1].projectedPercent, 100);
});

test('createAccountHistoryStore tracks sign-in, sign-out, account switch, sorting, and removal', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-acc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createAccountHistoryStore(dir);
  const t0 = Date.UTC(2026, 11, 8, 12, 0, 0);

  // Sign in account A with 4d recovery remaining
  assert.equal(store.sync({
    signedIn: true,
    email: 'a@gmail.com',
    name: 'User A',
    planName: 'Pro',
    now: t0,
    groups: [{ name: 'Gemini', buckets: [{ window: 'weekly', remaining: 0.5, resetAtIso: new Date(t0 + 4 * DAY).toISOString() }] }],
  }).ok, true);

  // Sign out -> account A moves to signed_out keeping its quota snapshot
  store.sync({ signedIn: false, now: t0 + 1000 });
  let res = store.list(t0 + 2000);
  assert.equal(res.active, null);
  assert.equal(res.history.length, 1);
  assert.equal(res.history[0].email, 'a@gmail.com');
  assert.equal(res.history[0].recoveryState, 'recovering');

  // Sign in account B with 1h recovery, then switch to account C
  store.sync({
    signedIn: true,
    email: 'b@gmail.com',
    planName: 'Free',
    now: t0 + 3000,
    groups: [{ name: 'Gemini', buckets: [{ window: '5h', remaining: 0.2, resetAtIso: new Date(t0 + HOUR).toISOString() }] }],
  });
  store.sync({
    signedIn: true,
    email: 'c@gmail.com',
    planName: 'Pro',
    now: t0 + 4000,
    groups: [{ name: 'Gemini', buckets: [{ window: '5h', remaining: 1, resetAtIso: null }] }],
  });

  // At t0 + 2 hours: B is Ready, A is Recovering, C is Active
  res = store.list(t0 + 2 * HOUR);
  assert.equal(res.active?.email, 'c@gmail.com');
  assert.equal(res.readyCount, 1);
  assert.deepEqual(res.history.map((x) => [x.email, x.recoveryState]), [
    ['b@gmail.com', 'ready'],
    ['a@gmail.com', 'recovering'],
  ]);

  // Remove A
  assert.deepEqual(store.remove('a@gmail.com'), { ok: true, removed: true });
  assert.equal(store.list(t0 + 2 * HOUR).history.length, 1);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
});

test('a corrupt account history file is kept aside, not overwritten (M3)', async (t) => {
  const fsm = await import('node:fs');
  const osm = await import('node:os');
  const pathm = await import('node:path');
  const { createAccountHistoryStore: mk } = await import('../lib/account-history.mjs');
  const dir = fsm.mkdtempSync(pathm.join(osm.tmpdir(), 'agy-acc-'));
  t.after(() => fsm.rmSync(dir, { recursive: true, force: true }));
  fsm.writeFileSync(pathm.join(dir, 'account-history.json'), '{broken');
  const store = mk(dir);
  assert.equal(store.list().active, null);
  assert.equal(fsm.readdirSync(dir).filter((f) => f.startsWith('account-history.json.corrupt-')).length, 1);
});

test('detectEarlyResets catches early 100% and shifted-reset jumps, ignores scheduled/small changes', () => {
  const t0 = Date.UTC(2026, 11, 9, 10, 0, 0);
  const resetLater = new Date(t0 + 4 * DAY).toISOString();
  const resetSoon = new Date(t0 + 5 * 60 * 1000).toISOString(); // < 15m margin
  const resetNewWeek = new Date(t0 + 7 * DAY).toISOString();

  // 1. Weekly recovers to 100% 4 days early -> scope 'all' for gemini
  const prev1 = [{
    name: 'Gemini Models',
    buckets: [
      { window: '5h', remaining: 0.4, resetAtIso: new Date(t0 + 3 * HOUR).toISOString() },
      { window: 'weekly', remaining: 0.5, resetAtIso: resetLater },
    ],
  }];
  const next1 = [{
    name: 'Gemini Models',
    buckets: [
      { window: '5h', remaining: 1, resetAtIso: null },
      { window: 'weekly', remaining: 1, resetAtIso: null },
    ],
  }];
  assert.deepEqual(detectEarlyResets(prev1, next1, t0), [
    { groupKey: 'gemini', groupName: 'Gemini Models', scope: 'all' },
  ]);

  // 2. Only 5h recovers early while weekly stays unchanged -> scope '5h'
  const next5hOnly = [{
    name: 'Gemini Models',
    buckets: [
      { window: '5h', remaining: 1, resetAtIso: null },
      { window: 'weekly', remaining: 0.5, resetAtIso: resetLater },
    ],
  }];
  assert.deepEqual(detectEarlyResets(prev1, next5hOnly, t0), [
    { groupKey: 'gemini', groupName: 'Gemini Models', scope: '5h' },
  ]);

  // 3. Partial jump after early reset (user already spent 15% before poll, new reset pushed forward)
  const nextPartial = [{
    name: 'Gemini Models',
    buckets: [{ window: 'weekly', remaining: 0.85, resetAtIso: resetNewWeek }],
  }];
  assert.deepEqual(detectEarlyResets(prev1, nextPartial, t0), [
    { groupKey: 'gemini', groupName: 'Gemini Models', scope: 'all' },
  ]);

  // 4. Scheduled reset within 15m margin -> NOT an early reset
  const prevSoon = [{ name: 'Gemini', buckets: [{ window: '5h', remaining: 0.2, resetAtIso: resetSoon }] }];
  const nextFull = [{ name: 'Gemini', buckets: [{ window: '5h', remaining: 1, resetAtIso: null }] }];
  assert.deepEqual(detectEarlyResets(prevSoon, nextFull, t0), []);
  assert.equal(EARLY_RESET_MARGIN_MS, 15 * 60 * 1000);

  // 5. Already nearly full (0.98 -> 1.0) -> ignore noise
  const prevNearFull = [{ name: 'Gemini', buckets: [{ window: 'weekly', remaining: 0.98, resetAtIso: resetLater }] }];
  assert.deepEqual(detectEarlyResets(prevNearFull, nextFull, t0), []);

  assert.equal(groupKey('Gemini Models'), 'gemini');
  assert.equal(groupKey('Claude and GPT models'), 'claude');
});

test('early quota reset on active account propagates to signed-out accounts, respects group/plan/order, and supports manual reset + undo', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-acc-reset-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createAccountHistoryStore(dir);
  const t0 = Date.UTC(2026, 11, 9, 8, 0, 0);

  // Account A uses Gemini + Claude, then signs out with 4d Gemini & 3d Claude remaining
  store.sync({
    signedIn: true,
    email: 'a@example.com',
    planName: 'Pro',
    now: t0,
    groups: [
      {
        name: 'Gemini Models',
        buckets: [
          { window: '5h', remaining: 0.2, resetAtIso: new Date(t0 + 4 * HOUR).toISOString() },
          { window: 'weekly', remaining: 0.35, resetAtIso: new Date(t0 + 4 * DAY).toISOString() },
        ],
      },
      {
        name: 'Claude and GPT models',
        buckets: [
          { window: 'weekly', remaining: 0.5, resetAtIso: new Date(t0 + 3 * DAY).toISOString() },
        ],
      },
    ],
  });

  // Account C uses only Gemini, then signs out
  store.sync({
    signedIn: true,
    email: 'c@example.com',
    planName: 'Pro',
    now: t0 + 5_000,
    groups: [
      {
        name: 'Gemini Models',
        buckets: [{ window: 'weekly', remaining: 0.4, resetAtIso: new Date(t0 + 5 * DAY).toISOString() }],
      },
    ],
  });

  // Switch to Account B with 100% Gemini initially -> switching accounts MUST NOT trigger early reset!
  const sw = store.sync({
    signedIn: true,
    email: 'b@example.com',
    planName: 'Pro',
    now: t0 + 10_000,
    groups: [
      { name: 'Gemini Models', buckets: [{ window: 'weekly', remaining: 1, resetAtIso: null }] },
    ],
  });
  assert.deepEqual(sw.earlyResets, []);
  assert.equal(store.list(t0 + 10_000).readyCount, 0);

  // Account B spends Gemini down to 50% (reset in 4 days)
  store.sync({
    signedIn: true,
    email: 'b@example.com',
    planName: 'Pro',
    now: t0 + HOUR,
    groups: [
      { name: 'Gemini Models', buckets: [{ window: 'weekly', remaining: 0.5, resetAtIso: new Date(t0 + 4 * DAY).toISOString() }] },
    ],
  });

  // 1 hour later (still ~3.9d early!), Google resets Gemini globally -> Account B jumps to 100%!
  const tReset = t0 + 2 * HOUR;
  const synced = store.sync({
    signedIn: true,
    email: 'b@example.com',
    planName: 'Pro',
    now: tReset,
    groups: [
      { name: 'Gemini Models', buckets: [{ window: 'weekly', remaining: 1, resetAtIso: null }] },
    ],
  });
  assert.equal(synced.earlyResets.length, 1);
  assert.equal(synced.earlyResets[0].groupKey, 'gemini');
  assert.equal(synced.earlyResets[0].scope, 'all');

  const afterAuto = store.list(tReset);
  assert.equal(afterAuto.globalResets.length, 1);
  assert.equal(afterAuto.globalResets[0].source, 'auto');
  // Account C (only Gemini) is now immediately Ready!
  const accC = afterAuto.history.find((x) => x.email === 'c@example.com');
  assert.equal(accC.recoveryState, 'ready');
  assert.equal(accC.isReady, true);
  assert.equal(accC.recoveredByReset, true);
  assert.equal(accC.globalResetSource, 'auto');
  assert.equal(afterAuto.readyCount, 1);
  // Account A: Gemini 5h & weekly recovered to 100%, but Claude still recovering!
  const accA = afterAuto.history.find((x) => x.email === 'a@example.com');
  assert.equal(accA.recoveryState, 'recovering');
  assert.equal(accA.recoveredByReset, true);
  assert.deepEqual(accA.groups[0].buckets.map((b) => [b.window, b.projectedPercent, Boolean(b.recoveredByReset)]), [
    ['5h', 100, true],
    ['weekly', 100, true],
  ]);
  assert.equal(accA.groups[1].buckets[0].projectedPercent, 50);
  assert.equal(accA.groups[1].buckets[0].recovered, false);

  // Account D signs in & out AFTER tReset -> old reset MUST NOT falsely override fresh usage!
  store.sync({
    signedIn: true,
    email: 'd@example.com',
    planName: 'Free',
    now: tReset + HOUR,
    groups: [{ name: 'Gemini Models', buckets: [{ window: 'weekly', remaining: 0.6, resetAtIso: new Date(tReset + 6 * DAY).toISOString() }] }],
  });
  // Plan upgrade on Account D (Free -> Pro) with 100% quota MUST NOT auto-propagate to other accounts!
  const upg = store.sync({
    signedIn: true,
    email: 'd@example.com',
    planName: 'Pro',
    now: tReset + 2 * HOUR,
    groups: [{ name: 'Gemini Models', buckets: [{ window: 'weekly', remaining: 1, resetAtIso: null }] }],
  });
  assert.deepEqual(upg.earlyResets, []);

  // Manual global reset for ALL groups makes Account A ready too
  const man = store.recordGlobalReset({ groupKey: '*', scope: 'all', source: 'manual', now: tReset + 3 * HOUR });
  assert.equal(man.ok, true);
  const afterManual = store.list(tReset + 3 * HOUR);
  const accAReady = afterManual.history.find((x) => x.email === 'a@example.com');
  assert.equal(accAReady.recoveryState, 'ready');
  assert.equal(accAReady.globalResetSource, 'manual');

  // Undo both resets -> Account A and C return to original recovering state
  assert.deepEqual(store.removeGlobalReset(man.reset.id), { ok: true, removed: true });
  assert.deepEqual(store.removeGlobalReset(synced.earlyResets[0].id), { ok: true, removed: true });
  const afterUndo = store.list(tReset + 3 * HOUR);
  assert.equal(afterUndo.globalResets.length, 0);
  // Account B was 100% when signed out (still ready), while A and C return to recovering
  assert.equal(afterUndo.readyCount, 1);
  assert.equal(afterUndo.history.find((x) => x.email === 'a@example.com').recoveryState, 'recovering');
  assert.equal(afterUndo.history.find((x) => x.email === 'c@example.com').recoveryState, 'recovering');
  assert.ok(afterUndo.recommendation);
  assert.equal(afterUndo.recommendation.bestAlternative?.email, 'b@example.com');
});

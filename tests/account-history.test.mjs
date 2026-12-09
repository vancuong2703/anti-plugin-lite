import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAccountHistoryStore, projectAccountRecovery } from '../lib/account-history.mjs';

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

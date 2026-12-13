import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createQuotaMeterStore } from '../lib/quota-meter.mjs';

const tmpDirs = [];
const mkTmp = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-qm-'));
  tmpDirs.push(d);
  return d;
};
test.after(() => {
  for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true });
});

function mkHarness() {
  const dir = mkTmp();
  const appData = path.join(dir, 'appData');
  const dataDir = path.join(dir, 'data');
  // Virtual conversations map: convId -> { mtimeMs, size, generations: [...] }
  const dbs = new Map();
  let clock = Date.parse('2026-12-10T01:00:00.000Z');

  const deps = {
    now: () => clock,
    readdirSync: () => [...dbs.keys()].map((id) => `${id}.db`),
    statSync: (p) => {
      const base = path.basename(p);
      if (base.endsWith('-wal')) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      const id = base.replace(/\.db$/, '');
      const entry = dbs.get(id);
      if (!entry) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      return { mtimeMs: entry.mtimeMs, size: entry.size };
    },
    readDatabase: (_appData, id) => {
      const entry = dbs.get(id);
      return entry ? { generations: entry.generations, checkpointRequests: entry.checkpointRequests || [], steps: [] } : null;
    },
  };

  const addGen = (convId, { model = 'Gemini 4 Neon (XHigh)', input = 0, output = 0, cacheRead = 0, thinking = 0, requestId = '', finishedAtMs = clock, role = '', modelEnum = null, genIdx = undefined } = {}) => {
    const entry = dbs.get(convId) || { mtimeMs: clock, size: 100, generations: [], checkpointRequests: [] };
    entry.generations.push({
      genIdx: genIdx !== undefined ? genIdx : entry.generations.length,
      model,
      modelEnum,
      role,
      usage: { input, output, cacheRead, thinking },
      startedAtMs: finishedAtMs - 1000,
      finishedAtMs,
      requestId: requestId || `req_${entry.generations.length + 1}_${finishedAtMs}`,
    });
    entry.mtimeMs = clock;
    entry.size += 500;
    dbs.set(convId, entry);
  };

  const addCheckpoint = (convId, { stepIndex = 10, model = 'Gemini 4 Neon (Medium)', modelEnum = 1533, input = 0, output = 0, cacheRead = 0, thinking = 0, finishedAtMs = clock } = {}) => {
    const entry = dbs.get(convId) || { mtimeMs: clock, size: 100, generations: [], checkpointRequests: [] };
    entry.checkpointRequests.push({
      stepIndex,
      model,
      modelEnum,
      role: 'compaction',
      usage: { input, output, cacheRead, thinking },
      startedAtMs: finishedAtMs - 1000,
      finishedAtMs,
      requestId: `cp_${stepIndex}_${finishedAtMs}`,
    });
    entry.mtimeMs = clock;
    entry.size += 300;
    dbs.set(convId, entry);
  };

  const touchDb = (convId) => {
    const entry = dbs.get(convId);
    if (!entry) return;
    entry.mtimeMs = clock;
    entry.size += 64;
  };

  const makeGroups = ({ g5h = 1, gWk = 1, g5hReset = '2026-12-10T06:00:00.000Z', gWkReset = '2026-12-17T01:00:00.000Z', c5h = 1, cWk = 1 } = {}) => [
    {
      name: 'Gemini Models',
      buckets: [
        { window: '5h', bucketId: 'gemini-5h', remaining: g5h, resetAtIso: g5hReset },
        { window: 'weekly', bucketId: 'gemini-weekly', remaining: gWk, resetAtIso: gWkReset },
      ],
    },
    {
      name: 'Claude and GPT models',
      buckets: [
        { window: '5h', bucketId: '3p-5h', remaining: c5h, resetAtIso: g5hReset },
        { window: 'weekly', bucketId: '3p-weekly', remaining: cWk, resetAtIso: gWkReset },
      ],
    },
  ];

  const store = createQuotaMeterStore({ dataDir, appData, deps });
  return {
    dataDir,
    appData,
    deps,
    store,
    dbs,
    addGen,
    addCheckpoint,
    touchDb,
    makeGroups,
    advance: (ms) => { clock += ms; return clock; },
    now: () => clock,
    reopen: () => createQuotaMeterStore({ dataDir, appData, deps }),
  };
}

test('partial drop finalized on cycle reset (remaining > 0) and computes exact 100% bar USD', () => {
  const h = mkHarness();
  // Seed initial state at 100%
  h.store.sync({ signedIn: true, email: 'acc1@example.com', planName: 'Pro', groups: h.makeGroups({ g5h: 1, gWk: 1 }), now: h.now() });

  // Burn $3 input + $15 output = $18 on Gemini 4 Neon (1M in, 1M out) -> 5h drops 100% -> 40% (-60%), weekly drops 100% -> 90% (-10%)
  h.advance(60_000);
  h.addGen('conv1', { model: 'Gemini 4 Neon (XHigh)', input: 1_000_000, output: 1_000_000, cacheRead: 0 });
  h.store.sync({ signedIn: true, email: 'acc1@example.com', planName: 'Pro', groups: h.makeGroups({ g5h: 0.4, gWk: 0.9 }), now: h.now() });

  // 5h resets while 40% is still remaining!
  h.advance(60_000);
  const res = h.store.sync({
    signedIn: true,
    email: 'acc1@example.com',
    planName: 'Pro',
    groups: h.makeGroups({ g5h: 1.0, gWk: 0.9, g5hReset: '2026-12-10T11:00:00.000Z' }),
    now: h.now(),
  });
  assert.equal(res.finalizedCount, 1);

  const detail = h.store.accountDetail('acc1@example.com', h.now());
  assert.equal(detail.runs.length, 1);
  const run = detail.runs[0];
  assert.equal(run.endReason, 'reset');
  assert.equal(run.groupKey, 'gemini');
  assert.equal(run.window, '5h');
  assert.ok(Math.abs(run.quotaUsed - 0.6) < 1e-6);
  assert.ok(Math.abs(run.costUsd - 18) < 1e-6);
  assert.ok(Math.abs(run.estimatedFullBarUsd - 30) < 1e-6); // $18 / 0.6 = $30
});

test('account switch finalizes outgoing account cleanly and isolates pending un-polled requests (checkpoint)', () => {
  const h = mkHarness();
  h.store.sync({ signedIn: true, email: 'acc1@example.com', planName: 'Pro', groups: h.makeGroups({ g5h: 1, gWk: 1 }), now: h.now() });

  // Confirmed drop: $9 spent for 30% of 5h -> $30/bar
  h.advance(30_000);
  h.addGen('conv1', { model: 'Gemini 4 Neon', input: 3_000_000, output: 0 }); // $9
  h.store.sync({ signedIn: true, email: 'acc1@example.com', planName: 'Pro', groups: h.makeGroups({ g5h: 0.7, gWk: 0.95 }), now: h.now() });

  // Pending generation right before account switch (NO quota poll dropped yet!) -> must NOT inflate ratio
  h.advance(10_000);
  h.addGen('conv1', { model: 'Gemini 4 Neon', input: 10_000_000, output: 0 }); // $30 unconfirmed

  // Switch to acc2
  h.advance(5_000);
  const sw = h.store.sync({ signedIn: true, email: 'acc2@example.com', planName: 'Ultra', groups: h.makeGroups({ g5h: 1, gWk: 1 }), now: h.now() });
  assert.equal(sw.finalizedCount, 2); // both gemini:5h and gemini:weekly finalized for acc1

  const d1 = h.store.accountDetail('acc1@example.com', h.now());
  const r5h = d1.runs.find((r) => r.window === '5h');
  assert.equal(r5h.endReason, 'account_switch');
  assert.ok(Math.abs(r5h.costUsd - 9) < 1e-6);
  assert.ok(Math.abs(r5h.estimatedFullBarUsd - 30) < 1e-6);

  // acc2 starts completely clean (zero leaked tokens from acc1)
  const d2 = h.store.accountDetail('acc2@example.com', h.now());
  assert.equal(d2.runs.length, 0);
  assert.equal(d2.liveBars.every((b) => b.confirmedTokens.requests === 0 && b.pendingTokens.requests === 0), true);
});

test('sign-out, exhaustion without double-save, group separation, and manual finalize', () => {
  const h = mkHarness();
  h.store.sync({ signedIn: true, email: 'acc1@example.com', planName: 'Pro', groups: h.makeGroups({ g5h: 1, c5h: 1 }), now: h.now() });

  // Claude Opus 5.5 ($4/M in) -> only hits Claude group, NOT Gemini
  h.advance(30_000);
  h.addGen('convC', { model: 'Claude Opus 5.5 (Medium)', input: 1_000_000, output: 0 }); // $4
  h.store.sync({ signedIn: true, email: 'acc1@example.com', planName: 'Pro', groups: h.makeGroups({ g5h: 1, c5h: 0.8 }), now: h.now() });

  // Manual finalize on Claude 5h
  const man = h.store.finalizeNow({ email: 'acc1@example.com', groupKey: 'claude', window: '5h', now: h.now() });
  assert.equal(man.finalizedCount, 1);

  // Deplete Gemini 5h to 0% -> auto-finalizes with 'exhausted'
  h.advance(30_000);
  h.addGen('convG', { model: 'Gemini 4 Neon', input: 5_000_000, output: 0 }); // $15
  const ex = h.store.sync({ signedIn: true, email: 'acc1@example.com', planName: 'Pro', groups: h.makeGroups({ g5h: 0.002, c5h: 0.8 }), now: h.now() });
  assert.equal(ex.finalizedCount, 1);

  // Subsequent reset after exhaustion must NOT double-save the already exhausted bar
  h.advance(60_000);
  const afterReset = h.store.sync({
    signedIn: true,
    email: 'acc1@example.com',
    planName: 'Pro',
    groups: h.makeGroups({ g5h: 1.0, c5h: 0.8, g5hReset: '2026-12-10T11:00:00.000Z' }),
    now: h.now(),
  });
  assert.equal(afterReset.finalizedCount, 0);

  // Sign out after another partial drop on Gemini
  h.advance(30_000);
  h.addGen('convG', { model: 'Gemini 4 Neon', input: 2_000_000, output: 0 }); // $6
  h.store.sync({ signedIn: true, email: 'acc1@example.com', planName: 'Pro', groups: h.makeGroups({ g5h: 0.8, c5h: 0.8, g5hReset: '2026-12-10T11:00:00.000Z' }), now: h.now() });
  h.advance(10_000);
  const so = h.store.sync({ signedIn: false, now: h.now() });
  assert.equal(so.finalizedCount, 1);

  const detail = h.store.accountDetail('acc1@example.com', h.now());
  assert.deepEqual(detail.runs.map((r) => r.endReason).sort(), ['exhausted', 'manual', 'sign_out']);
  const claudeRun = detail.runs.find((r) => r.groupKey === 'claude');
  assert.ok(Math.abs(claudeRun.costUsd - 4) < 1e-6);
  assert.ok(Math.abs(claudeRun.estimatedFullBarUsd - 20) < 1e-6);
});

test('weighted average vs simple average, WAL grace window, restart persistence, and live pricing recalculation', () => {
  const h = mkHarness();
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 1 }), now: h.now() });

  // Run 1: 60% drop for $18 ($30/bar), plus WAL-grace generation arriving 2s after poll
  h.advance(30_000);
  h.addGen('c1', { model: 'Gemini 4 Neon', input: 5_000_000, output: 0 }); // $15
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 0.4 }), now: h.now() });
  const dropTime = h.now();
  h.advance(2_000);
  h.addGen('c1', { model: 'Gemini 4 Neon', input: 1_000_000, output: 0, finishedAtMs: dropTime + 2000 }); // $3 within WAL_GRACE_MS
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 0.4 }), now: h.now() });

  // Simulate app restart while quota reset occurred during downtime
  const store2 = h.reopen();
  h.advance(300_000);
  const r1 = store2.sync({
    signedIn: true,
    email: 'acc1@example.com',
    groups: h.makeGroups({ g5h: 1.0, g5hReset: '2026-12-10T11:00:00.000Z' }),
    now: h.now(),
  });
  assert.equal(r1.finalizedCount, 1);

  // Run 2: 10% drop for $6 ($60/bar)
  h.advance(30_000);
  h.addGen('c1', { model: 'Gemini 4 Neon', input: 2_000_000, output: 0 }); // $6
  store2.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 0.9, g5hReset: '2026-12-10T11:00:00.000Z' }), now: h.now() });
  store2.finalizeNow({ email: 'acc1@example.com', groupKey: 'gemini', window: '5h', now: h.now() });

  const detail = store2.accountDetail('acc1@example.com', h.now());
  const g5hSummary = detail.summaries.find((s) => s.groupKey === 'gemini' && s.window === '5h');
  assert.equal(g5hSummary.runCount, 2);
  // Weighted avg = ($18 + $6) / (0.6 + 0.1) = $24 / 0.7 = $34.2857...
  assert.ok(Math.abs(g5hSummary.weightedAvgFullBarUsd - (24 / 0.7)) < 1e-4);
  // Simple avg = ($30 + $60) / 2 = $45
  assert.ok(Math.abs(g5hSummary.simpleAvgFullBarUsd - 45) < 1e-4);
  assert.ok(Math.abs(g5hSummary.minFullBarUsd - 30) < 1e-4);
  assert.ok(Math.abs(g5hSummary.maxFullBarUsd - 60) < 1e-4);

  // Pricing override doubles Gemini 4 Neon input ($3 -> $6) -> historical costs & averages double immediately!
  store2.setPricing({ overrides: { 'gemini-4-neon': { input: 6, cache: 0.15, output: 15 } } }, h.now());
  const detail2 = store2.accountDetail('acc1@example.com', h.now());
  const g5h2 = detail2.summaries.find((s) => s.groupKey === 'gemini' && s.window === '5h');
  assert.ok(Math.abs(g5h2.weightedAvgFullBarUsd - (48 / 0.7)) < 1e-4);

  // Reset pricing defaults restores original
  store2.setPricing({ resetDefaults: true }, h.now());
  const detail3 = store2.accountDetail('acc1@example.com', h.now());
  const g5h3 = detail3.summaries.find((s) => s.groupKey === 'gemini' && s.window === '5h');
  assert.ok(Math.abs(g5h3.weightedAvgFullBarUsd - (24 / 0.7)) < 1e-4);

  // Delete one run & clear account
  const runId = detail3.runs[0].id;
  assert.equal(store2.deleteRun(runId).removed, true);
  assert.equal(store2.accountDetail('acc1@example.com', h.now()).runs.length, 1);
  assert.equal(store2.clearAccount('acc1@example.com').removedRuns, 1);
  assert.equal(store2.accountDetail('acc1@example.com', h.now()).runs.length, 0);
});

test('restart persistence prevents double-counting when old DB is touched hours later, and v1->v2 upgrade seeds safely', () => {
  const h = mkHarness();
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 1, gWk: 1 }), now: h.now() });

  // Burn 1M input ($3) on conv_old
  h.advance(60_000);
  h.addGen('conv_old', { model: 'Gemini 4 Neon (XHigh)', input: 1_000_000, output: 0 });
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 0.9, gWk: 0.95 }), now: h.now() });

  // 2 hours pass (> 30 min RECENT_SEED_WINDOW_MS), sidecar restarts, and Antigravity touches conv_old.db!
  h.advance(2 * 60 * 60 * 1000);
  const store2 = h.reopen();
  h.touchDb('conv_old');
  store2.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 0.8, gWk: 0.9 }), now: h.now() });

  const detail = store2.accountDetail('acc1@example.com', h.now());
  const bar5h = detail.liveBars.find((b) => b.window === '5h');
  // Must still be exactly 1 request ($3), NOT 2 requests ($6)!
  assert.equal(bar5h.confirmedTokens.requests, 1);
  assert.equal(bar5h.confirmedTokens.input, 1_000_000);

  // Also test v1 -> v2 migration (no countedKeys field on disk)
  const raw = JSON.parse(fs.readFileSync(store2.filePath, 'utf8'));
  raw.version = 1;
  delete raw.countedKeys;
  fs.writeFileSync(store2.filePath, JSON.stringify(raw, null, 2), 'utf8');

  const store3 = h.reopen();
  h.advance(60_000);
  store3.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 0.8, gWk: 0.9 }), now: h.now() });
  // Touch conv_old again after v1->v2 upgrade
  h.advance(60_000);
  h.touchDb('conv_old');
  store3.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 0.75, gWk: 0.88 }), now: h.now() });

  const detail3 = store3.accountDetail('acc1@example.com', h.now());
  const bar5h3 = detail3.liveBars.find((b) => b.window === '5h');
  assert.equal(bar5h3.confirmedTokens.requests, 1);
});

test('per-bar startedAt floor prevents pre-reset generations from leaking into freshly reset 5h bar', () => {
  const h = mkHarness();
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 1, gWk: 1 }), now: h.now() });

  h.advance(60_000);
  const preResetTs = h.now();
  h.addGen('c1', { model: 'Gemini 4 Neon (XHigh)', input: 1_000_000, output: 0, finishedAtMs: preResetTs });
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 0.8, gWk: 0.95 }), now: h.now() });

  // 5h resets 2 minutes later; weekly stays active
  h.advance(120_000);
  h.store.sync({
    signedIn: true,
    email: 'acc1@example.com',
    groups: h.makeGroups({ g5h: 1.0, gWk: 0.95, g5hReset: '2026-12-10T11:00:00.000Z' }),
    now: h.now(),
  });

  // A late-flushed generation whose timestamp was BEFORE the 5h reset arrives
  h.advance(10_000);
  h.addGen('c1', { model: 'Gemini 4 Neon (XHigh)', input: 500_000, output: 0, finishedAtMs: preResetTs + 10_000 });
  h.store.sync({
    signedIn: true,
    email: 'acc1@example.com',
    groups: h.makeGroups({ g5h: 0.95, gWk: 0.93, g5hReset: '2026-12-10T11:00:00.000Z' }),
    now: h.now(),
  });

  const detail = h.store.accountDetail('acc1@example.com', h.now());
  const live5h = detail.liveBars.find((b) => b.window === '5h');
  const liveWk = detail.liveBars.find((b) => b.window === 'weekly');
  // Fresh 5h bar must NOT absorb pre-reset generation; weekly bar SHOULD absorb it
  assert.equal(live5h.confirmedTokens.requests, 0);
  assert.equal(liveWk.confirmedTokens.requests, 2);
});

test('same-cycle rolling upward drift does not trigger false reset, tracks refillObserved, and measures subsequent drop accurately', () => {
  const h = mkHarness();
  const wkReset = '2026-12-17T01:00:00.000Z';
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ gWk: 0.85, gWkReset: wkReset }), now: h.now() });

  // Drop 0.85 -> 0.80 (-5%) with $3
  h.advance(60_000);
  h.addGen('c1', { model: 'Gemini 4 Neon (XHigh)', input: 1_000_000, output: 0 });
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ gWk: 0.80, gWkReset: wkReset }), now: h.now() });

  // Rolling recovery +1.51% (0.80 -> 0.8151) with SAME resetAtIso -> must NOT finalize as reset!
  h.advance(60_000);
  const driftRes = h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ gWk: 0.8151, gWkReset: wkReset }), now: h.now() });
  assert.equal(driftRes.finalizedCount, 0);

  // Next request drops 0.8151 -> 0.7651 (-5%) with $3 -> cumulative quotaUsed must be ~10%, NOT 8.49%!
  h.advance(60_000);
  h.addGen('c1', { model: 'Gemini 4 Neon (XHigh)', input: 1_000_000, output: 0 });
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ gWk: 0.7651, gWkReset: wkReset }), now: h.now() });

  const detail = h.store.accountDetail('acc1@example.com', h.now());
  const wkBar = detail.liveBars.find((b) => b.window === 'weekly');
  assert.ok(Math.abs(wkBar.confirmedQuotaUsed - 0.10) < 1e-4);
  assert.ok(Math.abs(wkBar.refillObserved - 0.0151) < 1e-4);
  assert.ok(Math.abs(wkBar.liveEstimatedFullBarUsd - 60) < 0.1); // $6 / 0.10 = $60/bar

  // Large upward jump (>= 15%) even with same resetAtIso DOES trigger reset
  h.advance(60_000);
  const bigJump = h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ gWk: 1.0, gWkReset: wkReset }), now: h.now() });
  assert.equal(bigJump.finalizedCount, 1);

  // Reset to full with resetAtIso cleared to null also triggers reset
  h.advance(60_000);
  h.addGen('c1', { model: 'Gemini 4 Neon (XHigh)', input: 1_000_000, output: 0 });
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ gWk: 0.9, gWkReset: wkReset }), now: h.now() });
  h.advance(60_000);
  const cleared = h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ gWk: 1.0, gWkReset: null }), now: h.now() });
  assert.equal(cleared.finalizedCount, 1);
});

test('zero-token in-flight generation is counted once tokens appear, variants/roles & compaction stay separate, and finalizeNow preserves pending', () => {
  const h = mkHarness();
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 1, gWk: 1 }), now: h.now() });

  // Zero-token in-flight row appears first
  h.advance(30_000);
  h.addGen('c1', { model: 'Gemini 4 Neon (XHigh)', input: 0, output: 0, cacheRead: 0, genIdx: 0 });
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 1, gWk: 1 }), now: h.now() });
  // Same row later gets populated with real usage
  const entry = h.dbs.get('c1');
  entry.generations[0].usage = { input: 1_000_000, output: 0, cacheRead: 0, thinking: 0 };
  h.advance(10_000);
  h.touchDb('c1');

  // Add Neon (Medium), Orchestrator (Argon) planner vs execution, and a compaction checkpoint
  h.addGen('c1', { model: 'Gemini 4 Neon (Medium)', input: 1_000_000, output: 0, genIdx: 1 });
  h.addGen('c1', { model: 'Orchestrator (Argon)', role: 'planner', input: 1_000_000, output: 0, genIdx: 2 }); // $4
  h.addGen('c1', { model: 'Orchestrator (Argon)', role: 'execution', input: 1_000_000, output: 0, genIdx: 3 }); // $1.5 (hydrogen)
  h.addCheckpoint('c1', { stepIndex: 50, model: 'Gemini 4 Neon (Medium)', input: 500_000, output: 0 }); // $1.5
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 0.5, gWk: 0.9 }), now: h.now() });

  // Add a pending generation before manual finalizeNow
  h.advance(15_000);
  h.addGen('c1', { model: 'Gemini 4 Hydrogen (XHigh)', input: 1_000_000, output: 0, genIdx: 4 });
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 0.5, gWk: 0.9 }), now: h.now() });

  const man = h.store.finalizeNow({ email: 'acc1@example.com', groupKey: 'gemini', window: '5h', now: h.now() });
  assert.equal(man.finalizedCount, 1);

  const detail = h.store.accountDetail('acc1@example.com', h.now());
  const run = detail.runs[0];
  // 5 distinct model entries: Neon XHigh ($3), Neon Medium ($3), Orchestrator Argon planner ($4), Orchestrator Argon execution ($1.5), Neon Medium Compaction ($1.5) = $13
  assert.equal(run.models.length, 5);
  assert.ok(Math.abs(run.costUsd - 13) < 1e-6);
  const labels = run.models.map((m) => m.label);
  assert.ok(labels.includes('Gemini 4 Neon (XHigh)'));
  assert.ok(labels.includes('Gemini 4 Neon (Medium)'));
  assert.ok(labels.includes('Orchestrator (Argon)'));
  assert.ok(labels.includes('Orchestrator (Argon) · Execution'));
  assert.ok(labels.includes('Gemini 4 Neon (Medium) · Compaction'));

  // Summary also carries aggregated per-model breakdown
  const sum5h = detail.summaries.find((s) => s.groupKey === 'gemini' && s.window === '5h');
  assert.equal(sum5h.models.length, 5);

  // Continuing 5h live bar preserved the pending Hydrogen request
  const live5h = detail.liveBars.find((b) => b.window === '5h');
  assert.equal(live5h.pendingTokens.requests, 1);
  assert.equal(live5h.pendingModels[0].label, 'Gemini 4 Hydrogen (XHigh)');
});

test('branched conversation copying parent requestIds is not double-counted, and seedWatermarks skips pre-floor historical keys', () => {
  const h = mkHarness();
  // Seed an old historical generation (2 days before login) in conv_old whose DB gets touched at login
  const oldTs = h.now() - 2 * 24 * 60 * 60 * 1000;
  h.addGen('conv_old', { model: 'Gemini 4 Neon (XHigh)', input: 500_000, output: 0, requestId: 'old-hist-req-0', finishedAtMs: oldTs });

  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 1, gWk: 1 }), now: h.now() });

  // Verify seedWatermarks did NOT bloat persisted countedKeys with the 2-day-old generation
  const afterSeed = JSON.parse(fs.readFileSync(h.store.filePath, 'utf8'));
  assert.equal(afterSeed.countedKeys.some((k) => k.includes('old-hist-req-0')), false);

  // Parent conversation runs 2 requests ($3 each = $6)
  h.advance(60_000);
  h.addGen('conv_parent', { model: 'Gemini 4 Neon (XHigh)', input: 1_000_000, output: 0, requestId: 'shared-req-0', genIdx: 0 });
  h.addGen('conv_parent', { model: 'Gemini 4 Neon (XHigh)', input: 1_000_000, output: 0, requestId: 'shared-req-1', genIdx: 1 });
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 0.8, gWk: 0.94 }), now: h.now() });

  // User branches conv_parent -> conv_branch (copies both parent rows with identical requestIds + 1 new request)
  h.advance(60_000);
  h.addGen('conv_branch', { model: 'Gemini 4 Neon (XHigh)', input: 1_000_000, output: 0, requestId: 'shared-req-0', genIdx: 0 });
  h.addGen('conv_branch', { model: 'Gemini 4 Neon (XHigh)', input: 1_000_000, output: 0, requestId: 'shared-req-1', genIdx: 1 });
  h.addGen('conv_branch', { model: 'Gemini 4 Neon (XHigh)', input: 1_000_000, output: 0, requestId: 'branch-new-req-2', genIdx: 2 });
  h.store.sync({ signedIn: true, email: 'acc1@example.com', groups: h.makeGroups({ g5h: 0.7, gWk: 0.91 }), now: h.now() });

  const detail = h.store.accountDetail('acc1@example.com', h.now());
  const bar5h = detail.liveBars.find((b) => b.window === '5h');
  // Must count ONLY 3 unique requests ($9), NOT 5 ($15)!
  assert.equal(bar5h.confirmedTokens.requests, 3);
  assert.ok(Math.abs(bar5h.confirmedCostUsd - 9) < 1e-6);
  assert.ok(Math.abs(bar5h.liveEstimatedFullBarUsd - 30) < 1e-4);
});

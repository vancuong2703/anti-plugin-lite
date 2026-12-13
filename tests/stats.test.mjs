import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync, readFileSync, readdirSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { usageStats } from '../lib/stats.mjs';
import { scanFiles, dayKey } from '../lib/stats-worker.mjs';
import { readDatabase } from '../lib/database.mjs';
import { writeConversationDb } from './helpers/fixture-db.mjs';

const local = async (appData, files) => scanFiles(appData, files);

function assertReconciled(result) {
  for (const dim of ['byModel', 'byAccount', 'byProvider', 'byProject']) {
    assert.ok(result[dim].length <= 25);
    for (const k of ['input', 'output', 'cacheRead', 'total', 'requests']) {
      assert.equal(result[dim].reduce((n, r) => n + r[k], 0), result.totals[k], `${dim}.${k}`);
    }
    for (const r of result[dim]) assert.ok(r.share >= 0 && r.share <= 100);
  }
}

// Small protobuf encoder local to these tests; do not modify shared fixtures.
const vi = n => { const out = []; do { const b = n % 128; n = Math.floor(n / 128); out.push(b | (n ? 128 : 0)); } while (n); return Buffer.from(out); };
const pbInt = (field, n) => Buffer.concat([vi(field * 8), vi(n)]);
const pbBytes = (field, value) => { const b = Buffer.from(value); return Buffer.concat([vi(field * 8 + 2), vi(b.length), b]); };
function enrichDb(file, models, workspace) {
  const db = new DatabaseSync(file);
  try {
    for (const [idx, model] of models.entries()) {
      const chat = Buffer.concat([pbBytes(4, Buffer.concat([pbInt(2, 100), pbInt(3, 10), pbInt(5, 20)])), typeof model === 'number' ? pbInt(3, model) : pbBytes(21, model)]);
      db.prepare('UPDATE gen_metadata SET data=? WHERE idx=?').run(Buffer.concat([pbBytes(1, chat), pbInt(2, idx + 1)]), idx);
    }
    db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?,?)').run('main', pbBytes(1, pbBytes(1, workspace)));
  } finally { db.close(); }
}
test('v1 migration retains archives and attributes only new usage; every range reconciles', async t => {
  const { root } = setup(t);
  const dataDir = join(root, 'stats'); mkdirSync(dataDir);
  const date = dayKey(now);
  writeFileSync(join(dataDir, 'machine-token-ledger.json'), JSON.stringify({ version: 1, sources: {
    'conv:a': { kind: 'native', id: 'a', days: { [date]: { input: 90, output: 9, cacheRead: 900, requests: 1, lastMs: atDay(0) } } },
    'conv:archive': { kind: 'native', id: 'archive', days: { [dayKey(atDay(30))]: { input: 70, output: 7, requests: 1 } } },
  } }));
  writeFileSync(join(dataDir, 'account-history.json'), JSON.stringify({ accounts: [{ email: 'first@example.com', status: 'active' }] }));
  writeFileSync(join(dataDir, 'quota-meter.json'), JSON.stringify({ activeAccount: 'first@example.com', activeAccountSince: atDay(0, 9) }));
  const all = await usageStats(root, { now, dataDir, scanner: local });
  assert.equal(all.totals.total, 6896 + 77);
  assert.equal(all.byAccount.find(r => r.key === 'first@example.com').total, 166);
  const saved = JSON.parse(readFileSync(join(dataDir, 'machine-token-ledger.json'), 'utf8'));
  assert.equal(saved.version, 2);
  assert.equal(saved.sources['conv:archive'].days[dayKey(atDay(30))].input, 70);
  writeFileSync(join(dataDir, 'account-history.json'), JSON.stringify({ accounts: [{ email: 'second@example.com', status: 'active' }] }));
  for (const range of ['today', '7d', 'all']) {
    const r = await usageStats(root, { range, now, dataDir, scanner: local });
    assertReconciled(r);
    assert.ok(!r.byAccount.some(a => a.key === 'second@example.com' && a.total));
  }
});

test('multi-model native DB, account boundary, external asks and sessions reconcile and group projects', async t => {
  const root = mkdtempSync(join(tmpdir(), 'agy-dim-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'conversations'));
  const file = join(root, 'conversations', 'multi.db');
  writeConversationDb(file, [atDay(3), atDay(0, 8), atDay(0, 11)].map(ms => ({ input: 1, output: 1, ms })));
  enrichDb(file, ['shared', 342, 'shared'], 'file:///C:/Work/Project/');
  const summary = scanFiles(root, [{ name: 'multi.db', stamp: 'x' }]).results['multi.db'];
  assert.equal(summary.workspace, 'C:/Work/Project');
  assert.equal(summary.days[dayKey(now)].models['GPT-OSS 120B (Medium)'].input, 100);
  writeFileSync(join(root, 'account-history.json'), JSON.stringify({ accounts: [{ email: 'active@example.com', status: 'active' }] }));
  writeFileSync(join(root, 'quota-meter.json'), JSON.stringify({ activeAccountSince: atDay(0, 9) }));
  writeFileSync(join(root, 'external-sessions.json'), JSON.stringify({ sessions: [{ sessionId: 's', target: 'p::shared', providerName: 'Nhà cung cấp', cwd: 'c:/Work/Project/', usage: { input: 50, output: 5, cacheRead: 10 }, steps: [{}], updatedAt: now }] }));
  writeFileSync(join(root, 'external-ask-usage.json'), JSON.stringify({ example: { date: dayKey(now), providerId: 'p', providerName: 'Nhà cung cấp', model: 'ask', input: 7, output: 3, cacheRead: 2, requests: 1, lastMs: now } }));
  for (const range of ['today', '7d', 'all']) {
    const r = await usageStats(root, { range, now, dataDir: root, scanner: local });
    assertReconciled(r);
    assert.equal(r.totals.total, (range === 'today' ? 260 : 390) + 67);
    assert.equal(r.byAccount.find(a => a.key === 'active@example.com').total, 130);
    assert.equal(r.byModel.find(m => m.key === 'shared').source, 'mixed');
    assert.equal(r.byProvider.find(p => p.key === 'p').total, 67);
    assert.equal(r.byProject.find(p => p.key === 'c:/work/project').total, (range === 'today' ? 260 : 390) + 55);
  }
});

test('signed-out history overrides stale quota identity; fallback requires unreadable history', async t => {
  for (const history of [{ activeEmail: '' }, { activeEmail: null }, { accounts: [] }, { status: 'signed_out', accounts: [{ email: 'stale@example.com', status: 'active' }] }]) {
    const { root } = setup(t);
    writeFileSync(join(root, 'account-history.json'), JSON.stringify(history));
    writeFileSync(join(root, 'quota-meter.json'), JSON.stringify({ activeAccount: 'stale@example.com', activeAccountSince: atDay(0, 9) }));
    const r = await usageStats(root, { now, dataDir: root, scanner: local });
    assert.ok(r.byAccount.every(a => a.key === '__unknown__'));
  }
  for (const unreadable of [false, true]) {
    const { root } = setup(t);
    if (unreadable) writeFileSync(join(root, 'account-history.json'), '{broken');
    writeFileSync(join(root, 'quota-meter.json'), JSON.stringify({ activeAccount: 'fallback@example.com', activeAccountSince: atDay(0, 9) }));
    const r = await usageStats(root, { now, dataDir: root, scanner: local });
    assert.equal(r.byAccount.find(a => a.key === 'fallback@example.com').total, 1165);
  }
});

test('native deltas in existing days require a positive, timestamp-qualified account boundary', async t => {
  for (const since of [0, atDay(0, 12)]) {
    const { root, dir } = setup(t);
    await usageStats(root, { now, dataDir: root, scanner: local });
    writeFileSync(join(root, 'account-history.json'), JSON.stringify({ accounts: [{ email: 'new@example.com', status: 'active' }] }));
    writeFileSync(join(root, 'quota-meter.json'), JSON.stringify({ activeAccountSince: since }));
    const file = join(dir, 'a.db');
    rmSync(file);
    writeConversationDb(file, [{ input: 2000, output: 20, ms: atDay(0, 10) }]);
    const later = new Date(Date.now() + 60000); utimesSync(file, later, later);
    const r = await usageStats(root, { now, dataDir: root, scanner: local });
    assert.ok(!r.byAccount.some(a => a.key === 'new@example.com'));
    assertReconciled(r);
  }
});

test('corrupt ledger is backed up verbatim before rebuilding', async t => {
  const { root } = setup(t);
  const file = join(root, 'machine-token-ledger.json');
  const corrupt = '{lịch sử bị hỏng';
  writeFileSync(file, corrupt, 'utf8');
  const r = await usageStats(root, { now, dataDir: root, scanner: local });
  assert.equal(r.totals.total, 6896);
  const backups = readdirSync(root).filter(n => n.startsWith('machine-token-ledger.json.corrupt-'));
  assert.equal(backups.length, 1);
  assert.equal(readFileSync(join(root, backups[0]), 'utf8'), corrupt);
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).version, 2);
});

test('dimension caps roll tails into other without losing totals', async t => {
  const root = mkdtempSync(join(tmpdir(), 'agy-tail-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, 'external-sessions.json'), JSON.stringify({ sessions: Array.from({ length: 31 }, (_, i) => ({ sessionId: `s${i}`, target: `p${i}::m${i}`, cwd: `/projects/${i}`, usage: { input: i + 1, output: 1 }, steps: [{}], updatedAt: now })) }));
  const r = await usageStats(root, { now, dataDir: root, scanner: local });
  assertReconciled(r);
  for (const dim of ['byModel', 'byProvider', 'byProject']) {
    assert.equal(r[dim].length, 25);
    assert.ok(r[dim].some(row => row.key === '__other__'));
  }
});

const now = new Date(2026, 5, 15, 14, 0, 0).getTime();
const atDay = (back, hour = 10) => { const d = new Date(now); d.setDate(d.getDate() - back); d.setHours(hour, 0, 0, 0); return d.getTime(); };

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'agy-stats-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'conversations');
  mkdirSync(dir);
  // a: today 100/10/1000 + 3d ago 200/20/0 ; b: 30d ago 5000/500/0 + today 50/5/0 ; c: 3d ago 10/1/0
  writeConversationDb(join(dir, 'a.db'), [
    { input: 100, output: 10, cacheRead: 1000, ms: atDay(0) }, { input: 200, output: 20, cacheRead: 0, ms: atDay(3) }]);
  writeConversationDb(join(dir, 'b.db'), [
    { input: 5000, output: 500, cacheRead: 0, ms: atDay(30) }, { input: 50, output: 5, cacheRead: 0, ms: atDay(0, 11) }]);
  writeConversationDb(join(dir, 'c.db'), [{ input: 10, output: 1, cacheRead: 0, ms: atDay(3) }]);
  return { root, dir };
}

test('ranges count generations by local day of now', async t => {
  const { root } = setup(t);
  const today = await usageStats(root, { range: 'today', now, scanner: local });
  assert.deepEqual(today.totals, { input: 150, output: 15, cacheRead: 1000, total: 1165, requests: 2 });
  assert.deepEqual(today.conversations.map(c => c.id).sort(), ['a', 'b']);
  const week = await usageStats(root, { range: '7d', now, scanner: local });
  assert.equal(week.totals.requests, 4);
  assert.equal(week.totals.input, 360);
  const all = await usageStats(root, { range: 'all', now, scanner: local });
  assert.equal(all.totals.requests, 5);
  assert.equal(all.totals.input, 5360);
  assert.equal(all.scanned, 3);
});

test('7d includes exactly 7 local days and totals equal the sum of conversations', async t => {
  const { root, dir } = setup(t);
  writeConversationDb(join(dir, 'd.db'), [
    { input: 1, output: 1, cacheRead: 0, ms: atDay(6) }, { input: 1000, output: 0, cacheRead: 0, ms: atDay(7) }]);
  const week = await usageStats(root, { range: '7d', now, scanner: local });
  assert.equal(week.conversations.find(c => c.id === 'd').input, 1);
  const sum = key => week.conversations.reduce((n, c) => n + c[key], 0);
  for (const key of ['input', 'output', 'cacheRead', 'total', 'requests']) assert.equal(week.totals[key], sum(key));
});

test('conversations are ranked by total descending and cut to top', async t => {
  const { root } = setup(t);
  const all = await usageStats(root, { range: 'all', now, scanner: local });
  assert.deepEqual(all.conversations.map(c => c.id), ['b', 'a', 'c']);
  assert.equal(all.conversations[0].lastMs, atDay(0, 11));
  const top = await usageStats(root, { range: 'all', now, top: 2, scanner: local });
  assert.equal(top.conversations.length, 2);
  assert.equal(top.totals.requests, 5);
});

test('second call serves unchanged files from cache and re-reads only the changed one', async t => {
  const { root, dir } = setup(t);
  assert.equal((await usageStats(root, { range: 'all', now, scanner: local })).cached, 0);
  assert.equal((await usageStats(root, { range: 'all', now, scanner: local })).cached, 3);
  const later = new Date(Date.now() + 20000);
  utimesSync(join(dir, 'c.db'), later, later);
  assert.equal((await usageStats(root, { range: 'all', now, scanner: local })).cached, 2);
});

test('corrupt db files are skipped and non-db names ignored', async t => {
  const { root, dir } = setup(t);
  writeFileSync(join(dir, 'broken.db'), 'this is not sqlite');
  writeFileSync(join(dir, 'notes.txt'), 'x');
  const r = await usageStats(root, { range: 'all', now, scanner: local });
  assert.equal(r.totals.requests, 5);
  assert.ok(!r.conversations.some(c => c.id === 'broken'));
  assert.equal((await usageStats(join(root, 'missing'), { range: 'all', now, scanner: local })).totals.requests, 0);
});

test('readDatabase cache:false returns fresh objects instead of LRU entries', async t => {
  const { root } = setup(t);
  assert.equal(readDatabase(root, 'a'), readDatabase(root, 'a'));
  assert.notEqual(readDatabase(root, 'c', { cache: false }), readDatabase(root, 'c', { cache: false }));
});

test('only changed files are rescanned and deleted files drop out', async t => {
  const { root, dir } = setup(t);
  const calls = [];
  const spy = async (a, files) => { calls.push(files.map(f => f.name).sort()); return scanFiles(a, files); };
  await usageStats(root, { range: 'all', now, scanner: spy });
  const later = new Date(Date.now() + 30000);
  utimesSync(join(dir, 'b.db'), later, later);
  await usageStats(root, { range: 'all', now, scanner: spy });
  rmSync(join(dir, 'c.db'));
  const r = await usageStats(root, { range: 'all', now, scanner: spy });
  assert.deepEqual(calls, [['a.db', 'b.db', 'c.db'], ['b.db']]);
  assert.equal(r.scanned, 2);
  assert.ok(!r.conversations.some(c => c.id === 'c'));
});

test('concurrent calls share one scan', async t => {
  const { root } = setup(t);
  let n = 0;
  const slow = async (a, files) => { n++; await new Promise(r => setTimeout(r, 20)); return scanFiles(a, files); };
  const [x, y] = await Promise.all([usageStats(root, { scanner: slow, now }), usageStats(root, { scanner: slow, now })]);
  assert.equal(n, 1);
  assert.equal(x, y);
});

test('scanner timeout yields a partial reply and failure falls back in-process', async t => {
  const { root } = setup(t);
  const partial = await usageStats(root, { now, scanner: async () => ({ results: {}, errors: [], partial: true }) });
  assert.equal(partial.partial, true);
  assert.equal(partial.totals.requests, 0);
  const fallback = await usageStats(root, { now, scanner: async () => { throw new Error('fork failed'); } });
  assert.equal(fallback.inProcess, true);
  assert.equal(fallback.totals.requests, 5);
});

test('real child process scan matches in-process totals', async t => {
  const { root } = setup(t);
  const r = await usageStats(root, { range: 'all', now });
  assert.equal(r.inProcess, undefined);
  assert.equal(r.partial, undefined);
  assert.deepEqual(r.totals, { input: 5360, output: 536, cacheRead: 1000, total: 6896, requests: 5 });
});

test('default top caps returned conversations at 10 while totaling all scanned conversations', async t => {
  const root = mkdtempSync(join(tmpdir(), 'agy-stats-top10-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, 'conversations');
  mkdirSync(dir);
  for (let i = 1; i <= 12; i++) {
    writeConversationDb(join(dir, `c${i}.db`), [{ input: i * 100, output: 0, cacheRead: 0, ms: atDay(0) }]);
  }
  const r = await usageStats(root, { range: 'all', now, scanner: local });
  assert.equal(r.conversations.length, 10);
  assert.equal(r.conversations[0].id, 'c12');
  assert.equal(r.conversations[9].id, 'c3');
  assert.equal(r.totals.requests, 12);
});

test('machine-wide persistent ledger tracks native + external sessions, daily heatmap, cacheHitRate, and archived sources', async t => {
  const { root, dir } = setup(t);
  const dataDir = mkdtempSync(join(tmpdir(), 'agy-stats-ledger-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));

  // External sessions: s1 has 200 raw input including 80 cacheRead -> 120 uncached input, 20 output, 2 steps
  writeFileSync(join(dataDir, 'external-sessions.json'), JSON.stringify({
    version: 1,
    sessions: [
      {
        sessionId: 'ext_1',
        usage: { input: 200, output: 20, total: 220, cacheRead: 80 },
        steps: [{}, {}],
        updatedAt: atDay(0, 12),
      },
      {
        sessionId: 'ext_2',
        usage: { input: 100, output: 10, total: 110, cacheRead: 0 },
        steps: [],
        createdAt: atDay(10, 9),
      },
    ],
  }), 'utf8');

  const r1 = await usageStats(root, { range: 'all', now, scanner: local, dataDir });
  assert.equal(r1.machineCumulative, true);
  assert.equal(r1.sourcesTracked, 5); // a, b, c + ext_1, ext_2
  assert.deepEqual(Object.keys(r1.totals).sort(), ['cacheRead', 'input', 'output', 'requests', 'total']);
  assert.deepEqual(r1.bySource.native, {
    input: 5360,
    output: 536,
    cacheRead: 1000,
    total: 6896,
    requests: 5,
    cacheHitRate: 15.7, // 1000 / (5360 + 1000) = 15.723% -> 15.7
  });
  assert.deepEqual(r1.bySource.external, {
    input: 220, // (200 - 80) + 100
    output: 30,
    cacheRead: 80,
    total: 330,
    requests: 3, // max(1, 2) + max(1, 0)
    cacheHitRate: 26.7, // 80 / (220 + 80)
  });
  assert.deepEqual(r1.totals, {
    input: 5580,
    output: 566,
    cacheRead: 1080,
    total: 7226,
    requests: 8,
  });
  assert.equal(r1.cacheHitRate, 16.2); // 1080 / (5580 + 1080) = 16.216% -> 16.2

  // Daily heatmap: Monday 13 weeks prior through dayKey(now) (2026-06-15 is Monday -> 92 days)
  assert.equal(r1.daily.length, 92);
  assert.equal(r1.daily[r1.daily.length - 1].date, '2026-06-15');
  assert.equal(r1.daily[r1.daily.length - 1].input, 270); // a(100) + b(50) + ext_1(120)
  assert.equal(r1.daily[r1.daily.length - 1].cacheRead, 1080); // a(1000) + ext_1(80)
  // Active days: day 0, day 3, day 10, day 30 -> 4
  assert.equal(r1.activeDays, 4);

  // Resume ext_1 on same day with higher usage -> delta only, no double-count; also delete c.db & drop ext_2
  rmSync(join(dir, 'c.db'));
  writeFileSync(join(dataDir, 'external-sessions.json'), JSON.stringify({
    version: 1,
    sessions: [
      {
        sessionId: 'ext_1',
        usage: { input: 350, output: 35, total: 385, cacheRead: 180 },
        steps: [{}, {}, {}],
        updatedAt: atDay(0, 13),
      },
    ],
  }), 'utf8');

  const r2 = await usageStats(root, { range: 'all', now, scanner: local, dataDir });
  assert.equal(r2.sourcesTracked, 5); // c.db & ext_2 preserved in ledger
  assert.equal(r2.bySource.native.total, 6896); // c.db still counted
  const archivedC = r2.conversations.find(c => c.id === 'c');
  assert.equal(archivedC.archived, true);
  assert.equal(r2.conversations.find(c => c.id === 'a').archived, undefined);
  assert.equal(r2.bySource.external.input, 270); // (350 - 180) + 100
  assert.equal(r2.bySource.external.cacheRead, 180);
  assert.equal(r2.bySource.external.output, 45);
  assert.equal(r2.bySource.external.requests, 4);

  // Concurrent calls for different ranges don't collide
  const [rToday, r7d] = await Promise.all([
    usageStats(root, { range: 'today', now, scanner: local, dataDir }),
    usageStats(root, { range: '7d', now, scanner: local, dataDir }),
  ]);
  assert.equal(rToday.range, 'today');
  assert.equal(r7d.range, '7d');
  assert.ok(r7d.totals.total > rToday.totals.total);
  assertReconciled(r7d);
});

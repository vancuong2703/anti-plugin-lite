import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { usageStats } from '../lib/stats.mjs';
import { readDatabase } from '../lib/database.mjs';
import { writeConversationDb } from './helpers/fixture-db.mjs';

const DAY = 86400000;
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

test('ranges count generations by local day of now', t => {
  const { root } = setup(t);
  const today = usageStats(root, { range: 'today', now });
  assert.deepEqual(today.totals, { input: 150, output: 15, cacheRead: 1000, total: 1165, requests: 2 });
  assert.deepEqual(today.conversations.map(c => c.id).sort(), ['a', 'b']);
  const week = usageStats(root, { range: '7d', now });
  assert.equal(week.totals.requests, 4);
  assert.equal(week.totals.input, 360);
  const all = usageStats(root, { range: 'all', now });
  assert.equal(all.totals.requests, 5);
  assert.equal(all.totals.input, 5360);
  assert.equal(all.scanned, 3);
});

test('7d includes exactly 7 local days and totals equal the sum of conversations', t => {
  const { root, dir } = setup(t);
  writeConversationDb(join(dir, 'd.db'), [
    { input: 1, output: 1, cacheRead: 0, ms: atDay(6) }, { input: 1000, output: 0, cacheRead: 0, ms: atDay(7) }]);
  const week = usageStats(root, { range: '7d', now });
  assert.equal(week.conversations.find(c => c.id === 'd').input, 1);
  const sum = key => week.conversations.reduce((n, c) => n + c[key], 0);
  for (const key of ['input', 'output', 'cacheRead', 'total', 'requests']) assert.equal(week.totals[key], sum(key));
});

test('conversations are ranked by total descending and cut to top', t => {
  const { root } = setup(t);
  const all = usageStats(root, { range: 'all', now });
  assert.deepEqual(all.conversations.map(c => c.id), ['b', 'a', 'c']);
  assert.equal(all.conversations[0].lastMs, atDay(0, 11));
  const top = usageStats(root, { range: 'all', now, top: 2 });
  assert.equal(top.conversations.length, 2);
  assert.equal(top.totals.requests, 5);
});

test('second call serves unchanged files from cache and re-reads only the changed one', t => {
  const { root, dir } = setup(t);
  assert.equal(usageStats(root, { range: 'all', now }).cached, 0);
  assert.equal(usageStats(root, { range: 'all', now }).cached, 3);
  const later = new Date(Date.now() + 20000);
  utimesSync(join(dir, 'c.db'), later, later);
  assert.equal(usageStats(root, { range: 'all', now }).cached, 2);
});

test('corrupt db files are skipped and non-db names ignored', t => {
  const { root, dir } = setup(t);
  writeFileSync(join(dir, 'broken.db'), 'this is not sqlite');
  writeFileSync(join(dir, 'notes.txt'), 'x');
  const r = usageStats(root, { range: 'all', now });
  assert.equal(r.totals.requests, 5);
  assert.ok(!r.conversations.some(c => c.id === 'broken'));
  assert.equal(usageStats(join(root, 'missing'), { range: 'all', now }).totals.requests, 0);
});

test('readDatabase cache:false returns fresh objects instead of LRU entries', t => {
  const { root } = setup(t);
  assert.equal(readDatabase(root, 'a'), readDatabase(root, 'a'));
  assert.notEqual(readDatabase(root, 'c', { cache: false }), readDatabase(root, 'c', { cache: false }));
});

// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – tests/session.test.mjs, tests/session-parser.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, copyFileSync, rmSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readDatabase, decodeGeneration } from '../lib/database.mjs';
import { fields } from '../lib/protobuf.mjs';

const varint = value => { const a = []; let n = BigInt(value); do { let b = Number(n & 127n); n >>= 7n; if (n) b |= 128; a.push(b); } while (n); return Buffer.from(a); };
const integer = (n, value) => Buffer.concat([varint(n * 8), varint(value)]);
const bytes = (n, value) => { const b = Buffer.from(value); return Buffer.concat([varint(n * 8 + 2), varint(b.length), b]); };
const concat = (...parts) => Buffer.concat(parts);
const duration = seconds => concat(integer(1, seconds));
const timestamp = seconds => concat(integer(1, seconds));
const context = concat(integer(1, 48000), integer(4, 200000), bytes(3, bytes(1, concat(bytes(1, 'System Prompt'), integer(4, 6000)))));
const generation = bytes(1, concat(bytes(4, concat(integer(2, 500), integer(3, 100), integer(5, 1500))), bytes(9, bytes(10, context)), bytes(11, duration(2)), bytes(12, duration(5)), bytes(19, 'fixture-model')));

test('reads provider timings and actual context capacity from protobuf', () => {
  const g = decodeGeneration(generation);
  assert.equal(g.providerInputTokens, 2000); assert.equal(g.context.maxTokens, 200000); assert.equal(g.context.usedTokens, 48000);
  assert.equal(g.ttftMs, 2000); assert.equal(g.streamingMs, 5000); assert.equal(g.outputTokens, 100);
  assert.equal(g.context.categories[0].tokens, 6000);
  assert.throws(() => fields(Buffer.from([10, 8, 1])), /Truncated/);
  const enumOnlyGen = bytes(1, concat(integer(3, 1532), bytes(4, concat(integer(2, 100), integer(3, 50)))));
  const gEnum = decodeGeneration(enumOnlyGen);
  assert.equal(gEnum.modelEnum, 1532);
  assert.equal(gEnum.modelName, 'Gemini 4 Neon (High)');
});

test('readDatabase maps generations, steps and workspace onto the public shape', t => {
  const root = mkdtempSync(join(tmpdir(), 'agy-db-shape-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'conversations'));
  const db = new DatabaseSync(join(root, 'conversations', 'shape.db'));
  db.exec('CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,status INTEGER,metadata BLOB); CREATE TABLE trajectory_metadata_blob(id TEXT PRIMARY KEY,data BLOB);');
  const gen = bytes(1, concat(bytes(4, concat(integer(2, 500), integer(3, 100), integer(5, 1500), integer(9, 7))), bytes(9, bytes(10, context)), bytes(11, duration(2)), bytes(12, duration(5)), bytes(19, 'fixture-model'), bytes(20, concat(bytes(1, 'request_id'), bytes(2, 'req-1'))))) ;
  db.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(0, concat(gen, integer(2, 1)));
  db.prepare('INSERT INTO steps VALUES (?,?,?,?)').run(1, 15, 3, concat(bytes(1, timestamp(1735689601)), bytes(8, timestamp(1735689608))));
  db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?,?)').run('main', bytes(1, bytes(1, 'file:///c%3A/work/proj')));
  db.close();
  const r = readDatabase(root, 'shape');
  assert.deepEqual(r.steps, [{ idx: 1, stepType: 15, status: 3, createdAtMs: 1735689601000, completedAtMs: 1735689608000 }]);
  assert.equal(r.workspace, 'c:/work/proj');
  const [g0] = r.generations;
  assert.deepEqual(g0.stepIndices, [1]);
  assert.equal(g0.model, 'fixture-model');
  assert.deepEqual(g0.usage, { input: 500, output: 100, cacheRead: 1500, thinking: 7 });
  assert.deepEqual(g0.context, { usedTokens: 48000, maxTokens: 200000 });
  assert.equal(g0.startedAtMs, 1735689601000);
  assert.equal(g0.finishedAtMs, 1735689608000);
  assert.equal(g0.requestId, 'req-1');
  assert.equal(g0.ttftMs, 2000);
  assert.equal(g0.streamingMs, 5000);
});

test("returns null for missing db and for invalid id '../x'", t => {
  const root = mkdtempSync(join(tmpdir(), 'agy-db-null-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'conversations'));
  assert.equal(readDatabase(root, 'missing'), null);
  assert.equal(readDatabase(root, '../x'), null);
  assert.equal(readDatabase(root, ''), null);
});

test('database parse cache keeps 16 entries and evicts the least recently used DB', t => {
  const appDataDir = mkdtempSync(join(tmpdir(), 'agy-db-lru-'));
  t.after(() => rmSync(appDataDir, { recursive: true, force: true }));
  const conversations = join(appDataDir, 'conversations');
  mkdirSync(conversations);
  const firstFile = join(conversations, '0.db');
  const db = new DatabaseSync(firstFile);
  try {
    db.exec('CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB);');
  } finally { db.close(); }
  const first = readDatabase(appDataDir, '0');
  assert.ok(first);
  let second;
  for (let i = 1; i < 16; i++) {
    copyFileSync(firstFile, join(conversations, `${i}.db`));
    const parsed = readDatabase(appDataDir, String(i));
    assert.ok(parsed);
    if (i === 1) second = parsed;
  }
  assert.equal(readDatabase(appDataDir, '0'), first);
  copyFileSync(firstFile, join(conversations, '16.db'));
  assert.ok(readDatabase(appDataDir, '16'));
  assert.equal(readDatabase(appDataDir, '0'), first);
  assert.notEqual(readDatabase(appDataDir, '1'), second);
  const modified = new Date(Date.now() + 10000);
  utimesSync(firstFile, modified, modified);
  assert.notEqual(readDatabase(appDataDir, '0'), first);
});

test('readDatabase infers planner/execution roles and extracts compaction checkpointRequests', t => {
  const root = mkdtempSync(join(tmpdir(), 'agy-db-orch-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'conversations'));
  const db = new DatabaseSync(join(root, 'conversations', 'orch.db'));
  db.exec('CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,status INTEGER,metadata BLOB);');
  // Gen 0: planner (1535) with no planExecute field -> inferred as planner from Gen 1
  const chatPlanner = bytes(1, concat(
    integer(3, 1535),
    bytes(4, concat(integer(2, 1000), integer(3, 200), integer(5, 5000))),
    bytes(21, 'Gemini 4 Neon (XHigh)'),
  ));
  // Gen 1: execution (1533) with CascadePlannerConfig(3) -> PlanExecuteConfig(60) -> executionModelEnum(1)=1533
  const chatExec = bytes(1, concat(
    integer(3, 1533),
    bytes(4, concat(integer(2, 2000), integer(3, 400), integer(5, 8000))),
    bytes(21, 'Gemini 4 Neon (Medium)'),
  ));
  const plannerCfg = bytes(3, bytes(60, integer(1, 1533)));
  db.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(0, concat(chatPlanner, integer(2, 1)));
  db.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(1, concat(chatExec, integer(2, 2), plannerCfg));
  db.prepare('INSERT INTO steps VALUES (?,?,?,?)').run(1, 15, 3, concat(bytes(1, timestamp(1735689601)), bytes(8, timestamp(1735689602))));
  db.prepare('INSERT INTO steps VALUES (?,?,?,?)').run(2, 15, 3, concat(bytes(1, timestamp(1735689605)), bytes(8, timestamp(1735689606))));
  // Step 3: step_type=23 (checkpoint/compaction) with usage in field 9 (modelEnum=1533, in=500000, out=3000, cache=0)
  const cpMeta = concat(
    bytes(1, timestamp(1735689610)),
    bytes(8, timestamp(1735689612)),
    bytes(9, concat(integer(1, 1533), integer(2, 500000), integer(3, 3000), integer(5, 0), bytes(7, 'cp-req-1'))),
  );
  db.prepare('INSERT INTO steps VALUES (?,?,?,?)').run(3, 23, 3, cpMeta);
  db.close();

  const r = readDatabase(root, 'orch', { force: true, cache: false });
  assert.equal(r.generations.length, 2);
  assert.equal(r.generations[0].genIdx, 0);
  assert.equal(r.generations[0].modelEnum, 1535);
  assert.equal(r.generations[0].role, 'planner');
  assert.equal(r.generations[1].genIdx, 1);
  assert.equal(r.generations[1].modelEnum, 1533);
  assert.equal(r.generations[1].executionModelEnum, 1533);
  assert.equal(r.generations[1].role, 'execution');

  assert.equal(r.checkpointRequests.length, 1);
  const [cp] = r.checkpointRequests;
  assert.equal(cp.stepIndex, 3);
  assert.equal(cp.model, 'Gemini 4 Neon (Medium)');
  assert.equal(cp.modelEnum, 1533);
  assert.equal(cp.role, 'compaction');
  assert.deepEqual(cp.usage, { input: 500000, output: 3000, cacheRead: 0, thinking: 0 });
  assert.equal(cp.requestId, 'cp-req-1');
  assert.equal(cp.finishedAtMs, 1735689612000);
});

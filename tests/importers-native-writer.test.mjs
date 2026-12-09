import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  encodeBytesField,
  encodeStringField,
  parseWireFields,
  moveLocalConversation,
} from '../lib/move-conversation.mjs';
import { readDatabase, readWorkspace } from '../lib/database.mjs';
import {
  encodeTimestamp,
  encodeUserInputStep,
  encodePlannerResponseStep,
  upsertSummariesProtoMap,
  removeFromSummariesProtoMap,
  writeNativeConversation,
  removeNativeConversation,
} from '../lib/importers/native-writer.mjs';

function createSummaryDb(sumDbPath) {
  const sdb = new DatabaseSync(sumDbPath);
  sdb.exec(`
    CREATE TABLE conversation_summaries (
      conversation_id text PRIMARY KEY,
      title text NOT NULL DEFAULT "",
      preview text NOT NULL DEFAULT "",
      step_count integer NOT NULL DEFAULT 0,
      last_modified_time datetime NOT NULL,
      workspace_uris text NOT NULL,
      status text NOT NULL DEFAULT "",
      source text NOT NULL DEFAULT "",
      project_id text NOT NULL DEFAULT "",
      agent_name text NOT NULL DEFAULT "",
      parent_conversation_id text NOT NULL DEFAULT "",
      nesting_depth integer NOT NULL DEFAULT 0,
      battle_id text NOT NULL DEFAULT "",
      winning_conversation_id text NOT NULL DEFAULT "",
      not_fully_idle numeric NOT NULL DEFAULT false,
      killed numeric NOT NULL DEFAULT false,
      last_user_input_time datetime NOT NULL,
      last_user_input_step_index integer NOT NULL DEFAULT -1,
      app_data_dir text NOT NULL DEFAULT "",
      raw_summary blob,
      group_id text NOT NULL DEFAULT ""
    );
    CREATE VIRTUAL TABLE conversations_fts USING fts5(
      conversation_id UNINDEXED,
      chunk_index UNINDEXED,
      chunk_first_step UNINDEXED,
      chunk_last_step UNINDEXED,
      last_modified_time UNINDEXED,
      step_count UNINDEXED,
      last_step_created_at UNINDEXED,
      archived UNINDEXED,
      user_step_byte_offsets UNINDEXED,
      agent_step_byte_offsets UNINDEXED,
      title,
      workspace,
      project,
      user_body,
      agent_body
    );
  `);
  sdb.close();
}

test('writeNativeConversation produces valid Antigravity 2.39 SQLite/protobuf DB readable by Agy Lite and movable, then removes cleanly', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-native-writer-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const appData = path.join(root, 'antigravity');
  const projectsDir = path.join(root, 'projects');
  const wsA = path.join(root, 'MÔN_HỌC', 'LSD');
  const wsB = path.join(root, 'TOOL', 'other-repo');
  fs.mkdirSync(path.join(appData, 'conversations'), { recursive: true });
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(wsA, { recursive: true });
  fs.mkdirSync(path.join(wsB, '.git'), { recursive: true });
  fs.writeFileSync(path.join(wsB, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');

  const toUri = (p) => pathToFileURL(p).href.replace(/^file:\/\/\/([a-zA-Z]):\//, (_, d) => `file:///${d.toLowerCase()}%3A/`);
  const uriA = toUri(wsA);
  const uriB = toUri(wsB);

  fs.writeFileSync(path.join(projectsDir, 'proj-lsd.json'), JSON.stringify({
    id: 'proj-lsd',
    name: 'LSD',
    projectResources: { resources: [{ folderUri: uriA }] },
  }), 'utf8');
  fs.writeFileSync(path.join(projectsDir, 'proj-other.json'), JSON.stringify({
    id: 'proj-other',
    name: 'other-repo',
    projectResources: { resources: [{ gitFolder: { folderUri: uriB, defaultBranch: 'main' } }] },
  }), 'utf8');

  const sumDbPath = path.join(appData, 'conversation_summaries.db');
  createSummaryDb(sumDbPath);

  // Pre-seed agyhub_summaries_proto.pb with an existing conversation that must remain untouched byte-for-byte
  const existingSummary = encodeStringField(1, 'Existing Chat Untouched');
  const existingEntry = encodeBytesField(1, Buffer.concat([
    Buffer.from(encodeStringField(1, 'existing-cid')),
    Buffer.from(encodeBytesField(2, existingSummary)),
  ]));
  const protoPath = path.join(appData, 'agyhub_summaries_proto.pb');
  fs.writeFileSync(protoPath, existingEntry);

  const cid = '11111111-2222-4333-8444-555555555555';
  const res = writeNativeConversation({
    cascadeId: cid,
    title: 'Imported Claude Session',
    targetProjectId: 'proj-lsd',
    appData,
    projectsDir,
    createdAtMs: 1796618574500,
    modelName: 'claude-opus',
    messages: [
      { role: 'user', text: 'Xin chào từ Claude Code!' },
      { role: 'assistant', thinking: 'Checking context', text: 'Chào bạn, đã nhập lịch sử thành công.' },
    ],
  });

  assert.equal(res.ok, true);
  assert.equal(res.cascadeId, cid);
  assert.equal(res.stepCount, 2);
  assert.deepEqual(res.updated, {
    convDb: true,
    summaryDb: true,
    fts: true,
    protoCache: true,
    annotations: true,
    transcript: true,
  });

  // Guard: refuses to overwrite an existing conversation DB
  assert.throws(
    () => writeNativeConversation({
      cascadeId: cid,
      title: 'Duplicate',
      targetProjectId: 'proj-lsd',
      appData,
      projectsDir,
      messages: [{ role: 'user', text: 'dup' }],
    }),
    /CONVERSATION_ALREADY_EXISTS/,
  );

  // Verify SQLite integrity, pragmas (user_version=1, page_size=32768), tables, trajectory_meta, steps protobuf, and shared turnId
  const cdb = new DatabaseSync(res.dbPath, { readOnly: true });
  try {
    assert.equal(cdb.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
    assert.equal(cdb.prepare('PRAGMA user_version').get().user_version, 1);
    assert.equal(cdb.prepare('PRAGMA page_size').get().page_size, 32768);
    const metaRow = cdb.prepare('SELECT * FROM trajectory_meta').get();
    assert.equal(metaRow.cascade_id, cid);
    assert.equal(metaRow.trajectory_type, 4);
    assert.equal(metaRow.source, 1);

    const steps = cdb.prepare('SELECT idx, step_type, status, metadata, step_payload FROM steps ORDER BY idx').all();
    assert.equal(steps.length, 2);
    assert.equal(steps[0].step_type, 14);
    assert.equal(steps[1].step_type, 15);
    assert.equal(steps[0].status, 3);
    assert.equal(steps[1].status, 3);

    const m0 = parseWireFields(steps[0].metadata);
    const m1 = parseWireFields(steps[1].metadata);
    const turn0 = Buffer.from(m0.find((f) => f.fieldNo === 12).payload).toString('utf8');
    const turn1 = Buffer.from(m1.find((f) => f.fieldNo === 12).payload).toString('utf8');
    assert.equal(turn0, turn1, 'paired user + assistant turns must share turn_id');

    const p0 = parseWireFields(steps[0].step_payload);
    const uIn = parseWireFields(p0.find((f) => f.fieldNo === 19).payload);
    assert.equal(Buffer.from(uIn.find((f) => f.fieldNo === 2).payload).toString('utf8'), 'Xin chào từ Claude Code!');

    const p1 = parseWireFields(steps[1].step_payload);
    const aOut = parseWireFields(p1.find((f) => f.fieldNo === 20).payload);
    assert.equal(Buffer.from(aOut.find((f) => f.fieldNo === 1).payload).toString('utf8'), 'Chào bạn, đã nhập lịch sử thành công.');
    assert.equal(Buffer.from(aOut.find((f) => f.fieldNo === 3).payload).toString('utf8'), 'Checking context');
    assert.equal(Buffer.from(aOut.find((f) => f.fieldNo === 8).payload).toString('utf8'), 'Chào bạn, đã nhập lịch sử thành công.');
  } finally {
    cdb.close();
  }

  // Verify Agy Lite's own readDatabase & readWorkspace read the synthetic DB cleanly
  const parsedDb = readDatabase(appData, cid, { cache: false });
  assert.ok(parsedDb);
  assert.equal(parsedDb.steps.length, 2);
  assert.ok(parsedDb.workspace && parsedDb.workspace.endsWith('/LSD'));
  const wsRead = readWorkspace(appData, cid);
  assert.ok(wsRead && wsRead.endsWith('/LSD'));

  // Verify summary DB + FTS + annotations + transcript + proto cache (existing entry untouched!)
  const sdb = new DatabaseSync(sumDbPath, { readOnly: true });
  try {
    const sRow = sdb.prepare('SELECT title, step_count, project_id, workspace_uris, status, last_user_input_step_index FROM conversation_summaries WHERE conversation_id = ?').get(cid);
    assert.equal(sRow.title, 'Imported Claude Session');
    assert.equal(sRow.step_count, 2);
    assert.equal(sRow.project_id, 'proj-lsd');
    assert.equal(sRow.last_user_input_step_index, 0);
    assert.deepEqual(JSON.parse(sRow.workspace_uris), [uriA]);
    assert.equal(sRow.status, 'CASCADE_RUN_STATUS_IDLE');

    const ftsRows = sdb.prepare('SELECT chunk_index, title, workspace, project, user_body, agent_body FROM conversations_fts WHERE conversation_id = ? ORDER BY chunk_index').all(cid);
    assert.equal(ftsRows.length, 2);
    assert.equal(ftsRows[0].title, 'Imported Claude Session');
    assert.match(ftsRows[1].user_body, /Xin chào từ Claude Code!/);
    assert.match(ftsRows[1].agent_body, /Chào bạn, đã nhập lịch sử thành công\./);
  } finally {
    sdb.close();
  }

  const annTxt = fs.readFileSync(path.join(appData, 'annotations', `${cid}.pbtxt`), 'utf8');
  assert.match(annTxt, /^title:"Imported Claude Session" last_user_view_time:\{seconds:\d+ nanos:\d+\}$/);

  const txLines = fs.readFileSync(path.join(appData, 'brain', cid, '.system_generated', 'logs', 'transcript.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(txLines.length, 2);
  assert.equal(txLines[0].type, 'USER_INPUT');
  assert.equal(txLines[1].type, 'PLANNER_RESPONSE');
  assert.equal(txLines[1].thinking, 'Checking context');

  const protoEntries = parseWireFields(fs.readFileSync(protoPath));
  assert.equal(protoEntries.length, 2);
  assert.deepEqual(Array.from(protoEntries[0].raw), Array.from(existingEntry));

  // Verify moveLocalConversation works seamlessly on the imported conversation!
  const moveRes = moveLocalConversation({ cascadeId: cid, targetProjectId: 'proj-other', appData, projectsDir });
  assert.equal(moveRes.ok, true);
  assert.equal(moveRes.targetProjectId, 'proj-other');

  // Verify removeNativeConversation cleans everything up while preserving existing proto entry
  const rem = removeNativeConversation({ cascadeId: cid, appData });
  assert.equal(rem.ok, true);
  assert.deepEqual(rem.removed, { convDb: true, summaryDb: true, protoCache: true, annotations: true, brain: true });
  assert.equal(fs.existsSync(res.dbPath), false);
  assert.equal(fs.existsSync(path.join(appData, 'brain', cid)), false);

  const protoAfter = parseWireFields(fs.readFileSync(protoPath));
  assert.equal(protoAfter.length, 1);
  assert.deepEqual(Array.from(protoAfter[0].raw), Array.from(existingEntry));
});

test('writeNativeConversation cleans up newly created convDb if conversation_summaries insert fails', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-native-rb-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const appData = path.join(root, 'antigravity');
  const projectsDir = path.join(root, 'projects');
  fs.mkdirSync(path.join(appData, 'conversations'), { recursive: true });
  fs.mkdirSync(projectsDir, { recursive: true });

  const sumDbPath = path.join(appData, 'conversation_summaries.db');
  createSummaryDb(sumDbPath);
  const sdb = new DatabaseSync(sumDbPath);
  sdb.exec("CREATE TRIGGER fail_ins BEFORE INSERT ON conversation_summaries BEGIN SELECT RAISE(ABORT, 'SUMMARY_INSERT_BLOCKED'); END;");
  sdb.close();

  const cid = '22222222-3333-4444-8555-666666666666';
  assert.throws(
    () => writeNativeConversation({
      cascadeId: cid,
      title: 'Rollback Test',
      targetProjectId: 'outside-of-project',
      appData,
      projectsDir,
      messages: [{ role: 'user', text: 'hello' }],
    }),
    /SUMMARY_INSERT_BLOCKED/,
  );

  assert.equal(fs.existsSync(path.join(appData, 'conversations', `${cid}.db`)), false);
});

test('wire helpers (encodeTimestamp, step encoders, proto map upsert/remove) and spike CLI --dry-run work cleanly', () => {
  const ts = parseWireFields(encodeTimestamp(1700000000123));
  assert.equal(ts.length, 2);

  const uStep = encodeUserInputStep({ idx: 0, text: 'hi', createdMs: 1700000000000, trajectoryId: 't1', cascadeId: 'c1' });
  assert.equal(uStep.stepType, 14);
  const aStep = encodePlannerResponseStep({ idx: 1, text: 'yo', createdMs: 1700000001000, trajectoryId: 't1', cascadeId: 'c1' });
  assert.equal(aStep.stepType, 15);

  const { buffer: map1, replaced: r1 } = upsertSummariesProtoMap(new Uint8Array(0), 'c1', encodeStringField(1, 'v1'));
  assert.equal(r1, false);
  const { buffer: map2, replaced: r2 } = upsertSummariesProtoMap(map1, 'c1', encodeStringField(1, 'v2'));
  assert.equal(r2, true);
  assert.equal(parseWireFields(map2).length, 1);
  const { buffer: map3, removed } = removeFromSummariesProtoMap(map2, 'c1');
  assert.equal(removed, true);
  assert.equal(map3.byteLength, 0);

  const out = execFileSync(process.execPath, ['scripts/spike-native-import.mjs', '--dry-run'], { encoding: 'utf8' });
  const parsed = JSON.parse(out);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.dryRun, true);
  assert.equal(parsed.integrity, 'ok');
  assert.equal(parsed.stepCount, 2);
});

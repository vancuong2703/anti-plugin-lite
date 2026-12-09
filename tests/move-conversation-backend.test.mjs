import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import {
  encodeTag,
  encodeVarint,
  encodeBytesField,
  encodeStringField,
  parseWireFields,
  toWorkspaceFolderUri,
  extractProjectFolderUris,
  readLocalProject,
  patchAnnotationsPbtxt,
  encodeWorkspaceMetadata,
  patchTrajectoryMetadata,
  patchCascadeSummary,
  patchSummariesProtoMap,
  moveLocalConversation,
} from '../lib/move-conversation.mjs';

function concat(parts) {
  const total = parts.reduce((n, p) => n + p.byteLength, 0);
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) { out.set(p, off); off += p.byteLength; }
  return out;
}

function encodeVarintField(fieldNo, value) {
  return concat([encodeTag(fieldNo, 0), encodeVarint(value)]);
}

function buildSampleMeta({ folderUri, projectId, extraMemoryBytes }) {
  return concat([
    encodeBytesField(1, encodeWorkspaceMetadata(folderUri, null)),
    encodeBytesField(2, Uint8Array.from([0x08, 0x90, 0x01])), // created_at
    encodeStringField(3, 'init-state-uuid-1234'),
    encodeStringField(6, 'root-conv-uuid-1234'),
    encodeStringField(7, folderUri),
    encodeBytesField(15, extraMemoryBytes), // memory_snapshot (must be preserved byte-for-byte!)
    encodeStringField(18, projectId),
    encodeVarintField(25, 1),
  ]);
}

function buildSampleSummary({ title, stepCount, folderUri, projectId, extraMemoryBytes }) {
  return concat([
    encodeStringField(1, title),
    encodeVarintField(2, stepCount),
    encodeBytesField(9, encodeWorkspaceMetadata(folderUri, null)),
    encodeStringField(15, 'annotations-preserved-bytes'),
    encodeBytesField(17, buildSampleMeta({ folderUri, projectId, extraMemoryBytes })),
    encodeVarintField(22, 4),
  ]);
}

test('protobuf wire patchers preserve unknown fields byte-for-byte while updating workspace and projectId', () => {
  const memBytes = Uint8Array.from([0xaa, 0xbb, 0xcc, 0xdd, 0x01, 0x02, 0x03]);
  const oldUri = 'file:///c%3A/TOOL/old-proj';
  const newUri = 'file:///c%3A/M%C3%94N_H%E1%BB%8CC/LSD';
  assert.equal(toWorkspaceFolderUri(newUri), 'file:///c:/M%C3%94N_H%E1%BB%8CC/LSD');
  assert.equal(toWorkspaceFolderUri('file:///C:/TOOL/anti-mode-frontend'), 'file:///c:/TOOL/anti-mode-frontend');
  assert.equal(toWorkspaceFolderUri('file:///C%3A/TOOL/anti-mode-frontend'), 'file:///c:/TOOL/anti-mode-frontend');
  assert.equal(toWorkspaceFolderUri('file:///home/dev/project'), 'file:///home/dev/project');

  const meta = buildSampleMeta({ folderUri: oldUri, projectId: 'proj-old', extraMemoryBytes: memBytes });
  const patchedMeta = patchTrajectoryMetadata(meta, {
    folderUris: [newUri],
    projectId: 'proj-lsd',
    gitByUri: new Map([[newUri, { gitRootPath: 'C:\\MÔN_HỌC\\LSD', branchName: 'main' }]]),
  });

  const fields = parseWireFields(patchedMeta);
  // Preserved fields intact
  const f15 = fields.find((f) => f.fieldNo === 15);
  assert.deepEqual(Array.from(f15.payload), Array.from(memBytes));
  assert.equal(Buffer.from(fields.find((f) => f.fieldNo === 6).payload).toString('utf8'), 'root-conv-uuid-1234');
  // Updated fields exact
  assert.equal(Buffer.from(fields.find((f) => f.fieldNo === 7).payload).toString('utf8'), newUri);
  assert.equal(Buffer.from(fields.find((f) => f.fieldNo === 18).payload).toString('utf8'), 'proj-lsd');
  const wsSub = parseWireFields(fields.find((f) => f.fieldNo === 1).payload);
  assert.equal(Buffer.from(wsSub.find((s) => s.fieldNo === 1).payload).toString('utf8'), 'file:///c:/M%C3%94N_H%E1%BB%8CC/LSD');
  assert.equal(Buffer.from(wsSub.find((s) => s.fieldNo === 2).payload).toString('utf8'), 'file:///c:/M%C3%94N_H%E1%BB%8CC/LSD');
  assert.equal(Buffer.from(wsSub.find((s) => s.fieldNo === 4).payload).toString('utf8'), 'main');

  // Patching summary map preserves other conversations untouched
  const sumA = buildSampleSummary({ title: 'Chat A', stepCount: 12, folderUri: oldUri, projectId: 'proj-old', extraMemoryBytes: memBytes });
  const sumB = buildSampleSummary({ title: 'Chat B', stepCount: 5, folderUri: oldUri, projectId: 'proj-old', extraMemoryBytes: memBytes });
  const protoMap = concat([
    encodeBytesField(1, concat([encodeStringField(1, 'cid-a'), encodeBytesField(2, sumA)])),
    encodeBytesField(1, concat([encodeStringField(1, 'cid-b'), encodeBytesField(2, sumB)])),
  ]);
  const { buffer, matched } = patchSummariesProtoMap(protoMap, 'cid-a', { folderUris: [newUri], projectId: 'proj-lsd' });
  assert.equal(matched, true);
  const entries = parseWireFields(buffer);
  assert.equal(entries.length, 2);
  // Entry B untouched byte-for-byte
  const subB = parseWireFields(entries[1].payload);
  assert.deepEqual(Array.from(subB.find((s) => s.fieldNo === 2).payload), Array.from(sumB));
  // Entry A updated
  const subA = parseWireFields(entries[0].payload);
  const fieldsA = parseWireFields(subA.find((s) => s.fieldNo === 2).payload);
  assert.equal(Buffer.from(fieldsA.find((f) => f.fieldNo === 1).payload).toString('utf8'), 'Chat A');
  const metaA = parseWireFields(fieldsA.find((f) => f.fieldNo === 17).payload);
  assert.equal(Buffer.from(metaA.find((f) => f.fieldNo === 18).payload).toString('utf8'), 'proj-lsd');
});

test('moveLocalConversation updates conv DB, summary DB, proto cache, annotations, creates backup, and enforces guards', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-move-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const appData = path.join(root, 'antigravity');
  const projectsDir = path.join(root, 'config', 'projects');
  const dataDir = path.join(root, 'plugin_data');
  const targetFolder = path.join(root, 'MÔN_HỌC', 'LSD');
  fs.mkdirSync(path.join(appData, 'conversations'), { recursive: true });
  fs.mkdirSync(path.join(appData, 'annotations'), { recursive: true });
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(path.join(targetFolder, '.git'), { recursive: true });
  fs.writeFileSync(path.join(targetFolder, '.git', 'HEAD'), 'ref: refs/heads/feat-lsd\n', 'utf8');

  const targetUri = pathToFileURL(targetFolder).href.replace(/^file:\/\/\/([a-zA-Z]):\//, (_, d) => `file:///${d.toLowerCase()}%3A/`);
  const oldUri = 'file:///c%3A/TOOL/gemini-offer';

  // Project JSONs: one valid local project, one cloud/virtual project with empty resources
  fs.writeFileSync(path.join(projectsDir, 'proj-lsd.json'), JSON.stringify({
    id: 'proj-lsd',
    name: 'LSD',
    projectResources: { resources: [{ folderUri: targetUri }] },
  }), 'utf8');
  fs.writeFileSync(path.join(projectsDir, 'proj-cloud.json'), JSON.stringify({
    id: 'proj-cloud',
    name: 'Cloud Repo',
    projectResources: { resources: [] },
  }), 'utf8');

  const cid = '407c7d5d-1111-4222-8333-444455556666';
  const memBytes = Uint8Array.from([1, 2, 3, 4, 5]);
  const convDbPath = path.join(appData, 'conversations', `${cid}.db`);
  const cdb = new DatabaseSync(convDbPath);
  cdb.exec('CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB)');
  cdb.prepare("INSERT INTO trajectory_metadata_blob (id, data) VALUES ('main', ?)")
    .run(buildSampleMeta({ folderUri: oldUri, projectId: 'proj-old', extraMemoryBytes: memBytes }));
  cdb.close();

  const sumDbPath = path.join(appData, 'conversation_summaries.db');
  const sdb = new DatabaseSync(sumDbPath);
  sdb.exec(`CREATE TABLE conversation_summaries (
    conversation_id TEXT PRIMARY KEY,
    workspace_uris TEXT NOT NULL,
    project_id TEXT NOT NULL,
    status TEXT NOT NULL,
    parent_conversation_id TEXT NOT NULL DEFAULT '',
    raw_summary BLOB
  )`);
  const origSummary = buildSampleSummary({ title: 'Slide Canva', stepCount: 42, folderUri: oldUri, projectId: 'proj-old', extraMemoryBytes: memBytes });
  sdb.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)')
    .run(cid, JSON.stringify([oldUri]), 'proj-old', 'CASCADE_RUN_STATUS_IDLE', '', origSummary);
  sdb.close();

  // Proto cache + annotations
  const protoCachePath = path.join(appData, 'agyhub_summaries_proto.pb');
  fs.writeFileSync(protoCachePath, encodeBytesField(1, concat([encodeStringField(1, cid), encodeBytesField(2, origSummary)])));
  const annPath = path.join(appData, 'annotations', `${cid}.pbtxt`);
  fs.writeFileSync(annPath, 'title: "Slide Canva"\nproject_id: "proj-old"\n', 'utf8');

  // Guard checks
  assert.throws(() => moveLocalConversation({ cascadeId: cid, targetProjectId: 'proj-cloud', appData, projectsDir, dataDir }), /PROJECT_NOT_LOCAL/);
  assert.throws(() => moveLocalConversation({ cascadeId: 'missing-id', targetProjectId: 'proj-lsd', appData, projectsDir, dataDir }), /CONVERSATION_NOT_LOCAL/);

  // Real move -> proj-lsd
  const res = moveLocalConversation({ cascadeId: cid, targetProjectId: 'proj-lsd', appData, projectsDir, dataDir });
  assert.equal(res.ok, true);
  assert.equal(res.targetProjectId, 'proj-lsd');
  assert.equal(res.targetProjectName, 'LSD');
  assert.deepEqual(res.folderUris, [targetUri]);
  assert.ok(res.backupPath && fs.existsSync(res.backupPath));
  assert.deepEqual(res.updated, { convDb: true, summaryDb: true, protoCache: true, annotations: true });

  // Verify conversations/<id>.db updated + preserved memory_snapshot
  const cdb2 = new DatabaseSync(convDbPath, { readOnly: true });
  const newMetaFields = parseWireFields(cdb2.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get().data);
  cdb2.close();
  assert.equal(Buffer.from(newMetaFields.find((f) => f.fieldNo === 7).payload).toString('utf8'), targetUri);
  assert.equal(Buffer.from(newMetaFields.find((f) => f.fieldNo === 18).payload).toString('utf8'), 'proj-lsd');
  assert.deepEqual(Array.from(newMetaFields.find((f) => f.fieldNo === 15).payload), Array.from(memBytes));
  const wsSub = parseWireFields(newMetaFields.find((f) => f.fieldNo === 1).payload);
  assert.equal(Buffer.from(wsSub.find((s) => s.fieldNo === 4).payload).toString('utf8'), 'feat-lsd');

  // Verify conversation_summaries.db updated
  const sdb2 = new DatabaseSync(sumDbPath, { readOnly: true });
  const sumRow = sdb2.prepare('SELECT workspace_uris, project_id, raw_summary FROM conversation_summaries WHERE conversation_id = ?').get(cid);
  sdb2.close();
  assert.equal(sumRow.project_id, 'proj-lsd');
  assert.deepEqual(JSON.parse(sumRow.workspace_uris), [targetUri]);
  const rawSumFields = parseWireFields(sumRow.raw_summary);
  const rawMetaFields = parseWireFields(rawSumFields.find((f) => f.fieldNo === 17).payload);
  assert.equal(Buffer.from(rawMetaFields.find((f) => f.fieldNo === 18).payload).toString('utf8'), 'proj-lsd');

  // Verify annotations updated
  assert.match(fs.readFileSync(annPath, 'utf8'), /project_id: "proj-lsd"/);

  // Move to outside-of-project -> clears project_id and workspace_uris
  const resOut = moveLocalConversation({ cascadeId: cid, targetProjectId: 'outside-of-project', appData, projectsDir, dataDir });
  assert.equal(resOut.ok, true);
  assert.deepEqual(resOut.folderUris, []);
  const sdb3 = new DatabaseSync(sumDbPath, { readOnly: true });
  const outRow = sdb3.prepare('SELECT workspace_uris, project_id FROM conversation_summaries WHERE conversation_id = ?').get(cid);
  sdb3.close();
  assert.equal(outRow.project_id, '');
  assert.deepEqual(JSON.parse(outRow.workspace_uris), []);
  assert.doesNotMatch(fs.readFileSync(annPath, 'utf8'), /project_id:/);

  // Guard: running conversation must be rejected
  const sdbRun = new DatabaseSync(sumDbPath);
  sdbRun.prepare("UPDATE conversation_summaries SET status = 'CASCADE_RUN_STATUS_RUNNING' WHERE conversation_id = ?").run(cid);
  sdbRun.close();
  assert.throws(() => moveLocalConversation({ cascadeId: cid, targetProjectId: 'proj-lsd', appData, projectsDir, dataDir }), /CONVERSATION_RUNNING/);
});

test('readLocalProject and moveLocalConversation support gitFolder.folderUri projects and dryRun preflight', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-move-git-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const appData = path.join(root, 'antigravity');
  const projectsDir = path.join(root, 'config', 'projects');
  const dataDir = path.join(root, 'plugin_data');
  const repoDir = path.join(root, 'anti-mode-frontend');
  fs.mkdirSync(path.join(appData, 'conversations'), { recursive: true });
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(path.join(repoDir, '.git'), { recursive: true });
  fs.writeFileSync(path.join(repoDir, '.git', 'HEAD'), 'ref: refs/heads/main\n', 'utf8');

  const repoUri = pathToFileURL(repoDir).href.replace(/^file:\/\/\/([a-zA-Z]):\//, (_, d) => `file:///${d.toLowerCase()}%3A/`);
  fs.writeFileSync(path.join(projectsDir, 'proj-git.json'), JSON.stringify({
    id: 'proj-git',
    name: 'anti-mode-frontend',
    projectResources: {
      resources: [
        { gitFolder: { folderUri: repoUri, defaultBranch: 'main' } },
        { gitFolder: { folderUri: repoUri, defaultBranch: 'main' } }, // duplicate deduplicated
      ],
    },
  }), 'utf8');

  assert.deepEqual(extractProjectFolderUris({ projectResources: { resources: [{ gitFolder: { folderUri: repoUri } }] } }), [repoUri]);
  const proj = readLocalProject(projectsDir, 'proj-git');
  assert.equal(proj.name, 'anti-mode-frontend');
  assert.deepEqual(proj.folderUris, [repoUri]);

  const cid = 'a1b2c3d4-1111-4222-8333-444455556666';
  const origMeta = buildSampleMeta({ folderUri: 'file:///c%3A/old', projectId: 'proj-old', extraMemoryBytes: Uint8Array.from([9, 8]) });
  const convDbPath = path.join(appData, 'conversations', `${cid}.db`);
  const cdb = new DatabaseSync(convDbPath);
  cdb.exec('CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB)');
  cdb.prepare("INSERT INTO trajectory_metadata_blob (id, data) VALUES ('main', ?)").run(origMeta);
  cdb.close();

  // dryRun validates without creating backups or mutating DB
  const dry = moveLocalConversation({ cascadeId: cid, targetProjectId: 'proj-git', appData, projectsDir, dataDir, dryRun: true });
  assert.equal(dry.ok, true);
  assert.equal(dry.dryRun, true);
  assert.equal(dry.targetProjectId, 'proj-git');
  assert.deepEqual(dry.folderUris, [repoUri]);
  assert.equal(fs.existsSync(path.join(dataDir, 'move-backups')), false);

  const cdbCheck = new DatabaseSync(convDbPath, { readOnly: true });
  const afterDry = cdbCheck.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get().data;
  cdbCheck.close();
  assert.deepEqual(Array.from(afterDry), Array.from(origMeta));

  // Real move into gitFolder project succeeds with lowercase drive letter in both Field 1 and Field 2
  const res = moveLocalConversation({ cascadeId: cid, targetProjectId: 'proj-git', appData, projectsDir, dataDir });
  assert.equal(res.ok, true);
  assert.deepEqual(res.folderUris, [repoUri]);
  const cdb2 = new DatabaseSync(convDbPath, { readOnly: true });
  const newMeta = parseWireFields(cdb2.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get().data);
  cdb2.close();
  const wsSub = parseWireFields(newMeta.find((f) => f.fieldNo === 1).payload);
  const f1 = Buffer.from(wsSub.find((s) => s.fieldNo === 1).payload).toString('utf8');
  const f2 = Buffer.from(wsSub.find((s) => s.fieldNo === 2).payload).toString('utf8');
  assert.equal(f1, toWorkspaceFolderUri(repoUri));
  assert.equal(f2, toWorkspaceFolderUri(repoUri));
  if (process.platform === 'win32') {
    assert.match(f2, /^file:\/\/\/[a-z]:\//);
  }
});

test('WAL backup captures uncommitted WAL frames and retains newest backup despite ancient source mtime', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-move-wal-'));
  let liveWriter = null;
  t.after(() => {
    try { liveWriter?.close(); } catch { /* ignore */ }
    fs.rmSync(root, { recursive: true, force: true });
  });

  const appData = path.join(root, 'antigravity');
  const projectsDir = path.join(root, 'config', 'projects');
  const dataDir = path.join(root, 'plugin_data');
  const backupDir = path.join(dataDir, 'move-backups');
  fs.mkdirSync(path.join(appData, 'conversations'), { recursive: true });
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(backupDir, { recursive: true });

  const targetUri = 'file:///c%3A/M%C3%94N_H%E1%BB%8CC/LSD';
  fs.writeFileSync(path.join(projectsDir, 'proj-lsd.json'), JSON.stringify({
    id: 'proj-lsd',
    name: 'LSD',
    projectResources: { resources: [{ folderUri: targetUri }] },
  }), 'utf8');

  // Seed 10 older backups (older timestamp in filename, recent mtime)
  const baseTs = Date.now() - 100_000;
  for (let i = 0; i < 10; i++) {
    fs.writeFileSync(path.join(backupDir, `old-cid-${baseTs + i * 1000}.db`), `old-${i}`);
  }

  const cid = 'b2c3d4e5-1111-4222-8333-444455556666';
  const convDbPath = path.join(appData, 'conversations', `${cid}.db`);
  liveWriter = new DatabaseSync(convDbPath);
  liveWriter.exec('PRAGMA journal_mode=WAL; CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB); CREATE TABLE notes (v TEXT);');
  liveWriter.prepare("INSERT INTO trajectory_metadata_blob (id, data) VALUES ('main', ?)")
    .run(buildSampleMeta({ folderUri: 'file:///c%3A/old', projectId: 'proj-old', extraMemoryBytes: Uint8Array.from([7]) }));
  liveWriter.prepare('INSERT INTO notes (v) VALUES (?)').run('uncheckpointed-wal-turn');
  // Set ancient mtime on the source .db file (simulating an old conversation on Windows)
  const ancient = new Date('2020-01-01T00:00:00Z');
  fs.utimesSync(convDbPath, ancient, ancient);

  const res = moveLocalConversation({ cascadeId: cid, targetProjectId: 'proj-lsd', appData, projectsDir, dataDir });
  liveWriter.close();
  liveWriter = null;

  assert.equal(res.ok, true);
  assert.ok(res.backupPath && fs.existsSync(res.backupPath), 'newly created backup must not be pruned');
  const remaining = fs.readdirSync(backupDir).filter((f) => f.endsWith('.db'));
  assert.equal(remaining.length, 10);
  assert.equal(remaining.includes(`old-cid-${baseTs}.db`), false, 'oldest backup by timestamp should be pruned');

  const bdb = new DatabaseSync(res.backupPath, { readOnly: true });
  try {
    const ic = bdb.prepare('PRAGMA integrity_check').get();
    assert.equal(ic.integrity_check, 'ok');
    const note = bdb.prepare('SELECT v FROM notes').get();
    assert.equal(note.v, 'uncheckpointed-wal-turn');
  } finally {
    bdb.close();
  }
});

test('moveLocalConversation rolls back convDb when summaryDb update fails and leaves no orphan .tmp files', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-move-rb-'));
  let protoPathToUnlock = null;
  t.after(() => {
    if (protoPathToUnlock) {
      try { fs.chmodSync(protoPathToUnlock, 0o666); } catch { /* ignore */ }
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  const appData = path.join(root, 'antigravity');
  const projectsDir = path.join(root, 'config', 'projects');
  const dataDir = path.join(root, 'plugin_data');
  fs.mkdirSync(path.join(appData, 'conversations'), { recursive: true });
  fs.mkdirSync(projectsDir, { recursive: true });

  const oldUri = 'file:///c%3A/TOOL/old';
  const targetUri = 'file:///c%3A/M%C3%94N_H%E1%BB%8CC/LSD';
  fs.writeFileSync(path.join(projectsDir, 'proj-lsd.json'), JSON.stringify({
    id: 'proj-lsd',
    name: 'LSD',
    projectResources: { resources: [{ folderUri: targetUri }] },
  }), 'utf8');

  const cid = 'c3d4e5f6-1111-4222-8333-444455556666';
  const origMeta = buildSampleMeta({ folderUri: oldUri, projectId: 'proj-old', extraMemoryBytes: Uint8Array.from([3, 1, 4]) });
  const convDbPath = path.join(appData, 'conversations', `${cid}.db`);
  const cdb = new DatabaseSync(convDbPath);
  cdb.exec('CREATE TABLE trajectory_metadata_blob (id TEXT PRIMARY KEY, data BLOB)');
  cdb.prepare("INSERT INTO trajectory_metadata_blob (id, data) VALUES ('main', ?)").run(origMeta);
  cdb.close();

  const sumDbPath = path.join(appData, 'conversation_summaries.db');
  const sdb = new DatabaseSync(sumDbPath);
  sdb.exec(`CREATE TABLE conversation_summaries (
    conversation_id TEXT PRIMARY KEY,
    workspace_uris TEXT NOT NULL,
    project_id TEXT NOT NULL,
    status TEXT NOT NULL,
    parent_conversation_id TEXT NOT NULL DEFAULT '',
    raw_summary BLOB
  )`);
  const origSummary = buildSampleSummary({ title: 'T', stepCount: 1, folderUri: oldUri, projectId: 'proj-old', extraMemoryBytes: Uint8Array.from([3]) });
  sdb.prepare('INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, ?)')
    .run(cid, JSON.stringify([oldUri]), 'proj-old', 'CASCADE_RUN_STATUS_IDLE', '', origSummary);
  sdb.exec("CREATE TRIGGER fail_update BEFORE UPDATE ON conversation_summaries BEGIN SELECT RAISE(ABORT, 'SIMULATED_SUMMARY_FAIL'); END;");
  sdb.close();

  assert.throws(
    () => moveLocalConversation({ cascadeId: cid, targetProjectId: 'proj-lsd', appData, projectsDir, dataDir }),
    /SIMULATED_SUMMARY_FAIL/,
  );

  // convDb must be rolled back byte-for-byte to original metadata
  const cdbCheck = new DatabaseSync(convDbPath, { readOnly: true });
  const afterFail = cdbCheck.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get().data;
  cdbCheck.close();
  assert.deepEqual(Array.from(afterFail), Array.from(origMeta));

  // Now drop trigger and make agyhub_summaries_proto.pb read-only so writeAtomic rename fails cleanly with zero leftover .tmp
  const sdbFix = new DatabaseSync(sumDbPath);
  sdbFix.exec('DROP TRIGGER fail_update;');
  sdbFix.close();
  const protoCachePath = path.join(appData, 'agyhub_summaries_proto.pb');
  fs.writeFileSync(protoCachePath, encodeBytesField(1, concat([encodeStringField(1, cid), encodeBytesField(2, origSummary)])));
  fs.chmodSync(protoCachePath, 0o444);
  protoPathToUnlock = protoCachePath;

  const okRes = moveLocalConversation({ cascadeId: cid, targetProjectId: 'proj-lsd', appData, projectsDir, dataDir });
  assert.equal(okRes.ok, true);
  const leftovers = fs.readdirSync(appData).filter((f) => f.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
});

test('patchAnnotationsPbtxt handles single-line and multi-line textproto safely', () => {
  // Single-line middle replace
  assert.deepEqual(
    patchAnnotationsPbtxt('title:"Chat" project_id:"proj-old" archived:false', 'proj-lsd'),
    { text: 'title:"Chat" project_id: "proj-lsd" archived:false', changed: true },
  );
  // Single-line start replace
  assert.deepEqual(
    patchAnnotationsPbtxt('project_id:"proj-old" title:"Chat" archived:false', 'proj-lsd'),
    { text: 'project_id: "proj-lsd" title:"Chat" archived:false', changed: true },
  );
  // Single-line removals preserve sibling fields
  assert.deepEqual(
    patchAnnotationsPbtxt('title:"Chat" project_id:"proj-old" archived:false', 'outside-of-project'),
    { text: 'title:"Chat" archived:false', changed: true },
  );
  assert.deepEqual(
    patchAnnotationsPbtxt('project_id:"proj-old" title:"Chat" archived:false', 'outside-of-project'),
    { text: 'title:"Chat" archived:false', changed: true },
  );
  assert.deepEqual(
    patchAnnotationsPbtxt('title:"Chat" project_id:"proj-old"', 'outside-of-project'),
    { text: 'title:"Chat"', changed: true },
  );
  assert.deepEqual(
    patchAnnotationsPbtxt('project_id:"proj-old"', 'outside-of-project'),
    { text: '', changed: true },
  );
  // Multi-line replace and removal
  assert.deepEqual(
    patchAnnotationsPbtxt('title: "Slide"\nproject_id: "proj-old"\narchived: false\n', 'proj-lsd'),
    { text: 'title: "Slide"\nproject_id: "proj-lsd"\narchived: false\n', changed: true },
  );
  assert.deepEqual(
    patchAnnotationsPbtxt('title: "Slide"\nproject_id: "proj-old"\narchived: false\n', 'outside-of-project'),
    { text: 'title: "Slide"\narchived: false\n', changed: true },
  );
  // Absent or unrelated field suffix untouched
  assert.deepEqual(
    patchAnnotationsPbtxt('title:"Chat" sub_project_id:"keep" archived:false', 'proj-lsd'),
    { text: 'title:"Chat" sub_project_id:"keep" archived:false', changed: false },
  );
});

// Native Antigravity 2.39 SQLite + Protobuf conversation writer (Way B Spike & Phase 3 importer backend).
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  encodeVarint,
  encodeTag,
  encodeBytesField,
  encodeStringField,
  parseWireFields,
  encodeWorkspaceMetadata,
  readLocalProject,
  folderUriToLocalPath,
  detectGitMetadata,
} from '../move-conversation.mjs';

const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

function concatBytes(parts) {
  let total = 0;
  for (const p of parts) total += p.byteLength;
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

function encodeVarintField(fieldNo, value) {
  return concatBytes([encodeTag(fieldNo, 0), encodeVarint(value)]);
}

function writeAtomic(filePath, data) {
  const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

function formatSqliteUtc(ms) {
  return new Date(ms).toISOString().replace('T', ' ').replace('Z', '+00:00');
}

function escapePbtxtString(str) {
  return String(str ?? '')
    .replace(/[\r\n]+/g, ' ')
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"');
}

// ---- Protobuf wire encoders matching Antigravity 2.39 ----

export function encodeTimestamp(ms) {
  const safeMs = Number.isFinite(ms) ? Math.max(0, Math.floor(ms)) : Date.now();
  const seconds = Math.floor(safeMs / 1000);
  const nanos = (safeMs % 1000) * 1_000_000;
  const parts = [];
  if (seconds > 0) parts.push(encodeVarintField(1, seconds));
  if (nanos > 0) parts.push(encodeVarintField(2, nanos));
  return concatBytes(parts);
}

export function encodeTrajectoryRef({ trajectoryId, stepIndex = 0, cascadeId }) {
  const parts = [encodeStringField(1, trajectoryId)];
  if (Number.isInteger(stepIndex) && stepIndex > 0) {
    parts.push(encodeVarintField(2, stepIndex));
  }
  parts.push(encodeStringField(4, cascadeId));
  return concatBytes(parts);
}

function encodeStatusTransitions(status, ms) {
  const entry = concatBytes([
    encodeVarintField(1, status),
    encodeBytesField(2, encodeTimestamp(ms)),
  ]);
  return encodeBytesField(1, entry);
}

export function encodeUserInputStep({
  idx = 0,
  text,
  createdMs,
  turnId = randomUUID(),
  trajectoryId,
  cascadeId,
  stepId = randomBytes(16).toString('hex'),
  clientMessageId = randomUUID(),
}) {
  const body = String(text ?? '');
  const metadata = concatBytes([
    encodeBytesField(1, encodeTimestamp(createdMs)),
    encodeVarintField(3, 4), // USER_EXPLICIT
    encodeStringField(12, turnId),
    encodeBytesField(20, encodeTrajectoryRef({ trajectoryId, stepIndex: idx, cascadeId })),
    encodeBytesField(26, encodeStatusTransitions(3, createdMs)),
    encodeStringField(35, stepId),
  ]);
  const userInput = concatBytes([
    encodeStringField(2, body),
    encodeBytesField(3, encodeStringField(1, body)),
    encodeBytesField(4, new Uint8Array(0)),
    encodeStringField(19, clientMessageId),
  ]);
  const stepPayload = concatBytes([
    encodeVarintField(1, 14), // CORTEX_STEP_TYPE_USER_INPUT
    encodeVarintField(4, 3), // DONE
    encodeBytesField(5, metadata),
    encodeBytesField(19, userInput),
  ]);
  return { stepType: 14, status: 3, metadata, stepPayload };
}

export function encodePlannerResponseStep({
  idx = 1,
  text,
  thinking = '',
  createdMs,
  completedMs,
  turnId = randomUUID(),
  trajectoryId,
  cascadeId,
  messageId = randomBytes(12).toString('hex'),
}) {
  const body = String(text ?? '');
  const thought = String(thinking ?? '');
  const doneMs = Number.isFinite(completedMs) ? completedMs : createdMs;
  const metadata = concatBytes([
    encodeBytesField(1, encodeTimestamp(createdMs)),
    encodeVarintField(3, 2), // MODEL
    encodeBytesField(6, encodeTimestamp(createdMs)),
    encodeBytesField(7, encodeTimestamp(doneMs)),
    encodeBytesField(8, encodeTimestamp(doneMs)),
    encodeStringField(12, turnId),
    encodeBytesField(20, encodeTrajectoryRef({ trajectoryId, stepIndex: idx, cascadeId })),
    encodeBytesField(26, encodeStatusTransitions(3, doneMs)),
    encodeBytesField(32, encodeTimestamp(doneMs)),
    encodeStringField(35, messageId),
  ]);
  const respParts = [encodeStringField(1, body)];
  if (thought) respParts.push(encodeStringField(3, thought));
  respParts.push(
    encodeStringField(6, messageId),
    encodeStringField(8, body),
    encodeVarintField(12, 2), // STOP
    encodeStringField(15, messageId),
  );
  const plannerResponse = concatBytes(respParts);
  const stepPayload = concatBytes([
    encodeVarintField(1, 15), // CORTEX_STEP_TYPE_PLANNER_RESPONSE
    encodeVarintField(4, 3), // DONE
    encodeBytesField(5, metadata),
    encodeBytesField(20, plannerResponse),
  ]);
  return { stepType: 15, status: 3, metadata, stepPayload };
}

export function encodeTrajectoryMetadataBlob({
  folderUris = [],
  gitByUri = null,
  createdMs,
  initStateId = randomUUID(),
  cascadeId,
  projectId = '',
}) {
  const parts = [];
  for (const uri of folderUris) {
    const gitInfo = gitByUri?.get?.(uri) ?? null;
    parts.push(encodeBytesField(1, encodeWorkspaceMetadata(uri, gitInfo)));
  }
  parts.push(
    encodeBytesField(2, encodeTimestamp(createdMs)),
    encodeStringField(3, initStateId),
    encodeStringField(6, cascadeId),
  );
  for (const uri of folderUris) {
    parts.push(encodeStringField(7, uri));
  }
  if (projectId && projectId !== 'outside-of-project') {
    parts.push(encodeStringField(18, projectId));
  }
  parts.push(encodeVarintField(25, 1));
  return concatBytes(parts);
}

export function encodeCascadeSummary({
  title,
  stepCount,
  lastModifiedMs,
  createdMs,
  lastUserInputMs,
  lastUserInputStepIndex = 0,
  trajectoryId,
  folderUris = [],
  gitByUri = null,
  trajectoryMetaBlob,
}) {
  const safeTitle = String(title || 'Imported Conversation');
  const annotations = concatBytes([
    encodeStringField(1, safeTitle),
    encodeBytesField(7, encodeTimestamp(lastModifiedMs)),
  ]);
  const parts = [
    encodeStringField(1, safeTitle),
    encodeVarintField(2, stepCount),
    encodeBytesField(3, encodeTimestamp(lastModifiedMs)),
    encodeStringField(4, trajectoryId),
    encodeVarintField(5, 1), // CASCADE_RUN_STATUS_IDLE
    encodeBytesField(7, encodeTimestamp(createdMs)),
  ];
  for (const uri of folderUris) {
    const gitInfo = gitByUri?.get?.(uri) ?? null;
    parts.push(encodeBytesField(9, encodeWorkspaceMetadata(uri, gitInfo)));
  }
  parts.push(
    encodeBytesField(10, encodeTimestamp(lastUserInputMs ?? createdMs)),
    encodeBytesField(15, annotations),
  );
  if (Number.isInteger(lastUserInputStepIndex) && lastUserInputStepIndex >= 0) {
    parts.push(encodeVarintField(16, lastUserInputStepIndex));
  }
  parts.push(
    encodeBytesField(17, trajectoryMetaBlob),
    encodeVarintField(22, 4),
    encodeVarintField(28, 4),
  );
  return concatBytes(parts);
}

export function upsertSummariesProtoMap(buf, cascadeId, summaryBytes) {
  const fields = buf && buf.byteLength > 0 ? parseWireFields(buf) : [];
  const parts = [];
  let replaced = false;
  const entryBytes = encodeBytesField(1, concatBytes([
    encodeStringField(1, cascadeId),
    encodeBytesField(2, summaryBytes),
  ]));
  for (const f of fields) {
    if (f.fieldNo === 1 && f.wireType === 2 && f.payload) {
      const sub = parseWireFields(f.payload);
      const keyField = sub.find((s) => s.fieldNo === 1 && s.wireType === 2);
      const keyStr = keyField?.payload ? Buffer.from(keyField.payload).toString('utf8') : '';
      if (keyStr === cascadeId) {
        if (!replaced) {
          parts.push(entryBytes);
          replaced = true;
        }
        continue;
      }
    }
    parts.push(f.raw);
  }
  if (!replaced) parts.push(entryBytes);
  return { buffer: concatBytes(parts), replaced };
}

export function removeFromSummariesProtoMap(buf, cascadeId) {
  const fields = buf && buf.byteLength > 0 ? parseWireFields(buf) : [];
  const parts = [];
  let removed = false;
  for (const f of fields) {
    if (f.fieldNo === 1 && f.wireType === 2 && f.payload) {
      const sub = parseWireFields(f.payload);
      const keyField = sub.find((s) => s.fieldNo === 1 && s.wireType === 2);
      const keyStr = keyField?.payload ? Buffer.from(keyField.payload).toString('utf8') : '';
      if (keyStr === cascadeId) {
        removed = true;
        continue;
      }
    }
    parts.push(f.raw);
  }
  return { buffer: concatBytes(parts), removed };
}

// ---- Native SQLite DDL & high-level writer / cleaner ----

const CONV_DB_DDL = `
PRAGMA page_size = 32768;
PRAGMA journal_mode = WAL;
PRAGMA user_version = 1;
CREATE TABLE trajectory_meta (
  trajectory_id text,
  cascade_id text,
  trajectory_type integer,
  source integer,
  PRIMARY KEY (trajectory_id)
);
CREATE TABLE steps (
  idx integer,
  step_type integer NOT NULL DEFAULT 0,
  status integer NOT NULL DEFAULT 0,
  has_subtrajectory numeric NOT NULL DEFAULT false,
  metadata blob,
  error_details blob,
  permissions blob,
  task_details blob,
  render_info blob,
  step_payload blob,
  step_format integer NOT NULL DEFAULT 0,
  PRIMARY KEY (idx)
);
CREATE INDEX idx_steps_status ON steps(status);
CREATE INDEX idx_steps_step_type ON steps(step_type);
CREATE TABLE gen_metadata (
  idx integer,
  data blob,
  size integer NOT NULL DEFAULT 0,
  PRIMARY KEY (idx)
);
CREATE TABLE executor_metadata (
  idx integer,
  data blob,
  PRIMARY KEY (idx)
);
CREATE TABLE parent_references (
  idx integer,
  data blob,
  PRIMARY KEY (idx)
);
CREATE TABLE trajectory_metadata_blob (
  id text DEFAULT "main",
  data blob,
  PRIMARY KEY (id)
);
CREATE TABLE battle_mode_infos (
  idx integer,
  data blob,
  PRIMARY KEY (idx)
);
`;

function unlinkIfExists(p) {
  try {
    if (fs.existsSync(p)) {
      fs.unlinkSync(p);
      return true;
    }
  } catch { /* ignore */ }
  return false;
}

export function writeNativeConversation({
  cascadeId = randomUUID(),
  trajectoryId = randomUUID(),
  title = 'Imported Conversation',
  messages = [],
  targetProjectId = 'outside-of-project',
  appData,
  projectsDir,
  createdAtMs = null,
  modelName = 'imported',
} = {}) {
  if (typeof cascadeId !== 'string' || !ID_RE.test(cascadeId)) {
    throw new Error('INVALID_ID');
  }
  if (typeof trajectoryId !== 'string' || !ID_RE.test(trajectoryId)) {
    throw new Error('INVALID_TRAJECTORY_ID');
  }
  if (!appData || !projectsDir) {
    throw new Error('MISSING_PATHS');
  }
  if (!Array.isArray(messages) || messages.length === 0) {
    throw new Error('EMPTY_MESSAGES');
  }

  const normalized = [];
  for (const m of messages) {
    if (!m || (m.role !== 'user' && m.role !== 'assistant')) {
      throw new Error('INVALID_MESSAGE_ROLE');
    }
    const text = typeof m.text === 'string' ? m.text : String(m.text ?? '');
    if (!text.trim()) continue;
    normalized.push({
      role: m.role,
      text,
      thinking: typeof m.thinking === 'string' ? m.thinking : '',
      startedAtMs: Number.isFinite(m.startedAtMs) ? Math.floor(m.startedAtMs) : null,
      timestampMs: Number.isFinite(m.timestampMs) ? Math.floor(m.timestampMs) : null,
    });
  }
  if (!normalized.length) {
    throw new Error('EMPTY_MESSAGES');
  }

  const project = readLocalProject(projectsDir, targetProjectId);
  const convDir = path.join(appData, 'conversations');
  fs.mkdirSync(convDir, { recursive: true });
  const dbPath = path.join(convDir, `${cascadeId}.db`);
  if (fs.existsSync(dbPath)) {
    throw new Error('CONVERSATION_ALREADY_EXISTS');
  }

  const gitByUri = new Map();
  for (const uri of project.folderUris) {
    const localPath = folderUriToLocalPath(uri);
    const git = detectGitMetadata(localPath);
    if (git) gitByUri.set(uri, git);
  }

  const baseMs = Number.isFinite(createdAtMs)
    ? Math.floor(createdAtMs)
    : (normalized[0].timestampMs ?? Date.now() - normalized.length * 1000);

  let currentTurnId = null;
  let lastTs = baseMs;
  let lastUserInputMs = baseMs;
  let lastUserInputStepIndex = 0;
  const encodedSteps = [];
  const transcriptLines = [];
  const userTexts = [];
  const agentTexts = [];

  for (let i = 0; i < normalized.length; i++) {
    const msg = normalized[i];
    const stepMs = msg.timestampMs != null ? Math.max(lastTs, msg.timestampMs) : (i === 0 ? baseMs : lastTs + 1000);
    lastTs = stepMs;
    if (msg.role === 'user') {
      currentTurnId = randomUUID();
      lastUserInputMs = stepMs;
      lastUserInputStepIndex = i;
      userTexts.push(msg.text);
      const step = encodeUserInputStep({
        idx: i,
        text: msg.text,
        createdMs: stepMs,
        turnId: currentTurnId,
        trajectoryId,
        cascadeId,
      });
      encodedSteps.push({ idx: i, ...step });
      transcriptLines.push(JSON.stringify({
        step_index: i,
        source: 'USER_EXPLICIT',
        type: 'USER_INPUT',
        status: 'DONE',
        created_at: new Date(stepMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        content: msg.text,
      }));
    } else {
      const turnId = currentTurnId || randomUUID();
      const respCreatedMs = msg.startedAtMs != null && msg.startedAtMs <= stepMs ? msg.startedAtMs : stepMs;
      agentTexts.push(msg.text);
      const step = encodePlannerResponseStep({
        idx: i,
        text: msg.text,
        thinking: msg.thinking,
        createdMs: respCreatedMs,
        completedMs: stepMs,
        turnId,
        trajectoryId,
        cascadeId,
      });
      encodedSteps.push({ idx: i, ...step });
      const entry = {
        step_index: i,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        created_at: new Date(stepMs).toISOString().replace(/\.\d{3}Z$/, 'Z'),
        model: String(modelName || 'imported'),
        content: msg.text,
      };
      if (msg.thinking) entry.thinking = msg.thinking;
      transcriptLines.push(JSON.stringify(entry));
    }
  }

  const lastModifiedMs = lastTs;
  const safeTitle = String(title || '').trim() || 'Imported Conversation';
  const trajectoryMetaBlob = encodeTrajectoryMetadataBlob({
    folderUris: project.folderUris,
    gitByUri,
    createdMs: baseMs,
    cascadeId,
    projectId: project.id,
  });
  const rawSummary = encodeCascadeSummary({
    title: safeTitle,
    stepCount: encodedSteps.length,
    lastModifiedMs,
    createdMs: baseMs,
    lastUserInputMs,
    lastUserInputStepIndex,
    trajectoryId,
    folderUris: project.folderUris,
    gitByUri,
    trajectoryMetaBlob,
  });

  const updated = {
    convDb: false,
    summaryDb: false,
    fts: false,
    protoCache: false,
    annotations: false,
    transcript: false,
  };

  // 1. Write conversations/<cascadeId>.db
  const cdb = new DatabaseSync(dbPath);
  try {
    cdb.exec('PRAGMA busy_timeout=3000;');
    cdb.exec(CONV_DB_DDL);
    cdb.exec('BEGIN IMMEDIATE;');
    try {
      cdb.prepare('INSERT INTO trajectory_meta (trajectory_id, cascade_id, trajectory_type, source) VALUES (?, ?, ?, ?)')
        .run(trajectoryId, cascadeId, 4, 1);
      cdb.prepare("INSERT INTO trajectory_metadata_blob (id, data) VALUES ('main', ?)")
        .run(trajectoryMetaBlob);
      const insStep = cdb.prepare(
        'INSERT INTO steps (idx, step_type, status, has_subtrajectory, metadata, step_payload, step_format) VALUES (?, ?, ?, 0, ?, ?, 0)',
      );
      for (const s of encodedSteps) {
        insStep.run(s.idx, s.stepType, s.status, s.metadata, s.stepPayload);
      }
      cdb.exec('COMMIT;');
      updated.convDb = true;
    } catch (err) {
      try { cdb.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  } catch (err) {
    try { cdb.close(); } catch { /* ignore */ }
    unlinkIfExists(dbPath);
    unlinkIfExists(`${dbPath}-wal`);
    unlinkIfExists(`${dbPath}-shm`);
    throw err;
  } finally {
    try { cdb.close(); } catch { /* ignore */ }
  }

  // 2. Insert into conversation_summaries.db (rollback convDb on failure)
  const summaryDbPath = path.join(appData, 'conversation_summaries.db');
  if (fs.existsSync(summaryDbPath)) {
    try {
      const sdb = new DatabaseSync(summaryDbPath);
      try {
        sdb.exec('PRAGMA busy_timeout=3000;');
        sdb.exec('BEGIN IMMEDIATE;');
        try {
          const nextProjectId = project.id === 'outside-of-project' ? '' : project.id;
          const nextWorkspaceUris = JSON.stringify(project.folderUris);
          const lastModStr = formatSqliteUtc(lastModifiedMs);
          const lastUserStr = formatSqliteUtc(lastUserInputMs);
          sdb.prepare(`
            INSERT INTO conversation_summaries (
              conversation_id, title, preview, step_count, last_modified_time, workspace_uris,
              status, source, project_id, agent_name, parent_conversation_id, nesting_depth,
              battle_id, winning_conversation_id, not_fully_idle, killed,
              last_user_input_time, last_user_input_step_index, app_data_dir, raw_summary, group_id
            ) VALUES (?, ?, ?, ?, ?, ?, 'CASCADE_RUN_STATUS_IDLE', '', ?, '', '', 0, '', '', 0, 0, ?, ?, 'antigravity', ?, '')
          `).run(
            cascadeId,
            safeTitle,
            safeTitle,
            encodedSteps.length,
            lastModStr,
            nextWorkspaceUris,
            nextProjectId,
            lastUserStr,
            lastUserInputStepIndex,
            rawSummary,
          );
          updated.summaryDb = true;

          // Best-effort FTS indexing if conversations_fts exists
          const hasFts = sdb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversations_fts'").get();
          if (hasFts) {
            try {
              const wsName = project.folderUris.length
                ? path.basename(folderUriToLocalPath(project.folderUris[0]) || '')
                : '';
              const projName = project.id === 'outside-of-project' ? '' : project.name;
              const insFts = sdb.prepare(`
                INSERT INTO conversations_fts (
                  conversation_id, chunk_index, chunk_first_step, chunk_last_step,
                  last_modified_time, step_count, last_step_created_at, archived,
                  user_step_byte_offsets, agent_step_byte_offsets,
                  title, workspace, project, user_body, agent_body
                ) VALUES (?, ?, ?, ?, ?, ?, ?, 0, '', '', ?, ?, ?, ?, ?)
              `);
              insFts.run(
                cascadeId, -1, 0, encodedSteps.length - 1,
                lastModStr, encodedSteps.length, lastModStr,
                safeTitle, wsName, projName, '', '',
              );
              insFts.run(
                cascadeId, 0, 0, encodedSteps.length - 1,
                lastModStr, encodedSteps.length, lastModStr,
                '', '', '', `${userTexts.join('\n')}\n`, `${agentTexts.join('\n')}\n`,
              );
              updated.fts = true;
            } catch { /* non-fatal FTS insert */ }
          }

          sdb.exec('COMMIT;');
        } catch (err) {
          try { sdb.exec('ROLLBACK;'); } catch { /* ignore */ }
          throw err;
        }
      } finally {
        sdb.close();
      }
    } catch (summaryErr) {
      unlinkIfExists(dbPath);
      unlinkIfExists(`${dbPath}-wal`);
      unlinkIfExists(`${dbPath}-shm`);
      throw summaryErr;
    }
  }

  // 3. Upsert into agyhub_summaries_proto.pb (non-fatal)
  const protoCachePath = path.join(appData, 'agyhub_summaries_proto.pb');
  if (fs.existsSync(protoCachePath)) {
    try {
      const rawBuf = fs.readFileSync(protoCachePath);
      const { buffer } = upsertSummariesProtoMap(rawBuf, cascadeId, rawSummary);
      writeAtomic(protoCachePath, buffer);
      updated.protoCache = true;
    } catch { /* non-fatal cache update */ }
  }

  // 4. Write annotations/<cascadeId>.pbtxt (non-fatal)
  try {
    const annDir = path.join(appData, 'annotations');
    fs.mkdirSync(annDir, { recursive: true });
    const sec = Math.floor(lastModifiedMs / 1000);
    const nanos = (lastModifiedMs % 1000) * 1_000_000;
    const annTxt = `title:"${escapePbtxtString(safeTitle)}" last_user_view_time:{seconds:${sec} nanos:${nanos}}`;
    writeAtomic(path.join(annDir, `${cascadeId}.pbtxt`), annTxt);
    updated.annotations = true;
  } catch { /* non-fatal */ }

  // 5. Write brain/<cascadeId>/.system_generated/logs/transcript.jsonl (non-fatal)
  try {
    const logsDir = path.join(appData, 'brain', cascadeId, '.system_generated', 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    writeAtomic(path.join(logsDir, 'transcript.jsonl'), `${transcriptLines.join('\n')}\n`);
    updated.transcript = true;
  } catch { /* non-fatal */ }

  return {
    ok: true,
    cascadeId,
    trajectoryId,
    title: safeTitle,
    stepCount: encodedSteps.length,
    targetProjectId: project.id,
    targetProjectName: project.name,
    folderUris: project.folderUris,
    dbPath,
    updated,
  };
}

export function removeNativeConversation({ cascadeId, appData } = {}) {
  if (typeof cascadeId !== 'string' || !ID_RE.test(cascadeId)) {
    throw new Error('INVALID_ID');
  }
  if (!appData) {
    throw new Error('MISSING_PATHS');
  }

  const removed = {
    convDb: false,
    summaryDb: false,
    protoCache: false,
    annotations: false,
    brain: false,
  };

  const convBase = path.join(appData, 'conversations', `${cascadeId}.db`);
  if (unlinkIfExists(convBase)) removed.convDb = true;
  unlinkIfExists(`${convBase}-wal`);
  unlinkIfExists(`${convBase}-shm`);

  const summaryDbPath = path.join(appData, 'conversation_summaries.db');
  if (fs.existsSync(summaryDbPath)) {
    const sdb = new DatabaseSync(summaryDbPath);
    try {
      sdb.exec('PRAGMA busy_timeout=3000;');
      sdb.exec('BEGIN IMMEDIATE;');
      try {
        const res = sdb.prepare('DELETE FROM conversation_summaries WHERE conversation_id = ?').run(cascadeId);
        if (res.changes > 0) removed.summaryDb = true;
        const hasFts = sdb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='conversations_fts'").get();
        if (hasFts) {
          try { sdb.prepare('DELETE FROM conversations_fts WHERE conversation_id = ?').run(cascadeId); } catch { /* ignore */ }
        }
        sdb.exec('COMMIT;');
      } catch (err) {
        try { sdb.exec('ROLLBACK;'); } catch { /* ignore */ }
        throw err;
      }
    } finally {
      sdb.close();
    }
  }

  const protoCachePath = path.join(appData, 'agyhub_summaries_proto.pb');
  if (fs.existsSync(protoCachePath)) {
    try {
      const rawBuf = fs.readFileSync(protoCachePath);
      const { buffer, removed: hit } = removeFromSummariesProtoMap(rawBuf, cascadeId);
      if (hit) {
        writeAtomic(protoCachePath, buffer);
        removed.protoCache = true;
      }
    } catch { /* non-fatal */ }
  }

  const annPath = path.join(appData, 'annotations', `${cascadeId}.pbtxt`);
  if (unlinkIfExists(annPath)) removed.annotations = true;

  const brainDir = path.join(appData, 'brain', cascadeId);
  if (fs.existsSync(brainDir)) {
    fs.rmSync(brainDir, { recursive: true, force: true });
    removed.brain = true;
  }

  return { ok: true, cascadeId, removed };
}

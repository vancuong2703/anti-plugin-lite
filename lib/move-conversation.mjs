// Lossless in-place mover for local Antigravity conversations (protobuf wire + SQLite, zero prompts sent).
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const MAX_BACKUPS = 10;

// ---- Lossless protobuf wire helpers ----

export function encodeVarint(value) {
  let n = typeof value === 'bigint' ? value : BigInt(value);
  if (n < 0n) n = BigInt.asUintN(64, n);
  const bytes = [];
  while (n >= 0x80n) {
    bytes.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  bytes.push(Number(n));
  return Uint8Array.from(bytes);
}

export function encodeTag(fieldNo, wireType) {
  return encodeVarint((BigInt(fieldNo) << 3n) | BigInt(wireType));
}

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

export function encodeBytesField(fieldNo, bytes) {
  const payload = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return concatBytes([encodeTag(fieldNo, 2), encodeVarint(payload.byteLength), payload]);
}

export function encodeStringField(fieldNo, str) {
  return encodeBytesField(fieldNo, Buffer.from(String(str), 'utf8'));
}

export function parseWireFields(input) {
  const buf = input instanceof Uint8Array ? input : new Uint8Array(input || 0);
  const fields = [];
  let pos = 0;

  function readVarint() {
    let res = 0n;
    let shift = 0n;
    while (pos < buf.byteLength) {
      const b = buf[pos++];
      res |= BigInt(b & 0x7f) << shift;
      if ((b & 0x80) === 0) return res;
      shift += 7n;
      if (shift > 70n) throw new Error('PROTO_VARINT_OVERFLOW');
    }
    throw new Error('PROTO_EOF_VARINT');
  }

  while (pos < buf.byteLength) {
    const start = pos;
    const tag = readVarint();
    const fieldNo = Number(tag >> 3n);
    const wireType = Number(tag & 7n);
    if (fieldNo <= 0) throw new Error('PROTO_INVALID_FIELD');
    let payload = null;
    if (wireType === 0) {
      readVarint();
    } else if (wireType === 1) {
      if (pos + 8 > buf.byteLength) throw new Error('PROTO_EOF_64');
      payload = buf.subarray(pos, pos + 8);
      pos += 8;
    } else if (wireType === 2) {
      const len = Number(readVarint());
      if (len < 0 || pos + len > buf.byteLength) throw new Error('PROTO_EOF_BYTES');
      payload = buf.subarray(pos, pos + len);
      pos += len;
    } else if (wireType === 5) {
      if (pos + 4 > buf.byteLength) throw new Error('PROTO_EOF_32');
      payload = buf.subarray(pos, pos + 4);
      pos += 4;
    } else {
      throw new Error(`PROTO_UNSUPPORTED_WIRE:${wireType}`);
    }
    fields.push({ fieldNo, wireType, raw: buf.subarray(start, pos), payload });
  }
  return fields;
}

// ---- URI & Git metadata helpers ----

// Antigravity stores `file:///c%3A/...` in workspace_uris (Field 7),
// while CortexWorkspaceMetadata.workspace_folder_absolute_uri (Field 1 -> sub 1) uses `file:///c:/...`.
export function toWorkspaceFolderUri(folderUri) {
  const s = String(folderUri || '').trim();
  return s.replace(/^file:\/\/\/([a-zA-Z])(?:%3[aA]|:)\//, (_, d) => `file:///${d.toLowerCase()}:/`);
}

export function folderUriToLocalPath(folderUri) {
  const raw = String(folderUri || '').trim();
  if (!/^file:\/\//i.test(raw)) return '';
  let s = raw.replace(/^file:\/\//i, '');
  try { s = decodeURIComponent(s); } catch { /* keep raw */ }
  if (/^\/[a-zA-Z]:[\\/]/.test(s)) {
    return `${s[1].toUpperCase()}:${s.slice(3).replace(/\//g, '\\')}`;
  }
  if (/^[a-zA-Z]:[\\/]/.test(s)) {
    return `${s[0].toUpperCase()}:${s.slice(2).replace(/\//g, '\\')}`;
  }
  return s;
}

export function detectGitMetadata(localPath) {
  if (!localPath || typeof localPath !== 'string') return null;
  let cur = path.resolve(localPath);
  for (let i = 0; i < 20; i++) {
    const dotGit = path.join(cur, '.git');
    try {
      if (fs.existsSync(dotGit)) {
        let gitDir = dotGit;
        const st = fs.statSync(dotGit);
        if (st.isFile()) {
          const m = fs.readFileSync(dotGit, 'utf8').match(/^gitdir:\s*(.+)$/im);
          if (m) gitDir = path.resolve(cur, m[1].trim());
        }
        let branchName = '';
        try {
          const head = fs.readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
          const bm = head.match(/^ref:\s*refs\/heads\/(.+)$/);
          if (bm) branchName = bm[1].trim();
        } catch { /* detached or unreadable HEAD */ }
        return { gitRootPath: cur, branchName };
      }
    } catch { /* ignore fs errors */ }
    const parent = path.dirname(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return null;
}

export function encodeWorkspaceMetadata(folderUri, gitInfo = null) {
  const parts = [encodeStringField(1, toWorkspaceFolderUri(folderUri))];
  if (gitInfo?.gitRootPath) {
    let gitUri = '';
    try { gitUri = toWorkspaceFolderUri(pathToFileURL(gitInfo.gitRootPath).href); } catch { gitUri = ''; }
    if (gitUri) parts.push(encodeStringField(2, gitUri));
  }
  parts.push(encodeBytesField(3, new Uint8Array(0)));
  if (gitInfo?.branchName) {
    parts.push(encodeStringField(4, gitInfo.branchName));
  }
  return concatBytes(parts);
}

// ---- Protobuf patchers ----

export function patchTrajectoryMetadata(buf, { folderUris = [], projectId = '', gitByUri = null } = {}) {
  const kept = buf && buf.byteLength > 0
    ? parseWireFields(buf).filter((f) => f.fieldNo !== 1 && f.fieldNo !== 7 && f.fieldNo !== 18).map((f) => f.raw)
    : [];
  const added = [];
  for (const uri of folderUris) {
    const gitInfo = gitByUri?.get?.(uri) ?? null;
    added.push(encodeBytesField(1, encodeWorkspaceMetadata(uri, gitInfo)));
  }
  for (const uri of folderUris) {
    added.push(encodeStringField(7, uri));
  }
  if (projectId && projectId !== 'outside-of-project') {
    added.push(encodeStringField(18, projectId));
  }
  return concatBytes([...kept, ...added]);
}

export function patchCascadeSummary(buf, opts) {
  const fields = buf && buf.byteLength > 0 ? parseWireFields(buf) : [];
  const { folderUris = [], gitByUri = null } = opts ?? {};
  const kept = [];
  let existingMetaPayload = null;
  for (const f of fields) {
    if (f.fieldNo === 9) continue; // replace workspaces
    if (f.fieldNo === 17 && f.wireType === 2) {
      existingMetaPayload = f.payload;
      continue; // replace trajectory_metadata
    }
    kept.push(f.raw);
  }
  const added = [];
  for (const uri of folderUris) {
    const gitInfo = gitByUri?.get?.(uri) ?? null;
    added.push(encodeBytesField(9, encodeWorkspaceMetadata(uri, gitInfo)));
  }
  const patchedMeta = patchTrajectoryMetadata(existingMetaPayload ?? new Uint8Array(0), opts);
  added.push(encodeBytesField(17, patchedMeta));
  return concatBytes([...kept, ...added]);
}

export function patchSummariesProtoMap(buf, cascadeId, opts) {
  const fields = parseWireFields(buf);
  let matched = false;
  const parts = [];
  for (const f of fields) {
    if (f.fieldNo === 1 && f.wireType === 2 && f.payload) {
      const sub = parseWireFields(f.payload);
      const keyField = sub.find((s) => s.fieldNo === 1 && s.wireType === 2);
      const keyStr = keyField?.payload ? Buffer.from(keyField.payload).toString('utf8') : '';
      if (keyStr === cascadeId) {
        matched = true;
        const valField = sub.find((s) => s.fieldNo === 2 && s.wireType === 2);
        const patchedVal = patchCascadeSummary(valField?.payload ?? new Uint8Array(0), opts);
        const subParts = sub.filter((s) => s.fieldNo !== 2).map((s) => s.raw);
        subParts.push(encodeBytesField(2, patchedVal));
        parts.push(encodeBytesField(1, concatBytes(subParts)));
        continue;
      }
    }
    parts.push(f.raw);
  }
  return { buffer: concatBytes(parts), matched };
}

// ---- Local project reader & atomic mover ----

export function extractProjectFolderUris(parsed) {
  const resources = Array.isArray(parsed?.projectResources?.resources) ? parsed.projectResources.resources : [];
  const out = [];
  const seen = new Set();
  for (const r of resources) {
    const raw = typeof r?.folderUri === 'string'
      ? r.folderUri
      : (typeof r?.gitFolder?.folderUri === 'string' ? r.gitFolder.folderUri : '');
    const uri = raw.trim();
    if (!uri || !/^file:\/\//i.test(uri) || seen.has(uri)) continue;
    seen.add(uri);
    out.push(uri);
  }
  return out;
}

export function patchAnnotationsPbtxt(txt, projectId) {
  if (typeof txt !== 'string') return { text: '', changed: false };
  const fieldRe = /(^|[\s])project_id\s*:\s*"(?:\\.|[^"\\])*"/g;
  if (!fieldRe.test(txt)) return { text: txt, changed: false };
  fieldRe.lastIndex = 0;
  let nextTxt;
  if (!projectId || projectId === 'outside-of-project') {
    nextTxt = txt
      .replace(/(^|\r?\n)project_id\s*:\s*"(?:\\.|[^"\\])*"[ \t]*(?:\r?\n|$)/g, '$1')
      .replace(/[ \t]+project_id\s*:\s*"(?:\\.|[^"\\])*"/g, '')
      .replace(/^project_id\s*:\s*"(?:\\.|[^"\\])*"[ \t]+/g, '');
  } else {
    const escaped = String(projectId).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    nextTxt = txt.replace(fieldRe, `$1project_id: "${escaped}"`);
  }
  return { text: nextTxt, changed: nextTxt !== txt };
}

export function readLocalProject(projectsDir, targetProjectId) {
  if (targetProjectId === 'outside-of-project') {
    return { id: 'outside-of-project', name: 'Outside of Project', folderUris: [] };
  }
  if (typeof targetProjectId !== 'string' || !ID_RE.test(targetProjectId)) {
    throw new Error('INVALID_PROJECT_ID');
  }
  const filePath = path.join(projectsDir, `${targetProjectId}.json`);
  if (!fs.existsSync(filePath)) {
    throw new Error('PROJECT_NOT_FOUND');
  }
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    throw new Error('PROJECT_CORRUPT');
  }
  const folderUris = extractProjectFolderUris(parsed);
  if (!folderUris.length) {
    throw new Error('PROJECT_NOT_LOCAL');
  }
  return {
    id: String(parsed?.id || targetProjectId),
    name: String(parsed?.name || targetProjectId).trim(),
    folderUris,
  };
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

function createBackup(convDbPath, dataDir, cascadeId) {
  if (!dataDir) return null;
  const backupDir = path.join(dataDir, 'move-backups');
  fs.mkdirSync(backupDir, { recursive: true });
  const now = Date.now();
  const backupName = `${cascadeId}-${now}-${randomBytes(2).toString('hex')}.db`;
  const backupPath = path.join(backupDir, backupName);

  let backedUp = false;
  let ro = null;
  try {
    ro = new DatabaseSync(convDbPath, { readOnly: true });
    ro.exec('PRAGMA busy_timeout=3000;');
    ro.prepare('VACUUM INTO ?').run(backupPath);
    backedUp = true;
  } catch {
    try { if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath); } catch { /* ignore */ }
  } finally {
    try { ro?.close(); } catch { /* ignore */ }
  }
  if (!backedUp) {
    fs.copyFileSync(convDbPath, backupPath);
    try { const d = new Date(now); fs.utimesSync(backupPath, d, d); } catch { /* ignore */ }
  }

  try {
    const backupStamp = (f) => {
      const m = f.match(/-(\d+)(?:-[0-9a-f]+)?\.db$/);
      if (m) return Number(m[1]);
      try { return fs.statSync(path.join(backupDir, f)).mtimeMs; } catch { return 0; }
    };
    const files = fs.readdirSync(backupDir)
      .filter((f) => f.endsWith('.db'))
      .map((f) => ({ f, ts: backupStamp(f) }))
      .sort((a, b) => (b.ts - a.ts) || (a.f === backupName ? -1 : (b.f === backupName ? 1 : 0)));
    for (const old of files.slice(MAX_BACKUPS)) {
      if (old.f === backupName) continue;
      try { fs.unlinkSync(path.join(backupDir, old.f)); } catch { /* ignore */ }
    }
  } catch { /* ignore cleanup errors */ }
  return backupPath;
}

export function moveLocalConversation({ cascadeId, targetProjectId, appData, projectsDir, dataDir = null, dryRun = false } = {}) {
  if (typeof cascadeId !== 'string' || !ID_RE.test(cascadeId)) {
    throw new Error('INVALID_ID');
  }
  if (!appData || !projectsDir) {
    throw new Error('MISSING_PATHS');
  }

  const project = readLocalProject(projectsDir, targetProjectId);
  const convDbPath = path.join(appData, 'conversations', `${cascadeId}.db`);
  if (!fs.existsSync(convDbPath)) {
    throw new Error('CONVERSATION_NOT_LOCAL');
  }

  const summaryDbPath = path.join(appData, 'conversation_summaries.db');
  if (fs.existsSync(summaryDbPath)) {
    const checkDb = new DatabaseSync(summaryDbPath, { readOnly: true });
    try {
      checkDb.exec('PRAGMA query_only=1; PRAGMA busy_timeout=1500;');
      const row = checkDb.prepare('SELECT status, parent_conversation_id FROM conversation_summaries WHERE conversation_id = ?').get(cascadeId);
      if (row) {
        if (String(row.status || '').includes('RUNNING')) throw new Error('CONVERSATION_RUNNING');
        if (String(row.parent_conversation_id || '').trim()) throw new Error('CONVERSATION_IS_SUBAGENT');
      }
    } finally {
      checkDb.close();
    }
  }

  if (dryRun) {
    return {
      ok: true,
      dryRun: true,
      cascadeId,
      targetProjectId: project.id,
      targetProjectName: project.name,
      folderUris: project.folderUris,
    };
  }

  // Resolve git metadata for each target local folder (read-only)
  const gitByUri = new Map();
  for (const uri of project.folderUris) {
    const localPath = folderUriToLocalPath(uri);
    const git = detectGitMetadata(localPath);
    if (git) gitByUri.set(uri, git);
  }
  const patchOpts = { folderUris: project.folderUris, projectId: project.id, gitByUri };

  // Safety backup before writing anything
  const backupPath = createBackup(convDbPath, dataDir, cascadeId);
  const updated = { convDb: false, summaryDb: false, protoCache: false, annotations: false };

  // 1. Update conversations/<cascadeId>.db -> trajectory_metadata_blob
  let hadOriginalMetaRow = false;
  let originalMetaData = null;
  const cdb = new DatabaseSync(convDbPath);
  try {
    cdb.exec('PRAGMA busy_timeout=3000;');
    cdb.exec('BEGIN IMMEDIATE;');
    try {
      const row = cdb.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get();
      hadOriginalMetaRow = Boolean(row);
      originalMetaData = row?.data ? Uint8Array.from(row.data) : null;
      const patched = patchTrajectoryMetadata(row?.data ?? new Uint8Array(0), patchOpts);
      if (row) {
        cdb.prepare("UPDATE trajectory_metadata_blob SET data = ? WHERE id = 'main'").run(patched);
      } else {
        cdb.prepare("INSERT INTO trajectory_metadata_blob (id, data) VALUES ('main', ?)").run(patched);
      }
      cdb.exec('COMMIT;');
      updated.convDb = true;
    } catch (err) {
      try { cdb.exec('ROLLBACK;'); } catch { /* ignore */ }
      throw err;
    }
  } finally {
    cdb.close();
  }

  // 2. Update conversation_summaries.db -> conversation_summaries (rollback Step 1 if this fails)
  if (fs.existsSync(summaryDbPath)) {
    try {
      const sdb = new DatabaseSync(summaryDbPath);
      try {
        sdb.exec('PRAGMA busy_timeout=3000;');
        sdb.exec('BEGIN IMMEDIATE;');
        try {
          const row = sdb.prepare('SELECT raw_summary FROM conversation_summaries WHERE conversation_id = ?').get(cascadeId);
          if (row) {
            const nextRaw = row.raw_summary ? patchCascadeSummary(row.raw_summary, patchOpts) : null;
            const nextProjectId = project.id === 'outside-of-project' ? '' : project.id;
            const nextWorkspaceUris = JSON.stringify(project.folderUris);
            sdb.prepare('UPDATE conversation_summaries SET workspace_uris = ?, project_id = ?, raw_summary = ? WHERE conversation_id = ?')
              .run(nextWorkspaceUris, nextProjectId, nextRaw, cascadeId);
            updated.summaryDb = true;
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
      try {
        const rdb = new DatabaseSync(convDbPath);
        try {
          rdb.exec('PRAGMA busy_timeout=3000;');
          rdb.exec('BEGIN IMMEDIATE;');
          if (hadOriginalMetaRow) {
            rdb.prepare("UPDATE trajectory_metadata_blob SET data = ? WHERE id = 'main'").run(originalMetaData);
          } else {
            rdb.prepare("DELETE FROM trajectory_metadata_blob WHERE id = 'main'").run();
          }
          rdb.exec('COMMIT;');
        } finally {
          rdb.close();
        }
      } catch { /* best-effort rollback; backup still exists at backupPath */ }
      throw summaryErr;
    }
  }

  // 3. Update agyhub_summaries_proto.pb cache (non-fatal if missing/locked)
  const protoCachePath = path.join(appData, 'agyhub_summaries_proto.pb');
  if (fs.existsSync(protoCachePath)) {
    try {
      const rawBuf = fs.readFileSync(protoCachePath);
      const { buffer, matched } = patchSummariesProtoMap(rawBuf, cascadeId, patchOpts);
      if (matched) {
        writeAtomic(protoCachePath, buffer);
        updated.protoCache = true;
      }
    } catch { /* non-fatal cache update */ }
  }

  // 4. Update annotations/<cascadeId>.pbtxt if it already contains project_id
  const annPath = path.join(appData, 'annotations', `${cascadeId}.pbtxt`);
  if (fs.existsSync(annPath)) {
    try {
      const txt = fs.readFileSync(annPath, 'utf8');
      const { text: nextTxt, changed } = patchAnnotationsPbtxt(txt, project.id);
      if (changed) {
        writeAtomic(annPath, nextTxt);
        updated.annotations = true;
      }
    } catch { /* non-fatal */ }
  }

  return {
    ok: true,
    cascadeId,
    targetProjectId: project.id,
    targetProjectName: project.name,
    folderUris: project.folderUris,
    backupPath,
    updated,
  };
}

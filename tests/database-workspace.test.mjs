import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { readWorkspace, listWorkspaces } from '../lib/database.mjs';

const varint = (value) => { const a = []; let n = value; do { let b = n & 127; n >>>= 7; if (n) b |= 128; a.push(b); } while (n); return Buffer.from(a); };
const bytes = (n, value) => { const b = Buffer.from(value); return Buffer.concat([varint(n * 8 + 2), varint(b.length), b]); };

function mkDb(root, id, uri) {
  const db = new DatabaseSync(join(root, 'conversations', `${id}.db`));
  db.exec('CREATE TABLE trajectory_metadata_blob(id TEXT PRIMARY KEY,data BLOB);');
  if (uri) db.prepare('INSERT INTO trajectory_metadata_blob VALUES (?,?)').run('main', bytes(1, bytes(1, uri)));
  db.close();
}

test('readWorkspace reads only the workspace; listWorkspaces lists distinct workspaces (I8)', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'agy-db-ws-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'conversations'));
  mkDb(root, 'a', 'file:///c%3A/work/proj');
  mkDb(root, 'b', 'file:///c%3A/work/proj');
  mkDb(root, 'c', 'file:///d%3A/other');
  mkDb(root, 'd', '');
  writeFileSync(join(root, 'conversations', 'broken.db'), 'not a database');
  assert.equal(readWorkspace(root, 'a'), 'c:/work/proj');
  assert.equal(readWorkspace(root, 'd'), null);
  assert.equal(readWorkspace(root, 'broken'), null);
  assert.equal(readWorkspace(root, '../x'), null);
  assert.equal(readWorkspace(root, 'missing'), null);
  assert.deepEqual(listWorkspaces(root).sort(), ['c:/work/proj', 'd:/other']);
  assert.deepEqual(listWorkspaces(join(root, 'nope')), []);
});

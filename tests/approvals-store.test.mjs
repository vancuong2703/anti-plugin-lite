import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApprovalsStore, APPROVAL_ACTIONS } from '../lib/approvals-store.mjs';

const mkTmp = (t, prefix = 'agy-appstore-') => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};

test('grant, has, list, revoke, and write/exec independence', (t) => {
  assert.deepEqual(APPROVAL_ACTIONS, ['write', 'exec']);
  const dataDir = mkTmp(t, 'agy-as-data-');
  const wsA = mkTmp(t, 'agy-as-wsa-');
  const wsB = mkTmp(t, 'agy-as-wsb-');

  const store = createApprovalsStore(dataDir);
  assert.deepEqual(store.list(), []);
  assert.equal(store.has(wsA, 'write'), false);

  const g1 = store.grant(wsA, 'write', { now: () => '2026-12-09T01:00:00.000Z' });
  assert.equal(g1.action, 'write');
  assert.equal(g1.grantedAt, '2026-12-09T01:00:00.000Z');
  assert.equal(store.has(wsA, 'write'), true);
  assert.equal(store.has(wsA, 'exec'), false, 'write grant never implies exec');
  assert.equal(store.has(wsB, 'write'), false);

  // Separate store instance (simulating MCP process) sees grants written by sidecar immediately
  const other = createApprovalsStore(dataDir);
  assert.equal(other.has(wsA, 'write'), true);

  // Windows case-insensitivity and trailing slash normalization
  if (process.platform === 'win32') {
    assert.equal(other.has(`${wsA.toUpperCase()}\\`, 'write'), true);
  }

  // Deduplicates when granted again and sorts newest first
  store.grant(wsA, 'exec', { now: () => '2026-12-09T02:00:00.000Z' });
  store.grant(wsA, 'write', { now: () => '2026-12-09T03:00:00.000Z' });
  const list = store.list();
  assert.equal(list.length, 2);
  assert.equal(list[0].action, 'write');
  assert.equal(list[0].grantedAt, '2026-12-09T03:00:00.000Z');
  assert.equal(list[1].action, 'exec');

  // Revoke removes only the matching (workspaceRoot, action)
  const rev = store.revoke(wsA, 'write');
  assert.equal(rev.ok, true);
  assert.equal(rev.removed, true);
  assert.equal(rev.grants.length, 1);
  assert.equal(store.has(wsA, 'write'), false);
  assert.equal(store.has(wsA, 'exec'), true);
  assert.equal(store.revoke(wsA, 'write').removed, false);
});

test('corrupt approvals.json is quarantined and invalid inputs are rejected', (t) => {
  const dataDir = mkTmp(t, 'agy-as-corrupt-');
  fs.writeFileSync(path.join(dataDir, 'approvals.json'), '{not json');
  const store = createApprovalsStore(dataDir);
  assert.deepEqual(store.list(), []);
  assert.equal(fs.readdirSync(dataDir).filter((f) => f.startsWith('approvals.json.corrupt-')).length, 1);

  assert.throws(() => store.grant('relative/path', 'write'), /INVALID_WORKSPACE/);
  assert.throws(() => store.grant(dataDir, 'delete'), /INVALID_ACTION/);
  assert.equal(store.has('relative/path', 'write'), false);
  assert.equal(store.has(dataDir, 'delete'), false);
  assert.equal(store.revoke('relative/path', 'write').ok, false);
});

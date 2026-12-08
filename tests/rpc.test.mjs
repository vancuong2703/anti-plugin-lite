import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRpc } from '../lib/rpc.mjs';
import { createSettingsStore } from '../lib/settings.mjs';

const mk = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-rpc-'));
  const settings = createSettingsStore(d);
  return { settings, rpc: createRpc({ settings, appData: d }) };
};

test('health and settings', async () => {
  const { rpc } = mk();
  assert.ok((await rpc('health')).version);
  assert.equal((await rpc('settings.get')).enabled, true);
  assert.equal((await rpc('settings.set', { patch: { outline: false } })).outline, false);
  await assert.rejects(rpc('settings.set', { patch: { outline: 'x' } }), /INVALID_VALUE:outline/);
});

test('invalid ids and unknown methods', async () => {
  const { rpc } = mk();
  await assert.rejects(rpc('session.state', { id: '../etc' }), /INVALID_ID/);
  await assert.rejects(rpc('session.stamp', { id: '' }), /INVALID_ID/);
  await assert.rejects(rpc('x'), /UNKNOWN_METHOD:x/);
  assert.equal(await rpc('session.state', { id: 'abc' }), null);
});

test('disabled gates everything but health/settings', async () => {
  const { rpc } = mk();
  await rpc('settings.set', { patch: { enabled: false } });
  assert.ok(await rpc('health'));
  assert.equal((await rpc('settings.get')).enabled, false);
  await assert.rejects(rpc('session.state', { id: 'abc' }), /DISABLED/);
  await assert.rejects(rpc('session.stamp', { id: 'abc' }), /DISABLED/);
  await assert.rejects(rpc('nope'), /UNKNOWN_METHOD:nope/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRpc } from '../lib/rpc.mjs';
import { createSettingsStore } from '../lib/settings.mjs';
import { createAiProvidersStore } from '../lib/ai-providers-store.mjs';

const tmp = (t, p = 'agy-r1-') => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};

function setup(t, answer) {
  const dir = tmp(t);
  const settings = createSettingsStore(dir);
  const prompts = [];
  const rpc = createRpc({
    settings, appData: dir, dataDir: path.join(dir, 'data'),
    deps: {
      confirmNative: async (o) => { prompts.push(o); return typeof answer === 'function' ? answer(o) : answer; },
      providersStore: createAiProvidersStore(path.join(dir, 'data'), { crypto: null }),
      externalRunner: { getSession: () => ({ ok: false }), runSession: async () => ({ ok: true }) },
    },
  });
  return { rpc, settings, prompts, dir };
}

test('N1: raising the ceiling to workspace-write needs a native confirmation and records it', async (t) => {
  const no = setup(t, false);
  await assert.rejects(no.rpc('settings.set', { patch: { externalPermission: 'workspace-write' } }), /CONFIRM_DENIED/);
  assert.equal(no.settings.get().externalPermission, 'read-only');
  assert.equal(no.prompts.length, 1);
  assert.match(no.prompts[0].message, /ghi và sửa file/);

  const yes = setup(t, true);
  const before = Date.now();
  const r = await yes.rpc('settings.set', { patch: { externalPermission: 'workspace-write' } });
  assert.equal(r.externalPermission, 'workspace-write');
  assert.ok(Date.parse(r.externalPermissionConfirmedAt) >= before - 1000);
  // Survives a reload (marker present), and write -> exec is another raise.
  assert.equal(createSettingsStore(yes.dir).get().externalPermission, 'workspace-write');
  await yes.rpc('settings.set', { patch: { externalPermission: 'workspace-exec' } });
  assert.equal(yes.prompts.length, 2);
  // Lowering never asks.
  await yes.rpc('settings.set', { patch: { externalPermission: 'read-only' } });
  assert.equal(yes.prompts.length, 2);
});

test('N1: a page-supplied confirmation marker is stripped', async (t) => {
  const s = setup(t, false);
  const r = await s.rpc('settings.set', { patch: { externalPermissionConfirmedAt: '2026-01-01T00:00:00.000Z', outline: false } });
  assert.equal(r.externalPermissionConfirmedAt, '');
  await assert.rejects(s.rpc('settings.set', { patch: { externalPermissionConfirmedAt: '2026-01-01T00:00:00.000Z', externalPermission: 'workspace-write' } }), /CONFIRM_DENIED/);
  // Directly on the store without `trusted`, the marker is dropped too, so the raise does not stick.
  const store = createSettingsStore(tmp(t));
  store.set({ externalPermission: 'workspace-exec', externalPermissionConfirmedAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(store.get().externalPermission, 'read-only');
});

test('N1: an unconfirmed stored ceiling is downgraded to read-only once and saved', (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ outline: false, externalPermission: 'workspace-write' }));
  const s = createSettingsStore(dir).get();
  assert.equal(s.externalPermission, 'read-only');
  assert.equal(s.outline, false);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).externalPermission, 'read-only');

  const dir2 = tmp(t);
  fs.writeFileSync(path.join(dir2, 'settings.json'), JSON.stringify({ externalPermission: 'workspace-exec', externalPermissionConfirmedAt: '2026-12-01T10:00:00.000Z' }));
  assert.equal(createSettingsStore(dir2).get().externalPermission, 'workspace-exec');
});

test('M3: a corrupt settings.json is kept aside and writes keep a .bak', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'settings.json'), '{bad');
  const store = createSettingsStore(dir);
  assert.equal(store.get().enabled, true);
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('settings.json.corrupt-')).length, 1);
  store.set({ outline: false });
  store.set({ compact: false });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json.bak'), 'utf8')).outline, false);
});

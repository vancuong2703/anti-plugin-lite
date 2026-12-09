import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULTS, CONTEXT_LIMITS, QUOTA_POLL_SECONDS, DEFAULT_RING_COLOR, normalizeSettings, createSettingsStore } from '../lib/settings.mjs';
const tmpDirs = [];const mkTmp = (prefix) => { const d = fs.mkdtempSync(prefix); tmpDirs.push(d); return d; };test.after(() => { for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true }); });

const tmp = () => mkTmp(path.join(os.tmpdir(), 'agy-lite-'));

test('defaults match spec', () => {
  assert.deepEqual(normalizeSettings({}), DEFAULTS);
  assert.equal(DEFAULTS.contextLimit, 0);
  assert.equal(DEFAULTS.stageUpdates, true);
  assert.equal(DEFAULTS.quotaPollSeconds, 30);
  assert.equal(DEFAULTS.quota5hColor, '#22c55e');
  assert.equal(DEFAULTS.quotaWeekColor, '#22c55e');
  assert.equal(DEFAULTS.contextColor, '#22c55e');
  assert.equal(DEFAULT_RING_COLOR, '#22c55e');
  assert.deepEqual(CONTEXT_LIMITS, [0, 256000, 500000, 1000000]);
  assert.deepEqual(QUOTA_POLL_SECONDS, [10, 20, 30, 60, 120, 300]);
  assert.ok(Object.isFrozen(DEFAULTS));
});

test('rejects unknown key', () => {
  const dir = tmp();
  const store = createSettingsStore(dir);
  store.set({ compact: false });
  const file = path.join(dir, 'settings.json');
  const before = fs.readFileSync(file, 'utf8');
  assert.throws(() => store.set({ foo: 1 }), { message: 'UNKNOWN_KEY:foo' });
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('rejects invalid value', () => {
  const store = createSettingsStore(tmp());
  assert.throws(() => store.set({ contextLimit: 123 }), { message: 'INVALID_VALUE:contextLimit' });
  assert.throws(() => store.set({ compact: 'yes' }), { message: 'INVALID_VALUE:compact' });
  assert.throws(() => store.set({ quotaPollSeconds: 5 }), { message: 'INVALID_VALUE:quotaPollSeconds' });
  assert.throws(() => store.set({ quota5hColor: 'red' }), { message: 'INVALID_VALUE:quota5hColor' });
  assert.throws(() => store.set({ quota5hColor: '#22c55e;x' }), { message: 'INVALID_VALUE:quota5hColor' });
  assert.equal(store.set({ quotaPollSeconds: 60, quota5hColor: '#3b82f6' }).quota5hColor, '#3b82f6');
  assert.equal(store.get().quotaPollSeconds, 60);
  assert.throws(() => store.set({ externalMode: 'bogus' }), { message: 'INVALID_VALUE:externalMode' });
  assert.throws(() => store.set({ externalPermission: 'full-access' }), { message: 'INVALID_VALUE:externalPermission' });
  assert.throws(() => store.set({ externalDefaultModel: 'no-separator' }), { message: 'INVALID_VALUE:externalDefaultModel' });
  assert.throws(() => store.set({ language: 'fr' }), { message: 'INVALID_VALUE:language' });
  assert.equal(store.set({ language: 'en', accountHistory: false }).language, 'en');
  assert.equal(store.set({ externalMode: 'direct', externalDefaultModel: 'prov_1::gpt-4.1' }).externalMode, 'direct');
});

test('persists atomically', () => {
  const dir = tmp();
  createSettingsStore(dir).set({ compact: false });
  assert.equal(createSettingsStore(dir).get().compact, false);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
});

test('corrupt file falls back to defaults', () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'settings.json'), '{bad');
  assert.deepEqual(createSettingsStore(dir).get(), DEFAULTS);
});

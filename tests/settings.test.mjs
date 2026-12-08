import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULTS, CONTEXT_LIMITS, normalizeSettings, createSettingsStore } from '../lib/settings.mjs';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agy-lite-'));

test('defaults match spec', () => {
  assert.deepEqual(normalizeSettings({}), DEFAULTS);
  assert.equal(DEFAULTS.contextLimit, 0);
  assert.equal(DEFAULTS.stageUpdates, true);
  assert.deepEqual(CONTEXT_LIMITS, [0, 256000, 500000, 1000000]);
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

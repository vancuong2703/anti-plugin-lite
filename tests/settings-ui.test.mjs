import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SETTINGS_UI } from '../renderer/settings-ui.js';
import { DEFAULTS } from '../lib/settings.mjs';

test('SETTINGS_UI: every entry key exists in DEFAULTS and is not "enabled"', () => {
  for (const e of SETTINGS_UI) {
    assert.ok(Object.hasOwn(DEFAULTS, e.key), e.key);
    assert.notEqual(e.key, 'enabled');
  }
});

test('SETTINGS_UI: every DEFAULTS key except enabled has exactly one entry', () => {
  const keys = SETTINGS_UI.map((e) => e.key).sort();
  assert.deepEqual(keys, Object.keys(DEFAULTS).filter((k) => k !== 'enabled').sort());
});

test('SETTINGS_UI: dependsOn and contextLimit options', () => {
  const by = (k) => SETTINGS_UI.find((e) => e.key === k);
  assert.equal(by('toolToggle').dependsOn, 'turnTiming');
  assert.deepEqual(by('contextLimit').options, [[0, 'Tắt'], [256000, '256K'], [500000, '500K'], [1000000, '1M']]);
  assert.equal(by('contextLimit').kind, 'select');
});

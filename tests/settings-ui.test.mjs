import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SETTINGS_UI } from '../renderer/settings-ui.js';
import { DEFAULTS } from '../lib/settings.mjs';
import { FEATURES } from '../renderer/features/index.js';
import { EXPECTED_MOUNTED } from '../scripts/verify.mjs';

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

test('Phase 2 settings descriptions, feature registry, and EXPECTED_MOUNTED match', () => {
  const by = (k) => SETTINGS_UI.find((e) => e.key === k);
  for (const key of ['tokenStats', 'fullTextSearch', 'subagentInfo', 'exportMarkdown']) {
    assert.ok(by(key)?.description?.trim().length > 0, `${key} has non-empty description`);
  }
  const ids = FEATURES.map((f) => f.id);
  for (const id of ['context-popover', 'search-enhancer', 'export-menu']) {
    assert.ok(ids.includes(id), `FEATURES includes ${id}`);
  }
  assert.deepEqual(ids, EXPECTED_MOUNTED);
});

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

test('SETTINGS_UI: dependsOn, contextLimit, quotaPollSeconds, and ring color options', () => {
  const by = (k) => SETTINGS_UI.find((e) => e.key === k);
  assert.equal(by('toolToggle').dependsOn, 'turnTiming');
  assert.deepEqual(by('contextLimit').options.map(([v, l]) => [v, l]), [[0, 'Tắt'], [256000, '256K'], [500000, '500K'], [1000000, '1M']]);
  for (const [, , desc] of by('contextLimit').options) assert.ok(typeof desc === 'string' && desc.trim().length > 0);
  assert.equal(by('contextLimit').kind, 'select');
  assert.equal(by('quotaPollSeconds').kind, 'select');
  assert.equal(by('quotaPollSeconds').dependsOn, 'composerBar');
  assert.deepEqual(by('quotaPollSeconds').options.map(([v, l]) => [v, l]), [[10, '10 giây'], [20, '20 giây'], [30, '30 giây'], [60, '60 giây'], [120, '2 phút'], [300, '5 phút']]);
  for (const [, , desc] of by('quotaPollSeconds').options) assert.ok(typeof desc === 'string' && desc.trim().length > 0);
  for (const key of ['quota5hColor', 'quotaWeekColor', 'contextColor']) {
    assert.equal(by(key).kind, 'color');
    assert.equal(by(key).dependsOn, 'composerBar');
  }
});

test('Phase 2 & 3 settings descriptions, feature registry, and EXPECTED_MOUNTED match', () => {
  const by = (k) => SETTINGS_UI.find((e) => e.key === k);
  for (const key of ['tokenStats', 'fullTextSearch', 'subagentInfo', 'exportMarkdown', 'branching', 'messageEdit', 'fileMenu', 'runningGroup', 'moveConversation', 'importer']) {
    assert.ok(by(key)?.description?.trim().length > 0, `${key} has non-empty description`);
  }
  const ids = FEATURES.map((f) => f.id);
  for (const id of ['context-popover', 'search-enhancer', 'export-menu', 'request-config', 'branching', 'message-edit', 'file-menu', 'running-group', 'external-model', 'account-tracker', 'move-conversation', 'importer']) {
    assert.ok(ids.includes(id), `FEATURES includes ${id}`);
  }
  for (const e of SETTINGS_UI) assert.ok(typeof e.labelEn === 'string' && e.labelEn.trim().length > 0, `${e.key} has labelEn`);
  assert.equal(ids.length, 19);
  assert.deepEqual(ids, EXPECTED_MOUNTED);
});

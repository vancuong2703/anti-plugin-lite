import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SETTINGS_UI } from '../renderer/settings-ui.js';
import { DEFAULTS } from '../lib/settings.mjs';
import { FEATURES } from '../renderer/features/index.js';
import { EXPECTED_MOUNTED } from '../scripts/verify.mjs';

test('Dot Git Phase 2 settings have localized metadata and explicit dependencies', () => {
  const index = SETTINGS_UI.findIndex((e) => e.key === 'dotGitEnabled');
  const entries = SETTINGS_UI.slice(index + 1, index + 3);
  assert.deepEqual(entries.map((e) => [e.key, e.kind]), [
    ['dotGitAllowImplement', 'toggle'], ['dotGitAllowedRepos', 'repo-list'],
  ]);
  for (const entry of entries) {
    assert.equal(entry.group, 'Nhà cung cấp API');
    assert.equal(entry.dependsOn, 'dotGitEnabled');
    for (const field of ['label', 'labelEn', 'description', 'descriptionEn']) assert.ok(entry[field]?.trim());
  }
  assert.match(entries[0].descriptionEn, /new branch.*Draft PR.*never push directly to main/);
  assert.match(entries[1].descriptionEn, /owner\/repo.*comma-separated.*vancuong2703\/anti-plugin-lite/);
});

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
  for (const key of ['fastTools', 'fastToolsWrite', 'fastToolsExec', 'sessionSnapshot', 'externalAutoRetry', 'externalCustomHeaders', 'externalResponsesStream']) {
    assert.equal(by(key).group, 'Agent');
    assert.equal(by(key).kind, 'toggle');
    for (const field of ['label', 'labelEn', 'description', 'descriptionEn']) assert.ok(by(key)[field]?.trim(), `${key}.${field}`);
  }
  assert.equal(by('fastToolsWrite').dependsOn, 'fastTools');
  assert.equal(by('fastToolsExec').dependsOn, 'fastTools');
  assert.equal(by('externalAutoRetry').dependsOn, 'externalModels');
  assert.equal(by('externalCustomHeaders').dependsOn, 'externalModels');
  assert.equal(by('externalResponsesStream').dependsOn, 'externalModels');
  assert.ok(by('externalThinkingLevel').options.some(([v]) => v === 'xhigh'));
  assert.ok(by('externalThinkingLevel').optionsEn.some(([v]) => v === 'xhigh'));
  assert.deepEqual(by('contextLimit').options.map(([v, l]) => [v, l]), [[0, 'Tắt'], [256000, '256K'], [500000, '500K'], [1000000, '1M']]);
  for (const [, , desc] of by('contextLimit').options) assert.ok(typeof desc === 'string' && desc.trim().length > 0);
  assert.equal(by('contextLimit').kind, 'select');
  assert.equal(by('quotaPollSeconds').kind, 'select');
  assert.equal(by('quotaPollSeconds').dependsOn, 'sidebarQuota');
  assert.deepEqual(by('quotaPollSeconds').options.map(([v, l]) => [v, l]), [[10, '10 giây'], [20, '20 giây'], [30, '30 giây'], [60, '60 giây'], [120, '2 phút'], [300, '5 phút']]);
  for (const [, , desc] of by('quotaPollSeconds').options) assert.ok(typeof desc === 'string' && desc.trim().length > 0);
  for (const key of ['quota5hColor', 'quotaWeekColor']) {
    assert.equal(by(key).kind, 'color');
    assert.equal(by(key).dependsOn, 'sidebarQuota');
  }
  assert.equal(by('contextColor').kind, 'color');
  assert.equal(by('contextColor').dependsOn, 'composerBar');
  assert.equal(by('cacheHitBadge').kind, 'toggle');
  assert.equal(by('cacheHitBadge').dependsOn, 'composerBar');
  assert.equal(by('sidebarQuota').kind, 'toggle');
  assert.equal(by('unreadBadge').kind, 'toggle');
  assert.equal(by('externalSubagentsSidebar').kind, 'toggle');
  assert.equal(by('externalSubagentsSidebar').dependsOn, 'externalModels');
});

test('Phase 2 & 3 settings descriptions, feature registry, and EXPECTED_MOUNTED match', () => {
  const by = (k) => SETTINGS_UI.find((e) => e.key === k);
  for (const key of ['sidebarQuota', 'cacheHitBadge', 'unreadBadge', 'externalSubagentsSidebar', 'thinkingBar', 'tokenStats', 'quotaMeter', 'fullTextSearch', 'subagentInfo', 'exportMarkdown', 'externalInNativeMenu', 'externalThinkingLevel', 'branching', 'messageEdit', 'fileMenu', 'runningGroup', 'completedGroup', 'moveConversation', 'importer']) {
    assert.ok(by(key)?.description?.trim().length > 0, `${key} has non-empty description`);
  }
  assert.match(by('tokenStats').description, /biểu đồ nhiệt/i);
  assert.match(by('tokenStats').description, /cache hit/i);
  assert.doesNotMatch(by('composerBar').description, /Quota 5h/i);
  const ids = FEATURES.map((f) => f.id);
  for (const id of ['sidebar-quota', 'context-popover', 'search-enhancer', 'export-menu', 'request-config', 'branching', 'message-edit', 'file-menu', 'running-group', 'completed-group', 'external-model', 'account-tracker', 'move-conversation', 'importer', 'quota-meter', 'thinking-bar', 'external-subagents-sidebar']) {
    assert.ok(ids.includes(id), `FEATURES includes ${id}`);
  }
  for (const e of SETTINGS_UI) assert.ok(typeof e.labelEn === 'string' && e.labelEn.trim().length > 0, `${e.key} has labelEn`);
  assert.equal(ids.length, 24);
  assert.deepEqual(ids, EXPECTED_MOUNTED);
});

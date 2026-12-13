import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DEFAULTS, CONTEXT_LIMITS, QUOTA_POLL_SECONDS, DEFAULT_RING_COLOR, normalizeSettings, createSettingsStore } from '../lib/settings.mjs';
import { DOT_GIT_OWNER, DEFAULT_DOT_GIT_REPO, DOT_GIT_MAILBOX_REPO, isValidDotGitAllowedRepos, parseDotGitAllowedRepos } from '../lib/settings.mjs';

test('Dot Git repository settings validate bounds, ownership, mailbox exclusion and deduplication', () => {
  assert.equal(DOT_GIT_OWNER, 'vancuong2703');
  assert.equal(DOT_GIT_MAILBOX_REPO, DOT_GIT_OWNER + '/dot-gpt-mailbox');
  assert.equal(DEFAULTS.dotGitAllowImplement, false);
  assert.equal(DEFAULTS.dotGitAllowedRepos, DEFAULT_DOT_GIT_REPO);
  for (const raw of ['', ' \r\n ', DEFAULT_DOT_GIT_REPO, 'VANCUONG2703/Other,\nvancuong2703/repo.two']) assert.equal(isValidDotGitAllowedRepos(raw), true);
  for (const raw of [null, [], 12, 'x'.repeat(1501), 'foreign/repo', DOT_GIT_MAILBOX_REPO.toUpperCase(), 'vancuong2703/.', 'vancuong2703/..', 'vancuong2703/a b', Array(21).fill(DEFAULT_DOT_GIT_REPO).join(',')]) {
    assert.equal(isValidDotGitAllowedRepos(raw), false);
    assert.deepEqual(parseDotGitAllowedRepos(raw), [DEFAULT_DOT_GIT_REPO]);
  }
  assert.deepEqual(parseDotGitAllowedRepos(''), [DEFAULT_DOT_GIT_REPO]);
  assert.deepEqual(parseDotGitAllowedRepos('vancuong2703/Other,VANCUONG2703/OTHER'), ['vancuong2703/Other']);
  assert.equal(isValidDotGitAllowedRepos('Other/repo', 'other'), true);
  const store = createSettingsStore(tmp());
  store.set({ dotGitAllowImplement:true, dotGitAllowedRepos:'vancuong2703/Other' });
  assert.equal(store.get().dotGitAllowImplement, true);
  assert.throws(() => store.set({ dotGitAllowImplement:'yes' }), /INVALID_VALUE/);
  assert.throws(() => store.set({ dotGitAllowedRepos:DOT_GIT_MAILBOX_REPO }), /INVALID_VALUE/);
  assert.equal(normalizeSettings({ dotGitAllowedRepos:'foreign/repo' }).dotGitAllowedRepos, DEFAULT_DOT_GIT_REPO);
});

const tmpDirs = [];const mkTmp = (prefix) => { const d = fs.mkdtempSync(prefix); tmpDirs.push(d); return d; };test.after(() => { for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true }); });

const tmp = () => mkTmp(path.join(os.tmpdir(), 'agy-lite-'));

test('defaults match spec', () => {
  assert.deepEqual(normalizeSettings({}), DEFAULTS);
  assert.equal(DEFAULTS.contextLimit, 0);
  assert.equal(DEFAULTS.stageUpdates, true);
  assert.equal(DEFAULTS.fastTools, true);
  assert.equal(DEFAULTS.fastToolsWrite, false);
  assert.equal(DEFAULTS.fastToolsExec, false);
  assert.equal(DEFAULTS.sessionSnapshot, true);
  assert.equal(DEFAULTS.externalAutoRetry, true);
  assert.equal(DEFAULTS.externalCustomHeaders, true);
  assert.equal(DEFAULTS.externalResponsesStream, true);
  assert.equal(DEFAULTS.accountSwitchRecommend, true);
  assert.equal(DEFAULTS.sidebarQuota, true);
  assert.equal(DEFAULTS.cacheHitBadge, true);
  assert.equal(DEFAULTS.unreadBadge, true);
  assert.equal(DEFAULTS.completedGroup, true);
  assert.equal(DEFAULTS.dotGitEnabled, false);
  assert.equal(DEFAULTS.externalSubagentsSidebar, true);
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
  for (const key of ['fastTools', 'fastToolsWrite', 'fastToolsExec', 'sessionSnapshot', 'externalAutoRetry', 'externalCustomHeaders', 'externalResponsesStream', 'accountSwitchRecommend']) {
    assert.throws(() => store.set({ [key]: 'yes' }), { message: `INVALID_VALUE:${key}` });
    const value = !DEFAULTS[key];
    store.set({ [key]: value });
    assert.equal(store.get()[key], value);
  }
  assert.equal(store.set({ externalThinkingLevel: 'xhigh' }).externalThinkingLevel, 'xhigh');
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
  assert.throws(() => store.set({ sidebarQuota: 'yes' }), { message: 'INVALID_VALUE:sidebarQuota' });
  assert.throws(() => store.set({ cacheHitBadge: 1 }), { message: 'INVALID_VALUE:cacheHitBadge' });
  assert.throws(() => store.set({ unreadBadge: null }), { message: 'INVALID_VALUE:unreadBadge' });
  assert.throws(() => store.set({ externalSubagentsSidebar: 'no' }), { message: 'INVALID_VALUE:externalSubagentsSidebar' });
  const updated = store.set({ sidebarQuota: false, cacheHitBadge: false, unreadBadge: false, completedGroup: false, externalSubagentsSidebar: false });
  assert.equal(updated.sidebarQuota, false);
  assert.equal(updated.cacheHitBadge, false);
  assert.equal(updated.unreadBadge, false);
  assert.equal(store.get().completedGroup, false);
  assert.equal(updated.externalSubagentsSidebar, false);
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

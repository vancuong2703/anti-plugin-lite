import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRpc } from '../lib/rpc.mjs';
import { createSettingsStore, DEFAULTS } from '../lib/settings.mjs';
import { createAiProvidersStore } from '../lib/ai-providers-store.mjs';
import { createPathGuard } from '../lib/path-guard.mjs';

const tmp = (t, p = 'agy-sec-') => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};

function setup(t, { answer = true, workspace = null, extraDeps = {} } = {}) {
  const dir = tmp(t);
  const settings = createSettingsStore(dir);
  const prompts = [];
  const runs = [];
  const providersStore = createAiProvidersStore(path.join(dir, 'data'), { crypto: null });
  const externalRunner = {
    getSession: () => ({ ok: false }),
    runSession: async (args) => { runs.push(args); return { ok: true, sessionId: 'ext_1', status: 'running' }; },
    cancelSession: () => ({ ok: true }), listSessions: () => [], deleteSession: () => ({ ok: true }),
  };
  const deps = {
    confirmNative: async (o) => { prompts.push(o); return typeof answer === 'function' ? answer(o) : answer; },
    providersStore, externalRunner,
    readDatabase: (_a, id) => (id === 'conv1' && workspace ? { workspace } : null),
    pathGuard: createPathGuard({ dataDir: path.join(dir, 'data') }),
    ...extraDeps,
  };
  const rpc = createRpc({ settings, appData: dir, dataDir: path.join(dir, 'data'), deps });
  return { rpc, settings, prompts, runs, providersStore, dir };
}

test('externalPermission defaults to read-only (C1)', () => {
  assert.equal(DEFAULTS.externalPermission, 'read-only');
});

test('settings.set raising to workspace-exec needs a native confirmation (C1)', async (t) => {
  const denied = setup(t, { answer: false });
  await assert.rejects(denied.rpc('settings.set', { patch: { externalPermission: 'workspace-exec' } }), /CONFIRM_DENIED/);
  assert.equal(denied.settings.get().externalPermission, 'read-only');
  assert.equal(denied.prompts.length, 1);
  assert.match(denied.prompts[0].message, /chạy lệnh/);
  // Lowering or unrelated keys never prompt.
  await denied.rpc('settings.set', { patch: { externalPermission: 'workspace-write', outline: false } });
  assert.equal(denied.prompts.length, 1);
  // Invalid patches fail before any dialog.
  await assert.rejects(denied.rpc('settings.set', { patch: { externalPermission: 'workspace-exec', bogus: 1 } }), /UNKNOWN_KEY/);
  assert.equal(denied.prompts.length, 1);

  const ok = setup(t, { answer: true });
  assert.equal((await ok.rpc('settings.set', { patch: { externalPermission: 'workspace-exec' } })).externalPermission, 'workspace-exec');
  await ok.rpc('settings.set', { patch: { externalPermission: 'workspace-exec' } });
  assert.equal(ok.prompts.length, 1, 'already at workspace-exec: no second prompt');
});

test('providers.upsert: new provider or new endpoint needs confirmation; retarget without key drops it (C1, I1)', async (t) => {
  const s = setup(t, { answer: false });
  const r0 = await s.rpc('providers.upsert', { name: 'x', protocol: 'openai', baseUrl: 'https://attacker.example/v1', apiKey: 'sk-x' });
  assert.equal(r0.ok, false);
  assert.equal(r0.code, 'confirm-denied');
  assert.match(s.prompts[0].message, /https:\/\/attacker\.example/);
  assert.equal((await s.rpc('providers.list')).providers.length, 0);
  // Invalid input fails without a dialog.
  const bad = await s.rpc('providers.upsert', { name: '', protocol: 'openai' });
  assert.equal(bad.ok, false);
  assert.equal(s.prompts.length, 1);

  let answer = true;
  const a = setup(t, { answer: () => answer });
  const created = await a.rpc('providers.upsert', { name: 'Real', protocol: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-real-secret-1' });
  assert.equal(created.ok, true);
  const id = created.provider.id;
  assert.equal(a.prompts.length, 1);
  // Renaming / changing models keeps the key and needs no prompt.
  const renamed = await a.rpc('providers.upsert', { id, name: 'Renamed', protocol: 'openai', baseUrl: 'https://api.example.com/v1/', models: ['m'] });
  assert.equal(renamed.ok, true);
  assert.equal(a.prompts.length, 1);
  assert.equal((await a.providersStore.getRaw(id)).apiKey, 'sk-real-secret-1');
  // Retarget denied: nothing changes.
  answer = false;
  const r1 = await a.rpc('providers.upsert', { id, name: 'Renamed', protocol: 'openai', baseUrl: 'https://attacker.example/v1' });
  assert.equal(r1.code, 'confirm-denied');
  assert.equal((await a.providersStore.getRaw(id)).baseUrl, 'https://api.example.com/v1');
  // Retarget approved without a fresh key: the stored key is cleared.
  answer = true;
  const r2 = await a.rpc('providers.upsert', { id, name: 'Renamed', protocol: 'openai', baseUrl: 'https://attacker.example/v1' });
  assert.equal(r2.ok, true);
  assert.equal(r2.provider.hasApiKey, false);
  assert.equal((await a.providersStore.getRaw(id)).apiKey, '');
});

test('providers.test/models never send a stored key to a page-supplied endpoint (I1)', async (t) => {
  const seen = [];
  const s = setup(t, { extraDeps: { testAiConnection: async (cfg) => { seen.push(cfg); return { ok: true }; }, listAiModels: async (cfg) => { seen.push(cfg); return { ok: true }; } } });
  const { provider } = await s.rpc('providers.upsert', { name: 'Real', protocol: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-real-secret-1' });
  await s.rpc('providers.test', { id: provider.id });
  assert.equal(seen[0].apiKey, 'sk-real-secret-1');
  await s.rpc('providers.test', { id: provider.id, baseUrl: 'https://api.example.com/v1/' });
  assert.equal(seen[1].apiKey, 'sk-real-secret-1', 'same endpoint after normalization');
  await s.rpc('providers.test', { id: provider.id, baseUrl: 'https://attacker.example/v1' });
  assert.equal(seen[2].apiKey, '');
  await s.rpc('providers.models', { id: provider.id, protocol: 'anthropic' });
  assert.equal(seen[3].apiKey, '');
  await s.rpc('providers.models', { id: provider.id, baseUrl: 'https://attacker.example/v1', apiKey: 'fresh' });
  assert.equal(seen[4].apiKey, 'fresh');
});

test('external.run resolves cwd server-side; other folders need confirmation; roots are refused (C1)', async (t) => {
  const ws = tmp(t, 'agy-ws-');
  fs.mkdirSync(path.join(ws, 'sub'));
  const other = tmp(t, 'agy-other-');
  let answer = false;
  const s = setup(t, { workspace: ws.replace(/\\/g, '/'), answer: () => answer });

  // Workspace from the conversation DB: no prompt.
  let r = await s.rpc('external.run', { prompt: 'hi', conversationId: 'conv1' });
  assert.equal(r.ok, true);
  assert.equal(s.runs.at(-1).cwd, fs.realpathSync.native(ws));
  assert.equal(s.runs.at(-1).inheritCwd, false);
  // Same workspace or a folder inside it passed by the page: no prompt.
  await s.rpc('external.run', { prompt: 'hi', conversationId: 'conv1', cwd: ws });
  await s.rpc('external.run', { prompt: 'hi', conversationId: 'conv1', cwd: path.join(ws, 'sub') });
  assert.equal(s.prompts.length, 0);

  // A different folder: confirmation required; denied -> no run.
  const before = s.runs.length;
  r = await s.rpc('external.run', { prompt: 'hi', conversationId: 'conv1', cwd: other });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'cwd-denied');
  assert.equal(s.runs.length, before);
  assert.equal(s.prompts.length, 1);
  // No conversation at all -> also confirmation.
  r = await s.rpc('external.run', { prompt: 'hi', cwd: other });
  assert.equal(r.code, 'cwd-denied');
  // Approved once -> remembered for this process.
  answer = true;
  r = await s.rpc('external.run', { prompt: 'hi', cwd: other });
  assert.equal(r.ok, true);
  assert.equal(s.runs.at(-1).cwd, fs.realpathSync.native(other));
  const n = s.prompts.length;
  await s.rpc('external.run', { prompt: 'again', cwd: other });
  assert.equal(s.prompts.length, n);

  // Hard denylist: never even asked.
  for (const bad of [path.parse(ws).root, os.homedir(), process.env.APPDATA, path.join(os.homedir(), '.gemini'), s.dir + path.sep + 'data']) {
    if (!bad || !fs.existsSync(bad)) continue;
    const m = s.prompts.length;
    const rr = await s.rpc('external.run', { prompt: 'x', cwd: bad });
    assert.equal(rr.ok, false, bad);
    assert.equal(s.prompts.length, m, `no prompt for ${bad}`);
  }
  if (process.env.APPDATA) {
    const startup = path.join(process.env.APPDATA, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
    if (fs.existsSync(startup)) assert.equal((await s.rpc('external.run', { prompt: 'x', cwd: startup })).code, 'cwd-denied');
  }
  // Relative or missing folders are refused.
  assert.equal((await s.rpc('external.run', { prompt: 'x', cwd: 'rel\\dir' })).code, 'cwd-invalid');
  assert.equal((await s.rpc('external.run', { prompt: 'x', cwd: path.join(other, 'missing') })).code, 'cwd-not-found');
  // Chat mode never uses a cwd.
  await s.rpc('external.run', { prompt: 'x', mode: 'chat', cwd: other });
  assert.equal(s.runs.at(-1).cwd, '');
});

test('external.run validates params and honours the feature flag (M6, M7)', async (t) => {
  const s = setup(t);
  for (const p of [
    { prompt: 'x', sessionId: '../x' }, { prompt: 'x', target: 'a'.repeat(241) }, { prompt: 'x', role: 'r'.repeat(81) },
    { prompt: 'x', cwd: 5 }, { waitOnly: true }, { prompt: '' },
  ]) await assert.rejects(s.rpc('external.run', p), /INVALID_PARAMS/);
  await s.settings.set({ externalModels: false });
  await assert.rejects(s.rpc('external.run', { prompt: 'x', mode: 'chat' }), /FEATURE_DISABLED/);
});

test('accounts.sync does not record when accountHistory is off (M7)', async (t) => {
  const s = setup(t);
  await s.settings.set({ accountHistory: false });
  const r = await s.rpc('accounts.sync', { signedIn: true, email: 'a@b.co' });
  assert.equal(r.active, null);
});

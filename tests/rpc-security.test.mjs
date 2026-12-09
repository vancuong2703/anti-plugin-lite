import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRpc } from '../lib/rpc.mjs';
import { createSettingsStore, DEFAULTS } from '../lib/settings.mjs';
import { createAiProvidersStore } from '../lib/ai-providers-store.mjs';
import { createPathGuard } from '../lib/path-guard.mjs';
import { pathToFileURL } from 'node:url';

const tmp = (t, p = 'agy-sec-') => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};

function setup(t, { answer = true, workspace = null, knownWorkspaces = [], extraDeps = {} } = {}) {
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
    readWorkspace: (_a, id) => (id === 'conv1' && workspace ? workspace : null),
    listWorkspaces: () => knownWorkspaces,
    pathGuard: createPathGuard({ dataDir: path.join(dir, 'data') }),
    // These tests re-ask after a No; an advancing clock keeps the N2 cooldown/cap out of the way.
    now: (() => { let c = Date.now(); return () => (c += 61_000); })(),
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
  // Staying at read-only or changing unrelated keys never prompts.
  await denied.rpc('settings.set', { patch: { externalPermission: 'read-only', outline: false } });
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

test('file RPCs act only inside known workspaces; other paths need confirmation; plugin data is refused (I8)', async (t) => {
  const ws = tmp(t, 'agy-ws-');
  const outside = tmp(t, 'agy-docs-');
  fs.writeFileSync(path.join(ws, 'a.md'), '# hi');
  fs.writeFileSync(path.join(outside, 'secret.pdf'), 'x');
  const calls = [];
  let answer = false;
  const s = setup(t, {
    knownWorkspaces: [ws.replaceAll(path.sep, '/'), os.homedir()],
    answer: () => answer,
    extraDeps: {
      readLocalFileForAttach: (uri) => { calls.push(['attach', uri]); return { ok: true }; },
      revealInExplorer: (uri) => { calls.push(['reveal', uri]); return { ok: true }; },
      openFileWithApp: (uri) => { calls.push(['open', uri]); return { ok: true }; },
    },
  });
  const inWs = pathToFileURL(path.join(ws, 'a.md')).href;
  const out = pathToFileURL(path.join(outside, 'secret.pdf')).href;

  assert.deepEqual(await s.rpc('file.attach', { uri: inWs }), { ok: true });
  assert.deepEqual(await s.rpc('file.openWith', { uri: inWs, appId: 'vscode' }), { ok: true });
  assert.deepEqual(await s.rpc('file.reveal', { uri: inWs }), { ok: true });
  assert.equal(s.prompts.length, 0);

  // Outside every workspace (the home-dir "workspace" is too broad to count): ask, and refuse on No.
  await assert.rejects(s.rpc('file.attach', { uri: out }), /PATH_NOT_ALLOWED/);
  assert.equal(s.prompts.length, 1);
  assert.match(s.prompts[0].message, /đính kèm/);
  assert.equal(calls.length, 3);
  answer = true;
  await s.rpc('file.attach', { uri: out });
  await s.rpc('file.attach', { uri: out });
  assert.equal(s.prompts.length, 2, 'approved path is remembered');
  assert.equal(calls.length, 5);

  // Plugin data is refused outright.
  const keys = pathToFileURL(path.join(s.dir, 'data', 'ai-providers.json')).href;
  const before = s.prompts.length;
  await assert.rejects(s.rpc('file.attach', { uri: keys }), /PATH_DENIED/);
  await assert.rejects(s.rpc('file.openWith', { uri: keys, appId: 'vscode' }), /PATH_DENIED/);
  assert.equal(s.prompts.length, before);

  // Antigravity's brain folder is allowed.
  fs.mkdirSync(path.join(s.dir, 'brain', 'c1'), { recursive: true });
  fs.writeFileSync(path.join(s.dir, 'brain', 'c1', 'task.md'), 'x');
  await s.rpc('file.reveal', { uri: pathToFileURL(path.join(s.dir, 'brain', 'c1', 'task.md')).href });
  assert.equal(s.prompts.length, before);
});

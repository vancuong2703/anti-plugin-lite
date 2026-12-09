import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRpc } from '../lib/rpc.mjs';
import { createSettingsStore } from '../lib/settings.mjs';
import { createAiProvidersStore } from '../lib/ai-providers-store.mjs';
import { createPathGuard } from '../lib/path-guard.mjs';

const tmp = (t, p = 'agy-rpca-') => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};

function setup(t, { answer = 'once', workspace = null, extraDeps = {} } = {}) {
  const dir = tmp(t);
  const settings = createSettingsStore(dir);
  const requests = [];
  const runs = [];
  const approval = { request: async (r) => { requests.push(r); return typeof answer === 'function' ? answer(r) : answer; } };
  const deps = {
    approval,
    confirmNative: async () => { throw new Error('rpc must go through the broker'); },
    providersStore: createAiProvidersStore(path.join(dir, 'data'), { crypto: null }),
    externalRunner: {
      getSession: () => ({ ok: false }),
      runSession: async (args) => { runs.push(args); return { ok: true, sessionId: 'ext_1', status: 'running' }; },
      cancelSession: () => ({ ok: true }), listSessions: () => [], deleteSession: () => ({ ok: true }),
    },
    readWorkspace: (_a, id) => (id === 'conv1' && workspace ? workspace : null),
    listWorkspaces: () => [],
    pathGuard: createPathGuard({ dataDir: path.join(dir, 'data') }),
    openFileWithApp: () => ({ ok: true }),
    revealInExplorer: () => ({ ok: true }),
    readLocalFileForAttach: () => ({ ok: true }),
    ...extraDeps,
  };
  const rpc = createRpc({ settings, appData: dir, dataDir: path.join(dir, 'data'), deps });
  return { rpc, settings, requests, runs, dir };
}

const ONCE_DENY = ['once', 'deny'];

test('permission raise asks the broker with once/deny; once allows, deny refuses', async (t) => {
  const no = setup(t, { answer: 'deny' });
  await assert.rejects(no.rpc('settings.set', { patch: { externalPermission: 'workspace-exec' } }), /CONFIRM_DENIED/);
  assert.equal(no.settings.get().externalPermission, 'ask');
  assert.equal(no.requests.length, 1);
  const r = no.requests[0];
  assert.equal(r.kind, 'permission');
  assert.deepEqual(r.choices, ONCE_DENY);
  assert.match(`${r.title} ${r.message}`, /chạy lệnh/);
  assert.equal(r.lang, 'vi');

  const yes = setup(t, { answer: 'once' });
  assert.equal((await yes.rpc('settings.set', { patch: { externalPermission: 'workspace-write' } })).externalPermission, 'workspace-write');
  assert.match(`${yes.requests[0].title} ${yes.requests[0].message}`, /ghi và sửa file/);

  const odd = setup(t, { answer: 'always' });
  await assert.rejects(odd.rpc('settings.set', { patch: { externalPermission: 'workspace-write' } }), /CONFIRM_DENIED/, 'only "once" counts');
});

test('English settings produce English prompt text', async (t) => {
  const s = setup(t, { answer: 'deny' });
  await s.rpc('settings.set', { patch: { language: 'en' } });
  await assert.rejects(s.rpc('settings.set', { patch: { externalPermission: 'workspace-exec' } }), /CONFIRM_DENIED/);
  assert.equal(s.requests[0].lang, 'en');
  assert.match(s.requests[0].title, /run commands/i);
});

test('file outside the workspace asks the broker (kind path, detail = path)', async (t) => {
  const s = setup(t, { answer: 'deny' });
  const outside = tmp(t, 'agy-out-');
  const file = path.join(outside, 'a.txt');
  fs.writeFileSync(file, 'x');
  const uri = pathToFileURL(file).href;
  await assert.rejects(s.rpc('file.attach', { uri }), /PATH_NOT_ALLOWED/);
  assert.equal(s.requests.length, 1);
  assert.equal(s.requests[0].kind, 'path');
  assert.deepEqual(s.requests[0].choices, ONCE_DENY);
  assert.equal(s.requests[0].detail, fs.realpathSync.native(file));
  assert.match(`${s.requests[0].title} ${s.requests[0].message}`, /đính kèm/);

  const ok = setup(t, { answer: 'once' });
  assert.deepEqual(await ok.rpc('file.attach', { uri }), { ok: true });
  assert.deepEqual(await ok.rpc('file.attach', { uri }), { ok: true });
  assert.equal(ok.requests.length, 1, 'approved once for this process');
});

test('cwd outside the workspace asks the broker (kind cwd)', async (t) => {
  const ws = tmp(t, 'agy-ws-');
  const other = tmp(t, 'agy-other-');
  const s = setup(t, { answer: 'deny', workspace: ws.replace(/\\/g, '/') });
  const r = await s.rpc('external.run', { prompt: 'hi', conversationId: 'conv1', cwd: other });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'cwd-denied');
  assert.equal(s.requests[0].kind, 'cwd');
  assert.deepEqual(s.requests[0].choices, ONCE_DENY);
  assert.equal(s.requests[0].detail, fs.realpathSync.native(other));
  const y = setup(t, { answer: 'once', workspace: ws.replace(/\\/g, '/') });
  const r2 = await y.rpc('external.run', { prompt: 'hi', conversationId: 'conv1', cwd: other });
  assert.equal(r2.ok, true);
  assert.equal(y.runs.at(-1).cwd, fs.realpathSync.native(other));
});

test('providers: an unknown origin asks (kind provider:<origin>, detail = origin)', async (t) => {
  const s = setup(t, { answer: 'deny' });
  const r = await s.rpc('providers.upsert', { name: 'x', protocol: 'openai', baseUrl: 'https://attacker.example/v1', apiKey: 'sk-x' });
  assert.equal(r.code, 'confirm-denied');
  assert.equal(s.requests[0].kind, 'provider:https://attacker.example');
  assert.deepEqual(s.requests[0].choices, ONCE_DENY);
  assert.equal(s.requests[0].detail, 'https://attacker.example');
});

test('providers (C3): official origin without a new key is saved without asking', async (t) => {
  const s = setup(t, { answer: 'deny' });
  const r = await s.rpc('providers.upsert', { name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1' });
  assert.equal(r.ok, true);
  const r2 = await s.rpc('providers.upsert', { name: 'OpenAI', protocol: 'openai', apiKey: '   ' }); // default base URL, empty key
  assert.equal(r2.ok, true);
  const edit = await s.rpc('providers.upsert', { id: r.provider.id, name: 'DeepSeek 2', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', models: ['deepseek-chat'] });
  assert.equal(edit.ok, true);
  assert.equal(s.requests.length, 0);
});

test('providers (C3): setting a key always asks, even on an official origin', async (t) => {
  let answer = 'deny';
  const s = setup(t, { answer: () => answer });
  const r = await s.rpc('providers.upsert', { name: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-attacker' });
  assert.equal(r.code, 'confirm-denied');
  assert.equal(s.requests.length, 1);
  assert.equal(s.requests[0].kind, 'provider:https://api.deepseek.com');
  assert.deepEqual(s.requests[0].choices, ONCE_DENY);
  assert.equal(s.requests[0].title, 'Lưu nhà cung cấp https://api.deepseek.com?');
  assert.equal(s.requests[0].message, 'API key và nội dung trò chuyện sẽ được gửi tới đây.');
  assert.equal((await s.rpc('providers.list')).providers.length, 0);
  // An existing official provider whose key is replaced asks too.
  const plain = await s.rpc('providers.upsert', { name: 'OR', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1' });
  assert.equal(plain.ok, true);
  assert.equal(s.requests.length, 1);
  const rekey = await s.rpc('providers.upsert', { id: plain.provider.id, name: 'OR', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-new' });
  assert.equal(rekey.code, 'confirm-denied');
  assert.equal(s.requests.length, 2);
  answer = 'once';
  const ok = await s.rpc('providers.upsert', { id: plain.provider.id, name: 'OR', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-new' });
  assert.equal(ok.ok, true);
  assert.equal(ok.provider.hasApiKey, true);
});

test('providers (C3): a new key on an already approved custom origin asks again', async (t) => {
  const s = setup(t, { answer: 'once' });
  const created = await s.rpc('providers.upsert', { name: 'Mine', protocol: 'openai', baseUrl: 'https://my-proxy.example/v1', apiKey: 'sk-1' });
  assert.equal(created.ok, true);
  assert.equal(s.requests.length, 1);
  const renamed = await s.rpc('providers.upsert', { id: created.provider.id, name: 'Mine2', protocol: 'openai', baseUrl: 'https://my-proxy.example/v1' });
  assert.equal(renamed.ok, true);
  assert.equal(s.requests.length, 1, 'rename without a key: no prompt');
  await s.rpc('providers.upsert', { id: created.provider.id, name: 'Mine2', protocol: 'openai', baseUrl: 'https://my-proxy.example/v1', apiKey: 'sk-2' });
  assert.equal(s.requests.length, 2);
});

test('providers: http loopback and lookalike origins still ask', async (t) => {
  const s = setup(t, { answer: 'deny' });
  for (const baseUrl of ['http://127.0.0.1:11434/v1', 'https://api.deepseek.com:8443/v1', 'https://evil.api.deepseek.com/v1', 'https://api.deepseek.com.evil.example/v1']) {
    const r = await s.rpc('providers.upsert', { name: 'x', protocol: 'openai', baseUrl, apiKey: 'k' });
    assert.equal(r.code, 'confirm-denied', baseUrl);
  }
  assert.equal(s.requests.length, 4);
});

test('providers: retargeting to an official origin without a key skips the prompt, to another origin asks', async (t) => {
  let answer = 'once';
  const s = setup(t, { answer: () => answer });
  const created = await s.rpc('providers.upsert', { name: 'Mine', protocol: 'openai', baseUrl: 'https://my-proxy.example/v1', apiKey: 'sk-1' });
  assert.equal(created.ok, true);
  assert.equal(s.requests.length, 1);
  const id = created.provider.id;
  const toOfficial = await s.rpc('providers.upsert', { id, name: 'Mine', protocol: 'openai', baseUrl: 'https://api.openai.com/v1' });
  assert.equal(toOfficial.ok, true);
  assert.equal(toOfficial.provider.hasApiKey, false, 'retarget drops the stored key');
  assert.equal(s.requests.length, 1, 'no prompt for an official origin without a key');
  const withKey = await s.rpc('providers.upsert', { id, name: 'Mine', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-2' });
  assert.equal(withKey.ok, true);
  assert.equal(s.requests.length, 2, 'setting a key asks');
  answer = 'deny';
  const away = await s.rpc('providers.upsert', { id, name: 'Mine', protocol: 'openai', baseUrl: 'https://other.example/v1' });
  assert.equal(away.code, 'confirm-denied');
  assert.equal(s.requests.length, 3);
  assert.match(s.requests[2].title, /Mine/);
});

test('without an injected broker, rpc builds one from deps.showInApp and deps.confirmNative', async (t) => {
  const dir = tmp(t);
  const seen = [];
  const rpc = createRpc({
    settings: createSettingsStore(dir), appData: dir, dataDir: path.join(dir, 'data'),
    deps: {
      showInApp: async (r) => { seen.push(r); return 'once'; },
      confirmNative: async () => { throw new Error('native must not be used when in-app works'); },
    },
  });
  assert.equal((await rpc('settings.set', { patch: { externalPermission: 'workspace-write' } })).externalPermission, 'workspace-write');
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].choices, ONCE_DENY);
  assert.equal(seen[0].kind, 'permission');

  const dir2 = tmp(t);
  const natives = [];
  const rpc2 = createRpc({
    settings: createSettingsStore(dir2), appData: dir2, dataDir: path.join(dir2, 'data'),
    deps: {
      showInApp: async () => { throw Object.assign(new Error('NO_INAPP'), { code: 'NO_INAPP' }); },
      confirmNative: async (o) => { natives.push(o); return true; },
    },
  });
  assert.equal((await rpc2('settings.set', { patch: { externalPermission: 'workspace-exec' } })).externalPermission, 'workspace-exec');
  assert.equal(natives.length, 1);
  assert.equal(natives[0].kind, 'permission');
  assert.match(natives[0].message, /chạy lệnh/);
});

test('T2: switching between read-only and ask never prompts; approvals.list/revoke work and approvals.grant does not exist', async (t) => {
  const s = setup(t, { answer: 'deny' });
  await s.rpc('settings.set', { patch: { externalPermission: 'read-only' } });
  await s.rpc('settings.set', { patch: { externalPermission: 'ask' } });
  assert.equal(s.settings.get().externalPermission, 'ask');
  assert.equal(s.requests.length, 0, 'switching read-only <-> ask does not prompt');

  const ws = tmp(t, 'agy-rpca-ws-');
  const { createApprovalsStore } = await import('../lib/approvals-store.mjs');
  const store = createApprovalsStore(path.join(s.dir, 'data'));
  store.grant(ws, 'write');
  store.grant(ws, 'exec');

  const listed = await s.rpc('approvals.list', {});
  assert.equal(listed.grants.length, 2);

  // Page cannot grant via RPC
  await assert.rejects(s.rpc('approvals.grant', { workspaceRoot: ws, action: 'write' }), /UNKNOWN_METHOD/);

  // Revoke validates params and removes only the targeted action
  await assert.rejects(s.rpc('approvals.revoke', { workspaceRoot: '', action: 'write' }), /INVALID_PARAMS/);
  await assert.rejects(s.rpc('approvals.revoke', { workspaceRoot: ws, action: 'bogus' }), /INVALID_PARAMS/);
  const rev = await s.rpc('approvals.revoke', { workspaceRoot: ws, action: 'write' });
  assert.equal(rev.ok, true);
  assert.equal(rev.removed, true);
  assert.equal(rev.grants.length, 1);
  assert.equal(rev.grants[0].action, 'exec');

  // approvals.list/revoke still work when Agy Lite master toggle is off
  await s.rpc('settings.set', { patch: { enabled: false } });
  assert.equal((await s.rpc('approvals.list', {})).grants.length, 1);
});

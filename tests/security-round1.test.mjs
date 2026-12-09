import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRpc } from '../lib/rpc.mjs';
import { createSettingsStore } from '../lib/settings.mjs';
import { createAiProvidersStore } from '../lib/ai-providers-store.mjs';

const tmp = (t, p = 'agy-r1-') => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), p));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
};

function setup(t, answer) {
  const dir = tmp(t);
  const settings = createSettingsStore(dir);
  const prompts = [];
  const rpc = createRpc({
    settings, appData: dir, dataDir: path.join(dir, 'data'),
    deps: {
      confirmNative: async (o) => { prompts.push(o); return typeof answer === 'function' ? answer(o) : answer; },
      providersStore: createAiProvidersStore(path.join(dir, 'data'), { crypto: null }),
      externalRunner: { getSession: () => ({ ok: false }), runSession: async () => ({ ok: true }) },
    },
  });
  return { rpc, settings, prompts, dir };
}

test('N1: raising the ceiling to workspace-write needs a native confirmation and records it', async (t) => {
  const no = setup(t, false);
  await assert.rejects(no.rpc('settings.set', { patch: { externalPermission: 'workspace-write' } }), /CONFIRM_DENIED/);
  assert.equal(no.settings.get().externalPermission, 'ask');
  assert.equal(no.prompts.length, 1);
  assert.match(no.prompts[0].message, /ghi và sửa file/);

  const yes = setup(t, true);
  const before = Date.now();
  const r = await yes.rpc('settings.set', { patch: { externalPermission: 'workspace-write' } });
  assert.equal(r.externalPermission, 'workspace-write');
  assert.ok(Date.parse(yes.settings.confirmedAt()) >= before - 1000);
  assert.equal(r.externalPermissionConfirmedAt, undefined, 'marker is not exposed to the page');
  // Survives a reload (marker present), and write -> exec is another raise.
  assert.equal(createSettingsStore(yes.dir).get().externalPermission, 'workspace-write');
  await yes.rpc('settings.set', { patch: { externalPermission: 'workspace-exec' } });
  assert.equal(yes.prompts.length, 2);
  // Lowering never asks.
  await yes.rpc('settings.set', { patch: { externalPermission: 'read-only' } });
  assert.equal(yes.prompts.length, 2);
});

test('N1: a page-supplied confirmation marker is stripped', async (t) => {
  const s = setup(t, false);
  const r = await s.rpc('settings.set', { patch: { externalPermissionConfirmedAt: '2026-01-01T00:00:00.000Z', outline: false } });
  assert.equal(s.settings.confirmedAt(), '');
  await assert.rejects(s.rpc('settings.set', { patch: { externalPermissionConfirmedAt: '2026-01-01T00:00:00.000Z', externalPermission: 'workspace-write' } }), /CONFIRM_DENIED/);
  // Directly on the store without `trusted`, the marker is dropped too, so the raise does not stick.
  const store = createSettingsStore(tmp(t));
  store.set({ externalPermission: 'workspace-exec', externalPermissionConfirmedAt: '2026-01-01T00:00:00.000Z' });
  assert.equal(store.get().externalPermission, 'read-only');
});

test('N1: an unconfirmed stored ceiling is downgraded to read-only once and saved', (t) => {
  const dir = tmp(t);
  const file = path.join(dir, 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ outline: false, externalPermission: 'workspace-write' }));
  const s = createSettingsStore(dir).get();
  assert.equal(s.externalPermission, 'read-only');
  assert.equal(s.outline, false);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8')).externalPermission, 'read-only');

  const dir2 = tmp(t);
  fs.writeFileSync(path.join(dir2, 'settings.json'), JSON.stringify({ externalPermission: 'workspace-exec', externalPermissionConfirmedAt: '2026-12-01T10:00:00.000Z' }));
  assert.equal(createSettingsStore(dir2).get().externalPermission, 'workspace-exec');

  // T2: stored 'ask' without a marker stays 'ask' (each action prompts individually), and lowering clears the marker.
  const dir3 = tmp(t);
  fs.writeFileSync(path.join(dir3, 'settings.json'), JSON.stringify({ externalPermission: 'ask' }));
  assert.equal(createSettingsStore(dir3).get().externalPermission, 'ask');
  const s2 = createSettingsStore(dir2);
  s2.set({ externalPermission: 'ask' });
  assert.equal(s2.confirmedAt(), '', 'lowering to ask clears old auto-allow confirmation marker');
});

test('M3: a corrupt settings.json is kept aside and writes keep a .bak', (t) => {
  const dir = tmp(t);
  fs.writeFileSync(path.join(dir, 'settings.json'), '{bad');
  const store = createSettingsStore(dir);
  assert.equal(store.get().enabled, true);
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('settings.json.corrupt-')).length, 1);
  store.set({ outline: false });
  store.set({ compact: false });
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'settings.json.bak'), 'utf8')).outline, false);
});

test('N1: write_file/edit_file refuse git/editor/package-manager config paths (PATH_PROTECTED)', async (t) => {
  const { createExternalRunner, isProtectedWritePath } = await import('../lib/external-runner.mjs');
  const ws = tmp(t, 'agy-r1-ws-');
  fs.mkdirSync(path.join(ws, '.git', 'hooks'), { recursive: true });
  fs.writeFileSync(path.join(ws, '.git', 'config'), '[core]');
  fs.writeFileSync(path.join(ws, 'ok.txt'), 'a');
  const dataDir = tmp(t, 'agy-r1-data-');
  const providersStore = createAiProvidersStore(dataDir, { crypto: null });
  const { provider } = await providersStore.upsert({ name: 'L', protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', models: ['m'] });
  const writes = [
    ['write_file', { path: '.git/config', content: '[core]\n\tfsmonitor = calc' }],
    ['write_file', { path: '.git/hooks/pre-commit', content: 'calc' }],
    ['write_file', { path: '.Git/hooks/post-checkout', content: 'calc' }],
    ['write_file', { path: '.vscode/tasks.json', content: '{}' }],
    ['write_file', { path: 'sub/.idea/workspace.xml', content: 'x' }],
    ['write_file', { path: '.husky/pre-push', content: 'x' }],
    ['write_file', { path: '.gitattributes', content: '* filter=evil' }],
    ['write_file', { path: 'pkg/.npmrc', content: 'x' }],
    ['write_file', { path: '.envrc', content: 'x' }],
    ['write_file', { path: '.mcp.json', content: '{}' }],
    ['write_file', { path: '.gemini/settings.json', content: '{}' }],
    ['write_file', { path: '.agent/rules.md', content: 'x' }],
    ['write_file', { path: 'proj.code-workspace', content: '{}' }],
    ['edit_file', { path: '.git/config', target: '[core]', replacement: '[core]\n\tsshCommand = calc' }],
    ['write_file', { path: 'ok.txt', content: 'b' }],
  ];
  let i = 0;
  const outputs = [];
  const chatFn = async (_p, { messages }) => {
    if (i > 0) outputs.push(messages.at(-1).content);
    const w = writes[i++];
    return w ? { text: '', toolCalls: [{ id: `c${i}`, name: w[0], arguments: w[1] }], usage: {} } : { text: 'done', toolCalls: [], usage: {} };
  };
  const runner = createExternalRunner({
    dataDir, providersStore, chatFn, saveDebounceMs: 10,
    settingsStore: { get: () => ({ externalDefaultModel: `${provider.id}::m`, externalPermission: 'workspace-write' }) },
  });
  const r = await runner.runSession({ prompt: 'go', cwd: ws, permission: 'workspace-write', maxSteps: 20 });
  assert.equal(r.status, 'completed');
  for (let k = 0; k < writes.length - 1; k++) assert.match(outputs[k], /PATH_PROTECTED/, JSON.stringify(writes[k]));
  assert.match(outputs.at(-1), /^Wrote ok\.txt/);
  assert.equal(fs.readFileSync(path.join(ws, '.git', 'config'), 'utf8'), '[core]');
  assert.equal(fs.existsSync(path.join(ws, '.vscode')), false);
  assert.equal(isProtectedWritePath('C:/w/src/a.js'), false);
  assert.equal(isProtectedWritePath('C:/w/.github/workflows/x.yml'), false);
  assert.equal(isProtectedWritePath('C:/w/.git'), true);
  assert.equal(isProtectedWritePath('C:/w/.GIT. /config'), true);
  await runner.flush();
});

test('N-m9: device names and trailing dots/spaces are refused in tool paths', async (t) => {
  const { resolveInsideCwd } = await import('../lib/external-runner.mjs');
  const ws = tmp(t, 'agy-r1-ws-');
  for (const bad of ['NUL', 'con.txt', 'sub/AUX', 'COM1', 'lpt9.log', 'sub./x', 'dir /a.txt', 'a.txt.']) {
    assert.throws(() => resolveInsideCwd(ws, bad), /không hợp lệ/, bad);
  }
  for (const ok of ['console.log', 'null.js', 'src/a.txt', './b.md', 'sub/../c.txt', 'com.example/x']) {
    assert.ok(resolveInsideCwd(ws, ok), ok);
  }
});

test('N-m3: parallel runs cannot slip past the busy check or the running cap', async (t) => {
  const { createExternalRunner } = await import('../lib/external-runner.mjs');
  const dataDir = tmp(t, 'agy-r1-data-');
  const providersStore = createAiProvidersStore(dataDir, { crypto: null });
  const { provider } = await providersStore.upsert({ name: 'L', protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', models: ['m'] });
  let release;
  const gate = new Promise((r) => { release = r; });
  let gated = false;
  const chatFn = async () => { if (gated) await gate; return { text: 'ok', toolCalls: [], usage: {} }; };
  const runner = createExternalRunner({
    dataDir, providersStore, chatFn, saveDebounceMs: 10,
    settingsStore: { get: () => ({ externalDefaultModel: `${provider.id}::m` }) },
  });
  const first = await runner.runSession({ prompt: 'a', mode: 'chat' });
  gated = true;
  const same = await Promise.all([1, 2, 3].map(() => runner.runSession({ sessionId: first.sessionId, prompt: 'b', mode: 'chat', waitMs: 0 })));
  assert.equal(same.filter((r) => r.ok).length, 1);
  assert.equal(same.filter((r) => r.code === 'session-busy').length, 2);
  const fresh = await Promise.all([1, 2, 3, 4, 5].map((i) => runner.runSession({ prompt: `n${i}`, mode: 'chat', waitMs: 0 })));
  assert.equal(fresh.filter((r) => r.ok).length, 3, '4 running at most (1 already running)');
  assert.ok(fresh.filter((r) => !r.ok).every((r) => r.code === 'too-many-running'));
  release();
  await runner.runSession({ sessionId: first.sessionId, waitOnly: true, waitMs: 5000 });
  await runner.flush();
});

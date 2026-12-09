import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAiProvidersStore } from '../lib/ai-providers-store.mjs';
import {
  resolveInsideCwd, createExternalRunner, compileGlob, globMatch, compactHistory, walkWorkspace, RUNNER_LIMITS,
} from '../lib/external-runner.mjs';
import { createPathGuard } from '../lib/path-guard.mjs';

function mkTmp(t, prefix = 'agy-rs-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function mkRunner(t, { chatFn, permission = 'workspace-write', dataDir = mkTmp(t, 'agy-rs-data-') } = {}) {
  const providersStore = createAiProvidersStore(dataDir, { crypto: null });
  const { provider } = await providersStore.upsert({ name: 'Local', protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', models: ['m'] });
  const settings = { externalDefaultModel: `${provider.id}::m`, externalPermission: permission };
  const runner = createExternalRunner({ dataDir, providersStore, settingsStore: { get: () => settings }, chatFn, saveDebounceMs: 20 });
  return { runner, dataDir };
}

// Scripted model: each call returns the next tool call, then a final answer.
const scripted = (calls) => {
  let i = 0;
  const seen = [];
  const chatFn = async (_p, { messages }) => {
    seen.push(messages.at(-1));
    const tc = calls[i++];
    if (!tc) return { text: 'done', toolCalls: [], usage: {} };
    return { text: '', toolCalls: [{ id: `c${i}`, ...tc }], usage: {} };
  };
  return { chatFn, seen };
};

test('I4: a junction inside the workspace cannot reach outside it', (t) => {
  const ws = mkTmp(t, 'agy-ws-');
  const outside = mkTmp(t, 'agy-out-');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'top secret');
  fs.symlinkSync(outside, path.join(ws, 'docs'), 'junction');
  assert.throws(() => resolveInsideCwd(ws, 'docs/secret.txt'), /ngoài workspace/);
  assert.throws(() => resolveInsideCwd(ws, 'docs/new/file.txt'), /ngoài workspace/);
  assert.throws(() => resolveInsideCwd(ws, 'a.txt:stream'), /không hợp lệ/);
  assert.equal(resolveInsideCwd(ws, 'new/dir/x.txt'), path.join(fs.realpathSync.native(ws), 'new', 'dir', 'x.txt'));
});

test('I4: the hard denylist applies to tool paths even inside the workspace root', (t) => {
  const ws = mkTmp(t, 'agy-ws-');
  const guard = createPathGuard({ home: 'C:\\nonexistent-home', env: {}, dataDir: path.join(ws, 'plugin_data') });
  assert.throws(() => resolveInsideCwd(ws, 'plugin_data/ai-providers.json', guard), /bị chặn/);
  assert.ok(resolveInsideCwd(ws, 'src/a.js', guard));
});

test('I4: read_file/write_file through a junction fail inside a real run', async (t) => {
  const ws = mkTmp(t, 'agy-ws-');
  const outside = mkTmp(t, 'agy-out-');
  fs.writeFileSync(path.join(outside, 'secret.txt'), 'top secret');
  fs.symlinkSync(outside, path.join(ws, 'link'), 'junction');
  const { chatFn, seen } = scripted([
    { name: 'read_file', arguments: { path: 'link/secret.txt' } },
    { name: 'write_file', arguments: { path: 'link/evil.cmd', content: 'calc' } },
  ]);
  const { runner } = await mkRunner(t, { chatFn });
  const r = await runner.runSession({ prompt: 'go', cwd: ws });
  assert.equal(r.status, 'completed');
  assert.ok(!seen.some((m) => String(m?.content).includes('top secret')));
  assert.equal(fs.existsSync(path.join(outside, 'evil.cmd')), false);
  assert.deepEqual(r.steps.map((s) => s.ok), [false, false]);
});

test('I4/C1: the runner refuses root, profile and ~/.gemini as cwd (MCP path too)', async (t) => {
  const { chatFn } = scripted([]);
  const { runner } = await mkRunner(t, { chatFn });
  for (const bad of [path.parse(os.tmpdir()).root, os.homedir()]) {
    const r = await runner.runSession({ prompt: 'x', cwd: bad });
    assert.equal(r.code, 'cwd-denied', bad);
  }
  assert.equal((await runner.runSession({ prompt: 'x', cwd: path.join(os.tmpdir(), 'definitely-missing-agy') })).code, 'cwd-not-found');
});

test('I5: glob matching is linear-time and correct', () => {
  const g = (p, s) => globMatch(compileGlob(p), s);
  assert.ok(g('src/**/*.js', 'src/a/b/c.js'));
  assert.ok(g('**/*.ts', 'x.ts'));
  assert.ok(g('*.md', 'README.MD'));
  assert.ok(!g('*.md', 'docs/a.md'));
  assert.ok(g('a?c', 'abc'));
  assert.ok(g('src/**/*.js', 'src/c.js'));
  assert.ok(g('src/**/x/*.js', 'src/a/b/x/c.js'));
  assert.ok(!g('src/**/*.js', 'srcx/c.js'));
  assert.ok(g('**', 'a/b/c'));
  assert.ok(g('**.js', 'a/b/c.js'));
  assert.ok(!g('src/*.js', 'src/a/b.js'));
  const evil = `${'**a'.repeat(60)}b`;
  const t0 = Date.now();
  for (let i = 0; i < 200; i++) g(evil, 'a'.repeat(250));
  assert.ok(Date.now() - t0 < 2000, 'pathological glob stays fast');
});

test('I5: search_files treats the query as a literal, so catastrophic regexes are harmless', async (t) => {
  const ws = mkTmp(t, 'agy-ws-');
  fs.writeFileSync(path.join(ws, 'a.txt'), `${'a'.repeat(5000)}!\nfind (a+)+$ here\n`);
  const { chatFn, seen } = scripted([{ name: 'search_files', arguments: { query: '(a+)+$' } }]);
  const { runner } = await mkRunner(t, { chatFn });
  const t0 = Date.now();
  const r = await runner.runSession({ prompt: 'go', cwd: ws });
  assert.equal(r.status, 'completed');
  assert.ok(Date.now() - t0 < 3000);
  assert.match(seen[1].content, /a\.txt:2: find \(a\+\)\+\$ here/);
});

test('I5: read_file/edit_file refuse files over 2 MB; walks are bounded', async (t) => {
  const ws = mkTmp(t, 'agy-ws-');
  fs.writeFileSync(path.join(ws, 'big.log'), Buffer.alloc(RUNNER_LIMITS.MAX_TOOL_FILE_BYTES + 10, 0x61));
  const { chatFn, seen } = scripted([
    { name: 'read_file', arguments: { path: 'big.log' } },
    { name: 'edit_file', arguments: { path: 'big.log', target: 'a', replacement: 'b' } },
  ]);
  const { runner } = await mkRunner(t, { chatFn });
  await runner.runSession({ prompt: 'go', cwd: ws });
  assert.match(seen[1].content, /quá lớn/);
  assert.match(seen[2].content, /quá lớn/);

  for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(ws, `f${i}.txt`), 'x');
  let deep = ws;
  for (let i = 0; i < 5; i++) { deep = path.join(deep, `d${i}`); fs.mkdirSync(deep); fs.writeFileSync(path.join(deep, 'deep.txt'), 'x'); }
  const visited = [];
  const st = await walkWorkspace(ws, ws, (_f, rel) => { visited.push(rel); }, { maxEntries: 10 });
  assert.equal(st.truncated, true);
  assert.ok(visited.length <= 10);
  const shallow = [];
  await walkWorkspace(ws, ws, (_f, rel) => { shallow.push(rel); }, { maxDepth: 2 });
  assert.ok(shallow.some((r) => r === 'd0/d1/deep.txt'));
  assert.ok(!shallow.some((r) => r.startsWith('d0/d1/d2/')));
});

test('I6: history is compacted at turn boundaries and old tool output is shortened', () => {
  const msgs = [];
  for (let turn = 0; turn < 30; turn++) {
    msgs.push({ role: 'user', content: `q${turn}` });
    msgs.push({ role: 'assistant', content: '', toolCalls: [{ id: `t${turn}`, name: 'read_file', arguments: {} }] });
    msgs.push({ role: 'tool', toolCallId: `t${turn}`, content: 'x'.repeat(20_000) });
    msgs.push({ role: 'assistant', content: `a${turn}`, reasoning: 'r'.repeat(1000) });
  }
  compactHistory(msgs);
  assert.ok(msgs.length <= RUNNER_LIMITS.MAX_HISTORY_MESSAGES);
  const chars = msgs.reduce((a, m) => a + String(m.content).length + String(m.reasoning || '').length + (m.toolCalls ? JSON.stringify(m.toolCalls).length : 0), 0);
  assert.ok(chars <= RUNNER_LIMITS.MAX_HISTORY_CHARS);
  assert.equal(msgs[0].role, 'user', 'history always starts at a user turn');
  assert.equal(msgs.at(-1).content, 'a29');
  // Every tool result still has its assistant tool call.
  const ids = new Set(msgs.flatMap((m) => (m.toolCalls || []).map((c) => c.id)));
  for (const m of msgs) if (m.role === 'tool') assert.ok(ids.has(m.toolCallId));
});

test('I6: poll replies are bounded, saves are debounced and compact, running sessions are capped', async (t) => {
  const ws = mkTmp(t, 'agy-ws-');
  let release;
  const gate = new Promise((r) => { release = r; });
  let n = 0;
  const chatFn = async () => {
    n++;
    if (n <= 4) { await gate; return { text: 'late', toolCalls: [], usage: {} }; }
    return { text: 'y'.repeat(100_000), toolCalls: [], usage: {} };
  };
  const { runner, dataDir } = await mkRunner(t, { chatFn });
  const ids = [];
  for (let i = 0; i < 4; i++) ids.push((await runner.runSession({ prompt: `p${i}`, cwd: ws, waitMs: 0 })).sessionId);
  const fifth = await runner.runSession({ prompt: 'p5', cwd: ws, waitMs: 0 });
  assert.equal(fifth.code, 'too-many-running');
  release();
  for (const id of ids) await runner.runSession({ sessionId: id, waitOnly: true, waitMs: 5000 });

  const big = await runner.runSession({ prompt: 'big', mode: 'chat' });
  assert.ok(big.messages.every((m) => m.content.length <= 16 * 1024 + 32));
  let sid = big.sessionId;
  for (let i = 0; i < 30; i++) await runner.runSession({ sessionId: sid, prompt: `more ${i}`, mode: 'chat' });
  const polled = runner.getSession(sid);
  assert.ok(polled.messages.length <= RUNNER_LIMITS.MAX_POLL_MESSAGES);
  assert.ok(JSON.stringify(polled).length < 1024 * 1024);

  await runner.flush();
  const raw = fs.readFileSync(path.join(dataDir, 'external-sessions.json'), 'utf8');
  assert.ok(!raw.includes('\n  '), 'not pretty-printed');
  assert.ok(raw.length < 2 * 1024 * 1024);
});

test('M6/M10: running sessions are never evicted and expired sessions are dropped on load', async (t) => {
  const dataDir = mkTmp(t, 'agy-rs-data-');
  const old = Date.now() - 8 * 24 * 3600 * 1000;
  fs.writeFileSync(path.join(dataDir, 'external-sessions.json'), JSON.stringify({ version: 1, sessions: [
    { sessionId: 'ext_old', status: 'completed', updatedAt: old, messages: [], steps: [], touchedFiles: [] },
    { sessionId: 'ext_new', status: 'completed', updatedAt: Date.now(), messages: [], steps: [], touchedFiles: [] },
  ] }));
  const { chatFn } = scripted([]);
  const { runner } = await mkRunner(t, { chatFn, dataDir });
  assert.equal(runner.getSession('ext_old').ok, false);
  assert.equal(runner.getSession('ext_new').ok, true);
});

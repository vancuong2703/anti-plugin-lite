import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAiProvidersStore } from '../lib/ai-providers-store.mjs';
import { createApprovalsStore } from '../lib/approvals-store.mjs';
import { createApprovalBroker, NO_INAPP } from '../lib/approval.mjs';
import { createExternalRunner, clampPermission } from '../lib/external-runner.mjs';

function mkTmp(t, prefix = 'agy-ask-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const scripted = (calls) => {
  let i = 0;
  const toolOutputs = [];
  const seenTools = [];
  const chatFn = async (_p, { messages, tools }) => {
    seenTools.push(tools.map((x) => x.name));
    if (i > 0) toolOutputs.push(messages.at(-1).content);
    const tc = calls[i++];
    if (!tc) return { text: 'done', toolCalls: [], usage: {} };
    return { text: '', toolCalls: [{ id: `c${i}`, ...tc }], usage: {} };
  };
  return { chatFn, toolOutputs, seenTools };
};

async function mkAskRunner(t, { calls, answer = 'deny', permission = 'ask', lang = 'vi', approval = undefined, execFn = undefined } = {}) {
  const dataDir = mkTmp(t, 'agy-ask-data-');
  const ws = mkTmp(t, 'agy-ask-ws-');
  const providersStore = createAiProvidersStore(dataDir, { crypto: null });
  const { provider } = await providersStore.upsert({ name: 'Local', protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', models: ['m'] });
  const settings = { externalDefaultModel: `${provider.id}::m`, externalPermission: permission, language: lang };
  const requests = [];
  const broker = approval !== undefined ? approval : {
    request: async (req) => {
      requests.push(req);
      return typeof answer === 'function' ? answer(req) : answer;
    },
  };
  const ranCmds = [];
  const { chatFn, toolOutputs, seenTools } = scripted(calls);
  const runner = createExternalRunner({
    dataDir,
    providersStore,
    settingsStore: { get: () => settings },
    chatFn,
    execFn: execFn ?? (async (cmd, cwd) => { ranCmds.push({ cmd, cwd }); return { exitCode: 0, output: 'ok' }; }),
    approval: broker,
    saveDebounceMs: 10,
  });
  return { runner, dataDir, ws, requests, toolOutputs, seenTools, ranCmds };
}

test('clampPermission handles ask tier properly', () => {
  assert.equal(clampPermission('workspace-exec', 'ask'), 'ask');
  assert.equal(clampPermission('workspace-write', 'ask'), 'ask');
  assert.equal(clampPermission('read-only', 'ask'), 'read-only');
  assert.equal(clampPermission('', 'ask'), 'ask');
  assert.equal(clampPermission('ask', 'read-only'), 'read-only');
  assert.equal(clampPermission('ask', 'workspace-exec'), 'ask');
});

test('ask mode: deny returns "Người dùng từ chối" and never writes, creates dirs, or runs commands', async (t) => {
  const { runner, ws, requests, toolOutputs, seenTools, ranCmds } = await mkAskRunner(t, {
    answer: 'deny',
    calls: [
      { name: 'write_file', arguments: { path: 'sub/a.txt', content: 'hello\nworld' } },
      { name: 'run_command', arguments: { command: 'echo \u202Ehi' } },
    ],
  });
  const r = await runner.runSession({ prompt: 'go', cwd: ws });
  await runner.flush();
  assert.equal(r.status, 'completed');
  assert.ok(seenTools[0].includes('write_file') && seenTools[0].includes('run_command'));
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].choices, ['once', 'always', 'deny']);
  assert.match(requests[0].kind, /:write$/);
  assert.match(requests[0].detail, /sub\/a\.txt \(2 dòng, 11 byte\)/);
  assert.match(requests[1].kind, /:exec$/);
  assert.ok(!requests[1].detail.includes('\u202E'), 'bidi override stripped from detail');
  assert.match(requests[1].detail, /cwd:/);
  assert.match(toolOutputs[0], /Người dùng từ chối/);
  assert.match(toolOutputs[1], /Người dùng từ chối/);
  assert.equal(fs.existsSync(path.join(ws, 'sub')), false, 'mkdir must not run before approval');
  assert.equal(ranCmds.length, 0);
});

test('ask mode: once allows a single call; always persists to approvals.json for that action only', async (t) => {
  let step = 0;
  const answers = ['once', 'always', 'deny'];
  const { runner, dataDir, ws, requests, toolOutputs, ranCmds } = await mkAskRunner(t, {
    answer: () => answers[step++] || 'deny',
    calls: [
      { name: 'write_file', arguments: { path: 'a.txt', content: 'v1' } },
      { name: 'edit_file', arguments: { path: 'a.txt', target: 'v1', replacement: 'v2\nline2' } },
      { name: 'write_file', arguments: { path: 'b.txt', content: 'auto' } },
      { name: 'run_command', arguments: { command: 'echo test' } },
    ],
  });
  const r = await runner.runSession({ prompt: 'go', cwd: ws });
  await runner.flush();
  assert.equal(r.status, 'completed');
  // 1st write_file -> once (asked); 2nd edit_file -> always (asked + saved); 3rd write_file -> auto (not asked); 4th run_command -> deny (asked!)
  assert.equal(requests.length, 3);
  assert.match(requests[0].kind, /:write$/);
  assert.match(requests[1].kind, /:write$/);
  assert.match(requests[1].detail, /a\.txt \(-1\/\+2 dòng/);
  assert.match(requests[2].kind, /:exec$/, 'write always grant never covers exec');
  assert.equal(fs.readFileSync(path.join(ws, 'a.txt'), 'utf8'), 'v2\nline2');
  assert.equal(fs.readFileSync(path.join(ws, 'b.txt'), 'utf8'), 'auto');
  assert.equal(ranCmds.length, 0);
  assert.match(toolOutputs[3], /Người dùng từ chối/);

  const grants = createApprovalsStore(dataDir).list();
  assert.equal(grants.length, 1);
  assert.equal(grants[0].action, 'write');
  assert.equal(grants[0].workspaceRoot, fs.realpathSync.native(ws));
});

test('ask mode: PATH_PROTECTED is refused immediately without ever prompting', async (t) => {
  const { runner, ws, requests, toolOutputs } = await mkAskRunner(t, {
    answer: 'always',
    calls: [
      { name: 'write_file', arguments: { path: '.git/config', content: 'evil' } },
      { name: 'write_file', arguments: { path: '.gemini/settings.json', content: '{}' } },
    ],
  });
  await runner.runSession({ prompt: 'go', cwd: ws });
  await runner.flush();
  assert.equal(requests.length, 0, 'protected paths must never show an approval prompt');
  assert.match(toolOutputs[0], /PATH_PROTECTED/);
  assert.match(toolOutputs[1], /PATH_PROTECTED/);
});

test('ask mode: missing approval broker fails closed; MCP fallback broker reads shared approvals.json', async (t) => {
  // Missing broker -> denies
  const closed = await mkAskRunner(t, {
    approval: null,
    calls: [{ name: 'write_file', arguments: { path: 'x.txt', content: 'x' } }],
  });
  await closed.runner.runSession({ prompt: 'go', cwd: closed.ws });
  await closed.runner.flush();
  assert.match(closed.toolOutputs[0], /Người dùng từ chối/);
  assert.equal(fs.existsSync(path.join(closed.ws, 'x.txt')), false);

  // Shared approvals.json + MCP-style native fallback broker
  const nativeCalls = [];
  const fallbackBroker = createApprovalBroker({
    showInApp: async () => { throw Object.assign(new Error(NO_INAPP), { code: NO_INAPP }); },
    nativeConfirm: async (o) => { nativeCalls.push(o); return true; },
  });
  const mcp = await mkAskRunner(t, {
    approval: fallbackBroker,
    calls: [
      { name: 'write_file', arguments: { path: 'm.txt', content: 'from-mcp' } },
      { name: 'run_command', arguments: { command: 'echo hi' } },
    ],
  });
  // Pre-grant 'write' as if sidecar recorded "Always for this workspace"
  createApprovalsStore(mcp.dataDir).grant(mcp.ws, 'write');
  await mcp.runner.runSession({ prompt: 'go', cwd: mcp.ws });
  await mcp.runner.flush();
  assert.equal(fs.readFileSync(path.join(mcp.ws, 'm.txt'), 'utf8'), 'from-mcp');
  assert.equal(mcp.ranCmds.length, 1);
  assert.equal(nativeCalls.length, 1, 'write skipped prompt via approvals.json; exec fell back to nativeConfirm');
  assert.match(nativeCalls[0].message, /echo hi/);
});

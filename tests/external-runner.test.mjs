import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAiProvidersStore } from '../lib/ai-providers-store.mjs';
import { resolveInsideCwd, clampPermission, createExternalRunner } from '../lib/external-runner.mjs';
import { createMcpHandler } from '../scripts/external-agent-mcp.mjs';

function mkTmp(t, prefix = 'agy-ext-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('resolveInsideCwd rejects path traversal and clampPermission enforces ceiling', (t) => {
  const cwd = mkTmp(t);
  assert.ok(resolveInsideCwd(cwd, 'a/b.txt').startsWith(fs.realpathSync.native(cwd)));
  assert.throws(() => resolveInsideCwd(cwd, '../outside.txt'));
  assert.throws(() => resolveInsideCwd(cwd, path.resolve(cwd, '..', 'evil.txt')));

  assert.equal(clampPermission('workspace-exec', 'read-only'), 'read-only');
  assert.equal(clampPermission('workspace-exec', 'workspace-write'), 'workspace-write');
  assert.equal(clampPermission('read-only', 'workspace-exec'), 'read-only');
});

test('createExternalRunner executes multi-step read_file -> edit_file loop, follow-up, and ask', async (t) => {
  const dataDir = mkTmp(t, 'agy-data-');
  const workDir = mkTmp(t, 'agy-work-');
  fs.writeFileSync(path.join(workDir, 'hello.txt'), 'hello world', 'utf8');

  const providersStore = createAiProvidersStore(dataDir);
  const { provider } = await providersStore.upsert({
    name: 'TestProvider',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['test-model'],
  });
  const target = `${provider.id}::test-model`;
  const settings = { enabled: true, externalModels: true, externalSubagents: true, externalDefaultModel: target, externalPermission: 'workspace-write', externalMode: 'orchestrator' };
  const settingsStore = { get: () => settings };

  let turn = 0;
  const chatFn = async (_prov, { messages, tools }) => {
    turn++;
    if (tools.length === 0) {
      return { text: `Echo: ${messages.at(-1).content}`, reasoning: '', toolCalls: [], usage: { input: 5, output: 3, total: 8 } };
    }
    if (turn === 1) {
      assert.ok(tools.some((x) => x.name === 'edit_file'));
      assert.equal(tools.some((x) => x.name === 'run_command'), false);
      return {
        text: '',
        reasoning: 'Read first',
        toolCalls: [{ id: 'c1', name: 'read_file', arguments: { path: 'hello.txt' } }],
        usage: { input: 10, output: 4, total: 14 },
      };
    }
    if (turn === 2) {
      assert.ok(messages.at(-1).content.includes('hello world'));
      return {
        text: '',
        reasoning: 'Edit now',
        toolCalls: [{ id: 'c2', name: 'edit_file', arguments: { path: 'hello.txt', target: 'world', replacement: 'Agy Lite' } }],
        usage: { input: 12, output: 6, total: 18 },
      };
    }
    return {
      text: 'Updated hello.txt successfully.',
      reasoning: '',
      toolCalls: [],
      usage: { input: 8, output: 5, total: 13 },
    };
  };

  const runner = createExternalRunner({ dataDir, providersStore, settingsStore, chatFn });

  const runRes = await runner.runSession({ prompt: 'Replace world with Agy Lite', cwd: workDir, permission: 'workspace-exec' });
  assert.equal(runRes.ok, true);
  assert.equal(runRes.status, 'completed');
  assert.equal(runRes.permission, 'workspace-write');
  assert.equal(runRes.text, 'Updated hello.txt successfully.');
  assert.deepEqual(runRes.touchedFiles, ['hello.txt']);
  assert.equal(fs.readFileSync(path.join(workDir, 'hello.txt'), 'utf8'), 'hello Agy Lite');
  assert.equal(runRes.usage.total, 45);

  // Follow-up preserves session history
  const follow = await runner.runSession({ sessionId: runRes.sessionId, prompt: 'Confirm?', cwd: workDir });
  assert.equal(follow.ok, true);
  assert.equal(follow.sessionId, runRes.sessionId);

  // Single-turn ask
  const askRes = await runner.ask({ prompt: 'Quick question' });
  assert.equal(askRes.ok, true);
  assert.equal(askRes.text, 'Echo: Quick question');
});

test('createMcpHandler handles initialize, tools/list, tools/call and disabled state', async (t) => {
  const dataDir = mkTmp(t, 'agy-mcp-');
  const providersStore = createAiProvidersStore(dataDir);
  const { provider } = await providersStore.upsert({
    name: 'Local',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['m1'],
  });
  let subEnabled = true;
  const settingsStore = {
    get: () => ({
      enabled: true,
      externalModels: true,
      externalSubagents: subEnabled,
      externalMode: 'orchestrator',
      externalDefaultModel: `${provider.id}::m1`,
      externalPermission: 'read-only',
    }),
  };
  const runner = createExternalRunner({
    dataDir,
    providersStore,
    settingsStore,
    chatFn: async () => ({ text: 'MCP answer', reasoning: '', toolCalls: [], usage: { input: 2, output: 2, total: 4 } }),
  });

  const handle = createMcpHandler({ runner, providersStore, settingsStore, version: '0.1.0' });

  const init = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
  assert.equal(init.result.serverInfo.name, 'agy-lite-external');

  const list = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(list.result.tools.map((x) => x.name), ['external_list_workers', 'external_ask', 'external_worker_run']);

  const workers = await handle({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'external_list_workers', arguments: {} } });
  const wData = JSON.parse(workers.result.content[0].text);
  assert.equal(wData.enabled, true);
  assert.equal(wData.providers.length, 1);

  const ask = await handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'external_ask', arguments: { prompt: 'Hi' } } });
  const aData = JSON.parse(ask.result.content[0].text);
  assert.equal(aData.ok, true);
  assert.equal(aData.text, 'MCP answer');

  subEnabled = false;
  const blocked = await handle({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'external_ask', arguments: { prompt: 'Hi' } } });
  const bData = JSON.parse(blocked.result.content[0].text);
  assert.equal(bData.ok, false);
  assert.equal(bData.code, 'disabled');
});

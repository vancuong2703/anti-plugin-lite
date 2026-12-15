import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRpc } from '../lib/rpc.mjs';
import { createSettingsStore } from '../lib/settings.mjs';
import { createAiProvidersStore } from '../lib/ai-providers-store.mjs';
const tmpDirs = [];const mkTmp = (prefix) => { const d = fs.mkdtempSync(prefix); tmpDirs.push(d); return d; };test.after(() => { for (const d of tmpDirs) fs.rmSync(d, { recursive: true, force: true }); });

test('Dot Git RPCs accept omitted/null params and reject primitive, array or unexpected fields', async () => {
  const { rpc, settings } = mk();
  for (const enabled of [false, true]) {
    settings.set({ dotGitEnabled:enabled });
    for (const method of ['dotGit.status','dotGit.jobs']) {
      assert.deepEqual(await rpc(method, null), await rpc(method, {}));
      assert.deepEqual(await rpc(method), await rpc(method, {}));
      for (const params of [[], ['x'], 1, false, '', 'x', { unexpected:true }]) {
        await assert.rejects(rpc(method, params), /INVALID_PARAMS/);
      }
    }
  }
});

const mk = () => {
  const d = mkTmp(path.join(os.tmpdir(), 'agy-rpc-'));
  const settings = createSettingsStore(d);
  return { settings, rpc: createRpc({ settings, appData: d, deps: { confirmNative: async () => false } }) };
};

test('keyless localhost provider metadata is reused only for its saved endpoint', async () => {
  const dir = mkTmp(path.join(os.tmpdir(), 'agy-rpc-local-'));
  const settings = createSettingsStore(dir);
  const stored = {
    protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '',
    customHeaders: { 'x-local-route': 'saved' }, serviceTier: 'priority',
  };
  const seen = [];
  const capture = async (cfg) => { seen.push(cfg); return { ok: true }; };
  const rpc = createRpc({ settings, appData: dir, deps: {
    providersStore: { getRaw: async () => stored },
    testAiConnection: capture, listAiModels: capture,
  } });
  for (const method of ['providers.test', 'providers.models']) {
    for (const override of [{}, { baseUrl: `${stored.baseUrl}/` }]) {
      await rpc(method, { id: 'local', ...override });
      assert.deepEqual(seen.at(-1).customHeaders, stored.customHeaders);
      assert.equal(seen.at(-1).serviceTier, 'priority');
      assert.equal(seen.at(-1).apiKey, '');
    }
    for (const override of [{ baseUrl: 'http://127.0.0.1:1234/v1' }, { protocol: 'anthropic' }]) {
      await rpc(method, { id: 'local', ...override });
      assert.equal(seen.at(-1).customHeaders, undefined);
      assert.equal(seen.at(-1).serviceTier, undefined);
      assert.equal(seen.at(-1).apiKey, '');
    }
  }
});

test('health and settings', async () => {
  const { rpc } = mk();
  assert.ok((await rpc('health')).version);
  assert.equal((await rpc('settings.get')).enabled, true);
  assert.equal((await rpc('settings.set', { patch: { outline: false } })).outline, false);
  await assert.rejects(rpc('settings.set', { patch: { outline: 'x' } }), /INVALID_VALUE:outline/);
});

test('invalid ids and unknown methods', async () => {
  const { rpc } = mk();
  await assert.rejects(rpc('session.state', { id: '../etc' }), /INVALID_ID/);
  await assert.rejects(rpc('session.stamp', { id: '' }), /INVALID_ID/);
  await assert.rejects(rpc('x'), /UNKNOWN_METHOD:x/);
  assert.equal(await rpc('session.state', { id: 'abc' }), null);
});

test('disabled gates everything but health/settings', async () => {
  const { rpc } = mk();
  await rpc('settings.set', { patch: { enabled: false } });
  assert.ok(await rpc('health'));
  assert.equal((await rpc('settings.get')).enabled, false);
  await assert.rejects(rpc('session.state', { id: 'abc' }), /DISABLED/);
  await assert.rejects(rpc('session.stamp', { id: 'abc' }), /DISABLED/);
  await assert.rejects(rpc('nope'), /UNKNOWN_METHOD:nope/);
});

const mkDeps = () => {
  const calls = [];
  const rec = (n, ret) => (...a) => { calls.push([n, ...a]); return ret; };
  const d = mkTmp(path.join(os.tmpdir(), 'agy-rpc-'));
  const settings = createSettingsStore(d);
  const deps = {
    usageStats: rec('usage', Promise.resolve({ ok: 1 })),
    summarizeSubagents: rec('sub', { s: 1 }),
    searchTranscripts: rec('search', Promise.resolve({ r: 1 })),
    exportMarkdown: rec('export', { md: 'x' }),
    listOpenWithApps: rec('openWithList', [{ id: 'vscode', label: 'VS Code', kind: 'editor' }]),
    openFileWithApp: rec('openWith', { ok: true }),
    revealInExplorer: rec('reveal', { ok: true }),
    parseFileUri: rec('parseFileUri', { filePath: 'C:\\a.txt' }),
    readLocalFileForAttach: rec('attach', { ok: true, mode: 'mention', kind: 'file' }),
    confirmNative: async () => true,
    providersStore: createAiProvidersStore(path.join(d, 'data'), { crypto: null }),
  };
  return { calls, settings, appData: d, rpc: createRpc({ settings, appData: d, deps }) };
};

test('phase 2 methods are gated when disabled', async () => {
  const { rpc, calls } = mkDeps();
  await rpc('settings.set', { patch: { enabled: false } });
  for (const [m, p] of [['stats.usage', { range: 'all' }], ['subagents.stats', { ids: ['a'] }], ['search.query', { query: 'q' }], ['export.markdown', { id: 'a' }]]) {
    await assert.rejects(rpc(m, p), /DISABLED/);
  }
  assert.equal(calls.length, 0);
});

test('stats.usage validates range and delegates', async () => {
  const { rpc, calls, appData } = mkDeps();
  for (const bad of [undefined, 'year', 7, null]) await assert.rejects(rpc('stats.usage', { range: bad }), /^Error: INVALID_PARAMS$/);
  assert.deepEqual(await rpc('stats.usage', { range: '7d' }), { ok: 1 });
  assert.deepEqual(calls[0], ['usage', appData, { range: '7d' }]);
});

test('subagents.stats validates ids', async () => {
  const { rpc, calls, appData } = mkDeps();
  const many = Array.from({ length: 65 }, (_, i) => `i${i}`);
  for (const bad of [undefined, 'a', [], many, ['../x'], [1], ['a', '']]) await assert.rejects(rpc('subagents.stats', { ids: bad }), /^Error: INVALID_PARAMS$/);
  assert.deepEqual(await rpc('subagents.stats', { ids: ['a', 'b-1'] }), { s: 1 });
  assert.deepEqual(calls[0], ['sub', appData, ['a', 'b-1']]);
  await rpc('subagents.stats', { ids: many.slice(0, 64) });
});

test('search.query validates and delegates', async () => {
  const { rpc, calls, appData } = mkDeps();
  for (const p of [{}, { query: '' }, { query: 5 }, { query: 'x'.repeat(201) }, { query: 'q', scope: 'bogus' }, { query: 'q', excludeIds: 'a' }])
    await assert.rejects(rpc('search.query', p), /^Error: INVALID_PARAMS$/);
  assert.deepEqual(await rpc('search.query', { query: 'q' }), { r: 1 });
  assert.deepEqual(calls[0], ['search', 'q', { appData, scope: 'all', excludeIds: [], maxResults: 24 }]);
  const ex = Array.from({ length: 600 }, (_, i) => `e${i}`);
  ex[1] = '../bad';
  await rpc('search.query', { query: 'x'.repeat(200), scope: 'code', excludeIds: ex });
  const o = calls[1][2];
  assert.equal(o.scope, 'code');
  assert.equal(o.excludeIds.length, 499);
  assert.ok(!o.excludeIds.includes('../bad'));
});

test('export.markdown validates and delegates', async () => {
  const { rpc, calls, appData } = mkDeps();
  for (const p of [{}, { id: '../x' }]) await assert.rejects(rpc('export.markdown', p), /^Error: INVALID_PARAMS$/);
  assert.deepEqual(await rpc('export.markdown', { id: 'a', title: 't'.repeat(300) }), { md: 'x' });
  assert.deepEqual(calls[0], ['export', appData, 'a', { title: 't'.repeat(200) }]);
  await rpc('export.markdown', { id: 'a' });
  assert.equal(calls[1][3].title, '');
});

test('phase 3 file.* RPCs validate params, gate on disabled, and delegate', async () => {
  const { rpc, calls } = mkDeps();
  assert.deepEqual(await rpc('file.openWithList'), { apps: [{ id: 'vscode', label: 'VS Code', kind: 'editor' }] });
  assert.deepEqual(await rpc('file.openWith', { uri: 'file:///C:/a.txt', appId: 'vscode', line: 5, column: 2 }), { ok: true });
  assert.deepEqual(calls.at(-1), ['openWith', 'file:///C:/a.txt', 'vscode', { line: 5, column: 2 }]);
  assert.deepEqual(await rpc('file.reveal', { uri: 'file:///C:/a.txt' }), { ok: true });
  assert.deepEqual(await rpc('file.path', { uri: 'file:///C:/a.txt' }), { path: 'C:\\a.txt' });
  assert.deepEqual(await rpc('file.attach', { uri: 'file:///C:/a.txt' }), { ok: true, mode: 'mention', kind: 'file' });

  for (const [m, p] of [
    ['file.openWith', { uri: 'http://x', appId: 'vscode' }],
    ['file.openWith', { uri: 'file:///C:/a.txt', appId: 'bad id!' }],
    ['file.openWith', { uri: 'file:///C:/a.txt', appId: 'vscode', line: 0 }],
    ['file.reveal', { uri: 'nope' }],
    ['file.path', {}],
    ['file.attach', { uri: '' }],
  ]) {
    await assert.rejects(rpc(m, p), /^Error: INVALID_PARAMS$/);
  }

  await rpc('settings.set', { patch: { enabled: false } });
  for (const [m, p] of [
    ['file.openWithList', {}],
    ['file.openWith', { uri: 'file:///C:/a.txt', appId: 'vscode' }],
    ['file.reveal', { uri: 'file:///C:/a.txt' }],
    ['file.path', { uri: 'file:///C:/a.txt' }],
    ['file.attach', { uri: 'file:///C:/a.txt' }],
  ]) {
    await assert.rejects(rpc(m, p), /DISABLED/);
  }
});

test('providers.* and external.* RPCs validate, manage providers, and clear default on delete', async () => {
  const { rpc } = mkDeps();
  const list0 = await rpc('providers.list');
  assert.ok(Array.isArray(list0.providers));
  assert.ok(Array.isArray(list0.presets) && list0.presets.length >= 8);

  const up = await rpc('providers.upsert', {
    name: 'Ollama',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['qwen2.5-coder:14b'],
  });
  assert.equal(up.ok, true);
  const ref = `${up.provider.id}::qwen2.5-coder:14b`;
  await rpc('settings.set', { patch: { externalDefaultModel: ref } });
  assert.equal((await rpc('settings.get')).externalDefaultModel, ref);

  await assert.rejects(rpc('external.run', { prompt: '' }), /^Error: INVALID_PARAMS$/);
  await assert.rejects(rpc('external.poll', { sessionId: '../bad' }), /^Error: INVALID_PARAMS$/);

  const del = await rpc('providers.delete', { id: up.provider.id });
  assert.equal(del.removed, true);
  assert.equal((await rpc('settings.get')).externalDefaultModel, '');
});

test('accounts.* RPCs sync, list, and remove accounts', async () => {
  const { rpc } = mkDeps();
  await assert.rejects(rpc('accounts.sync', {}), /^Error: INVALID_PARAMS$/);
  const s1 = await rpc('accounts.sync', {
    signedIn: true,
    email: 'user@gmail.com',
    name: 'User',
    planName: 'Pro',
    groups: [{ name: 'Gemini', buckets: [{ window: '5h', remaining: 0.8, resetAtIso: new Date(Date.now() + 3600000).toISOString() }] }],
  });
  assert.equal(s1.active?.email, 'user@gmail.com');
  const s2 = await rpc('accounts.sync', { signedIn: false });
  assert.equal(s2.active, null);
  assert.equal(s2.history[0].email, 'user@gmail.com');
  assert.equal(s2.history[0].recoveryState, 'recovering');

  // Manual global reset & undo RPCs + param validation
  await assert.rejects(rpc('accounts.resetQuota', { groupKey: '' }), /^Error: INVALID_PARAMS$/);
  await assert.rejects(rpc('accounts.resetQuota', { groupKey: 'gemini', scope: 'invalid' }), /^Error: INVALID_PARAMS$/);
  await assert.rejects(rpc('accounts.undoReset', { id: '' }), /^Error: INVALID_PARAMS$/);
  const rst = await rpc('accounts.resetQuota', { groupKey: 'gemini', scope: 'all' });
  assert.equal(rst.ok, true);
  assert.equal(rst.history[0].recoveryState, 'ready');
  assert.equal(rst.history[0].recoveredByReset, true);
  assert.equal(rst.globalResets.length, 1);
  const undone = await rpc('accounts.undoReset', { id: rst.reset.id });
  assert.equal(undone.removed, true);
  assert.equal(undone.history[0].recoveryState, 'recovering');
  assert.equal(undone.globalResets.length, 0);

  const rem = await rpc('accounts.remove', { email: 'user@gmail.com' });
  assert.equal(rem.removed, true);
  assert.equal(rem.history.length, 0);
});

test('conversations.move validates params and delegates to moveLocalConversation', async () => {
  const calls = [];
  const d = mkTmp(path.join(os.tmpdir(), 'agy-rpc-move-'));
  const settings = createSettingsStore(d);
  const rpc = createRpc({
    settings,
    appData: d,
    deps: {
      confirmNative: async () => false,
      moveLocalConversation: (args) => { calls.push(args); return { ok: true, cascadeId: args.cascadeId, targetProjectId: args.targetProjectId }; },
    },
  });
  await assert.rejects(rpc('conversations.move', { cascadeId: '../bad', targetProjectId: 'proj-1' }), /^Error: INVALID_PARAMS$/);
  await assert.rejects(rpc('conversations.move', { cascadeId: 'cid-1', targetProjectId: '../bad' }), /^Error: INVALID_PARAMS$/);
  await assert.rejects(rpc('conversations.move', { cascadeId: 'cid-1', targetProjectId: 'proj-lsd', dryRun: 'yes' }), /^Error: INVALID_PARAMS$/);
  const dry = await rpc('conversations.move', { cascadeId: 'cid-1', targetProjectId: 'proj-lsd', dryRun: true });
  assert.equal(dry.ok, true);
  const res = await rpc('conversations.move', { cascadeId: 'cid-1', targetProjectId: 'proj-lsd' });
  assert.equal(res.ok, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].dryRun, true);
  assert.equal(calls[1].cascadeId, 'cid-1');
  assert.equal(calls[1].targetProjectId, 'proj-lsd');
  assert.equal(calls[1].dryRun, false);
});

test('import.* RPCs redact MCP secrets, enforce approval gate, and honor importer setting', async () => {
  const d = mkTmp(path.join(os.tmpdir(), 'agy-rpc-imp-'));
  const settings = createSettingsStore(d);
  let allowApprove = false;
  const execCalls = [];
  const fakePlan = {
    summary: { projectsToCreate: 1, conversationsNew: 1, mcpToImport: 1 },
    projects: [],
    conversations: [],
    memories: [],
    mcpServers: [{
      name: 'secret-srv',
      source: 'claude-code',
      status: 'import',
      config: { command: 'npx', env: { API_KEY: 'sk-super-secret-123' } },
      preview: { command: 'npx', envKeys: ['API_KEY'], variables: [] },
      warnings: [],
    }],
    skills: [],
    agents: [],
    instructions: [],
    warnings: [],
    existingProjects: [],
  };
  const rpc = createRpc({
    settings,
    appData: d,
    dataDir: d,
    deps: {
      confirmNative: async () => allowApprove,
      scanClaudeCode: () => ({ source: 'claude-code', available: true, root: d, projects: [], conversations: [], memories: [], mcpServers: [], skills: [], commands: [], prompts: [], agents: [], instructions: [], errors: [] }),
      scanDeepSeekHarness: () => ({ source: 'deepseek-harness', available: true, root: d, projects: [], conversations: [], memories: [], mcpServers: {}, skills: [], commands: [], prompts: [], agents: [], instructions: [], errors: [] }),
      planImport: () => fakePlan,
      executeImport: (args) => { execCalls.push(args); return { ok: true, projectsCreated: 1, conversationsImported: 1, plugin: { written: false }, errors: [] }; },
      readImportLedger: () => ({ version: 1, entries: [{ source: 'claude-code', sourceSessionId: 's1', title: 'Hi' }] }),
      pickChatGptFile: async () => ({ ok: true, filePath: 'C:\\Downloads\\chatgpt.zip' }),
    },
  });

  // 1. Scan strips raw MCP config so secrets never reach the renderer
  const scanned = await rpc('import.scan', { sources: ['claude-code'] });
  assert.equal(scanned.ok, true);
  assert.ok(scanned.scanId);
  assert.equal(scanned.plan.mcpServers.length, 1);
  assert.equal('config' in scanned.plan.mcpServers[0], false);
  assert.deepEqual(scanned.plan.mcpServers[0].preview.envKeys, ['API_KEY']);

  // 2. import.plan reuses cached scan and stays redacted
  const replanned = await rpc('import.plan', { scanId: scanned.scanId });
  assert.equal(replanned.ok, true);
  assert.equal('config' in replanned.plan.mcpServers[0], false);
  await assert.rejects(rpc('import.plan', { scanId: 'missing_id' }), /^Error: SCAN_NOT_FOUND$/);

  // 3. import.apply denied by approval broker does NOT execute
  allowApprove = false;
  const denied = await rpc('import.apply', { scanId: scanned.scanId, selection: { conversationKeys: ['claude-code::s1'] } });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 'confirm-denied');
  assert.equal(execCalls.length, 0);

  // 4. import.apply approved invokes executeImport
  allowApprove = true;
  const applied = await rpc('import.apply', { scanId: scanned.scanId, selection: { conversationKeys: ['claude-code::s1'] } });
  assert.equal(applied.ok, true);
  assert.equal(execCalls.length, 1);

  // 5. import.history & import.pickFile & autoDiscoverChatGpt
  const hist = await rpc('import.history', {});
  assert.equal(hist.ok, true);
  assert.equal(hist.entries.length, 1);
  const picked = await rpc('import.pickFile', {});
  assert.equal(picked.ok, true);
  assert.equal(picked.filePath, 'C:\\Downloads\\chatgpt.zip');
  const autoScan = await rpc('import.scan', { sources: ['claude-code', 'chatgpt'], autoDiscoverChatGpt: true });
  assert.equal(autoScan.ok, true);
  assert.equal(autoScan.chatgptFile, null);
  assert.equal(autoScan.sources.find((s) => s.source === 'chatgpt')?.errors.length, 0);
  const dshScan = await rpc('import.scan', { sources: ['deepseek-harness'] });
  assert.equal(dshScan.ok, true);
  assert.equal(dshScan.sources[0]?.source, 'deepseek-harness');

  // 6. Disabling importer setting blocks all import.* RPCs
  settings.set({ importer: false });
  await assert.rejects(rpc('import.scan', { sources: ['claude-code'] }), /^Error: DISABLED$/);
  await assert.rejects(rpc('import.history', {}), /^Error: DISABLED$/);
  await assert.rejects(rpc('import.pickFile', {}), /^Error: DISABLED$/);
});

test('quotaMeter.* RPCs validate params, gate tick/finalizeNow when disabled, and delegate', async () => {
  const { rpc, settings } = mk();
  await assert.rejects(rpc('quotaMeter.tick', {}), /^Error: INVALID_PARAMS$/);
  await assert.rejects(rpc('quotaMeter.accountDetail', { email: '' }), /^Error: INVALID_PARAMS$/);
  await assert.rejects(rpc('quotaMeter.deleteRun', { runId: '' }), /^Error: INVALID_PARAMS$/);
  await assert.rejects(rpc('quotaMeter.clearAccount', { email: '' }), /^Error: INVALID_PARAMS$/);
  await assert.rejects(rpc('quotaMeter.finalizeNow', { window: 'bogus' }), /^Error: INVALID_PARAMS$/);
  await assert.rejects(rpc('quotaMeter.setPricing', { overrides: 'bad' }), /^Error: INVALID_PARAMS$/);

  const tickRes = await rpc('quotaMeter.tick', { signedIn: true, email: 'acc@example.com', planName: 'Pro', groups: [] });
  assert.equal(tickRes.ok, true);
  const sum = await rpc('quotaMeter.summary', {});
  assert.equal(sum.ok, true);
  assert.equal(sum.activeAccount, 'acc@example.com');
  const det = await rpc('quotaMeter.accountDetail', { email: 'acc@example.com' });
  assert.equal(det.ok, true);
  assert.equal(det.email, 'acc@example.com');
  const pr = await rpc('quotaMeter.setPricing', { overrides: { 'gemini-4-neon': { input: 5, cache: 0.2, output: 18 } } });
  assert.equal(pr.ok, true);
  assert.deepEqual(pr.pricing.overrides['gemini-4-neon'], { input: 5, cache: 0.2, output: 18 });
  const clr = await rpc('quotaMeter.clearAccount', { email: 'acc@example.com' });
  assert.equal(clr.ok, true);

  // Master disable gates tick & finalizeNow, but keeps read/manage methods accessible
  settings.set({ enabled: false });
  await assert.rejects(rpc('quotaMeter.tick', { signedIn: false }), /^Error: DISABLED$/);
  await assert.rejects(rpc('quotaMeter.finalizeNow', {}), /^Error: DISABLED$/);
  assert.equal((await rpc('quotaMeter.summary', {})).ok, true);
  assert.equal((await rpc('quotaMeter.accountDetail', { email: 'acc@example.com' })).ok, true);
});

test('external.run passes conversationId and external.sessions scopes to conversation + subagents + MCP transcripts', async () => {
  const d = mkTmp(path.join(os.tmpdir(), 'agy-rpc-ext-'));
  const settings = createSettingsStore(d);
  const providersStore = createAiProvidersStore(path.join(d, 'data'), { crypto: null });
  const up = await providersStore.upsert({
    name: 'Ollama',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['qwen4'],
  });
  settings.set({ externalDefaultModel: `${up.provider.id}::qwen4` });

  // Seed sessions on disk:
  // 1) UI-launched in conv-1
  // 2) MCP-launched in conv-1 (no conversationId on session, linked via transcript + steps/output.txt)
  // 3) MCP-launched in sub-1 (subagent of conv-1)
  // 4) Other conversation conv-other (must stay hidden from conv-1, even if conv-1 ran external_list_workers)
  fs.mkdirSync(path.join(d, 'data'), { recursive: true });
  fs.writeFileSync(path.join(d, 'data', 'external-sessions.json'), JSON.stringify({
    version: 1,
    sessions: [
      { sessionId: 'ext_11111111aaaa', conversationId: 'conv-1', model: 'qwen4', status: 'completed', updatedAt: Date.now(), messages: [] },
      { sessionId: 'ext_22222222bbbb', conversationId: '', model: 'qwen4', status: 'completed', updatedAt: Date.now() - 10, messages: [] },
      { sessionId: 'ext_33333333cccc', conversationId: '', model: 'qwen4', status: 'completed', updatedAt: Date.now() - 20, messages: [] },
      { sessionId: 'ext_44444444dddd', conversationId: 'conv-other', model: 'qwen4', status: 'completed', updatedAt: Date.now() - 30, messages: [] },
      { sessionId: 'ext_55555555eeee', conversationId: '', model: 'qwen4', status: 'completed', updatedAt: Date.now() - 40, messages: [] },
    ],
  }), 'utf8');

  const conv1Logs = path.join(d, 'brain', 'conv-1', '.system_generated', 'logs');
  const conv1Step = path.join(d, 'brain', 'conv-1', '.system_generated', 'steps', '3');
  const sub1Logs = path.join(d, 'brain', 'sub-1', '.system_generated', 'logs');
  fs.mkdirSync(conv1Logs, { recursive: true });
  fs.mkdirSync(conv1Step, { recursive: true });
  fs.mkdirSync(sub1Logs, { recursive: true });

  fs.writeFileSync(path.join(conv1Logs, 'transcript.jsonl'), [
    JSON.stringify({
      step_index: 0,
      type: 'PLANNER_RESPONSE',
      content: '',
      tool_calls: [{ name: 'agy-lite_external:external_list_workers', args: {} }],
    }),
    JSON.stringify({
      step_index: 1,
      type: 'GENERIC',
      content: JSON.stringify({ ok: true, recentWorkers: [{ sessionId: 'ext_55555555eeee' }] }),
    }),
    JSON.stringify({
      step_index: 2,
      type: 'PLANNER_RESPONSE',
      content: '',
      tool_calls: [{ name: 'agy-lite_external:external_worker_run', args: { prompt: 'audit' } }],
    }),
    JSON.stringify({
      step_index: 3,
      type: 'GENERIC',
      content: 'Output saved to: C:\\tmp\\3\\output.txt',
    }),
  ].join('\n') + '\n');
  fs.writeFileSync(path.join(conv1Step, 'output.txt'), JSON.stringify({ ok: true, sessionId: 'ext_22222222bbbb' }));

  fs.writeFileSync(path.join(sub1Logs, 'transcript.jsonl'), JSON.stringify({
    step_index: 0,
    type: 'PLANNER_RESPONSE',
    content: '',
    tool_calls: [{ name: 'call_mcp_tool', args: { ToolName: 'external_worker_run', Arguments: { sessionId: 'ext_33333333cccc', waitOnly: true } } }],
  }) + '\n');

  let readCalls = 0;
  const { readExternalSessionIds } = await import('../lib/session.mjs');
  const rpc = createRpc({
    settings,
    appData: d,
    dataDir: path.join(d, 'data'),
    deps: {
      providersStore,
      readExternalSessionIds: (...args) => { readCalls++; return readExternalSessionIds(...args); },
      confirmNative: async () => true,
    },
  });

  // Legacy call without conversationId returns all 5 sessions without reading transcripts
  const allRes = await rpc('external.sessions');
  assert.equal(allRes.sessions.length, 5);
  assert.equal(readCalls, 0);

  // Invalid conversationId is rejected
  await assert.rejects(rpc('external.sessions', { conversationId: '../bad' }), /^Error: INVALID_PARAMS$/);

  // Scoped to conv-1 + sub-1: returns ext_1, ext_2, ext_3; hides ext_4 (conv-other) and ext_5 (list_workers only)
  const scoped = await rpc('external.sessions', { conversationId: 'conv-1', subagentIds: ['sub-1'] });
  assert.deepEqual(
    scoped.sessions.map((s) => s.sessionId).sort(),
    ['ext_11111111aaaa', 'ext_22222222bbbb', 'ext_33333333cccc'],
  );
  assert.equal(readCalls, 1);

  // Unrelated conversation sees nothing
  const other = await rpc('external.sessions', { conversationId: 'conv-unrelated' });
  assert.deepEqual(other.sessions.map((s) => s.sessionId), []);

  // Empty listSessions skips readExternalSessionIds
  const dEmpty = mkTmp(path.join(os.tmpdir(), 'agy-rpc-empty-'));
  let emptyReadCalls = 0;
  const rpcEmpty = createRpc({
    settings: createSettingsStore(dEmpty),
    appData: dEmpty,
    dataDir: path.join(dEmpty, 'data'),
    deps: {
      readExternalSessionIds: () => { emptyReadCalls++; return new Set(); },
    },
  });
  assert.deepEqual(await rpcEmpty('external.sessions', { conversationId: 'conv-1' }), { sessions: [] });
  assert.equal(emptyReadCalls, 0);

  // external.run forwards conversationId to externalRunner.runSession
  const runSeen = [];
  const rpcRun = createRpc({
    settings,
    appData: d,
    dataDir: path.join(d, 'data'),
    deps: {
      providersStore,
      externalRunner: {
        runSession: async (opts) => { runSeen.push(opts); return { ok: true, sessionId: 'ext_new1', conversationId: opts.conversationId }; },
        listSessions: () => [],
        getSession: () => ({ ok: false }),
        cancelSession: () => ({ ok: true }),
        deleteSession: () => ({ ok: true }),
      },
    },
  });
  const r = await rpcRun('external.run', { prompt: 'hello', mode: 'chat', conversationId: 'conv-ui-1' });
  assert.equal(r.conversationId, 'conv-ui-1');
  assert.equal(runSeen[0].conversationId, 'conv-ui-1');
});

test('providers.test and providers.models forward externalAutoRetry from current settings', async () => {
  const dir = mkTmp(path.join(os.tmpdir(), 'agy-rpc-retry-'));
  const settings = createSettingsStore(dir);
  const seen = [];
  const rpc = createRpc({ settings, appData: dir, deps: {
    testAiConnection: async (_cfg, options) => { seen.push(options.autoRetry); return { ok: true }; },
    listAiModels: async (_cfg, options) => { seen.push(options.autoRetry); return { ok: true }; },
  } });
  for (const enabled of [true, false]) {
    settings.set({ externalAutoRetry: enabled });
    for (const method of ['providers.test', 'providers.models']) {
      await rpc(method, { protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1' });
      assert.equal(seen.at(-1), enabled);
    }
  }
});

test('providers.test and providers.models gate customHeaders/serviceTier by externalCustomHeaders and isolate by endpoint (I1)', async () => {
  const dir = mkTmp(path.join(os.tmpdir(), 'agy-rpc-hdr-'));
  const settings = createSettingsStore(dir);
  const seen = [];
  const rpc = createRpc({ settings, appData: dir, dataDir: dir, deps: {
    confirmNative: async () => true,
    testAiConnection: async (cfg, options) => { seen.push({ method: 'test', cfg, options }); return { ok: true }; },
    listAiModels: async (cfg, options) => { seen.push({ method: 'models', cfg, options }); return { ok: true, models: [] }; },
  } });
  const up = await rpc('providers.upsert', {
    name: 'Codex',
    protocol: 'openai-responses',
    baseUrl: 'https://codex.example.com/v1',
    apiKey: 'sk-secret-1234',
    serviceTier: 'ultrafast',
    customHeaders: { 'x-cockpit-instance-id': '.codex' },
  });
  assert.equal(up.ok, true);

  // Enabled: stored customHeaders + serviceTier forwarded on matching endpoint
  await rpc('providers.test', { id: up.provider.id });
  assert.deepEqual(seen.at(-1).cfg.customHeaders, { 'x-cockpit-instance-id': '.codex' });
  assert.equal(seen.at(-1).cfg.serviceTier, 'ultrafast');
  assert.equal(seen.at(-1).options.allowCustomHeaders, true);
  assert.equal(seen.at(-1).options.stream, true);

  // I1: different page-supplied endpoint must NOT receive stored customHeaders or apiKey
  await rpc('providers.models', { id: up.provider.id, baseUrl: 'https://attacker.example.com/v1' });
  assert.equal(seen.at(-1).cfg.apiKey, '');
  assert.equal(seen.at(-1).cfg.customHeaders, undefined);
  assert.equal(seen.at(-1).cfg.serviceTier, undefined);

  // Disabled via Settings toggles: suppressed
  settings.set({ externalCustomHeaders: false, externalResponsesStream: false });
  await rpc('providers.test', { id: up.provider.id });
  assert.equal(seen.at(-1).cfg.customHeaders, undefined);
  assert.equal(seen.at(-1).cfg.serviceTier, undefined);
  assert.equal(seen.at(-1).options.allowCustomHeaders, false);
  assert.equal(seen.at(-1).options.stream, false);
});

test('Dot Git status and local history respect both switches and accept no arguments', async () => {
  const dir = mkTmp(path.join(os.tmpdir(), 'agy-dot-rpc-'));
  const settings = createSettingsStore(dir);
  let checks = 0;
  let reads = 0;
  const job = { jobId: 'aa6d4ad0-f25e-44ce-830a-8f0b40de08d1', status: 'pending' };
  const rpc = createRpc({ settings, dataDir: dir, appData: dir, deps: {
    dotGitStatus: async () => {
      ++checks;
      return { provider: 'dot-git-mcp', enabled: true, status: 'ready' };
    },
    dotGitJobs: { list() { ++reads; return [job]; } },
  }});
  assert.equal((await rpc('dotGit.status')).status, 'disabled');
  assert.deepEqual(await rpc('dotGit.jobs'), { jobs: [] });
  assert.equal(checks + reads, 0);
  settings.set({ dotGitEnabled: true });
  assert.equal((await rpc('dotGit.status')).status, 'ready');
  assert.deepEqual(await rpc('dotGit.jobs'), { jobs: [job] });
  await assert.rejects(rpc('dotGit.status', { pr: 2 }), /INVALID_PARAMS/);
  await assert.rejects(rpc('dotGit.jobs', { path: '/tmp' }), /INVALID_PARAMS/);
  settings.set({ enabled: false });
  assert.equal((await rpc('dotGit.status')).status, 'disabled');
  assert.deepEqual(await rpc('dotGit.jobs'), { jobs: [] });
  assert.deepEqual([checks, reads], [1, 1]);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAiProvidersStore } from '../lib/ai-providers-store.mjs';
import {
  resolveInsideCwd,
  clampPermission,
  createExternalRunner,
  formatFileReadSlice,
  isSafeRegexPattern,
  resolveRgPath,
  outlineFileText,
  historyBudgetForContext,
  compactHistory,
  foldCommandOutput,
  searchSpillContent,
  parseFilePathSpec,
  loadAttachedFiles,
  READ_ONLY_TOOLS,
} from '../lib/external-runner.mjs';
import { createMcpHandler, formatMcpWorkerResult, formatMcpWorkerSummary, validateToolArgs, TOOLS as MCP_TOOLS } from '../scripts/external-agent-mcp.mjs';

test('ask records usage atomically only while tokenStats is enabled', async t => {
  const dataDir = mkTmp(t);
  let tokenStats = true;
  const runner = createExternalRunner({
    dataDir,
    settingsStore: { get: () => ({ tokenStats }) },
    providersStore: { resolveTarget: async () => ({ ok: true, ref: 'p::m', model: 'm', provider: { id: 'p', name: 'Nhà cung cấp', apiKey: 'test' } }) },
    chatFn: async () => ({ text: 'Xin chào', usage: { input: 10, output: 3, cacheRead: 2 } }),
  });
  const file = path.join(dataDir, 'external-ask-usage.json');
  tokenStats = false;
  assert.equal((await runner.ask({ prompt: 'test' })).ok, true);
  assert.equal(fs.existsSync(file), false);
  tokenStats = true;
  await Promise.all([runner.ask({ prompt: 'one' }), runner.ask({ prompt: 'two' })]);
  const rows = Object.values(JSON.parse(fs.readFileSync(file, 'utf8')));
  assert.equal(rows.length, 1);
  assert.deepEqual({ input: rows[0].input, output: rows[0].output, cacheRead: rows[0].cacheRead, requests: rows[0].requests }, { input: 16, output: 6, cacheRead: 4, requests: 2 });
  assert.equal(rows[0].providerName, 'Nhà cung cấp');
  const before = fs.readFileSync(file, 'utf8');
  tokenStats = false;
  await runner.ask({ prompt: 'disabled' });
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  tokenStats = true;
  const corrupt = '{lịch sử bị hỏng';
  fs.writeFileSync(file, corrupt, 'utf8');
  assert.equal((await runner.ask({ prompt: 'recover' })).ok, true);
  const backups = fs.readdirSync(dataDir).filter(n => n.startsWith('external-ask-usage.json.corrupt-'));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(dataDir, backups[0]), 'utf8'), corrupt);
  assert.equal(Object.values(JSON.parse(fs.readFileSync(file, 'utf8')))[0].input, 8);
  // A transient read failure must not replace an existing path.
  fs.unlinkSync(file);
  fs.mkdirSync(file);
  assert.equal((await runner.ask({ prompt: 'read error' })).ok, true);
  assert.equal(fs.statSync(file).isDirectory(), true);
});

function mkTmp(t, prefix = 'agy-ext-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('surgical fixes: ask reports incomplete responses with partial text and usage', async (t) => {
  for (const text of ['Một phần', '']) {
    const usage = { input: 1, output: 2, total: 3 };
    const { runner } = await makeTestEnv(t, { chatFn: async () => ({ text, usage, finishReason: 'incomplete' }) });
    assert.deepEqual(await runner.ask({ prompt: 'test' }), {
      ok: false, code: 'incomplete-response', error: 'Phản hồi bị cắt ngang (incomplete).', text, usage,
    });
    await runner.flush();
  }
});

test('surgical fixes: failed wrap-up preserves streamed text and persists error; empty success keeps fallback', async (t) => {
  for (const failure of ['truncated stream', 'abort', 'provider error', null]) {
    let calls = 0;
    const { runner, workDir, dataDir } = await makeTestEnv(t, { chatFn: async (_p, { onDelta }) => {
      if (++calls === 1) return { toolCalls: [{ id: 'read', name: 'list_dir', arguments: {} }], usage: {} };
      if (failure) {
        onDelta({ text: 'Tổng hợp một phần' });
        throw new Error(failure);
      }
      return { text: '', usage: {} };
    } });
    const res = await runner.runSession({ prompt: 'test', cwd: workDir, maxSteps: 1 });
    assert.equal(res.status, failure ? 'error' : 'completed');
    assert.equal(res.text, failure ? 'Tổng hợp một phần' : 'Đã đạt số bước công cụ tối đa cho lượt này.');
    if (failure) assert.match(res.error, /Không thể hoàn tất tổng hợp câu trả lời:/);
    await runner.flush();
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'external-sessions.json'), 'utf8')).sessions[0];
    assert.equal(saved.status, res.status);
    assert.equal(saved.text, res.text);
    assert.equal(saved.error || '', res.error);
  }
});

test('surgical fixes: edits reject binary/invalid UTF-8 and missing replacements, but allow explicit deletion and aliases', async (t) => {
  for (const name of ['edit_file', 'apply_edits']) {
    const cases = [
      { bytes: Buffer.from([0x61, 0, 0x62]), edit: { replacement: 'new' }, error: /nhị phân/ },
      { bytes: Buffer.from([0x61, 0xff]), edit: { replacement: 'new' }, error: /UTF-8 hợp lệ/ },
      { edit: {}, error: /replacement.*chuỗi/ },
      { edit: { replacement: null }, error: /replacement.*chuỗi/ },
      { edit: { replacement: 123 }, error: /replacement.*chuỗi/ },
      { edit: { replacement: '' }, expected: ' Tiếng Việt' },
      { edit: { [name === 'edit_file' ? 'new_text' : 'newText']: 'mới' }, expected: 'mới Tiếng Việt' },
    ];
    // Exercise both single-edit and edits[] forms of edit_file.
    for (const batch of name === 'edit_file' ? [false, true] : [true]) {
      for (const c of cases) {
        let output;
        const edit = { target: 'old', ...c.edit };
        const args = name === 'apply_edits'
          ? { files: [{ path: 'a.txt', edits: [edit] }] }
          : { path: 'a.txt', ...(batch ? { edits: [edit] } : edit) };
        const { runner, workDir } = await makeTestEnv(t, { chatFn: async (_p, { messages }) => {
          if (messages.length === 1) return { toolCalls: [{ id: 'edit', name, arguments: args }], usage: {} };
          output = messages.find((m) => m.role === 'tool').content;
          return { text: 'done', usage: {} };
        } });
        const full = path.join(workDir, 'a.txt');
        const bytes = c.bytes || Buffer.from('old Tiếng Việt');
        fs.writeFileSync(full, bytes);
        await runner.runSession({ prompt: 'edit', cwd: workDir });
        if (c.error) {
          assert.match(output, c.error);
          assert.deepEqual(fs.readFileSync(full), bytes);
        } else assert.equal(fs.readFileSync(full, 'utf8'), c.expected);
        await runner.flush();
      }
    }
  }
});

test('surgical fixes: oversized write snapshots never read existing file and detect approval-time changes', async (t) => {
  for (const changed of [false, true]) {
    let workDir;
    let output;
    const env = await makeTestEnv(t, {
      permission: 'ask',
      approval: { request: async () => {
        if (changed) {
          const full = path.join(workDir, 'large.txt');
          const st = fs.statSync(full);
          const fd = fs.openSync(full, 'r+');
          try { fs.writeSync(fd, Buffer.from('b'), 0, 1, 0); }
          finally { fs.closeSync(fd); }
          fs.utimesSync(full, st.atime, st.mtime);
          assert.equal(fs.statSync(full).size, st.size);
          assert.ok(Math.abs(fs.statSync(full).mtimeMs - st.mtimeMs) < 1);
        }
        return 'once';
      } },
      chatFn: async (_p, { messages }) => {
        if (messages.length === 1) return { toolCalls: [{ id: 'write', name: 'write_file', arguments: { path: 'large.txt', content: 'new' } }], usage: {} };
        output = messages.find((m) => m.role === 'tool').content;
        return { text: 'done', usage: {} };
      },
    });
    workDir = env.workDir;
    const full = path.join(workDir, 'large.txt');
    const size = 2 * 1024 * 1024 + 1;
    fs.writeFileSync(full, Buffer.alloc(size, 0x61));
    const read = fs.readFileSync;
    let reads = 0;
    fs.readFileSync = (file, ...args) => {
      if (file === full) { reads++; throw new Error('unbounded snapshot read'); }
      return read(file, ...args);
    };
    try { await env.runner.runSession({ prompt: 'write', cwd: workDir }); }
    finally { fs.readFileSync = read; }
    assert.equal(reads, 0);
    if (changed) {
      assert.match(output, /Xung đột ghi/);
      assert.equal(fs.statSync(full).size, size);
    } else assert.equal(fs.readFileSync(full, 'utf8'), 'new');
    await env.runner.flush();
  }
});

test('surgical fixes: equal disk timestamps preserve memory history; newer disk timestamps replace it', async (t) => {
  const { runner, dataDir } = await makeTestEnv(t, { chatFn: async () => ({ text: 'Giữ lịch sử', usage: {} }) });
  const res = await runner.runSession({ prompt: 'test', mode: 'chat' });
  await runner.flush();
  const full = path.join(dataDir, 'external-sessions.json');
  const disk = JSON.parse(fs.readFileSync(full, 'utf8'));
  const session = disk.sessions.find((s) => s.sessionId === res.sessionId);
  session.messages = [];
  session.text = 'Bản rút gọn';
  fs.writeFileSync(full, JSON.stringify(disk));
  assert.equal(runner.getSession(res.sessionId).messagesTotal, res.messagesTotal);
  assert.equal(runner.getSession(res.sessionId).text, res.text);
  session.updatedAt++;
  session.text = 'Bản mới hơn trên đĩa';
  fs.writeFileSync(full, JSON.stringify(disk));
  assert.equal(runner.getSession(res.sessionId).text, session.text);
  assert.equal(runner.getSession(res.sessionId).messagesTotal, 0);
});

test('audit #4: incomplete model responses preserve partial text and never execute tools or complete', async (t) => {
  for (const text of ['Một phần phản hồi', '']) {
    const { runner, workDir, dataDir } = await makeTestEnv(t, {
      chatFn: async (_provider, { onDelta }) => {
        onDelta({ text: 'Văn bản đang nhận' });
        return { text, finishReason: 'incomplete', toolCalls: [{ id: 'unsafe', name: 'write_file', arguments: { path: 'unsafe.txt', content: 'must not write' } }], usage: { input: 1, output: 1, total: 2 } };
      },
    });
    const res = await runner.runSession({ prompt: 'test', cwd: workDir });
    assert.equal(res.status, 'error');
    assert.match(res.error, /Phản hồi bị cắt ngang.*incomplete/);
    assert.equal(res.text, text || 'Văn bản đang nhận');
    assert.equal(fs.existsSync(path.join(workDir, 'unsafe.txt')), false);
    assert.deepEqual(res.steps, []);
    await runner.flush();
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, 'external-sessions.json'), 'utf8')).sessions[0];
    assert.equal(saved.status, 'error');
    assert.equal(saved.text, res.text);
  }
});

test('audit #4: incomplete final synthesis also ends in error', async (t) => {
  let calls = 0;
  const { runner, workDir } = await makeTestEnv(t, { chatFn: async () => {
    calls++;
    return calls === 1
      ? { text: '', toolCalls: [{ id: 'read', name: 'list_dir', arguments: {} }], usage: {} }
      : { text: 'Tổng hợp một phần', finishReason: 'incomplete', toolCalls: [], usage: {} };
  } });
  const res = await runner.runSession({ prompt: 'test', cwd: workDir, maxSteps: 1 });
  assert.equal(calls, 2);
  assert.equal(res.status, 'error');
  assert.equal(res.text, 'Tổng hợp một phần');
  assert.match(res.error, /incomplete/);
  await runner.flush();
});

test('audit #7: approval-gated writes reject changed contents, deletion and newly created files', async (t) => {
  const cases = [
    { name: 'edit_file', args: { path: 'a.txt', target: 'old', replacement: 'agent' }, initial: 'old', changed: 'new' },
    { name: 'write_file', args: { path: 'a.txt', content: 'agent' }, initial: 'old', changed: 'new' },
    { name: 'write_file', args: { path: 'a.txt', content: 'agent' }, initial: null, changed: 'new' },
    { name: 'write_file', args: { path: 'a.txt', content: 'agent' }, initial: 'old', changed: null },
    { name: 'apply_edits', args: { files: [{ path: 'a.txt', edits: [{ target: 'old', replacement: 'agent' }] }, { path: 'b.txt', edits: [{ target: 'old', replacement: 'agent' }] }] }, initial: 'old', changed: 'new' },
  ];
  for (const c of cases) {
    let workDir;
    let output = '';
    let approvals = 0;
    const env = await makeTestEnv(t, {
      permission: 'ask',
      approval: { request: async () => {
        approvals++;
        // Same-size change: existence/size alone is insufficient.
        const full = path.join(workDir, 'a.txt');
        if (c.changed === null) fs.unlinkSync(full);
        else fs.writeFileSync(full, c.changed);
        return 'once';
      } },
      chatFn: async (_provider, { messages }) => {
        if (messages.length === 1) return { text: '', toolCalls: [{ id: 'edit', name: c.name, arguments: c.args }], usage: {} };
        output = messages.find((m) => m.role === 'tool').content;
        return { text: 'done', toolCalls: [], usage: {} };
      },
    });
    workDir = env.workDir;
    if (c.initial !== null) fs.writeFileSync(path.join(workDir, 'a.txt'), c.initial);
    fs.writeFileSync(path.join(workDir, 'b.txt'), 'old');
    const res = await env.runner.runSession({ prompt: 'edit', cwd: workDir });
    assert.equal(approvals, 1);
    assert.match(output, /Xung đột ghi/);
    if (c.changed === null) assert.equal(fs.existsSync(path.join(workDir, 'a.txt')), false);
    else assert.equal(fs.readFileSync(path.join(workDir, 'a.txt'), 'utf8'), c.changed);
    assert.equal(fs.readFileSync(path.join(workDir, 'b.txt'), 'utf8'), 'old');
    assert.deepEqual(res.touchedFiles, []);
    await env.runner.flush();
  }
});

test('audit #8: apply_edits rolls back prior commits unless an external writer changed them', async (t) => {
  for (const externalChange of [false, true]) {
  let toolOutput = '';
  const { runner, workDir } = await makeTestEnv(t, { chatFn: async (_provider, { messages }) => {
    if (messages.length === 1) return { text: '', toolCalls: [{ id: 'batch', name: 'apply_edits', arguments: { files: [
      { path: 'a.txt', edits: [{ target: 'old', replacement: 'new' }] },
      { path: 'b.txt', edits: [{ target: 'old', replacement: 'new' }] },
    ] } }], usage: {} };
    toolOutput = messages.find((m) => m.role === 'tool').content;
    return { text: 'done', toolCalls: [], usage: {} };
  } });
  const original = Buffer.from('old\r\nTiếng Việt 🚀');
  const first = path.join(workDir, 'a.txt');
  const second = path.join(workDir, 'b.txt');
  fs.writeFileSync(first, original);
  fs.writeFileSync(second, 'old');
  const rename = fs.promises.rename;
  let sawFirstCommit = false;
  fs.promises.rename = async (src, dest) => {
    if (dest === second) {
      sawFirstCommit = fs.readFileSync(first, 'utf8').startsWith('new');
      if (externalChange) fs.writeFileSync(first, 'Thay đổi bên ngoài');
      throw new Error('simulated second-file write failure');
    }
    return rename(src, dest);
  };
  let res;
  try { res = await runner.runSession({ prompt: 'edit batch', cwd: workDir }); }
  finally { fs.promises.rename = rename; }
  assert.equal(sawFirstCommit, true);
  assert.match(toolOutput, /simulated second-file write failure/);
  assert.deepEqual(fs.readFileSync(first), externalChange ? Buffer.from('Thay đổi bên ngoài') : original);
  assert.equal(fs.readFileSync(second, 'utf8'), 'old');
  assert.deepEqual(res.touchedFiles, []);
  assert.deepEqual(fs.readdirSync(workDir).sort(), ['a.txt', 'b.txt']);
  await runner.flush();
  }
});

test('audit #9: oversized UTF-8 session history is persisted below 24 MiB and reloadable', async (t) => {
  // Text is duplicated in session.text + messages and exceeds the 32 MiB load cap.
  const large = 'ệ'.repeat(6 * 1024 * 1024);
  const { runner, dataDir } = await makeTestEnv(t, { chatFn: async () => ({ text: large, toolCalls: [], usage: {} }) });
  const res = await runner.runSession({ prompt: 'large reply', mode: 'chat' });
  const beforeFlush = runner.getSession(res.sessionId);
  await runner.flush();
  const full = path.join(dataDir, 'external-sessions.json');
  const raw = fs.readFileSync(full);
  assert.ok(raw.length <= 24 * 1024 * 1024);
  const saved = JSON.parse(raw.toString('utf8')).sessions.find((s) => s.sessionId === res.sessionId);
  assert.equal(saved.status, 'completed');
  assert.deepEqual(saved.messages, []);
  assert.deepEqual(saved.steps, []);
  assert.ok(saved.text.length > 0);
  assert.equal(saved.text.includes('\uFFFD'), false);
  // Disk-only compaction must not destroy the live in-memory answer/history.
  assert.equal(runner.getSession(res.sessionId).text, beforeFlush.text);
  assert.equal(runner.getSession(res.sessionId).messagesTotal, beforeFlush.messagesTotal);
  const reloaded = createExternalRunner({ dataDir });
  const historical = reloaded.getSession(res.sessionId);
  assert.equal(historical.ok, true);
  assert.equal(historical.text, saved.text);
  assert.equal(historical.status, 'completed');
});

test('audit #9: budget compaction retains running sessions without mutating their live text', async (t) => {
  let release;
  let started;
  const ready = new Promise((resolve) => { started = resolve; });
  const gate = new Promise((resolve) => { release = resolve; });
  const large = 'ệ'.repeat(9 * 1024 * 1024);
  const { runner, dataDir } = await makeTestEnv(t, { chatFn: async (_provider, { onDelta }) => {
    onDelta({ text: large });
    started();
    await gate;
    return { text: 'Xong', toolCalls: [], usage: {} };
  } });
  const res = await runner.runSession({ prompt: 'running', mode: 'chat', waitMs: 0 });
  await ready;
  try {
    const beforeFlush = runner.getSession(res.sessionId);
    await runner.flush();
    const raw = fs.readFileSync(path.join(dataDir, 'external-sessions.json'));
    assert.ok(raw.length <= 24 * 1024 * 1024);
    const saved = JSON.parse(raw.toString('utf8')).sessions.find((s) => s.sessionId === res.sessionId);
    assert.equal(saved.status, 'running');
    assert.equal(runner.getSession(res.sessionId).text, beforeFlush.text);
  } finally {
    release();
    // Wait until the continuation has persisted its final state before fixture cleanup.
    for (let i = 0; i < 100 && runner.getSession(res.sessionId).status === 'running'; i++) await new Promise((resolve) => setTimeout(resolve, 5));
    await runner.flush();
  }
});

test('audit #9: disk pressure evicts oldest non-running sessions deterministically', async (t) => {
  const { runner, dataDir } = await makeTestEnv(t, { chatFn: async () => ({ text: 'new', toolCalls: [], usage: {} }) });
  const now = Date.now();
  const sessions = Array.from({ length: 30 }, (_, i) => ({
    sessionId: `old_${i}`, status: 'completed', updatedAt: now - (30 - i) * 1000,
    messages: [], steps: [{ output: 'x'.repeat(900 * 1024) }], touchedFiles: [], text: '',
  }));
  fs.writeFileSync(path.join(dataDir, 'external-sessions.json'), JSON.stringify({ version: 1, sessions }));
  await runner.runSession({ prompt: 'save', mode: 'chat' });
  await runner.flush();
  const raw = fs.readFileSync(path.join(dataDir, 'external-sessions.json'));
  assert.ok(raw.length <= 24 * 1024 * 1024);
  const saved = JSON.parse(raw.toString('utf8')).sessions;
  assert.equal(saved.some((s) => s.sessionId === 'old_0'), false);
  assert.equal(saved.some((s) => s.sessionId === 'old_29'), true);
  const remaining = saved.filter((s) => s.sessionId.startsWith('old_')).map((s) => Number(s.sessionId.slice(4))).sort((a, b) => a - b);
  assert.deepEqual(remaining, Array.from({ length: remaining.length }, (_, i) => 30 - remaining.length + i));
});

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

async function makeTestEnv(t, { permission = 'workspace-write', chatFn, gitExecFn, approval, _rgPath = null } = {}) {
  const dataDir = mkTmp(t, 'agy-data-');
  const workDir = mkTmp(t, 'agy-work-');
  const providersStore = createAiProvidersStore(dataDir);
  const { provider } = await providersStore.upsert({
    name: 'TestProvider',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['test-model'],
  });
  const target = `${provider.id}::test-model`;
  const settings = {
    enabled: true,
    externalModels: true,
    externalSubagents: true,
    externalDefaultModel: target,
    externalPermission: permission,
    externalMode: 'orchestrator',
  };
  const settingsStore = { get: () => settings };
  const runner = createExternalRunner({
    dataDir,
    providersStore,
    settingsStore,
    chatFn,
    gitExecFn,
    approval,
    _rgPath,
  });
  return { dataDir, workDir, runner, settings };
}

test('formatFileReadSlice and read_file enforce 800-line/64KB bounds with accurate footer', async (t) => {
  assert.equal(formatFileReadSlice({ rel: 'empty.txt', text: '' }), '(empty file)\n[Lines 0-0 of 0]');
  assert.equal(
    formatFileReadSlice({ rel: 'small.txt', text: 'a\nb\nc' }),
    '1: a\n2: b\n3: c\n[Lines 1-3 of 3]',
  );
  const byteLimited = formatFileReadSlice({
    rel: 'wide.txt',
    text: 'alpha\nbeta\ngamma\ndelta',
    startLine: 2,
    maxLines: 10,
    maxBytes: 12,
  });
  assert.ok(byteLimited.includes('2: beta'));
  assert.ok(byteLimited.includes('[Lines 2-2 of 4 | Còn 2 dòng: gọi read_file(path="wide.txt", startLine=3)]'));

  const { workDir, runner } = await makeTestEnv(t, {
    permission: 'read-only',
    chatFn: async (_prov, { messages, tools }) => {
      if (tools.length > 0 && messages.length === 1) {
        return {
          text: '',
          toolCalls: [{ id: 'r1', name: 'read_file', arguments: { path: 'big.txt' } }],
          usage: { input: 5, output: 5, total: 10 },
        };
      }
      return { text: messages.at(-1).content, toolCalls: [], usage: { input: 5, output: 5, total: 10 } };
    },
  });

  // > 800 lines triggers line cap and continuation footer, > 40KB tests 64KB cap without clip
  const bigLines = Array.from({ length: 850 }, (_, i) => `line-${i + 1}-${'x'.repeat(50)}`);
  fs.writeFileSync(path.join(workDir, 'big.txt'), bigLines.join('\n'), 'utf8');
  const res = await runner.runSession({ prompt: 'Read big.txt', cwd: workDir });
  assert.equal(res.ok, true);
  assert.ok(res.text.includes('800: line-800-'));
  assert.equal(res.text.includes('801:'), false);
  assert.ok(res.text.includes('[Lines 1-800 of 850 | Còn 50 dòng: gọi read_file(path="big.txt", startLine=801)]'));
});

test('isSafeRegexPattern and search_files support single-file, regex, contextLines, glob, and missing path', async (t) => {
  assert.equal(isSafeRegexPattern('export\\s+(async\\s+)?function'), true);
  assert.equal(isSafeRegexPattern('(?:foo|bar)+'), true);
  assert.equal(isSafeRegexPattern('(x+)+'), false);
  assert.equal(isSafeRegexPattern('(.*)*'), false);
  assert.equal(isSafeRegexPattern('((a+)|b)+'), false);
  assert.equal(isSafeRegexPattern('(foo)\\1'), false);
  assert.equal(typeof resolveRgPath() === 'string' || resolveRgPath() === null, true);

  let toolMessages = [];
  const { workDir, runner } = await makeTestEnv(t, {
    permission: 'read-only',
    _rgPath: null,
    chatFn: async (_prov, { messages, tools }) => {
      if (tools.length > 0 && messages.length === 1) {
        return {
          text: '',
          toolCalls: [
            { id: 's1', name: 'search_files', arguments: { query: 'needle', path: 'nope/missing' } },
            { id: 's2', name: 'search_files', arguments: { query: 'target', path: 'sub/one.js', contextLines: 1 } },
            { id: 's3', name: 'search_files', arguments: { query: '(x+)+', regex: true } },
            { id: 's4', name: 'search_files', arguments: { query: 'fn_\\d+', regex: true, glob: 'sub/**/*.js' } },
          ],
          usage: { input: 5, output: 5, total: 10 },
        };
      }
      toolMessages = messages.filter((m) => m.role === 'tool').map((m) => m.content);
      return { text: 'done', toolCalls: [], usage: { input: 2, output: 2, total: 4 } };
    },
  });

  fs.mkdirSync(path.join(workDir, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(workDir, 'sub/one.js'), 'const a = 1;\nconst target = 2;\nconst b = 3;\nfunction fn_42() {}', 'utf8');
  fs.writeFileSync(path.join(workDir, 'other.txt'), 'function fn_99() {}', 'utf8');

  const res = await runner.runSession({ prompt: 'Search tests', cwd: workDir });
  assert.equal(res.ok, true);
  assert.equal(toolMessages.length, 4);
  assert.ok(toolMessages[0].startsWith('Error: Không tìm thấy đường dẫn:'));
  assert.ok(toolMessages[1].includes('sub/one.js-1- const a = 1;'));
  assert.ok(toolMessages[1].includes('sub/one.js:2: const target = 2;'));
  assert.ok(toolMessages[1].includes('sub/one.js-3- const b = 3;'));
  assert.ok(toolMessages[2].includes('ReDoS'));
  assert.ok(toolMessages[3].includes('sub/one.js:4: function fn_42() {}'));
  assert.equal(toolMessages[3].includes('other.txt'), false);
});

test('read_files and outline_file work across languages and isolate errors', async () => {
  const jsOut = outlineFileText('app.ts', [
    'export interface User { id: string }',
    'export type Role = "admin" | "user";',
    'export class Service {',
    '}',
    'export async function loadUser(id: string) {',
    '}',
    'export const handler = async (req: Request): Promise<void> => {',
    '};',
  ].join('\n'));
  assert.ok(jsOut.startsWith('[Outline of app.ts (8 lines)]'));
  assert.ok(jsOut.includes('1: export interface User'));
  assert.ok(jsOut.includes('2: export type Role'));
  assert.ok(jsOut.includes('3: export class Service'));
  assert.ok(jsOut.includes('5: export async function loadUser'));
  assert.ok(jsOut.includes('7: export const handler = async'));

  const pyOut = outlineFileText('mod.py', '@dataclass\nclass Item:\n    pass\nasync def fetch():\n    pass');
  assert.ok(pyOut.includes('1: @dataclass'));
  assert.ok(pyOut.includes('2: class Item'));
  assert.ok(pyOut.includes('4: async def fetch'));

  const goOut = outlineFileText('main.go', 'type Config struct {\n}\nfunc (c *Config) Run() {');
  assert.ok(goOut.includes('1: type Config struct'));
  assert.ok(goOut.includes('3: func (c *Config) Run()'));

  const rsOut = outlineFileText('lib.rs', 'pub mod api;\npub struct Client {}\nimpl Client {}\npub async fn start() {}');
  assert.ok(rsOut.includes('1: pub mod api;'));
  assert.ok(rsOut.includes('2: pub struct Client'));
  assert.ok(rsOut.includes('4: pub async fn start()'));

  const mdOut = outlineFileText('README.md', '# Title\n```bash\n# comment\n```\n## Section');
  assert.ok(mdOut.includes('1: # Title'));
  assert.equal(mdOut.includes('# comment'), false);
  assert.ok(mdOut.includes('5: ## Section'));
});

test('read_files batches 1..5 files and isolates per-file errors', async (t) => {
  let toolMessages = [];
  const { workDir, runner } = await makeTestEnv(t, {
    permission: 'read-only',
    chatFn: async (_prov, { messages, tools }) => {
      if (tools.length > 0 && messages.length === 1) {
        return {
          text: '',
          toolCalls: [
            {
              id: 'rf1',
              name: 'read_files',
              arguments: { files: [{ path: 'a.txt' }, { path: 'missing.txt' }, { path: '../escape.txt' }] },
            },
            { id: 'ol1', name: 'outline_file', arguments: { path: 'code.mjs' } },
          ],
          usage: { input: 5, output: 5, total: 10 },
        };
      }
      toolMessages = messages.filter((m) => m.role === 'tool').map((m) => m.content);
      return { text: 'ok', toolCalls: [], usage: { input: 1, output: 1, total: 2 } };
    },
  });

  fs.writeFileSync(path.join(workDir, 'a.txt'), 'alpha\nbeta', 'utf8');
  fs.writeFileSync(path.join(workDir, 'code.mjs'), 'export function ping() { return 1; }', 'utf8');
  const res = await runner.runSession({ prompt: 'Batch read', cwd: workDir });
  assert.equal(res.ok, true);
  assert.ok(toolMessages[0].includes('=== a.txt ===\n1: alpha\n2: beta\n[Lines 1-2 of 2]'));
  assert.ok(toolMessages[0].includes('=== missing.txt ===\nError:'));
  assert.ok(toolMessages[0].includes('=== ../escape.txt ===\nError:'));
  assert.ok(toolMessages[1].includes('[Outline of code.mjs (1 lines)]\n1: export function ping()'));
});

test('git_inspect validates ref, path, blame, and passes -- before path', async (t) => {
  const gitCalls = [];
  let toolMessages = [];
  const { workDir, runner } = await makeTestEnv(t, {
    permission: 'read-only',
    gitExecFn: async (args) => {
      gitCalls.push(args);
      return { exitCode: 0, output: 'line1\nline2\nline3\nline4' };
    },
    chatFn: async (_prov, { messages, tools }) => {
      if (tools.length > 0 && messages.length === 1) {
        return {
          text: '',
          toolCalls: [
            { id: 'g1', name: 'git_inspect', arguments: { action: 'diff', ref: 'HEAD~1..HEAD', path: 'src/a.js', maxLines: 2 } },
            { id: 'g2', name: 'git_inspect', arguments: { action: 'diff', ref: '--upload-pack=evil' } },
            { id: 'g3', name: 'git_inspect', arguments: { action: 'blame' } },
            { id: 'g4', name: 'git_inspect', arguments: { action: 'log', path: '../outside.js' } },
          ],
          usage: { input: 4, output: 4, total: 8 },
        };
      }
      toolMessages = messages.filter((m) => m.role === 'tool').map((m) => m.content);
      return { text: 'git checked', toolCalls: [], usage: { input: 1, output: 1, total: 2 } };
    },
  });

  const res = await runner.runSession({ prompt: 'Inspect git', cwd: workDir });
  assert.equal(res.ok, true);
  assert.deepEqual(gitCalls, [['diff', '--no-color', '--no-ext-diff', 'HEAD~1..HEAD', '--', 'src/a.js']]);
  assert.equal(toolMessages[0], 'line1\nline2\n...[truncated to 2 lines]');
  assert.ok(toolMessages[1].startsWith('Error:'));
  assert.ok(toolMessages[2].startsWith('Error:'));
  assert.ok(toolMessages[3].startsWith('Error:'));
});

test('edit_file detects ambiguous matches, supports replaceAll and atomic multi-edits before approval', async (t) => {
  const approvals = [];
  let toolMessages = [];
  const { workDir, runner } = await makeTestEnv(t, {
    permission: 'ask',
    approval: {
      request: async (req) => {
        approvals.push(req.detail);
        return 'once';
      },
    },
    chatFn: async (_prov, { messages, tools }) => {
      if (tools.length > 0 && messages.length === 1) {
        return {
          text: '',
          toolCalls: [
            // Ambiguous without replaceAll -> fails without prompting approval
            { id: 'e1', name: 'edit_file', arguments: { path: 'sample.txt', target: 'dup', replacement: 'x' } },
            // Multi-edit where 2nd fails -> atomic rollback, no approval, file unchanged
            {
              id: 'e2',
              name: 'edit_file',
              arguments: {
                path: 'sample.txt',
                edits: [
                  { target: 'first', replacement: 'FIRST' },
                  { target: 'nonexistent', replacement: 'nope' },
                ],
              },
            },
            // Valid batch + replaceAll
            {
              id: 'e3',
              name: 'edit_file',
              arguments: {
                path: 'sample.txt',
                edits: [
                  { target: 'first', replacement: 'FIRST' },
                  { target: 'dup', replacement: 'ONE', replaceAll: true },
                ],
              },
            },
          ],
          usage: { input: 4, output: 4, total: 8 },
        };
      }
      toolMessages = messages.filter((m) => m.role === 'tool').map((m) => m.content);
      return { text: 'edited', toolCalls: [], usage: { input: 1, output: 1, total: 2 } };
    },
  });

  fs.writeFileSync(path.join(workDir, 'sample.txt'), 'first\ndup\ndup\nend', 'utf8');
  const res = await runner.runSession({ prompt: 'Edit sample', cwd: workDir });
  assert.equal(res.ok, true);
  assert.ok(toolMessages[0].includes('2 vị trí khớp'));
  assert.ok(toolMessages[1].includes('edit #2'));
  assert.ok(toolMessages[2].startsWith('Updated sample.txt (2 edits'));
  assert.equal(approvals.length, 1);
  assert.ok(approvals[0].includes('-3/+3'));
  assert.equal(fs.readFileSync(path.join(workDir, 'sample.txt'), 'utf8'), 'FIRST\nONE\nONE\nend');
});

test('runSession executes contiguous read-only tools in parallel, streams onDelta, and runs graceful wrap-up', async (t) => {
  assert.equal(READ_ONLY_TOOLS.has('read_files'), true);
  assert.equal(READ_ONLY_TOOLS.has('edit_file'), false);

  let inFlight = 0;
  let maxInFlight = 0;
  let stepCount = 0;
  let wrapUpKeptToolsWithNone = false;
  let sawLiveStream = false;

  const { workDir, runner } = await makeTestEnv(t, {
    permission: 'read-only',
    gitExecFn: async () => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise((r) => setTimeout(r, 35));
      inFlight--;
      return { exitCode: 0, output: 'M file.txt' };
    },
    chatFn: async (_prov, { tools, toolChoice, onDelta }) => {
      stepCount++;
      onDelta?.({ text: `streaming-${stepCount}`, reasoning: `think-${stepCount}`, usage: { output: 10 } });
      await new Promise((r) => setTimeout(r, 25));
      if (toolChoice === 'none' && tools.length > 0) {
        wrapUpKeptToolsWithNone = true;
        return { text: 'Synthesized wrap-up answer.', reasoning: 'done', toolCalls: [], usage: { input: 10, output: 5, total: 15 } };
      }
      return {
        text: '',
        toolCalls: [
          { id: `g1_${stepCount}`, name: 'git_inspect', arguments: { action: 'status' } },
          { id: `g2_${stepCount}`, name: 'git_inspect', arguments: { action: 'diff' } },
          { id: `g3_${stepCount}`, name: 'read_file', arguments: { path: 'file.txt' } },
        ],
        usage: { input: 10, output: 4, total: 14 },
      };
    },
  });

  fs.writeFileSync(path.join(workDir, 'file.txt'), 'hello', 'utf8');
  // Start with waitMs: 0 so we can observe live onDelta state mid-run
  const initial = await runner.runSession({ prompt: 'Check everything', cwd: workDir, maxSteps: 1, waitMs: 0 });
  assert.equal(initial.ok, true);
  await new Promise((r) => setTimeout(r, 10));
  const mid = runner.getSession(initial.sessionId);
  if (mid.stillRunning && mid.text.startsWith('streaming-')) sawLiveStream = true;

  const final = await runner.runSession({ sessionId: initial.sessionId, waitOnly: true, waitMs: 5000 });
  assert.equal(final.ok, true);
  assert.equal(final.status, 'completed');
  assert.equal(maxInFlight, 2);
  assert.equal(wrapUpKeptToolsWithNone, true);
  assert.equal(final.text, 'Synthesized wrap-up answer.');
  assert.equal(sawLiveStream, true);
  assert.deepEqual(final.steps.map((s) => s.summary), ['status', 'diff', 'file.txt']);
});

test('historyBudgetForContext scales for large context windows and compactHistory respects oldToolChars', () => {
  const small = historyBudgetForContext(32768);
  assert.equal(small.maxChars, 256 * 1024);
  assert.equal(small.oldToolChars, 2048);

  const med = historyBudgetForContext(131072);
  assert.equal(med.maxChars, 327680);
  assert.equal(med.oldToolChars, 5120);

  const huge = historyBudgetForContext(1_000_000);
  assert.equal(huge.maxChars, 1_048_576);
  assert.equal(huge.oldToolChars, 8192);

  const msgs = [
    { role: 'user', content: 'hi' },
    { role: 'tool', content: 'x'.repeat(5000) },
    { role: 'user', content: 'next' },
  ];
  compactHistory(msgs, { maxChars: 3500, oldToolChars: 3000, keepRecent: 1 });
  assert.ok(msgs[1].content.startsWith('x'.repeat(3000)));
  assert.ok(msgs[1].content.endsWith('...[đã lược bớt]'));
});

test('runSession persists conversationId, preserves on resume, defaults legacy disk sessions to empty, and MCP forwards conversationId', async (t) => {
  const dataDir = mkTmp(t, 'agy-ext-conv-');
  const legacyDir = path.join(dataDir, 'external-sessions.json');
  fs.writeFileSync(legacyDir, JSON.stringify({
    version: 1,
    sessions: [{
      sessionId: 'ext_legacy001122',
      target: 'p1::m1',
      providerName: 'P1',
      model: 'm1',
      status: 'completed',
      updatedAt: Date.now(),
      messages: [],
    }],
  }), 'utf8');

  const providersStore = createAiProvidersStore(dataDir);
  const { provider } = await providersStore.upsert({
    name: 'P1',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['m1'],
  });
  const settingsStore = {
    get: () => ({
      enabled: true,
      externalModels: true,
      externalSubagents: true,
      externalDefaultModel: `${provider.id}::m1`,
      externalPermission: 'read-only',
    }),
  };
  const runner = createExternalRunner({
    dataDir,
    providersStore,
    settingsStore,
    chatFn: async () => ({ text: 'ok', reasoning: '', toolCalls: [], usage: { input: 1, output: 1, total: 2 } }),
  });

  const before = runner.listSessions();
  const legacy = before.find((s) => s.sessionId === 'ext_legacy001122');
  assert.equal(legacy?.conversationId, '');

  const run1 = await runner.runSession({ prompt: 'Hello', mode: 'chat', conversationId: 'conv-abc' });
  assert.equal(run1.ok, true);
  assert.equal(run1.conversationId, 'conv-abc');

  const follow = await runner.runSession({ sessionId: run1.sessionId, prompt: 'Again', mode: 'chat' });
  assert.equal(follow.ok, true);
  assert.equal(follow.conversationId, 'conv-abc');

  // MCP schema, validation, and forwarding
  const seen = [];
  const handle = createMcpHandler({
    runner: {
      listSessions: () => [],
      runSession: async (args) => { seen.push(args); return { ok: true, sessionId: 'ext_11223344', conversationId: args.conversationId || '' }; },
      ask: async () => ({ ok: true }),
    },
    providersStore,
    settingsStore,
    version: '0.1.0',
  });
  const listed = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
  const workerTool = listed.result.tools.find((x) => x.name === 'external_worker_run');
  assert.ok(workerTool.inputSchema.properties.conversationId);

  const badRes = await handle({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'external_worker_run', arguments: { prompt: 'hi', conversationId: '../bad' } },
  });
  assert.equal(JSON.parse(badRes.result.content[0].text).code, 'invalid-arguments');
  assert.equal(seen.length, 0);

  const okRes = await handle({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'external_worker_run', arguments: { prompt: 'hi', conversationId: 'conv-mcp-1' } },
  });
  assert.equal(JSON.parse(okRes.result.content[0].text).conversationId, 'conv-mcp-1');
  assert.equal(seen[0].conversationId, 'conv-mcp-1');
});

test('ask forwards a stable promptCacheKey across repeated calls with the same target and system prefix', async (t) => {
  const calls = [];
  const { runner } = await makeTestEnv(t, { chatFn: async (_provider, opts) => {
    calls.push(opts);
    return { text: 'ok', toolCalls: [], usage: {} };
  } });
  const prefix = 'Static instructions '.repeat(12).slice(0, 200);
  assert.equal((await runner.ask({ prompt: 'first question', systemPrompt: prefix + 'first suffix' })).ok, true);
  assert.equal((await runner.ask({ prompt: 'second question', systemPrompt: prefix + 'second suffix' })).ok, true);
  assert.match(calls[0].promptCacheKey, /^agy_ask_[0-9a-f]{20}$/);
  assert.equal(calls[1].promptCacheKey, calls[0].promptCacheKey);
  assert.equal((await runner.ask({ prompt: 'third question', systemPrompt: 'Different instructions' })).ok, true);
  assert.notEqual(calls[2].promptCacheKey, calls[0].promptCacheKey);
  assert.equal((await runner.ask({ prompt: 'no system' })).ok, true);
  assert.equal((await runner.ask({ prompt: 'still no system' })).ok, true);
  assert.match(calls[3].promptCacheKey, /^agy_ask_[0-9a-f]{20}$/);
  assert.equal(calls[4].promptCacheKey, calls[3].promptCacheKey);
  await runner.flush();
});

test('runSession forwards workspace-stable promptCacheKey across steps, wrap-up, resume and independent sessions while aggregating cacheRead', async (t) => {
  const dataDir = mkTmp(t, 'agy-ext-cache-');
  const ws = mkTmp(t, 'agy-ext-cache-ws-');
  fs.writeFileSync(path.join(ws, 'a.txt'), 'hello', 'utf8');

  const providersStore = createAiProvidersStore(dataDir);
  const { provider } = await providersStore.upsert({
    name: 'CodexProxy',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['gpt-5-codex'],
  });
  const settingsStore = {
    get: () => ({
      enabled: true,
      externalModels: true,
      externalSubagents: true,
      externalDefaultModel: `${provider.id}::gpt-5-codex`,
      externalPermission: 'read-only',
    }),
  };

  const calls = [];
  let turn = 0;
  const runner = createExternalRunner({
    dataDir,
    providersStore,
    settingsStore,
    chatFn: async (_prov, opts) => {
      calls.push({ sessionId: opts.sessionId, promptCacheKey: opts.promptCacheKey, toolsCount: opts.tools.length, toolChoice: opts.toolChoice, tools: opts.tools, systemPrompt: opts.systemPrompt });
      turn++;
      if (turn === 1) {
        return {
          text: '',
          reasoning: '',
          toolCalls: [{ id: 'tc1', name: 'read_file', arguments: { path: 'a.txt' } }],
          usage: { input: 1000, output: 50, total: 1050, cacheRead: 0 },
        };
      }
      if (turn === 2) {
        // Max steps = 1 triggers wrap-up synthesis call
        return {
          text: 'Wrapped summary',
          reasoning: '',
          toolCalls: [],
          usage: { input: 1200, output: 60, total: 1260, cacheRead: 960 },
        };
      }
      return {
        text: 'Resumed answer',
        reasoning: '',
        toolCalls: [],
        usage: { input: 1500, output: 40, total: 1540, cacheRead: 1200 },
      };
    },
  });

  const r1 = await runner.runSession({ prompt: 'Inspect a.txt', cwd: ws, maxSteps: 1 });
  assert.equal(r1.ok, true);
  assert.equal(r1.status, 'completed');
  assert.equal(r1.usage.cacheRead, 960);
  assert.equal(r1.lastCacheReadTokens, 960);
  assert.equal(calls.length, 2);
  const cacheKey = calls[0].promptCacheKey;
  assert.match(cacheKey, /^agy_ws_[0-9a-f]{20}$/);
  assert.equal(calls[0].sessionId, r1.sessionId);
  assert.equal(calls[1].sessionId, r1.sessionId);
  assert.equal(calls[1].promptCacheKey, cacheKey);
  assert.ok(calls[0].toolsCount > 0);
  assert.equal(calls[1].toolsCount, calls[0].toolsCount);
  assert.deepEqual(calls[1].tools, calls[0].tools);
  assert.equal(calls[1].toolChoice, 'none');
  assert.equal(calls[1].systemPrompt, calls[0].systemPrompt);
  assert.match(calls[0].systemPrompt, /Workspace snapshot \(initial\):/);

  const r2 = await runner.runSession({ sessionId: r1.sessionId, prompt: 'Follow up', cwd: ws });
  assert.equal(r2.ok, true);
  assert.equal(r2.usage.cacheRead, 2160);
  assert.equal(r2.lastCacheReadTokens, 1200);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].sessionId, r1.sessionId);
  assert.equal(calls[2].promptCacheKey, cacheKey);
  assert.notEqual(calls[2].toolChoice, 'none');

  const r3 = await runner.runSession({ prompt: 'Independent inspection', cwd: ws, role: 'Implementer' });
  assert.equal(r3.ok, true);
  assert.equal(r3.status, 'completed');
  assert.notEqual(r3.sessionId, r1.sessionId);
  assert.equal(calls.length, 4);
  assert.equal(calls[3].sessionId, r3.sessionId);
  assert.equal(calls[3].promptCacheKey, cacheKey);
  assert.equal(calls[3].systemPrompt, calls[0].systemPrompt, 'role must not change static instructions');
  assert.deepEqual(calls[3].tools, calls[0].tools);
  for (const call of calls) assert.match(call.promptCacheKey, /^agy_ws_[0-9a-f]{20}$/);
  await runner.flush();
});

test('compactHistory hysteresis compacts down to targetRatio so subsequent small appends preserve prefix cache', () => {
  const msgs = [];
  for (let i = 0; i < 6; i++) {
    msgs.push({ role: 'user', content: `u${i}` });
    msgs.push({ role: 'tool', toolCallId: `c${i}`, content: 'x'.repeat(2000) });
  }
  // Total is ~12_012 > maxChars(10_000). Hysteresis compacts down to <= 7_500.
  compactHistory(msgs, { maxChars: 10_000, oldToolChars: 400, keepRecent: 2, targetRatio: 0.75 });
  const totalAfter = msgs.reduce((acc, m) => acc + String(m.content).length, 0);
  assert.ok(totalAfter <= 7_500, `expected <= 7500 after hysteresis compaction, got ${totalAfter}`);

  // Appending a small follow-up message keeps total <= maxChars so earlier messages are NOT mutated again.
  const snapshot = msgs.map((m) => m.content);
  msgs.push({ role: 'user', content: 'small follow-up' });
  compactHistory(msgs, { maxChars: 10_000, oldToolChars: 400, keepRecent: 2, targetRatio: 0.75 });
  assert.deepEqual(msgs.slice(0, snapshot.length).map((m) => m.content), snapshot);
});

test('mcp_config.json configures external_worker_run as eager background task with extended timeout', () => {
  const cfg = JSON.parse(fs.readFileSync(path.resolve('mcp_config.json'), 'utf8'));
  const ext = cfg.mcpServers?.external;
  assert.ok(ext);
  assert.ok(ext.timeoutSeconds >= 600);
  assert.equal(ext.tools?.external_worker_run?.eager, true);
  assert.equal(ext.tools?.external_worker_run?.background, 'always');
  assert.equal(ext.tools?.external_ask?.eager, true);
  assert.equal(ext.tools?.external_list_workers?.eager, true);

  // Eager MCP tool schemas must satisfy Gemini FunctionDeclaration validation (no empty enum values).
  const checkSchema = (node, p) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.enum)) {
      assert.ok(node.enum.length > 0, `${p}.enum must be non-empty`);
      for (const v of node.enum) {
        assert.equal(typeof v, 'string', `${p}.enum entries must be strings`);
        assert.ok(v.length > 0, `${p}.enum cannot contain empty string (Gemini HTTP 400)`);
      }
    }
    if (node.properties && typeof node.properties === 'object') {
      for (const [k, child] of Object.entries(node.properties)) checkSchema(child, `${p}.${k}`);
    }
    if (node.items) checkSchema(node.items, `${p}[]`);
  };
  for (const t of MCP_TOOLS) checkSchema(t.inputSchema, t.name);
});

test('MCP formatters strip messages/reasoning and zero-copy filePaths validates & attaches files safely', async (t) => {
  const dataDir = mkTmp(t, 'agy-mcp-slim-');
  const ws = mkTmp(t, 'agy-mcp-ws-');
  const sampleFile = path.join(ws, 'sample.js');
  const envFile = path.join(ws, '.env');
  fs.writeFileSync(sampleFile, 'line1\nline2_target\nline3\nline4\n', 'utf8');
  fs.writeFileSync(envFile, 'SECRET=123\n', 'utf8');

  assert.deepEqual(parseFilePathSpec(`${sampleFile}#L2-L3`), { filePath: sampleFile, startLine: 2, endLine: 3 });
  assert.equal(validateToolArgs('external_ask', { prompt: 'review', filePaths: ['relative.js'] }), 'invalid filePaths');
  assert.equal(validateToolArgs('external_ask', { prompt: 'review', filePaths: [`${sampleFile}#L1-L2`] }), '');

  const providersStore = createAiProvidersStore(dataDir);
  const { provider } = await providersStore.upsert({
    name: 'P',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['m1'],
  });
  const settingsStore = {
    get: () => ({
      enabled: true,
      externalModels: true,
      externalSubagents: true,
      externalDefaultModel: `${provider.id}::m1`,
      externalPermission: 'workspace-exec',
    }),
  };

  let seenPrompt = '';
  const runner = createExternalRunner({
    dataDir,
    providersStore,
    settingsStore,
    chatFn: async (_p, opts) => {
      seenPrompt = opts.messages.at(-1).content;
      return {
        text: 'Concise conclusion',
        reasoning: 'HUGE_INTERNAL_THINKING'.repeat(500),
        toolCalls: [],
        usage: { input: 100, output: 20, total: 120, cacheRead: 80 },
      };
    },
  });
  const handle = createMcpHandler({ runner, providersStore, settingsStore, version: '0.1.0' });

  // Zero-copy filePaths on external_ask attaches requested line slice and strips reasoning
  const askRes = await handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name: 'external_ask', arguments: { prompt: 'Check this', filePaths: [`${sampleFile}#L2-L3`] } },
  });
  const askObj = JSON.parse(askRes.result.content[0].text);
  assert.equal(askObj.ok, true);
  assert.equal(askObj.reasoning, undefined);
  assert.match(seenPrompt, /line2_target/);
  assert.doesNotMatch(seenPrompt, /line4/);

  // Sensitive .env file is rejected by security guard
  const badEnv = await handle({
    jsonrpc: '2.0',
    id: 2,
    method: 'tools/call',
    params: { name: 'external_ask', arguments: { prompt: 'Leak', filePaths: [envFile] } },
  });
  assert.equal(JSON.parse(badEnv.result.content[0].text).ok, false);

  // external_worker_run omits messages & reasoning; external_list_workers returns compact summaries
  const runRes = await handle({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'external_worker_run', arguments: { prompt: 'Analyze', cwd: ws, role: 'Reviewer' } },
  });
  const runObj = JSON.parse(runRes.result.content[0].text);
  assert.equal(runObj.ok, true);
  assert.equal(runObj.messages, undefined);
  assert.equal(runObj.reasoning, undefined);
  assert.equal(runObj.text, 'Concise conclusion');
  assert.equal(runObj.usage.cacheRead, 80);

  const listRes = await handle({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'external_list_workers', arguments: {} } });
  const listObj = JSON.parse(listRes.result.content[0].text);
  assert.equal(listObj.recentWorkers.length, 1);
  assert.equal(listObj.recentWorkers[0].messages, undefined);
  assert.equal(listObj.recentWorkers[0].reasoning, undefined);
  assert.equal(listObj.recentWorkers[0].preview, 'Concise conclusion');

  // Formatter unit check for large result
  const slim = formatMcpWorkerResult({ ok: true, sessionId: 'ext_1', status: 'completed', text: 'x'.repeat(20_000), reasoning: 'secret', messages: [{ role: 'tool', content: 'huge' }], steps: [{ tool: 'read_file', ok: true, summary: 'a.js' }] });
  assert.equal(slim.messages, undefined);
  assert.equal(slim.reasoning, undefined);
  assert.ok(slim.text.length < 13_000);
  const sum = formatMcpWorkerSummary({ sessionId: 'ext_1', status: 'completed', text: 'a'.repeat(500), steps: [{ tool: 'a', ok: true }] });
  assert.equal(sum.stepsCount, 1);
  assert.equal(sum.preview.length, 200);
});

test('composite tools (batch_search, apply_edits + verify, run_checks), spill + FTS5 read_spill, and immutable workspaceSnapshot', async (t) => {
  const dataDir = mkTmp(t, 'agy-comp-data-');
  const ws = mkTmp(t, 'agy-comp-ws-');
  fs.writeFileSync(path.join(ws, 'package.json'), JSON.stringify({ name: 'demo', scripts: { test: 'echo ok' } }), 'utf8');
  fs.writeFileSync(path.join(ws, 'a.js'), 'export const val = 1;\n', 'utf8');
  fs.writeFileSync(path.join(ws, 'b.js'), 'export const name = "old";\n', 'utf8');

  // Pure helper checks: foldCommandOutput + searchSpillContent (SQLite FTS5)
  const hugeLog = [
    ...Array.from({ length: 40 }, (_, i) => `info step ${i}: building module`),
    'TypeError: Cannot read properties of undefined (reading foo_needle)',
    ...Array.from({ length: 400 }, (_, i) => `verbose noise line ${i} ${'z'.repeat(30)}`),
    'FAIL tests/demo.test.mjs',
  ].join('\n');
  const folded = foldCommandOutput(hugeLog, 2000);
  assert.equal(folded.folded, true);
  assert.match(folded.text, /foo_needle/);
  assert.match(folded.text, /FAIL tests\/demo\.test\.mjs/);

  const ftsHit = searchSpillContent(hugeLog, { query: 'foo_needle' });
  assert.match(ftsHit, /41: TypeError:.*foo_needle/);
  const sliceHit = searchSpillContent(hugeLog, { startLine: 40, endLine: 42 });
  assert.match(sliceHit, /41: TypeError/);

  const providersStore = createAiProvidersStore(dataDir);
  const { provider } = await providersStore.upsert({
    name: 'P',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['m1'],
  });
  const settingsStore = {
    get: () => ({
      enabled: true,
      externalModels: true,
      externalSubagents: true,
      externalDefaultModel: `${provider.id}::m1`,
      externalPermission: 'workspace-exec',
    }),
  };

  let step = 0;
  let capturedSysPrompt = '';
  let capturedSpillId = '';
  const runner = createExternalRunner({
    dataDir,
    providersStore,
    settingsStore,
    _rgPath: null,
    execFn: async (cmd) => {
      if (cmd.includes('noisy')) return { exitCode: 1, output: hugeLog };
      return { exitCode: 0, output: `RAN:${cmd}` };
    },
    chatFn: async (_p, opts) => {
      step++;
      if (step === 1) {
        capturedSysPrompt = opts.systemPrompt;
        return {
          text: '',
          toolCalls: [
            { id: 'c1', name: 'batch_search', arguments: { queries: [{ kind: 'text', query: 'export const' }, { kind: 'glob', pattern: '*.js' }] } },
            { id: 'c2', name: 'apply_edits', arguments: { files: [{ path: 'a.js', edits: [{ target: 'val = 1', replacement: 'val = 2' }] }, { path: 'b.js', edits: [{ target: '"old"', replacement: '"new"' }] }], verify: { command: 'npm test' } } },
            { id: 'c3', name: 'run_checks', arguments: { commands: [{ label: 'noisy', command: 'run noisy' }] } },
          ],
          usage: { input: 500, output: 30, total: 530 },
        };
      }
      if (step === 2) {
        // Verify sysPrompt stayed 100% immutable across steps (cache stability)
        assert.equal(opts.systemPrompt, capturedSysPrompt);
        const spillMsg = opts.messages.find((m) => m.role === 'tool' && m.toolCallId === 'c3');
        const m = /spillId="([^"]+)"/.exec(spillMsg?.content || '');
        assert.ok(m, 'expected noisy run_checks output to spill');
        capturedSpillId = m[1];
        return {
          text: '',
          toolCalls: [{ id: 'c4', name: 'read_spill', arguments: { id: capturedSpillId, query: 'foo_needle' } }],
          usage: { input: 600, output: 20, total: 620, cacheRead: 480 },
        };
      }
      const spillRead = opts.messages.find((m) => m.role === 'tool' && m.toolCallId === 'c4');
      assert.match(spillRead?.content || '', /foo_needle/);
      return { text: 'All composite tools verified', toolCalls: [], usage: { input: 700, output: 15, total: 715, cacheRead: 600 } };
    },
  });

  const res = await runner.runSession({ prompt: 'Run full workflow', cwd: ws, role: 'Implementer' });
  assert.equal(res.ok, true);
  assert.equal(res.status, 'completed');
  assert.equal(res.text, 'All composite tools verified');
  assert.match(capturedSysPrompt, /Workspace snapshot \(initial\):/);
  assert.match(capturedSysPrompt, /npm scripts: test/);
  assert.equal(fs.readFileSync(path.join(ws, 'a.js'), 'utf8'), 'export const val = 2;\n');
  assert.equal(fs.readFileSync(path.join(ws, 'b.js'), 'utf8'), 'export const name = "new";\n');
  assert.ok(res.touchedFiles.includes('a.js') && res.touchedFiles.includes('b.js'));
});

test('cross-process loadDisk preserves live ownerPid sessions and cancelSession aborts via cancel flag', async (t) => {
  const dataDir = mkTmp(t, 'agy-xproc-');
  const providersStore = createAiProvidersStore(dataDir);
  const { provider } = await providersStore.upsert({
    name: 'P',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['m1'],
  });
  const settingsStore = {
    get: () => ({
      enabled: true,
      externalModels: true,
      externalSubagents: true,
      externalDefaultModel: `${provider.id}::m1`,
      externalPermission: 'read-only',
    }),
  };

  // Runner A simulates MCP server running a long session
  const runnerA = createExternalRunner({
    dataDir,
    providersStore,
    settingsStore,
    saveDebounceMs: 10,
    chatFn: (_p, opts) => new Promise((_resolve, reject) => {
      opts.signal.addEventListener('abort', () => reject(opts.signal.reason || new Error('aborted')), { once: true });
    }),
  });
  // Runner B simulates Sidecar reading the same external-sessions.json
  const runnerB = createExternalRunner({ dataDir, providersStore, settingsStore, saveDebounceMs: 10 });

  const started = await runnerA.runSession({ prompt: 'Long task', mode: 'chat', waitMs: 0 });
  assert.equal(started.status, 'running');
  await runnerA.flush();

  // Runner B must see it as STILL running (alive ownerPid), NOT falsely marked error
  const seenBySidecar = runnerB.listSessions().find((s) => s.sessionId === started.sessionId);
  assert.equal(seenBySidecar?.status, 'running');

  // Sidecar cancels across processes via cancel flag file
  const cancelRes = runnerB.cancelSession(started.sessionId);
  assert.equal(cancelRes.cancelled, true);
  assert.equal(cancelRes.crossProcess, true);

  // Wait for runnerA's 1s cancel poll to abort the session
  let finalStatus = 'running';
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 100));
    const cur = runnerA.getSession(started.sessionId);
    if (cur.status !== 'running') { finalStatus = cur.status; break; }
  }
  assert.equal(finalStatus, 'cancelled');
});

test('security & edge-case regressions: UNC/cwd filePaths, deleteSession tombstone, duplicate apply_edits, foldCommandOutput keepTail=0', async (t) => {
  const dataDir = mkTmp(t, 'agy-reg-data-');
  const ws = mkTmp(t, 'agy-reg-ws-');
  const outside = mkTmp(t, 'agy-reg-out-');
  const outsideFile = path.join(outside, 'leak.txt');
  fs.writeFileSync(outsideFile, 'outside', 'utf8');
  fs.mkdirSync(path.join(ws, 'secrets'), { recursive: true });
  const secretFile = path.join(ws, 'secrets', 'api.json');
  fs.writeFileSync(secretFile, '{"k":"v"}', 'utf8');
  const dupFile = path.join(ws, 'dup.js');
  fs.writeFileSync(dupFile, 'const x = 1;\n', 'utf8');

  // 1. foldCommandOutput with tiny maxChars never returns full string when keepTail === 0
  const tinyFold = foldCommandOutput('a'.repeat(500), 20);
  assert.equal(tinyFold.folded, true);
  assert.ok(tinyFold.text.length <= 20);

  // 2. loadAttachedFiles blocks UNC paths, outside-workspace paths, and secrets/ directory
  await assert.rejects(loadAttachedFiles(['\\\\evil-host\\share\\file.txt']), /nhạy cảm|ngoài phạm vi/);
  await assert.rejects(loadAttachedFiles([outsideFile], { cwd: ws }), /nằm trong workspace/);
  await assert.rejects(loadAttachedFiles([secretFile], { cwd: ws }), /cấu hình\/bí mật/);

  // 3. Cross-process deleteSession tombstone prevents resurrection on flush + loadDisk
  const providersStore = createAiProvidersStore(dataDir);
  const { provider } = await providersStore.upsert({
    name: 'P',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['m1'],
  });
  const settingsStore = {
    get: () => ({
      enabled: true,
      externalModels: true,
      externalSubagents: true,
      externalDefaultModel: `${provider.id}::m1`,
      externalPermission: 'workspace-exec',
    }),
  };
  const rA = createExternalRunner({
    dataDir,
    providersStore,
    settingsStore,
    saveDebounceMs: 10,
    chatFn: async () => ({ text: 'ok', toolCalls: [], usage: { input: 5, output: 2, total: 7 } }),
  });
  const rB = createExternalRunner({ dataDir, providersStore, settingsStore, saveDebounceMs: 10 });
  const done = await rA.runSession({ prompt: 'temp', mode: 'chat' });
  await rA.flush();
  assert.ok(rB.listSessions().some((s) => s.sessionId === done.sessionId));
  rB.deleteSession(done.sessionId);
  await rB.flush();
  // rA flushes later; tombstone must prevent resurrecting the deleted session
  const another = await rA.runSession({ prompt: 'keep', mode: 'chat' });
  await rA.flush();
  assert.equal(rB.listSessions().some((s) => s.sessionId === done.sessionId), false);
  assert.equal(rB.listSessions().some((s) => s.sessionId === another.sessionId), true);

  // 4. apply_edits rejects duplicate file entries in files[]
  let seenToolErr = '';
  let step = 0;
  const rDup = createExternalRunner({
    dataDir,
    providersStore,
    settingsStore,
    chatFn: async (_p, opts) => {
      step++;
      if (step === 1) {
        return {
          text: '',
          toolCalls: [{
            id: 'd1',
            name: 'apply_edits',
            arguments: {
              files: [
                { path: 'dup.js', edits: [{ target: 'x = 1', replacement: 'x = 2' }] },
                { path: 'dup.js', edits: [{ target: 'x = 1', replacement: 'x = 3' }] },
              ],
            },
          }],
          usage: { input: 10, output: 5, total: 15 },
        };
      }
      seenToolErr = opts.messages.find((m) => m.role === 'tool')?.content || '';
      return { text: 'handled', toolCalls: [], usage: { input: 10, output: 5, total: 15 } };
    },
  });
  await rDup.runSession({ prompt: 'dup test', cwd: ws });
  assert.match(seenToolErr, /trùng lặp/);
  assert.equal(fs.readFileSync(dupFile, 'utf8'), 'const x = 1;\n');
});

test('GPT audit regressions: UNC cwd-denied pre-realpath, lockfile flush, dead ownerPid reconcile on same stamp, and cwd-change workspaceSnapshot', async (t) => {
  const dataDir = mkTmp(t, 'agy-audit-data-');
  const ws1 = mkTmp(t, 'agy-audit-ws1-');
  const ws2 = mkTmp(t, 'agy-audit-ws2-');
  fs.writeFileSync(path.join(ws1, 'only-ws1.txt'), '1', 'utf8');
  fs.writeFileSync(path.join(ws2, 'only-ws2.txt'), '2', 'utf8');

  const providersStore = createAiProvidersStore(dataDir);
  const { provider } = await providersStore.upsert({
    name: 'P',
    protocol: 'openai',
    baseUrl: 'http://127.0.0.1:11434/v1',
    models: ['m1'],
  });
  const settingsStore = {
    get: () => ({
      enabled: true,
      externalModels: true,
      externalSubagents: true,
      externalDefaultModel: `${provider.id}::m1`,
      externalPermission: 'workspace-exec',
    }),
  };

  // P1 #1: Foreign UNC cwd is rejected with cwd-denied before realpathSync/statSync (even if target doesn't exist)
  const seenSysPrompts = [];
  const runner = createExternalRunner({
    dataDir,
    providersStore,
    settingsStore,
    saveDebounceMs: 10,
    chatFn: async (_p, opts) => {
      seenSysPrompts.push(opts.systemPrompt || '');
      return { text: 'ok', toolCalls: [], usage: { input: 10, output: 2, total: 12 } };
    },
  });
  const uncRes = await runner.runSession({ prompt: 'hi', cwd: '\\\\nonexistent-unc-host\\share\\repo' });
  assert.equal(uncRes.ok, false);
  assert.equal(uncRes.code, 'cwd-denied');

  // P2 #5: workspaceSnapshot is reused for same cwd and recomputed when resuming with a different cwd
  const first = await runner.runSession({ prompt: 'step1', cwd: ws1 });
  assert.equal(first.ok, true);
  assert.match(seenSysPrompts[0], /only-ws1\.txt/);
  const sameCwd = await runner.runSession({ prompt: 'step2', sessionId: first.sessionId, cwd: ws1 });
  assert.equal(sameCwd.ok, true);
  assert.match(seenSysPrompts[1], /only-ws1\.txt/);
  const diffCwd = await runner.runSession({ prompt: 'step3', sessionId: first.sessionId, cwd: ws2 });
  assert.equal(diffCwd.ok, true);
  assert.match(seenSysPrompts[2], /only-ws2\.txt/);
  assert.doesNotMatch(seenSysPrompts[2], /only-ws1\.txt/);
  await runner.flush();

  // P1 #3: Stale lockfile (dead PID) is broken cleanly and concurrent flushes preserve all sessions
  const lockPath = path.join(dataDir, 'external-sessions.json.lock');
  fs.writeFileSync(lockPath, '9999999:1', 'utf8');
  const runner2 = createExternalRunner({
    dataDir,
    providersStore,
    settingsStore,
    saveDebounceMs: 10,
    chatFn: async () => ({ text: 'ok2', toolCalls: [], usage: { input: 5, output: 1, total: 6 } }),
  });
  const [sA, sB] = await Promise.all([
    runner.runSession({ prompt: 'a', mode: 'chat' }),
    runner2.runSession({ prompt: 'b', mode: 'chat' }),
  ]);
  await Promise.all([runner.flush(), runner2.flush()]);
  assert.equal(fs.existsSync(lockPath), false);
  const viewer = createExternalRunner({ dataDir, providersStore, settingsStore });
  const ids = new Set(viewer.listSessions().map((s) => s.sessionId));
  assert.ok(ids.has(sA.sessionId));
  assert.ok(ids.has(sB.sessionId));

  // P2 #4: Dead ownerPid is reconciled even when disk stamp is unchanged after initial load
  const sessionsFile = path.join(dataDir, 'external-sessions.json');
  const diskJson = JSON.parse(fs.readFileSync(sessionsFile, 'utf8'));
  // Simulate an external-sessions.json where a session had a live ownerPid at load time, then owner died,
  // or was loaded once while alive and later ownerPid becomes dead with unchanged stamp.
  // Here we test with a dead ownerPid when stamp === loadedStamp by having loadDisk run with a dead pid:
  // First write with a live spawned child PID, load it in viewer2 (stamp cached, status stays running),
  // then kill child so PID dies while disk stamp stays unchanged, and verify getSession reconciles it!
  const { spawn } = await import('node:child_process');
  const sleeper = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore', windowsHide: true });
  t.after(() => { try { sleeper.kill(); } catch {} });
  diskJson.sessions.push({
    sessionId: 'ext_dead_later',
    ownerPid: sleeper.pid,
    target: `${provider.id}::m1`,
    providerName: 'P',
    model: 'm1',
    status: 'running',
    messages: [],
    steps: [],
    touchedFiles: [],
    usage: { input: 0, output: 0, total: 0 },
    startedAt: Date.now(),
    updatedAt: Date.now(),
  });
  fs.writeFileSync(sessionsFile, JSON.stringify(diskJson), 'utf8');
  const viewer2 = createExternalRunner({ dataDir, providersStore, settingsStore, saveDebounceMs: 10 });
  assert.equal(viewer2.getSession('ext_dead_later').status, 'running');
  sleeper.kill();
  await new Promise((r) => sleeper.once('exit', r));
  // Disk stamp has NOT changed, yet getSession() must reconcile the dead ownerPid!
  const reconciled = viewer2.getSession('ext_dead_later');
  assert.equal(reconciled.status, 'error');
  assert.match(reconciled.error, /ngắt/);
  await viewer2.flush();
});

test('externalAutoRetry forwards to ask, main loop and wrap-up, reading live settings', async (t) => {
  const seen = [];
  const { workDir, runner, settings } = await makeTestEnv(t, {
    permission: 'read-only',
    chatFn: async (_provider, options) => {
      seen.push(options.autoRetry);
      return { text: 'ok', reasoning: '', usage: { input: 1, output: 1, total: 2 },
        toolCalls: options.tools.length ? [{ id: 'tc1', name: 'read_file', arguments: { path: 'a.txt' } }] : [] };
    },
  });
  fs.writeFileSync(path.join(workDir, 'a.txt'), 'hello', 'utf8');
  for (const enabled of [false, true]) {
    settings.externalAutoRetry = enabled;
    assert.equal((await runner.ask({ prompt: 'hello' })).ok, true);
    assert.equal((await runner.runSession({ prompt: 'read a.txt', cwd: workDir, maxSteps: 1 })).ok, true);
    assert.deepEqual(seen.splice(0), [enabled, enabled, enabled]);
  }
});

test('externalCustomHeaders and externalResponsesStream toggles gate provider config and stream option in ask & runSession', async (t) => {
  const dataDir = mkTmp(t, 'agy-ext-toggle-');
  const workDir = mkTmp(t, 'agy-ext-ws-');
  const providersStore = createAiProvidersStore(dataDir, { crypto: null });
  const { provider } = await providersStore.upsert({
    name: 'Codex',
    protocol: 'openai-responses',
    baseUrl: 'https://codex.example.com/v1',
    apiKey: 'sk-test',
    serviceTier: 'ultrafast',
    customHeaders: { 'x-cockpit-instance-id': '.codex' },
    models: ['gpt-6.3-astra'],
  });
  const settings = {
    enabled: true,
    externalModels: true,
    externalSubagents: true,
    externalDefaultModel: `${provider.id}::gpt-6.3-astra`,
    externalPermission: 'read-only',
    externalCustomHeaders: true,
    externalResponsesStream: true,
  };
  const seen = [];
  const runner = createExternalRunner({
    dataDir,
    providersStore,
    settingsStore: { get: () => settings },
    chatFn: async (prov, opts) => {
      seen.push({ customHeaders: prov.customHeaders, serviceTier: prov.serviceTier, allowCustomHeaders: opts.allowCustomHeaders, stream: opts.stream });
      return { text: 'ok', reasoning: '', toolCalls: [], usage: { input: 5, output: 2, total: 7 } };
    },
  });

  await runner.ask({ prompt: 'hi' });
  assert.deepEqual(seen.at(-1), {
    customHeaders: { 'x-cockpit-instance-id': '.codex' },
    serviceTier: 'ultrafast',
    allowCustomHeaders: true,
    stream: true,
  });

  settings.externalCustomHeaders = false;
  settings.externalResponsesStream = false;
  await runner.runSession({ prompt: 'hi', cwd: workDir, maxSteps: 1 });
  assert.deepEqual(seen.at(-1), {
    customHeaders: {},
    serviceTier: '',
    allowCustomHeaders: false,
    stream: false,
  });
  await runner.flush();
});

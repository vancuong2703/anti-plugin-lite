import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createSettingsStore } from '../lib/settings.mjs';
import { createPathGuard } from '../lib/path-guard.mjs';
import { createFastMcpHandler } from '../scripts/fast-tools-mcp.mjs';

function makeTmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('fast-tools-mcp: initialize, tools/list hot-toggles, and tools/call permission gates', async (t) => {
  const dataDir = makeTmp(t, 'agy-fast-data-');
  const cwd = makeTmp(t, 'agy-fast-ws-');
  fs.writeFileSync(path.join(cwd, 'demo.js'), 'export function hello() { return 1; }\n', 'utf8');

  const settingsStore = createSettingsStore(dataDir);
  const guard = createPathGuard({ dataDir });
  let execCalled = 0;
  const handle = createFastMcpHandler({
    settingsStore,
    guard,
    execFn: async () => { execCalled++; return { code: 0, stdout: 'ok', stderr: '', timedOut: false }; },
  });

  // 1. initialize
  const initRes = await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } });
  assert.equal(initRes.result.serverInfo.name, 'agy-lite-fast');

  // 2. Defaults: fastTools=true, fastToolsWrite=false, fastToolsExec=false -> only 3 read tools listed
  const listDefault = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assert.deepEqual(listDefault.result.tools.map((x) => x.name), ['quick_outline', 'read_slices', 'batch_search']);

  // 3. Read tool succeeds
  const outlineRes = await handle({
    jsonrpc: '2.0',
    id: 3,
    method: 'tools/call',
    params: { name: 'quick_outline', arguments: { cwd, paths: ['demo.js'] } },
  });
  assert.ok(!outlineRes.result.isError);
  assert.ok(outlineRes.result.content[0].text.includes('hello'));

  // 4. Write & exec tools blocked when disabled
  const writeBlocked = await handle({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'apply_edits', arguments: { cwd, files: [{ path: 'demo.js', edits: [{ oldText: '1', newText: '2' }] }] } },
  });
  assert.equal(writeBlocked.result.isError, true);
  assert.ok(writeBlocked.result.content[0].text.includes('fastToolsWrite'));

  const execBlocked = await handle({
    jsonrpc: '2.0',
    id: 5,
    method: 'tools/call',
    params: { name: 'run_checks', arguments: { cwd, commands: ['echo hi'] } },
  });
  assert.equal(execBlocked.result.isError, true);
  assert.equal(execCalled, 0);

  // 5. Hot-toggle fastToolsWrite=true (fastToolsExec still false)
  settingsStore.set({ fastToolsWrite: true });
  const listWrite = await handle({ jsonrpc: '2.0', id: 6, method: 'tools/list' });
  assert.deepEqual(listWrite.result.tools.map((x) => x.name), ['quick_outline', 'read_slices', 'batch_search', 'apply_edits']);

  // apply_edits.verify still blocked while fastToolsExec=false
  const verifyBlocked = await handle({
    jsonrpc: '2.0',
    id: 7,
    method: 'tools/call',
    params: {
      name: 'apply_edits',
      arguments: {
        cwd,
        files: [{ path: 'demo.js', edits: [{ oldText: '1', newText: '2' }] }],
        verify: 'npm test',
      },
    },
  });
  assert.equal(verifyBlocked.result.isError, true);
  assert.ok(verifyBlocked.result.content[0].text.includes('fastToolsExec'));
  assert.equal(execCalled, 0);

  // 6. Hot-toggle fastToolsExec=true -> all 5 tools listed and run_checks works
  settingsStore.set({ fastToolsExec: true });
  const listAll = await handle({ jsonrpc: '2.0', id: 8, method: 'tools/list' });
  assert.equal(listAll.result.tools.length, 5);
  const runOk = await handle({
    jsonrpc: '2.0',
    id: 9,
    method: 'tools/call',
    params: { name: 'run_checks', arguments: { cwd, commands: ['echo hi'] } },
  });
  assert.ok(!runOk.result.isError);
  assert.equal(execCalled, 1);

  // 7. Hot-toggle fastTools=false -> tools/list empty & read call returns isError
  settingsStore.set({ fastTools: false });
  const listOff = await handle({ jsonrpc: '2.0', id: 10, method: 'tools/list' });
  assert.deepEqual(listOff.result.tools, []);
  const readBlocked = await handle({
    jsonrpc: '2.0',
    id: 11,
    method: 'tools/call',
    params: { name: 'quick_outline', arguments: { cwd, paths: ['demo.js'] } },
  });
  assert.equal(readBlocked.result.isError, true);

  // 8. UNC and protected workdir rejected
  settingsStore.set({ fastTools: true });
  const uncRes = await handle({
    jsonrpc: '2.0',
    id: 12,
    method: 'tools/call',
    params: { name: 'quick_outline', arguments: { cwd: '\\\\evil\\share\\repo', paths: ['a.js'] } },
  });
  assert.equal(uncRes.result.isError, true);
  assert.ok(uncRes.result.content[0].text.includes('UNC'));

  const dataDirRes = await handle({
    jsonrpc: '2.0',
    id: 13,
    method: 'tools/call',
    params: { name: 'quick_outline', arguments: { cwd: dataDir, paths: ['settings.json'] } },
  });
  assert.equal(dataDirRes.result.isError, true);
  assert.ok(dataDirRes.result.content[0].text.includes('bị chặn'));
});

test('mcp_config.json defines both external and fast servers with expected eager flags', () => {
  const cfg = JSON.parse(fs.readFileSync(path.resolve('mcp_config.json'), 'utf8'));
  assert.ok(cfg.mcpServers.external);
  assert.ok(cfg.mcpServers.fast);
  assert.equal(cfg.mcpServers.fast.command, 'node');
  assert.deepEqual(cfg.mcpServers.fast.args, ['./scripts/fast-tools-mcp.mjs']);
  assert.equal(cfg.mcpServers.fast.tools.quick_outline.eager, true);
  assert.equal(cfg.mcpServers.fast.tools.read_slices.eager, true);
  assert.equal(cfg.mcpServers.fast.tools.batch_search.eager, true);
  assert.equal(cfg.mcpServers.fast.tools.apply_edits.eager, false);
  assert.equal(cfg.mcpServers.fast.tools.run_checks.eager, false);
});

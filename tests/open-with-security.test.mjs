import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  parseFileUri, openFileWithApp, revealInExplorer, readLocalFileForAttach, isSafeForDefaultApp, launchDetached,
  MAX_ATTACH_MEDIA_BYTES,
} from '../lib/open-with.mjs';
import { createMcpHandler, createFrameReader, validateToolArgs } from '../scripts/external-agent-mcp.mjs';

const stat = () => ({ isDirectory: () => false, size: 10 });

test('I7: a failing launch emits error on the child without throwing', async () => {
  const children = [];
  const spawn = () => { const c = new EventEmitter(); c.unref = () => {}; children.push(c); return c; };
  const apps = [{ id: 'vscode', label: 'VS Code', kind: 'editor', style: 'vscode', command: 'C:\\gone\\Code.exe' }];
  openFileWithApp('file:///C:/work/a.ts', 'vscode', { apps, stat, spawn, env: {} });
  revealInExplorer('file:///C:/work/a.ts', { stat, spawn, env: {} });
  launchDetached(spawn, 'x.exe', [], {});
  for (const c of children) {
    assert.ok(c.listenerCount('error') >= 1);
    c.emit('error', Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })); // would throw without a listener
  }
});

test('I9: only allowlisted document/media types open with the default app', () => {
  for (const ok of ['C:\\a\\notes.md', 'C:\\a\\report.pdf', 'C:\\a\\shot.PNG', 'C:\\a\\data.xlsx', 'C:\\a\\clip.mp4']) {
    assert.equal(isSafeForDefaultApp(ok), true, ok);
  }
  for (const bad of ['C:\\a\\x.exe', 'C:\\a\\help.chm', 'C:\\a\\a.appref-ms', 'C:\\a\\s.settingcontent-ms', 'C:\\a\\m.docm',
    'C:\\a\\m.xlsm', 'C:\\a\\x.py', 'C:\\a\\x.rdp', 'C:\\a\\x.library-ms', 'C:\\a\\x.scf', 'C:\\a\\x.website', 'C:\\a\\x.theme',
    'C:\\a\\x.msix', 'C:\\a\\x.iqy', 'C:\\a\\x.slk', 'C:\\a\\x.html', 'C:\\a\\x.svg', 'C:\\a\\x.doc', 'C:\\a\\noext',
    'C:\\a\\x.pdf.', 'C:\\a\\x.pdf ', 'C:\\a\\doc.txt:evil']) {
    assert.equal(isSafeForDefaultApp(bad), false, bad);
  }
  const spawned = [];
  const spawn = (cmd, args, opts) => { spawned.push({ cmd, args, opts }); return { unref() {}, on() {} }; };
  const apps = [{ id: 'default', label: 'Default', kind: 'system', style: 'default', command: 'explorer.exe' }];
  assert.deepEqual(openFileWithApp('file:///C:/work/README.chm', 'default', { apps, stat, spawn, env: {} }), { ok: true, revealed: true });
  assert.ok(spawned[0].args[0].startsWith('/select,'));
  assert.deepEqual(openFileWithApp('file:///C:/work/README.md', 'default', { apps, stat, spawn, env: {} }), { ok: true });
  assert.deepEqual(spawned[1].args, ['C:\\work\\README.md']);
});

test('I10: Windows Terminal gets the directory as cwd, never on its command line', () => {
  const spawned = [];
  const spawn = (cmd, args, opts) => { spawned.push({ cmd, args, opts }); return { unref() {}, on() {} }; };
  const apps = [{ id: 'terminal', label: 'Windows Terminal', kind: 'terminal', style: 'terminal-wt', command: 'C:\\wt.exe' }];
  openFileWithApp('file:///C:/repo/x%3Bnew-tab%20calc/a.txt', 'terminal', { apps, stat, spawn, env: {} });
  assert.deepEqual(spawned[0].args, ['-d', '.']);
  assert.equal(spawned[0].opts.cwd, 'C:\\repo\\x;new-tab calc');
  assert.ok(!spawned[0].args.join(' ').includes(';'));
  openFileWithApp('file:///C:/repo/dir', 'terminal', { apps, stat: () => ({ isDirectory: () => true }), spawn, env: {} });
  assert.equal(spawned[1].opts.cwd, 'C:\\repo\\dir');
});

test('M8: file URIs with a remote-looking host are refused', () => {
  assert.throws(() => parseFileUri('file://foo.localhost/C:/x.txt'), /INVALID_FILE_URI/);
  assert.throws(() => parseFileUri('file://attacker.example/share/x.txt'), /INVALID_FILE_URI/);
  assert.equal(parseFileUri('file://localhost/C:/x.txt').filePath, 'C:\\x.txt');
  assert.ok(parseFileUri('file://wsl$/Ubuntu/home/u/a.txt').filePath.startsWith('\\\\wsl$'));
});

test('I8: inline attachments are capped at 512 KB', () => {
  let read = 0;
  const big = readLocalFileForAttach('file:///C:/work/big.pdf', {
    stat: () => ({ isDirectory: () => false, size: MAX_ATTACH_MEDIA_BYTES + 1 }),
    readFile: () => { read++; return Buffer.alloc(1); },
  });
  assert.equal(MAX_ATTACH_MEDIA_BYTES, 512 * 1024);
  assert.equal(big.mode, 'mention');
  assert.equal(big.oversized, true);
  assert.equal(read, 0);
});

test('M5: MCP framing caps message size and decodes only the header', () => {
  const got = [];
  const r = createFrameReader((m) => got.push(m), { maxBytes: 100 });
  r(Buffer.from('{"a":1}\n{"b"'));
  r(Buffer.from(':2}\n'));
  r(Buffer.from('Content-Len'));
  r(Buffer.from('gth: 7\r\n\r\n{"c":3}'));
  r(Buffer.from(`Content-Length: 500\r\n\r\n${'x'.repeat(500)}{"d":4}\n`));
  r(Buffer.from(`${'y'.repeat(300)}\n{"e":5}\n`));
  assert.deepEqual(got, ['{"a":1}', '{"b":2}', '{"c":3}', '{"d":4}', '{"e":5}']);
});

test('M5: MCP tool arguments are validated like the page RPC', async () => {
  assert.equal(validateToolArgs('external_worker_run', { prompt: 'x', sessionId: '../x' }), 'invalid sessionId');
  assert.equal(validateToolArgs('external_worker_run', { prompt: 'x', cwd: 'relative' }), 'cwd must be an absolute path');
  assert.equal(validateToolArgs('external_worker_run', { prompt: 'x'.repeat(64001) }), 'prompt must be 1..64000 chars');
  assert.equal(validateToolArgs('external_worker_run', { waitOnly: true }), 'waitOnly needs sessionId');
  assert.equal(validateToolArgs('external_worker_run', { prompt: 'x', role: 'r'.repeat(81) }), 'invalid target/role/permission');
  assert.equal(validateToolArgs('external_ask', { prompt: 5 }), 'prompt must be 1..64000 chars');
  assert.equal(validateToolArgs('external_worker_run', { prompt: 'ok', cwd: 'C:\\work', waitMs: 0 }), '');
  let called = 0;
  const handle = createMcpHandler({
    runner: { listSessions: () => [], runSession: async () => { called++; return { ok: true }; }, ask: async () => ({ ok: true }) },
    providersStore: { list: () => [] },
    settingsStore: { get: () => ({ enabled: true }) },
    version: 't',
  });
  const res = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'external_worker_run', arguments: { prompt: 'x', sessionId: '../x' } } });
  assert.equal(JSON.parse(res.result.content[0].text).code, 'invalid-arguments');
  assert.equal(called, 0);
});

test('N-m8: .xml is not opened with the default app (Office mso-application handler)', () => {
  assert.equal(isSafeForDefaultApp('C:\a\doc.xml'), false);
});

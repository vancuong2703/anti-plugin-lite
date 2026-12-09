import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseFileUri,
  isWindowsRunnableFile,
  cleanGuiEnv,
  discoverOpenWithApps,
  buildOpenWithArgv,
  openFileWithApp,
  revealInExplorer,
  readLocalFileForAttach,
  isSafeForDefaultApp,
  launchDetached,
} from '../lib/open-with.mjs';

test('parseFileUri parses Windows drive paths and line/col anchors, rejects remote/non-file URIs', () => {
  const a = parseFileUri('file:///c%3A/TOOL/app/index.js#L12:3');
  assert.equal(a.filePath.toLowerCase(), 'c:\\tool\\app\\index.js');
  assert.equal(a.line, 12);
  assert.equal(a.column, 3);

  const b = parseFileUri('file:///C:/work/a.ts#45');
  assert.equal(b.line, 45);
  assert.equal(b.column, null);

  const c = parseFileUri('file:///C:/work/a.ts:10:2');
  assert.equal(c.filePath, 'C:\\work\\a.ts');
  assert.equal(c.line, 10);
  assert.equal(c.column, 2);

  assert.throws(() => parseFileUri('https://example.com/a.js'), /INVALID_FILE_URI/);
  assert.throws(() => parseFileUri('file://evil.com/share/a.txt'), /INVALID_FILE_URI/);
});

test('isWindowsRunnableFile blocks executables, scripts, trailing dots and NTFS ADS', () => {
  for (const bad of ['C:\\a\\x.exe', 'C:\\a\\x.bat ', 'C:\\a\\x.ps1...', 'C:\\a\\x.lnk', 'C:\\a\\doc.txt:evil']) {
    assert.equal(isWindowsRunnableFile(bad), true, bad);
  }
  for (const ok of ['C:\\a\\notes.md', 'C:\\a\\app.ts', 'C:\\a\\image.png']) {
    assert.equal(isWindowsRunnableFile(ok), false, ok);
  }
});

test('buildOpenWithArgv formats exact Windows CLI flags for each editor/terminal style', () => {
  const f = 'C:\\work\\a.ts';
  assert.deepEqual(buildOpenWithArgv({ style: 'vscode' }, f, { line: 12, column: 4 }), ['-g', 'C:\\work\\a.ts:12:4']);
  assert.deepEqual(buildOpenWithArgv({ style: 'vscode' }, f, { line: 12 }), ['-g', 'C:\\work\\a.ts:12:1']);
  assert.deepEqual(buildOpenWithArgv({ style: 'notepadpp' }, f, { line: 10, column: 2 }), ['-n10', '-c2', f]);
  assert.deepEqual(buildOpenWithArgv({ style: 'sublime' }, f, { line: 10, column: 2 }), ['C:\\work\\a.ts:10:2']);
  assert.deepEqual(buildOpenWithArgv({ style: 'zed' }, f, { line: 10 }), ['C:\\work\\a.ts:10']);
  assert.deepEqual(buildOpenWithArgv({ style: 'jetbrains' }, f, { line: 10, column: 2 }), ['--line', '10', '--column', '2', f]);
  assert.deepEqual(buildOpenWithArgv({ style: 'vs' }, f, {}), ['/Edit', f]);
  assert.deepEqual(buildOpenWithArgv({ style: 'terminal-wt' }, f, {}), ['-d', '.']);
  assert.deepEqual(buildOpenWithArgv({ style: 'terminal-gitbash' }, f, {}), ['--cd=C:\\work']);
  assert.deepEqual(buildOpenWithArgv({ style: 'terminal-wsl' }, f, {}), ['--cd', 'C:\\work']);
});

test('discoverOpenWithApps finds mocked Windows editors and system items', () => {
  const present = new Set([
    'C:\\Users\\u\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe',
    'C:\\Program Files\\Notepad++\\notepad++.exe',
    'C:\\Windows\\System32\\wsl.exe',
  ]);
  const apps = discoverOpenWithApps({
    env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local', PROGRAMFILES: 'C:\\Program Files', SystemRoot: 'C:\\Windows', PATH: '' },
    exists: (p) => present.has(p),
    readdir: () => [],
  });
  assert.deepEqual(apps.map((a) => a.id), ['vscode', 'notepadpp', 'default', 'explorer', 'wsl']);
});

test('openFileWithApp & revealInExplorer enforce security guards and clean GUI env', () => {
  const spawned = [];
  const spawn = (cmd, args, opts) => { spawned.push({ cmd, args, opts }); return { unref() {} }; };
  const stat = () => ({ isDirectory: () => false, size: 10 });
  const env = { PATH: 'C:\\Windows', ELECTRON_RUN_AS_NODE: '1', ANTIGRAVITY_CSRF_TOKEN: 'secret', AGY_TEST: '1', KEEP: 'yes' };
  const apps = [
    { id: 'vscode', label: 'VS Code', kind: 'editor', style: 'vscode', command: 'C:\\VSCode\\Code.exe' },
    { id: 'cmdwrap', label: 'Wrap', kind: 'editor', style: 'vscode', command: 'C:\\bin\\code.cmd' },
    { id: 'default', label: 'Default', kind: 'system', style: 'default', command: 'explorer.exe' },
  ];

  openFileWithApp('file:///C:/work/a.ts#L5:2', 'vscode', { apps, stat, spawn, env });
  assert.equal(spawned[0].cmd, 'C:\\VSCode\\Code.exe');
  assert.deepEqual(spawned[0].args, ['-g', 'C:\\work\\a.ts:5:2']);
  assert.equal(spawned[0].opts.env.ELECTRON_RUN_AS_NODE, undefined);
  assert.equal(spawned[0].opts.env.ANTIGRAVITY_CSRF_TOKEN, undefined);
  assert.equal(spawned[0].opts.env.KEEP, 'yes');

  // I9: a non-allowlisted type is revealed in Explorer instead of opened.
  const n0 = spawned.length;
  assert.deepEqual(openFileWithApp('file:///C:/work/a.exe', 'default', { apps, stat, spawn, env }), { ok: true, revealed: true });
  assert.equal(spawned[n0].cmd, 'explorer.exe');
  assert.match(spawned[n0].args[0], /^\/select,/);
  spawned.splice(n0);
  assert.throws(() => openFileWithApp('file:///C:/work/a.ts', 'nope', { apps, stat, spawn, env }), /UNKNOWN_APP/);
  assert.throws(() => openFileWithApp('file:///C:/work/a&b.ts', 'cmdwrap', { apps, stat, spawn, env }), /UNSAFE_CMD_ARG/);

  revealInExplorer('file:///C:/work/a.ts', { stat, spawn, env });
  assert.equal(spawned[1].cmd, 'explorer.exe');
  assert.deepEqual(spawned[1].args, ['/select,"C:\\work\\a.ts"']);
  assert.equal(spawned[1].opts.windowsVerbatimArguments, true);
  assert.equal(cleanGuiEnv(env).AGY_TEST, undefined);
});

test('readLocalFileForAttach classifies directory, media and code/oversized files', () => {
  const dirRes = readLocalFileForAttach('file:///C:/work', { stat: () => ({ isDirectory: () => true }) });
  assert.equal(dirRes.mode, 'mention');
  assert.equal(dirRes.kind, 'directory');

  const pngRes = readLocalFileForAttach('file:///C:/work/shot.png', {
    stat: () => ({ isDirectory: () => false, size: 4 }),
    readFile: () => Buffer.from([1, 2, 3, 4]),
  });
  assert.equal(pngRes.mode, 'media');
  assert.equal(pngRes.mimeType, 'image/png');
  assert.equal(pngRes.base64, Buffer.from([1, 2, 3, 4]).toString('base64'));

  const codeRes = readLocalFileForAttach('file:///C:/work/app.js', {
    stat: () => ({ isDirectory: () => false, size: 120 }),
  });
  assert.equal(codeRes.mode, 'mention');
  assert.equal(codeRes.kind, 'file');
  assert.equal(codeRes.oversized, false);

  const bigPng = readLocalFileForAttach('file:///C:/work/huge.png', {
    stat: () => ({ isDirectory: () => false, size: 11 * 1024 * 1024 }),
  });
  assert.equal(bigPng.mode, 'mention');
  assert.equal(bigPng.oversized, true);
});

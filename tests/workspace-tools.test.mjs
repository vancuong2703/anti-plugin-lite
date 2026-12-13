import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createPathGuard } from '../lib/path-guard.mjs';
import {
  FAST_CAP_BYTES,
  outlineFileText,
  quickOutline,
  readSlices,
  batchSearch,
  applyEdits,
  runChecks,
} from '../lib/workspace-tools.mjs';

function makeTempRepo(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-ws-tools-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('audit #1: git branch accepts only explicit read-only flags, never creation or mutation', async (t) => {
  const cwd = makeTempRepo(t);
  const allowed = ['--list', '-l', '--all', '-a', '--remotes', '-r', '--show-current', '-v', '-vv', '--verbose', '--no-color', '--color=never', '--sort=-committerdate', '--format=%(refname)', '--abbrev=12', '--merged', '--no-merged', '--contains', '--no-contains'];
  const blocked = ['new-branch', '-d', '-D', '-m', '-M', '-c', '-C', '-f', '-u', '--delete', '--move', '--copy', '--force', '--set-upstream-to=origin/main', '--unset-upstream', '--edit-description', '--unknown', '--'];
  for (const flag of [...allowed, ...blocked]) {
    let calls = 0;
    const out = await batchSearch({ cwd, queries: [{ type: 'git', subcommand: 'branch', args: [flag] }], gitExecFn: async (args) => {
      calls++;
      assert.deepEqual(args, ['branch', flag]);
      return { code: 0, stdout: 'safe' };
    } });
    assert.equal(calls, allowed.includes(flag) ? 1 : 0, flag);
    if (blocked.includes(flag)) assert.match(out, /bị chặn/);
  }
  let called = false;
  await batchSearch({ cwd, queries: [{ type: 'git', query: 'branch new-branch HEAD' }], gitExecFn: async () => { called = true; } });
  assert.equal(called, false);
});

test('audit #5: applyEdits rejects NUL anywhere and malformed UTF-8 without touching the batch', async (t) => {
  const cwd = makeTempRepo(t);
  const good = path.join(cwd, 'good.txt');
  const bad = path.join(cwd, 'bad.txt');
  fs.writeFileSync(good, 'Tiếng Việt');
  for (const buffer of [Buffer.concat([Buffer.from('a'.repeat(5000)), Buffer.from([0])]), Buffer.from([0x61, 0xc3, 0x28]), Buffer.from([0x61, 0xe2, 0x82])]) {
    fs.writeFileSync(bad, buffer);
    await assert.rejects(applyEdits({ cwd, files: [
      { path: 'good.txt', edits: [{ target: 'Việt', replacement: 'Nam' }] },
      { path: 'bad.txt', edits: [{ target: 'a', replacement: 'b' }] },
    ] }), /nhị phân|UTF-8 hợp lệ/);
    assert.equal(fs.readFileSync(good, 'utf8'), 'Tiếng Việt');
    assert.deepEqual(fs.readFileSync(bad), buffer);
  }
});

test('audit #6: applyEdits requires an explicit string replacement, including intentional empty strings', async (t) => {
  const cwd = makeTempRepo(t);
  const full = path.join(cwd, 'a.txt');
  for (const invalid of [{}, { replacement: null }, { newText: null }, { replacement: 42, newText: null }]) {
    fs.writeFileSync(full, 'Xin chào');
    await assert.rejects(applyEdits({ cwd, files: [{ path: 'a.txt', edits: [{ target: 'Xin ', ...invalid }] }] }), /newText\/replacement/);
    assert.equal(fs.readFileSync(full, 'utf8'), 'Xin chào');
  }
  for (const valid of [{ replacement: '' }, { newText: '' }, { newText: null, replacement: '' }]) {
    fs.writeFileSync(full, 'Xin chào');
    await applyEdits({ cwd, files: [{ path: 'a.txt', edits: [{ target: 'Xin ', ...valid }] }] });
    assert.equal(fs.readFileSync(full, 'utf8'), 'chào');
  }
});

test('outlineFileText covers >=13 languages', () => {
  const samples = [
    ['app.ts', 'export interface User { id: string }\nexport async function loadUser(id: string) {}'],
    ['mod.py', '@cache\nasync def fetch_data(x):\n    pass\nclass Worker:\n    pass'],
    ['main.go', 'type Config struct {}\nfunc (c *Config) Load() error { return nil }'],
    ['lib.rs', 'pub struct Engine {}\npub async fn start() {}'],
    ['App.java', 'public class App {\n  public static void main(String[] args) {}\n}'],
    ['Main.kt', 'class Service\nfun runTask(x: Int) {}'],
    ['core.cpp', 'namespace core {\nclass Engine {};\nint run(int x) { return x; }\n}'],
    ['Program.cs', 'public class Program {\n  public static async Task Run() {}\n}'],
    ['index.php', 'class Controller {}\nfunction handleRequest() {}'],
    ['worker.rb', 'module Jobs\nclass Runner\ndef perform; end'],
    ['View.swift', 'protocol Renderable {}\nfunc drawFrame() {}'],
    ['deploy.sh', 'deploy_all() {\n  echo ok\n}'],
    ['setup.ps1', 'function Install-App { Write-Output ok }'],
    ['styles.css', '.card { color: red; }\n@media (min-width: 600px) {}'],
    ['index.html', '<main><h1>Hello</h1></main>'],
    ['README.md', '# Title\n## Overview\n```js\n# not heading\n```'],
    ['config.yaml', 'name: agy-lite\nversion: 1'],
  ];
  assert.ok(samples.length >= 13);
  for (const [rel, code] of samples) {
    const out = outlineFileText(rel, code);
    assert.ok(!out.includes('(no symbols found)'), `Expected symbols for ${rel}, got:\n${out}`);
  }
});

test('quickOutline handles 40-file batch and stays strictly <= 8800 UTF-8 bytes', async (t) => {
  const cwd = makeTempRepo(t);
  const paths = [];
  for (let i = 1; i <= 40; i++) {
    const rel = `src/mod_${String(i).padStart(2, '0')}.js`;
    fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
    const body = Array.from({ length: 12 }, (_, k) => `export function fn_${i}_${k}_tiếngViệt_🚀() { return ${k}; }`).join('\n');
    fs.writeFileSync(path.join(cwd, rel), body, 'utf8');
    paths.push(rel);
  }
  const out = await quickOutline({ cwd, paths, maxFiles: 40, maxBytes: FAST_CAP_BYTES });
  assert.ok(out.startsWith('[quick_outline: 40 file(s)]'));
  assert.ok(Buffer.byteLength(out, 'utf8') <= FAST_CAP_BYTES);
  assert.ok(!out.includes('\uFFFD'));

  // Glob expansion inside quickOutline works via walkWorkspace(full, rel, state)
  const globOut = await quickOutline({ cwd, paths: ['src/mod_0*.js'], maxFiles: 40, maxBytes: FAST_CAP_BYTES });
  assert.ok(globOut.includes('mod_01.js'));
});

test('readSlices reads multiple ranges in parallel and respects Vietnamese/emoji UTF-8 byte cap', async (t) => {
  const cwd = makeTempRepo(t);
  const bigLines = Array.from({ length: 300 }, (_, i) => `Dòng ${i + 1}: Tiếng Việt có dấu đầy đủ 🚀✨ — kiểm tra cắt byte UTF-8 an toàn`).join('\n');
  fs.writeFileSync(path.join(cwd, 'vi.txt'), bigLines, 'utf8');
  fs.writeFileSync(path.join(cwd, 'a.js'), 'const a = 1;\nconst b = 2;\nconst c = 3;\n', 'utf8');

  const out = await readSlices({
    cwd,
    slices: [
      { path: 'vi.txt', startLine: 1, endLine: 200 },
      { path: 'a.js', startLine: 2, endLine: 3 },
    ],
    maxBytes: FAST_CAP_BYTES,
  });
  assert.ok(out.includes('const b = 2;'));
  assert.ok(Buffer.byteLength(out, 'utf8') <= FAST_CAP_BYTES);
  assert.ok(!out.includes('\uFFFD'));
});

test('batchSearch runs up to 20 mixed queries (text, regex, symbol, related, glob, fuzzy, git) and blocks mutating git', async (t) => {
  const cwd = makeTempRepo(t);
  fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'src/auth.mjs'), 'export function verifyToken(t) { return t.length > 0; }\n', 'utf8');
  fs.writeFileSync(path.join(cwd, 'src/app.mjs'), "import { verifyToken } from './auth.mjs';\nexport const run = () => verifyToken('ok');\n", 'utf8');

  const queries = [
    { type: 'text', query: 'verifyToken' },
    { type: 'regex', query: 'export\\s+function\\s+verify' },
    { type: 'symbol', query: 'verifyToken' },
    { type: 'related', query: 'src/auth.mjs' },
    { type: 'glob', query: 'src/*.mjs' },
    { type: 'fuzzy', query: 'auth verify' },
    { type: 'git', subcommand: 'status', args: ['--short'] },
    { type: 'git', subcommand: 'push', args: ['origin', 'main'] },
    { type: 'git', subcommand: 'branch', args: ['-D', 'main'] },
    ...Array.from({ length: 11 }, (_, i) => ({ type: 'text', query: `verifyToken` })),
  ];
  assert.equal(queries.length, 20);

  const out = await batchSearch({
    cwd,
    queries,
    gitExecFn: async (args) => ({ code: 0, stdout: `MOCK_GIT:${args.join(' ')}`, stderr: '', timedOut: false }),
    maxBytes: FAST_CAP_BYTES,
  });
  assert.ok(out.startsWith('[batch_search: 20 query(s)]'));
  assert.ok(out.includes('src/auth.mjs'), 'glob/fuzzy search must match src/auth.mjs via walkWorkspace');
  assert.ok(out.includes('MOCK_GIT:status --short'));
  assert.ok(out.includes('bị chặn: chỉ cho phép các lệnh git chỉ đọc'));
  assert.ok(out.includes('bị chặn: tham số không an toàn (-D)'));
  assert.ok(Buffer.byteLength(out, 'utf8') <= FAST_CAP_BYTES);
});

test('applyEdits supports exact, unique fuzzy, rejects ambiguous fuzzy, detects conflict, rolls back, and guards verify/UNC/protected', async (t) => {
  const cwd = makeTempRepo(t);
  const f1 = path.join(cwd, 'one.js');
  const f2 = path.join(cwd, 'two.js');
  fs.writeFileSync(f1, 'function alpha() {\r\n  const x = 1;\r\n  return x;\r\n}\r\n', 'utf8');
  fs.writeFileSync(f2, 'const dup = 1;\nconst dup = 1;\n', 'utf8');

  // 1. Unique fuzzy match (different indentation + LF vs CRLF) preserves CRLF
  const res1 = await applyEdits({
    cwd,
    files: [{
      path: 'one.js',
      edits: [{ oldText: 'const x = 1;\nreturn x;', newText: '  const x = 42;\n  return x;' }],
    }],
  });
  assert.ok(res1.includes('1 fuzzy'));
  assert.equal(fs.readFileSync(f1, 'utf8'), 'function alpha() {\r\n  const x = 42;\r\n  return x;\r\n}\r\n');

  // 2. Ambiguous fuzzy match aborts entire batch without touching disk
  await assert.rejects(
    () => applyEdits({
      cwd,
      files: [
        { path: 'one.js', edits: [{ oldText: '42', newText: '99' }] },
        { path: 'two.js', edits: [{ oldText: '  const dup = 1;', newText: 'const dup = 2;' }] },
      ],
    }),
    /Fuzzy-match mơ hồ|khớp nhiều vị trí/,
  );
  assert.ok(fs.readFileSync(f1, 'utf8').includes('42'), 'first file must remain untouched when batch aborts');

  // 3. Rollback on mid-batch write error restores earlier committed file
  await assert.rejects(
    () => applyEdits({
      cwd,
      files: [
        { path: 'one.js', edits: [{ oldText: '42', newText: '777' }] },
        { path: 'two.js', edits: [{ oldText: 'const dup = 1;\nconst dup = 1;', newText: 'const dup = 9;' }] },
      ],
      _writeFileHook: (_item, idx) => {
        if (idx === 1) throw new Error('simulated disk error');
      },
    }),
    /đã rollback 1 file/,
  );
  assert.ok(fs.readFileSync(f1, 'utf8').includes('42'), 'one.js must be rolled back after second file write failure');

  // 4. Verify requires allowExec
  await assert.rejects(
    () => applyEdits({
      cwd,
      files: [{ path: 'one.js', edits: [{ oldText: '42', newText: '43' }] }],
      verify: 'echo ok',
      allowExec: false,
    }),
    /fastToolsExec/,
  );

  // 5. UNC and protected paths blocked
  await assert.rejects(
    () => applyEdits({ cwd: '\\\\evil\\share\\repo', files: [{ path: 'a.js', edits: [{ oldText: 'a', newText: 'b' }] }] }),
    /UNC/,
  );
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.git', 'config'), '[core]\n', 'utf8');
  await assert.rejects(
    () => applyEdits({ cwd, files: [{ path: '.git/config', edits: [{ oldText: '[core]', newText: '[x]' }] }] }),
    /bị chặn/,
  );
});

test('runChecks runs parallel commands with Windows error hydration, deduplication, and <= 8800 UTF-8 bytes', async (t) => {
  const cwd = makeTempRepo(t);
  fs.mkdirSync(path.join(cwd, 'src'), { recursive: true });
  const targetFile = path.join(cwd, 'src', 'calc.ts');
  fs.writeFileSync(targetFile, [
    'export function add(a: number, b: number) {',
    '  const sum = a + b;',
    '  return sum.toUpperCase();',
    '}',
    'export const ok = true;',
  ].join('\n'), 'utf8');

  const out = await runChecks({
    cwd,
    commands: ['npm run lint', 'npm test'],
    guard: createPathGuard(),
    execFn: async (cmd) => {
      if (cmd === 'npm run lint') return { code: 0, stdout: 'lint clean', stderr: '', timedOut: false };
      return {
        code: 1,
        stdout: '',
        stderr: `Error at ${targetFile}:3:14 - Property toUpperCase does not exist\nDuplicate ref src\\calc.ts(3,14)\n`,
        timedOut: false,
      };
    },
    maxBytes: FAST_CAP_BYTES,
  });

  assert.ok(out.includes('[PASS] npm run lint'));
  assert.ok(out.includes('[FAIL] npm test'));
  assert.ok(out.includes('[Error context]'));
  assert.ok(out.includes('>3:   return sum.toUpperCase();'));
  // Deduplicated: only one -- src/calc.ts:3 -- header
  assert.equal((out.match(/-- src\/calc\.ts:3 --/g) || []).length, 1);
  assert.ok(Buffer.byteLength(out, 'utf8') <= FAST_CAP_BYTES);
});

test('real subprocess integration: defaultGitExec and defaultExec work without mocks', async (t) => {
  // 1. Real git status in current repo
  const gitOut = await batchSearch({
    cwd: process.cwd(),
    queries: [{ type: 'git', subcommand: 'status', args: ['--short', '--branch'] }],
    maxBytes: FAST_CAP_BYTES,
  });
  assert.ok(gitOut.includes('## '), `Expected real git branch output, got:\n${gitOut}`);

  // 2. Real runChecks + applyEdits.verify in isolated temp dir
  const cwd = makeTempRepo(t);
  fs.writeFileSync(path.join(cwd, 'hello.js'), 'export const v = 1;\n', 'utf8');

  const failCmd = process.platform === 'win32'
    ? 'node -e "console.error(\'real-fail-check\'); process.exit(2)"; exit $LASTEXITCODE'
    : 'node -e "console.error(\'real-fail-check\'); process.exit(2)"';
  const chkOut = await runChecks({
    cwd,
    commands: [
      'node -e "console.log(\'real-pass-check\')"',
      failCmd,
    ],
    maxBytes: FAST_CAP_BYTES,
  });
  assert.ok(chkOut.includes('[PASS]') && chkOut.includes('exit 0') && chkOut.includes('real-pass-check'));
  assert.ok(chkOut.includes('[FAIL]') && chkOut.includes('exit 2') && chkOut.includes('real-fail-check'));

  const edOut = await applyEdits({
    cwd,
    files: [{ path: 'hello.js', edits: [{ oldText: 'v = 1', newText: 'v = 2' }] }],
    verify: 'node -e "console.log(\'verify-real-ok\')"',
    allowExec: true,
    maxBytes: FAST_CAP_BYTES,
  });
  assert.ok(edOut.includes('[verify: PASS (exit 0,'));
  assert.ok(edOut.includes('verify-real-ok'));
});

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { runSessionStartHook, readSessionSnapshotEnabled } from '../scripts/session-start-hook.mjs';

function makeTmp(t, prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('hooks.json matches strict Antigravity plugin root schema', () => {
  const raw = JSON.parse(fs.readFileSync(path.resolve('hooks.json'), 'utf8'));
  assert.ok(raw['workspace-snapshot']);
  assert.ok(Array.isArray(raw['workspace-snapshot'].SessionStart));
  const handler = raw['workspace-snapshot'].SessionStart[0];
  assert.equal(handler.type, 'command');
  assert.equal(handler.command, 'node ./scripts/session-start-hook.mjs');
  assert.equal(handler.timeout, 5);
});

test('runSessionStartHook emits strict protojson <=1500 UTF-8 bytes, deterministic, with normal/detached/worktree git', (t) => {
  const dataDir = makeTmp(t, 'agy-hook-data-');
  const cwd = makeTmp(t, 'agy-hook-ws-');
  fs.mkdirSync(path.join(cwd, '.git'), { recursive: true });
  fs.writeFileSync(path.join(cwd, '.git', 'HEAD'), 'ref: refs/heads/feat/fast-io\n', 'utf8');
  fs.mkdirSync(path.join(cwd, 'lib'), { recursive: true });
  fs.mkdirSync(path.join(cwd, 'lib', 'core'), { recursive: true });
  fs.mkdirSync(path.join(cwd, 'thư-mục-tiếng-việt'), { recursive: true });
  fs.writeFileSync(path.join(cwd, 'package.json'), JSON.stringify({
    name: 'demo',
    scripts: { test: 'node --test', build: 'node build.mjs', lint: 'echo ok' },
  }), 'utf8');

  const stdin = JSON.stringify({ conversationId: 'conv-123', cwd, workspacePaths: [cwd] });
  const r1 = runSessionStartHook(stdin, { dataDir });
  const r2 = runSessionStartHook(stdin, { dataDir });

  // Strict protojson: only top-level injectSteps, no additionalContext
  assert.deepEqual(Object.keys(r1), ['injectSteps']);
  assert.equal(r1.additionalContext, undefined);
  const msg = r1.injectSteps[0]?.systemMessage?.systemMessage;
  assert.equal(typeof msg, 'string');
  assert.ok(msg.includes('git: feat/fast-io'));
  assert.ok(msg.includes('scripts: build, lint, test'));
  assert.ok(msg.includes('lib/(core)'));
  assert.ok(!msg.includes('conv-123'));
  assert.deepEqual(r1, r2, 'snapshot must be deterministic across repeated runs');
  assert.ok(Buffer.byteLength(JSON.stringify(r1), 'utf8') <= 1500);

  // Detached HEAD
  fs.writeFileSync(path.join(cwd, '.git', 'HEAD'), '0123456789abcdef0123456789abcdef01234567\n', 'utf8');
  const rDetached = runSessionStartHook(stdin, { dataDir });
  assert.ok(rDetached.injectSteps[0].systemMessage.systemMessage.includes('git: detached@0123456789ab'));

  // Git worktree (.git file pointing to external gitdir)
  const wtCwd = makeTmp(t, 'agy-hook-wt-');
  const wtGitDir = makeTmp(t, 'agy-hook-gitdir-');
  fs.writeFileSync(path.join(wtGitDir, 'HEAD'), 'ref: refs/heads/worktree-branch\n', 'utf8');
  fs.writeFileSync(path.join(wtCwd, '.git'), `gitdir: ${wtGitDir}\n`, 'utf8');
  const rWt = runSessionStartHook(JSON.stringify({ cwd: wtCwd }), { dataDir });
  assert.ok(rWt.injectSteps[0].systemMessage.systemMessage.includes('git: worktree-branch'));
});

test('runSessionStartHook respects sessionSnapshot/enabled settings and fails open on UNC/sensitive/invalid input', (t) => {
  const dataDir = makeTmp(t, 'agy-hook-data-');
  const cwd = makeTmp(t, 'agy-hook-ws-');

  // sessionSnapshot: false -> {}
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ enabled: true, sessionSnapshot: false }), 'utf8');
  assert.equal(readSessionSnapshotEnabled(dataDir), false);
  assert.deepEqual(runSessionStartHook(JSON.stringify({ cwd }), { dataDir }), {});

  // enabled: false -> {}
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ enabled: false, sessionSnapshot: true }), 'utf8');
  assert.deepEqual(runSessionStartHook(JSON.stringify({ cwd }), { dataDir }), {});

  // enabled: true, sessionSnapshot: true -> UNC, sensitive, invalid JSON fail open to {}
  fs.writeFileSync(path.join(dataDir, 'settings.json'), JSON.stringify({ enabled: true, sessionSnapshot: true }), 'utf8');
  assert.deepEqual(runSessionStartHook(JSON.stringify({ cwd: '\\\\evil\\share\\repo' }), { dataDir }), {});
  assert.deepEqual(runSessionStartHook(JSON.stringify({ cwd: dataDir }), { dataDir }), {});
  assert.deepEqual(runSessionStartHook('{invalid json', { dataDir }), {});

  // Byte cap stress with long Vietnamese directory names
  for (let i = 0; i < 40; i++) {
    fs.mkdirSync(path.join(cwd, `thư-mục-dài-tiếng-việt-${String(i).padStart(2, '0')}-kiểm-tra-ngân-sách`), { recursive: true });
  }
  const bigRes = runSessionStartHook(JSON.stringify({ cwd }), { dataDir });
  const jsonStr = JSON.stringify(bigRes);
  assert.ok(Buffer.byteLength(jsonStr, 'utf8') <= 1500);
  assert.ok(!jsonStr.includes('\uFFFD'));
});

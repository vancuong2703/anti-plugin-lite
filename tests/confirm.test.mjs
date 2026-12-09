import test from 'node:test';
import assert from 'node:assert/strict';
import { confirmNative, serializeConfirm, CONFIRM_SCRIPT, encodeForEnv } from '../lib/confirm.mjs';

function fakeExec(result) {
  const calls = [];
  const exec = (bin, args, opts, cb) => {
    calls.push({ bin, args, opts });
    const listeners = {};
    queueMicrotask(() => {
      if (result === 'spawn-error') listeners.error?.(new Error('ENOENT'));
      else if (result instanceof Error) cb(result, '', '');
      else cb(null, result, '');
    });
    return { on: (ev, fn) => { listeners[ev] = fn; } };
  };
  return { exec, calls };
}

test('confirmNative passes user text only through base64 env vars and returns true only on Yes', async () => {
  const msg = 'Agy Lite: lưu nhà cung cấp API mới tới https://x.example?\'; Remove-Item C:\ -Recurse; "$(calc)"';
  const f = fakeExec('Yes\r\n');
  assert.equal(await confirmNative({ title: 'Agy Lite', message: msg }, { exec: f.exec, platform: 'win32', env: {} }), true);
  const { bin, args, opts } = f.calls[0];
  assert.match(bin, /^[A-Za-z]:\\.*\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i, 'absolute path, never a bare name (N-m6)');
  assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
  assert.equal(args[3], CONFIRM_SCRIPT, 'script is a constant');
  assert.ok(!CONFIRM_SCRIPT.includes('Remove-Item'));
  assert.equal(opts.windowsHide, false);
  assert.equal(opts.timeout, 120_000);
  assert.equal(Buffer.from(opts.env.AGY_LITE_CONFIRM_MESSAGE, 'base64').toString('utf16le'), msg);
  assert.equal(Buffer.from(opts.env.AGY_LITE_CONFIRM_TITLE, 'base64').toString('utf16le'), 'Agy Lite');
  assert.match(CONFIRM_SCRIPT, /MessageBox\]::Show\(\$m, \$t, 'YesNo', 'Warning'/);
  assert.equal(encodeForEnv('a\u0000b'), Buffer.from('a b', 'utf16le').toString('base64'));
});

test('confirmNative resolves false on No, timeout/error, spawn error, and non-Windows', async () => {
  assert.equal(await confirmNative({ message: 'x' }, { exec: fakeExec('No').exec, platform: 'win32' }), false);
  const timeoutErr = Object.assign(new Error('killed'), { killed: true, signal: 'SIGKILL' });
  assert.equal(await confirmNative({ message: 'x' }, { exec: fakeExec(timeoutErr).exec, platform: 'win32' }), false);
  assert.equal(await confirmNative({ message: 'x' }, { exec: fakeExec('spawn-error').exec, platform: 'win32' }), false);
  assert.equal(await confirmNative({ message: 'x' }, { exec: () => { throw new Error('boom'); }, platform: 'win32' }), false);
  const f = fakeExec('Yes');
  assert.equal(await confirmNative({ message: 'x' }, { exec: f.exec, platform: 'linux' }), false);
  assert.equal(f.calls.length, 0);
});

test('serializeConfirm refuses a second dialog while one is open', async () => {
  let release;
  const slow = () => new Promise((r) => { release = r; });
  const c = serializeConfirm(slow);
  const first = c({ message: 'a' });
  assert.equal(await c({ message: 'b' }), false);
  release(true);
  assert.equal(await first, true);
  assert.equal(await serializeConfirm(async () => { throw new Error('x'); })({}), false);
  assert.equal(await serializeConfirm(async () => 'yes')({}), false, 'only strict true counts');
});

test('N2: after a No the same kind is refused for 60 s without a dialog; other kinds still ask', async () => {
  let t = 1_000_000;
  const now = () => t;
  let answer = false;
  let dialogs = 0;
  const c = serializeConfirm(async () => { dialogs++; return answer; }, { now });
  assert.equal(await c({ kind: 'permission' }), false);
  assert.equal(dialogs, 1);
  answer = true;
  assert.equal(await c({ kind: 'permission' }), false, 'cooldown: refused silently');
  assert.equal(dialogs, 1);
  assert.equal(await c({ kind: 'provider:https://x.example' }), true, 'another kind still asks');
  assert.equal(dialogs, 2);
  t += 59_000;
  assert.equal(await c({ kind: 'permission' }), false);
  assert.equal(dialogs, 2);
  t += 2_000;
  assert.equal(await c({ kind: 'permission' }), true);
  assert.equal(dialogs, 3);
  // Errors and timeouts (false) start a cooldown too.
  const e = serializeConfirm(async () => { dialogs++; throw new Error('x'); }, { now });
  assert.equal(await e({ kind: 'path' }), false);
  const n = dialogs;
  assert.equal(await e({ kind: 'path' }), false);
  assert.equal(dialogs, n);
});

test('N2: at most 5 dialogs in any rolling 10 minutes, across kinds', async () => {
  let t = 5_000_000;
  let dialogs = 0;
  const c = serializeConfirm(async () => { dialogs++; return true; }, { now: () => t });
  for (let i = 0; i < 5; i++) { assert.equal(await c({ kind: `k${i}` }), true); t += 60_000; }
  assert.equal(await c({ kind: 'k9' }), false);
  assert.equal(dialogs, 5);
  t += 301_000; // the first dialog is now just over 10 minutes old
  assert.equal(await c({ kind: 'k9' }), true);
  assert.equal(dialogs, 6);
  assert.equal(await c({ kind: 'k10' }), false);
});

test('N2: the RPC layer passes a kind per category and honours the cooldown', async (t) => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const { createRpc } = await import('../lib/rpc.mjs');
  const { createSettingsStore } = await import('../lib/settings.mjs');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-n2-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const kinds = [];
  const rpc = createRpc({
    settings: createSettingsStore(dir), appData: dir, dataDir: path.join(dir, 'data'),
    deps: { confirmNative: async (o) => { kinds.push(o.kind); return false; }, now: () => 1 },
  });
  await assert.rejects(rpc('settings.set', { patch: { externalPermission: 'workspace-write' } }), /CONFIRM_DENIED/);
  await assert.rejects(rpc('settings.set', { patch: { externalPermission: 'workspace-exec' } }), /CONFIRM_DENIED/);
  assert.deepEqual(kinds, ['permission'], 'second raise refused without a dialog');
});

test('N-m7: bidi override characters are stripped from dialog text', () => {
  const decoded = Buffer.from(encodeForEnv('safe.example\u202Elpm.exe\u2066x\u200F'), 'base64').toString('utf16le');
  assert.ok(!/[\u202A-\u202E\u2066-\u2069\u200E\u200F]/.test(decoded));
});

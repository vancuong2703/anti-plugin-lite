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
  assert.equal(bin, 'powershell.exe');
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

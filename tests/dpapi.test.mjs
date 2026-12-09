import test from 'node:test';
import assert from 'node:assert/strict';
import { protectMany, unprotectMany, PROTECT_SCRIPT, UNPROTECT_SCRIPT } from '../lib/dpapi.mjs';

// Fake PowerShell: records argv/stdin and answers with a canned JSON array. No real process starts.
function fakeExec(reply) {
  const calls = [];
  const exec = (bin, args, opts, cb) => {
    const call = { bin, args, opts, stdin: '' };
    calls.push(call);
    return {
      on() {},
      stdin: {
        on() {},
        end(data) { call.stdin = String(data); queueMicrotask(() => (reply instanceof Error ? cb(reply, '', '') : cb(null, reply(JSON.parse(call.stdin)), ''))); },
      },
    };
  };
  return { exec, calls };
}

test('protectMany sends secrets over stdin only and uses CurrentUser scope', async () => {
  const f = fakeExec((items) => JSON.stringify(items.map((b) => `C${b}`)));
  const out = await protectMany(['sk-secret-1', 'sk-secret-2'], { exec: f.exec });
  assert.equal(out.length, 2);
  const { bin, args, stdin } = f.calls[0];
  assert.match(bin, /^[A-Za-z]:\\.*\\System32\\WindowsPowerShell\\v1\.0\\powershell\.exe$/i, 'absolute path, never a bare name (N-m6)');
  assert.equal(args[3], PROTECT_SCRIPT);
  assert.ok(!args.join(' ').includes('sk-secret'));
  assert.deepEqual(JSON.parse(stdin).map((b) => Buffer.from(b, 'base64').toString('utf8')), ['sk-secret-1', 'sk-secret-2']);
  assert.match(PROTECT_SCRIPT, /ProtectedData\]::Protect\(\$b, \$e, \[Security\.Cryptography\.DataProtectionScope\]::CurrentUser\)/);
  assert.match(UNPROTECT_SCRIPT, /ProtectedData\]::Unprotect/);
  assert.match(PROTECT_SCRIPT, /Add-Type -AssemblyName System\.Security/);
});

test('protectMany fails closed; unprotectMany maps failures to empty strings', async () => {
  await assert.rejects(protectMany(['a'], { exec: fakeExec(new Error('no ps')).exec }), /DPAPI_FAILED/);
  await assert.rejects(protectMany(['a', 'b'], { exec: fakeExec(() => '["x",""]').exec }), /DPAPI_FAILED/);
  await assert.rejects(protectMany(['a'], { exec: fakeExec(() => 'garbage').exec }), /DPAPI_FAILED/);
  const plainB64 = Buffer.from('hello', 'utf8').toString('base64');
  assert.deepEqual(await unprotectMany(['c1', 'c2'], { exec: fakeExec(() => JSON.stringify([plainB64, ''])).exec }), ['hello', '']);
  assert.deepEqual(await protectMany([]), []);
  assert.deepEqual(await unprotectMany([]), []);
});

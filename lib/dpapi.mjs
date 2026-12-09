// Windows DPAPI (CurrentUser) through PowerShell. Values travel over stdin, never on the command line.
import { execFile } from 'node:child_process';
import { powershellPath } from './winbin.mjs';

const ENTROPY = 'agy-lite/ai-providers/v1';

const script = (op) => [
  "$ErrorActionPreference = 'Stop'",
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  'Add-Type -AssemblyName System.Security',
  `$e = [Text.Encoding]::UTF8.GetBytes('${ENTROPY}')`,
  '$items = ([Console]::In.ReadToEnd() | ConvertFrom-Json)',
  '$out = New-Object System.Collections.Generic.List[string]',
  'foreach ($i in $items) {',
  '  try {',
  '    $b = [Convert]::FromBase64String([string]$i)',
  `    $r = [Security.Cryptography.ProtectedData]::${op}($b, $e, [Security.Cryptography.DataProtectionScope]::CurrentUser)`,
  '    $out.Add([Convert]::ToBase64String($r))',
  "  } catch { $out.Add('') }",
  '}',
  '[Console]::Out.Write((ConvertTo-Json -InputObject @($out.ToArray()) -Compress))',
].join('\n');

export const PROTECT_SCRIPT = script('Protect');
export const UNPROTECT_SCRIPT = script('Unprotect');

function runPs(scriptText, items, { exec = execFile, timeoutMs = 30_000 } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = exec(powershellPath(), ['-NoProfile', '-NonInteractive', '-Command', scriptText], {
        windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8',
      }, (err, stdout) => {
        if (err) { reject(new Error('DPAPI_FAILED')); return; }
        try {
          const parsed = JSON.parse(String(stdout).replace(/^﻿/, '').trim() || '[]');
          const arr = Array.isArray(parsed) ? parsed : [parsed];
          if (arr.length !== items.length) throw new Error('length');
          resolve(arr.map((x) => (typeof x === 'string' ? x : '')));
        } catch { reject(new Error('DPAPI_FAILED')); }
      });
    } catch { reject(new Error('DPAPI_FAILED')); return; }
    child.on?.('error', () => reject(new Error('DPAPI_FAILED')));
    child.stdin?.on?.('error', () => {});
    child.stdin?.end(JSON.stringify(items));
  });
}

/** Encrypts UTF-8 strings; returns base64 ciphertexts (same order). */
export async function protectMany(plains, opts) {
  if (!plains.length) return [];
  const out = await runPs(PROTECT_SCRIPT, plains.map((p) => Buffer.from(String(p), 'utf8').toString('base64')), opts);
  if (out.some((c) => !c)) throw new Error('DPAPI_FAILED');
  return out;
}

/** Decrypts base64 ciphertexts; an entry that cannot be decrypted becomes ''. */
export async function unprotectMany(ciphers, opts) {
  if (!ciphers.length) return [];
  const out = await runPs(UNPROTECT_SCRIPT, ciphers.map(String), opts);
  return out.map((b) => (b ? Buffer.from(b, 'base64').toString('utf8') : ''));
}

export const dpapiCrypto = Object.freeze({ protect: protectMany, unprotect: unprotectMany });

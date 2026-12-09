// Native Yes/No confirmation the page cannot forge: the sidecar shows a Windows MessageBox itself.
import { execFile } from 'node:child_process';
import { powershellPath } from './winbin.mjs';
import { createPromptGate, APPROVAL_COOLDOWN_MS, APPROVAL_WINDOW_MS, APPROVAL_MAX_PER_WINDOW } from './approval.mjs';

export const CONFIRM_TIMEOUT_MS = 120_000;
const MAX_TEXT = 600;

// Constant script: user text never becomes part of the code. It arrives base64-encoded (UTF-16LE) in env vars.
export const CONFIRM_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName PresentationFramework',
  '$t = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($env:AGY_LITE_CONFIRM_TITLE))',
  '$m = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($env:AGY_LITE_CONFIRM_MESSAGE))',
  "$r = [System.Windows.MessageBox]::Show($m, $t, 'YesNo', 'Warning', 'No', 'DefaultDesktopOnly')",
  '[Console]::Out.Write([string]$r)',
].join('\n');

// Control and bidi-override characters (U+202A-202E, U+2066-2069, U+200E/200F) are removed so a
// provider name or path cannot visually reorder the dialog text (N-m7).
const clean = (s) => String(s ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f‎‏‪-‮⁦-⁩]/g, ' ').slice(0, MAX_TEXT);
export const encodeForEnv = (s) => Buffer.from(clean(s), 'utf16le').toString('base64');

/**
 * Shows a native Yes/No dialog. Resolves true only on an explicit "Yes".
 * Timeout (120 s), any error, or a non-Windows platform resolves false.
 */
export function confirmNative({ title = 'Agy Lite', message = '' } = {}, {
  exec = execFile, platform = process.platform, timeoutMs = CONFIRM_TIMEOUT_MS, env = process.env,
} = {}) {
  if (platform !== 'win32') return Promise.resolve(false);
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      const child = exec(powershellPath(env), ['-NoProfile', '-NonInteractive', '-Command', CONFIRM_SCRIPT], {
        env: { ...env, AGY_LITE_CONFIRM_TITLE: encodeForEnv(title), AGY_LITE_CONFIRM_MESSAGE: encodeForEnv(message) },
        windowsHide: false,
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024,
        encoding: 'utf8',
      }, (err, stdout) => finish(!err && String(stdout ?? '').trim() === 'Yes'));
      child?.on?.('error', () => finish(false));
    } catch {
      finish(false);
    }
  });
}

export const CONFIRM_COOLDOWN_MS = APPROVAL_COOLDOWN_MS;
export const CONFIRM_WINDOW_MS = APPROVAL_WINDOW_MS;
export const CONFIRM_MAX_PER_WINDOW = APPROVAL_MAX_PER_WINDOW;

/**
 * Wraps a boolean confirm function with the shared anti-spam gate (N2, lib/approval.mjs):
 * one dialog at a time (a concurrent request is refused, no queue), 60 s cooldown after a
 * No/timeout/error for the kinds listed in isCooldownKind, at most 5 dialogs in any rolling 10 minutes. Resolves true only when fn resolved strictly true.
 * The RPC layer now goes through createApprovalBroker, which applies the same gate.
 */
export function serializeConfirm(fn = confirmNative, {
  now = Date.now, cooldownMs = CONFIRM_COOLDOWN_MS, windowMs = CONFIRM_WINDOW_MS, maxPerWindow = CONFIRM_MAX_PER_WINDOW,
} = {}) {
  const gate = createPromptGate({ now, cooldownMs, windowMs, maxPerWindow, maxQueue: 0 });
  return async (opts = {}) => (await gate.run(opts?.kind, async () => ((await fn(opts)) === true ? 'once' : 'deny'))) === 'once';
}

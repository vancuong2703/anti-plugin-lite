// Native Yes/No confirmation the page cannot forge: the sidecar shows a Windows MessageBox itself.
import { execFile } from 'node:child_process';
import { powershellPath } from './winbin.mjs';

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

export const CONFIRM_COOLDOWN_MS = 60_000;
export const CONFIRM_WINDOW_MS = 10 * 60_000;
export const CONFIRM_MAX_PER_WINDOW = 5;

/**
 * Wraps a confirm function against prompt bombing (N2):
 *  - only one dialog at a time; a concurrent request is refused;
 *  - after a No, a timeout or an error, requests of the same `kind` (caller key such as
 *    'permission', 'provider:<origin>', 'path', 'cwd') are refused for 60 s without a dialog;
 *  - at most 5 dialogs in any rolling 10 minutes across all kinds; beyond that, refused silently.
 */
export function serializeConfirm(fn = confirmNative, {
  now = Date.now, cooldownMs = CONFIRM_COOLDOWN_MS, windowMs = CONFIRM_WINDOW_MS, maxPerWindow = CONFIRM_MAX_PER_WINDOW,
} = {}) {
  let busy = false;
  const blockedUntil = new Map(); // kind -> time
  let shown = []; // dialog start times
  return async (opts = {}) => {
    if (busy) return false;
    const kind = typeof opts?.kind === 'string' && opts.kind ? opts.kind.slice(0, 300) : 'default';
    const t = now();
    if ((blockedUntil.get(kind) ?? 0) > t) return false;
    shown = shown.filter((x) => t - x < windowMs);
    if (shown.length >= maxPerWindow) return false;
    shown.push(t);
    busy = true;
    let yes = false;
    try { yes = (await fn(opts)) === true; } catch { yes = false; } finally { busy = false; }
    if (!yes) blockedUntil.set(kind, now() + cooldownMs);
    else blockedUntil.delete(kind);
    return yes;
  };
}

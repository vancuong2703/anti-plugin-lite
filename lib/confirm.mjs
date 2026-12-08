// Native Yes/No confirmation the page cannot forge: the sidecar shows a Windows MessageBox itself.
import { execFile } from 'node:child_process';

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

const clean = (s) => String(s ?? '').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ').slice(0, MAX_TEXT);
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
      const child = exec('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', CONFIRM_SCRIPT], {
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

/**
 * Wraps a confirm function so only one dialog is open at a time; concurrent requests are refused
 * (the page cannot queue up a burst of dialogs).
 */
export function serializeConfirm(fn = confirmNative) {
  let busy = false;
  return async (opts) => {
    if (busy) return false;
    busy = true;
    try { return (await fn(opts)) === true; } catch { return false; } finally { busy = false; }
  };
}

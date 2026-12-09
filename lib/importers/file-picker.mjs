// Native Windows WPF OpenFileDialog picker for ChatGPT exports (.zip / .json) so large files
// (up to 50 MB) are read straight from disk in the sidecar without hitting CDP's 512 KB payload cap.
import { execFile } from 'node:child_process';
import { powershellPath } from '../winbin.mjs';

export const PICK_FILE_TIMEOUT_MS = 120_000;

export const PICK_FILE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  'Add-Type -AssemblyName PresentationFramework',
  '$dlg = New-Object Microsoft.Win32.OpenFileDialog',
  "$dlg.Title = 'Select ChatGPT Export (.zip or .json)'",
  "$dlg.Filter = 'ChatGPT Export (*.zip;*.json)|*.zip;*.json|All files (*.*)|*.*'",
  '$dlg.CheckFileExists = $true',
  '$dlg.Multiselect = $false',
  'if ($dlg.ShowDialog() -eq $true) {',
  '  [Console]::Out.Write($dlg.FileName)',
  '}',
].join('\n');

export function pickChatGptFile({
  exec = execFile,
  platform = process.platform,
  timeoutMs = PICK_FILE_TIMEOUT_MS,
  env = process.env,
} = {}) {
  if (platform !== 'win32') {
    return Promise.resolve({ ok: false, cancelled: true, unsupported: true });
  }
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    try {
      const child = exec(
        powershellPath(env),
        ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-STA', '-Command', PICK_FILE_SCRIPT],
        {
          env,
          windowsHide: false,
          timeout: timeoutMs,
          killSignal: 'SIGKILL',
          maxBuffer: 64 * 1024,
          encoding: 'utf8',
        },
        (err, stdout) => {
          if (err) return finish({ ok: false, cancelled: true });
          const filePath = String(stdout ?? '').trim();
          if (!filePath) return finish({ ok: false, cancelled: true });
          return finish({ ok: true, filePath });
        },
      );
      child?.on?.('error', () => finish({ ok: false, cancelled: true }));
    } catch {
      finish({ ok: false, cancelled: true });
    }
  });
}

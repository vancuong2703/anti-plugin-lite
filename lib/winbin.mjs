// Absolute paths for system tools: a bare name is resolved with the current/child working
// directory searched first, so a planted powershell.exe could forge confirmations (N-m6).
import path from 'node:path';

const sysRoot = (env = process.env) => env.SystemRoot || env.SYSTEMROOT || env.windir || 'C:/Windows';
export const powershellPath = (env) => path.win32.join(sysRoot(env), 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
export const taskkillPath = (env) => path.win32.join(sysRoot(env), 'System32', 'taskkill.exe');

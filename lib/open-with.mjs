// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/launcher.mjs (Windows open-with, reveal, file attach)
import fs from 'node:fs';
import path from 'node:path';
import { spawn as nodeSpawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const RUNNABLE_EXTS = new Set([
  '.exe', '.com', '.bat', '.cmd', '.ps1', '.psm1', '.psd1',
  '.vbs', '.vbe', '.js', '.jse', '.wsf', '.wsh', '.hta',
  '.msi', '.msp', '.scr', '.pif', '.reg', '.msc', '.cpl',
  '.lnk', '.url', '.jar',
]);

const WIN_CMD_UNSAFE_RE = /[\r\n"&|<>^%!]/;
// Inline attachments travel back through the CDP reply: keep them small (I8).
export const MAX_ATTACH_MEDIA_BYTES = 512 * 1024;
const OPEN_WITH_CACHE_TTL_MS = 60_000;

const ATTACH_MEDIA_MIME = Object.freeze({
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.bmp': 'image/bmp', '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.doc': 'application/msword',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.xls': 'application/vnd.ms-excel',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.ppt': 'application/vnd.ms-powerpoint',
  '.zip': 'application/zip',
  '.mp4': 'video/mp4', '.webm': 'video/webm',
  '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4',
  '.aac': 'audio/aac', '.ogg': 'audio/ogg', '.flac': 'audio/flac',
});

function parsePositiveInt(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function parseHashLineCol(hash) {
  const h = String(hash ?? '').replace(/^#/, '');
  if (!h) return { line: null, column: null };
  let m = /^L(\d+)(?:(?:C|:)(\d+))?(?:-L?\d+(?:(?:C|:)\d+)?)?$/i.exec(h);
  if (m) return { line: parsePositiveInt(m[1]), column: parsePositiveInt(m[2]) };
  m = /^(\d+)(?::(\d+))?$/.exec(h);
  if (m) return { line: parsePositiveInt(m[1]), column: parsePositiveInt(m[2]) };
  return { line: null, column: null };
}

function stripTrailingColonLine(p) {
  const base = path.win32.basename(p);
  const m = /^(.*?):(\d+)(?::(\d+))?$/.exec(base);
  if (!m || !m[1]) return { filePath: p, line: null, column: null };
  const dir = p.slice(0, p.length - base.length);
  return { filePath: dir + m[1], line: parsePositiveInt(m[2]), column: parsePositiveInt(m[3]) };
}

export function parseFileUri(rawUri) {
  if (typeof rawUri !== 'string' || !rawUri.startsWith('file://')) throw new Error('INVALID_FILE_URI');
  let normalized = rawUri.trim();
  if (normalized.startsWith('file:////')) normalized = 'file://' + normalized.slice('file:////'.length);
  let url;
  try { url = new URL(normalized); } catch { throw new Error('INVALID_FILE_URI'); }
  if (url.protocol !== 'file:') throw new Error('INVALID_FILE_URI');
  const host = url.hostname.toLowerCase();
  // Only local paths (WHATWG maps "localhost" to an empty host) and WSL shares; any other host
  // would make the following stat() start SMB/name resolution (M8).
  if (host && host !== 'wsl$' && host !== 'wsl.localhost') {
    throw new Error('INVALID_FILE_URI');
  }
  const fromHash = parseHashLineCol(url.hash);
  url.hash = '';
  url.search = '';
  let filePath;
  try { filePath = fileURLToPath(url); } catch { throw new Error('INVALID_FILE_URI'); }
  let line = fromHash.line;
  let column = fromHash.column;
  if (line == null) {
    const stripped = stripTrailingColonLine(filePath);
    if (stripped.line != null) {
      filePath = stripped.filePath;
      line = stripped.line;
      column = stripped.column;
    }
  }
  return { filePath, uri: pathToFileURL(filePath).href, line, column };
}

export function isWindowsRunnableFile(filePath) {
  const s = String(filePath ?? '').trim();
  if (!s) return false;
  const withoutDrive = /^[a-zA-Z]:/.test(s) ? s.slice(2) : s;
  if (withoutDrive.includes(':')) return true; // NTFS Alternate Data Stream
  const clean = s.replace(/[.\s]+$/, '');
  const ext = path.win32.extname(clean).toLowerCase();
  return RUNNABLE_EXTS.has(ext);
}

// Extensions the "default app" action may hand to ShellExecute (I9): documents without macros,
// images, plain text and media. Anything else is revealed in Explorer instead of opened.
export const SAFE_DEFAULT_EXTS = new Set([
  '.txt', '.md', '.markdown', '.log', '.csv', '.tsv', '.json', '.jsonc', '.yaml', '.yml', '.toml', '.ini', '.xml',
  '.pdf', '.docx', '.xlsx', '.pptx', '.odt', '.ods', '.odp',
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.ico', '.tif', '.tiff', '.avif', '.heic',
  '.mp3', '.wav', '.m4a', '.aac', '.ogg', '.flac', '.mp4', '.webm', '.mov', '.mkv', '.avi',
]);

export function isSafeForDefaultApp(filePath) {
  const s = String(filePath ?? '');
  if (!s.trim() || s !== s.replace(/[.\s]+$/, '')) return false; // trailing dots/spaces change what Windows opens
  const withoutDrive = /^[a-zA-Z]:/.test(s) ? s.slice(2) : s;
  if (withoutDrive.includes(':')) return false; // NTFS alternate data stream
  return SAFE_DEFAULT_EXTS.has(path.win32.extname(s).toLowerCase());
}

// Every detached launch gets an 'error' listener: a missing exe, a broken WindowsApps alias or
// EACCES must never become an uncaught exception that kills the sidecar (I7).
export function launchDetached(spawn, cmd, args, opts) {
  const child = spawn(cmd, args, opts);
  child?.on?.('error', (e) => {
    try { process.stderr.write(`[agy-lite] launch failed: ${path.win32.basename(String(cmd))}: ${e?.code || e?.message || e}\n`); } catch { /* ignore */ }
  });
  child?.unref?.();
  return child;
}

export function cleanGuiEnv(env = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(env ?? {})) {
    if (v === undefined) continue;
    const up = k.toUpperCase();
    if (up === 'ELECTRON_RUN_AS_NODE' || up === 'NODE_OPTIONS' || up === 'NODE_USE_ENV_PROXY') continue;
    if (up.startsWith('ANTIGRAVITY_') || up.startsWith('AGY_')) continue;
    out[k] = v;
  }
  return out;
}

function findInPath(cli, winExeName, env, exists) {
  const pathVal = env.PATH || env.Path || '';
  for (const rawDir of pathVal.split(';')) {
    const dir = rawDir.trim().replace(/^"|"$/g, '');
    if (!dir) continue;
    const exe = path.win32.join(dir, `${cli}.exe`);
    if (exists(exe)) return exe;
    for (const ext of ['.cmd', '.bat']) {
      const cmd = path.win32.join(dir, `${cli}${ext}`);
      if (!exists(cmd)) continue;
      if (winExeName) {
        const up1 = path.win32.resolve(dir, '..', winExeName);
        if (exists(up1)) return up1;
        const up3 = path.win32.resolve(dir, '..', '..', '..', winExeName);
        if (exists(up3)) return up3;
      }
      return cmd;
    }
  }
  return null;
}

function firstExisting(candidates, exists) {
  for (const c of candidates) if (c && exists(c)) return c;
  return null;
}

function scanWinVisualStudio(env, exists, readdir) {
  const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)']].filter(Boolean);
  const found = [];
  for (const r of roots) {
    const base = path.win32.join(r, 'Microsoft Visual Studio');
    let years = [];
    try { years = readdir(base); } catch { continue; }
    for (const y of years.sort().reverse()) {
      let editions = [];
      try { editions = readdir(path.win32.join(base, y)); } catch { continue; }
      for (const ed of editions) {
        const exe = path.win32.join(base, y, ed, 'Common7', 'IDE', 'devenv.exe');
        if (exists(exe)) found.push(exe);
      }
    }
  }
  return found[0] ?? null;
}

const JETBRAINS_IDES = [
  ['idea', 'IntelliJ IDEA', 'idea64.exe'],
  ['pycharm', 'PyCharm', 'pycharm64.exe'],
  ['webstorm', 'WebStorm', 'webstorm64.exe'],
  ['goland', 'GoLand', 'goland64.exe'],
  ['rider', 'Rider', 'rider64.exe'],
  ['clion', 'CLion', 'clion64.exe'],
  ['phpstorm', 'PhpStorm', 'phpstorm64.exe'],
  ['datagrip', 'DataGrip', 'datagrip64.exe'],
];

function scanWinJetBrains(env, exists, readdir) {
  const roots = [
    env.LOCALAPPDATA ? path.win32.join(env.LOCALAPPDATA, 'Programs') : null,
    env.PROGRAMFILES ? path.win32.join(env.PROGRAMFILES, 'JetBrains') : null,
  ].filter(Boolean);
  const byId = new Map();
  for (const r of roots) {
    let dirs = [];
    try { dirs = readdir(r); } catch { continue; }
    for (const d of dirs) {
      for (const [id, label, exeName] of JETBRAINS_IDES) {
        if (byId.has(id)) continue;
        const exe = path.win32.join(r, d, 'bin', exeName);
        if (exists(exe)) byId.set(id, { id, label, kind: 'editor', style: 'jetbrains', command: exe });
      }
    }
  }
  return [...byId.values()];
}

export function discoverOpenWithApps({ env = process.env, exists = fs.existsSync, readdir = fs.readdirSync } = {}) {
  const local = env.LOCALAPPDATA || '';
  const pf = env.PROGRAMFILES || '';
  const pf86 = env['PROGRAMFILES(X86)'] || '';
  const sysRoot = env.SystemRoot || 'C:\\Windows';
  const apps = [];
  const addEditor = (id, label, style, candidates, cli, exeName) => {
    const cmd = firstExisting(candidates, exists) || (cli ? findInPath(cli, exeName, env, exists) : null);
    if (cmd) apps.push({ id, label, kind: 'editor', style, command: cmd });
  };

  addEditor('vscode', 'VS Code', 'vscode', [
    local && path.win32.join(local, 'Programs', 'Microsoft VS Code', 'Code.exe'),
    pf && path.win32.join(pf, 'Microsoft VS Code', 'Code.exe'),
  ], 'code', 'Code.exe');
  addEditor('vscode-insiders', 'VS Code Insiders', 'vscode', [
    local && path.win32.join(local, 'Programs', 'Microsoft VS Code Insiders', 'Code - Insiders.exe'),
    pf && path.win32.join(pf, 'Microsoft VS Code Insiders', 'Code - Insiders.exe'),
  ], 'code-insiders', 'Code - Insiders.exe');
  addEditor('cursor', 'Cursor', 'vscode', [
    local && path.win32.join(local, 'Programs', 'cursor', 'Cursor.exe'),
    pf && path.win32.join(pf, 'cursor', 'Cursor.exe'),
  ], 'cursor', 'Cursor.exe');
  addEditor('windsurf', 'Windsurf', 'vscode', [
    local && path.win32.join(local, 'Programs', 'Windsurf', 'Windsurf.exe'),
    pf && path.win32.join(pf, 'Windsurf', 'Windsurf.exe'),
  ], 'windsurf', 'Windsurf.exe');
  addEditor('trae', 'Trae', 'vscode', [
    local && path.win32.join(local, 'Programs', 'Trae', 'Trae.exe'),
    pf && path.win32.join(pf, 'Trae', 'Trae.exe'),
  ], 'trae', 'Trae.exe');
  addEditor('zed', 'Zed', 'zed', [
    local && path.win32.join(local, 'Programs', 'Zed', 'Zed.exe'),
    local && path.win32.join(local, 'Programs', 'Zed', 'bin', 'zed.exe'),
  ], 'zed', 'Zed.exe');
  addEditor('antigravity', 'Antigravity', 'vscode', [
    local && path.win32.join(local, 'Programs', 'Antigravity', 'Antigravity.exe'),
    local && path.win32.join(local, 'Programs', 'antigravity', 'Antigravity.exe'),
  ], 'antigravity', 'Antigravity.exe');
  addEditor('sublime', 'Sublime Text', 'sublime', [
    pf && path.win32.join(pf, 'Sublime Text', 'sublime_text.exe'),
    pf && path.win32.join(pf, 'Sublime Text 3', 'sublime_text.exe'),
  ], 'subl', 'sublime_text.exe');
  addEditor('notepadpp', 'Notepad++', 'notepadpp', [
    pf && path.win32.join(pf, 'Notepad++', 'notepad++.exe'),
    pf86 && path.win32.join(pf86, 'Notepad++', 'notepad++.exe'),
  ], 'notepad++', 'notepad++.exe');

  const vsExe = scanWinVisualStudio(env, exists, readdir);
  if (vsExe) apps.push({ id: 'visualstudio', label: 'Visual Studio', kind: 'editor', style: 'vs', command: vsExe });
  apps.push(...scanWinJetBrains(env, exists, readdir));

  apps.push({ id: 'default', label: 'Ứng dụng mặc định', kind: 'system', style: 'default', command: 'explorer.exe' });
  apps.push({ id: 'explorer', label: 'File Explorer', kind: 'system', style: 'explorer', command: 'explorer.exe' });

  const wtCandidate = local && path.win32.join(local, 'Microsoft', 'WindowsApps', 'wt.exe');
  const wtCmd = firstExisting([wtCandidate], exists) || findInPath('wt', 'wt.exe', env, exists);
  if (wtCmd) apps.push({ id: 'terminal', label: 'Windows Terminal', kind: 'terminal', style: 'terminal-wt', command: wtCmd });

  const gitBash = firstExisting([
    pf && path.win32.join(pf, 'Git', 'git-bash.exe'),
    pf86 && path.win32.join(pf86, 'Git', 'git-bash.exe'),
    local && path.win32.join(local, 'Programs', 'Git', 'git-bash.exe'),
  ], exists);
  if (gitBash) apps.push({ id: 'git-bash', label: 'Git Bash', kind: 'terminal', style: 'terminal-gitbash', command: gitBash });

  const wsl = path.win32.join(sysRoot, 'System32', 'wsl.exe');
  if (exists(wsl)) apps.push({ id: 'wsl', label: 'WSL', kind: 'terminal', style: 'terminal-wsl', command: wsl });

  return apps;
}

export function buildOpenWithArgv(app, filePath, { isDir = false, line = null, column = null } = {}) {
  const targetDir = isDir ? filePath : path.win32.dirname(filePath);
  const ln = parsePositiveInt(line);
  const col = parsePositiveInt(column);
  switch (app.style) {
    case 'vscode':
      return isDir ? [filePath] : (ln ? ['-g', `${filePath}:${ln}:${col || 1}`] : [filePath]);
    case 'zed':
    case 'sublime':
      return isDir ? [filePath] : [ln ? `${filePath}:${ln}${col ? `:${col}` : ''}` : filePath];
    case 'notepadpp':
      return isDir ? [filePath] : [...(ln ? [`-n${ln}`, ...(col ? [`-c${col}`] : [])] : []), filePath];
    case 'jetbrains':
      return isDir ? [filePath] : [...(ln ? ['--line', String(ln), ...(col ? ['--column', String(col)] : [])] : []), filePath];
    case 'vs':
      return isDir ? [filePath] : ['/Edit', filePath];
    case 'terminal-wt':
      // wt.exe splits its command line on ';' even inside quotes: never put the path on it (I10).
      // The directory is passed as the child's cwd instead (see openFileWithApp).
      return ['-d', '.'];
    case 'terminal-gitbash':
      return [`--cd=${targetDir}`];
    case 'terminal-wsl':
      return ['--cd', targetDir];
    default:
      return [filePath];
  }
}

let cachedApps = null;
let cachedAt = 0;

export function listOpenWithApps(opts) {
  const now = Date.now();
  if (!opts && cachedApps && now - cachedAt < OPEN_WITH_CACHE_TTL_MS) {
    return cachedApps.map(({ id, label, kind }) => ({ id, label, kind }));
  }
  const apps = discoverOpenWithApps(opts);
  if (!opts) { cachedApps = apps; cachedAt = now; }
  return apps.map(({ id, label, kind }) => ({ id, label, kind }));
}

export function revealInExplorer(rawUri, { stat = fs.statSync, spawn = nodeSpawn, env = process.env } = {}) {
  const { filePath } = parseFileUri(rawUri);
  try { stat(filePath); } catch { throw new Error('FILE_NOT_FOUND'); }
  const norm = filePath.replace(/\//g, '\\');
  const opts = { detached: true, stdio: 'ignore', windowsHide: false, env: cleanGuiEnv(env) };
  let args;
  if (/^[a-zA-Z]:\\?$/.test(norm)) {
    args = [norm.endsWith('\\') ? norm : `${norm}\\`];
  } else {
    const clean = norm.replace(/\\+$/, '').replace(/"/g, '');
    args = [`/select,"${clean}"`];
    opts.windowsVerbatimArguments = true;
  }
  launchDetached(spawn, 'explorer.exe', args, opts);
  return { ok: true };
}

export function openFileWithApp(rawUri, appId, { line = null, column = null, apps, stat = fs.statSync, spawn = nodeSpawn, env = process.env } = {}) {
  const parsed = parseFileUri(rawUri);
  let st;
  try { st = stat(parsed.filePath); } catch { throw new Error('FILE_NOT_FOUND'); }
  const isDir = Boolean(st?.isDirectory?.());
  const list = apps ?? (cachedApps && Date.now() - cachedAt < OPEN_WITH_CACHE_TTL_MS ? cachedApps : discoverOpenWithApps({ env }));
  const app = list.find((a) => a.id === appId);
  if (!app) throw new Error('UNKNOWN_APP');
  if (app.style === 'explorer') return revealInExplorer(parsed.uri, { stat, spawn, env });
  if (app.style === 'default') {
    // Allowlist, not blocklist (I9): anything not known to be a plain document/media file is
    // shown in Explorer instead of being handed to ShellExecute.
    if (!isDir && !isSafeForDefaultApp(parsed.filePath)) {
      revealInExplorer(parsed.uri, { stat, spawn, env });
      return { ok: true, revealed: true };
    }
    launchDetached(spawn, 'explorer.exe', [parsed.filePath.replace(/\//g, '\\')], {
      detached: true, stdio: 'ignore', windowsHide: false, env: cleanGuiEnv(env),
    });
    return { ok: true };
  }
  const targetLine = parsePositiveInt(line) ?? parsed.line;
  const targetCol = parsePositiveInt(column) ?? parsed.column;
  const args = buildOpenWithArgv(app, parsed.filePath, { isDir, line: targetLine, column: targetCol });
  const spawnOpts = { detached: true, stdio: 'ignore', windowsHide: app.kind !== 'terminal', env: cleanGuiEnv(env) };
  if (app.style === 'terminal-wt') spawnOpts.cwd = isDir ? parsed.filePath : path.win32.dirname(parsed.filePath);
  let cmd = app.command;
  let finalArgs = args;
  if (/\.(?:cmd|bat)$/i.test(cmd)) {
    if (WIN_CMD_UNSAFE_RE.test(cmd) || args.some((a) => WIN_CMD_UNSAFE_RE.test(a))) {
      throw new Error('UNSAFE_CMD_ARG');
    }
    const quoted = [cmd, ...args].map((a) => `"${a}"`).join(' ');
    cmd = 'cmd.exe';
    finalArgs = ['/d', '/s', '/c', `"${quoted}"`];
    spawnOpts.windowsVerbatimArguments = true;
  }
  launchDetached(spawn, cmd, finalArgs, spawnOpts);
  return { ok: true };
}

export function readLocalFileForAttach(rawUri, { stat = fs.statSync, readFile = fs.readFileSync } = {}) {
  const { filePath, uri } = parseFileUri(rawUri);
  let st;
  try { st = stat(filePath); } catch { throw new Error('FILE_NOT_FOUND'); }
  const name = path.win32.basename(filePath);
  if (st?.isDirectory?.()) {
    return { ok: true, mode: 'mention', kind: 'directory', uri, path: filePath, name, isDirectory: true };
  }
  const size = Number(st?.size) || 0;
  const ext = path.win32.extname(name).toLowerCase();
  const mimeType = ATTACH_MEDIA_MIME[ext] ?? null;
  if (mimeType && size <= MAX_ATTACH_MEDIA_BYTES) {
    const buf = readFile(filePath);
    return {
      ok: true, mode: 'media', kind: 'file', uri, path: filePath, name,
      mimeType, size: buf.length, base64: Buffer.from(buf).toString('base64'), isDirectory: false,
    };
  }
  return {
    ok: true, mode: 'mention', kind: 'file', uri, path: filePath, name,
    size, oversized: Boolean(mimeType && size > MAX_ATTACH_MEDIA_BYTES), isDirectory: false,
  };
}

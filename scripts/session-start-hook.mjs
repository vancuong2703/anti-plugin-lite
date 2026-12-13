// Ultra-fast SessionStart hook injecting a deterministic workspace snapshot (<= 1500 UTF-8 bytes JSON).
// Imports ONLY Node built-ins for minimal cold start; fail-open '{}' on any error or disabled setting.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_OUTPUT_JSON_BYTES = 1500;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.cache', 'target', '__pycache__', '.venv']);
const EXPAND_SUBDIRS = new Set(['src', 'lib', 'app', 'packages', 'renderer', 'scripts', 'tests']);
const MANIFEST_FILES = ['Cargo.toml', 'go.mod', 'pyproject.toml', 'pom.xml', 'Makefile'];

const isForeignUncPath = (p) => /^[\\/]{2}/.test(String(p))
  && !/^[\\/]{2}(?:wsl\$|wsl\.localhost)(?:[\\/]|$)/i.test(String(p));

function normKey(p) {
  const r = path.resolve(String(p));
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

function isInsidePath(parent, child) {
  if (!parent || !child) return false;
  const rel = path.relative(normKey(parent), normKey(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function isDeniedWorkdir(dir, { home = os.homedir(), env = process.env, dataDir = '' } = {}) {
  if (!dir || typeof dir !== 'string') return true;
  if (isForeignUncPath(dir)) return true;
  const resolved = path.resolve(dir);
  if (path.parse(resolved).root === resolved || path.dirname(resolved) === resolved) return true;
  const gemini = home ? path.join(home, '.gemini') : '';
  const sensitive = [home, env.APPDATA, env.LOCALAPPDATA, env.USERPROFILE, gemini, dataDir].filter(Boolean);
  if (sensitive.some((s) => isInsidePath(resolved, s))) return true;
  const protectedTrees = [
    gemini,
    dataDir,
    env.APPDATA && path.join(env.APPDATA, 'Microsoft'),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft'),
    ...(home ? ['.ssh', '.aws', '.azure', '.kube', '.docker'].map((s) => path.join(home, s)) : []),
  ].filter(Boolean);
  if (protectedTrees.some((t) => isInsidePath(t, resolved))) return true;
  return false;
}

function sliceUtf8Bytes(str, maxBytes) {
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) return str;
  return buf.subarray(0, Math.max(0, maxBytes)).toString('utf8').replace(/\uFFFD+$/, '');
}

export function resolvePluginDataDir({ env = process.env, home = os.homedir() } = {}) {
  const explicit = String(env.AGY_LITE_DATA_DIR || env.PLUGIN_DATA || '').trim();
  if (explicit) return explicit;
  return path.join(home, '.gemini', 'antigravity', 'plugin_data', 'agy-lite');
}

export function readSessionSnapshotEnabled(dataDir) {
  try {
    const raw = fs.readFileSync(path.join(dataDir, 'settings.json'), 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      if (parsed.enabled === false) return false;
      if (parsed.sessionSnapshot === false) return false;
    }
    return true;
  } catch {
    return true; // default ON when settings.json doesn't exist yet
  }
}

function readGitBranchFast(root) {
  const dotGit = path.join(root, '.git');
  let st;
  try { st = fs.lstatSync(dotGit); } catch { return ''; }

  let headFile = '';
  if (st.isDirectory()) {
    headFile = path.join(dotGit, 'HEAD');
  } else if (st.isFile()) {
    // Git worktree: .git file contains "gitdir: <path>"
    try {
      const content = fs.readFileSync(dotGit, 'utf8').slice(0, 512);
      const m = /^gitdir:\s*(.+)$/im.exec(content);
      if (!m) return '';
      const target = m[1].trim();
      if (!target || isForeignUncPath(target)) return '';
      const resolvedGitDir = path.isAbsolute(target) ? path.resolve(target) : path.resolve(root, target);
      headFile = path.join(resolvedGitDir, 'HEAD');
    } catch {
      return '';
    }
  } else {
    return '';
  }

  try {
    const head = fs.readFileSync(headFile, 'utf8').trim();
    if (!head) return '';
    const refMatch = /^ref:\s*refs\/heads\/(.+)$/i.exec(head);
    if (refMatch) return refMatch[1].trim().slice(0, 80);
    if (/^[0-9a-f]{12,40}$/i.test(head)) return `detached@${head.slice(0, 12)}`;
    return head.slice(0, 80);
  } catch {
    return '';
  }
}

export function buildFastSessionSnapshot(cwd, { maxBytes = 1350 } = {}) {
  const realRoot = (fs.realpathSync.native ?? fs.realpathSync)(path.resolve(cwd));
  const lines = [`[Workspace Snapshot: ${path.basename(realRoot) || realRoot}]`];

  const branch = readGitBranchFast(realRoot);
  if (branch) lines.push(`git: ${branch}`);

  let entries = [];
  try {
    entries = fs.readdirSync(realRoot, { withFileTypes: true })
      .filter((d) => !SKIP_DIRS.has(d.name))
      .sort((a, b) => a.name.localeCompare(b.name, 'en'));
  } catch { /* ignore */ }

  const dirs = [];
  const files = [];
  for (const d of entries) {
    if (d.isDirectory()) dirs.push(d.name);
    else if (d.isFile()) files.push(d.name);
  }

  if (dirs.length) {
    const dirSummaries = dirs.slice(0, 18).map((name) => {
      if (!EXPAND_SUBDIRS.has(name)) return `${name}/`;
      try {
        const subs = fs.readdirSync(path.join(realRoot, name), { withFileTypes: true })
          .filter((s) => s.isDirectory() && !SKIP_DIRS.has(s.name))
          .map((s) => s.name)
          .sort((a, b) => a.localeCompare(b, 'en'))
          .slice(0, 6);
        return subs.length ? `${name}/(${subs.join(',')})` : `${name}/`;
      } catch {
        return `${name}/`;
      }
    });
    const more = dirs.length > 18 ? ` (+${dirs.length - 18})` : '';
    lines.push(`dirs: ${dirSummaries.join(', ')}${more}`);
  }

  if (files.length) {
    const shown = files.slice(0, 14).join(', ');
    const more = files.length > 14 ? ` (+${files.length - 14})` : '';
    lines.push(`files: ${shown}${more}`);
  }

  // Package scripts (keys only, never command values) or detected manifests
  const pkgPath = path.join(realRoot, 'package.json');
  let scriptsAdded = false;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (pkg && pkg.scripts && typeof pkg.scripts === 'object') {
      const keys = Object.keys(pkg.scripts).sort((a, b) => a.localeCompare(b, 'en')).slice(0, 16);
      if (keys.length) {
        lines.push(`scripts: ${keys.join(', ')}`);
        scriptsAdded = true;
      }
    }
  } catch { /* ignore */ }

  if (!scriptsAdded) {
    const manifests = MANIFEST_FILES.filter((m) => files.includes(m));
    if (manifests.length) lines.push(`manifests: ${manifests.join(', ')}`);
  }

  const text = lines.join('\n');
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text;
  return sliceUtf8Bytes(text, maxBytes);
}

export function runSessionStartHook(stdinText, { dataDir, env = process.env, home = os.homedir() } = {}) {
  try {
    const effDataDir = dataDir || resolvePluginDataDir({ env, home });
    if (!readSessionSnapshotEnabled(effDataDir)) return {};

    const payload = stdinText && String(stdinText).trim() ? JSON.parse(String(stdinText)) : {};
    const rawCwd = typeof payload?.cwd === 'string' && payload.cwd.trim()
      ? payload.cwd.trim()
      : (Array.isArray(payload?.workspacePaths) && typeof payload.workspacePaths[0] === 'string'
        ? payload.workspacePaths[0].trim() : '');
    if (!rawCwd) return {};
    if (isDeniedWorkdir(rawCwd, { home, env, dataDir: effDataDir })) return {};

    let realCwd;
    try { realCwd = (fs.realpathSync.native ?? fs.realpathSync)(path.resolve(rawCwd)); }
    catch { return {}; }
    if (!fs.statSync(realCwd).isDirectory()) return {};
    if (isDeniedWorkdir(realCwd, { home, env, dataDir: effDataDir })) return {};

    let snapshot = buildFastSessionSnapshot(realCwd, { maxBytes: 1350 });
    const wrap = (msg) => ({ injectSteps: [{ systemMessage: { systemMessage: msg } }] });
    let result = wrap(snapshot);
    let json = JSON.stringify(result);
    if (Buffer.byteLength(json, 'utf8') > MAX_OUTPUT_JSON_BYTES) {
      const overhead = Buffer.byteLength(JSON.stringify(wrap('')), 'utf8');
      const allowed = Math.max(64, MAX_OUTPUT_JSON_BYTES - overhead - 32);
      snapshot = sliceUtf8Bytes(snapshot, allowed);
      result = wrap(snapshot);
      json = JSON.stringify(result);
      while (Buffer.byteLength(json, 'utf8') > MAX_OUTPUT_JSON_BYTES && snapshot.length > 0) {
        snapshot = sliceUtf8Bytes(snapshot, Buffer.byteLength(snapshot, 'utf8') - 32);
        result = wrap(snapshot);
        json = JSON.stringify(result);
      }
    }
    return result;
  } catch {
    return {};
  }
}

function main() {
  let stdinText = '';
  try { stdinText = fs.readFileSync(0, 'utf8'); } catch { /* empty stdin */ }
  const out = runSessionStartHook(stdinText);
  process.stdout.write(`${JSON.stringify(out)}\n`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}

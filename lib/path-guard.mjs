// Hard path denylist shared by the RPC layer and the external runner.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const key = (p) => (process.platform === 'win32' ? path.resolve(String(p)).toLowerCase() : path.resolve(String(p)));

/** True when `child` equals `parent` or lies inside it (lexical, case-insensitive on Windows). */
export function isInside(parent, child) {
  if (!parent || !child) return false;
  const rel = path.relative(key(parent), key(child));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/** realpath of `p`; for a path that does not exist yet, realpath of the nearest existing parent + the rest. */
export function realpathLoose(p, { realpath = fs.realpathSync.native ?? fs.realpathSync } = {}) {
  let cur = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(realpath(cur), ...rest); }
    catch (e) {
      if (e?.code !== 'ENOENT' && e?.code !== 'ENOTDIR') throw e;
      const parent = path.dirname(cur);
      if (parent === cur) throw e;
      rest.unshift(path.basename(cur));
      cur = parent;
    }
  }
}

const safeReal = (p) => { try { return realpathLoose(p); } catch { return path.resolve(p); } };

/**
 * Builds the denylist:
 *  - a working folder may not be a drive/UNC root, nor equal to or an ancestor of the user profile,
 *    %APPDATA%, %LOCALAPPDATA%, ~/.gemini or the plugin dataDir;
 *  - nothing may resolve inside ~/.gemini (except `allowInside`, e.g. the brain folder for file RPCs),
 *    the plugin dataDir, or %APPDATA%\Microsoft / %LOCALAPPDATA%\Microsoft (Startup folder, credentials).
 */
export function createPathGuard({ home = os.homedir(), env = process.env, dataDir = '', extraProtected = [], allowInside = [] } = {}) {
  const gemini = home ? path.join(home, '.gemini') : '';
  const sensitive = [home, env.APPDATA, env.LOCALAPPDATA, env.USERPROFILE, gemini, dataDir].filter(Boolean);
  const protectedTrees = [
    gemini, dataDir,
    env.APPDATA && path.join(env.APPDATA, 'Microsoft'),
    env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Microsoft'),
    // Credential stores and PowerShell profile scripts (N-m2).
    ...(home ? ['.ssh', '.aws', '.azure', '.kube', '.docker', '.git-credentials', path.join('.config', 'gh'),
      path.join('Documents', 'WindowsPowerShell'), path.join('Documents', 'PowerShell')].map((p) => path.join(home, p)) : []),
    ...extraProtected,
  ].filter(Boolean);
  // UNC paths (\\host\share, \\localhost\C$, \\?\UNC\...) bypass the lexical checks above, so only
  // WSL shares are accepted (N-m2).
  const isForeignUnc = (p) => /^[\\/]{2}/.test(String(p)) && !/^[\\/]{2}(?:wsl\$|wsl\.localhost)(?:[\\/]|$)/i.test(String(p));
  const sensitiveAll = [...new Set([...sensitive, ...sensitive.map(safeReal)])];
  const protectedAll = [...new Set([...protectedTrees, ...protectedTrees.map(safeReal)])];
  const allowAll = [...new Set([...allowInside, ...allowInside.map(safeReal)])].filter(Boolean);

  const isRoot = (p) => { const r = path.resolve(p); return path.parse(r).root === r || path.dirname(r) === r; };

  /** Reason string when `p` may not be touched at all, else ''. */
  function deniedPath(p) {
    if (isForeignUnc(p)) return 'unc';
    if (allowAll.some((a) => isInside(a, p))) return '';
    if (protectedAll.some((t) => isInside(t, p))) return 'protected';
    return '';
  }

  /** Reason string when `dir` may not be used as a working folder, else ''. */
  function deniedWorkdir(dir) {
    if (isForeignUnc(dir)) return 'unc';
    if (isRoot(dir)) return 'root';
    if (sensitiveAll.some((s) => isInside(dir, s))) return 'sensitive-ancestor';
    if (protectedAll.some((t) => isInside(t, dir))) return 'protected';
    return '';
  }

  return { deniedPath, deniedWorkdir, gemini };
}

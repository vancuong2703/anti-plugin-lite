// Read-only path normalization, URI conversion, and existing Antigravity project lookup for importers.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { extractProjectFolderUris, folderUriToLocalPath } from '../move-conversation.mjs';
import { realpathLoose } from '../path-guard.mjs';

export function normalizeLocalPath(input, { resolveReal = true } = {}) {
  if (typeof input !== 'string') return '';
  let s = input.trim();
  if (!s) return '';
  if (/^file:\/\//i.test(s)) {
    s = folderUriToLocalPath(s);
  }
  if (!s) return '';

  // Strip Windows extended-length path prefixes (e.g. \\?\C:\NMCNPM or \\?\UNC\server\share)
  if (/^\\\\\?\\UNC\\/i.test(s)) {
    s = `\\\\${s.slice(8)}`;
  } else if (s.startsWith('\\\\?\\')) {
    s = s.slice(4);
  }

  // Normalize Windows drive letter form (e.g. c:/foo or /c:/foo -> C:\foo)
  const isWinDrive = /^[a-zA-Z]:[\\/]/.test(s) || /^\/[a-zA-Z]:[\\/]/.test(s);
  if (/^\/[a-zA-Z]:[\\/]/.test(s)) {
    s = s.slice(1);
  }
  if (isWinDrive) {
    s = `${s[0].toUpperCase()}:${s.slice(2).replace(/\//g, '\\')}`;
    // Trim trailing backslashes except drive root C:\
    s = s.replace(/\\+$/, '');
    if (/^[a-zA-Z]:$/.test(s)) s += '\\';
  } else {
    s = s.replace(/\\/g, '/');
    if (s.length > 1) s = s.replace(/\/+$/, '');
  }

  if (resolveReal) {
    try {
      if (fs.existsSync(s)) {
        const real = realpathLoose(s);
        if (real) {
          if (/^[a-zA-Z]:[\\/]/.test(real)) {
            let r = `${real[0].toUpperCase()}:${real.slice(2).replace(/\//g, '\\')}`.replace(/\\+$/, '');
            if (/^[a-zA-Z]:$/.test(r)) r += '\\';
            return r;
          }
          return real.length > 1 ? real.replace(/\/+$/, '') : real;
        }
      }
    } catch { /* keep normalized string */ }
  }
  return s;
}

export function pathCompareKey(input, platform = process.platform) {
  const norm = normalizeLocalPath(input, { resolveReal: true });
  if (!norm) return '';
  const fwd = norm.replace(/\\/g, '/');
  const trimmed = fwd.length > 1 && !/^[a-zA-Z]:\/$/.test(fwd) ? fwd.replace(/\/+$/, '') : fwd;
  if (platform === 'win32' || /^[a-zA-Z]:(?:\/|$)/.test(trimmed)) {
    return trimmed.toLowerCase();
  }
  return trimmed;
}

export function localPathToFolderUri(localPath) {
  const norm = normalizeLocalPath(localPath, { resolveReal: false });
  if (!norm) return '';
  if (/^[a-zA-Z]:[\\/]/.test(norm)) {
    const drive = norm[0].toLowerCase();
    const rest = norm.slice(2).replace(/\\/g, '/').replace(/^\/+/, '');
    const encoded = rest
      .split('/')
      .filter(Boolean)
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    return encoded ? `file:///${drive}%3A/${encoded}` : `file:///${drive}%3A/`;
  }
  try {
    return pathToFileURL(norm).href;
  } catch {
    return '';
  }
}

export function claudeSlugForPath(localPath) {
  const norm = normalizeLocalPath(localPath, { resolveReal: false });
  if (!norm) return '';
  return norm.replace(/[^A-Za-z0-9-]/g, '-');
}

export function readExistingAntigravityProjects(projectsDir, { platform = process.platform } = {}) {
  const projects = [];
  const byPathKey = new Map();
  if (!projectsDir || !fs.existsSync(projectsDir)) {
    return { projects, byPathKey };
  }
  let files = [];
  try {
    files = fs.readdirSync(projectsDir).filter((f) => f.endsWith('.json') && f !== 'outside-of-project.json').sort();
  } catch {
    return { projects, byPathKey };
  }
  for (const f of files) {
    try {
      const parsed = JSON.parse(fs.readFileSync(path.join(projectsDir, f), 'utf8'));
      const folderUris = extractProjectFolderUris(parsed);
      if (!folderUris.length) continue;
      const id = String(parsed?.id || f.slice(0, -5)).trim();
      const name = String(parsed?.name || id).trim();
      const localPaths = folderUris.map((u) => normalizeLocalPath(u, { resolveReal: true })).filter(Boolean);
      const proj = { id, name, folderUris, localPaths };
      projects.push(proj);
      for (const lp of localPaths) {
        const key = pathCompareKey(lp, platform);
        if (key && !byPathKey.has(key)) byPathKey.set(key, proj);
      }
    } catch { /* skip unreadable project json */ }
  }
  return { projects, byPathKey };
}

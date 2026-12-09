// Persistent "Always for this workspace" grants for per-action external model approvals (T2).
// Stored at <dataDir>/approvals.json. Only the sidecar ever writes grants (after the user clicks
// "Always for this workspace" on an isolated-world approval card); RPC only exposes list & revoke.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { realpathLoose } from './path-guard.mjs';

export const APPROVAL_ACTIONS = Object.freeze(['write', 'exec']);

const VALID_ACTIONS = new Set(APPROVAL_ACTIONS);
const ISO_RE = /^\d{4}-\d{2}-\d{2}T[0-9:.]{5,18}Z$/;

function stripTrailingSep(p) {
  const root = path.parse(p).root;
  let out = p;
  while (out.length > root.length && (out.endsWith('\\') || out.endsWith('/'))) out = out.slice(0, -1);
  return out;
}

function resolveRoot(ws) {
  if (typeof ws !== 'string') return '';
  const trimmed = ws.trim();
  if (!trimmed || trimmed.length > 1024 || !path.isAbsolute(trimmed)) return '';
  try {
    return stripTrailingSep(realpathLoose(path.resolve(trimmed)));
  } catch {
    return stripTrailingSep(path.resolve(trimmed));
  }
}

export function approvalRootKey(ws) {
  const r = resolveRoot(ws);
  if (!r) return '';
  return process.platform === 'win32' ? r.toLowerCase() : r;
}

function normalizeGrant(g) {
  if (!g || typeof g !== 'object') return null;
  if (!VALID_ACTIONS.has(g.action)) return null;
  const workspaceRoot = resolveRoot(g.workspaceRoot);
  if (!workspaceRoot) return null;
  const grantedAt = typeof g.grantedAt === 'string' && ISO_RE.test(g.grantedAt)
    ? g.grantedAt
    : new Date(0).toISOString();
  return { workspaceRoot, action: g.action, grantedAt };
}

export function createApprovalsStore(dataDir) {
  const file = path.join(dataDir, 'approvals.json');

  function write(grants) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, grants }, null, 2), { encoding: 'utf8', mode: 0o600 });
    try { if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`); } catch { /* ignore */ }
    fs.renameSync(tmp, file);
  }

  function load() {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { return []; }
    let parsed;
    try { parsed = JSON.parse(raw); } catch {
      try { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* ignore */ }
      return [];
    }
    const rawList = Array.isArray(parsed?.grants) ? parsed.grants : [];
    const seen = new Map();
    for (const item of rawList) {
      const g = normalizeGrant(item);
      if (!g) continue;
      const key = `${approvalRootKey(g.workspaceRoot)}::${g.action}`;
      const prev = seen.get(key);
      if (!prev || g.grantedAt >= prev.grantedAt) seen.set(key, g);
    }
    return [...seen.values()].sort((a, b) => b.grantedAt.localeCompare(a.grantedAt));
  }

  return {
    list() {
      return load().map((g) => ({ ...g }));
    },

    has(workspaceRoot, action) {
      if (!VALID_ACTIONS.has(action)) return false;
      const key = approvalRootKey(workspaceRoot);
      if (!key) return false;
      return load().some((g) => g.action === action && approvalRootKey(g.workspaceRoot) === key);
    },

    grant(workspaceRoot, action, { now = () => new Date().toISOString() } = {}) {
      if (!VALID_ACTIONS.has(action)) throw new Error(`INVALID_ACTION:${action}`);
      const root = resolveRoot(workspaceRoot);
      if (!root) throw new Error('INVALID_WORKSPACE');
      const key = approvalRootKey(root);
      const entry = { workspaceRoot: root, action, grantedAt: now() };
      const cur = load().filter((g) => !(g.action === action && approvalRootKey(g.workspaceRoot) === key));
      cur.unshift(entry);
      cur.sort((a, b) => b.grantedAt.localeCompare(a.grantedAt));
      write(cur);
      return { ...entry };
    },

    revoke(workspaceRoot, action) {
      if (!VALID_ACTIONS.has(action)) return { ok: false, removed: false, grants: load().map((g) => ({ ...g })) };
      const key = approvalRootKey(workspaceRoot);
      if (!key) return { ok: false, removed: false, grants: load().map((g) => ({ ...g })) };
      const cur = load();
      const next = cur.filter((g) => !(g.action === action && approvalRootKey(g.workspaceRoot) === key));
      const removed = next.length !== cur.length;
      if (removed) write(next);
      return { ok: true, removed, grants: next.map((g) => ({ ...g })) };
    },
  };
}

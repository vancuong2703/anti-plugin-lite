// Local account login history and signed-out quota recovery predictor (metadata only, zero credentials/tokens).
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTROL_RE = /[\x00-\x1f\x7f]/;
const MAX_ACCOUNTS = 50;
const MAX_GROUPS = 20;
const MAX_BUCKETS = 12;

function cleanStr(v, max = 120) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!s || CONTROL_RE.test(s)) return '';
  return s.slice(0, max);
}

export function sanitizeQuotaGroups(groups) {
  if (!Array.isArray(groups)) return [];
  const out = [];
  for (const g of groups.slice(0, MAX_GROUPS)) {
    if (!g || typeof g !== 'object') continue;
    const name = cleanStr(g.name || g.displayName || 'Quota', 80) || 'Quota';
    const rawBuckets = Array.isArray(g.buckets) ? g.buckets : [];
    const buckets = [];
    for (const b of rawBuckets.slice(0, MAX_BUCKETS)) {
      if (!b || typeof b !== 'object') continue;
      const rem = Number(b.remaining);
      if (!Number.isFinite(rem)) continue;
      const clamped = Math.min(1, Math.max(0, rem));
      const win = b.window === 'weekly' || (b.window !== '5h' && /weekly/i.test(String(b.bucketId ?? ''))) ? 'weekly' : '5h';
      let resetAtIso = null;
      if (typeof b.resetAtIso === 'string' && b.resetAtIso.trim()) {
        const ms = Date.parse(b.resetAtIso);
        if (Number.isFinite(ms)) resetAtIso = new Date(ms).toISOString();
      }
      buckets.push({
        window: win,
        bucketId: cleanStr(b.bucketId || `${name}-${win}`, 80),
        remaining: clamped,
        resetAtIso,
      });
    }
    if (buckets.length) {
      const ordered = [...buckets.filter((x) => x.window === '5h'), ...buckets.filter((x) => x.window === 'weekly')];
      out.push({ name, buckets: ordered });
    }
  }
  return out;
}

export function projectAccountRecovery(account, nowMs = Date.now()) {
  const groups = Array.isArray(account?.groups) ? account.groups : [];
  const pending = [];
  const timedPending = [];

  const projectedGroups = groups.map((g) => ({
    name: g.name,
    buckets: (g.buckets || []).map((b) => {
      const lastPercent = Math.round(Math.min(1, Math.max(0, Number(b.remaining) || 0)) * 100);
      if (lastPercent >= 100) {
        return { ...b, lastPercent, projectedPercent: 100, recovered: true, remainingMs: 0 };
      }
      const resetMs = b.resetAtIso ? Date.parse(b.resetAtIso) : NaN;
      if (Number.isFinite(resetMs)) {
        if (nowMs >= resetMs) {
          return { ...b, lastPercent, projectedPercent: 100, recovered: true, remainingMs: 0 };
        }
        const entry = { ...b, lastPercent, projectedPercent: lastPercent, recovered: false, remainingMs: resetMs - nowMs };
        pending.push(entry);
        timedPending.push(entry);
        return entry;
      }
      const entry = { ...b, lastPercent, projectedPercent: lastPercent, recovered: false, remainingMs: null, unknownReset: true };
      pending.push(entry);
      return entry;
    }),
  }));

  let fullReadyAtIso = null;
  let fullReadyMs = 0;
  for (const b of timedPending) {
    const ms = Date.parse(b.resetAtIso);
    if (ms > fullReadyMs) {
      fullReadyMs = ms;
      fullReadyAtIso = b.resetAtIso;
    }
  }
  const fullRemainingMs = fullReadyAtIso ? Math.max(0, fullReadyMs - nowMs) : 0;

  let recoveryState;
  if (account?.status === 'active') {
    recoveryState = 'active';
  } else if (projectedGroups.length > 0 && pending.length === 0) {
    recoveryState = 'ready';
  } else if (timedPending.length > 0) {
    recoveryState = 'recovering';
  } else {
    recoveryState = 'unknown';
  }

  return {
    ...account,
    groups: projectedGroups,
    recoveryState,
    isReady: recoveryState === 'ready',
    fullReadyAtIso,
    fullRemainingMs,
  };
}

function sanitizeStoredAccount(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const email = cleanStr(raw.email, 200).toLowerCase();
  if (!email || !EMAIL_RE.test(email)) return null;
  return {
    email,
    name: cleanStr(raw.name, 120),
    planName: cleanStr(raw.planName, 60),
    status: raw.status === 'active' ? 'active' : 'signed_out',
    firstSeenAt: Number.isFinite(raw.firstSeenAt) ? Number(raw.firstSeenAt) : 0,
    lastSeenAt: Number.isFinite(raw.lastSeenAt) ? Number(raw.lastSeenAt) : 0,
    signedOutAt: Number.isFinite(raw.signedOutAt) ? Number(raw.signedOutAt) : null,
    quotaUpdatedAt: Number.isFinite(raw.quotaUpdatedAt) ? Number(raw.quotaUpdatedAt) : null,
    groups: sanitizeQuotaGroups(raw.groups),
  };
}

export function createAccountHistoryStore(dataDir) {
  const filePath = path.join(dataDir, 'account-history.json');

  function readAll() {
    if (!fs.existsSync(filePath)) return [];
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      // Keep an unreadable file aside instead of overwriting it on the next write (M3).
      try { fs.renameSync(filePath, `${filePath}.corrupt-${Date.now()}`); } catch { /* ignore */ }
      return [];
    }
    try {
      const rawList = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.accounts) ? parsed.accounts : []);
      const seen = new Set();
      const out = [];
      for (const item of rawList) {
        const clean = sanitizeStoredAccount(item);
        if (!clean || seen.has(clean.email)) continue;
        seen.add(clean.email);
        out.push(clean);
        if (out.length >= MAX_ACCOUNTS) break;
      }
      return out;
    } catch {
      return [];
    }
  }

  function writeAll(accounts) {
    fs.mkdirSync(dataDir, { recursive: true });
    const trimmed = accounts.slice(0, MAX_ACCOUNTS);
    const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, accounts: trimmed }, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
  }

  function sync({ signedIn, email = '', name = '', planName = '', groups = null, now = Date.now() } = {}) {
    const accounts = readAll();
    const ts = Number.isFinite(now) ? Number(now) : Date.now();

    if (signedIn === false) {
      let changed = false;
      for (const a of accounts) {
        if (a.status === 'active') {
          a.status = 'signed_out';
          a.signedOutAt = a.signedOutAt || ts;
          changed = true;
        }
      }
      if (changed) writeAll(accounts);
      return { ok: true, changed };
    }

    const normEmail = cleanStr(email, 200).toLowerCase();
    if (!normEmail || !EMAIL_RE.test(normEmail)) {
      return { ok: false, code: 'invalid-email', error: 'Email tài khoản không hợp lệ.' };
    }

    for (const a of accounts) {
      if (a.email !== normEmail && a.status === 'active') {
        a.status = 'signed_out';
        a.signedOutAt = a.signedOutAt || ts;
      }
    }

    const cleanGroups = sanitizeQuotaGroups(groups);
    const cleanName = cleanStr(name, 120);
    const cleanPlan = cleanStr(planName, 60);
    const existing = accounts.find((a) => a.email === normEmail);
    if (existing) {
      existing.status = 'active';
      existing.lastSeenAt = ts;
      existing.signedOutAt = null;
      if (cleanName) existing.name = cleanName;
      if (cleanPlan) existing.planName = cleanPlan;
      if (cleanGroups.length) {
        existing.groups = cleanGroups;
        existing.quotaUpdatedAt = ts;
      }
    } else {
      accounts.unshift({
        email: normEmail,
        name: cleanName,
        planName: cleanPlan,
        status: 'active',
        firstSeenAt: ts,
        lastSeenAt: ts,
        signedOutAt: null,
        quotaUpdatedAt: cleanGroups.length ? ts : null,
        groups: cleanGroups,
      });
    }

    writeAll(accounts);
    return { ok: true, changed: true };
  }

  function list(nowMs = Date.now()) {
    const projected = readAll().map((a) => projectAccountRecovery(a, nowMs));
    const active = projected.find((a) => a.status === 'active') ?? null;
    const rank = { ready: 0, recovering: 1, unknown: 2 };
    const history = projected
      .filter((a) => a.status !== 'active')
      .sort((a, b) => {
        const r = (rank[a.recoveryState] ?? 2) - (rank[b.recoveryState] ?? 2);
        if (r !== 0) return r;
        if (a.recoveryState === 'recovering' && a.fullRemainingMs !== b.fullRemainingMs) {
          return a.fullRemainingMs - b.fullRemainingMs;
        }
        return (b.lastSeenAt || 0) - (a.lastSeenAt || 0);
      });
    const readyCount = history.filter((a) => a.isReady).length;
    return { active, history, readyCount };
  }

  function remove(email) {
    const norm = cleanStr(email, 200).toLowerCase();
    if (!norm) return { ok: false, code: 'invalid-email', error: 'Thiếu email tài khoản.' };
    const accounts = readAll();
    const next = accounts.filter((a) => a.email !== norm);
    if (next.length === accounts.length) return { ok: true, removed: false };
    writeAll(next);
    return { ok: true, removed: true };
  }

  return { filePath, sync, list, remove };
}

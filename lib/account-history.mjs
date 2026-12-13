// Local account login history and signed-out quota recovery predictor (metadata only, zero credentials/tokens).
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { recommendAccountSwitch } from './account-recommend.mjs';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CONTROL_RE = /[\x00-\x1f\x7f]/;
const MAX_ACCOUNTS = 50;
const MAX_GROUPS = 20;
const MAX_BUCKETS = 12;
const MAX_GLOBAL_RESETS = 20;
const VALID_RESET_SCOPES = new Set(['all', 'weekly', '5h']);
export const EARLY_RESET_MARGIN_MS = 15 * 60 * 1000;

function cleanStr(v, max = 120) {
  if (typeof v !== 'string') return '';
  const s = v.trim();
  if (!s || CONTROL_RE.test(s)) return '';
  return s.slice(0, max);
}

export function groupKey(name) {
  const s = cleanStr(name, 80).toLowerCase();
  if (!s) return 'quota';
  if (/gemini/.test(s)) return 'gemini';
  if (/claude|gpt|anthropic|openai/.test(s)) return 'claude';
  return s;
}

function defaultGroupLabel(key) {
  if (key === '*') return 'All';
  if (key === 'gemini') return 'Gemini';
  if (key === 'claude') return 'Claude';
  return key || 'Quota';
}

export function detectEarlyResets(prevGroups, nextGroups, nowMs = Date.now()) {
  if (!Array.isArray(prevGroups) || !Array.isArray(nextGroups) || !prevGroups.length || !nextGroups.length) return [];
  const prevMap = new Map();
  for (const g of prevGroups) {
    const gk = groupKey(g?.name);
    for (const b of g?.buckets || []) {
      const k = `${gk}:${b.window}`;
      if (!prevMap.has(k)) prevMap.set(k, { groupKey: gk, groupName: g.name || defaultGroupLabel(gk), bucket: b });
    }
  }

  const hitsByGroup = new Map();
  for (const g of nextGroups) {
    const gk = groupKey(g?.name);
    for (const next of g?.buckets || []) {
      const prevEntry = prevMap.get(`${gk}:${next.window}`);
      if (!prevEntry) continue;
      const prev = prevEntry.bucket;
      const prevRem = Number(prev.remaining);
      const nextRem = Number(next.remaining);
      if (!Number.isFinite(prevRem) || !Number.isFinite(nextRem)) continue;
      if (prevRem > 0.95) continue;
      const prevResetMs = prev.resetAtIso ? Date.parse(prev.resetAtIso) : NaN;
      if (!Number.isFinite(prevResetMs)) continue;
      if (prevResetMs - nowMs < EARLY_RESET_MARGIN_MS) continue;

      const nextResetMs = next.resetAtIso ? Date.parse(next.resetAtIso) : NaN;
      const fullReset = nextRem >= 0.99;
      const partialEarlyReset = (nextRem - prevRem >= 0.15)
        && (!Number.isFinite(nextResetMs) || nextResetMs > prevResetMs + EARLY_RESET_MARGIN_MS);
      if (!fullReset && !partialEarlyReset) continue;

      let hit = hitsByGroup.get(gk);
      if (!hit) {
        hit = { groupKey: gk, groupName: g.name || prevEntry.groupName, windows: new Set() };
        hitsByGroup.set(gk, hit);
      }
      hit.windows.add(next.window);
    }
  }

  const out = [];
  for (const hit of hitsByGroup.values()) {
    out.push({
      groupKey: hit.groupKey,
      groupName: hit.groupName,
      scope: hit.windows.has('weekly') ? 'all' : '5h',
    });
  }
  return out;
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

function findMatchingReset(globalResets, gKey, win, snapshotAt, nowMs) {
  if (!Array.isArray(globalResets) || !globalResets.length) return null;
  let best = null;
  for (const r of globalResets) {
    if (!r || !Number.isFinite(r.at)) continue;
    if (r.at < snapshotAt || r.at > nowMs) continue;
    if (r.groupKey !== '*' && r.groupKey !== gKey) continue;
    if (r.scope !== 'all' && r.scope !== 'weekly' && r.scope !== win) continue;
    if (!best || r.at > best.at) best = r;
  }
  return best;
}

export function projectAccountRecovery(account, nowMs = Date.now(), globalResets = []) {
  const groups = Array.isArray(account?.groups) ? account.groups : [];
  const pending = [];
  const timedPending = [];
  const applyResets = account?.status !== 'active' && Array.isArray(globalResets) && globalResets.length > 0;
  const snapshotAt = Number(account?.quotaUpdatedAt || account?.signedOutAt || account?.lastSeenAt || 0);
  let latestAppliedReset = null;

  const projectedGroups = groups.map((g) => {
    const gKey = groupKey(g.name);
    return {
      name: g.name,
      buckets: (g.buckets || []).map((b) => {
        const lastPercent = Math.round(Math.min(1, Math.max(0, Number(b.remaining) || 0)) * 100);
        if (lastPercent >= 100) {
          return { ...b, lastPercent, projectedPercent: 100, recovered: true, remainingMs: 0 };
        }
        const resetMs = b.resetAtIso ? Date.parse(b.resetAtIso) : NaN;
        if (Number.isFinite(resetMs) && nowMs >= resetMs) {
          return { ...b, lastPercent, projectedPercent: 100, recovered: true, remainingMs: 0 };
        }
        if (applyResets) {
          const hit = findMatchingReset(globalResets, gKey, b.window, snapshotAt, nowMs);
          if (hit) {
            if (!latestAppliedReset || hit.at > latestAppliedReset.at) latestAppliedReset = hit;
            return {
              ...b,
              lastPercent,
              projectedPercent: 100,
              recovered: true,
              recoveredByReset: true,
              globalResetAt: hit.at,
              globalResetSource: hit.source,
              remainingMs: 0,
            };
          }
        }
        if (Number.isFinite(resetMs)) {
          const entry = { ...b, lastPercent, projectedPercent: lastPercent, recovered: false, remainingMs: resetMs - nowMs };
          pending.push(entry);
          timedPending.push(entry);
          return entry;
        }
        const entry = { ...b, lastPercent, projectedPercent: lastPercent, recovered: false, remainingMs: null, unknownReset: true };
        pending.push(entry);
        return entry;
      }),
    };
  });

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
    recoveredByReset: Boolean(latestAppliedReset),
    globalResetAt: latestAppliedReset?.at ?? null,
    globalResetSource: latestAppliedReset?.source ?? null,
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

function sanitizeGlobalReset(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = cleanStr(raw.id, 64);
  if (!id) return null;
  const rawKey = cleanStr(raw.groupKey, 80);
  if (!rawKey) return null;
  const normKey = rawKey === '*' ? '*' : groupKey(rawKey);
  const scope = VALID_RESET_SCOPES.has(raw.scope) ? raw.scope : 'all';
  const at = Number(raw.at);
  if (!Number.isFinite(at) || at <= 0) return null;
  const source = raw.source === 'manual' ? 'manual' : 'auto';
  const triggerEmail = cleanStr(raw.triggerEmail, 200).toLowerCase();
  return {
    id,
    groupKey: normKey,
    groupName: cleanStr(raw.groupName, 80) || defaultGroupLabel(normKey),
    scope,
    at,
    source,
    ...(triggerEmail && EMAIL_RE.test(triggerEmail) ? { triggerEmail } : {}),
  };
}

export function createAccountHistoryStore(dataDir) {
  const filePath = path.join(dataDir, 'account-history.json');

  function readState() {
    if (!fs.existsSync(filePath)) return { accounts: [], globalResets: [] };
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      // Keep an unreadable file aside instead of overwriting it on the next write (M3).
      try { fs.renameSync(filePath, `${filePath}.corrupt-${Date.now()}`); } catch { /* ignore */ }
      return { accounts: [], globalResets: [] };
    }
    try {
      const rawList = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.accounts) ? parsed.accounts : []);
      const seen = new Set();
      const accounts = [];
      for (const item of rawList) {
        const clean = sanitizeStoredAccount(item);
        if (!clean || seen.has(clean.email)) continue;
        seen.add(clean.email);
        accounts.push(clean);
        if (accounts.length >= MAX_ACCOUNTS) break;
      }
      const rawResets = Array.isArray(parsed?.globalResets) ? parsed.globalResets : [];
      const seenReset = new Set();
      const globalResets = [];
      for (const item of rawResets) {
        const clean = sanitizeGlobalReset(item);
        if (!clean || seenReset.has(clean.id)) continue;
        seenReset.add(clean.id);
        globalResets.push(clean);
        if (globalResets.length >= MAX_GLOBAL_RESETS) break;
      }
      globalResets.sort((a, b) => b.at - a.at);
      return { accounts, globalResets };
    } catch {
      return { accounts: [], globalResets: [] };
    }
  }

  function writeState(accounts, globalResets) {
    fs.mkdirSync(dataDir, { recursive: true });
    const trimmedAccounts = accounts.slice(0, MAX_ACCOUNTS);
    const trimmedResets = [...globalResets].sort((a, b) => b.at - a.at).slice(0, MAX_GLOBAL_RESETS);
    const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, accounts: trimmedAccounts, globalResets: trimmedResets }, null, 2), { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
  }

  function sync({ signedIn, email = '', name = '', planName = '', groups = null, now = Date.now() } = {}) {
    const { accounts, globalResets } = readState();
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
      if (changed) writeState(accounts, globalResets);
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
    const recordedResets = [];

    if (existing) {
      const planChanged = Boolean(existing.planName && cleanPlan && existing.planName !== cleanPlan);
      if (cleanGroups.length && !planChanged) {
        const early = detectEarlyResets(existing.groups, cleanGroups, ts);
        for (const hit of early) {
          const dup = globalResets.some((r) => (
            r.source === 'auto'
            && r.groupKey === hit.groupKey
            && (r.scope === hit.scope || r.scope === 'all')
            && Math.abs(ts - r.at) < EARLY_RESET_MARGIN_MS
          ));
          if (dup) continue;
          const entry = {
            id: randomBytes(4).toString('hex'),
            groupKey: hit.groupKey,
            groupName: hit.groupName || defaultGroupLabel(hit.groupKey),
            scope: hit.scope,
            at: ts,
            source: 'auto',
            triggerEmail: normEmail,
          };
          globalResets.unshift(entry);
          recordedResets.push(entry);
        }
      }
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

    writeState(accounts, globalResets);
    return { ok: true, changed: true, earlyResets: recordedResets };
  }

  function recordGlobalReset({ groupKey: rawKey = 'gemini', groupName = '', scope = 'all', source = 'manual', triggerEmail = '', now = Date.now() } = {}) {
    const cleanedKey = cleanStr(rawKey, 80);
    if (!cleanedKey) return { ok: false, code: 'invalid-group', error: 'Nhóm quota không hợp lệ.' };
    const normKey = cleanedKey === '*' ? '*' : groupKey(cleanedKey);
    if (!VALID_RESET_SCOPES.has(scope)) return { ok: false, code: 'invalid-scope', error: 'Phạm vi reset không hợp lệ.' };
    const ts = Number.isFinite(now) ? Number(now) : Date.now();
    const { accounts, globalResets } = readState();
    const cleanTrigger = cleanStr(triggerEmail, 200).toLowerCase();
    const reset = {
      id: randomBytes(4).toString('hex'),
      groupKey: normKey,
      groupName: cleanStr(groupName, 80) || defaultGroupLabel(normKey),
      scope,
      at: ts,
      source: source === 'auto' ? 'auto' : 'manual',
      ...(cleanTrigger && EMAIL_RE.test(cleanTrigger) ? { triggerEmail: cleanTrigger } : {}),
    };
    globalResets.unshift(reset);
    writeState(accounts, globalResets);
    return { ok: true, reset };
  }

  function removeGlobalReset(id) {
    const normId = cleanStr(id, 64);
    if (!normId) return { ok: false, code: 'invalid-id', error: 'Thiếu mã sự kiện reset.' };
    const { accounts, globalResets } = readState();
    const next = globalResets.filter((r) => r.id !== normId);
    if (next.length === globalResets.length) return { ok: true, removed: false };
    writeState(accounts, next);
    return { ok: true, removed: true };
  }

  function list(nowMs = Date.now(), opts = {}) {
    const { accounts, globalResets } = readState();
    const projected = accounts.map((a) => projectAccountRecovery(a, nowMs, globalResets));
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
    const recommendation = recommendAccountSwitch({ active, history }, opts);
    return { active, history, readyCount, globalResets, recommendation };
  }

  function remove(email) {
    const norm = cleanStr(email, 200).toLowerCase();
    if (!norm) return { ok: false, code: 'invalid-email', error: 'Thiếu email tài khoản.' };
    const { accounts, globalResets } = readState();
    const next = accounts.filter((a) => a.email !== norm);
    if (next.length === accounts.length) return { ok: true, removed: false };
    writeState(next, globalResets);
    return { ok: true, removed: true };
  }

  return { filePath, sync, list, remove, recordGlobalReset, removeGlobalReset };
}

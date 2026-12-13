// Local recovery only: a bounded, atomically replaced list shared by sidecar and MCP workers.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

export const DOT_GIT_HISTORY_LIMIT = 50;
const MAX_READ_BYTES = 1024 * 1024;
const MAX_SUMMARY = 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const MODES = new Set(['summary', 'ui', 'tests']);
const STATUSES = new Set(['submitting', 'submitted', 'submit_unknown', 'pending', 'done', 'blocked', 'stale', 'disabled']);
const TERMINAL = new Set(['done', 'blocked', 'stale']);
const validTime = v => Number.isSafeInteger(v) && v >= 0;
const validId = v => Number.isSafeInteger(v) && v > 0;
const validSha = v => typeof v === 'string' && SHA.test(v);

function safeSummary(text) {
  if (typeof text !== 'string') return '';
  return text.slice(0, 4000)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]{8,}|github_pat_[A-Za-z0-9_]{8,}|sk-[A-Za-z0-9_-]{12,}|xox[baprs]-[A-Za-z0-9-]{8,})\b/g, '[redacted]')
    .replace(/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, '[redacted]')
    .replace(/\b(?:password|passwd|secret|api[-_ ]?key|(?:access[-_ ]?)?token)\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi, '[redacted]')
    .trim().slice(0, MAX_SUMMARY);
}

function clean(record) {
  if (typeof record?.jobId !== 'string' || !UUID.test(record.jobId) || !validSha(record.mailboxHeadSha) ||
      !MODES.has(record.mode) || !STATUSES.has(record.status) || !validTime(record.createdAt) ||
      !validTime(record.updatedAt) || record.updatedAt < record.createdAt) return null;
  if (record.mode !== 'summary' && (!validId(record.sourcePr) || record.sourcePr > 2147483647 || !validSha(record.sourceHeadSha))) return null;
  const safe = {
    jobId:record.jobId, mode:record.mode, mailboxHeadSha:record.mailboxHeadSha,
    status:record.status, createdAt:record.createdAt, updatedAt:record.updatedAt,
  };
  if (record.mode !== 'summary') {
    safe.sourcePr = record.sourcePr;
    safe.sourceHeadSha = record.sourceHeadSha;
  }
  for (const field of ['commentId', 'resultCommentId']) if (validId(record[field])) safe[field] = record[field];
  if (record.status === 'done' || record.status === 'blocked') {
    const summary = safeSummary(record.summary);
    if (summary) safe.summary = summary;
    if (Array.isArray(record.actions)) {
      safe.actions = record.actions.slice(0, 4).flatMap(action => {
        if (action?.tool === 'ui.show_summary' && summary) return [{ tool:'ui.show_summary', arguments:{ text:summary } }];
        if (record.status === 'done' && action?.tool === 'ui.offer_test' && action.arguments?.preset === 'bridge-unit') {
          return [{ tool:'ui.offer_test', arguments:{ preset:'bridge-unit', label:'Node: Dot bridge unit tests' }, requiresConfirmation:true }];
        }
        return [];
      });
    }
  }
  return safe;
}

function newest(a, b) { return b.createdAt - a.createdAt || b.updatedAt - a.updatedAt || a.jobId.localeCompare(b.jobId); }

export function createDotGitJobsStore(dataDir) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) throw Error('Dot Git history requires a plugin data directory.');
  const file = path.resolve(dataDir, 'dot-git-jobs.json');
  const lock = file + '.lock';
  function list() {
    let fd;
    try {
      fd = fs.openSync(file, 'r');
      const info = fs.fstatSync(fd);
      if (!info.isFile() || info.size > MAX_READ_BYTES) return [];
      const bytes = Buffer.allocUnsafe(info.size);
      const n = fs.readSync(fd, bytes, 0, bytes.length, null);
      const value = JSON.parse(bytes.subarray(0, n).toString('utf8'));
      if (!Array.isArray(value?.jobs)) return [];
      const records = value.jobs.map(clean).filter(Boolean).sort(newest);
      return [...new Map(records.map(x => [x.jobId, x]).reverse()).values()].sort(newest).slice(0, DOT_GIT_HISTORY_LIMIT);
    } catch { return []; }
    finally { if (fd !== undefined) fs.closeSync(fd); }
  }

  async function put(record) {
    const current = clean(record);
    if (!current) throw Error('Invalid Dot Git job metadata.');
    fs.mkdirSync(path.dirname(file), { recursive:true });
    let fd;
    for (let tries = 0; fd === undefined; tries++) {
      try { fd = fs.openSync(lock, 'wx', 0o600); }
      catch (error) {
        if (error.code !== 'EEXIST' || tries >= 20) throw Error('Dot Git history is unavailable.');
        await sleep(15);
      }
    }
    const temp = file + '.' + randomUUID() + '.tmp';
    try {
      const old = list();
      const existing = old.find(x => x.jobId === current.jobId);
      if (existing && (existing.mailboxHeadSha !== current.mailboxHeadSha || existing.mode !== current.mode ||
          existing.sourcePr !== current.sourcePr || existing.sourceHeadSha !== current.sourceHeadSha)) {
        throw Error('Dot Git job identity changed.');
      }
      // A concurrent caller must not overwrite a completed result with pending.
      if (existing && TERMINAL.has(existing.status)) return existing;
      if (existing && existing.updatedAt > current.updatedAt && !TERMINAL.has(current.status)) return existing;
      const next = clean({
        ...existing, ...current, createdAt:existing?.createdAt ?? current.createdAt,
        updatedAt:Math.max(existing?.updatedAt ?? 0, current.updatedAt),
      });
      const jobs = [...old.filter(x => x.jobId !== current.jobId), next].sort(newest).slice(0, DOT_GIT_HISTORY_LIMIT);
      fs.writeFileSync(temp, JSON.stringify({ jobs }), { flag:'wx', mode:0o600 });
      fs.renameSync(temp, file);
      return next;
    } catch (error) {
      if (error?.message === 'Dot Git job identity changed.') throw error;
      throw Error('Dot Git history is unavailable.');
    } finally {
      try { fs.rmSync(temp, { force:true }); } catch { /* best-effort scratch cleanup */ }
      try { fs.closeSync(fd); } finally { fs.unlinkSync(lock); }
    }
  }

  return { list, put, get: jobId => list().find(x => x.jobId === jobId) ?? null };
}

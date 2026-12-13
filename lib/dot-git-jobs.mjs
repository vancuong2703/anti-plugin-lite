// Local recovery only: a bounded, atomically replaced list shared by sidecar and MCP workers.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { TextDecoder } from 'node:util';
import { normalizeSessionReceipt, normalizeSessionRequest } from './dot-git-session.mjs';
import { isValidDotGitAllowedRepos } from './settings.mjs';

export const DOT_GIT_HISTORY_LIMIT = 50;
const MAX_HISTORY_BYTES = 1024 * 1024;
const UTF8 = new TextDecoder('utf-8', { fatal:true });
const MAX_SUMMARY = 1000;
const MAX_LOCK_GENERATIONS = 128;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}$/;
const MODES = new Set(['summary', 'ui', 'tests', 'code-review', 'security', 'ask', 'implement']);
const STATUSES = new Set(['submitting', 'submitted', 'submit_unknown', 'pending', 'done', 'blocked', 'stale', 'disabled']);
const TERMINAL = new Set(['done', 'blocked', 'stale']);
const WIN_RETRY = new Set(['EPERM', 'EACCES', 'EBUSY']);
const validTime = v => Number.isSafeInteger(v) && v >= 0;
const validId = v => Number.isSafeInteger(v) && v > 0;
const validSha = v => typeof v === 'string' && SHA.test(v);

const validRepo = v => typeof v === 'string' && /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(v) && isValidDotGitAllowedRepos(v);
const validRef = v => typeof v === 'string' && v.length >= 1 && v.length <= 120 && /^[A-Za-z0-9._/-]+$/.test(v) &&
  !v.includes('..') && !v.startsWith('/') && !v.endsWith('/') && !v.includes('//');
const validPath = v => typeof v === 'string' && v.length >= 1 && v.length <= 200 && !/[\x00-\x1f\x7f]/.test(v) &&
  !v.split(/[\\/]/).includes('..') && !/^[\\/]|^[A-Za-z]:/.test(v) && !v.includes('://');
const PRESETS = new Map([['bridge-unit', 'Node: Dot bridge unit tests'], ['npm-test', 'Node: Full Agy Lite test suite']]);

export function safeSummary(text) {
  if (typeof text !== 'string') return '';
  return text.slice(0, 4000)
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g, '[redacted]')
    .replace(/\b(?:gh[pousr]_[A-Za-z0-9_]+|github_pat_[A-Za-z0-9_]+|sk-[A-Za-z0-9_-]+|xox[baprs]-[A-Za-z0-9-]+)\b/g, '[redacted]')
    .replace(/\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]+/gi, '[redacted]')
    .replace(/\b(?:password|passwd|secret|api[-_ ]?key|(?:access[-_ ]?)?token)\s*[:=]\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s,;]+)/gi, '[redacted]')
    .trim().slice(0, MAX_SUMMARY);
}

function clean(record) {
  if (typeof record?.jobId !== 'string' || !UUID.test(record.jobId) || !validSha(record.mailboxHeadSha) ||
      !MODES.has(record.mode) || !STATUSES.has(record.status) || !validTime(record.createdAt) ||
      !validTime(record.updatedAt) || record.updatedAt < record.createdAt) return null;
  if (record.mode !== 'summary' && (!validSha(record.sourceHeadSha) ||
      !((validId(record.sourcePr) && record.sourcePr <= 2147483647) || validRef(record.sourceRef)))) return null;
  const safe = {
    jobId:record.jobId, mode:record.mode, mailboxHeadSha:record.mailboxHeadSha,
    status:record.status, createdAt:record.createdAt, updatedAt:record.updatedAt,
  };
  if (record.mode !== 'summary') {
    if (validId(record.sourcePr) && record.sourcePr <= 2147483647) safe.sourcePr = record.sourcePr;
    safe.sourceHeadSha = record.sourceHeadSha;
  }
  if (validRepo(record.sourceRepo)) safe.sourceRepo = record.sourceRepo;
  if (validRef(record.sourceRef)) safe.sourceRef = record.sourceRef;
  if (Object.hasOwn(record, 'session')) {
    const session = normalizeSessionRequest(record.session);
    if (!session || record.mode === 'summary' || session.previous_job_id === record.jobId) return null;
    safe.session = session;
    const receipt = normalizeSessionReceipt(record.sessionReceipt, session);
    if (receipt && record.status === 'done') safe.sessionReceipt = receipt;
  }
  const taskPreview = safeSummary(record.taskPreview).slice(0, 160);
  if (taskPreview) safe.taskPreview = taskPreview;
  for (const field of ['commentId', 'resultCommentId']) if (validId(record[field])) safe[field] = record[field];
  if (record.status === 'done' || record.status === 'blocked') {
    const summary = safeSummary(record.summary);
    if (summary) safe.summary = summary;
    if (Array.isArray(record.actions)) {
      safe.actions = record.actions.slice(0, 4).flatMap(action => {
        if (action?.tool === 'ui.show_summary' && summary) return [{ tool:'ui.show_summary', arguments:{ text:summary } }];
        if (record.status === 'done' && action?.tool === 'ui.offer_test' && PRESETS.has(action.arguments?.preset)) {
          return [{ tool:'ui.offer_test', arguments:{ preset:action.arguments.preset, label:PRESETS.get(action.arguments.preset) }, requiresConfirmation:true }];
        }
        return [];
      });
    }
  }
  if (record.status === 'done' || record.status === 'blocked') {
    if (Array.isArray(record.findings)) {
      safe.findings = record.findings.slice(0, 25).flatMap(f => {
        if (!['blocker','warning','info'].includes(f?.severity) || !validPath(f.file) || f.file.includes('..') ||
            (Object.hasOwn(f, 'line') && (!Number.isSafeInteger(f.line) || f.line < 1 || f.line > 1000000))) return [];
        const message = safeSummary(f.message).slice(0, 400);
        return message ? [{ severity:f.severity, file:f.file, ...(f.line === undefined ? {} : { line:f.line }), message }] : [];
      });
    }
    const pr = record.resultPr;
    if (validRepo(pr?.repo) && validId(pr.number) && pr.number <= 2147483647 && validRef(pr.branch) &&
        !['main','master'].includes(pr.branch.toLowerCase()) && validSha(pr.headSha) && pr.draft === true) {
      safe.resultPr = { repo:pr.repo, number:pr.number, branch:pr.branch, headSha:pr.headSha, draft:true,
        url:'https://github.com/' + pr.repo + '/pull/' + pr.number };
    }
  }
  return safe;
}

function newest(a, b) { return b.createdAt - a.createdAt || b.updatedAt - a.updatedAt || a.jobId.localeCompare(b.jobId); }

function processAlive(pid) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return error?.code !== 'ESRCH'; } // unknown ownership is not safe to bypass
}

function ownerIsDead(lock, isAlive) {
  try {
    if (fs.statSync(lock).size > 256) return false;
    const owner = JSON.parse(fs.readFileSync(lock, 'utf8'));
    return validId(owner?.pid) && owner.pid <= 2147483647 && isAlive(owner.pid) === false;
  } catch { return false; }
}

export function createDotGitJobsStore(dataDir, { isProcessAlive = processAlive } = {}) {
  if (typeof dataDir !== 'string' || !dataDir.trim()) throw Error('Dot Git history requires a plugin data directory.');
  const file = path.resolve(dataDir, 'dot-git-jobs.json');
  const lock = file + '.lock';
  function list() {
    let fd;
    try { fd = fs.openSync(file, 'r'); }
    catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw Error('Dot Git history is unavailable.');
    }
    try {
      const info = fs.fstatSync(fd);
      if (!info.isFile() || info.size > MAX_HISTORY_BYTES) throw Error();
      const bytes = Buffer.allocUnsafe(info.size);
      for (let offset = 0; offset < bytes.length; ) {
        const count = fs.readSync(fd, bytes, offset, bytes.length - offset, offset);
        if (!count) throw Error();
        offset += count;
      }
      const value = JSON.parse(UTF8.decode(bytes));
      if (!Array.isArray(value?.jobs)) throw Error();
      const records = value.jobs.map(clean).filter(Boolean).sort(newest);
      return [...new Map(records.map(x => [x.jobId, x]).reverse()).values()].sort(newest).slice(0, DOT_GIT_HISTORY_LIMIT);
    } catch { throw Error('Dot Git history is unavailable.'); }
    finally { fs.closeSync(fd); }
  }

  async function put(record) {
    const current = clean(record);
    if (!current) throw Error('Invalid Dot Git job metadata.');
    fs.mkdirSync(path.dirname(file), { recursive:true });
    const nonce = randomUUID();
    const owner = lock + '.' + nonce + '.owner';
    const temp = file + '.' + nonce + '.tmp';
    let heldLock;
    try {
      // Prepare the owner metadata first, then install it exclusively and atomically.
      // Do not unlink a stale lock: a second reaper could unlink a new writer's
      // lock after a read/check race. All writers deterministically skip dead owners
      // to the next numbered lock instead, including after a killed MCP process.
      fs.writeFileSync(owner, JSON.stringify({ pid:process.pid }), { flag:'wx', mode:0o600 });
      for (let generation = 0, tries = 0; !heldLock; ) {
        if (generation >= MAX_LOCK_GENERATIONS) throw Error('Dot Git history is unavailable.');
        const candidate = generation === 0 ? lock : lock + '.' + generation;
        try { fs.linkSync(owner, candidate); heldLock = candidate; }
        catch (error) {
          if (tries >= 20) throw Error('Dot Git history is unavailable.');
          if (error?.code === 'EEXIST') {
            if (ownerIsDead(candidate, isProcessAlive)) { generation++; continue; }
            tries++;
            await sleep(15);
            continue;
          }
          if (WIN_RETRY.has(error?.code)) {
            tries++;
            await sleep(15);
            continue;
          }
          throw Error('Dot Git history is unavailable.');
        }
      }
      const old = list();
      const existing = old.find(x => x.jobId === current.jobId);
      if (existing && (existing.mailboxHeadSha !== current.mailboxHeadSha || existing.mode !== current.mode ||
          existing.sourcePr !== current.sourcePr || existing.sourceHeadSha !== current.sourceHeadSha ||
          existing.sourceRepo !== current.sourceRepo || existing.sourceRef !== current.sourceRef ||
          existing.session?.intent !== current.session?.intent || existing.session?.previous_job_id !== current.session?.previous_job_id)) {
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
      // Keep the newest contiguous prefix that fits the same byte limit as list().
      const serialized = [];
      let size = Buffer.byteLength('{"jobs":[]}');
      for (const job of jobs) {
        const item = JSON.stringify(job);
        size += Buffer.byteLength(item) + (serialized.length ? 1 : 0);
        if (size > MAX_HISTORY_BYTES) break;
        serialized.push(item);
      }
      fs.writeFileSync(temp, '{"jobs":[' + serialized.join(',') + ']}', { flag:'wx', mode:0o600 });
      for (let attempt = 0; ; attempt++) {
        try { fs.renameSync(temp, file); break; }
        catch (error) {
          if (!WIN_RETRY.has(error?.code) || attempt >= 5) throw error;
          await sleep(15);
        }
      }
      return next;
    } catch (error) {
      if (error?.message === 'Dot Git job identity changed.') throw error;
      throw Error('Dot Git history is unavailable.');
    } finally {
      try { fs.rmSync(temp, { force:true }); } catch { /* best-effort scratch cleanup */ }
      try { fs.rmSync(owner, { force:true }); } finally {
        if (heldLock) try { fs.unlinkSync(heldLock); } catch { /* best-effort lock cleanup */ }
      }
    }
  }

  return { list, put, get: jobId => list().find(x => x.jobId === jobId) ?? null };
}

// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/session-parser.mjs, lib/context.mjs
import { closeSync, fstatSync, lstatSync, openSync, readSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { readDatabase } from './database.mjs';

const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const MAX_FULL_BYTES = 8 * 1024 * 1024;
const TAIL_BYTES = 4 * 1024 * 1024;
const SUMMARY_MAX = 200;

const validId = id => typeof id === 'string' && ID_PATTERN.test(id);
const transcriptPath = (dir, id) => join(dir, 'brain', id, '.system_generated', 'logs', 'transcript.jsonl');
const databasePath = (dir, id) => join(dir, 'conversations', `${id}.db`);

function stat(path) {
  try {
    const st = statSync(path);
    return st.isFile() ? `${st.mtimeMs}:${st.size}` : null;
  } catch { return null; }
}

// Cheap change detector: mtime:size of the transcript, the database and its WAL.
export function sessionStamp(appDataDir, id) {
  if (!validId(id)) return '';
  const db = databasePath(appDataDir, id);
  const parts = [transcriptPath(appDataDir, id), db, `${db}-wal`].map(stat);
  return parts.every(p => p === null) ? '' : parts.map(p => p ?? '0:0').join('|');
}

// Reads the whole transcript, or only its last 4 MiB when it exceeds 8 MiB. A line cut at the
// start of the window is discarded, so a turn truncated at the head never reaches the parser.
function readTranscript(path) {
  let fd;
  try {
    if (!lstatSync(path).isFile()) return null;
    fd = openSync(path, 'r');
    const size = fstatSync(fd).size;
    const start = size > MAX_FULL_BYTES ? size - TAIL_BYTES : 0;
    let buffer = Buffer.alloc(size - start);
    let total = 0;
    while (total < buffer.length) {
      const n = readSync(fd, buffer, total, buffer.length - total, start + total);
      if (n === 0) break;
      total += n;
    }
    buffer = buffer.subarray(0, total);
    if (start > 0) {
      const newline = buffer.indexOf(10);
      buffer = newline < 0 ? buffer.subarray(buffer.length) : buffer.subarray(newline + 1);
    }
    const steps = [];
    for (const line of buffer.toString('utf8').split('\n')) {
      if (!line) continue;
      try {
        const step = JSON.parse(line);
        if (step && typeof step === 'object' && Number.isInteger(step.step_index)) steps.push(step);
      } catch { /* Partial or corrupt line. */ }
    }
    return { steps, partial: start > 0 };
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}

const num = value => (Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : 0);
const cleanPrompt = content => {
  const raw = typeof content === 'string' ? content : '';
  return raw.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/)?.[1]?.trim() || raw.trim();
};
const iso = ms => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);

// Short, human-readable description of a tool call: CommandLine / Path / Query.
function toolSummary(call) {
  const name = String(call?.name || 'tool');
  const args = Object.fromEntries(Object.entries(call?.args || {}).map(([key, value]) => {
    if (typeof value === 'string' && value.startsWith('"')) { try { value = JSON.parse(value); } catch { /* keep raw */ } }
    return [key, value];
  }));
  const path = args.Path || args.AbsolutePath || args.DirectoryPath || args.TargetFile || '';
  const file = basename(String(path).replace(/\\/g, '/'));
  let summary = name;
  if (/run_command|command_status/.test(name)) summary = args.toolSummary || args.CommandLine || name;
  else if (/read_file|view_file|list_dir|write_file|edit_file|replace_file/.test(name)) summary = file || name;
  else if (/search|find_by_name/.test(name)) summary = args.query || args.Query || args.Pattern || name;
  return { name, summary: String(summary).slice(0, SUMMARY_MAX) };
}

const hasProviderUsage = g => g.usage.input + g.usage.cacheRead > 0;
const providerInput = g => g.usage.input + g.usage.cacheRead;
const hasLandedContext = g => hasProviderUsage(g) || Boolean(g.context && g.stepIndices.length);

// An attempt without steps or provider usage may only carry a pre-request estimate.
function contextGenerations(generations) {
  const landed = generations.filter(hasLandedContext);
  return landed.length ? landed : generations.filter(g => g.context);
}

function priorContextCapacity(generation, generations) {
  if (!generation?.model || generation.context?.maxTokens > 0) return null;
  const capacities = new Set();
  for (const earlier of generations) {
    if (earlier === generation) break;
    if (earlier.model === generation.model && earlier.context?.maxTokens > 0) capacities.add(earlier.context.maxTokens);
  }
  return capacities.size === 1 ? capacities.values().next().value : null;
}

// Provider usage beats the client estimate from the same generation; an inconsistent or missing
// capacity yields no percentage rather than a fabricated one.
function contextSnapshot(generation, generations, fallbackTokens) {
  const hasActual = Boolean(generation) && hasProviderUsage(generation);
  const reportedMax = generation?.context?.maxTokens > 0 ? generation.context.maxTokens : priorContextCapacity(generation, generations);
  const usedTokens = hasActual ? providerInput(generation) : Math.max(0, generation?.context?.usedTokens ?? fallbackTokens);
  if (!(usedTokens > 0)) return null;
  const maxTokens = reportedMax != null && usedTokens <= reportedMax ? reportedMax : null;
  return {
    usedTokens, maxTokens,
    usedPercent: maxTokens ? Number((usedTokens / maxTokens * 100).toFixed(1)) : null,
    estimated: !hasActual
  };
}

// Output tokens per second for one request: streaming time when the provider reports it,
// otherwise the wall time of the steps it covered.
function generationTps(g) {
  if (!(g.usage.output > 0)) return null;
  const ms = g.streamingMs > 0 ? g.streamingMs
    : (g.startedAtMs !== null && g.finishedAtMs !== null && g.finishedAtMs > g.startedAtMs ? g.finishedAtMs - g.startedAtMs : 0);
  return ms > 0 ? Number((g.usage.output * 1000 / ms).toFixed(1)) : null;
}

function buildTurns(steps, times) {
  const turns = [];
  let turn = null;
  for (let i = 0; i < steps.length; i++) {
    const step = steps[i];
    const timing = times.get(step.step_index);
    if (step.type === 'USER_INPUT') {
      if (/^Error: The stream was interrupted/i.test(step.content || '')) continue;
      const createdMs = timing?.createdAtMs ?? (step.created_at ? Date.parse(step.created_at) : null);
      turn = {
        index: turns.length, stepIndexStart: step.step_index, stepIndexEnd: step.step_index,
        prompt: cleanPrompt(step.content), status: 'running', completedAtIso: null, durationMs: null,
        toolCalls: [], tokens: { input: 0, output: 0, cacheRead: 0 },
        _startMs: Number.isFinite(createdMs) ? createdMs : null, _completedMs: null, _stepTokens: { input: 0, output: 0, cacheRead: 0 }
      };
      turns.push(turn);
      continue;
    }
    if (!turn) continue; // Steps before the first user input belong to a turn cut off or never started.
    turn.stepIndexEnd = step.step_index;
    const completedMs = timing?.completedAtMs ?? null;
    if (['PLANNER_RESPONSE', 'GENERIC', 'ERROR_MESSAGE'].includes(step.type) && Number.isFinite(completedMs) && completedMs > (turn._completedMs || 0)) turn._completedMs = completedMs;
    if (step.type === 'ERROR_MESSAGE') { turn.status = 'error'; continue; }
    if (step.type !== 'PLANNER_RESPONSE') continue;
    turn.status = 'running';
    turn._stepTokens.input += num(step.input_tokens);
    turn._stepTokens.cacheRead += num(step.cache_read_tokens);
    turn._stepTokens.output += num(step.output_tokens);
    const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
    const results = calls.map((_, c) => steps[i + 1 + c]);
    calls.forEach((call, c) => {
      const result = results[c];
      const text = result?.type === 'GENERIC' ? result.content || '' : '';
      const match = text.match(/Completed At:\s*([^\r\n]+)/);
      const end = times.get(result?.step_index)?.completedAtMs ?? (match ? Date.parse(match[1]) : null);
      if (Number.isFinite(end) && end > (turn._completedMs || 0)) turn._completedMs = end;
      turn.toolCalls.push(toolSummary(call));
    });
    const terminalNotify = calls.length > 0 && calls.every((call, c) => {
      if (String(call?.name || '').replace(/^[^:]+:/, '') !== 'notify_user') return false;
      if (call?.args?.BlockedOnUser === false || call?.args?.BlockedOnUser === 'false') return false;
      return results[c]?.type === 'GENERIC' || Number.isFinite(times.get(results[c]?.step_index)?.completedAtMs);
    });
    if ((!calls.length && step.content) || terminalNotify) turn.status = 'complete';
  }
  return turns;
}

export function parseSession(appDataDir, id) {
  if (!validId(id)) return null;
  const transcript = readTranscript(transcriptPath(appDataDir, id));
  const steps = transcript?.steps ?? null;
  const database = readDatabase(appDataDir, id);
  if (steps === null && database === null) return null;
  const generations = database?.generations || [];
  const times = new Map((database?.steps || []).map(s => [s.idx, s]));
  const turns = buildTurns(steps || [], times);

  // Resolve each generation's turn against the ordered, disjoint step ranges of the turns.
  const ownerOf = index => {
    if (!Number.isInteger(index)) return -1;
    let lo = 0, hi = turns.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (turns[mid].stepIndexEnd < index) lo = mid + 1; else hi = mid;
    }
    return turns[lo]?.stepIndexStart <= index ? lo : -1;
  };
  const owned = turns.map(() => []);
  for (const g of generations) {
    let owner = -1;
    for (const index of g.stepIndices) {
      const candidate = ownerOf(index);
      if (candidate >= 0 && (owner < 0 || candidate < owner)) owner = candidate;
    }
    if (owner >= 0) owned[owner].push(g);
  }

  const last = turns.length - 1;
  turns.forEach((t, i) => {
    const sum = { input: 0, output: 0, cacheRead: 0 };
    for (const g of owned[i]) { sum.input += num(g.usage.input); sum.output += num(g.usage.output); sum.cacheRead += num(g.usage.cacheRead); }
    t.tokens = sum.input + sum.output + sum.cacheRead > 0 ? sum : t._stepTokens;
    if (i < last && t.status === 'running') t.status = 'complete'; // Superseded by a later prompt.
    t.completedAtIso = iso(t._completedMs);
    t.durationMs = Number.isFinite(t._startMs) && Number.isFinite(t._completedMs) && t._completedMs >= t._startMs ? t._completedMs - t._startMs : null;
    delete t._startMs; delete t._completedMs; delete t._stepTokens;
  });

  const totals = { input: 0, output: 0, cacheRead: 0 };
  for (const g of generations) { totals.input += num(g.usage.input); totals.output += num(g.usage.output); totals.cacheRead += num(g.usage.cacheRead); }
  if (totals.input + totals.output + totals.cacheRead === 0) {
    for (const t of turns) { totals.input += t.tokens.input; totals.output += t.tokens.output; totals.cacheRead += t.tokens.cacheRead; }
  }

  const latestGen = contextGenerations(generations).at(-1);
  let fallbackTokens = 0;
  for (const step of steps || []) {
    if (step.type !== 'PLANNER_RESPONSE') continue;
    const input = num(step.input_tokens), cached = num(step.cache_read_tokens);
    if (input + cached + num(step.output_tokens)) fallbackTokens = input + cached;
  }
  const plannerModel = [...(steps || [])].reverse().find(s => s.type === 'PLANNER_RESPONSE' && s.model)?.model;
  const speeds = generations.map(generationTps).filter(v => v !== null && v > 0);
  const avgTps = speeds.length ? Number((speeds.reduce((a, b) => a + b, 0) / speeds.length).toFixed(1)) : null;

  return {
    id, turns, partial: Boolean(transcript?.partial),
    totals: { ...totals, total: totals.input + totals.output + totals.cacheRead },
    context: contextSnapshot(latestGen, generations, fallbackTokens),
    latestTps: speeds.at(-1) ?? null,
    avgTps,
    model: latestGen?.model || [...generations].reverse().find(g => g.model)?.model || plannerModel || null
  };
}

const EXT_SESSION_ARG_RE = /\b(ext_[a-f0-9]{8,24})\b/gi;
const EXT_SESSION_RESULT_RE = /"sessionId"\s*:\s*"(ext_[a-f0-9]{8,24})"/i;

function readStepOutputHead(appDataDir, cid, stepIndex) {
  const outPath = join(appDataDir, 'brain', cid, '.system_generated', 'steps', String(stepIndex), 'output.txt');
  let fd;
  try {
    if (!lstatSync(outPath).isFile()) return '';
    fd = openSync(outPath, 'r');
    const buf = Buffer.alloc(512);
    const n = readSync(fd, buf, 0, 512, 0);
    return n > 0 ? buf.subarray(0, n).toString('utf8') : '';
  } catch {
    return '';
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Extracts external worker sessionIds referenced by external_worker_run calls in the given conversations. */
export function readExternalSessionIds(appDataDir, conversationIds) {
  const found = new Set();
  if (typeof appDataDir !== 'string' || !appDataDir) return found;
  const raw = Array.isArray(conversationIds) ? conversationIds : (conversationIds ? [conversationIds] : []);
  const ids = [];
  const seen = new Set();
  for (const id of raw) {
    if (!validId(id) || seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
    if (ids.length >= 65) break;
  }
  for (const cid of ids) {
    const transcript = readTranscript(transcriptPath(appDataDir, cid));
    const steps = transcript?.steps;
    if (!Array.isArray(steps) || !steps.length) continue;
    for (let i = 0; i < steps.length; i++) {
      const step = steps[i];
      if (step?.type !== 'PLANNER_RESPONSE') continue;
      const calls = Array.isArray(step.tool_calls) ? step.tool_calls : [];
      for (let c = 0; c < calls.length; c++) {
        const call = calls[c];
        const name = String(call?.name || '');
        const isWorkerRun = /external_worker_run/i.test(name)
          || (name === 'call_mcp_tool' && /external_worker_run/i.test(String(call?.args?.ToolName || '')));
        if (!isWorkerRun) continue;
        const argsJson = JSON.stringify(call?.args || {});
        for (const m of argsJson.matchAll(EXT_SESSION_ARG_RE)) found.add(m[1]);
        const result = steps[i + 1 + c];
        if (result?.type !== 'GENERIC') continue;
        const content = typeof result.content === 'string' ? result.content : '';
        const directMatch = EXT_SESSION_RESULT_RE.exec(content);
        if (directMatch) {
          found.add(directMatch[1]);
          continue;
        }
        if (/saved to:/i.test(content) && Number.isInteger(result.step_index) && result.step_index >= 0) {
          const head = readStepOutputHead(appDataDir, cid, result.step_index);
          const fileMatch = EXT_SESSION_RESULT_RE.exec(head);
          if (fileMatch) found.add(fileMatch[1]);
        }
      }
    }
  }
  return found;
}

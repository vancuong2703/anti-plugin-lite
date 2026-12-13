// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/database.mjs
import { createRequire } from 'node:module';
import { existsSync, statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fields, first, nested, string, milliseconds } from './protobuf.mjs';

let DatabaseSync;
try {
  ({ DatabaseSync } = process.getBuiltinModule?.('node:sqlite')
    || (typeof import.meta?.url === 'string' && import.meta.url.startsWith('file:')
      ? createRequire(import.meta.url)('node:sqlite')
      : (typeof require === 'function' ? require('node:sqlite') : {})));
} catch { /* Older Node uses transcript fallback. */ }
const cache = new Map();
const DATABASE_CACHE_LIMIT = 16;
// Verified Antigravity model enums, independent of the generations in a conversation.
const KNOWN_MODEL_ENUMS = new Map([
  [342, 'GPT-OSS 120B (Medium)'],
  [1016, 'Gemini 3.1 Pro (High)'],
  [1026, 'Claude Opus 4.6 (Thinking)'],
  [1035, 'Claude Sonnet 4.6 (Thinking)'],
  [1071, 'Gemini 3.6 Flash (High)'],
  [1132, 'Gemini 3.5 Flash (High)'],
  [1198, 'Gemini 3.5 Flash Lite'],
  [1298, 'Gemini 3.7 Flash'],
  [1318, 'Gemini 3.8 Flash'],
  [1319, 'Gemini 3.8 Flash (Medium)'],
  [1320, 'Gemini 3.8 Flash'],
  [1400, 'Claude Opus 5.5 (Low)'],
  [1401, 'Claude Opus 5.5 (Medium)'],
  [1402, 'Claude Opus 5.5 (High)'],
  [1403, 'Claude Sonnet 5.5 (Low)'],
  [1404, 'Claude Sonnet 5.5 (Medium)'],
  [1405, 'Claude Sonnet 5.5 (High)'],
  [1417, 'Gemini 4 Argon (High)'],
  [1418, 'Gemini 4 Argon (Medium)'],
  [1419, 'Gemini 4 Argon (Low)'],
  [1427, 'Gemini 4 Carbon (High)'],
  [1437, 'Gemini 4 Carbon (Medium)'],
  [1525, 'Gemini 4 Hydrogen (High)'],
  [1526, 'Gemini 4 Hydrogen (Medium)'],
  [1528, 'Gemini 4 Hydrogen (XHigh)'],
  [1530, 'Gemini 4 Hydrogen (High)'],
  [1532, 'Gemini 4 Neon (High)'],
  [1533, 'Gemini 4 Neon (Medium)'],
  [1535, 'Gemini 4 Neon (XHigh)'],
  [1537, 'Orchestrator (Neon)'],
  [1667, 'Orchestrator (Carbon)'],
  [1668, 'Orchestrator (Argon)'],
  [1669, 'Gemini 4 Hydrogen (Orchestrator)']
]);

// Field numbers verified against Antigravity 2.31.0's bundled descriptors.
export function decodeGeneration(bytes) {
  const generation = fields(bytes);
  const chat = nested(generation, 1); // CortexStepGeneratorMetadata.chat_model
  const plannerConfig = nested(generation, 3); // CascadePlannerConfig
  const planExecute = nested(plannerConfig, 60); // PlanExecuteConfig
  const usage = nested(chat, 4); // ChatModelMetadata.usage
  const start = nested(chat, 9);
  const context = nested(start, 10); // ChatStartMetadata.context_window_metadata
  const breakdown = nested(context, 3);
  const modelEnum = first(chat, 3, 0) || null;
  const executionModelEnum = first(planExecute, 1, 0) || null;
  return {
    executionId: string(generation, 4), error: string(generation, 5),
    stepIndices: (generation.get(2) || []).flatMap(value => {
      if (typeof value === 'number') return [value];
      const indices = []; let index = 0, shift = 0;
      for (const byte of value) { index |= (byte & 127) << shift; if (byte & 128) shift += 7; else { indices.push(index); index = 0; shift = 0; } }
      return indices;
    }),
    modelName: string(chat, 21) || string(chat, 19) || KNOWN_MODEL_ENUMS.get(modelEnum) || '',
    modelEnum,
    executionModelEnum,
    role: executionModelEnum ? (modelEnum === executionModelEnum ? 'execution' : 'planner') : '',
    providerInputTokens: usage.has(2) || usage.has(5) ? first(usage, 2, 0) + first(usage, 5, 0) : null,
    inputTokens: first(usage, 2, 0), cacheReadTokens: first(usage, 5, 0),
    outputTokens: first(usage, 3, 0),
    thinkingTokens: first(usage, 9, 0), responseTokens: first(usage, 10, 0),
    requestId: (() => { for (const bytes of chat.get(20) || []) { const entry = fields(bytes); if (string(entry, 1) === 'request_id') return string(entry, 2); } return ''; })(),
    retries: first(chat, 14, 0),
    retryErrors: (chat.get(17) || []).map(bytes=>string(fields(bytes),3)).filter(Boolean),
    ttftMs: milliseconds(first(chat, 11)), streamingMs: milliseconds(first(chat, 12)),
    context: first(context, 4, 0) > 0 ? {
      usedTokens: first(context, 1, 0), maxTokens: first(context, 4),
      categories: (breakdown.get(1) || []).map((bytes, index) => {
        const group = fields(bytes);
        const children = (group.get(5) || []).map(bytes => {
          const child = fields(bytes);
          return { label: string(child, 1), tokens: first(child, 3, 0) };
        });
        return { key: `group-${index}`, label: string(group, 1), tokens: first(group, 4, 0), children, tone: 'active' };
      })
    } : null
  };
}

function estimateTextTokens(text = '') {
  if (!text) return 0;
  let cjk = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if ((code >= 0x4E00 && code <= 0x9FFF) || (code >= 0x3400 && code <= 0x4DBF) || (code >= 0x3000 && code <= 0x303F) || (code >= 0xFF00 && code <= 0xFFEF)) cjk++;
  }
  const other = text.length - cjk;
  return Math.ceil(cjk * 1.15 + other / 3.8);
}

export function decodeCheckpointTokens(stepPayload) {
  if (!stepPayload || !stepPayload.length) return 0;
  try {
    const payload = fields(stepPayload);
    const cp = nested(payload, 30);
    if (!cp || !cp.size) return 0;
    const summary = string(cp, 5);
    let tokens = estimateTextTokens(summary);
    for (const reqBuf of cp.get(30) || []) {
      if (typeof reqBuf === 'number') continue;
      const reqText = string(fields(reqBuf), 1);
      tokens += estimateTextTokens(reqText);
    }
    const artifactCount = (cp.get(14) || []).length;
    tokens += Math.min(artifactCount, 200) * 35;
    return tokens > 0 ? Math.max(500, tokens) : 0;
  } catch { return 0; }
}

export function classifyCheckpoint(stepPayload, { status = null, hasStatus = false, hasPayload = true } = {}) {
  if (!hasPayload) {
    return { isCompaction: !hasStatus || status === 3 || status === 5, summaryTokens: 0 };
  }
  if (stepPayload && stepPayload.length) {
    try {
      const payload = fields(stepPayload);
      const cp = nested(payload, 30);
      if (cp && cp.size) {
        if (string(cp, 5)) {
          return { isCompaction: true, summaryTokens: decodeCheckpointTokens(stepPayload) };
        }
        // Payload field 30 without field 5 (summary) is a non-compaction checkpoint
        // (e.g. early-turn title/intent summary with field 4).
        return { isCompaction: false, summaryTokens: 0 };
      }
      // Antigravity strips field 30 and marks status = 5 (CLEARED) when a newer compaction
      // supersedes a historical compaction step.
      if (hasStatus && status === 5) {
        return { isCompaction: true, summaryTokens: 0 };
      }
      return { isCompaction: false, summaryTokens: 0 };
    } catch {
      return { isCompaction: false, summaryTokens: 0 };
    }
  }
  if (hasStatus && status === 5) {
    return { isCompaction: true, summaryTokens: 0 };
  }
  return { isCompaction: false, summaryTokens: 0 };
}

function fieldString(map, number) {
  const val = first(map, number);
  return val && typeof val !== 'number' ? Buffer.from(val).toString('utf8') : '';
}

export function parseWorkspaceUri(uri = '') {
  const raw = String(uri || '').trim();
  if (!raw) return null;
  let path = raw;
  if (/^file:\/\//i.test(path)) {
    path = path.replace(/^file:\/\//i, '');
    if (/^localhost\//i.test(path)) path = path.slice('localhost'.length);
  } else if (/^vscode-remote:\/\//i.test(path)) {
    path = path.replace(/^vscode-remote:\/\/[^/]*/i, '');
  }
  try {
    path = decodeURIComponent(path);
  } catch { /* Keep raw path if percent-encoding is malformed. */ }
  path = path.replace(/\\/g, '/');
  if (/^\/[a-zA-Z]:(?:\/|$)/.test(path)) path = path.slice(1);
  if (path.length > 1) path = path.replace(/\/+$/, '');
  if (!path) return null;
  const segments = path.split('/').filter(Boolean);
  const name = segments.at(-1) || path;
  return { name, path };
}

export function decodeWorkspaceMetadata(bytes) {
  if (!bytes || !bytes.length) return null;
  try {
    const root = fields(bytes);
    for (const buf of root.get(1) || []) {
      if (!buf || typeof buf === 'number' || !buf.length) continue;
      try {
        const w = fields(buf);
        const parsed = parseWorkspaceUri(fieldString(w, 1) || fieldString(w, 2));
        if (parsed) return parsed;
      } catch { /* Ignore malformed workspace entry. */ }
    }
  } catch { /* Ignore malformed trajectory metadata blobs. */ }
  return null;
}

const ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

function fileStamp(filePath) {
  try {
    const stat = statSync(filePath);
    return `${stat.mtimeMs}:${stat.size}`;
  } catch (error) {
    return ['ENOENT', 'ENOTDIR'].includes(error?.code) ? '' : null;
  }
}

const finite = value => (Number.isFinite(value) ? value : null);

// Public shape of one gen_metadata row. Timestamps are derived from the steps the generation covers,
// because the generation record itself carries no wall-clock fields.
function toGeneration(g, stepTimes, knownExecutionEnum = null) {
  let startedAtMs = null, finishedAtMs = null;
  for (const index of g.stepIndices) {
    const t = stepTimes.get(index);
    if (!t) continue;
    const start = finite(t.createdMs) ?? finite(t.startedMs);
    const end = finite(t.completedMs) ?? finite(t.finishedMs);
    if (start !== null && (startedAtMs === null || start < startedAtMs)) startedAtMs = start;
    if (end !== null && (finishedAtMs === null || end > finishedAtMs)) finishedAtMs = end;
  }
  const role = g.role || (knownExecutionEnum && g.modelEnum
    ? (g.modelEnum === knownExecutionEnum ? 'execution' : 'planner')
    : '');
  return {
    genIdx: Number.isInteger(g.genIdx) ? g.genIdx : null,
    stepIndices: g.stepIndices,
    model: g.modelName || null,
    modelEnum: g.modelEnum ?? null,
    executionModelEnum: g.executionModelEnum ?? null,
    role,
    usage: { input: g.inputTokens, output: g.outputTokens, cacheRead: g.cacheReadTokens, thinking: g.thinkingTokens },
    context: g.context ? { usedTokens: g.context.usedTokens, maxTokens: g.context.maxTokens } : null,
    startedAtMs, finishedAtMs, requestId: g.requestId,
    ttftMs: finite(g.ttftMs), streamingMs: finite(g.streamingMs)
  };
}

export function readDatabase(appDataDir, id, { force = false, cache: useCache = true } = {}) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) return null;
  const path = join(appDataDir, 'conversations', `${id}.db`);
  if (!DatabaseSync || !existsSync(path)) return null;
  const dbStamp = fileStamp(path), walStamp = fileStamp(`${path}-wal`);
  const stamp = dbStamp === null || walStamp === null ? null : `${dbStamp}|${walStamp}`;
  const cached = cache.get(path);
  if (!force && stamp !== null && cached?.stamp === stamp) {
    cache.delete(path);
    cache.set(path, cached);
    return cached.value;
  }
  let db;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    db.exec('PRAGMA query_only=1; PRAGMA busy_timeout=1000;');
    const decoded = [];
    const coveredSteps = new Set();
    const coveredRequestIds = new Set();
    for (const row of db.prepare('SELECT idx, data FROM gen_metadata ORDER BY idx').all()) {
      try {
        const g = { genIdx: row.idx, ...decodeGeneration(row.data) };
        decoded.push(g);
        for (const si of g.stepIndices || []) coveredSteps.add(si);
        if (g.requestId) coveredRequestIds.add(g.requestId);
      } catch { /* Incomplete record. */ }
    }
    const knownExecutionEnum = decoded.find((g) => g.executionModelEnum)?.executionModelEnum || null;
    const genModelsByStep = [];
    for (const g of decoded) {
      const resolved = g.modelName || KNOWN_MODEL_ENUMS.get(g.modelEnum);
      if (!resolved) continue;
      const maxStep = Array.isArray(g.stepIndices) && g.stepIndices.length ? Math.max(...g.stepIndices) : -1;
      genModelsByStep.push({ step: maxStep, genIndex: g.genIdx, modelEnum: g.modelEnum || null, modelName: resolved });
    }
    const resolvePrecedingModel = (stepIdx, modelEnum) => {
      let best = null, matchingEnum = null;
      const later = (a, b) => !b || a.step > b.step || (a.step === b.step && a.genIndex > b.genIndex);
      for (const item of genModelsByStep) {
        if (item.step < 0 || item.step >= stepIdx) continue;
        if (later(item, best)) best = item;
        if (modelEnum && item.modelEnum === modelEnum && later(item, matchingEnum)) matchingEnum = item;
      }
      return matchingEnum?.modelName || KNOWN_MODEL_ENUMS.get(modelEnum) || best?.modelName || '';
    };
    const stepTimes = new Map();
    const steps = [];
    const checkpointRequests = [];
    const cols = db.prepare('PRAGMA table_info(steps)').all().map(col => col.name);
    const hasStepType = cols.includes('step_type');
    const hasStatus = cols.includes('status');
    const query = `SELECT idx${hasStepType ? ', step_type' : ''}${hasStatus ? ', status' : ''}, metadata FROM steps ORDER BY idx`;
    for (const row of db.prepare(query).all()) {
      let times = { createdMs: null, startedMs: null, finishedMs: null, completedMs: null };
      let metaFields = null;
      try {
        metaFields = fields(row.metadata);
        times = {
          createdMs: milliseconds(first(metaFields, 1)), finishedMs: milliseconds(first(metaFields, 7)),
          completedMs: milliseconds(first(metaFields, 8)), startedMs: milliseconds(first(metaFields, 32))
        };
      } catch { /* Keep null timings for malformed metadata. */ }
      stepTimes.set(row.idx, times);
      steps.push({
        idx: row.idx,
        stepType: hasStepType ? row.step_type : null,
        status: hasStatus ? row.status : null,
        createdAtMs: finite(times.createdMs),
        completedAtMs: finite(times.completedMs) ?? finite(times.finishedMs)
      });
      if (hasStepType && row.step_type === 23 && metaFields && !coveredSteps.has(row.idx)) {
        const usage9 = metaFields.has(9) ? nested(metaFields, 9) : null;
        const hasUsage9 = Boolean(
          usage9 && usage9.size &&
          (first(usage9, 2, 0) > 0 || first(usage9, 3, 0) > 0 || first(usage9, 5, 0) > 0)
        );
        const usage = hasUsage9 ? usage9 : nested(nested(metaFields, 28), 2);
        if (usage && usage.size) {
          const modelEnum = first(usage, 1, 0) || null;
          const input = first(usage, 2, 0);
          const output = first(usage, 3, 0);
          const cacheRead = first(usage, 5, 0);
          const thinking = first(usage, 9, 0);
          const requestId = string(usage, 7) || string(usage, 11) || string(metaFields, 35) || '';
          if ((input > 0 || output > 0 || cacheRead > 0) && (!requestId || !coveredRequestIds.has(requestId))) {
            if (requestId) coveredRequestIds.add(requestId);
            const model = resolvePrecedingModel(row.idx, modelEnum) || null;
            checkpointRequests.push({
              stepIndex: row.idx,
              model,
              modelEnum,
              role: 'compaction',
              usage: { input, output, cacheRead, thinking },
              startedAtMs: finite(times.createdMs) ?? finite(times.startedMs),
              finishedAtMs: finite(times.completedMs) ?? finite(times.finishedMs),
              requestId,
            });
          }
        }
      }
    }
    let workspace = null;
    try {
      const metaRow = db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get();
      if (metaRow?.data) workspace = decodeWorkspaceMetadata(metaRow.data)?.path ?? null;
    } catch { /* Older or minimal conversation DBs may omit trajectory_metadata_blob. */ }
    const value = {
      generations: decoded.map(g => toGeneration(g, stepTimes, knownExecutionEnum)),
      checkpointRequests,
      steps,
      workspace,
    };
    if (stamp !== null && useCache) {
      cache.delete(path);
      if (cache.size >= DATABASE_CACHE_LIMIT) cache.delete(cache.keys().next().value);
      cache.set(path, { stamp, value });
    }
    return value;
  } catch { return null; }
  finally { db?.close(); }
}

const workspaceCache = new Map(); // db path -> { stamp, value }
const WORKSPACE_CACHE_LIMIT = 2048;

/** Workspace path of one conversation, reading only trajectory_metadata_blob (cheap, cached by file stamp). */
export function readWorkspace(appDataDir, id) {
  if (typeof id !== 'string' || !ID_PATTERN.test(id)) return null;
  const path = join(appDataDir, 'conversations', `${id}.db`);
  if (!DatabaseSync || !existsSync(path)) return null;
  const stamp = `${fileStamp(path)}|${fileStamp(`${path}-wal`)}`;
  const hit = workspaceCache.get(path);
  if (hit && hit.stamp === stamp) return hit.value;
  let db;
  let value = null;
  try {
    db = new DatabaseSync(path, { readOnly: true });
    db.exec('PRAGMA query_only=1; PRAGMA busy_timeout=1000;');
    const metaRow = db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get();
    if (metaRow?.data) value = decodeWorkspaceMetadata(metaRow.data)?.path ?? null;
  } catch { value = null; }
  finally { try { db?.close(); } catch { /* ignore */ } }
  if (workspaceCache.size >= WORKSPACE_CACHE_LIMIT) workspaceCache.delete(workspaceCache.keys().next().value);
  workspaceCache.set(path, { stamp, value });
  return value;
}

/** Distinct workspace paths across all conversation DBs (capped). */
export function listWorkspaces(appDataDir, { max = 2000 } = {}) {
  let names = [];
  try { names = readdirSync(join(appDataDir, 'conversations')); } catch { return []; }
  const out = new Set();
  let seen = 0;
  for (const name of names) {
    if (!name.endsWith('.db')) continue;
    if (++seen > max) break;
    const ws = readWorkspace(appDataDir, name.slice(0, -3));
    if (ws) out.add(ws);
  }
  return [...out];
}

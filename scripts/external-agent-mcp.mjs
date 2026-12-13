import { createFrameReader } from '../lib/mcp-stdio.mjs';
export { MAX_FRAME_BYTES, createFrameReader } from '../lib/mcp-stdio.mjs';
// Zero-dependency MCP stdio server for Agy Lite External Subagents (Mode 2)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agyPaths } from '../lib/paths.mjs';
import { createSettingsStore } from '../lib/settings.mjs';
import { createAiProvidersStore } from '../lib/ai-providers-store.mjs';
import { createExternalRunner, EXTERNAL_PERMISSIONS, isForeignUncPath } from '../lib/external-runner.mjs';
import { EXTERNAL_THINKING_LEVELS } from '../lib/model-meta.mjs';
import { createApprovalBroker } from '../lib/approval.mjs';
import { confirmNative } from '../lib/confirm.mjs';
import { createApprovalsStore } from '../lib/approvals-store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8')).version || '0.1.0'; }
  catch { return '0.1.0'; }
}

const MCP_THINKING_LEVELS = EXTERNAL_THINKING_LEVELS.filter(Boolean);
const MCP_PERMISSIONS = EXTERNAL_PERMISSIONS.filter(Boolean);

export const TOOLS = [
  {
    name: 'external_list_workers',
    description: 'Inspect configured external API providers/models, default target, permission ceiling, and active/recent external worker sessions.',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'external_ask',
    description: 'Send a fast single-turn question or second-opinion request to a configured external API model (<providerId>::<model> or default target). Pass filePaths for zero-copy local file attachment.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Prompt or question to send.' },
        filePaths: { type: 'array', items: { type: 'string' }, description: 'Optional 1..12 absolute file paths (supports #Lstart-Lend) read directly from disk (zero-copy).' },
        target: { type: 'string', description: 'Optional <providerId>::<model>. Defaults to externalDefaultModel.' },
        systemPrompt: { type: 'string', description: 'Optional system instruction.' },
        thinkingLevel: { type: 'string', enum: [...MCP_THINKING_LEVELS], description: 'Optional thinking/reasoning level override.' },
        timeoutMs: { type: 'integer', description: 'Optional timeout in milliseconds.' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'external_worker_run',
    description: 'Delegate a local-codebase task to an external API model subagent with composite workspace tools. Runs asynchronously in the background: launch once (omit waitMs) and end your turn so the user can keep chatting; Antigravity notifies you with the compact final report on completion.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Task instructions (required unless waitOnly is true).' },
        filePaths: { type: 'array', items: { type: 'string' }, description: 'Optional 1..12 absolute file paths (supports #Lstart-Lend) attached zero-copy.' },
        target: { type: 'string', description: 'Optional <providerId>::<model>. Defaults to externalDefaultModel.' },
        sessionId: { type: 'string', description: 'Existing sessionId to resume or inspect.' },
        conversationId: { type: 'string', description: 'Optional Antigravity conversationId that owns this worker.' },
        cwd: { type: 'string', description: 'Absolute workspace directory path.' },
        role: { type: 'string', description: 'Short role label.' },
        permission: { type: 'string', enum: [...MCP_PERMISSIONS], description: 'Requested permission tier (clamped to user ceiling).' },
        thinkingLevel: { type: 'string', enum: [...MCP_THINKING_LEVELS], description: 'Optional thinking/reasoning level override.' },
        maxSteps: { type: 'integer', description: 'Max tool iterations (1..40, default 16).' },
        timeoutMs: { type: 'integer', description: 'Total execution timeout in ms.' },
        waitMs: { type: 'integer', description: 'Optional max ms to wait (omit to await completion in background; 0 for immediate return).' },
        waitOnly: { type: 'boolean', description: 'When true, check status of an already running sessionId.' },
      },
      additionalProperties: false,
    },
  },
];

const SESSION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const optStr = (v, max) => v === undefined || v === null || (typeof v === 'string' && v.length <= max);
const optInt = (v) => v === undefined || v === null || Number.isFinite(v);
function validFilePaths(v) {
  if (v === undefined || v === null) return true;
  if (!Array.isArray(v) || v.length > 12) return false;
  for (const item of v) {
    if (typeof item !== 'string' || !item.trim() || item.length > 1024) return false;
    const basePath = item.replace(/#L\d+(?:-L?\d+)?$/i, '').trim();
    if (!basePath || !path.isAbsolute(basePath)) return false;
  }
  return true;
}

/** Same limits as the page RPC (M5). Returns an error string, or '' when the arguments are fine. */
export function validateToolArgs(name, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'arguments must be an object';
  if (name === 'external_ask') {
    if (typeof args.prompt !== 'string' || !args.prompt.trim() || args.prompt.length > 64000) return 'prompt must be 1..64000 chars';
    if (!optStr(args.target, 240) || !optStr(args.systemPrompt, 16000) || !optInt(args.timeoutMs)) return 'invalid target/systemPrompt/timeoutMs';
    if (args.thinkingLevel !== undefined && args.thinkingLevel !== null && (typeof args.thinkingLevel !== 'string' || !EXTERNAL_THINKING_LEVELS.includes(args.thinkingLevel))) return 'invalid thinkingLevel';
    if (!validFilePaths(args.filePaths)) return 'invalid filePaths';
    return '';
  }
  if (name === 'external_worker_run') {
    if (!args.waitOnly && (typeof args.prompt !== 'string' || !args.prompt.trim() || args.prompt.length > 64000)) return 'prompt must be 1..64000 chars';
    if (args.sessionId !== undefined && args.sessionId !== null && args.sessionId !== '' && (typeof args.sessionId !== 'string' || !SESSION_ID_RE.test(args.sessionId))) return 'invalid sessionId';
    if (args.conversationId !== undefined && args.conversationId !== null && args.conversationId !== '' && (typeof args.conversationId !== 'string' || !SESSION_ID_RE.test(args.conversationId))) return 'invalid conversationId';
    if (args.waitOnly && !SESSION_ID_RE.test(String(args.sessionId || ''))) return 'waitOnly needs sessionId';
    if (!optStr(args.target, 240) || !optStr(args.role, 80) || !optStr(args.permission, 32)) return 'invalid target/role/permission';
    if (args.thinkingLevel !== undefined && args.thinkingLevel !== null && (typeof args.thinkingLevel !== 'string' || !EXTERNAL_THINKING_LEVELS.includes(args.thinkingLevel))) return 'invalid thinkingLevel';
    if (!optStr(args.cwd, 1024) || (typeof args.cwd === 'string' && args.cwd && !path.isAbsolute(args.cwd))) return 'cwd must be an absolute path';
    if (typeof args.cwd === 'string' && args.cwd && isForeignUncPath(args.cwd)) return 'cwd must be a local absolute path';
    if (!optInt(args.maxSteps) || !optInt(args.timeoutMs) || !optInt(args.waitMs)) return 'invalid numeric argument';
    if (args.waitOnly !== undefined && typeof args.waitOnly !== 'boolean') return 'waitOnly must be boolean';
    if (!validFilePaths(args.filePaths)) return 'invalid filePaths';
    return '';
  }
  return '';
}

function capMcpText(v, max) {
  const s = typeof v === 'string' ? v : String(v ?? '');
  return s.length > max ? `${s.slice(0, max)}\n...[truncated ${s.length - max} chars]` : s;
}

export function formatMcpWorkerSummary(s) {
  return {
    sessionId: s.sessionId,
    conversationId: s.conversationId || '',
    target: s.target,
    providerName: s.providerName,
    model: s.model,
    role: s.role || '',
    cwd: s.cwd || '',
    status: s.status,
    stepsCount: Array.isArray(s.steps) ? s.steps.length : 0,
    touchedFilesCount: Array.isArray(s.touchedFiles) ? s.touchedFiles.length : 0,
    usage: s.usage || { input: 0, output: 0, total: 0 },
    lastInputTokens: s.lastInputTokens || 0,
    lastCacheReadTokens: s.lastCacheReadTokens || 0,
    avgTps: Number.isFinite(s.avgTps) ? s.avgTps : null,
    updatedAt: s.updatedAt,
    durationMs: s.durationMs || 0,
    ...(s.text ? { preview: String(s.text).replace(/\s+/g, ' ').trim().slice(0, 200) } : {}),
    ...(s.error ? { error: String(s.error).slice(0, 200) } : {}),
  };
}

export function formatMcpWorkerResult(res) {
  if (!res || !res.ok) return res;
  const steps = Array.isArray(res.steps) ? res.steps : [];
  const touched = Array.isArray(res.touchedFiles) ? res.touchedFiles : [];
  const stillRunning = Boolean(res.stillRunning || res.status === 'running');
  return {
    ok: true,
    sessionId: res.sessionId,
    conversationId: res.conversationId || '',
    target: res.target,
    providerName: res.providerName,
    model: res.model,
    role: res.role || '',
    cwd: res.cwd || '',
    status: res.status,
    stillRunning,
    text: capMcpText(res.text || '', stillRunning ? 1200 : 12_000),
    ...(res.error ? { error: res.error } : {}),
    stepsCount: steps.length,
    recentSteps: steps.slice(-8).map((st) => `${st.ok ? '✓' : '✗'} ${st.tool}${st.summary ? `: ${st.summary}` : ''}`),
    touchedFiles: touched.slice(0, 50),
    ...(touched.length > 50 ? { touchedFilesTotal: touched.length } : {}),
    usage: res.usage || { input: 0, output: 0, total: 0 },
    lastInputTokens: res.lastInputTokens || 0,
    lastCacheReadTokens: res.lastCacheReadTokens || 0,
    latestTps: Number.isFinite(res.latestTps) ? res.latestTps : null,
    avgTps: Number.isFinite(res.avgTps) ? res.avgTps : null,
    durationMs: res.durationMs || 0,
  };
}

function toolResult(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

export function createMcpHandler({ runner, providersStore, settingsStore, version = readVersion() }) {
  async function handleCallTool(name, args = {}) {
    const s = settingsStore.get();
    const enabled = s.enabled !== false && s.externalModels !== false && s.externalSubagents !== false;

    if (name === 'external_list_workers') {
      const sessions = runner.listSessions().map(formatMcpWorkerSummary);
      const providers = providersStore.list().map((p) => ({
        id: p.id,
        name: p.name,
        protocol: p.protocol,
        baseUrl: p.baseUrl,
        models: p.models,
        enabled: p.enabled,
      }));
      return toolResult({
        ok: true,
        enabled,
        mode: s.externalMode,
        defaultTarget: s.externalDefaultModel || '',
        permissionCeiling: s.externalPermission || 'ask',
        providers,
        activeWorkers: sessions.filter((w) => w.status === 'running'),
        recentWorkers: sessions.filter((w) => w.status !== 'running').slice(0, 8),
      });
    }

    if (!enabled) {
      return toolResult({
        ok: false,
        code: 'disabled',
        error: 'External subagents are disabled in Agy Lite settings.',
      });
    }

    const invalid = validateToolArgs(name, args);
    if (invalid) return toolResult({ ok: false, code: 'invalid-arguments', error: invalid });

    if (name === 'external_ask') {
      const { prompt, filePaths, target, systemPrompt, thinkingLevel, timeoutMs } = args;
      const res = await runner.ask({ prompt, filePaths, target, systemPrompt, thinkingLevel, timeoutMs });
      if (!res?.ok) return toolResult(res);
      const { reasoning: _omitReasoning, ...slimAsk } = res;
      slimAsk.text = capMcpText(slimAsk.text || '', 24_000);
      return toolResult(slimAsk);
    }

    if (name === 'external_worker_run') {
      const { prompt, filePaths, target, sessionId, cwd, conversationId, role, permission, thinkingLevel, maxSteps, timeoutMs, waitMs, waitOnly } = args;
      const explicitWait = waitMs !== undefined && waitMs !== null;
      const waitUntilDone = !explicitWait && !waitOnly;
      const effWaitMs = explicitWait ? waitMs : 0;
      const res = await runner.runSession({ prompt, filePaths, target, sessionId, cwd, conversationId, role, permission, thinkingLevel, maxSteps, timeoutMs, waitMs: effWaitMs, waitUntilDone, waitOnly });
      return toolResult(formatMcpWorkerResult(res));
    }

    return toolResult({ ok: false, code: 'unknown-tool', error: `Unknown tool: ${name}` });
  }

  return async function handleMessage(msg) {
    if (!msg || typeof msg !== 'object') return null;
    const { id, method, params } = msg;
    if (method === 'notifications/initialized' || method === 'notifications/cancelled') return null;

    try {
      if (method === 'initialize') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: params?.protocolVersion || '2024-11-05',
            capabilities: { tools: {} },
            serverInfo: { name: 'agy-lite-external', version },
          },
        };
      }
      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }
      if (method === 'tools/list') {
        return { jsonrpc: '2.0', id, result: { tools: TOOLS } };
      }
      if (method === 'tools/call') {
        const result = await handleCallTool(params?.name, params?.arguments ?? {});
        return { jsonrpc: '2.0', id, result };
      }
      if (id === undefined) return null;
      return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } };
    } catch (err) {
      if (id === undefined) return null;
      return { jsonrpc: '2.0', id, error: { code: -32603, message: String(err?.message ?? err) } };
    }
  };
}

function startStdioServer() {
  const dataDir = (process.env.AGY_LITE_DATA_DIR || process.env.PLUGIN_DATA || '').trim() || agyPaths().dataDir;
  const settingsStore = createSettingsStore(dataDir);
  const providersStore = createAiProvidersStore(dataDir);
  const approvalsStore = createApprovalsStore(dataDir);
  // MCP runs in its own stdio process and cannot render the in-app card, so it uses the
  // native Windows fallback via the shared anti-spam broker and reads shared approvals.json.
  const approval = createApprovalBroker({ showInApp: null, nativeConfirm: confirmNative });
  const runner = createExternalRunner({ dataDir, providersStore, settingsStore, approval, approvalsStore });
  const handle = createMcpHandler({ runner, providersStore, settingsStore });

  let useContentLength = false;

  const writeMsg = (obj) => {
    const json = JSON.stringify(obj);
    if (useContentLength) {
      const len = Buffer.byteLength(json, 'utf8');
      process.stdout.write(`Content-Length: ${len}\r\n\r\n${json}`);
    } else {
      process.stdout.write(`${json}\n`);
    }
  };

  const dispatch = (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    Promise.resolve()
      .then(() => handle(msg))
      .then((reply) => { if (reply) writeMsg(reply); })
      .catch((e) => { try { process.stderr.write(`[agy-lite-mcp] ${e?.message || e}\n`); } catch { /* ignore */ } });
  };

  const reader = createFrameReader(dispatch, { onContentLength: () => { useContentLength = true; } });
  process.stdin.on('data', reader);
  process.stdout.on('error', () => { /* EPIPE: client went away */ });
  process.on('uncaughtException', (e) => { try { process.stderr.write(`[agy-lite-mcp] ${e?.stack || e}\n`); } catch { /* ignore */ } });
  process.on('unhandledRejection', (e) => { try { process.stderr.write(`[agy-lite-mcp] ${e?.stack || e}\n`); } catch { /* ignore */ } });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startStdioServer();
}

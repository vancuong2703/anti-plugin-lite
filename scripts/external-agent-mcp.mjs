// Zero-dependency MCP stdio server for Agy Lite External Subagents (Mode 2)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agyPaths } from '../lib/paths.mjs';
import { createSettingsStore } from '../lib/settings.mjs';
import { createAiProvidersStore } from '../lib/ai-providers-store.mjs';
import { createExternalRunner, EXTERNAL_PERMISSIONS } from '../lib/external-runner.mjs';
import { createApprovalBroker } from '../lib/approval.mjs';
import { confirmNative } from '../lib/confirm.mjs';
import { createApprovalsStore } from '../lib/approvals-store.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8')).version || '0.1.0'; }
  catch { return '0.1.0'; }
}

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
    description: 'Send a fast single-turn question or second-opinion request to a configured external API model (<providerId>::<model> or default target).',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Prompt or question to send.' },
        target: { type: 'string', description: 'Optional <providerId>::<model>. Defaults to externalDefaultModel.' },
        systemPrompt: { type: 'string', description: 'Optional system instruction.' },
        timeoutMs: { type: 'integer', description: 'Optional timeout in milliseconds.' },
      },
      required: ['prompt'],
      additionalProperties: false,
    },
  },
  {
    name: 'external_worker_run',
    description: 'Delegate a local-codebase task to an external API model subagent with workspace tools. Pass cwd on launch/follow-up; use waitMs: 0 for parallel launches and waitOnly: true with sessionId to collect background results.',
    inputSchema: {
      type: 'object',
      properties: {
        prompt: { type: 'string', description: 'Task instructions (required unless waitOnly is true).' },
        target: { type: 'string', description: 'Optional <providerId>::<model>. Defaults to externalDefaultModel.' },
        sessionId: { type: 'string', description: 'Existing sessionId to resume or await.' },
        cwd: { type: 'string', description: 'Absolute workspace directory path.' },
        role: { type: 'string', description: 'Short role label.' },
        permission: { type: 'string', enum: [...EXTERNAL_PERMISSIONS], description: 'Requested permission tier (clamped to user ceiling).' },
        maxSteps: { type: 'integer', description: 'Max tool iterations (1..40, default 16).' },
        timeoutMs: { type: 'integer', description: 'Total execution timeout in ms.' },
        waitMs: { type: 'integer', description: 'Max ms to wait in this MCP call (0 for async, max 150000).' },
        waitOnly: { type: 'boolean', description: 'When true, await/check an already running sessionId.' },
      },
      additionalProperties: false,
    },
  },
];

const SESSION_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const optStr = (v, max) => v === undefined || v === null || (typeof v === 'string' && v.length <= max);
const optInt = (v) => v === undefined || v === null || Number.isFinite(v);

/** Same limits as the page RPC (M5). Returns an error string, or '' when the arguments are fine. */
export function validateToolArgs(name, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'arguments must be an object';
  if (name === 'external_ask') {
    if (typeof args.prompt !== 'string' || !args.prompt.trim() || args.prompt.length > 64000) return 'prompt must be 1..64000 chars';
    if (!optStr(args.target, 240) || !optStr(args.systemPrompt, 16000) || !optInt(args.timeoutMs)) return 'invalid target/systemPrompt/timeoutMs';
    return '';
  }
  if (name === 'external_worker_run') {
    if (!args.waitOnly && (typeof args.prompt !== 'string' || !args.prompt.trim() || args.prompt.length > 64000)) return 'prompt must be 1..64000 chars';
    if (args.sessionId !== undefined && args.sessionId !== null && args.sessionId !== '' && (typeof args.sessionId !== 'string' || !SESSION_ID_RE.test(args.sessionId))) return 'invalid sessionId';
    if (args.waitOnly && !SESSION_ID_RE.test(String(args.sessionId || ''))) return 'waitOnly needs sessionId';
    if (!optStr(args.target, 240) || !optStr(args.role, 80) || !optStr(args.permission, 32)) return 'invalid target/role/permission';
    if (!optStr(args.cwd, 1024) || (typeof args.cwd === 'string' && args.cwd && !path.isAbsolute(args.cwd))) return 'cwd must be an absolute path';
    if (!optInt(args.maxSteps) || !optInt(args.timeoutMs) || !optInt(args.waitMs)) return 'invalid numeric argument';
    if (args.waitOnly !== undefined && typeof args.waitOnly !== 'boolean') return 'waitOnly must be boolean';
    return '';
  }
  return '';
}

function toolResult(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

export function createMcpHandler({ runner, providersStore, settingsStore, version = readVersion() }) {
  async function handleCallTool(name, args = {}) {
    const s = settingsStore.get();
    const enabled = s.enabled !== false && s.externalModels !== false && s.externalSubagents !== false;

    if (name === 'external_list_workers') {
      const sessions = runner.listSessions().map(({ messages, ...rest }) => rest);
      return toolResult({
        ok: true,
        enabled,
        mode: s.externalMode,
        defaultTarget: s.externalDefaultModel || '',
        permissionCeiling: s.externalPermission || 'ask',
        providers: providersStore.list(),
        activeWorkers: sessions.filter((w) => w.status === 'running'),
        recentWorkers: sessions.filter((w) => w.status !== 'running').slice(0, 10),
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
      const { prompt, target, systemPrompt, timeoutMs } = args;
      const res = await runner.ask({ prompt, target, systemPrompt, timeoutMs });
      return toolResult(res);
    }

    if (name === 'external_worker_run') {
      const { prompt, target, sessionId, cwd, role, permission, maxSteps, timeoutMs, waitMs, waitOnly } = args;
      const res = await runner.runSession({ prompt, target, sessionId, cwd, role, permission, maxSteps, timeoutMs, waitMs, waitOnly });
      return toolResult(res);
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

export const MAX_FRAME_BYTES = 1024 * 1024;

/**
 * Stdio framing (Content-Length or newline-delimited JSON). Only the header slice is decoded per
 * message, and the buffer is capped: an oversized message is dropped (M5).
 */
export function createFrameReader(onMessage, { maxBytes = MAX_FRAME_BYTES, onContentLength = () => {} } = {}) {
  let buf = Buffer.alloc(0);
  let skip = 0; // bytes of an oversized Content-Length body still to discard
  return function onData(chunk) {
    buf = buf.length ? Buffer.concat([buf, chunk]) : Buffer.from(chunk);
    for (;;) {
      if (skip) {
        const n = Math.min(skip, buf.length);
        skip -= n;
        buf = buf.subarray(n);
        if (skip) return;
      }
      if (!buf.length) return;
      const head = buf.subarray(0, Math.min(buf.length, 64)).toString('latin1');
      const clMatch = /^Content-Length:\s*(\d{1,10})\r?\n\r?\n/i.exec(head);
      if (clMatch) {
        onContentLength();
        const headerLen = clMatch[0].length;
        const bodyLen = Number(clMatch[1]);
        if (bodyLen > maxBytes) {
          buf = buf.subarray(headerLen);
          skip = bodyLen;
          continue;
        }
        if (buf.length < headerLen + bodyLen) return;
        const body = buf.subarray(headerLen, headerLen + bodyLen).toString('utf8');
        buf = buf.subarray(headerLen + bodyLen);
        onMessage(body);
        continue;
      }
      const lower = head.toLowerCase();
      const headerPrefix = lower.startsWith('content-length') || 'content-length'.startsWith(lower);
      if (headerPrefix && buf.length < 64) return; // header still arriving
      const nl = buf.indexOf(0x0a);
      if (nl === -1) {
        if (buf.length > maxBytes) buf = Buffer.alloc(0);
        return;
      }
      const line = nl > maxBytes ? '' : buf.subarray(0, nl).toString('utf8').trim();
      buf = buf.subarray(nl + 1);
      if (line) onMessage(line);
    }
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startStdioServer();
}

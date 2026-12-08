// Zero-dependency MCP stdio server for Agy Lite External Subagents (Mode 2)
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agyPaths } from '../lib/paths.mjs';
import { createSettingsStore } from '../lib/settings.mjs';
import { createAiProvidersStore } from '../lib/ai-providers-store.mjs';
import { createExternalRunner, EXTERNAL_PERMISSIONS } from '../lib/external-runner.mjs';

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

function toolResult(payload) {
  return { content: [{ type: 'text', text: JSON.stringify(payload) }] };
}

export function createMcpHandler({ runner, providersStore, settingsStore, version = readVersion() }) {
  async function handleCallTool(name, args = {}) {
    const s = settingsStore.get();
    const enabled = s.enabled !== false && s.externalModels !== false && s.externalSubagents !== false;

    if (name === 'external_list_workers') {
      const sessions = runner.listSessions();
      return toolResult({
        ok: true,
        enabled,
        mode: s.externalMode,
        defaultTarget: s.externalDefaultModel || '',
        permissionCeiling: s.externalPermission || 'workspace-write',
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

    if (name === 'external_ask') {
      const res = await runner.ask(args);
      return toolResult(res);
    }

    if (name === 'external_worker_run') {
      const res = await runner.runSession(args);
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
  const runner = createExternalRunner({ dataDir, providersStore, settingsStore });
  const handle = createMcpHandler({ runner, providersStore, settingsStore });

  let buf = Buffer.alloc(0);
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
    Promise.resolve(handle(msg)).then((reply) => {
      if (reply) writeMsg(reply);
    });
  };

  process.stdin.on('data', (chunk) => {
    buf = Buffer.concat([buf, chunk]);
    for (;;) {
      const str = buf.toString('utf8');
      const clMatch = str.match(/^Content-Length:\s*(\d+)\r?\n\r?\n/i);
      if (clMatch) {
        useContentLength = true;
        const headerLen = Buffer.byteLength(clMatch[0], 'utf8');
        const bodyLen = Number(clMatch[1]);
        if (buf.length < headerLen + bodyLen) break;
        const body = buf.subarray(headerLen, headerLen + bodyLen).toString('utf8');
        buf = buf.subarray(headerLen + bodyLen);
        dispatch(body);
        continue;
      }
      const nl = buf.indexOf(0x0a);
      if (nl === -1) break;
      const line = buf.subarray(0, nl).toString('utf8').trim();
      buf = buf.subarray(nl + 1);
      if (line) dispatch(line);
    }
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startStdioServer();
}

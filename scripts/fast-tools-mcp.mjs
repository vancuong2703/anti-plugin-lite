// MCP stdio server exposing 5 fast local workspace tools for Antigravity's main thread.
// Zero external dependencies; hot-reads Agy Lite settings on every tools/list and tools/call.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { agyPaths } from '../lib/paths.mjs';
import { createSettingsStore } from '../lib/settings.mjs';
import { createPathGuard } from '../lib/path-guard.mjs';
import { attachStdioTransport } from '../lib/mcp-stdio.mjs';
import {
  FAST_CAP_BYTES,
  quickOutline,
  readSlices,
  batchSearch,
  applyEdits,
  runChecks,
  defaultExec,
  defaultGitExec,
} from '../lib/workspace-tools.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function readVersion() {
  try { return JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8')).version || '0.1.0'; }
  catch { return '0.1.0'; }
}

const READ_TOOL_NAMES = new Set(['quick_outline', 'read_slices', 'batch_search']);

export const FAST_TOOLS = [
  {
    name: 'quick_outline',
    description: 'Extract compact symbol outlines across up to 40 files or globs (13+ languages, <=8.8 KB UTF-8). Use for large files (>800 lines) or multi-file orientation before targeted reads.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Absolute workspace directory path.' },
        paths: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: 40,
          description: '1..40 relative file paths or glob patterns inside cwd.',
        },
        maxFiles: { type: 'integer', minimum: 1, maximum: 40, description: 'Optional max files (default 40).' },
      },
      required: ['cwd', 'paths'],
    },
  },
  {
    name: 'read_slices',
    description: 'Read multiple targeted file line ranges in parallel in one tool call (<=8.8 KB UTF-8 total budget).',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Absolute workspace directory path.' },
        slices: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: 'Relative path inside cwd.' },
              startLine: { type: 'integer', minimum: 1 },
              endLine: { type: 'integer', minimum: 1 },
            },
            required: ['path'],
          },
          description: '1..20 targeted file slices to read in parallel.',
        },
      },
      required: ['cwd', 'slices'],
    },
  },
  {
    name: 'batch_search',
    description: 'Run up to 20 independent searches in one parallel local call (types: text, regex, symbol, related, glob, fuzzy, git; <=8.8 KB UTF-8 total budget).',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Absolute workspace directory path.' },
        queries: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['text', 'regex', 'symbol', 'related', 'glob', 'fuzzy', 'git'] },
              query: { type: 'string' },
              path: { type: 'string' },
              glob: { type: 'string' },
              subcommand: { type: 'string' },
              args: { type: 'array', items: { type: 'string' } },
            },
          },
          description: '1..20 search queries to execute concurrently.',
        },
      },
      required: ['cwd', 'queries'],
    },
  },
  {
    name: 'apply_edits',
    description: 'Stage and apply multi-file edits with exact match + unique conservative fuzzy fallback, conflict detection, atomic per-file write + rollback, and optional verify command.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Absolute workspace directory path.' },
        files: {
          type: 'array',
          minItems: 1,
          maxItems: 20,
          items: {
            type: 'object',
            properties: {
              path: { type: 'string' },
              edits: {
                type: 'array',
                minItems: 1,
                items: {
                  type: 'object',
                  properties: {
                    oldText: { type: 'string' },
                    newText: { type: 'string' },
                    target: { type: 'string' },
                    replacement: { type: 'string' },
                    replaceAll: { type: 'boolean' },
                    fuzzy: { type: 'boolean' },
                  },
                },
              },
            },
            required: ['path', 'edits'],
          },
        },
        verify: { type: 'string', description: 'Optional shell verification command (requires fastToolsExec enabled).' },
      },
      required: ['cwd', 'files'],
    },
  },
  {
    name: 'run_checks',
    description: 'Run up to 6 build/test/lint commands concurrently with compact output (<=8.8 KB UTF-8) and automatic ±2-line error hydration.',
    inputSchema: {
      type: 'object',
      properties: {
        cwd: { type: 'string', description: 'Absolute workspace directory path.' },
        commands: {
          type: 'array',
          minItems: 1,
          maxItems: 6,
          items: {
            oneOf: [
              { type: 'string' },
              {
                type: 'object',
                properties: {
                  command: { type: 'string' },
                  label: { type: 'string' },
                  timeoutMs: { type: 'integer', minimum: 1000, maximum: 300000 },
                },
                required: ['command'],
              },
            ],
          },
        },
        timeoutMs: { type: 'integer', minimum: 1000, maximum: 300000 },
      },
      required: ['cwd', 'commands'],
    },
  },
];

function toolError(text) {
  return { isError: true, content: [{ type: 'text', text: String(text) }] };
}

function toolOk(text) {
  return { content: [{ type: 'text', text: String(text) }] };
}

function visibleToolsForSettings(settings) {
  if (!settings || settings.enabled === false || settings.fastTools !== true) return [];
  return FAST_TOOLS.filter((t) => {
    if (READ_TOOL_NAMES.has(t.name)) return true;
    if (t.name === 'apply_edits') return settings.fastToolsWrite === true;
    if (t.name === 'run_checks') return settings.fastToolsExec === true;
    return false;
  });
}

export function createFastMcpHandler({
  settingsStore,
  guard = createPathGuard(),
  execFn = defaultExec,
  gitExecFn = defaultGitExec,
  version = readVersion(),
} = {}) {
  async function handleCallTool(name, args = {}) {
    const settings = settingsStore?.get?.() ?? {};
    if (settings.enabled === false || settings.fastTools !== true) {
      return toolError('Công cụ tăng tốc luồng chính (fastTools) đang tắt trong Agy Lite Settings.');
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return toolError('Tham số công cụ không hợp lệ (cần object).');
    }
    const cwd = typeof args.cwd === 'string' ? args.cwd.trim() : '';
    if (!cwd || cwd.length > 1024) {
      return toolError('Thiếu đường dẫn thư mục làm việc hợp lệ (cwd).');
    }

    try {
      if (name === 'quick_outline') {
        const out = await quickOutline({
          cwd,
          paths: args.paths,
          maxFiles: args.maxFiles,
          maxBytes: FAST_CAP_BYTES,
          guard,
        });
        return toolOk(out);
      }
      if (name === 'read_slices') {
        const out = await readSlices({
          cwd,
          slices: args.slices,
          maxBytes: FAST_CAP_BYTES,
          guard,
        });
        return toolOk(out);
      }
      if (name === 'batch_search') {
        const out = await batchSearch({
          cwd,
          queries: args.queries,
          maxBytes: FAST_CAP_BYTES,
          guard,
          gitExecFn,
        });
        return toolOk(out);
      }
      if (name === 'apply_edits') {
        if (settings.fastToolsWrite !== true) {
          return toolError('Công cụ apply_edits đang tắt trong Agy Lite Settings (bật fastToolsWrite để sử dụng).');
        }
        const verifyCmd = typeof args.verify === 'string' ? args.verify.trim() : '';
        if (verifyCmd && settings.fastToolsExec !== true) {
          return toolError('Tùy chọn apply_edits.verify đang tắt trong Agy Lite Settings (bật fastToolsExec để sử dụng).');
        }
        const out = await applyEdits({
          cwd,
          files: args.files,
          verify: verifyCmd,
          allowExec: settings.fastToolsExec === true,
          maxBytes: FAST_CAP_BYTES,
          guard,
          execFn,
        });
        return toolOk(out);
      }
      if (name === 'run_checks') {
        if (settings.fastToolsExec !== true) {
          return toolError('Công cụ run_checks đang tắt trong Agy Lite Settings (bật fastToolsExec để sử dụng).');
        }
        const out = await runChecks({
          cwd,
          commands: args.commands,
          timeoutMs: args.timeoutMs,
          maxBytes: FAST_CAP_BYTES,
          guard,
          execFn,
        });
        return toolOk(out);
      }
      return toolError(`Không hỗ trợ công cụ: ${name}`);
    } catch (err) {
      return toolError(err?.message || String(err));
    }
  }

  return async function handle(msg) {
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
            serverInfo: { name: 'agy-lite-fast', version },
          },
        };
      }
      if (method === 'ping') {
        return { jsonrpc: '2.0', id, result: {} };
      }
      if (method === 'tools/list') {
        const settings = settingsStore?.get?.() ?? {};
        return { jsonrpc: '2.0', id, result: { tools: visibleToolsForSettings(settings) } };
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
  const guard = createPathGuard({ dataDir });
  const handle = createFastMcpHandler({ settingsStore, guard });
  attachStdioTransport(handle, { tag: 'agy-lite-fast-mcp' });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startStdioServer();
}

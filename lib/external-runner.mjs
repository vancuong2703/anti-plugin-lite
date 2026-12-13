import { isForeignUncPath, sliceUtf8Bytes, resolveInsideCwd, compileGlob, globMatch, walkWorkspace, resolveRgPath, isSafeRegexPattern, formatFileReadSlice, outlineFileText, foldCommandOutput, parseFilePathSpec, loadAttachedFiles, buildWorkspaceSnapshot, searchSpillContent, isProtectedWritePath, killTree, runSpawnedProcess, defaultExec, defaultGitExec } from './workspace-tools.mjs';
export { isForeignUncPath, sliceUtf8Bytes, resolveInsideCwd, compileGlob, globMatch, walkWorkspace, resolveRgPath, isSafeRegexPattern, formatFileReadSlice, outlineFileText, foldCommandOutput, parseFilePathSpec, loadAttachedFiles, buildWorkspaceSnapshot, searchSpillContent, isProtectedWritePath, killTree, runSpawnedProcess, defaultExec, defaultGitExec } from './workspace-tools.mjs';
// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/external-agent.mjs (lightweight Direct-API agent runner)
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes, createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { chatCompletion, sanitizeErrorText } from './ai-provider.mjs';
import { createPathGuard, isInside, realpathLoose } from './path-guard.mjs';
import { EXTERNAL_PERMISSIONS, PERM_RANK } from './settings.mjs';
import { createApprovalsStore } from './approvals-store.mjs';
import { inferContextWindow } from './model-meta.mjs';

export { EXTERNAL_PERMISSIONS };

function buildWorkspaceCacheKey({ target, cwd, permission, scope = 'ws' }) {
  return 'agy_' + scope + '_' + createHash('sha256').update(`${target}\n${String(cwd || '').trim().toLowerCase()}\n${permission}`).digest('hex').slice(0, 20);
}

const UNSAFE_DETAIL_RE = /[\x00-\x08\x0b-\x1f\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const sanitizeDetail = (text, max = 500) => {
  const clean = String(text ?? '').replace(/\r\n?/g, '\n').replace(UNSAFE_DETAIL_RE, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};
const countLines = (text) => (text ? String(text).split(/\r?\n/).length : 0);

const MAX_SESSIONS = 32;
const MAX_RUNNING = 4;
const SESSION_RETENTION_MS = 7 * 24 * 3600 * 1000;
const SAVE_DEBOUNCE_MS = 1000;
const MAX_DISK_BYTES = 32 * 1024 * 1024;
const MAX_SAVE_BYTES = 24 * 1024 * 1024;
const MAX_READ_LINES = 800;
const MAX_READ_BYTES = 64 * 1024;
const MAX_TOOL_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;
const MAX_SEARCH_MATCHES = 80;
const MAX_QUERY_LENGTH = 200;
const MAX_GLOB_LENGTH = 200;
const MAX_WALK_ENTRIES = 20_000;
const MAX_WALK_DEPTH = 12;
const YIELD_EVERY = 256;
const MAX_CMD_OUTPUT = 256 * 1024;
const MAX_GIT_OUTPUT = 48 * 1024;
const MAX_HISTORY_MESSAGES = 80;
const MAX_HISTORY_CHARS = 256 * 1024;
const OLD_TOOL_OUTPUT_CHARS = 2 * 1024;
const MAX_STORED_STEPS = 200;
const MAX_POLL_MESSAGES = 40;
const MAX_POLL_CONTENT = 16 * 1024;
const DEFAULT_MAX_STEPS = 16;
const MAX_STEPS_LIMIT = 40;
const DEFAULT_WAIT_MS = 120_000;
const DEFAULT_TIMEOUT_MS = 1_800_000;
const MAX_WAIT_MS = DEFAULT_TIMEOUT_MS;
const INLINE_CMD_CAP = 8_800;
const INLINE_READ_CAP = 24_000;
const MAX_SPILL_BYTES = 2 * 1024 * 1024;
const MAX_SPILLS_PER_SESSION = 20;
const MAX_ATTACHED_FILES = 12;
const MAX_ATTACHED_FILE_BYTES = 24 * 1024;
const MAX_ATTACHED_TOTAL_BYTES = 96 * 1024;
const SNAPSHOT_MAX_CHARS = 1500;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.venv', '__pycache__']);
const SENSITIVE_ATTACH_RE = /^(?:\.env(?:\..+)?|\.netrc|\.npmrc|\.pypirc|id_rsa(?:\..+)?|id_ed25519(?:\..+)?|.*\.(?:pem|key|p12|pfx|jks)|ai-providers\.json|credentials(?:\..+)?|secrets?(?:\..+)?|tokens?(?:\..+)?)$/i;
const SENSITIVE_DIR_RE = /^(?:\.ssh|\.aws|\.azure|\.kube|\.docker|secrets?|credentials?)$/i;
export const READ_ONLY_TOOLS = new Set([
  'list_dir', 'glob_files', 'search_files', 'batch_search', 'read_file', 'read_files', 'outline_file', 'git_inspect', 'read_spill',
]);

export const RUNNER_LIMITS = Object.freeze({
  MAX_RUNNING, MAX_READ_LINES, MAX_READ_BYTES, MAX_TOOL_FILE_BYTES, MAX_WALK_ENTRIES, MAX_WALK_DEPTH, MAX_HISTORY_MESSAGES, MAX_HISTORY_CHARS, MAX_POLL_MESSAGES,
});

const yieldLoop = () => new Promise((r) => setImmediate(r));

export function clampPermission(requested, ceiling) {
  const ceil = EXTERNAL_PERMISSIONS.includes(ceiling) ? ceiling : 'read-only';
  const req = EXTERNAL_PERMISSIONS.includes(requested) ? requested : ceil;
  return PERM_RANK[req] <= PERM_RANK[ceil] ? req : ceil;
}

async function withFileLock(lockPath, fn, { timeoutMs = 3000, staleMs = 10000 } = {}) {
  await fs.promises.mkdir(path.dirname(lockPath), { recursive: true });
  const breakPath = `${lockPath}.break`;
  const checkStale = async () => {
    const st = await fs.promises.stat(lockPath);
    if (Date.now() - st.mtimeMs > staleMs) return true;
    const raw = await fs.promises.readFile(lockPath, 'utf8').catch(() => '');
    const pid = Number.parseInt(String(raw).split(':')[0], 10);
    return Number.isInteger(pid) && pid > 0 && !isPidAlive(pid);
  };
  const deadline = Date.now() + timeoutMs;
  while (true) {
    let handle = null;
    try {
      handle = await fs.promises.open(lockPath, 'wx');
      try {
        await handle.writeFile(`${process.pid}:${Date.now()}`, 'utf8');
      } finally {
        await handle.close().catch(() => {});
      }
      try {
        return await fn();
      } finally {
        await fs.promises.unlink(lockPath).catch(() => {});
      }
    } catch (err) {
      if (err?.code !== 'EEXIST') throw err;
      let isStale = false;
      try {
        isStale = await checkStale();
      } catch (stErr) {
        if (stErr?.code === 'ENOENT') continue;
      }
      if (isStale) {
        let breakHandle = null;
        try {
          breakHandle = await fs.promises.open(breakPath, 'wx');
          try {
            if (await checkStale().catch(() => false)) {
              await fs.promises.unlink(lockPath).catch(() => {});
            }
          } finally {
            await breakHandle.close().catch(() => {});
            await fs.promises.unlink(breakPath).catch(() => {});
          }
          continue;
        } catch (bErr) {
          if (bErr?.code === 'EEXIST') {
            const bSt = await fs.promises.stat(breakPath).catch(() => null);
            if (bSt && Date.now() - bSt.mtimeMs > staleMs) {
              await fs.promises.unlink(breakPath).catch(() => {});
            }
          }
        }
      }
      if (Date.now() >= deadline) throw new Error(`Lock timeout: ${lockPath}`);
      await new Promise((r) => setTimeout(r, 25));
    }
  }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code === 'EPERM';
  }
}

function toolDefinitions(permission, ceiling = permission) {
  const canWrite = permission !== 'read-only' && EXTERNAL_PERMISSIONS.includes(permission);
  const canExec = permission === 'workspace-exec' || (permission === 'ask' && ceiling !== 'workspace-write');
  const defs = [
    {
      name: 'list_dir',
      description: 'List files and subdirectories inside a directory in the workspace.',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: 'Relative path inside workspace (default ".")' } },
      },
    },
    {
      name: 'glob_files',
      description: 'Find files in workspace matching a glob pattern (e.g. "src/**/*.js").',
      parameters: {
        type: 'object',
        properties: { pattern: { type: 'string', description: 'Glob pattern' } },
        required: ['pattern'],
      },
    },
    {
      name: 'search_files',
      description: 'Search text or safe regex across workspace files or a single file (case-insensitive, max 200 chars).',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text or regex pattern to search for' },
          path: { type: 'string', description: 'Optional relative file or subdirectory' },
          regex: { type: 'boolean', description: 'Treat query as a case-insensitive regex (default false)' },
          contextLines: { type: 'integer', description: 'Context lines around each match (0..3, default 0)' },
          glob: { type: 'string', description: 'Optional glob path filter (e.g. "src/**/*.mjs")' },
        },
        required: ['query'],
      },
    },
    {
      name: 'read_file',
      description: 'Read a text file in the workspace (optional 1-based startLine and endLine).',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative file path' },
          startLine: { type: 'integer', description: '1-based start line' },
          endLine: { type: 'integer', description: '1-based end line (inclusive)' },
        },
        required: ['path'],
      },
    },
    {
      name: 'read_files',
      description: 'Batch-read 1 to 5 text files in the workspace in a single call.',
      parameters: {
        type: 'object',
        properties: {
          files: {
            type: 'array',
            description: 'Array of 1..5 file read entries',
            items: {
              type: 'object',
              properties: {
                path: { type: 'string', description: 'Relative file path' },
                startLine: { type: 'integer', description: '1-based start line' },
                endLine: { type: 'integer', description: '1-based end line (inclusive)' },
              },
              required: ['path'],
            },
          },
        },
        required: ['files'],
      },
    },
    {
      name: 'outline_file',
      description: 'Extract structural symbols (functions, classes, types, headings) and line numbers from a file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Relative file path' },
        },
        required: ['path'],
      },
    },
    {
      name: 'git_inspect',
      description: 'Run read-only git inspection (status, diff, log, blame) in the workspace.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['status', 'diff', 'log', 'blame'], description: 'Git inspection action' },
          path: { type: 'string', description: 'Optional relative path inside workspace (required for blame)' },
          ref: { type: 'string', description: 'Optional git ref/branch/commit' },
          maxLines: { type: 'integer', description: 'Maximum output lines (1..500, default 200)' },
        },
        required: ['action'],
      },
    },
    {
      name: 'batch_search',
      description: 'Run 1..10 concurrent text, regex, glob, or read-only git queries in a single call.',
      parameters: {
        type: 'object',
        properties: {
          queries: {
            type: 'array',
            description: 'Array of 1..10 search/glob/git queries',
            items: {
              type: 'object',
              properties: {
                kind: { type: 'string', enum: ['text', 'regex', 'glob', 'git'], description: 'Query type (default text)' },
                query: { type: 'string', description: 'Search text or regex (for text/regex)' },
                pattern: { type: 'string', description: 'Glob pattern (for glob)' },
                action: { type: 'string', enum: ['status', 'diff', 'log', 'blame'], description: 'Git action (for git)' },
                path: { type: 'string', description: 'Optional relative path' },
                glob: { type: 'string', description: 'Optional glob filter' },
                ref: { type: 'string', description: 'Optional git ref' },
                contextLines: { type: 'integer', description: 'Context lines 0..3' },
              },
            },
          },
        },
        required: ['queries'],
      },
    },
    {
      name: 'read_spill',
      description: 'Inspect or FTS5-search full output saved to a spillId when a command or search output was folded.',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'spillId from a folded tool output' },
          query: { type: 'string', description: 'Optional keyword/FTS5 search query' },
          startLine: { type: 'integer', description: 'Optional 1-based start line' },
          endLine: { type: 'integer', description: 'Optional 1-based end line' },
        },
        required: ['id'],
      },
    },
  ];
  if (canWrite) {
    defs.push(
      {
        name: 'edit_file',
        description: 'Replace exact text match(es) in an existing workspace file. Supports single target/replacement or edits[] batch.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative file path' },
            target: { type: 'string', description: 'Exact text to replace (for single edit)' },
            replacement: { type: 'string', description: 'Replacement text (for single edit)' },
            replaceAll: { type: 'boolean', description: 'Replace all occurrences instead of requiring unique match' },
            edits: {
              type: 'array',
              description: 'Optional list of 1..50 sequential edits',
              items: {
                type: 'object',
                properties: {
                  target: { type: 'string' },
                  replacement: { type: 'string' },
                  replaceAll: { type: 'boolean' },
                },
                required: ['target', 'replacement'],
              },
            },
          },
          required: ['path'],
        },
      },
      {
        name: 'apply_edits',
        description: 'Atomically validate and apply edits across 1..10 workspace files, optionally running a verify shell command in the same turn.',
        parameters: {
          type: 'object',
          properties: {
            files: {
              type: 'array',
              description: 'Array of 1..10 file edit specs',
              items: {
                type: 'object',
                properties: {
                  path: { type: 'string', description: 'Relative file path' },
                  edits: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        target: { type: 'string' },
                        replacement: { type: 'string' },
                        replaceAll: { type: 'boolean' },
                      },
                      required: ['target', 'replacement'],
                    },
                  },
                },
                required: ['path', 'edits'],
              },
            },
            verify: {
              type: 'object',
              description: 'Optional post-edit shell verification command (requires exec permission)',
              properties: {
                command: { type: 'string' },
                timeoutSec: { type: 'integer' },
              },
              required: ['command'],
            },
          },
          required: ['files'],
        },
      },
      {
        name: 'write_file',
        description: 'Create or overwrite a text file in the workspace.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative file path' },
            content: { type: 'string', description: 'Full UTF-8 file content' },
          },
          required: ['path', 'content'],
        },
      },
    );
  }
  if (canExec) {
    defs.push(
      {
        name: 'run_command',
        description: 'Run a shell command in the workspace directory.',
        parameters: {
          type: 'object',
          properties: {
            command: { type: 'string', description: 'Command string to execute' },
            timeoutSec: { type: 'integer', description: 'Timeout in seconds (1..120, default 30)' },
          },
          required: ['command'],
        },
      },
      {
        name: 'run_checks',
        description: 'Run 1..6 independent build, lint, test, or diagnostic commands concurrently with folded error-focused output.',
        parameters: {
          type: 'object',
          properties: {
            commands: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  label: { type: 'string', description: 'Optional short check label' },
                  command: { type: 'string', description: 'Command string to execute' },
                  timeoutSec: { type: 'integer', description: 'Timeout in seconds (1..120, default 45)' },
                },
                required: ['command'],
              },
            },
          },
          required: ['commands'],
        },
      },
    );
  }
  return defs;
}

function assertWritable(realPath) {
  if (isProtectedWritePath(realPath)) {
    const e = new Error(`PATH_PROTECTED: không được ghi vào thư mục/file cấu hình được bảo vệ (${path.basename(realPath)}).`);
    e.code = 'PATH_PROTECTED';
    throw e;
  }
  return realPath;
}

async function statFileForTool(full, label) {
  let st;
  try { st = await fs.promises.stat(full); } catch { throw new Error(`Không tìm thấy file: ${label}`); }
  if (!st.isFile()) throw new Error(`Không phải file: ${label}`);
  if (st.size > MAX_TOOL_FILE_BYTES) throw new Error(`File quá lớn (> ${MAX_TOOL_FILE_BYTES / 1024 / 1024} MB): ${label}`);
  return st;
}

function searchLinesInFile({ rel, text, matcher, contextLines, hits, state }) {
  const lines = text.split(/\r?\n/);
  const matchedIndices = [];
  for (let i = 0; i < lines.length; i++) {
    if (matcher(lines[i])) {
      matchedIndices.push(i);
      state.matches++;
      if (state.matches >= MAX_SEARCH_MATCHES) { state.stop = true; break; }
    }
  }
  if (!matchedIndices.length) return;
  if (contextLines <= 0) {
    for (const idx of matchedIndices) hits.push(`${rel}:${idx + 1}: ${lines[idx].trim().slice(0, 200)}`);
    return;
  }
  const matchedSet = new Set(matchedIndices);
  const ranges = [];
  for (const idx of matchedIndices) {
    const lo = Math.max(0, idx - contextLines);
    const hi = Math.min(lines.length - 1, idx + contextLines);
    const prev = ranges.at(-1);
    if (prev && lo <= prev[1] + 1) prev[1] = Math.max(prev[1], hi);
    else ranges.push([lo, hi]);
  }
  for (const [lo, hi] of ranges) {
    if (hits.length > 0) hits.push('--');
    for (let j = lo; j <= hi; j++) {
      const sep = matchedSet.has(j) ? ':' : '-';
      hits.push(`${rel}${sep}${j + 1}${sep} ${lines[j].trim().slice(0, 200)}`);
    }
  }
}

function searchWithRg({ rgPath, root, targetRel, query, isRegex, contextLines, globPattern, globTokens, signal }) {
  return new Promise((resolve) => {
    const args = [
      '--no-config',
      '--json',
      '--ignore-case',
      '--max-filesize', '512K',
      '--max-count', String(MAX_SEARCH_MATCHES),
    ];
    if (!isRegex) args.push('--fixed-strings');
    if (contextLines > 0) args.push('--context', String(contextLines));
    for (const skip of SKIP_DIRS) args.push('--glob', `!**/${skip}/**`);
    if (globPattern) {
      const g = globPattern.trim().replaceAll('\\', '/');
      const rgGlob = g.startsWith('/') || g.startsWith('**/') ? g : `/${g}`;
      args.push('--glob', rgGlob);
    }
    args.push('--', query, targetRel || '.');

    let child;
    let buf = '';
    let done = false;
    let matchCount = 0;
    const hits = [];
    let lastFile = '';
    let lastLine = -1;
    let totalBytes = 0;
    const finish = (ok) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      resolve(ok ? { ok: true, output: hits.join('\n') || '(no matches)' } : { ok: false });
    };
    const onAbort = () => { killTree(child); finish(false); };
    const timer = setTimeout(() => { killTree(child); finish(false); }, 15_000);
    try {
      child = spawn(rgPath, args, { cwd: root, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch { finish(false); return; }

    const processLine = (line) => {
      if (!line) return;
      let ev;
      try { ev = JSON.parse(line); } catch { return; }
      if (ev.type !== 'match' && ev.type !== 'context') return;
      const rawRel = String(ev.data?.path?.text || '').replace(/\\/g, '/').replace(/^\.\//, '');
      if (!rawRel || typeof ev.data?.lines?.text !== 'string') return;
      if (globTokens && !globMatch(globTokens, rawRel)) return;
      const lineNum = ev.data.line_number;
      if (ev.type === 'match') {
        if (matchCount >= MAX_SEARCH_MATCHES) { killTree(child); return; }
        matchCount++;
      }
      if (contextLines > 0 && hits.length > 0 && (rawRel !== lastFile || lineNum > lastLine + 1)) {
        hits.push('--');
      }
      lastFile = rawRel;
      lastLine = lineNum;
      const sep = ev.type === 'match' ? ':' : '-';
      hits.push(`${rawRel}${sep}${lineNum}${sep} ${ev.data.lines.text.trim().slice(0, 200)}`);
    };

    child.stdout?.setEncoding('utf8');
    child.stdout?.on('data', (chunk) => {
      totalBytes += chunk.length;
      if (totalBytes > 1024 * 1024) { killTree(child); return; }
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        processLine(buf.slice(0, nl));
        buf = buf.slice(nl + 1);
      }
    });
    child.on('error', () => finish(false));
    child.on('close', (code) => {
      if (buf) processLine(buf);
      if (code === 0 || code === 1 || matchCount >= MAX_SEARCH_MATCHES) finish(true);
      else finish(false);
    });
    if (signal?.aborted) onAbort();
    else signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

function countOccurrences(haystack, needle) {
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count++;
    pos += needle.length;
  }
  return count;
}

function fileSnapshot(full) {
  try {
    const st = fs.statSync(full);
    if (st.size > MAX_TOOL_FILE_BYTES) {
      const fd = fs.openSync(full, 'r');
      try {
        const hash = createHash('sha256');
        const chunk = Buffer.allocUnsafe(65536);
        let bytesRead;
        while ((bytesRead = fs.readSync(fd, chunk, 0, chunk.length, null)) > 0) {
          hash.update(chunk.subarray(0, bytesRead));
        }
        return { exists: true, hash: hash.digest('hex') };
      } finally { fs.closeSync(fd); }
    }
    const buffer = fs.readFileSync(full);
    return { exists: true, buffer, hash: createHash('sha256').update(buffer).digest('hex') };
  } catch (err) {
    if (err?.code === 'ENOENT') return { exists: false, buffer: null, hash: null };
    throw err;
  }
}

function assertFileUnchanged(full, snapshot) {
  const current = fileSnapshot(full);
  if (current.exists !== snapshot.exists || current.hash !== snapshot.hash) {
    throw new Error(`Xung đột ghi: file đã thay đổi trong khi chờ phê duyệt: ${full}`);
  }
}

function decodeEditableFile(buffer, full) {
  if (buffer.includes(0)) throw new Error(`File nhị phân, không thể sửa: ${full}`);
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buffer); }
  catch { throw new Error(`File không phải UTF-8 hợp lệ, không thể sửa: ${full}`); }
}

function editReplacement(edit, alias) {
  if (typeof edit?.replacement === 'string') return edit.replacement;
  if (typeof edit?.[alias] === 'string') return edit[alias];
  throw new Error('Thiếu replacement dạng chuỗi (cho phép chuỗi rỗng).');
}

async function writeFileAtomic(full, content) {
  const tmp = `${full}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    await fs.promises.writeFile(tmp, content, 'utf8');
    await fs.promises.rename(tmp, full);
  } catch (err) {
    try { await fs.promises.unlink(tmp); } catch { /* ignore cleanup */ }
    throw err;
  }
}

async function executeTool(name, args, { cwd, permission, ceiling = permission, touchedFiles, execFn, gitExecFn = defaultGitExec, rgPath, signal, guard, approve, lang = 'vi', readSpillFn = null }) {
  const canWrite = permission !== 'read-only' && EXTERNAL_PERMISSIONS.includes(permission);
  const canExec = permission === 'workspace-exec' || (permission === 'ask' && ceiling !== 'workspace-write');
  const a = args && typeof args === 'object' ? args : {};
  const inside = (rel) => resolveInsideCwd(cwd, rel, guard);

  if (name === 'list_dir') {
    const dir = inside(a.path || '.');
    const entries = [];
    const handle = await fs.promises.opendir(dir);
    try {
      for await (const e of handle) {
        entries.push(e.isDirectory() ? `${e.name}/` : e.name);
        if (entries.length >= 200) break;
      }
    } finally {
      if (entries.length >= 200) { try { await handle.close(); } catch { /* closed */ } }
    }
    return entries.join('\n') || '(empty directory)';
  }

  if (name === 'glob_files') {
    const root = inside('.');
    const tokens = compileGlob(typeof a.pattern === 'string' && a.pattern ? a.pattern : '**/*');
    const hits = [];
    const st = await walkWorkspace(root, root, (_full, rel, state) => {
      if (globMatch(tokens, rel)) {
        hits.push(rel);
        if (hits.length >= 200) state.stop = true;
      }
    }, { signal });
    const note = st.truncated ? `\n...[đã dừng sau ${MAX_WALK_ENTRIES} mục]` : '';
    return (hits.join('\n') || '(no matching files)') + note;
  }

  if (name === 'search_files') {
    const query = String(a.query ?? '');
    if (!query) return 'Error: query is required';
    if (query.length > MAX_QUERY_LENGTH) return `Error: query dài tối đa ${MAX_QUERY_LENGTH} ký tự`;
    const isRegex = Boolean(a.regex);
    let compiledRe = null;
    if (isRegex) {
      if (!isSafeRegexPattern(query)) {
        return 'Error: Biểu thức regex không an toàn hoặc có nguy cơ ReDoS (từ chối nested quantifier/backreference).';
      }
      try { compiledRe = new RegExp(query, 'i'); }
      catch (e) { return `Error: Biểu thức regex không hợp lệ: ${e?.message || e}`; }
    }
    const contextLines = Number.isFinite(a.contextLines) ? Math.min(3, Math.max(0, Math.floor(a.contextLines))) : 0;
    const globPattern = typeof a.glob === 'string' && a.glob.trim() ? a.glob.trim() : '';
    const globTokens = globPattern ? compileGlob(globPattern) : null;

    const root = inside('.');
    const startDir = inside(a.path || '.');
    let startStat;
    try { startStat = await fs.promises.stat(startDir); }
    catch { return `Error: Không tìm thấy đường dẫn: ${a.path || '.'}`; }
    if (!startStat.isFile() && !startStat.isDirectory()) {
      return `Error: Không tìm thấy đường dẫn: ${a.path || '.'}`;
    }

    const startRel = path.relative(root, startDir).replace(/\\/g, '/') || '.';
    if (rgPath && !signal?.aborted) {
      const rgRes = await searchWithRg({
        rgPath,
        root,
        targetRel: startRel,
        query,
        isRegex,
        contextLines,
        globPattern,
        globTokens,
        signal,
      });
      if (rgRes.ok) return rgRes.output;
    }

    const lower = query.toLowerCase();
    const matcher = compiledRe
      ? (line) => { compiledRe.lastIndex = 0; return compiledRe.test(line.slice(0, 2000)); }
      : (line) => line.toLowerCase().includes(lower);

    const hits = [];
    const state = { matches: 0, stop: false };
    if (startStat.isFile()) {
      if (globTokens && !globMatch(globTokens, startRel)) return '(no matches)';
      if (startStat.size <= MAX_SEARCH_FILE_BYTES) {
        try {
          const text = await fs.promises.readFile(startDir, 'utf8');
          searchLinesInFile({ rel: startRel, text, matcher, contextLines, hits, state });
        } catch { /* unreadable */ }
      }
      return hits.join('\n') || '(no matches)';
    }

    const st = await walkWorkspace(root, startDir, async (full, rel, walkState) => {
      if (globTokens && !globMatch(globTokens, rel)) return;
      try {
        const stat = await fs.promises.stat(full);
        if (stat.size > MAX_SEARCH_FILE_BYTES) return;
        const text = await fs.promises.readFile(full, 'utf8');
        if (!isRegex && !text.toLowerCase().includes(lower)) return;
        searchLinesInFile({ rel, text, matcher, contextLines, hits, state });
        if (state.stop) walkState.stop = true;
      } catch { /* skip unreadable */ }
    }, { signal });
    const note = st.truncated ? `\n...[đã dừng sau ${MAX_WALK_ENTRIES} mục]` : '';
    return (hits.join('\n') || '(no matches)') + note;
  }

  if (name === 'read_file') {
    if (typeof a.path !== 'string' || !a.path.trim()) throw new Error('Thiếu đường dẫn file (path).');
    const root = inside('.');
    const full = inside(a.path);
    await statFileForTool(full, a.path);
    const rel = path.relative(root, full).replace(/\\/g, '/');
    const text = await fs.promises.readFile(full, 'utf8');
    return formatFileReadSlice({
      rel,
      text,
      startLine: a.startLine,
      endLine: a.endLine,
      maxLines: MAX_READ_LINES,
      maxBytes: MAX_READ_BYTES,
    });
  }

  if (name === 'read_files') {
    if (!Array.isArray(a.files) || a.files.length < 1 || a.files.length > 5) {
      throw new Error('files phải là mảng gồm 1 đến 5 mục.');
    }
    const root = inside('.');
    const perFileBudget = Math.max(8192, Math.floor(MAX_READ_BYTES / a.files.length));
    const sections = [];
    for (const item of a.files) {
      const reqPath = item && typeof item === 'object' ? item.path : '';
      try {
        if (typeof reqPath !== 'string' || !reqPath.trim()) throw new Error('Thiếu đường dẫn file.');
        const full = inside(reqPath);
        await statFileForTool(full, reqPath);
        const rel = path.relative(root, full).replace(/\\/g, '/');
        const text = await fs.promises.readFile(full, 'utf8');
        const slice = formatFileReadSlice({
          rel,
          text,
          startLine: item.startLine,
          endLine: item.endLine,
          maxLines: MAX_READ_LINES,
          maxBytes: perFileBudget,
        });
        sections.push(`=== ${rel} ===\n${slice}`);
      } catch (err) {
        sections.push(`=== ${String(reqPath || '(invalid)')} ===\nError: ${err?.message || String(err)}`);
      }
    }
    return sections.join('\n\n');
  }

  if (name === 'outline_file') {
    if (typeof a.path !== 'string' || !a.path.trim()) throw new Error('Thiếu đường dẫn file (path).');
    const root = inside('.');
    const full = inside(a.path);
    await statFileForTool(full, a.path);
    const rel = path.relative(root, full).replace(/\\/g, '/');
    const text = await fs.promises.readFile(full, 'utf8');
    return outlineFileText(rel, text);
  }

  if (name === 'git_inspect') {
    const action = String(a.action || '').trim();
    if (!['status', 'diff', 'log', 'blame'].includes(action)) {
      throw new Error(`action không hợp lệ (chỉ hỗ trợ status, diff, log, blame): ${action}`);
    }
    const root = inside('.');
    let rel = '';
    if (typeof a.path === 'string' && a.path.trim()) {
      const full = inside(a.path);
      rel = path.relative(root, full).replace(/\\/g, '/');
    }
    if (action === 'blame' && !rel) {
      throw new Error('git_inspect action="blame" bắt buộc truyền path.');
    }
    let ref = '';
    if (a.ref !== undefined && a.ref !== null && String(a.ref).trim() !== '') {
      ref = String(a.ref).trim();
      if (ref.startsWith('-') || !/^[a-zA-Z0-9._/^~@-]{1,120}$/.test(ref)) {
        throw new Error(`git ref không hợp lệ: ${ref.slice(0, 80)}`);
      }
    }
    const maxLines = Number.isFinite(a.maxLines) ? Math.min(500, Math.max(1, Math.floor(a.maxLines))) : 200;
    const gitArgs = [];
    if (action === 'status') {
      gitArgs.push('status', '--short', '--branch');
    } else if (action === 'diff') {
      gitArgs.push('diff', '--no-color', '--no-ext-diff');
      if (ref) gitArgs.push(ref);
    } else if (action === 'log') {
      gitArgs.push('log', '--oneline', '-n', String(Math.min(100, maxLines)));
      if (ref) gitArgs.push(ref);
    } else if (action === 'blame') {
      gitArgs.push('blame');
      if (ref) gitArgs.push(ref);
    }
    if (rel) gitArgs.push('--', rel);

    const res = await gitExecFn(gitArgs, root, 15_000, signal);
    if (res.exitCode !== 0) {
      throw new Error(`git ${action} lỗi (exit ${res.exitCode}): ${res.output || 'unknown error'}`);
    }
    const text = String(res.output || '').trimEnd();
    if (!text) return '(clean / no output)';
    const outLines = text.split(/\r?\n/);
    if (outLines.length > maxLines) {
      return `${outLines.slice(0, maxLines).join('\n')}\n...[truncated to ${maxLines} lines]`;
    }
    return text;
  }

  if (name === 'edit_file') {
    if (!canWrite) throw new Error('Quyền hiện tại là chỉ đọc (read-only), không thể sửa file.');
    const root = inside('.');
    const full = assertWritable(inside(a.path));
    await statFileForTool(full, a.path);
    const snapshot = fileSnapshot(full);
    const content = decodeEditableFile(snapshot.buffer, a.path);

    let edits;
    if (Array.isArray(a.edits)) {
      if (a.edits.length < 1 || a.edits.length > 50) {
        throw new Error('edits phải có từ 1 đến 50 mục.');
      }
      edits = a.edits.map((ed, idx) => {
        const target = typeof ed?.target === 'string' ? ed.target : '';
        if (!target) throw new Error(`edit #${idx + 1} thiếu target.`);
        return {
          target,
          replacement: editReplacement(ed, 'new_text'),
          replaceAll: Boolean(ed?.replaceAll),
        };
      });
    } else {
      const target = String(a.target ?? '');
      if (!target) throw new Error(`Không tìm thấy đoạn text cần thay thế trong ${a.path}.`);
      edits = [{
        target,
        replacement: editReplacement(a, 'new_text'),
        replaceAll: Boolean(a.replaceAll),
      }];
    }

    let next = content;
    let delLines = 0;
    let addLines = 0;
    for (let i = 0; i < edits.length; i++) {
      const { target, replacement, replaceAll } = edits[i];
      const count = countOccurrences(next, target);
      const tag = edits.length > 1 ? ` (edit #${i + 1})` : '';
      if (count === 0) throw new Error(`Không tìm thấy đoạn text cần thay thế trong ${a.path}${tag}.`);
      if (count > 1 && !replaceAll) {
        throw new Error(`Tìm thấy ${count} vị trí khớp trong ${a.path}${tag}; hãy cung cấp thêm ngữ cảnh hoặc đặt replaceAll=true.`);
      }
      next = replaceAll ? next.replaceAll(target, () => replacement) : next.replace(target, () => replacement);
      delLines += countLines(target) * (replaceAll ? count : 1);
      addLines += countLines(replacement) * (replaceAll ? count : 1);
    }

    if (next.length > MAX_TOOL_FILE_BYTES) throw new Error('Nội dung sau khi sửa quá lớn.');
    const rel = path.relative(root, full).replace(/\\/g, '/');
    if (permission === 'ask') {
      const deltaBytes = Buffer.byteLength(next, 'utf8') - Buffer.byteLength(content, 'utf8');
      const sign = deltaBytes >= 0 ? `+${deltaBytes}` : String(deltaBytes);
      const detail = lang === 'en'
        ? `${rel} (-${delLines}/+${addLines} lines, ${sign} bytes)`
        : `${rel} (-${delLines}/+${addLines} dòng, ${sign} byte)`;
      await approve({ action: 'write', workspaceRoot: root, detail });
      if (signal?.aborted) throw signal.reason || new Error('Đã dừng phiên chạy.');
      assertWritable(inside(a.path));
    }
    assertFileUnchanged(full, snapshot);
    await writeFileAtomic(full, next);
    touchedFiles.add(rel);
    return edits.length > 1 ? `Updated ${rel} (${edits.length} edits, -${delLines}/+${addLines} lines)` : `Updated ${rel}`;
  }

  if (name === 'write_file') {
    if (!canWrite) throw new Error('Quyền hiện tại là chỉ đọc (read-only), không thể ghi file.');
    const content = String(a.content ?? '');
    if (content.length > MAX_TOOL_FILE_BYTES) throw new Error('Nội dung file quá lớn.');
    const root = inside('.');
    const full = assertWritable(inside(a.path));
    const snapshot = fileSnapshot(full);
    const rel = path.relative(root, full).replace(/\\/g, '/');
    if (permission === 'ask') {
      const lines = countLines(content);
      const bytes = Buffer.byteLength(content, 'utf8');
      const detail = lang === 'en'
        ? `${rel} (${lines} lines, ${bytes} bytes)`
        : `${rel} (${lines} dòng, ${bytes} byte)`;
      await approve({ action: 'write', workspaceRoot: root, detail });
      if (signal?.aborted) throw signal.reason || new Error('Đã dừng phiên chạy.');
    }
    await fs.promises.mkdir(path.dirname(full), { recursive: true });
    // Re-check after creating parents: a parent created meanwhile must still resolve inside.
    assertWritable(inside(path.relative(root, full)));
    assertFileUnchanged(full, snapshot);
    await writeFileAtomic(full, content);
    touchedFiles.add(rel);
    return `Wrote ${rel}`;
  }

  if (name === 'run_command') {
    if (!canExec) throw new Error('Quyền hiện tại chưa cho phép chạy lệnh (cần workspace-exec hoặc ask).');
    const command = String(a.command || '').trim();
    if (!command) throw new Error('Thiếu nội dung lệnh.');
    if (command.length > 8000) throw new Error('Lệnh quá dài.');
    const root = inside('.');
    if (permission === 'ask') {
      await approve({ action: 'exec', workspaceRoot: root, detail: `${command}\ncwd: ${root}` });
      if (signal?.aborted) throw signal.reason || new Error('Đã dừng phiên chạy.');
    }
    const sec = Number.isFinite(a.timeoutSec) ? Math.min(120, Math.max(1, Math.floor(a.timeoutSec))) : 30;
    const res = await execFn(command, root, sec * 1000, signal);
    return `exitCode=${res.exitCode}\n${res.output}`;
  }

  if (name === 'read_spill') {
    const id = typeof a.id === 'string' ? a.id.trim() : '';
    if (!id || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) throw new Error('spillId không hợp lệ.');
    if (typeof readSpillFn !== 'function') throw new Error('Không tìm thấy kho spill cho phiên này.');
    const raw = await readSpillFn(id);
    if (raw === null) throw new Error(`Không tìm thấy spillId "${id}".`);
    return searchSpillContent(raw, { query: a.query || '', startLine: a.startLine, endLine: a.endLine });
  }

  if (name === 'batch_search') {
    if (!Array.isArray(a.queries) || a.queries.length < 1 || a.queries.length > 10) {
      throw new Error('batch_search cần mảng queries gồm 1..10 mục.');
    }
    const subCtx = { cwd, permission: 'read-only', ceiling: 'read-only', touchedFiles, execFn, gitExecFn, rgPath, signal, guard, approve, lang, readSpillFn };
    const perCap = Math.max(800, Math.floor(INLINE_CMD_CAP / a.queries.length));
    const settled = await Promise.all(a.queries.map(async (q, idx) => {
      const item = q && typeof q === 'object' ? q : {};
      const kind = String(item.kind || (item.pattern ? 'glob' : item.action ? 'git' : 'text')).toLowerCase();
      const label = kind === 'glob' ? `glob:${item.pattern || ''}` : kind === 'git' ? `git:${item.action || ''}` : `${kind}:${item.query || ''}`;
      try {
        let out;
        if (kind === 'glob') {
          out = await executeTool('glob_files', { pattern: item.pattern }, subCtx);
        } else if (kind === 'git') {
          out = await executeTool('git_inspect', { action: item.action, path: item.path, ref: item.ref, maxLines: 80 }, subCtx);
        } else {
          out = await executeTool('search_files', { query: item.query, path: item.path, regex: kind === 'regex', glob: item.glob, contextLines: item.contextLines }, subCtx);
        }
        const trimmed = out.length > perCap ? `${out.slice(0, perCap)}\n...[truncated]` : out;
        return `=== [${idx + 1}] ${label} ===\n${trimmed}`;
      } catch (err) {
        return `=== [${idx + 1}] ${label} ===\nError: ${err?.message || String(err)}`;
      }
    }));
    return settled.join('\n\n');
  }

  if (name === 'apply_edits') {
    if (!canWrite) throw new Error('Quyền hiện tại là chỉ đọc (read-only), không thể sửa file.');
    if (!Array.isArray(a.files) || a.files.length < 1 || a.files.length > 10) {
      throw new Error('apply_edits cần mảng files gồm 1..10 file.');
    }
    const root = inside('.');
    const staged = [];
    const seenFull = new Set();
    for (const f of a.files) {
      if (!f || typeof f !== 'object' || typeof f.path !== 'string' || !f.path.trim()) {
        throw new Error('Mỗi mục trong apply_edits.files cần có path hợp lệ.');
      }
      if (!Array.isArray(f.edits) || f.edits.length < 1 || f.edits.length > 50) {
        throw new Error(`File ${f.path} cần mảng edits gồm 1..50 mục.`);
      }
      const full = assertWritable(inside(f.path));
      const fullKey = process.platform === 'win32' ? full.toLowerCase() : full;
      if (seenFull.has(fullKey)) {
        throw new Error(`File ${f.path} bị trùng lặp trong apply_edits.files; hãy gộp các edits của cùng 1 file vào 1 mục.`);
      }
      seenFull.add(fullKey);
      await statFileForTool(full, f.path);
      const snapshot = fileSnapshot(full);
      const original = decodeEditableFile(snapshot.buffer, f.path);
      let next = original;
      let delLines = 0;
      let addLines = 0;
      for (let i = 0; i < f.edits.length; i++) {
        const ed = f.edits[i];
        const target = String(ed?.target ?? '');
        const replacement = editReplacement(ed, 'newText');
        const replaceAll = Boolean(ed?.replaceAll);
        if (!target) throw new Error(`Thiếu target trong ${f.path} (edit #${i + 1}).`);
        const count = countOccurrences(next, target);
        if (count === 0) throw new Error(`Không tìm thấy đoạn text cần thay thế trong ${f.path} (edit #${i + 1}).`);
        if (count > 1 && !replaceAll) {
          throw new Error(`Tìm thấy ${count} vị trí khớp trong ${f.path} (edit #${i + 1}); hãy cung cấp thêm ngữ cảnh hoặc đặt replaceAll=true.`);
        }
        next = replaceAll ? next.replaceAll(target, () => replacement) : next.replace(target, () => replacement);
        delLines += countLines(target) * (replaceAll ? count : 1);
        addLines += countLines(replacement) * (replaceAll ? count : 1);
      }
      if (next.length > MAX_TOOL_FILE_BYTES) throw new Error(`Nội dung sau khi sửa quá lớn: ${f.path}`);
      const rel = path.relative(root, full).replace(/\\/g, '/');
      staged.push({ rawPath: f.path, full, rel, next, snapshot, editsCount: f.edits.length, delLines, addLines });
    }
    if (permission === 'ask') {
      const detail = staged.map((s) => `${s.rel} (-${s.delLines}/+${s.addLines})`).join(', ');
      await approve({ action: 'write', workspaceRoot: root, detail });
      if (signal?.aborted) throw signal.reason || new Error('Đã dừng phiên chạy.');
      for (const s of staged) assertWritable(inside(s.rawPath));
    }
    for (const s of staged) assertFileUnchanged(s.full, s.snapshot);
    const committed = [];
    try {
      for (const s of staged) {
        // Re-check immediately before each commit, too.
        assertFileUnchanged(s.full, s.snapshot);
        s.writtenHash = createHash('sha256').update(s.next, 'utf8').digest('hex');
        await writeFileAtomic(s.full, s.next);
        committed.push(s);
      }
    } catch (err) {
      const rollbackErrors = [];
      for (const s of committed.reverse()) {
        try {
          if (fileSnapshot(s.full).hash !== s.writtenHash) continue;
          if (s.snapshot.buffer === null) await fs.promises.unlink(s.full);
          else await writeFileAtomic(s.full, s.snapshot.buffer);
        } catch (rollbackErr) { rollbackErrors.push(`${s.rel}: ${rollbackErr.message}`); }
      }
      if (rollbackErrors.length) throw new Error(`${err.message}; rollback lỗi: ${rollbackErrors.join('; ')}`, { cause: err });
      throw err;
    }
    for (const s of staged) touchedFiles.add(s.rel);
    const summary = staged.map((s) => `Updated ${s.rel} (${s.editsCount} edits, -${s.delLines}/+${s.addLines} lines)`).join('\n');
    if (a.verify && typeof a.verify === 'object' && typeof a.verify.command === 'string' && a.verify.command.trim()) {
      if (!canExec) return `${summary}\nverify skipped: cần quyền workspace-exec để chạy lệnh verify.`;
      const cmd = a.verify.command.trim();
      if (cmd.length > 8000) throw new Error('Lệnh verify quá dài.');
      if (permission === 'ask') {
        await approve({ action: 'exec', workspaceRoot: root, detail: `${cmd}\ncwd: ${root}` });
        if (signal?.aborted) throw signal.reason || new Error('Đã dừng phiên chạy.');
      }
      const sec = Number.isFinite(a.verify.timeoutSec) ? Math.min(120, Math.max(1, Math.floor(a.verify.timeoutSec))) : 45;
      const vRes = await execFn(cmd, root, sec * 1000, signal);
      return `${summary}\n--- verify (exitCode=${vRes.exitCode}) ---\n${vRes.output}`;
    }
    return summary;
  }

  if (name === 'run_checks') {
    if (!canExec) throw new Error('Quyền hiện tại chưa cho phép chạy lệnh (cần workspace-exec hoặc ask).');
    if (!Array.isArray(a.commands) || a.commands.length < 1 || a.commands.length > 6) {
      throw new Error('run_checks cần mảng commands gồm 1..6 lệnh.');
    }
    const root = inside('.');
    const normalized = a.commands.map((c, idx) => {
      const cmd = String(c?.command || '').trim();
      if (!cmd || cmd.length > 8000) throw new Error(`Lệnh #${idx + 1} không hợp lệ.`);
      const sec = Number.isFinite(c?.timeoutSec) ? Math.min(120, Math.max(1, Math.floor(c.timeoutSec))) : 45;
      const label = String(c?.label || cmd.slice(0, 40)).trim();
      return { label, cmd, sec };
    });
    if (permission === 'ask') {
      const detail = normalized.map((c) => `${c.label}: ${c.cmd}`).join('\n');
      await approve({ action: 'exec', workspaceRoot: root, detail: `${detail}\ncwd: ${root}` });
      if (signal?.aborted) throw signal.reason || new Error('Đã dừng phiên chạy.');
    }
    const outs = await Promise.all(normalized.map(async (c) => {
      const res = await execFn(c.cmd, root, c.sec * 1000, signal);
      return `=== [${c.label}] exitCode=${res.exitCode} ===\n${res.output}`;
    }));
    return outs.join('\n\n');
  }

  throw new Error(`Công cụ không tồn tại: ${name}`);
}

/**
 * Scales history character and old-tool-output budgets based on model context window.
 */
export function historyBudgetForContext(contextWindow) {
  if (!Number.isFinite(contextWindow) || contextWindow <= 65_536) {
    return { maxChars: MAX_HISTORY_CHARS, oldToolChars: OLD_TOOL_OUTPUT_CHARS };
  }
  const maxChars = Math.min(1_048_576, Math.max(MAX_HISTORY_CHARS, Math.floor(contextWindow * 2.5)));
  const oldToolChars = Math.min(8192, Math.max(2048, Math.floor(maxChars / 64)));
  return { maxChars, oldToolChars };
}

// Keeps the conversation sent to the provider (and stored) bounded (I6): old tool outputs and
// reasoning are shortened first, then whole oldest turns are dropped at a user-message boundary.
export function compactHistory(
  messages,
  {
    maxMessages = MAX_HISTORY_MESSAGES,
    maxChars = MAX_HISTORY_CHARS,
    oldToolChars = OLD_TOOL_OUTPUT_CHARS,
    keepRecent = 8,
    targetRatio = 0.75,
  } = {},
) {
  const size = (m) => String(m.content ?? '').length + String(m.reasoning ?? '').length + (m.toolCalls ? JSON.stringify(m.toolCalls).length : 0);
  let total = messages.reduce((acc, m) => acc + size(m), 0);
  const overChars = total > maxChars;
  const overMsgs = messages.length > maxMessages;
  if (!overChars && !overMsgs) return messages;

  const ratio = Number.isFinite(targetRatio) && targetRatio > 0 && targetRatio <= 1 ? targetRatio : 0.75;
  const targetChars = Math.max(1, Math.floor(maxChars * ratio));
  const targetMsgs = Math.max(keepRecent, Math.floor(maxMessages * ratio));

  if (overChars) {
    for (let i = 0; i < messages.length - keepRecent && total > targetChars; i++) {
      const m = messages[i];
      const before = size(m);
      if (m.role === 'tool' && String(m.content ?? '').length > oldToolChars) {
        m.content = `${String(m.content).slice(0, oldToolChars)}\n...[đã lược bớt]`;
      }
      if (m.reasoning) m.reasoning = '';
      total += size(m) - before;
    }
  }

  if (messages.length > maxMessages || total > maxChars) {
    const needCharTrim = total > maxChars;
    const needMsgTrim = messages.length > maxMessages;
    while (
      (messages.length > maxMessages || total > maxChars)
      || (needCharTrim && total > targetChars && messages.length > keepRecent)
      || (needMsgTrim && messages.length > targetMsgs && messages.length > keepRecent)
    ) {
      let cut = -1;
      for (let i = 1; i < messages.length; i++) if (messages[i].role === 'user') { cut = i; break; }
      if (cut <= 0) break;
      if (messages.length <= maxMessages && total <= maxChars && messages.length - cut < keepRecent) break;
      for (const m of messages.splice(0, cut)) total -= size(m);
    }
  }
  return messages;
}

function summarizeArgs(args) {
  if (!args || typeof args !== 'object') return '';
  if (Array.isArray(args.files)) {
    return args.files.map((f) => f?.path).filter(Boolean).join(', ').slice(0, 100);
  }
  if (Array.isArray(args.queries)) {
    return `${args.queries.length} queries`.slice(0, 100);
  }
  if (Array.isArray(args.commands)) {
    return args.commands.map((c) => c?.label || c?.command).filter(Boolean).join(', ').slice(0, 100);
  }
  const pick = args.path || args.action || args.pattern || args.query || args.command || args.id || '';
  return String(pick).replace(/\s+/g, ' ').trim().slice(0, 100);
}

export function createExternalRunner({
  dataDir,
  providersStore,
  settingsStore,
  chatFn = chatCompletion,
  execFn = defaultExec,
  gitExecFn = defaultGitExec,
  _rgPath,
  pathGuard = null,
  approval = null,
  approvalsStore = null,
  saveDebounceMs = SAVE_DEBOUNCE_MS,
} = {}) {
  const rgPath = _rgPath !== undefined ? _rgPath : resolveRgPath();
  const filePath = dataDir ? path.join(dataDir, 'external-sessions.json') : null;
  const guard = pathGuard ?? createPathGuard({ dataDir: dataDir || '' });
  const grantsStore = approvalsStore ?? (dataDir ? createApprovalsStore(dataDir) : null);
  const activeControllers = new Map(); // sessionId -> { controller, promise }
  const memory = new Map(); // sessionId -> session object
  const deletedIds = new Map(); // sessionId -> deletedAtMs (prevents cross-process resurrection)
  const starting = new Set(); // ids (or pending tokens) between the checks and activeControllers.set
  const sessionSpills = new Map(); // sessionId -> Map<spillId, string> (fallback when dataDir is null)
  let loadedStamp = '';

  const fileStamp = () => { try { const st = fs.statSync(filePath); return `${st.mtimeMs}:${st.size}`; } catch { return ''; } };
  const cancelFlagPath = (sid) => (dataDir && /^[a-zA-Z0-9_-]{1,128}$/.test(sid) ? path.join(dataDir, 'external-cancels', `${sid}.flag`) : null);
  const spillDirFor = (sid) => (dataDir && /^[a-zA-Z0-9_-]{1,128}$/.test(sid) ? path.join(dataDir, 'spills', sid) : null);

  async function writeSpill(sid, raw) {
    const clean = String(raw ?? '').slice(0, MAX_SPILL_BYTES);
    const id = `sp_${Date.now().toString(36)}_${randomBytes(2).toString('hex')}`;
    const dir = spillDirFor(sid);
    if (dir) {
      try {
        await fs.promises.mkdir(dir, { recursive: true });
        await fs.promises.writeFile(path.join(dir, `${id}.txt`), clean, { encoding: 'utf8', mode: 0o600 });
        const entries = (await fs.promises.readdir(dir)).filter((f) => f.endsWith('.txt')).sort();
        while (entries.length > MAX_SPILLS_PER_SESSION) {
          const oldest = entries.shift();
          if (oldest) await fs.promises.unlink(path.join(dir, oldest)).catch(() => {});
        }
        return id;
      } catch { /* fallback to in-memory spill */ }
    }
    let map = sessionSpills.get(sid);
    if (!map) { map = new Map(); sessionSpills.set(sid, map); }
    map.set(id, clean);
    while (map.size > MAX_SPILLS_PER_SESSION) map.delete(map.keys().next().value);
    return id;
  }

  async function readSpill(sid, id) {
    const dir = spillDirFor(sid);
    if (dir && /^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
      try {
        return await fs.promises.readFile(path.join(dir, `${id}.txt`), 'utf8');
      } catch { /* fall through to memory */ }
    }
    return sessionSpills.get(sid)?.get(id) ?? null;
  }

  function cleanupSessionSpills(sid) {
    sessionSpills.delete(sid);
    const dir = spillDirFor(sid);
    if (dir) void fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  // Marks stale or dead-owner running sessions as interrupted so pollers don't hang forever.
  function reconcileDeadOwners() {
    let changed = false;
    const now = Date.now();
    for (const s of memory.values()) {
      if (s.status !== 'running' || activeControllers.has(s.sessionId)) continue;
      if (!isPidAlive(s.ownerPid) || (now - (s.updatedAt || 0) >= 3_600_000)) {
        s.status = 'error';
        s.error = s.error || 'Phiên chạy đã bị ngắt trước khi hoàn tất.';
        s.ownerPid = null;
        s.updatedAt = now;
        changed = true;
      }
    }
    return changed;
  }

  // Re-reads the file when it changed on disk (another process such as MCP updated it).
  function loadDisk({ insideFlush = false } = {}) {
    if (!filePath) {
      if (reconcileDeadOwners() && !insideFlush) saveDisk();
      return;
    }
    const stamp = fileStamp();
    if (!stamp || stamp === loadedStamp) {
      if (reconcileDeadOwners() && !insideFlush) saveDisk();
      return;
    }
    loadedStamp = stamp;
    try {
      if (fs.statSync(filePath).size > MAX_DISK_BYTES) {
        if (reconcileDeadOwners() && !insideFlush) saveDisk();
        return;
      }
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const list = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
      const cutoff = Date.now() - SESSION_RETENTION_MS;
      if (parsed?.deletedIds && typeof parsed.deletedIds === 'object') {
        for (const [id, ts] of Object.entries(parsed.deletedIds)) {
          const t = Number(ts) || 0;
          if (t < cutoff) continue;
          if (t > (deletedIds.get(id) || 0)) deletedIds.set(id, t);
          if (!activeControllers.has(id)) {
            const existingMem = memory.get(id);
            if (existingMem && (existingMem.updatedAt || 0) <= t) memory.delete(id);
          }
        }
      }
      for (const s of list) {
        if (!s?.sessionId) continue;
        if (activeControllers.has(s.sessionId)) continue;
        const delAt = deletedIds.get(s.sessionId) || 0;
        if (delAt >= (s.updatedAt || 0)) continue;
        const prev = memory.get(s.sessionId);
        if (prev && (prev.updatedAt || 0) >= (s.updatedAt || 0)) continue;
        if ((s.updatedAt || 0) < cutoff && s.status !== 'running') continue;
        if (Array.isArray(s.messages)) compactHistory(s.messages, historyBudgetForContext(s.contextWindow));
        memory.set(s.sessionId, s);
      }
    } catch { /* ignore corrupt disk cache */ }
    if (reconcileDeadOwners() && !insideFlush) saveDisk();
  }

  // Keeps running sessions, drops non-running ones past retention (M10), then the oldest beyond
  // MAX_SESSIONS; a running session is never evicted (M6).
  function trimMemory() {
    const cutoff = Date.now() - SESSION_RETENTION_MS;
    const running = [];
    const rest = [];
    for (const s of memory.values()) {
      if (s.status === 'running' || activeControllers.has(s.sessionId)) running.push(s);
      else if ((s.updatedAt || 0) >= cutoff) rest.push(s);
    }
    rest.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const keep = [...running, ...rest.slice(0, Math.max(0, MAX_SESSIONS - running.length))];
    memory.clear();
    for (const s of keep.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))) memory.set(s.sessionId, s);
    return keep;
  }

  // Debounced, asynchronous persistence (I6).
  let saveTimer = null;
  let saving = null;
  let dirty = false;
  function saveDisk() {
    trimMemory();
    if (!filePath) return;
    dirty = true;
    if (saveTimer) return;
    saveTimer = setTimeout(() => { saveTimer = null; void flush(); }, saveDebounceMs);
  }

  async function flush() {
    if (!filePath) return;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    while (saving) await saving;
    if (saveTimer) { clearTimeout(saveTimer); saveTimer = null; }
    if (!dirty) return;
    saving = (async () => {
      while (dirty) {
        dirty = false;
        let tmp = '';
        try {
          await withFileLock(`${filePath}.lock`, async () => {
            loadDisk({ insideFlush: true });
            let sessions = trimMemory();
            const cutoff = Date.now() - SESSION_RETENTION_MS;
            for (const [id, ts] of deletedIds.entries()) {
              if (ts < cutoff) deletedIds.delete(id);
            }
            while (deletedIds.size > 200) deletedIds.delete(deletedIds.keys().next().value);
            const delObj = Object.fromEntries(deletedIds.entries());
            await fs.promises.mkdir(dataDir, { recursive: true });
            tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
            const encode = () => JSON.stringify({ version: 1, sessions, deletedIds: delObj });
            let serialized = encode();
            if (Buffer.byteLength(serialized, 'utf8') > MAX_SAVE_BYTES) {
              // Compact disk copies only; never damage a live conversation's in-memory history.
              sessions = sessions.map((s) => {
                if (Buffer.byteLength(JSON.stringify(s), 'utf8') <= 1024 * 1024) return s;
                return {
                  sessionId: String(s.sessionId).slice(0, 128), status: s.status,
                  target: String(s.target || '').slice(0, 1024),
                  conversationId: String(s.conversationId || '').slice(0, 1024),
                  providerName: String(s.providerName || '').slice(0, 1024),
                  model: String(s.model || '').slice(0, 1024), role: String(s.role || '').slice(0, 80),
                  cwd: String(s.cwd || '').slice(0, 4096), mode: s.mode, permission: s.permission,
                  thinkingLevel: s.thinkingLevel, contextWindow: s.contextWindow,
                  usage: s.usage, touchedFiles: (s.touchedFiles || []).slice(-100).map((p) => String(p).slice(0, 4096)),
                  workspaceSnapshot: '', startedAt: s.startedAt,
                  ownerPid: s.ownerPid, createdAt: s.createdAt, updatedAt: s.updatedAt,
                  text: sliceUtf8Bytes(String(s.text || ''), 64 * 1024).text,
                  reasoning: sliceUtf8Bytes(String(s.reasoning || ''), 64 * 1024).text,
                  error: sliceUtf8Bytes(String(s.error || ''), 4096).text,
                  messages: [], steps: [],
                };
              });
              serialized = encode();
              const oldest = sessions.filter((s) => s.status !== 'running' && !activeControllers.has(s.sessionId))
                .sort((a, b) => (a.updatedAt || 0) - (b.updatedAt || 0) || String(a.sessionId).localeCompare(String(b.sessionId)));
              while (Buffer.byteLength(serialized, 'utf8') > MAX_SAVE_BYTES && oldest.length) {
                const removed = oldest.shift();
                sessions = sessions.filter((s) => s !== removed);
                serialized = encode();
              }
            }
            if (Buffer.byteLength(serialized, 'utf8') > MAX_SAVE_BYTES) throw new Error('Vượt giới hạn lưu phiên 24 MiB.');
            await fs.promises.writeFile(tmp, serialized, { encoding: 'utf8', mode: 0o600 });
            for (let attempt = 0; attempt < 3; attempt++) {
              try {
                await fs.promises.rename(tmp, filePath);
                tmp = '';
                break;
              } catch (err) {
                if ((err?.code === 'EPERM' || err?.code === 'EBUSY' || err?.code === 'EACCES') && attempt < 2) {
                  await new Promise((r) => setTimeout(r, 25 * (attempt + 1)));
                  continue;
                }
                throw err;
              }
            }
            loadedStamp = fileStamp();
          });
        } catch {
          if (tmp) { try { await fs.promises.unlink(tmp); } catch { /* ignore */ } }
        }
      }
    })();
    try { await saving; } finally { saving = null; }
  }

  loadDisk();

  const capText = (v, n) => {
    const str = typeof v === 'string' ? v : String(v ?? '');
    return str.length > n ? `${str.slice(0, n)}\n...[đã lược bớt]` : str;
  };

  // Poll replies carry only the latest messages, each capped (I6).
  function publicSession(s) {
    if (!s) return null;
    const msgs = Array.isArray(s.messages) ? s.messages : [];
    const tail = msgs.slice(-MAX_POLL_MESSAGES);
    return {
      sessionId: s.sessionId,
      conversationId: s.conversationId || '',
      target: s.target,
      providerName: s.providerName,
      model: s.model,
      role: s.role || '',
      cwd: s.cwd || '',
      mode: s.mode || 'agent',
      permission: s.permission || 'read-only',
      status: s.status,
      stillRunning: s.status === 'running',
      text: capText(s.text || '', 64 * 1024),
      reasoning: capText(s.reasoning || '', MAX_POLL_CONTENT),
      error: s.error || '',
      steps: Array.isArray(s.steps) ? s.steps.slice(-40) : [],
      touchedFiles: Array.isArray(s.touchedFiles) ? s.touchedFiles.slice(-200) : [],
      usage: s.usage || { input: 0, output: 0, total: 0 },
      contextWindow: s.contextWindow || inferContextWindow(s.model) || 0,
      lastInputTokens: s.lastInputTokens || 0,
      lastCacheReadTokens: s.lastCacheReadTokens || 0,
      latestTps: Number.isFinite(s.latestTps) ? s.latestTps : null,
      avgTps: Number.isFinite(s.avgTps) ? s.avgTps : null,
      thinkingLevel: s.thinkingLevel || '',
      messages: tail.map((m) => ({
        role: m.role,
        content: capText(m.content ?? '', MAX_POLL_CONTENT),
        reasoning: capText(m.reasoning || '', 4096),
        toolCalls: m.toolCalls,
        toolName: m.toolName,
      })),
      messagesTotal: msgs.length,
      messagesOmitted: msgs.length - tail.length,
      startedAt: s.startedAt,
      updatedAt: s.updatedAt,
      durationMs: s.durationMs || (s.startedAt ? Date.now() - s.startedAt : 0),
    };
  }

  async function ask({ target, prompt, filePaths = [], systemPrompt = '', thinkingLevel = '', timeoutMs = 120000 } = {}) {
    const cleanPrompt = typeof prompt === 'string' ? prompt.trim() : '';
    if (!cleanPrompt) return { ok: false, code: 'invalid-prompt', error: 'Thiếu nội dung prompt.' };
    const settings = settingsStore?.get?.() ?? {};
    const ref = String(target || settings.externalDefaultModel || '').trim();
    const resolved = await providersStore.resolveTarget(ref);
    if (!resolved.ok) return resolved;

    let fullPrompt = cleanPrompt;
    if (Array.isArray(filePaths) && filePaths.length) {
      try {
        const attached = await loadAttachedFiles(filePaths, { guard });
        if (attached) fullPrompt = `${attached}\n\n${cleanPrompt}`;
      } catch (err) {
        return { ok: false, code: 'invalid-file-paths', error: err?.message || String(err) };
      }
    }

    const effThinking = String(thinkingLevel || settings.externalThinkingLevel || '').trim().toLowerCase();
    const thinkingStyle = resolved.provider.modelMeta?.[resolved.model]?.thinkingStyle || 'auto';
    const curSettings = settingsStore?.get?.() || {};
    const allowCustomHeaders = curSettings.externalCustomHeaders !== false;
    const responsesStream = curSettings.externalResponsesStream !== false;
    const providerCfg = allowCustomHeaders ? resolved.provider : { ...resolved.provider, customHeaders: {}, serviceTier: '' };
    const started = Date.now();
    try {
      const res = await chatFn(providerCfg, {
        autoRetry: curSettings.externalAutoRetry !== false,
        allowCustomHeaders,
        ...(resolved.provider.protocol === 'openai-responses' ? { stream: responsesStream } : {}),
        model: resolved.model,
        messages: [{ role: 'user', content: fullPrompt }],
        systemPrompt: String(systemPrompt || ''),
        promptCacheKey: buildWorkspaceCacheKey({ target: resolved.ref, cwd: String(systemPrompt || '').slice(0, 200), permission: 'ask', scope: 'ask' }),
        tools: [],
        thinkingLevel: effThinking,
        thinkingStyle,
        timeoutMs: Math.min(300_000, Math.max(5_000, Number(timeoutMs) || 120_000)),
      });
      if (res.finishReason === 'incomplete') return {
        ok: false, code: 'incomplete-response', error: 'Phản hồi bị cắt ngang (incomplete).',
        text: res.text || '', usage: res.usage,
      };
      // File locking keeps concurrent asks across processes additive.
      // Statistics are best-effort and must never change the request result.
      try {
        if (dataDir && settingsStore?.get?.()?.tokenStats !== false) {
          const rawInput = Math.max(0, Number(res.usage?.input) || 0);
          const output = Math.max(0, Number(res.usage?.output) || 0);
          const cacheRead = Math.max(0, Number(res.usage?.cacheRead) || 0);
          const input = Math.max(0, rawInput - cacheRead);
          if (input + output + cacheRead > 0) {
            const lastMs = Date.now(), d = new Date(lastMs);
            const date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
            const providerId = resolved.provider.id || String(resolved.ref || ref).split('::')[0] || resolved.provider.name || 'external';
            const model = resolved.model || '__unknown__';
            const usagePath = path.join(dataDir, 'external-ask-usage.json');
            await withFileLock(`${usagePath}.lock`, async () => {
            let records = {};
            let text;
            try { text = fs.readFileSync(usagePath, 'utf8'); }
            catch (err) { if (err?.code !== 'ENOENT') throw err; }
            if (text !== undefined) {
              try { records = JSON.parse(text); }
              catch (err) {
                if (!(err instanceof SyntaxError)) throw err;
                fs.renameSync(usagePath, `${usagePath}.corrupt-${Date.now()}`);
              }
            }
            const key = `${date}|${providerId}|${model}`;
            const old = records[key] || {};
            records[key] = { date, providerId, providerName: resolved.provider.name || providerId, model,
              input: (Number(old.input) || 0) + input, output: (Number(old.output) || 0) + output,
              cacheRead: (Number(old.cacheRead) || 0) + cacheRead, requests: (Number(old.requests) || 0) + 1, lastMs };
            const cutoff = new Date(lastMs); cutoff.setDate(cutoff.getDate() - 399); cutoff.setHours(0, 0, 0, 0);
            records = Object.fromEntries(Object.entries(records).filter(([, r]) => r.lastMs >= cutoff.getTime()));
            fs.mkdirSync(dataDir, { recursive: true });
            const tmp = `${usagePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
            try {
              fs.writeFileSync(tmp, JSON.stringify(records), { encoding: 'utf8', mode: 0o600 });
              fs.renameSync(tmp, usagePath);
            } finally { try { fs.unlinkSync(tmp); } catch { /* renamed */ } }
            });
          }
        }
      } catch { /* Stats write errors must not fail ask(). */ }
      const durationMs = Math.max(1, Number(res.durationMs) || (Date.now() - started));
      const outTok = Number(res.usage?.output) || 0;
      const tps = Number.isFinite(res.tps) ? res.tps : (outTok > 0 ? Number((outTok * 1000 / durationMs).toFixed(1)) : null);
      return {
        ok: true,
        target: resolved.ref,
        providerName: resolved.provider.name,
        model: resolved.model,
        text: res.text,
        reasoning: res.reasoning || '',
        usage: res.usage,
        durationMs,
        tps,
      };
    } catch (err) {
      return {
        ok: false,
        code: 'request-failed',
        error: sanitizeErrorText(err, resolved.provider.apiKey),
      };
    }
  }

  async function runSession({
    sessionId = '',
    conversationId = '',
    target = '',
    prompt = '',
    filePaths = [],
    cwd = '',
    role = '',
    permission = '',
    maxSteps = DEFAULT_MAX_STEPS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    waitMs = DEFAULT_WAIT_MS,
    waitUntilDone = false,
    waitOnly = false,
    mode = 'agent',
    thinkingLevel = '',
    inheritCwd = true,
  } = {}) {
    loadDisk();
    const cleanSid = typeof sessionId === 'string' ? sessionId.trim() : '';
    const clampedWait = Number.isFinite(waitMs)
      ? (waitMs <= 0 ? 0 : Math.min(MAX_WAIT_MS, Math.max(50, Math.floor(waitMs))))
      : DEFAULT_WAIT_MS;

    if (waitOnly) {
      if (!cleanSid) return { ok: false, code: 'missing-session', error: 'Cần truyền sessionId khi waitOnly=true.' };
      const active = activeControllers.get(cleanSid);
      if (active && clampedWait > 0) {
        let waitTimer = null;
        try {
          await Promise.race([
            active.promise,
            new Promise((r) => { waitTimer = setTimeout(r, clampedWait); waitTimer.unref?.(); }),
          ]);
        } finally {
          if (waitTimer) clearTimeout(waitTimer);
        }
      }
      loadDisk();
      const cur = memory.get(cleanSid);
      if (!cur) return { ok: false, code: 'session-not-found', error: `Không tìm thấy phiên ${cleanSid}.` };
      return { ok: true, ...publicSession(cur) };
    }

    const cleanPrompt = typeof prompt === 'string' ? prompt.trim() : '';
    if (!cleanPrompt) return { ok: false, code: 'invalid-prompt', error: 'Thiếu nội dung prompt.' };

    const settings = settingsStore?.get?.() ?? {};
    const existing = cleanSid ? memory.get(cleanSid) : null;
    if ((existing && existing.status === 'running') || (cleanSid && (activeControllers.has(cleanSid) || starting.has(cleanSid)))) {
      return { ok: false, code: 'session-busy', error: `Phiên ${cleanSid} đang chạy.` };
    }
    if (activeControllers.size + starting.size >= MAX_RUNNING) {
      return { ok: false, code: 'too-many-running', error: `Đang có quá nhiều phiên chạy cùng lúc (tối đa ${MAX_RUNNING}).` };
    }

    // Reserve the id (and a running slot) across ALL pre-launch awaits up to activeControllers.set.
    const reserveKey = cleanSid || `pending:${randomBytes(6).toString('hex')}`;
    starting.add(reserveKey);
    let sid = '';
    let promise = null;
    try {
      const ref = String(target || existing?.target || settings.externalDefaultModel || '').trim();
      const resolved = await providersStore.resolveTarget(ref);
      if (!resolved.ok) return resolved;

      if (activeControllers.size >= MAX_RUNNING) {
        return { ok: false, code: 'too-many-running', error: `Đang có quá nhiều phiên chạy cùng lúc (tối đa ${MAX_RUNNING}).` };
      }

      const effMode = mode === 'chat' ? 'chat' : 'agent';
      let effCwd = String(cwd || (inheritCwd ? existing?.cwd : '') || '').trim();
      if (effMode === 'agent' && effCwd) {
        // Hard denylist for every caller (page RPC and MCP): roots, UNC/SMB, profile/AppData, ~/.gemini, dataDir.
        if (!path.isAbsolute(effCwd) || isForeignUncPath(effCwd) || guard.deniedWorkdir(path.resolve(effCwd))) {
          return { ok: false, code: 'cwd-denied', error: 'Không cho phép dùng thư mục này làm workspace (ổ đĩa gốc, đường dẫn mạng UNC, thư mục người dùng, AppData hoặc ~/.gemini).' };
        }
        let real;
        try {
          real = (fs.realpathSync.native ?? fs.realpathSync)(path.resolve(effCwd));
          if (!fs.statSync(real).isDirectory()) throw new Error('not a dir');
        } catch {
          return { ok: false, code: 'cwd-not-found', error: 'Không tìm thấy thư mục làm việc.' };
        }
        if (isForeignUncPath(real) || guard.deniedWorkdir(real)) {
          return { ok: false, code: 'cwd-denied', error: 'Không cho phép dùng thư mục này làm workspace (ổ đĩa gốc, đường dẫn mạng UNC, thư mục người dùng, AppData hoặc ~/.gemini).' };
        }
        effCwd = real;
      }
      const ceiling = EXTERNAL_PERMISSIONS.includes(settings.externalPermission) ? settings.externalPermission : 'ask';
      const effPerm = clampPermission(permission || existing?.permission, ceiling);
      const useTools = effMode === 'agent' && Boolean(effCwd);
      sid = cleanSid || `ext_${randomBytes(6).toString('hex')}`;
      const now = Date.now();
      const stepsLimit = Math.min(MAX_STEPS_LIMIT, Math.max(1, Number(maxSteps) || DEFAULT_MAX_STEPS));
      const totalTimeout = Math.min(3_600_000, Math.max(5_000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));

      const history = existing ? [...existing.messages] : [];
      const effThinking = String(thinkingLevel || existing?.thinkingLevel || settings.externalThinkingLevel || '').trim().toLowerCase();
      const thinkingStyle = resolved.provider.modelMeta?.[resolved.model]?.thinkingStyle || 'auto';
      const contextWindow = resolved.provider.modelMeta?.[resolved.model]?.contextWindow || resolved.provider.contextWindow || inferContextWindow(resolved.model) || 0;
      const historyBudget = historyBudgetForContext(contextWindow);

      let turnPrompt = cleanPrompt;
      if (Array.isArray(filePaths) && filePaths.length) {
        try {
          const attached = await loadAttachedFiles(filePaths, { guard, cwd: effCwd });
          if (attached) turnPrompt = `${attached}\n\n${cleanPrompt}`;
        } catch (err) {
          return { ok: false, code: 'invalid-file-paths', error: err?.message || String(err) };
        }
      }

      history.push({ role: 'user', content: turnPrompt });
      compactHistory(history, historyBudget);

      const reuseSnapshot = Boolean(existing && existing.workspaceSnapshot !== undefined && (existing.cwd || '') === effCwd);
      const workspaceSnapshot = reuseSnapshot
        ? existing.workspaceSnapshot
        : (useTools && effCwd ? await buildWorkspaceSnapshot(effCwd, { gitExecFn }) : '');

      deletedIds.delete(sid);
      const cFlag = cancelFlagPath(sid);
      if (cFlag) { try { fs.unlinkSync(cFlag); } catch { /* ignore */ } }

      const session = {
        sessionId: sid,
        conversationId: String(conversationId || existing?.conversationId || '').trim(),
        ownerPid: process.pid,
        target: resolved.ref,
        providerName: resolved.provider.name,
        model: resolved.model,
        role: String(role || existing?.role || '').slice(0, 80),
        cwd: effCwd,
        mode: effMode,
        permission: effPerm,
        thinkingLevel: effThinking,
        workspaceSnapshot,
        contextWindow,
        lastInputTokens: existing?.lastInputTokens || 0,
        lastCacheReadTokens: existing?.lastCacheReadTokens || 0,
        totalModelMs: existing?.totalModelMs || 0,
        latestTps: existing?.latestTps ?? null,
        avgTps: existing?.avgTps ?? null,
        status: 'running',
        text: '',
        reasoning: '',
        error: '',
        steps: existing ? existing.steps.slice(-MAX_STORED_STEPS) : [],
        touchedFiles: existing ? [...existing.touchedFiles] : [],
        usage: existing?.usage ? { ...existing.usage } : { input: 0, output: 0, total: 0 },
        messages: history,
        startedAt: existing?.startedAt || now,
        updatedAt: now,
        durationMs: 0,
      };
      memory.set(sid, session);
      saveDisk();

      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(new Error('Quá thời gian tối đa của phiên chạy.')), totalTimeout);
      timer.unref?.();
      const cancelPoll = cFlag ? setInterval(() => {
        try {
          if (fs.existsSync(cFlag)) {
            try { fs.unlinkSync(cFlag); } catch { /* ignore */ }
            ctrl.abort(new Error('Người dùng đã dừng phiên chạy.'));
          }
        } catch { /* ignore */ }
      }, 1000) : null;
      cancelPoll?.unref?.();

      const touchedSet = new Set(session.touchedFiles);
      const tools = useTools ? toolDefinitions(effPerm, ceiling) : [];
      const promptCacheKey = useTools && effCwd ? buildWorkspaceCacheKey({ target: resolved.ref, cwd: effCwd, permission: effPerm }) : sid;
      const baseSysPrompt = useTools
        ? `You are a concise, accurate coding agent operating in workspace "${effCwd}" with permission "${effPerm}". Minimize turns: batch independent lookups with batch_search/read_files/outline_file, combine multi-file edits and verification with apply_edits or run_checks, and use read_spill only when needed to inspect folded output. Report concisely without filler prose: conclusions, key file:line, touched files, and verification result. Answer in the user's language.`
        : 'You are a concise, accurate AI assistant. Answer in the user\'s language.';
      const sysPrompt = workspaceSnapshot ? `${baseSysPrompt}\n\nWorkspace snapshot (initial):\n${workspaceSnapshot}` : baseSysPrompt;

      const approveAction = async ({ action, workspaceRoot, detail }) => {
        if (grantsStore?.has(workspaceRoot, action)) return 'always';
        const lang = settingsStore?.get?.()?.language === 'en' ? 'en' : 'vi';
        const denyMsg = lang === 'en' ? 'User denied' : 'Người dùng từ chối';
        if (!approval || typeof approval.request !== 'function') throw new Error(denyMsg);
        const isExec = action === 'exec';
        const title = isExec
          ? (lang === 'en' ? 'Allow external model to run command?' : 'Cho phép model ngoài chạy lệnh?')
          : (lang === 'en' ? 'Allow external model to edit file?' : 'Cho phép model ngoài ghi/sửa file?');
        const message = isExec
          ? (lang === 'en' ? 'The command will run inside this workspace.' : 'Lệnh sẽ chạy trong thư mục workspace này.')
          : (lang === 'en' ? `Workspace: ${workspaceRoot}` : `Workspace: ${workspaceRoot}`);
        const choice = await approval.request({
          kind: `action:${workspaceRoot}:${action}`,
          title,
          message,
          detail: sanitizeDetail(detail),
          choices: ['once', 'always', 'deny'],
          lang,
        });
        if (ctrl.signal.aborted) throw ctrl.signal.reason || new Error('Đã dừng phiên chạy.');
        if (choice === 'always') {
          try { grantsStore?.grant(workspaceRoot, action); } catch { /* still allow this call */ }
          return 'always';
        }
        if (choice === 'once') return 'once';
        throw new Error(denyMsg);
      };

      const recordStepUsage = (res, callStart) => {
        const stepMs = Math.max(1, Number(res.durationMs) || (Date.now() - callStart));
        const stepOut = Number(res.usage?.output) || 0;
        const stepCacheRead = Number(res.usage?.cacheRead) || 0;
        session.totalModelMs = (session.totalModelMs || 0) + stepMs;
        if (res.usage?.input > 0) {
          session.lastInputTokens = res.usage.input;
          session.lastCacheReadTokens = stepCacheRead;
        }
        session.usage.input += res.usage?.input || 0;
        session.usage.output += stepOut;
        session.usage.total += res.usage?.total || 0;
        if (stepCacheRead > 0) {
          session.usage.cacheRead = (session.usage.cacheRead || 0) + stepCacheRead;
        }
        if (stepOut > 0) {
          session.latestTps = Number.isFinite(res.tps) ? res.tps : Number((stepOut * 1000 / stepMs).toFixed(1));
        }
        if (session.usage.output > 0 && session.totalModelMs > 0) {
          session.avgTps = Number((session.usage.output * 1000 / session.totalModelMs).toFixed(1));
        }
      };

      const runToolCall = async (tc) => {
        if (ctrl.signal.aborted) throw ctrl.signal.reason || new Error('Đã dừng phiên chạy.');
        const stepEntry = {
          tool: tc.name,
          summary: summarizeArgs(tc.arguments),
          ok: true,
          at: Date.now(),
        };
        let toolOut;
        try {
          toolOut = await executeTool(tc.name, tc.arguments, {
            cwd: effCwd,
            permission: effPerm,
            ceiling,
            touchedFiles: touchedSet,
            execFn,
            gitExecFn,
            rgPath,
            signal: ctrl.signal,
            guard,
            approve: approveAction,
            lang: settingsStore?.get?.()?.language === 'en' ? 'en' : 'vi',
            readSpillFn: (id) => readSpill(sid, id),
          });
        } catch (toolErr) {
          stepEntry.ok = false;
          toolOut = `Error: ${sanitizeErrorText(toolErr, resolved.provider.apiKey)}`;
        }
        return { tc, stepEntry, toolOut };
      };

      const makeOnDelta = (callStart) => (delta) => {
        if (!delta || typeof delta !== 'object') return;
        if (typeof delta.text === 'string') session.text = delta.text;
        if (typeof delta.reasoning === 'string') session.reasoning = delta.reasoning;
        if (delta.usage?.output > 0) {
          const elapsed = Math.max(1, Date.now() - callStart);
          session.latestTps = Number.isFinite(delta.tps) ? delta.tps : Number((delta.usage.output * 1000 / elapsed).toFixed(1));
        }
        session.updatedAt = Date.now();
        saveDisk();
      };

      const stopIfIncomplete = (res, turnStart) => {
        if (res.finishReason !== 'incomplete') return false;
        if (res.text) session.text = res.text;
        if (res.reasoning) session.reasoning = res.reasoning;
        session.status = 'error';
        session.error = 'Phản hồi bị cắt ngang (incomplete); không thực thi công cụ chưa hoàn tất.';
        session.ownerPid = null;
        session.updatedAt = Date.now();
        session.durationMs = Date.now() - turnStart;
        saveDisk();
        return true;
      };

      promise = (async () => {
        const turnStart = Date.now();
        try {
          for (let step = 0; step < stepsLimit; step++) {
            if (ctrl.signal.aborted) throw ctrl.signal.reason || new Error('Đã dừng phiên chạy.');
            compactHistory(session.messages, historyBudget);
            const callStart = Date.now();
            const curSettings = settingsStore?.get?.() || {};
            const allowCustomHeaders = curSettings.externalCustomHeaders !== false;
            const responsesStream = curSettings.externalResponsesStream !== false;
            const providerCfg = allowCustomHeaders ? resolved.provider : { ...resolved.provider, customHeaders: {}, serviceTier: '' };
            const res = await chatFn(providerCfg, {
              autoRetry: curSettings.externalAutoRetry !== false,
              allowCustomHeaders,
              ...(resolved.provider.protocol === 'openai-responses' ? { stream: responsesStream } : {}),
              model: resolved.model,
              messages: session.messages,
              systemPrompt: sysPrompt,
              tools,
              thinkingLevel: effThinking,
              thinkingStyle,
              sessionId: sid,
              promptCacheKey,
              onDelta: makeOnDelta(callStart),
              signal: ctrl.signal,
              timeoutMs: Math.min(180_000, totalTimeout),
            });
            recordStepUsage(res, callStart);
            if (stopIfIncomplete(res, turnStart)) return;

            if (res.toolCalls && res.toolCalls.length > 0 && useTools) {
              session.messages.push({
                role: 'assistant',
                content: res.text || '',
                reasoning: res.reasoning || '',
                toolCalls: res.toolCalls,
              });
              const results = [];
              for (let i = 0; i < res.toolCalls.length;) {
                if (ctrl.signal.aborted) throw ctrl.signal.reason || new Error('Đã dừng phiên chạy.');
                if (READ_ONLY_TOOLS.has(res.toolCalls[i].name)) {
                  let j = i + 1;
                  while (j < res.toolCalls.length && READ_ONLY_TOOLS.has(res.toolCalls[j].name)) j++;
                  const batch = await Promise.all(res.toolCalls.slice(i, j).map(runToolCall));
                  results.push(...batch);
                  i = j;
                } else {
                  results.push(await runToolCall(res.toolCalls[i]));
                  i++;
                }
              }
              for (const { tc, stepEntry, toolOut } of results) {
                session.steps.push(stepEntry);
                if (session.steps.length > MAX_STORED_STEPS) session.steps.splice(0, session.steps.length - MAX_STORED_STEPS);
                const rawOut = String(toolOut ?? '');
                let finalOut = rawOut;
                if (tc.name === 'run_command' || tc.name === 'run_checks' || tc.name === 'apply_edits') {
                  const folded = foldCommandOutput(rawOut, INLINE_CMD_CAP);
                  if (folded.folded) {
                    const spillId = await writeSpill(sid, rawOut);
                    finalOut = `${folded.text}\n[Full output saved: spillId="${spillId}" (${Buffer.byteLength(rawOut, 'utf8')} bytes). Call read_spill(id="${spillId}", query? or startLine/endLine) to inspect.]`;
                  }
                } else {
                  const cap = (tc.name === 'read_file' || tc.name === 'read_files' || tc.name === 'read_spill') ? (MAX_READ_BYTES + 2048) : INLINE_CMD_CAP;
                  if (rawOut.length > cap) {
                    const spillId = await writeSpill(sid, rawOut);
                    finalOut = `${rawOut.slice(0, cap)}\n...[truncated ${rawOut.length - cap} chars; Full output saved: spillId="${spillId}". Call read_spill(id="${spillId}", query? or startLine/endLine) to inspect.]`;
                  }
                }
                session.messages.push({
                  role: 'tool',
                  toolCallId: tc.id,
                  toolName: tc.name,
                  content: finalOut,
                });
              }
              session.touchedFiles = [...touchedSet];
              session.text = '';
              session.reasoning = '';
              session.updatedAt = Date.now();
              saveDisk();
              continue;
            }

            session.messages.push({
              role: 'assistant',
              content: res.text || '',
              reasoning: res.reasoning || '',
            });
            session.text = res.text || '';
            session.reasoning = res.reasoning || '';
            session.status = 'completed';
            session.ownerPid = null;
            session.updatedAt = Date.now();
            session.durationMs = Date.now() - turnStart;
            saveDisk();
            return;
          }

          // Graceful wrap-up: one final synthesis call without tools when stepsLimit is exhausted.
          if (ctrl.signal.aborted) throw ctrl.signal.reason || new Error('Đã dừng phiên chạy.');
          session.messages.push({
            role: 'user',
            content: 'Đã đạt số bước công cụ tối đa. Hãy tổng hợp câu trả lời cuối cùng ngay từ các kết quả công cụ đã thu thập được, không gọi thêm công cụ.',
          });
          compactHistory(session.messages, historyBudget);
          try {
            const wrapStart = Date.now();
            const wrapSettings = settingsStore?.get?.() || {};
            const wrapAllowCustom = wrapSettings.externalCustomHeaders !== false;
            const wrapResponsesStream = wrapSettings.externalResponsesStream !== false;
            const wrapProviderCfg = wrapAllowCustom ? resolved.provider : { ...resolved.provider, customHeaders: {}, serviceTier: '' };
            const wrapRes = await chatFn(wrapProviderCfg, {
              autoRetry: wrapSettings.externalAutoRetry !== false,
              allowCustomHeaders: wrapAllowCustom,
              ...(resolved.provider.protocol === 'openai-responses' ? { stream: wrapResponsesStream } : {}),
              model: resolved.model,
              messages: session.messages,
              systemPrompt: sysPrompt,
              tools,
              toolChoice: tools.length ? 'none' : '',
              thinkingLevel: effThinking,
              thinkingStyle,
              sessionId: sid,
              promptCacheKey,
              onDelta: makeOnDelta(wrapStart),
              signal: ctrl.signal,
              timeoutMs: Math.min(180_000, totalTimeout),
            });
            recordStepUsage(wrapRes, wrapStart);
            if (stopIfIncomplete(wrapRes, turnStart)) return;
            const wrapText = String(wrapRes.text || '').trim();
            if (wrapText) {
              session.messages.push({
                role: 'assistant',
                content: wrapRes.text,
                reasoning: wrapRes.reasoning || '',
              });
              session.text = wrapRes.text;
              if (wrapRes.reasoning) session.reasoning = wrapRes.reasoning;
            } else {
              session.text = session.text || 'Đã đạt số bước công cụ tối đa cho lượt này.';
            }
          } catch (wrapErr) {
            if (ctrl.signal.aborted) throw wrapErr;
            session.status = 'error';
            session.ownerPid = null;
            session.error = `Không thể hoàn tất tổng hợp câu trả lời: ${sanitizeErrorText(wrapErr, resolved.provider.apiKey)}`;
            session.updatedAt = Date.now();
            session.durationMs = Date.now() - turnStart;
            saveDisk();
            return;
          }
          session.status = 'completed';
          session.ownerPid = null;
          session.updatedAt = Date.now();
          session.durationMs = Date.now() - turnStart;
          saveDisk();
        } catch (err) {
          const aborted = ctrl.signal.aborted;
          session.status = aborted ? 'cancelled' : 'error';
          session.ownerPid = null;
          session.error = sanitizeErrorText(err, resolved.provider.apiKey);
          session.updatedAt = Date.now();
          session.durationMs = Date.now() - turnStart;
          saveDisk();
        } finally {
          clearTimeout(timer);
          if (cancelPoll) clearInterval(cancelPoll);
          activeControllers.delete(sid);
        }
      })();

      activeControllers.set(sid, { controller: ctrl, promise });
    } finally {
      starting.delete(reserveKey);
    }

    if (waitUntilDone) {
      await promise;
    } else if (clampedWait > 0) {
      let waitTimer = null;
      try {
        await Promise.race([
          promise,
          new Promise((r) => { waitTimer = setTimeout(r, clampedWait); waitTimer.unref?.(); }),
        ]);
      } finally {
        if (waitTimer) clearTimeout(waitTimer);
      }
    }
    return { ok: true, ...publicSession(memory.get(sid)) };
  }

  function getSession(sessionId) {
    loadDisk();
    const s = memory.get(String(sessionId || '').trim());
    return s ? { ok: true, ...publicSession(s) } : { ok: false, code: 'session-not-found', error: 'Không tìm thấy phiên.' };
  }

  function listSessions() {
    loadDisk();
    return [...memory.values()]
      .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
      .map(publicSession);
  }

  function cancelSession(sessionId) {
    const sid = String(sessionId || '').trim();
    const active = activeControllers.get(sid);
    if (active) {
      active.controller.abort(new Error('Người dùng đã dừng phiên chạy.'));
      return { ok: true, cancelled: true };
    }
    loadDisk();
    const cur = memory.get(sid);
    const flag = cancelFlagPath(sid);
    if (cur && cur.status === 'running' && flag) {
      try {
        fs.mkdirSync(path.dirname(flag), { recursive: true });
        fs.writeFileSync(flag, String(Date.now()), { encoding: 'utf8', mode: 0o600 });
        return { ok: true, cancelled: true, crossProcess: true };
      } catch { /* ignore */ }
    }
    return { ok: true, cancelled: false };
  }

  function deleteSession(sessionId) {
    const sid = String(sessionId || '').trim();
    cancelSession(sid);
    cleanupSessionSpills(sid);
    const removed = memory.delete(sid);
    deletedIds.set(sid, Date.now());
    if (removed || filePath) saveDisk();
    return { ok: true, removed };
  }

  return { ask, runSession, getSession, listSessions, cancelSession, deleteSession, flush };
}

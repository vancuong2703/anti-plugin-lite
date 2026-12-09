// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/external-agent.mjs (lightweight Direct-API agent runner)
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { chatCompletion, sanitizeErrorText } from './ai-provider.mjs';
import { createPathGuard, isInside, realpathLoose } from './path-guard.mjs';
import { powershellPath, taskkillPath } from './winbin.mjs';
import { EXTERNAL_PERMISSIONS, PERM_RANK } from './settings.mjs';
import { createApprovalsStore } from './approvals-store.mjs';

export { EXTERNAL_PERMISSIONS };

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
const MAX_READ_LINES = 400;
const MAX_READ_BYTES = 32 * 1024;
const MAX_TOOL_FILE_BYTES = 2 * 1024 * 1024;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;
const MAX_SEARCH_MATCHES = 80;
const MAX_QUERY_LENGTH = 200;
const MAX_GLOB_LENGTH = 200;
const MAX_WALK_ENTRIES = 20_000;
const MAX_WALK_DEPTH = 12;
const YIELD_EVERY = 256;
const MAX_CMD_OUTPUT = 16 * 1024;
const MAX_HISTORY_MESSAGES = 80;
const MAX_HISTORY_CHARS = 256 * 1024;
const OLD_TOOL_OUTPUT_CHARS = 2 * 1024;
const MAX_STORED_STEPS = 200;
const MAX_POLL_MESSAGES = 40;
const MAX_POLL_CONTENT = 16 * 1024;
const DEFAULT_MAX_STEPS = 16;
const MAX_STEPS_LIMIT = 40;
const DEFAULT_WAIT_MS = 120_000;
const MAX_WAIT_MS = 150_000;
const DEFAULT_TIMEOUT_MS = 1_800_000;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.venv', '__pycache__']);

export const RUNNER_LIMITS = Object.freeze({
  MAX_RUNNING, MAX_TOOL_FILE_BYTES, MAX_WALK_ENTRIES, MAX_WALK_DEPTH, MAX_HISTORY_MESSAGES, MAX_HISTORY_CHARS, MAX_POLL_MESSAGES,
});

const yieldLoop = () => new Promise((r) => setImmediate(r));

export function clampPermission(requested, ceiling) {
  const ceil = EXTERNAL_PERMISSIONS.includes(ceiling) ? ceiling : 'read-only';
  const req = EXTERNAL_PERMISSIONS.includes(requested) ? requested : ceil;
  return PERM_RANK[req] <= PERM_RANK[ceil] ? req : ceil;
}

/**
 * Resolves `relPath` inside `cwd` and returns the real path (I4): both root and target go through
 * realpath, so a symlink/junction inside the workspace cannot lead outside it. For a file that does
 * not exist yet, the nearest existing parent is resolved. `guard` adds the hard denylist.
 */
export function resolveInsideCwd(cwd, relPath = '.', guard = null) {
  if (typeof cwd !== 'string' || !cwd.trim()) throw new Error('Thiếu thư mục làm việc (cwd).');
  let root;
  try { root = (fs.realpathSync.native ?? fs.realpathSync)(path.resolve(cwd)); }
  catch { throw new Error('Không tìm thấy thư mục làm việc (cwd).'); }
  const raw = typeof relPath === 'string' && relPath.trim() ? relPath.trim() : '.';
  if (raw.length > 1024 || /[\x00-\x1f]/.test(raw) || raw.replace(/^[a-zA-Z]:/, '').includes(':')) {
    throw new Error(`Đường dẫn không hợp lệ: ${raw.slice(0, 200)}`);
  }
  // Node writes through \\?\ paths, so device names (NUL, CON, COM1…) and names ending in a dot or
  // space would become real entries Explorer cannot delete (N-m9).
  const badSeg = raw.split(/[\\/]+/).find((seg) => seg && seg !== '.' && seg !== '..'
    && (/[. ]$/.test(seg) || /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\..*)?$/i.test(seg)));
  if (badSeg && !/^[a-zA-Z]:$/.test(badSeg)) throw new Error(`Tên file/thư mục không hợp lệ trên Windows: ${badSeg.slice(0, 80)}`);
  const lexical = path.resolve(root, raw);
  if (!isInside(root, lexical)) throw new Error(`Đường dẫn vượt ra ngoài workspace: ${raw}`);
  let real;
  try { real = realpathLoose(lexical); } catch { throw new Error(`Không truy cập được đường dẫn: ${raw}`); }
  if (!isInside(root, real)) throw new Error(`Đường dẫn trỏ ra ngoài workspace qua liên kết (symlink/junction): ${raw}`);
  if (guard?.deniedPath(real)) throw new Error(`Đường dẫn bị chặn vì lý do an toàn: ${raw}`);
  return real;
}

// Glob -> token list; matched with an O(n*m) DP, so no model-supplied pattern can backtrack (I5).
// `**/` matches zero or more directories, `**` anything, `*` anything except '/', `?` one character.
export function compileGlob(pattern) {
  const p = String(pattern || '**/*').slice(0, MAX_GLOB_LENGTH).replaceAll('\\', '/');
  const tokens = [];
  for (let i = 0; i < p.length; i++) {
    const c = p[i];
    if (c === '*') {
      const globstar = p[i + 1] === '*';
      if (globstar) i++;
      if (globstar && p[i + 1] === '/' && (i - 1 === 0 || p[i - 2] === '/')) {
        i++;
        if (tokens.at(-1)?.t !== 'dirs') tokens.push({ t: 'dirs' });
        continue;
      }
      const prev = tokens.at(-1);
      if (prev && (prev.t === 'star' || prev.t === 'globstar')) { if (globstar) prev.t = 'globstar'; continue; }
      tokens.push({ t: globstar ? 'globstar' : 'star' });
    } else if (c === '?') tokens.push({ t: 'one' });
    else tokens.push({ t: 'lit', c: c.toLowerCase() });
  }
  return tokens;
}

export function globMatch(tokens, str) {
  const s = String(str).toLowerCase().replaceAll('\\', '/');
  const m = tokens.length;
  const empty = (t) => t === 'star' || t === 'globstar' || t === 'dirs';
  let prev = new Uint8Array(m + 1);
  prev[0] = 1;
  for (let j = 1; j <= m; j++) prev[j] = prev[j - 1] && empty(tokens[j - 1].t) ? 1 : 0;
  const acc = new Uint8Array(m + 1); // for 'dirs': OR of dp[k][j-1] over k < i
  for (let i = 1; i <= s.length; i++) {
    const ch = s[i - 1];
    for (let j = 1; j <= m; j++) if (prev[j - 1]) acc[j] = 1;
    const cur = new Uint8Array(m + 1);
    for (let j = 1; j <= m; j++) {
      const tk = tokens[j - 1];
      if (tk.t === 'globstar') cur[j] = cur[j - 1] || prev[j] ? 1 : 0;
      else if (tk.t === 'star') cur[j] = cur[j - 1] || (prev[j] && ch !== '/') ? 1 : 0;
      else if (tk.t === 'dirs') cur[j] = cur[j - 1] || (ch === '/' && acc[j]) ? 1 : 0;
      else if (tk.t === 'one') cur[j] = prev[j - 1];
      else cur[j] = prev[j - 1] && tk.c === ch ? 1 : 0;
    }
    prev = cur;
  }
  return prev[m] === 1;
}

// Bounded, yielding walk (I5): at most MAX_WALK_ENTRIES entries and MAX_WALK_DEPTH levels; links are not followed.
export async function walkWorkspace(root, startDir, visit, { signal, maxEntries = MAX_WALK_ENTRIES, maxDepth = MAX_WALK_DEPTH } = {}) {
  const state = { stop: false, entries: 0, truncated: false };
  const stack = [[startDir, 0]];
  while (stack.length && !state.stop) {
    const [dir, depth] = stack.pop();
    const subdirs = [];
    let handle;
    try { handle = await fs.promises.opendir(dir); } catch { continue; }
    try {
      for await (const ent of handle) {
        if (state.stop) break;
        if (++state.entries > maxEntries) { state.truncated = true; state.stop = true; break; }
        if (state.entries % YIELD_EVERY === 0) {
          await yieldLoop();
          if (signal?.aborted) { state.stop = true; break; }
        }
        if (ent.isDirectory()) {
          if (!SKIP_DIRS.has(ent.name) && depth < maxDepth) subdirs.push(path.join(dir, ent.name));
        } else if (ent.isFile()) {
          const full = path.join(dir, ent.name);
          await visit(full, path.relative(root, full).replace(/\\/g, '/'), state);
        }
      }
    } catch { /* unreadable directory */ } finally {
      if (state.stop) { try { await handle.close(); } catch { /* already closed */ } }
    }
    for (let i = subdirs.length - 1; i >= 0; i--) stack.push([subdirs[i], depth + 1]);
  }
  return state;
}

// Kills the whole process tree on timeout/cancel (M9).
function killTree(child) {
  if (!child?.pid) return;
  if (process.platform === 'win32') {
    try {
      const k = spawn(taskkillPath(), ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      k.on('error', () => { try { child.kill(); } catch { /* gone */ } });
    } catch { try { child.kill(); } catch { /* gone */ } }
  } else {
    try { child.kill('SIGKILL'); } catch { /* gone */ }
  }
}

function defaultExec(command, cwd, timeoutMs, signal) {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const bin = isWin ? powershellPath() : '/bin/sh';
    const args = isWin ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command];
    let out = '';
    let truncated = false;
    let timedOut = false;
    let done = false;
    let child;
    const finish = (code, fallback = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      let text = out;
      if (truncated) text += '\n...[truncated]';
      if (timedOut) text += '\n[timeout: đã dừng lệnh]';
      resolve({ exitCode: Number.isInteger(code) ? code : 1, output: text || fallback || '(no output)' });
    };
    const onAbort = () => killTree(child);
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    try {
      child = spawn(bin, args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { finish(1, e?.message); return; }
    const add = (d) => {
      if (out.length >= MAX_CMD_OUTPUT) { truncated = true; return; }
      out += d;
      if (out.length > MAX_CMD_OUTPUT) { out = out.slice(0, MAX_CMD_OUTPUT); truncated = true; }
    };
    child.stdout?.setEncoding('utf8');
    child.stderr?.setEncoding('utf8');
    child.stdout?.on('data', add);
    child.stderr?.on('data', add);
    child.on('error', (e) => finish(1, e?.message));
    child.on('close', (code) => finish(code));
    if (signal?.aborted) onAbort();
    else signal?.addEventListener?.('abort', onAbort, { once: true });
  });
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
      description: 'Search text across workspace files (case-insensitive literal substring, max 200 chars).',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Literal text to search for' },
          path: { type: 'string', description: 'Optional relative subdirectory' },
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
  ];
  if (canWrite) {
    defs.push(
      {
        name: 'edit_file',
        description: 'Replace an exact text match in an existing workspace file.',
        parameters: {
          type: 'object',
          properties: {
            path: { type: 'string', description: 'Relative file path' },
            target: { type: 'string', description: 'Exact text to replace' },
            replacement: { type: 'string', description: 'Replacement text' },
          },
          required: ['path', 'target', 'replacement'],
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
    defs.push({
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
    });
  }
  return defs;
}

// Folders and files whose contents tools or editors execute (git hooks/config, fsmonitor, editor
// tasks, package-manager rc files): write_file/edit_file never touch them, at any tier (N1).
// Agent/IDE config folders (.gemini, .agent, .claude, .cursor) and MCP/workspace files can declare
// commands an agent or editor will launch, so they are protected too.
const PROTECTED_SEGMENTS = new Set(['.git', '.hg', '.svn', '.husky', '.githooks', '.vscode', '.idea',
  '.gemini', '.agent', '.agents', '.claude', '.cursor']);
const PROTECTED_BASENAMES = new Set(['.gitattributes', '.gitmodules', '.npmrc', '.yarnrc', '.yarnrc.yml', '.envrc',
  '.mcp.json', 'mcp.json']);
const PROTECTED_SUFFIXES = ['.code-workspace'];
const normSeg = (s) => s.replace(/[. ]+$/, '').toLowerCase();

export function isProtectedWritePath(realPath) {
  const segs = String(realPath).split(/[\\/]+/).filter(Boolean);
  if (segs.some((s) => PROTECTED_SEGMENTS.has(normSeg(s)))) return true;
  const base = normSeg(segs.at(-1) || '');
  return PROTECTED_BASENAMES.has(base) || PROTECTED_SUFFIXES.some((x) => base.endsWith(x));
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

async function executeTool(name, args, { cwd, permission, ceiling = permission, touchedFiles, execFn, signal, guard, approve, lang = 'vi' }) {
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
    const root = inside('.');
    const startDir = inside(a.path || '.');
    // Literal, case-insensitive: model-supplied regexes are never compiled (I5).
    const lower = query.toLowerCase();
    const hits = [];
    const st = await walkWorkspace(root, startDir, async (full, rel, state) => {
      try {
        const stat = await fs.promises.stat(full);
        if (stat.size > MAX_SEARCH_FILE_BYTES) return;
        const text = await fs.promises.readFile(full, 'utf8');
        if (!text.toLowerCase().includes(lower)) return;
        const lines = text.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].toLowerCase().includes(lower)) {
            hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
            if (hits.length >= MAX_SEARCH_MATCHES) { state.stop = true; return; }
          }
        }
      } catch { /* skip unreadable */ }
    }, { signal });
    const note = st.truncated ? `\n...[đã dừng sau ${MAX_WALK_ENTRIES} mục]` : '';
    return (hits.join('\n') || '(no matches)') + note;
  }

  if (name === 'read_file') {
    const full = inside(a.path);
    await statFileForTool(full, a.path);
    const text = await fs.promises.readFile(full, 'utf8');
    const lines = text.split(/\r?\n/);
    const start = Math.max(1, Number.isInteger(a.startLine) ? a.startLine : 1);
    const end = Math.min(lines.length, Number.isInteger(a.endLine) ? a.endLine : start + MAX_READ_LINES - 1);
    const slice = lines.slice(start - 1, Math.min(end, start + MAX_READ_LINES - 1))
      .map((l, idx) => `${start + idx}: ${l}`).join('\n');
    return slice.length > MAX_READ_BYTES ? `${slice.slice(0, MAX_READ_BYTES)}\n...[truncated]` : slice;
  }

  if (name === 'edit_file') {
    if (!canWrite) throw new Error('Quyền hiện tại là chỉ đọc (read-only), không thể sửa file.');
    const root = inside('.');
    const full = assertWritable(inside(a.path));
    await statFileForTool(full, a.path);
    const content = await fs.promises.readFile(full, 'utf8');
    const target = String(a.target ?? '');
    if (!target || !content.includes(target)) throw new Error(`Không tìm thấy đoạn text cần thay thế trong ${a.path}.`);
    const replacement = String(a.replacement ?? '');
    const next = content.replace(target, () => replacement);
    if (next.length > MAX_TOOL_FILE_BYTES) throw new Error('Nội dung sau khi sửa quá lớn.');
    const rel = path.relative(root, full).replace(/\\/g, '/');
    if (permission === 'ask') {
      const delLines = countLines(target);
      const addLines = countLines(replacement);
      const deltaBytes = Buffer.byteLength(next, 'utf8') - Buffer.byteLength(content, 'utf8');
      const sign = deltaBytes >= 0 ? `+${deltaBytes}` : String(deltaBytes);
      const detail = lang === 'en'
        ? `${rel} (-${delLines}/+${addLines} lines, ${sign} bytes)`
        : `${rel} (-${delLines}/+${addLines} dòng, ${sign} byte)`;
      await approve({ action: 'write', workspaceRoot: root, detail });
      if (signal?.aborted) throw signal.reason || new Error('Đã dừng phiên chạy.');
      assertWritable(inside(a.path));
    }
    await fs.promises.writeFile(full, next, 'utf8');
    touchedFiles.add(rel);
    return `Updated ${rel}`;
  }

  if (name === 'write_file') {
    if (!canWrite) throw new Error('Quyền hiện tại là chỉ đọc (read-only), không thể ghi file.');
    const content = String(a.content ?? '');
    if (content.length > MAX_TOOL_FILE_BYTES) throw new Error('Nội dung file quá lớn.');
    const root = inside('.');
    const full = assertWritable(inside(a.path));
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
    await fs.promises.writeFile(full, content, 'utf8');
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

  throw new Error(`Công cụ không tồn tại: ${name}`);
}

// Keeps the conversation sent to the provider (and stored) bounded (I6): old tool outputs and
// reasoning are shortened first, then whole oldest turns are dropped at a user-message boundary.
export function compactHistory(messages, { maxMessages = MAX_HISTORY_MESSAGES, maxChars = MAX_HISTORY_CHARS, keepRecent = 8 } = {}) {
  const size = (m) => String(m.content ?? '').length + String(m.reasoning ?? '').length + (m.toolCalls ? JSON.stringify(m.toolCalls).length : 0);
  let total = messages.reduce((acc, m) => acc + size(m), 0);
  for (let i = 0; i < messages.length - keepRecent && total > maxChars; i++) {
    const m = messages[i];
    const before = size(m);
    if (m.role === 'tool' && String(m.content ?? '').length > OLD_TOOL_OUTPUT_CHARS) {
      m.content = `${String(m.content).slice(0, OLD_TOOL_OUTPUT_CHARS)}\n...[đã lược bớt]`;
    }
    if (m.reasoning) m.reasoning = '';
    total += size(m) - before;
  }
  while (messages.length > maxMessages || total > maxChars) {
    let cut = -1;
    for (let i = 1; i < messages.length; i++) if (messages[i].role === 'user') { cut = i; break; }
    if (cut <= 0) break;
    for (const m of messages.splice(0, cut)) total -= size(m);
  }
  return messages;
}

function summarizeArgs(args) {
  if (!args || typeof args !== 'object') return '';
  const pick = args.path || args.pattern || args.query || args.command || '';
  return String(pick).replace(/\s+/g, ' ').trim().slice(0, 100);
}

export function createExternalRunner({
  dataDir,
  providersStore,
  settingsStore,
  chatFn = chatCompletion,
  execFn = defaultExec,
  pathGuard = null,
  approval = null,
  approvalsStore = null,
  saveDebounceMs = SAVE_DEBOUNCE_MS,
} = {}) {
  const filePath = dataDir ? path.join(dataDir, 'external-sessions.json') : null;
  const guard = pathGuard ?? createPathGuard({ dataDir: dataDir || '' });
  const grantsStore = approvalsStore ?? (dataDir ? createApprovalsStore(dataDir) : null);
  const activeControllers = new Map(); // sessionId -> { controller, promise }
  const memory = new Map(); // sessionId -> session object
  const starting = new Set(); // ids (or pending tokens) between the checks and activeControllers.set
  let loadedStamp = '';

  const fileStamp = () => { try { const st = fs.statSync(filePath); return `${st.mtimeMs}:${st.size}`; } catch { return ''; } };

  // Re-reads the file only when it changed on disk (another process wrote it).
  function loadDisk() {
    if (!filePath) return;
    const stamp = fileStamp();
    if (!stamp || stamp === loadedStamp) return;
    loadedStamp = stamp;
    try {
      if (fs.statSync(filePath).size > MAX_DISK_BYTES) return;
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const list = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
      const cutoff = Date.now() - SESSION_RETENTION_MS;
      for (const s of list) {
        if (!s?.sessionId || memory.has(s.sessionId)) continue;
        if ((s.updatedAt || 0) < cutoff && s.status !== 'running') continue;
        // Any session left "running" from a dead process becomes error/interrupted on reload.
        if (s.status === 'running' && !activeControllers.has(s.sessionId)) {
          s.status = 'error';
          s.error = s.error || 'Phiên chạy đã bị ngắt trước khi hoàn tất.';
        }
        if (Array.isArray(s.messages)) compactHistory(s.messages);
        memory.set(s.sessionId, s);
      }
    } catch { /* ignore corrupt disk cache */ }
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
    if (saving) await saving;
    if (!dirty) return;
    dirty = false;
    saving = (async () => {
      try {
        const sessions = trimMemory();
        await fs.promises.mkdir(dataDir, { recursive: true });
        const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
        await fs.promises.writeFile(tmp, JSON.stringify({ version: 1, sessions }), { encoding: 'utf8', mode: 0o600 });
        await fs.promises.rename(tmp, filePath);
        loadedStamp = fileStamp();
      } catch { /* ignore */ }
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

  async function ask({ target, prompt, systemPrompt = '', timeoutMs = 120000 } = {}) {
    const cleanPrompt = typeof prompt === 'string' ? prompt.trim() : '';
    if (!cleanPrompt) return { ok: false, code: 'invalid-prompt', error: 'Thiếu nội dung prompt.' };
    const settings = settingsStore?.get?.() ?? {};
    const ref = String(target || settings.externalDefaultModel || '').trim();
    const resolved = await providersStore.resolveTarget(ref);
    if (!resolved.ok) return resolved;

    const started = Date.now();
    try {
      const res = await chatFn(resolved.provider, {
        model: resolved.model,
        messages: [{ role: 'user', content: cleanPrompt }],
        systemPrompt: String(systemPrompt || ''),
        tools: [],
        timeoutMs: Math.min(300_000, Math.max(5_000, Number(timeoutMs) || 120_000)),
      });
      return {
        ok: true,
        target: resolved.ref,
        providerName: resolved.provider.name,
        model: resolved.model,
        text: res.text,
        reasoning: res.reasoning || '',
        usage: res.usage,
        durationMs: Date.now() - started,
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
    target = '',
    prompt = '',
    cwd = '',
    role = '',
    permission = '',
    maxSteps = DEFAULT_MAX_STEPS,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    waitMs = DEFAULT_WAIT_MS,
    waitOnly = false,
    mode = 'agent',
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
        await Promise.race([
          active.promise,
          new Promise((r) => { const t = setTimeout(r, clampedWait); t.unref?.(); }),
        ]);
      }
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

    // Reserve the id (and a running slot) before the first await, so parallel calls cannot all
    // pass the checks above (N-m3). Everything after the await up to activeControllers.set is sync.
    const reserveKey = cleanSid || `pending:${randomBytes(6).toString('hex')}`;
    starting.add(reserveKey);
    const ref = String(target || existing?.target || settings.externalDefaultModel || '').trim();
    let resolved;
    try { resolved = await providersStore.resolveTarget(ref); } finally { starting.delete(reserveKey); }
    if (!resolved.ok) return resolved;

    if (activeControllers.size >= MAX_RUNNING) {
      return { ok: false, code: 'too-many-running', error: `Đang có quá nhiều phiên chạy cùng lúc (tối đa ${MAX_RUNNING}).` };
    }

    const effMode = mode === 'chat' ? 'chat' : 'agent';
    let effCwd = String(cwd || (inheritCwd ? existing?.cwd : '') || '').trim();
    if (effMode === 'agent' && effCwd) {
      // Hard denylist for every caller (page RPC and MCP): roots, profile/AppData, ~/.gemini, dataDir.
      let real;
      try {
        real = (fs.realpathSync.native ?? fs.realpathSync)(path.resolve(effCwd));
        if (!fs.statSync(real).isDirectory()) throw new Error('not a dir');
      } catch {
        return { ok: false, code: 'cwd-not-found', error: 'Không tìm thấy thư mục làm việc.' };
      }
      if (!path.isAbsolute(effCwd) || guard.deniedWorkdir(real) || guard.deniedWorkdir(path.resolve(effCwd))) {
        return { ok: false, code: 'cwd-denied', error: 'Không cho phép dùng thư mục này làm workspace (ổ đĩa gốc, thư mục người dùng, AppData hoặc ~/.gemini).' };
      }
      effCwd = real;
    }
    const ceiling = EXTERNAL_PERMISSIONS.includes(settings.externalPermission) ? settings.externalPermission : 'ask';
    const effPerm = clampPermission(permission || existing?.permission, ceiling);
    const useTools = effMode === 'agent' && Boolean(effCwd);
    const sid = cleanSid || `ext_${randomBytes(6).toString('hex')}`;
    const now = Date.now();
    const stepsLimit = Math.min(MAX_STEPS_LIMIT, Math.max(1, Number(maxSteps) || DEFAULT_MAX_STEPS));
    const totalTimeout = Math.min(3_600_000, Math.max(5_000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));

    const history = existing ? [...existing.messages] : [];
    history.push({ role: 'user', content: cleanPrompt });
    compactHistory(history);

    const session = {
      sessionId: sid,
      target: resolved.ref,
      providerName: resolved.provider.name,
      model: resolved.model,
      role: String(role || existing?.role || '').slice(0, 80),
      cwd: effCwd,
      mode: effMode,
      permission: effPerm,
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

    const touchedSet = new Set(session.touchedFiles);
    const tools = useTools ? toolDefinitions(effPerm, ceiling) : [];
    const sysPrompt = useTools
      ? `You are a concise, accurate coding agent operating in workspace "${effCwd}" with permission "${effPerm}". Use the provided tools when you need to inspect or edit files. Answer in the user's language.`
      : 'You are a concise, accurate AI assistant. Answer in the user\'s language.';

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

    const promise = (async () => {
      const turnStart = Date.now();
      try {
        for (let step = 0; step < stepsLimit; step++) {
          if (ctrl.signal.aborted) throw ctrl.signal.reason || new Error('Đã dừng phiên chạy.');
          compactHistory(session.messages);
          const res = await chatFn(resolved.provider, {
            model: resolved.model,
            messages: session.messages,
            systemPrompt: sysPrompt,
            tools,
            signal: ctrl.signal,
            timeoutMs: Math.min(180_000, totalTimeout),
          });

          session.usage.input += res.usage?.input || 0;
          session.usage.output += res.usage?.output || 0;
          session.usage.total += res.usage?.total || 0;

          if (res.toolCalls && res.toolCalls.length > 0 && useTools) {
            session.messages.push({
              role: 'assistant',
              content: res.text || '',
              reasoning: res.reasoning || '',
              toolCalls: res.toolCalls,
            });
            for (const tc of res.toolCalls) {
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
                  signal: ctrl.signal,
                  guard,
                  approve: approveAction,
                  lang: settingsStore?.get?.()?.language === 'en' ? 'en' : 'vi',
                });
              } catch (toolErr) {
                stepEntry.ok = false;
                toolOut = `Error: ${sanitizeErrorText(toolErr, resolved.provider.apiKey)}`;
              }
              session.steps.push(stepEntry);
              if (session.steps.length > MAX_STORED_STEPS) session.steps.splice(0, session.steps.length - MAX_STORED_STEPS);
              session.touchedFiles = [...touchedSet];
              session.messages.push({
                role: 'tool',
                toolCallId: tc.id,
                toolName: tc.name,
                content: capText(toolOut ?? '', MAX_READ_BYTES + 1024),
              });
              session.updatedAt = Date.now();
              saveDisk();
            }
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
          session.updatedAt = Date.now();
          session.durationMs = Date.now() - turnStart;
          saveDisk();
          return;
        }
        session.status = 'completed';
        session.text = session.text || 'Đã đạt số bước công cụ tối đa cho lượt này.';
        session.updatedAt = Date.now();
        session.durationMs = Date.now() - turnStart;
        saveDisk();
      } catch (err) {
        const aborted = ctrl.signal.aborted;
        session.status = aborted ? 'cancelled' : 'error';
        session.error = sanitizeErrorText(err, resolved.provider.apiKey);
        session.updatedAt = Date.now();
        session.durationMs = Date.now() - turnStart;
        saveDisk();
      } finally {
        clearTimeout(timer);
        activeControllers.delete(sid);
      }
    })();

    activeControllers.set(sid, { controller: ctrl, promise });

    if (clampedWait > 0) {
      await Promise.race([
        promise,
        new Promise((r) => { const t = setTimeout(r, clampedWait); t.unref?.(); }),
      ]);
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
    return { ok: true, cancelled: false };
  }

  function deleteSession(sessionId) {
    const sid = String(sessionId || '').trim();
    cancelSession(sid);
    const removed = memory.delete(sid);
    if (removed) saveDisk();
    return { ok: true, removed };
  }

  return { ask, runSession, getSession, listSessions, cancelSession, deleteSession, flush };
}

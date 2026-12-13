// Shared zero-dependency workspace primitives and fast main-thread tools.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { createPathGuard, isInside, realpathLoose } from './path-guard.mjs';
import { powershellPath, taskkillPath } from './winbin.mjs';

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

const yieldLoop = () => new Promise((r) => setImmediate(r));
export const isForeignUncPath = (p) => /^[\\/]{2}/.test(String(p)) && !/^[\\/]{2}(?:wsl\$|wsl\.localhost)(?:[\\/]|$)/i.test(String(p));

export function sliceUtf8Bytes(str, maxBytes) {
  const buf = Buffer.from(str, 'utf8');
  if (buf.length <= maxBytes) return { text: str, truncated: false };
  return { text: buf.subarray(0, maxBytes).toString('utf8').replace(/\uFFFD+$/, ''), truncated: true };
}

/**
 * Resolves `relPath` inside `cwd` and returns the real path (I4): both root and target go through
 * realpath, so a symlink/junction inside the workspace cannot lead outside it. For a file that does
 * not exist yet, the nearest existing parent is resolved. `guard` adds the hard denylist.
 */
export function resolveInsideCwd(cwd, relPath = '.', guard = null) {
  if (typeof cwd !== 'string' || !cwd.trim()) throw new Error('Thiếu thư mục làm việc (cwd).');
  if (isForeignUncPath(cwd) || isForeignUncPath(relPath)) throw new Error('Đường dẫn UNC bị chặn vì lý do an toàn.');
  const lexicalTarget = path.resolve(cwd, String(relPath || '.'));
  if (guard?.deniedPath(lexicalTarget)) throw new Error(`Đường dẫn bị chặn vì lý do an toàn: ${String(relPath || '.')}`);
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
export async function walkWorkspace(root, startDir, visit, { signal, guard, maxEntries = MAX_WALK_ENTRIES, maxDepth = MAX_WALK_DEPTH } = {}) {
  const state = { stop: false, entries: 0, truncated: false };
  const stack = [[startDir, 0]];
  while (stack.length && !state.stop) {
    const [dir, depth] = stack.pop();
    if (signal?.aborted) break;
    if (guard) {
      try { resolveInsideCwd(root, dir, guard); } catch { continue; }
    }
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
export function killTree(child) {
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

export function runSpawnedProcess({ bin, args, cwd, timeoutMs, signal, maxBytes, timeoutNote, fallback = '' }) {
  return new Promise((resolve) => {
    let out = '';
    let truncated = false;
    let timedOut = false;
    let done = false;
    let child;
    const finish = (code, errFallback = '') => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
      let text = out;
      if (truncated) text += '\n...[truncated]';
      if (timedOut) text += timeoutNote;
      resolve({ exitCode: Number.isInteger(code) ? code : 1, output: text || errFallback || fallback, timedOut });
    };
    const onAbort = () => killTree(child);
    const timer = setTimeout(() => { timedOut = true; killTree(child); }, timeoutMs);
    try {
      const env = process.env.CI === undefined ? { ...process.env, CI: '1' } : process.env;
      child = spawn(bin, args, { cwd, env, windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e) { finish(1, e?.message); return; }
    const add = (d) => {
      if (out.length >= maxBytes) { truncated = true; return; }
      out += d;
      if (out.length > maxBytes) { out = out.slice(0, maxBytes); truncated = true; }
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

export function defaultExec(command, cwd, timeoutMs, signal) {
  const isWin = process.platform === 'win32';
  const bin = isWin ? powershellPath() : '/bin/sh';
  const args = isWin ? ['-NoProfile', '-NonInteractive', '-Command', command] : ['-c', command];
  return runSpawnedProcess({
    bin,
    args,
    cwd,
    timeoutMs,
    signal,
    maxBytes: MAX_CMD_OUTPUT,
    timeoutNote: '\n[timeout: đã dừng lệnh]',
    fallback: '(no output)',
  });
}

export function defaultGitExec(args, cwd, timeoutMs, signal) {
  return runSpawnedProcess({
    bin: 'git',
    args,
    cwd,
    timeoutMs,
    signal,
    maxBytes: MAX_GIT_OUTPUT,
    timeoutNote: '\n[timeout: đã dừng git]',
    fallback: '',
  });
}

let cachedRgPath;
/**
 * Locates ripgrep (`rg` / `rg.exe`) on PATH or common install locations without spawning a shell.
 */
export function resolveRgPath() {
  if (cachedRgPath !== undefined) return cachedRgPath;
  const binName = process.platform === 'win32' ? 'rg.exe' : 'rg';
  const pathDirs = String(process.env.PATH || '').split(path.delimiter).filter(Boolean);
  const candidates = pathDirs.map((dir) => path.join(dir, binName));
  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      const appBases = [
        path.join(process.env.LOCALAPPDATA, 'Programs', 'Antigravity'),
        path.join(process.env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code'),
      ];
      const pushRgRel = (rootDir) => {
        candidates.push(
          path.join(rootDir, 'resources', 'app', 'node_modules', '@vscode', 'ripgrep', 'bin', 'rg.exe'),
          path.join(rootDir, 'resources', 'app', 'node_modules.asar.unpacked', '@vscode', 'ripgrep', 'bin', 'rg.exe'),
          path.join(rootDir, 'resources', 'app', 'node_modules.asar.unpacked', '@vscode', 'ripgrep-universal', 'bin', `win32-${process.arch}`, 'rg.exe'),
          path.join(rootDir, 'resources', 'app', 'node_modules.asar.unpacked', '@vscode', 'ripgrep-universal', 'bin', 'win32-x64', 'rg.exe'),
        );
      };
      for (const base of appBases) {
        pushRgRel(base);
        try {
          const subs = fs.readdirSync(base, { withFileTypes: true }).filter((d) => d.isDirectory()).slice(0, 6);
          for (const d of subs) pushRgRel(path.join(base, d.name));
        } catch { /* ignore */ }
      }
    }
    if (process.env.ProgramFiles) candidates.push(path.join(process.env.ProgramFiles, 'ripgrep', 'rg.exe'));
    if (process.env.USERPROFILE) candidates.push(path.join(process.env.USERPROFILE, 'scoop', 'shims', 'rg.exe'));
    candidates.push('C:\\ProgramData\\chocolatey\\bin\\rg.exe');
  } else {
    candidates.push('/usr/local/bin/rg', '/opt/homebrew/bin/rg', '/usr/bin/rg');
  }
  for (const cand of candidates) {
    try {
      if (fs.statSync(cand).isFile()) { cachedRgPath = cand; return cand; }
    } catch { /* try next */ }
  }
  cachedRgPath = null;
  return null;
}

function parseBraceQuantifier(pattern, openIdx) {
  const close = pattern.indexOf('}', openIdx + 1);
  if (close <= openIdx + 1) return null;
  const body = pattern.slice(openIdx + 1, close);
  if (!/^\d+(?:,\d*)?$/.test(body)) return null;
  const [minS, maxS] = body.split(',');
  const maxN = maxS === undefined ? Number(minS) : (maxS === '' ? Infinity : Number(maxS));
  return { close, isMulti: maxN > 1 };
}

/**
 * Rejects regex patterns prone to catastrophic backtracking (nested quantifiers, backreferences) (I5).
 */
export function isSafeRegexPattern(pattern) {
  if (typeof pattern !== 'string' || !pattern || pattern.length > MAX_QUERY_LENGTH) return false;
  const stack = [{ hasInnerQuantifier: false }];
  let inCharClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === '\\') {
      const next = pattern[i + 1];
      if (!next) return false;
      if (!inCharClass && ((next >= '1' && next <= '9') || next === 'k')) return false;
      i++;
      continue;
    }
    if (ch === '[' && !inCharClass) { inCharClass = true; continue; }
    if (ch === ']' && inCharClass) { inCharClass = false; continue; }
    if (inCharClass) continue;

    if (ch === '(') {
      stack.push({ hasInnerQuantifier: false });
      continue;
    }
    if (ch === ')') {
      if (stack.length <= 1) return false;
      const frame = stack.pop();
      const next = pattern[i + 1];
      let outerMulti = next === '*' || next === '+';
      if (next === '{') {
        const q = parseBraceQuantifier(pattern, i + 1);
        if (q) outerMulti = q.isMulti;
      }
      if (outerMulti && frame.hasInnerQuantifier) return false;
      stack[stack.length - 1].hasInnerQuantifier ||= frame.hasInnerQuantifier || outerMulti;
      continue;
    }
    if (ch === '*' || ch === '+') {
      const prev = pattern[i - 1];
      const isPossessive = ch === '+' && (prev === '*' || prev === '+' || prev === '?' || prev === '}');
      if (!isPossessive) stack[stack.length - 1].hasInnerQuantifier = true;
      continue;
    }
    if (ch === '?') continue;
    if (ch === '{') {
      const q = parseBraceQuantifier(pattern, i);
      if (q) {
        if (q.isMulti) stack[stack.length - 1].hasInnerQuantifier = true;
        i = q.close;
      }
    }
  }
  return !inCharClass && stack.length === 1;
}

/**
 * Formats a bounded 1-based line slice with exact line counts and continuation footer.
 */
export function formatFileReadSlice({ rel, text, startLine, endLine, maxLines = MAX_READ_LINES, maxBytes = MAX_READ_BYTES }) {
  if (!text) return '(empty file)\n[Lines 0-0 of 0]';
  const lines = String(text).split(/\r?\n/);
  const total = lines.length;
  const start = Math.max(1, Number.isInteger(startLine) ? startLine : 1);
  if (start > total) {
    return `(requested startLine ${start} exceeds file length ${total})\n[Lines ${total}-${total} of ${total}]`;
  }
  const requestedEnd = Number.isInteger(endLine) ? Math.min(total, endLine) : total;
  if (requestedEnd < start) {
    return `(empty range ${start}..${requestedEnd})\n[Lines ${total}-${total} of ${total}]`;
  }
  const limitEnd = Math.min(requestedEnd, start + maxLines - 1);
  const out = [];
  let bytes = 0;
  let shownEnd = start - 1;
  for (let lineNum = start; lineNum <= limitEnd; lineNum++) {
    const formatted = `${lineNum}: ${lines[lineNum - 1]}`;
    const lineBytes = Buffer.byteLength(formatted, 'utf8') + (out.length > 0 ? 1 : 0);
    if (bytes + lineBytes > maxBytes) {
      if (out.length === 0) {
        const budget = Math.max(64, maxBytes - 48);
        let clipped = formatted.slice(0, budget);
        while (Buffer.byteLength(clipped, 'utf8') > budget && clipped.length > 0) clipped = clipped.slice(0, -1);
        out.push(`${clipped} ...[line truncated]`);
        shownEnd = lineNum;
      }
      break;
    }
    out.push(formatted);
    bytes += lineBytes;
    shownEnd = lineNum;
  }
  const footer = shownEnd < total
    ? `[Lines ${start}-${shownEnd} of ${total} | Còn ${total - shownEnd} dòng: gọi read_file(path="${rel}", startLine=${shownEnd + 1})]`
    : `[Lines ${start}-${shownEnd} of ${total}]`;
  return `${out.join('\n')}\n${footer}`;
}

/**
 * Extracts structural symbols and 1-based line numbers from common source/markdown files.
 */
const LANGUAGE_OUTLINE_RULES = Object.freeze({
  '.java': /\b(?:class|interface|enum|record)\s+\w+|^(?:(?:public|private|protected|static|final|abstract|synchronized)\s+)*[\w<>\[\],.?]+\s+\w+\s*\(/,
  '.kt': /\b(?:fun|class|interface|object|typealias|val|var)\s+[\w<]/,
  '.kts': /\b(?:fun|class|object|val|var)\s+\w/,
  '.c': /^(?:typedef\b|struct\b|enum\b|#\s*define\b)|^[\w* &]+\s+\w+\s*\([^;]*\)\s*\{?/,
  '.cpp': /\b(?:class|struct|enum|namespace|template|typedef)\b|^[\w:* &<>]+\s+\w+\s*\([^;]*\)/,
  '.h': /\b(?:class|struct|enum|typedef)\b|^[\w:* &<>]+\s+\w+\s*\(/,
  '.hpp': /\b(?:class|struct|enum|namespace|template|typedef)\b|^[\w:* &<>]+\s+\w+\s*\(/,
  '.cs': /\b(?:class|interface|struct|enum|record|namespace|delegate)\s+\w+|^(?:(?:public|private|protected|internal|static|async|virtual|override)\s+)+[\w<>?\[\]]+\s+\w+\s*\(/,
  '.php': /\b(?:function|class|interface|trait|enum)\s+\w+/,
  '.rb': /^(?:def|class|module|attr_reader|attr_accessor)\s+\w/,
  '.swift': /\b(?:func|class|struct|enum|protocol|extension|typealias)\s+\w+/,
  '.sh': /^(?:function\s+\w+|[\w-]+\s*\(\s*\))/,
  '.bash': /^(?:function\s+\w+|[\w-]+\s*\(\s*\))/,
  '.zsh': /^(?:function\s+\w+|[\w-]+\s*\(\s*\))/,
  '.ps1': /^(?:function|filter|class|enum)\s+[\w-]+/i,
  '.css': /^[^{};]+\s*\{|^@(?:media|keyframes|supports|layer)\b/,
  '.html': /<(?:html|head|title|body|main|section|article|header|footer|nav|h[1-6]|template|script|style)\b/i,
  '.json': /^"[^"\n]+"\s*:/,
  '.yaml': /^[\w.-]+\s*:/,
  '.yml': /^[\w.-]+\s*:/,
});

export function outlineFileText(rel, text) {
  const lines = text ? String(text).split(/\r?\n/) : [];
  const header = `[Outline of ${rel} (${lines.length} lines)]`;
  if (!lines.length) return `${header}\n(no symbols found)`;

  const ext = path.extname(rel).toLowerCase();
  const isMd = ext === '.md' || ext === '.mdx' || ext === '.markdown';
  const isPy = ext === '.py' || ext === '.pyw';
  const isGo = ext === '.go';
  const isRs = ext === '.rs';
  const entries = [];
  let inFence = false;

  const capSig = (s) => {
    const clean = s.trim().replace(/\s*\{$/, '');
    return clean.length > 160 ? `${clean.slice(0, 157)}...` : clean;
  };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i].slice(0, 500);
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const lineNum = i + 1;

    if (isMd) {
      if (/^(?:```|~~~)/.test(trimmed)) { inFence = !inFence; continue; }
      if (inFence) continue;
      const m = /^(#{1,3})\s+(.+)$/.exec(trimmed);
      if (m) entries.push(`${lineNum}: ${m[1]} ${capSig(m[2])}`);
      continue;
    }
    if (isPy) {
      if (/^@[A-Za-z_][\w.]*(?:\([^)]*\))?/.test(trimmed)) entries.push(`${lineNum}: ${capSig(trimmed)}`);
      else if (/^(?:async\s+def|def|class)\s+[A-Za-z_][\w]*/.test(trimmed)) entries.push(`${lineNum}: ${capSig(trimmed.replace(/:$/, ''))}`);
      continue;
    }
    if (isGo) {
      if (/^func\s+(?:\([^)]+\)\s+)?[A-Za-z_]\w*/.test(trimmed) || /^type\s+[A-Za-z_]\w*\s+(?:struct|interface)\b/.test(trimmed)) {
        entries.push(`${lineNum}: ${capSig(trimmed)}`);
      }
      continue;
    }
    if (isRs) {
      if (/^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:struct|enum|trait|impl|fn|mod)\b/.test(trimmed)) {
        entries.push(`${lineNum}: ${capSig(trimmed)}`);
      }
      continue;
    }
    const languageRule = LANGUAGE_OUTLINE_RULES[ext];
    if (languageRule) {
      if (languageRule.test(trimmed)) entries.push(`${lineNum}: ${capSig(trimmed)}`);
      continue;
    }
    // Default / JS / TS / JSX / TSX
    if (trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*')) continue;
    if (
      /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?function\*?\s+[A-Za-z_$][\w$]*/.test(trimmed)
      || /^(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+)?class\s+[A-Za-z_$][\w$]*/.test(trimmed)
      || /^(?:export\s+)?(?:declare\s+)?(?:interface|type|enum)\s+[A-Za-z_$][\w$]*/.test(trimmed)
      || /^(?:export\s+)?const\s+[A-Za-z_$][\w$]*(?:\s*:[^=\n]{1,80})?\s*=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)(?:\s*:[^=\n]{1,80})?\s*=>/.test(trimmed)
    ) {
      entries.push(`${lineNum}: ${capSig(trimmed)}`);
    }
  }

  if (!entries.length) return `${header}\n(no symbols found)`;
  const maxEntries = 300;
  if (entries.length > maxEntries) {
    return `${header}\n${entries.slice(0, maxEntries).join('\n')}\n...[truncated: ${entries.length - maxEntries} more symbols]`;
  }
  return `${header}\n${entries.join('\n')}`;
}

const ERROR_LINE_RE = /\b(error|fail(?:ed|ure)?|exception|traceback|assertionerror|typeerror|syntaxerror|referenceerror|panic|err!|fatal)\b|^\s*(?:✗|×|✖|FAIL\b)/i;

export function foldCommandOutput(rawText, maxChars = INLINE_CMD_CAP) {
  const text = String(rawText ?? '');
  if (text.length <= maxChars) return { text, folded: false };
  const lines = text.split(/\r?\n/);
  const headEnd = Math.min(25, lines.length);
  const tailStart = Math.max(headEnd, lines.length - 35);
  const kept = new Set();
  for (let i = 0; i < headEnd; i++) kept.add(i);
  let errBudget = 50;
  for (let i = headEnd; i < tailStart && errBudget > 0; i++) {
    if (ERROR_LINE_RE.test(lines[i])) {
      kept.add(i);
      errBudget--;
      if (i + 1 < tailStart && errBudget > 0) {
        kept.add(i + 1);
        errBudget--;
      }
    }
  }
  for (let i = tailStart; i < lines.length; i++) kept.add(i);
  const sorted = [...kept].sort((a, b) => a - b);
  const parts = [];
  let prev = -1;
  for (const idx of sorted) {
    if (prev >= 0 && idx > prev + 1) {
      parts.push(`...[omitted ${idx - prev - 1} lines]...`);
    }
    parts.push(lines[idx]);
    prev = idx;
  }
  let out = parts.join('\n');
  if (out.length > maxChars) {
    const marker = `\n...[folded ${text.length - maxChars} chars]...\n`;
    const budget = Math.max(0, maxChars - marker.length);
    const keepHead = Math.floor(budget * 0.5);
    const keepTail = budget - keepHead;
    out = keepTail > 0
      ? `${out.slice(0, keepHead)}${marker}${out.slice(-keepTail)}`
      : out.slice(0, maxChars);
  }
  return { text: out, folded: true };
}

export function parseFilePathSpec(spec) {
  const raw = typeof spec === 'string' ? spec.trim() : '';
  const m = /^(.*)#L(\d+)(?:-L?(\d+))?$/i.exec(raw);
  if (!m) return { filePath: raw, startLine: 1, endLine: 0 };
  const startLine = Math.max(1, Number(m[2]) || 1);
  const endLine = m[3] ? Math.max(startLine, Number(m[3]) || startLine) : startLine + 120;
  return { filePath: m[1].trim(), startLine, endLine };
}

export async function loadAttachedFiles(filePaths, { guard, cwd = '' } = {}) {
  if (!Array.isArray(filePaths) || !filePaths.length) return '';
  const specs = filePaths.slice(0, MAX_ATTACHED_FILES);
  const realCwd = cwd ? realpathLoose(path.resolve(cwd)) : '';
  const blocks = [];
  let totalBytes = 0;
  for (const rawSpec of specs) {
    const { filePath, startLine, endLine } = parseFilePathSpec(rawSpec);
    if (!filePath || !path.isAbsolute(filePath)) {
      throw new Error(`filePaths yêu cầu đường dẫn tuyệt đối: ${rawSpec}`);
    }
    // Check UNC and protected paths BEFORE touching the filesystem (prevents Windows SMB/NTLM leaks).
    if (isForeignUncPath(filePath) || guard?.deniedPath?.(filePath) || guard?.deniedPath?.(path.resolve(filePath))) {
      throw new Error(`Không được phép đọc file nhạy cảm/ngoài phạm vi: ${path.basename(filePath)}`);
    }
    const resolved = realpathLoose(path.resolve(filePath));
    if (isForeignUncPath(resolved) || guard?.deniedPath?.(resolved)) {
      throw new Error(`Không được phép đọc file nhạy cảm/ngoài phạm vi: ${path.basename(resolved)}`);
    }
    if (realCwd && !isInside(realCwd, resolved)) {
      throw new Error(`filePaths phải nằm trong workspace hiện tại: ${path.basename(resolved)}`);
    }
    const segs = resolved.split(/[\\/]+/).filter(Boolean);
    const base = path.basename(resolved);
    if (isProtectedWritePath(resolved) || SENSITIVE_ATTACH_RE.test(base) || segs.slice(0, -1).some((s) => SENSITIVE_DIR_RE.test(s))) {
      throw new Error(`Không được phép đính kèm file cấu hình/bí mật: ${base}`);
    }
    let st;
    try { st = await fs.promises.stat(resolved); } catch {
      throw new Error(`Không tìm thấy file đính kèm: ${filePath}`);
    }
    if (!st.isFile() || st.size > MAX_TOOL_FILE_BYTES) {
      throw new Error(`File đính kèm không hợp lệ hoặc quá lớn: ${base}`);
    }
    const raw = await fs.promises.readFile(resolved, 'utf8');
    if (raw.includes('\u0000')) continue;
    const allLines = raw.split(/\r?\n/);
    const s = Math.min(allLines.length, Math.max(1, startLine));
    const e = endLine > 0 ? Math.min(allLines.length, Math.max(s, endLine)) : Math.min(allLines.length, s + MAX_READ_LINES - 1);
    let body = allLines.slice(s - 1, e).map((l, i) => `${s + i}: ${l}`).join('\n');
    let truncated = e < allLines.length;
    const fileCut = sliceUtf8Bytes(body, MAX_ATTACHED_FILE_BYTES);
    if (fileCut.truncated) { body = fileCut.text; truncated = true; }
    const remaining = MAX_ATTACHED_TOTAL_BYTES - totalBytes;
    if (remaining <= 256) break;
    const totalCut = sliceUtf8Bytes(body, remaining);
    if (totalCut.truncated) { body = totalCut.text; truncated = true; }
    totalBytes += Buffer.byteLength(body, 'utf8');
    blocks.push(`--- ${filePath} (lines ${s}-${e}/${allLines.length}${truncated ? ', truncated' : ''}) ---\n${body}`);
  }
  return blocks.length ? `<attached_files>\n${blocks.join('\n\n')}\n</attached_files>` : '';
}

export async function buildWorkspaceSnapshot(cwd, { gitExecFn = defaultGitExec, signal } = {}) {
  if (!cwd) return '';
  try {
    const sections = [];
    const topEntries = [];
    try {
      const dirents = await fs.promises.readdir(cwd, { withFileTypes: true });
      dirents.sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name));
      for (const d of dirents) {
        if (SKIP_DIRS.has(d.name)) continue;
        if (d.isDirectory()) {
          let sub = '';
          try {
            const kids = (await fs.promises.readdir(path.join(cwd, d.name)))
              .filter((k) => !SKIP_DIRS.has(k))
              .slice(0, 6);
            if (kids.length) sub = ` (${kids.join(', ')})`;
          } catch { /* ignore */ }
          topEntries.push(`${d.name}/${sub}`);
        } else {
          topEntries.push(d.name);
        }
        if (topEntries.length >= 28) break;
      }
    } catch { /* ignore */ }
    if (topEntries.length) sections.push(`Tree: ${topEntries.join(', ')}`);

    try {
      const pkgPath = path.join(cwd, 'package.json');
      const st = await fs.promises.stat(pkgPath);
      if (st.isFile() && st.size <= 256 * 1024) {
        const pkg = JSON.parse(await fs.promises.readFile(pkgPath, 'utf8'));
        const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? Object.keys(pkg.scripts).slice(0, 15) : [];
        if (scripts.length) sections.push(`npm scripts: ${scripts.join(', ')}`);
      }
    } catch { /* ignore */ }

    try {
      if (fs.existsSync(path.join(cwd, '.git'))) {
        const g = await gitExecFn(['status', '-sb'], cwd, 2000, signal);
        if (g?.exitCode === 0 && g.output?.trim()) {
          const gLines = g.output.trim().split(/\r?\n/).slice(0, 12);
          sections.push(`Git:\n${gLines.join('\n')}`);
        }
      }
    } catch { /* ignore */ }

    const out = sections.join('\n');
    return out.length > SNAPSHOT_MAX_CHARS ? `${out.slice(0, SNAPSHOT_MAX_CHARS)}\n...[truncated]` : out;
  } catch {
    return '';
  }
}

export function searchSpillContent(rawText, { query = '', startLine = 1, endLine = 0, maxChars = INLINE_CMD_CAP } = {}) {
  const lines = String(rawText ?? '').split(/\r?\n/);
  const cleanQuery = typeof query === 'string' ? query.trim() : '';
  if (cleanQuery) {
    let matches = [];
    // Primary: zero-dependency built-in node:sqlite FTS5 search
    const tokens = cleanQuery.split(/\s+/).map((t) => t.replace(/"/g, '').trim()).filter(Boolean).slice(0, 8);
    if (tokens.length && typeof DatabaseSync === 'function') {
      let db;
      try {
        db = new DatabaseSync(':memory:');
        db.exec('CREATE VIRTUAL TABLE spill_lines USING fts5(line_no UNINDEXED, content)');
        const ins = db.prepare('INSERT INTO spill_lines(line_no, content) VALUES (?, ?)');
        for (let i = 0; i < lines.length; i++) {
          if (lines[i]) ins.run(i + 1, lines[i]);
        }
        const ftsExpr = tokens.map((t) => `"${t}"`).join(' ');
        const rows = db.prepare('SELECT line_no, content FROM spill_lines WHERE spill_lines MATCH ? LIMIT 60').all(ftsExpr);
        matches = rows.map((r) => `${r.line_no}: ${r.content}`);
      } catch {
        matches = [];
      } finally {
        try { db?.close(); } catch { /* ignore */ }
      }
    }
    // Fallback: case-insensitive substring scan (handles punctuation/regex-like queries)
    if (!matches.length) {
      const needle = cleanQuery.toLowerCase();
      for (let i = 0; i < lines.length && matches.length < 60; i++) {
        if (lines[i].toLowerCase().includes(needle)) matches.push(`${i + 1}: ${lines[i]}`);
      }
    }
    if (!matches.length) return `No matches for "${cleanQuery}" in ${lines.length} lines.`;
    const out = `Matches (${matches.length} / ${lines.length} lines):\n${matches.join('\n')}`;
    return out.length > maxChars ? `${out.slice(0, maxChars)}\n...[truncated]` : out;
  }
  const s = Math.min(Math.max(1, Number(startLine) || 1), Math.max(1, lines.length));
  const e = endLine > 0 ? Math.min(lines.length, Math.max(s, Number(endLine))) : Math.min(lines.length, s + 199);
  const body = lines.slice(s - 1, e).map((l, i) => `${s + i}: ${l}`).join('\n');
  const out = `Lines ${s}-${e} of ${lines.length}:\n${body}`;
  return out.length > maxChars ? `${out.slice(0, maxChars)}\n...[truncated]` : out;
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

// ---------------------------------------------------------------------------
// Fast main-thread workspace tools (strict UTF-8 byte budget <= FAST_CAP_BYTES)
// ---------------------------------------------------------------------------

export const FAST_CAP_BYTES = 8800;

const READ_ONLY_GIT_SUBS = new Set(['status', 'diff', 'log', 'branch', 'show', 'blame']);
const READ_ONLY_BRANCH_FLAGS = new Set([
  '--list', '-l', '--all', '-a', '--remotes', '-r', '--show-current',
  '-v', '-vv', '--verbose', '--no-color', '--merged', '--no-merged', '--contains', '--no-contains',
]);
const FORBIDDEN_GIT_FLAGS = new Set([
  '-c', '--config-env', '--exec', '--upload-pack', '--receive-pack', '--output',
  '--ext-diff', '--textconv', '-D', '-d', '-M', '-m', '-C', '-f', '--force',
  '--delete', '--move', '--copy', '--set-upstream-to', '--unset-upstream', '--edit-description',
]);

function normalizeCap(maxBytes) {
  const n = Number(maxBytes);
  return Number.isFinite(n) && n >= 256 ? Math.floor(n) : FAST_CAP_BYTES;
}

export function enforceUtf8Cap(str, maxBytes = FAST_CAP_BYTES) {
  const cap = normalizeCap(maxBytes);
  const text = String(str ?? '');
  if (Buffer.byteLength(text, 'utf8') <= cap) return text;
  const footer = '\n...[truncated to byte budget]';
  const footerBytes = Buffer.byteLength(footer, 'utf8');
  if (cap <= footerBytes + 8) return sliceUtf8Bytes(text, cap).text;
  const clipped = sliceUtf8Bytes(text, cap - footerBytes).text;
  return `${clipped}${footer}`;
}

export function assertSafeWorkdir(cwd, guard = null) {
  if (typeof cwd !== 'string' || !cwd.trim()) throw new Error('Thiếu thư mục làm việc (cwd).');
  if (isForeignUncPath(cwd)) throw new Error('Đường dẫn UNC bị chặn vì lý do an toàn.');
  const resolved = path.resolve(cwd);
  if (guard?.deniedWorkdir?.(cwd) || guard?.deniedWorkdir?.(resolved)) {
    throw new Error('Thư mục làm việc bị chặn vì lý do an toàn.');
  }
  let real;
  try {
    real = (fs.realpathSync.native ?? fs.realpathSync)(resolved);
  } catch {
    throw new Error('Không tìm thấy thư mục làm việc (cwd).');
  }
  let st;
  try { st = fs.statSync(real); } catch { throw new Error('Không tìm thấy thư mục làm việc (cwd).'); }
  if (!st.isDirectory()) throw new Error('Thư mục làm việc (cwd) không phải thư mục.');
  if (guard?.deniedWorkdir?.(real)) throw new Error('Thư mục làm việc bị chặn vì lý do an toàn.');
  return real;
}

async function runWithConcurrency(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const count = Math.max(1, Math.min(limit, items.length || 1));
  await Promise.all(Array.from({ length: count }, async () => {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await worker(items[idx], idx);
    }
  }));
  return results;
}

function isLikelyBinaryBuffer(buf) {
  const len = Math.min(buf.length, 4096);
  for (let i = 0; i < len; i++) {
    if (buf[i] === 0) return true;
  }
  return false;
}

function escapeRegex(s) {
  return String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function toRelPosix(root, real) {
  return path.relative(root, real).replaceAll('\\', '/') || '.';
}

function joinWithFairBudget(sections, maxBytes, header = '') {
  const cap = normalizeCap(maxBytes);
  const head = header ? `${header}\n` : '';
  const headBytes = Buffer.byteLength(head, 'utf8');
  if (!sections.length) return enforceUtf8Cap(head.trimEnd(), cap);
  const sep = '\n\n';
  const sepBytes = Buffer.byteLength(sep, 'utf8');
  const avail = Math.max(128, cap - headBytes - sepBytes * Math.max(0, sections.length - 1));
  const perItem = Math.max(120, Math.floor(avail / sections.length));
  let carry = 0;
  const fitted = [];
  for (let i = 0; i < sections.length; i++) {
    const raw = String(sections[i] ?? '');
    const budget = perItem + carry;
    const rawBytes = Buffer.byteLength(raw, 'utf8');
    if (rawBytes <= budget) {
      fitted.push(raw);
      carry = budget - rawBytes;
    } else {
      fitted.push(enforceUtf8Cap(raw, budget));
      carry = 0;
    }
  }
  return enforceUtf8Cap(`${head}${fitted.join(sep)}`, cap);
}

export async function quickOutline({
  cwd,
  paths,
  maxFiles = 40,
  maxBytes = FAST_CAP_BYTES,
  guard = null,
  signal,
} = {}) {
  const root = assertSafeWorkdir(cwd, guard);
  if (!Array.isArray(paths) || paths.length === 0) {
    throw new Error('quick_outline cần mảng paths gồm 1..40 mục.');
  }
  const fileLimit = Math.min(Math.max(1, Number(maxFiles) || 40), 40);
  const resolvedList = [];
  const seen = new Set();

  for (const rawSpec of paths) {
    if (resolvedList.length >= fileLimit) break;
    if (typeof rawSpec !== 'string' || !rawSpec.trim()) continue;
    const spec = rawSpec.trim();
    if (/[*?]/.test(spec)) {
      const tokens = compileGlob(spec);
      await walkWorkspace(root, root, (real, rel, walkState) => {
        if (resolvedList.length >= fileLimit) { walkState.stop = true; return; }
        if (!globMatch(tokens, rel)) return;
        const key = process.platform === 'win32' ? real.toLowerCase() : real;
        if (seen.has(key)) return;
        seen.add(key);
        resolvedList.push({ rel, real });
      }, { signal, guard });
    } else {
      const real = resolveInsideCwd(root, spec, guard);
      const key = process.platform === 'win32' ? real.toLowerCase() : real;
      if (seen.has(key)) continue;
      seen.add(key);
      resolvedList.push({ rel: toRelPosix(root, real), real });
    }
  }

  if (!resolvedList.length) {
    return enforceUtf8Cap('[quick_outline: 0 files matched]', maxBytes);
  }

  const sections = await runWithConcurrency(resolvedList, 6, async ({ rel, real }) => {
    if (signal?.aborted) throw new Error('Đã hủy tác vụ.');
    let st;
    try { st = fs.statSync(real); } catch { return `[Outline of ${rel}]\n(not found)`; }
    if (!st.isFile()) return `[Outline of ${rel}]\n(not a file)`;
    if (st.size > MAX_TOOL_FILE_BYTES) return `[Outline of ${rel}]\n(skipped: file > 2MB)`;
    const buf = await fs.promises.readFile(real);
    if (isLikelyBinaryBuffer(buf)) return `[Outline of ${rel}]\n(skipped: binary file)`;
    return outlineFileText(rel, buf.toString('utf8'));
  });

  return joinWithFairBudget(sections, maxBytes, `[quick_outline: ${resolvedList.length} file(s)]`);
}

export async function readSlices({
  cwd,
  slices,
  maxSlices = 20,
  concurrency = 6,
  maxBytes = FAST_CAP_BYTES,
  guard = null,
  signal,
} = {}) {
  const root = assertSafeWorkdir(cwd, guard);
  if (!Array.isArray(slices) || slices.length === 0 || slices.length > maxSlices) {
    throw new Error(`read_slices cần mảng slices gồm 1..${maxSlices} mục.`);
  }
  const cap = normalizeCap(maxBytes);
  const perSliceCap = Math.max(256, Math.floor((cap - 128) / slices.length));
  const preSliceCap = Math.min(cap, Math.max(perSliceCap * 2, 3200));

  const sections = await runWithConcurrency(slices, Math.max(1, Math.min(concurrency, 10)), async (item) => {
    if (signal?.aborted) throw new Error('Đã hủy tác vụ.');
    if (!item || typeof item.path !== 'string' || !item.path.trim()) {
      return '[read_slices: invalid slice path]';
    }
    const real = resolveInsideCwd(root, item.path.trim(), guard);
    const rel = toRelPosix(root, real);
    let st;
    try { st = fs.statSync(real); } catch { return `[${rel}: not found]`; }
    if (!st.isFile()) return `[${rel}: not a file]`;
    if (st.size > MAX_TOOL_FILE_BYTES) return `[${rel}: skipped (>2MB)]`;
    const buf = await fs.promises.readFile(real);
    if (isLikelyBinaryBuffer(buf)) return `[${rel}: skipped (binary)]`;
    const startLine = Number.isFinite(Number(item.startLine)) && Number(item.startLine) > 0
      ? Math.floor(Number(item.startLine)) : 1;
    const endLine = Number.isFinite(Number(item.endLine)) && Number(item.endLine) > 0
      ? Math.floor(Number(item.endLine)) : undefined;
    return formatFileReadSlice({
      rel,
      text: buf.toString('utf8'),
      startLine,
      endLine,
      maxLines: MAX_READ_LINES,
      maxBytes: preSliceCap,
    });
  });

  return joinWithFairBudget(sections, cap, `[read_slices: ${slices.length} slice(s)]`);
}

function fuzzyTokensMatch(haystackLower, tokens) {
  if (!tokens.length) return false;
  if (tokens.length === 1) {
    const q = tokens[0];
    if (haystackLower.includes(q)) return true;
    // Bounded subsequence match for short tokens
    if (q.length > 32) return false;
    let qi = 0;
    for (let i = 0; i < haystackLower.length && qi < q.length; i++) {
      if (haystackLower[i] === q[qi]) qi++;
    }
    return qi === q.length;
  }
  return tokens.every((t) => haystackLower.includes(t));
}

function normalizeExecResult(res) {
  const code = Number.isInteger(res?.exitCode)
    ? res.exitCode
    : (Number.isInteger(res?.code) ? res.code : 1);
  const text = typeof res?.output === 'string'
    ? res.output
    : `${res?.stdout || ''}${res?.stderr ? `\n${res.stderr}` : ''}`;
  return { code, text, timedOut: Boolean(res?.timedOut) };
}

async function runSingleSearchQuery(root, q, { guard, gitExecFn, signal }) {
  const type = String(q?.type || 'text').trim().toLowerCase();
  const query = String(q?.query ?? '').trim().slice(0, MAX_QUERY_LENGTH);
  const subPath = q?.path ? resolveInsideCwd(root, String(q.path), guard) : root;
  const globStr = typeof q?.glob === 'string' && q.glob.trim() ? q.glob.trim().slice(0, MAX_GLOB_LENGTH) : '';

  if (type === 'git') {
    const sub = String(q?.subcommand || query.split(/\s+/)[0] || 'status').trim().toLowerCase();
    if (!READ_ONLY_GIT_SUBS.has(sub)) {
      return `[git ${sub}] bị chặn: chỉ cho phép các lệnh git chỉ đọc (${[...READ_ONLY_GIT_SUBS].join(', ')}).`;
    }
    const rawArgs = Array.isArray(q?.args)
      ? q.args.map((a) => String(a))
      : query.split(/\s+/).slice(1).filter(Boolean);
    for (const a of rawArgs) {
      const flag = a.split('=')[0];
      if ((sub === 'branch' && !READ_ONLY_BRANCH_FLAGS.has(a) && !/^--(?:color|sort|format|abbrev)=.+$/.test(a))
        || FORBIDDEN_GIT_FLAGS.has(flag) || FORBIDDEN_GIT_FLAGS.has(a)) {
        return `[git ${sub}] bị chặn: tham số không an toàn (${a}).`;
      }
      if (isForeignUncPath(a)) return `[git ${sub}] bị chặn: đường dẫn UNC.`;
    }
    const res = await gitExecFn([sub, ...rawArgs.slice(0, 12)], root, 15000, signal);
    const { text } = normalizeExecResult(res);
    const body = (text || '(no output)').trim();
    return `[git ${sub}]\n${body}`;
  }

  if (type === 'glob') {
    const pat = query || globStr || '**/*';
    const tokens = compileGlob(pat);
    const hits = [];
    await walkWorkspace(root, subPath, (_real, rel, walkState) => {
      if (hits.length >= 120) { walkState.stop = true; return; }
      if (globMatch(tokens, rel)) hits.push(rel);
    }, { signal, guard });
    hits.sort();
    return `[glob ${pat}] (${hits.length} file(s))\n${hits.length ? hits.join('\n') : '(no matches)'}`;
  }

  if (type === 'fuzzy') {
    if (!query) return '[fuzzy] thiếu query.';
    const tokens = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 6);
    const pathHits = [];
    const lineHits = [];
    let filesScanned = 0;
    const globTok = globStr ? compileGlob(globStr) : null;
    await walkWorkspace(root, subPath, (real, rel, walkState) => {
      if (filesScanned >= 1500 || (pathHits.length >= 30 && lineHits.length >= 30)) { walkState.stop = true; return; }
      if (globTok && !globMatch(globTok, rel)) return;
      filesScanned++;
      if (pathHits.length < 30 && fuzzyTokensMatch(rel.toLowerCase(), tokens)) {
        pathHits.push(rel);
      }
      if (lineHits.length < 30) {
        try {
          const st = fs.statSync(real);
          if (st.size > MAX_SEARCH_FILE_BYTES) return;
          const buf = fs.readFileSync(real);
          if (isLikelyBinaryBuffer(buf)) return;
          const lines = buf.toString('utf8').split(/\r?\n/);
          for (let i = 0; i < lines.length && lineHits.length < 30; i++) {
            const line = lines[i].slice(0, 300);
            if (fuzzyTokensMatch(line.toLowerCase(), tokens)) {
              lineHits.push(`${rel}:${i + 1}: ${line.trim()}`);
            }
          }
        } catch { /* ignore unreadable */ }
      }
    }, { signal, guard });
    const out = [];
    if (pathHits.length) out.push(`Paths:\n${pathHits.join('\n')}`);
    if (lineHits.length) out.push(`Lines:\n${lineHits.join('\n')}`);
    return `[fuzzy ${query}]\n${out.length ? out.join('\n') : '(no matches)'}`;
  }

  if (!query) return `[${type}] thiếu query.`;

  let effectivePattern = query;
  let useRegex = type === 'regex';
  if (type === 'symbol') {
    const sym = escapeRegex(query);
    effectivePattern = `(?:\\b(?:function|class|interface|type|const|let|var|def|fn|struct|impl|enum|trait|func|record|protocol|module|filter)\\b[^\\n]{0,40}\\b${sym}\\b|\\b${sym}\\s*=\\s*(?:async\\s*)?(?:function|\\())`;
    useRegex = true;
  } else if (type === 'related') {
    const base = path.basename(query).replace(/\.[^.]+$/, '');
    const stem = escapeRegex(base || query);
    effectivePattern = `(?:import|require|from|include|using)[^\\n]{0,160}${stem}`;
    useRegex = true;
  } else if (type === 'regex') {
    if (!isSafeRegexPattern(query)) {
      return `[regex ${query}] bị chặn: biểu thức regex không an toàn (nguy cơ ReDoS).`;
    }
  } else if (type !== 'text') {
    return `[${type}] loại truy vấn không hợp lệ.`;
  }

  const rgPath = resolveRgPath();
  if (rgPath) {
    const rgArgs = [
      '--no-heading', '--line-number', '--color=never',
      '--max-count=20', '--max-filesize=512K',
      ...(useRegex ? [] : ['-F']),
      ...(globStr ? ['--glob', globStr] : []),
      '--', effectivePattern, subPath,
    ];
    const res = await runSpawnedProcess({
      bin: rgPath,
      args: rgArgs,
      cwd: root,
      timeoutMs: 12000,
      signal,
      maxBytes: 32 * 1024,
      timeoutNote: '[rg timeout]',
    });
    const { text: rgText } = normalizeExecResult(res);
    const rawLines = rgText.split(/\r?\n/).filter(Boolean).slice(0, MAX_SEARCH_MATCHES);
    const cleaned = rawLines.map((l) => {
      if (l.toLowerCase().startsWith(root.toLowerCase())) {
        return l.slice(root.length).replace(/^[\\/]+/, '').replaceAll('\\', '/');
      }
      return l;
    });
    return `[${type} ${query}] (${cleaned.length} hit(s))\n${cleaned.length ? cleaned.join('\n') : '(no matches)'}`;
  }

  // Pure JS fallback when rg is unavailable
  const re = useRegex ? new RegExp(effectivePattern) : null;
  const globTok = globStr ? compileGlob(globStr) : null;
  const hits = [];
  await walkWorkspace(root, subPath, (real, rel, walkState) => {
    if (hits.length >= MAX_SEARCH_MATCHES) { walkState.stop = true; return; }
    if (globTok && !globMatch(globTok, rel)) return;
    try {
      const st = fs.statSync(real);
      if (st.size > MAX_SEARCH_FILE_BYTES) return;
      const buf = fs.readFileSync(real);
      if (isLikelyBinaryBuffer(buf)) return;
      const lines = buf.toString('utf8').split(/\r?\n/);
      for (let i = 0; i < lines.length && hits.length < MAX_SEARCH_MATCHES; i++) {
        const line = lines[i];
        const matched = re ? re.test(line) : line.includes(effectivePattern);
        if (matched) hits.push(`${rel}:${i + 1}: ${line.slice(0, 240)}`);
      }
    } catch { /* ignore */ }
  }, { signal, guard });
  return `[${type} ${query}] (${hits.length} hit(s))\n${hits.length ? hits.join('\n') : '(no matches)'}`;
}

export async function batchSearch({
  cwd,
  queries,
  maxQueries = 20,
  concurrency = 4,
  maxBytes = FAST_CAP_BYTES,
  guard = null,
  gitExecFn = defaultGitExec,
  signal,
} = {}) {
  const root = assertSafeWorkdir(cwd, guard);
  if (!Array.isArray(queries) || queries.length === 0 || queries.length > maxQueries) {
    throw new Error(`batch_search cần mảng queries gồm 1..${maxQueries} mục.`);
  }
  const sections = await runWithConcurrency(queries, Math.max(1, Math.min(concurrency, 8)), async (q) => {
    if (signal?.aborted) throw new Error('Đã hủy tác vụ.');
    try {
      return await runSingleSearchQuery(root, q, { guard, gitExecFn, signal });
    } catch (e) {
      return `[${q?.type || 'text'} ${q?.query || ''}] ERROR: ${e?.message || e}`;
    }
  });
  return joinWithFairBudget(sections, maxBytes, `[batch_search: ${queries.length} query(s)]`);
}

function detectDominantEol(text) {
  const crlf = (text.match(/\r\n/g) || []).length;
  const lf = (text.match(/(?<!\r)\n/g) || []).length;
  return crlf > lf ? '\r\n' : '\n';
}

function applyFuzzyWindowEdit(content, oldText, newText) {
  const eol = detectDominantEol(content);
  const normContent = content.replace(/\r\n/g, '\n');
  const normOld = oldText.replace(/\r\n/g, '\n');
  const normNew = newText.replace(/\r\n/g, '\n');

  const contentLines = normContent.split('\n');
  const oldLines = normOld.split('\n');
  if (oldLines.length === 0 || (oldLines.length === 1 && !oldLines[0].trim())) {
    return { ok: false, reason: 'empty-target' };
  }
  const trimmedOld = oldLines.map((l) => l.trim());
  const matchStarts = [];
  for (let i = 0; i <= contentLines.length - trimmedOld.length; i++) {
    let matched = true;
    for (let j = 0; j < trimmedOld.length; j++) {
      if (contentLines[i + j].trim() !== trimmedOld[j]) {
        matched = false;
        break;
      }
    }
    if (matched) matchStarts.push(i);
  }
  if (matchStarts.length === 0) return { ok: false, reason: 'not-found' };
  if (matchStarts.length > 1) return { ok: false, reason: 'ambiguous', count: matchStarts.length };

  const start = matchStarts[0];
  const newLines = normNew.split('\n');
  const updated = [
    ...contentLines.slice(0, start),
    ...newLines,
    ...contentLines.slice(start + trimmedOld.length),
  ].join(eol);
  return { ok: true, text: updated, fuzzy: true };
}

export async function applyEdits({
  cwd,
  files,
  verify = '',
  allowExec = false,
  maxBytes = FAST_CAP_BYTES,
  guard = null,
  execFn = defaultExec,
  signal,
  _writeFileHook = null,
} = {}) {
  const root = assertSafeWorkdir(cwd, guard);
  if (!Array.isArray(files) || files.length === 0 || files.length > 20) {
    throw new Error('apply_edits cần mảng files gồm 1..20 file.');
  }
  const verifyCmd = typeof verify === 'string' ? verify.trim() : '';
  if (verifyCmd && !allowExec) {
    throw new Error('apply_edits.verify bị chặn: cần bật quyền chạy lệnh (fastToolsExec).');
  }

  const seenPaths = new Set();
  const staged = [];

  for (const f of files) {
    if (!f || typeof f.path !== 'string' || !f.path.trim()) {
      throw new Error('Mỗi mục trong apply_edits.files cần có path hợp lệ.');
    }
    if (!Array.isArray(f.edits) || f.edits.length === 0) {
      throw new Error(`File ${f.path} cần mảng edits không rỗng.`);
    }
    const real = resolveInsideCwd(root, f.path.trim(), guard);
    if (isProtectedWritePath(real)) {
      throw new Error(`Đường dẫn bị chặn ghi vì lý do an toàn: ${f.path}`);
    }
    const key = process.platform === 'win32' ? real.toLowerCase() : real;
    if (seenPaths.has(key)) {
      throw new Error(`File ${f.path} bị trùng lặp trong apply_edits.files; hãy gộp edits vào cùng 1 mục.`);
    }
    seenPaths.add(key);

    let st;
    try { st = fs.statSync(real); } catch { throw new Error(`Không tìm thấy file để sửa: ${f.path}`); }
    if (!st.isFile()) throw new Error(`Không phải file thường: ${f.path}`);
    if (st.size > MAX_TOOL_FILE_BYTES) throw new Error(`File quá lớn (>2MB): ${f.path}`);

    const origBuf = fs.readFileSync(real);
    if (origBuf.includes(0)) throw new Error(`File nhị phân, không thể sửa: ${f.path}`);
    let origText;
    try { origText = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(origBuf); }
    catch { throw new Error(`File không phải UTF-8 hợp lệ: ${f.path}`); }
    let nextText = origText;
    let fuzzyCount = 0;

    for (let ei = 0; ei < f.edits.length; ei++) {
      const ed = f.edits[ei] || {};
      const oldText = typeof ed.oldText === 'string' ? ed.oldText : (typeof ed.target === 'string' ? ed.target : '');
      if (typeof ed.newText !== 'string' && typeof ed.replacement !== 'string') {
        throw new Error(`Edit #${ei + 1} của ${f.path} cần newText/replacement là chuỗi (có thể rỗng).`);
      }
      const newText = typeof ed.newText === 'string' ? ed.newText : ed.replacement;
      if (!oldText) throw new Error(`Edit #${ei + 1} của ${f.path} thiếu oldText/target.`);

      if (ed.replaceAll) {
        if (!nextText.includes(oldText)) {
          throw new Error(`Không tìm thấy đoạn text (replaceAll) trong ${f.path} ở edit #${ei + 1}.`);
        }
        nextText = nextText.split(oldText).join(newText);
        continue;
      }

      const firstIdx = nextText.indexOf(oldText);
      if (firstIdx !== -1) {
        const secondIdx = nextText.indexOf(oldText, firstIdx + Math.max(1, oldText.length));
        if (secondIdx !== -1) {
          throw new Error(`Đoạn text khớp nhiều vị trí trong ${f.path} ở edit #${ei + 1}; hãy thêm ngữ cảnh xung quanh.`);
        }
        nextText = `${nextText.slice(0, firstIdx)}${newText}${nextText.slice(firstIdx + oldText.length)}`;
        continue;
      }

      if (ed.fuzzy === false) {
        throw new Error(`Không tìm thấy đoạn text chính xác trong ${f.path} ở edit #${ei + 1}.`);
      }
      const fuzzyRes = applyFuzzyWindowEdit(nextText, oldText, newText);
      if (!fuzzyRes.ok) {
        if (fuzzyRes.reason === 'ambiguous') {
          throw new Error(`Fuzzy-match mơ hồ (${fuzzyRes.count} vị trí khớp) trong ${f.path} ở edit #${ei + 1}; đã hủy toàn bộ batch.`);
        }
        throw new Error(`Không tìm thấy đoạn text cần sửa trong ${f.path} ở edit #${ei + 1}; đã hủy toàn bộ batch.`);
      }
      nextText = fuzzyRes.text;
      fuzzyCount++;
    }

    staged.push({
      rel: toRelPosix(root, real),
      real,
      origBuf,
      origText,
      mtimeMs: st.mtimeMs,
      size: st.size,
      nextText,
      editsCount: f.edits.length,
      fuzzyCount,
    });
  }

  // Pre-commit conflict check before touching any file on disk
  for (const item of staged) {
    let curStat;
    let curText;
    try {
      curStat = fs.statSync(item.real);
      curText = fs.readFileSync(item.real, 'utf8');
    } catch {
      throw new Error(`Xung đột ghi: file ${item.rel} không còn tồn tại trước khi commit.`);
    }
    if (curStat.mtimeMs !== item.mtimeMs || curStat.size !== item.size || curText !== item.origText) {
      throw new Error(`Xung đột ghi: file ${item.rel} đã bị thay đổi bên ngoài trước khi commit; đã hủy toàn bộ batch.`);
    }
  }

  // Commit atomically per file with best-effort rollback on failure
  const committed = [];
  try {
    for (let i = 0; i < staged.length; i++) {
      const item = staged[i];
      if (typeof _writeFileHook === 'function') {
        _writeFileHook(item, i);
      }
      const tmp = `${item.real}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      try {
        fs.writeFileSync(tmp, item.nextText, 'utf8');
        fs.renameSync(tmp, item.real);
      } catch (e) {
        try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
        throw e;
      }
      committed.push(item);
    }
  } catch (commitErr) {
    const rollbackErrors = [];
    for (let i = committed.length - 1; i >= 0; i--) {
      const item = committed[i];
      const rbTmp = `${item.real}.rb.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      try {
        fs.writeFileSync(rbTmp, item.origBuf);
        fs.renameSync(rbTmp, item.real);
      } catch (rbErr) {
        try { if (fs.existsSync(rbTmp)) fs.unlinkSync(rbTmp); } catch { /* ignore */ }
        rollbackErrors.push(`${item.rel}: ${rbErr?.message || rbErr}`);
      }
    }
    const rbNote = rollbackErrors.length
      ? ` (rollback lỗi ở: ${rollbackErrors.join('; ')})`
      : ` (đã rollback ${committed.length} file về trạng thái cũ)`;
    throw new Error(`apply_edits thất bại khi ghi đĩa: ${commitErr?.message || commitErr}${rbNote}`);
  }

  const lines = [
    `[apply_edits: OK — ${staged.length} file(s) updated]`,
    ...staged.map((s) => `- ${s.rel}: ${s.editsCount} edit(s)${s.fuzzyCount ? ` (${s.fuzzyCount} fuzzy)` : ''}`),
  ];

  if (verifyCmd) {
    const vStart = Date.now();
    const vRes = await execFn(verifyCmd, root, 60000, signal);
    const vNorm = normalizeExecResult(vRes);
    const dur = Date.now() - vStart;
    const status = vNorm.timedOut ? 'TIMEOUT' : (vNorm.code === 0 ? 'PASS' : 'FAIL');
    const combined = vNorm.text.trim();
    const folded = foldCommandOutput(combined, Math.max(512, normalizeCap(maxBytes) - 600)).text;
    lines.push(`\n[verify: ${status} (exit ${vNorm.code}, ${dur}ms)] ${verifyCmd}`);
    if (folded) lines.push(folded);
  }

  return enforceUtf8Cap(lines.join('\n'), maxBytes);
}

function extractErrorLocations(text) {
  const raw = String(text || '');
  const found = [];
  const patterns = [
    // Windows drive path: C:\repo\src\a.ts:12:5 or C:\repo\src\a.ts(12,5)
    /([A-Za-z]:\\[^:\r\n"'<>|()]+?\.[A-Za-z0-9]{1,8})(?::(\d+)(?::\d+)?|\((\d+)(?:,\d+)?\))/g,
    // Relative path with slash/backslash: src/a.ts:12:5 or src\a.ts(12,5)
    /(?:^|[\s("'])((?:[A-Za-z0-9_.-]+[\\/])+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8})(?::(\d+)(?::\d+)?|\((\d+)(?:,\d+)?\))/gm,
  ];
  for (const re of patterns) {
    let m;
    while ((m = re.exec(raw)) !== null && found.length < 30) {
      const file = m[1];
      const line = Number(m[2] || m[3]);
      if (file && Number.isFinite(line) && line > 0) {
        found.push({ file, line });
      }
    }
  }
  return found;
}

function hydrateErrorSnippets(root, outputText, guard, maxLocations = 6) {
  const locs = extractErrorLocations(outputText);
  if (!locs.length) return '';
  const seen = new Set();
  const snippets = [];

  for (const { file, line } of locs) {
    if (snippets.length >= maxLocations) break;
    let real;
    try {
      const relInput = path.isAbsolute(file) ? path.relative(root, file) : file;
      if (relInput.startsWith('..') || path.isAbsolute(relInput)) continue;
      real = resolveInsideCwd(root, relInput, guard);
    } catch {
      continue;
    }
    const key = `${process.platform === 'win32' ? real.toLowerCase() : real}:${line}`;
    if (seen.has(key)) continue;
    seen.add(key);

    try {
      const st = fs.statSync(real);
      if (!st.isFile() || st.size > MAX_TOOL_FILE_BYTES) continue;
      const lines = fs.readFileSync(real, 'utf8').split(/\r?\n/);
      const start = Math.max(1, line - 2);
      const end = Math.min(lines.length, line + 2);
      if (start > lines.length) continue;
      const rel = toRelPosix(root, real);
      const body = [];
      for (let ln = start; ln <= end; ln++) {
        const mark = ln === line ? '>' : ' ';
        body.push(`${mark}${ln}: ${lines[ln - 1].slice(0, 200)}`);
      }
      snippets.push(`-- ${rel}:${line} --\n${body.join('\n')}`);
    } catch { /* ignore unreadable */ }
  }

  return snippets.length ? `[Error context]\n${snippets.join('\n')}` : '';
}

export async function runChecks({
  cwd,
  commands,
  maxCommands = 6,
  concurrency = 3,
  timeoutMs = 60000,
  maxBytes = FAST_CAP_BYTES,
  guard = null,
  execFn = defaultExec,
  signal,
} = {}) {
  const root = assertSafeWorkdir(cwd, guard);
  if (!Array.isArray(commands) || commands.length === 0 || commands.length > maxCommands) {
    throw new Error(`run_checks cần mảng commands gồm 1..${maxCommands} lệnh.`);
  }
  const effTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
    ? Math.min(Math.floor(Number(timeoutMs)), 300000) : 60000;

  const results = await runWithConcurrency(commands, Math.max(1, Math.min(concurrency, 6)), async (entry) => {
    if (signal?.aborted) throw new Error('Đã hủy tác vụ.');
    const cmd = typeof entry === 'string' ? entry.trim() : String(entry?.command || '').trim();
    const label = typeof entry === 'object' && entry?.label ? String(entry.label).trim() : cmd;
    const itemTimeout = typeof entry === 'object' && Number.isFinite(Number(entry?.timeoutMs)) && Number(entry.timeoutMs) > 0
      ? Math.min(Math.floor(Number(entry.timeoutMs)), 300000) : effTimeout;
    if (!cmd) return '[SKIP] empty command';
    const started = Date.now();
    const res = await execFn(cmd, root, itemTimeout, signal);
    const norm = normalizeExecResult(res);
    const dur = Date.now() - started;
    const status = norm.timedOut ? 'TIMEOUT' : (norm.code === 0 ? 'PASS' : 'FAIL');
    const combined = norm.text.trim();
    const folded = foldCommandOutput(combined, 1800).text;
    const parts = [`[${status}] ${label} (exit ${norm.code}, ${dur}ms)`];
    if (folded) parts.push(folded);
    if (status !== 'PASS') {
      const hydrated = hydrateErrorSnippets(root, combined, guard, 6);
      if (hydrated) parts.push(hydrated);
    }
    return parts.join('\n');
  });

  return joinWithFairBudget(results, maxBytes, `[run_checks: ${commands.length} command(s)]`);
}


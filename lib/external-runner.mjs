// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/external-agent.mjs (lightweight Direct-API agent runner)
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { execFile } from 'node:child_process';
import { chatCompletion, sanitizeErrorText } from './ai-provider.mjs';

export const EXTERNAL_PERMISSIONS = Object.freeze(['read-only', 'workspace-write', 'workspace-exec']);
const PERM_RANK = { 'read-only': 0, 'workspace-write': 1, 'workspace-exec': 2 };

const MAX_SESSIONS = 32;
const MAX_READ_LINES = 400;
const MAX_READ_BYTES = 32 * 1024;
const MAX_SEARCH_MATCHES = 80;
const MAX_CMD_OUTPUT = 16 * 1024;
const DEFAULT_MAX_STEPS = 16;
const MAX_STEPS_LIMIT = 40;
const DEFAULT_WAIT_MS = 120_000;
const MAX_WAIT_MS = 150_000;
const DEFAULT_TIMEOUT_MS = 1_800_000;
const SKIP_DIRS = new Set(['.git', 'node_modules', 'dist', 'build', '.next', '.venv', '__pycache__']);

export function clampPermission(requested, ceiling) {
  const ceil = EXTERNAL_PERMISSIONS.includes(ceiling) ? ceiling : 'read-only';
  const req = EXTERNAL_PERMISSIONS.includes(requested) ? requested : ceil;
  return PERM_RANK[req] <= PERM_RANK[ceil] ? req : ceil;
}

export function resolveInsideCwd(cwd, relPath = '.') {
  if (typeof cwd !== 'string' || !cwd.trim()) throw new Error('Thiếu thư mục làm việc (cwd).');
  const root = path.resolve(cwd);
  const raw = typeof relPath === 'string' && relPath.trim() ? relPath.trim() : '.';
  const target = path.resolve(root, raw);
  const rel = path.relative(root, target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`Đường dẫn vượt ra ngoài workspace: ${raw}`);
  }
  return target;
}

function globToRegExp(pattern) {
  const esc = String(pattern || '*').replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\u0000')
    .replace(/\*/g, '[^/\\\\]*')
    .replace(/\?/g, '.')
    .replace(/\u0000/g, '.*');
  return new RegExp(`^${esc}$`, 'i');
}

function walkWorkspace(root, dir, visit, state) {
  if (state.stop) return;
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const ent of entries) {
    if (state.stop) return;
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      walkWorkspace(root, path.join(dir, ent.name), visit, state);
    } else if (ent.isFile()) {
      const full = path.join(dir, ent.name);
      const rel = path.relative(root, full).replace(/\\/g, '/');
      visit(full, rel, state);
    }
  }
}

function defaultExec(command, cwd, timeoutMs, signal) {
  return new Promise((resolve) => {
    const isWin = process.platform === 'win32';
    const bin = isWin ? 'powershell.exe' : '/bin/sh';
    const args = isWin
      ? ['-NoProfile', '-NonInteractive', '-Command', command]
      : ['-c', command];
    const child = execFile(bin, args, {
      cwd,
      timeout: timeoutMs,
      maxBuffer: MAX_CMD_OUTPUT * 2,
      windowsHide: true,
      signal,
    }, (err, stdout, stderr) => {
      const out = `${stdout || ''}${stderr ? (stdout ? '\n' : '') + stderr : ''}`;
      const truncated = out.length > MAX_CMD_OUTPUT ? `${out.slice(0, MAX_CMD_OUTPUT)}\n...[truncated]` : out;
      resolve({
        exitCode: err && typeof err.code === 'number' ? err.code : (err ? 1 : 0),
        output: truncated || (err ? err.message : '(no output)'),
      });
    });
    child?.unref?.();
  });
}

function toolDefinitions(permission) {
  const rank = PERM_RANK[permission] ?? 0;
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
      description: 'Search text across workspace files (case-insensitive substring or regex).',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: 'Text or regex pattern to search' },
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
  if (rank >= 1) {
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
  if (rank >= 2) {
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

async function executeTool(name, args, { cwd, permission, touchedFiles, execFn, signal }) {
  const rank = PERM_RANK[permission] ?? 0;
  const a = args && typeof args === 'object' ? args : {};

  if (name === 'list_dir') {
    const dir = resolveInsideCwd(cwd, a.path || '.');
    const entries = fs.readdirSync(dir, { withFileTypes: true })
      .slice(0, 200)
      .map((e) => (e.isDirectory() ? `${e.name}/` : e.name));
    return entries.join('\n') || '(empty directory)';
  }

  if (name === 'glob_files') {
    const root = path.resolve(cwd);
    const rx = globToRegExp(a.pattern || '**/*');
    const hits = [];
    walkWorkspace(root, root, (_full, rel, st) => {
      if (rx.test(rel)) {
        hits.push(rel);
        if (hits.length >= 200) st.stop = true;
      }
    }, { stop: false });
    return hits.join('\n') || '(no matching files)';
  }

  if (name === 'search_files') {
    const query = String(a.query || '');
    if (!query) return 'Error: query is required';
    const root = path.resolve(cwd);
    const startDir = resolveInsideCwd(cwd, a.path || '.');
    let rx = null;
    try { rx = new RegExp(query, 'i'); } catch { rx = null; }
    const lower = query.toLowerCase();
    const hits = [];
    walkWorkspace(root, startDir, (full, rel, st) => {
      try {
        const stat = fs.statSync(full);
        if (stat.size > 512 * 1024) return;
        const lines = fs.readFileSync(full, 'utf8').split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          const matched = rx ? rx.test(lines[i]) : lines[i].toLowerCase().includes(lower);
          if (matched) {
            hits.push(`${rel}:${i + 1}: ${lines[i].trim().slice(0, 200)}`);
            if (hits.length >= MAX_SEARCH_MATCHES) { st.stop = true; return; }
          }
        }
      } catch { /* skip unreadable */ }
    }, { stop: false });
    return hits.join('\n') || '(no matches)';
  }

  if (name === 'read_file') {
    const full = resolveInsideCwd(cwd, a.path);
    const text = fs.readFileSync(full, 'utf8');
    const lines = text.split(/\r?\n/);
    const start = Math.max(1, Number.isInteger(a.startLine) ? a.startLine : 1);
    const end = Math.min(lines.length, Number.isInteger(a.endLine) ? a.endLine : start + MAX_READ_LINES - 1);
    const slice = lines.slice(start - 1, Math.min(end, start + MAX_READ_LINES - 1))
      .map((l, idx) => `${start + idx}: ${l}`).join('\n');
    return slice.length > MAX_READ_BYTES ? `${slice.slice(0, MAX_READ_BYTES)}\n...[truncated]` : slice;
  }

  if (name === 'edit_file') {
    if (rank < 1) throw new Error('Quyền hiện tại là chỉ đọc (read-only), không thể sửa file.');
    const full = resolveInsideCwd(cwd, a.path);
    const content = fs.readFileSync(full, 'utf8');
    const target = String(a.target ?? '');
    if (!target || !content.includes(target)) throw new Error(`Không tìm thấy đoạn text cần thay thế trong ${a.path}.`);
    const next = content.replace(target, String(a.replacement ?? ''));
    fs.writeFileSync(full, next, 'utf8');
    const rel = path.relative(path.resolve(cwd), full).replace(/\\/g, '/');
    touchedFiles.add(rel);
    return `Updated ${rel}`;
  }

  if (name === 'write_file') {
    if (rank < 1) throw new Error('Quyền hiện tại là chỉ đọc (read-only), không thể ghi file.');
    const full = resolveInsideCwd(cwd, a.path);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, String(a.content ?? ''), 'utf8');
    const rel = path.relative(path.resolve(cwd), full).replace(/\\/g, '/');
    touchedFiles.add(rel);
    return `Wrote ${rel}`;
  }

  if (name === 'run_command') {
    if (rank < 2) throw new Error('Quyền hiện tại chưa cho phép chạy lệnh (cần workspace-exec).');
    const command = String(a.command || '').trim();
    if (!command) throw new Error('Thiếu nội dung lệnh.');
    const sec = Number.isFinite(a.timeoutSec) ? Math.min(120, Math.max(1, Math.floor(a.timeoutSec))) : 30;
    const res = await execFn(command, path.resolve(cwd), sec * 1000, signal);
    return `exitCode=${res.exitCode}\n${res.output}`;
  }

  throw new Error(`Công cụ không tồn tại: ${name}`);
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
} = {}) {
  const filePath = dataDir ? path.join(dataDir, 'external-sessions.json') : null;
  const activeControllers = new Map(); // sessionId -> { controller, promise }
  const memory = new Map(); // sessionId -> session object

  function loadDisk() {
    if (!filePath || !fs.existsSync(filePath)) return;
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      const list = Array.isArray(parsed?.sessions) ? parsed.sessions : [];
      for (const s of list) {
        if (!s?.sessionId || memory.has(s.sessionId)) continue;
        // Any session left "running" from a dead process becomes error/interrupted on reload.
        if (s.status === 'running' && !activeControllers.has(s.sessionId)) {
          s.status = 'error';
          s.error = s.error || 'Phiên chạy đã bị ngắt trước khi hoàn tất.';
        }
        memory.set(s.sessionId, s);
      }
    } catch { /* ignore corrupt disk cache */ }
  }

  function saveDisk() {
    if (!filePath) return;
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const ordered = [...memory.values()]
        .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0))
        .slice(0, MAX_SESSIONS);
      memory.clear();
      for (const s of ordered) memory.set(s.sessionId, s);
      const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ version: 1, sessions: ordered }, null, 2), { encoding: 'utf8', mode: 0o600 });
      fs.renameSync(tmp, filePath);
    } catch { /* ignore */ }
  }

  loadDisk();

  function publicSession(s) {
    if (!s) return null;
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
      text: s.text || '',
      reasoning: s.reasoning || '',
      error: s.error || '',
      steps: Array.isArray(s.steps) ? s.steps.slice(-40) : [],
      touchedFiles: Array.isArray(s.touchedFiles) ? [...s.touchedFiles] : [],
      usage: s.usage || { input: 0, output: 0, total: 0 },
      messages: Array.isArray(s.messages) ? s.messages.map((m) => ({
        role: m.role,
        content: m.content,
        reasoning: m.reasoning || '',
        toolCalls: m.toolCalls,
        toolName: m.toolName,
      })) : [],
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
    if (existing && existing.status === 'running') {
      return { ok: false, code: 'session-busy', error: `Phiên ${cleanSid} đang chạy.` };
    }

    const ref = String(target || existing?.target || settings.externalDefaultModel || '').trim();
    const resolved = await providersStore.resolveTarget(ref);
    if (!resolved.ok) return resolved;

    const effMode = mode === 'chat' ? 'chat' : 'agent';
    const effCwd = String(cwd || (inheritCwd ? existing?.cwd : '') || '').trim();
    const effPerm = clampPermission(permission || existing?.permission, settings.externalPermission || 'read-only');
    const useTools = effMode === 'agent' && Boolean(effCwd);
    const sid = cleanSid || `ext_${randomBytes(6).toString('hex')}`;
    const now = Date.now();
    const stepsLimit = Math.min(MAX_STEPS_LIMIT, Math.max(1, Number(maxSteps) || DEFAULT_MAX_STEPS));
    const totalTimeout = Math.min(3_600_000, Math.max(5_000, Number(timeoutMs) || DEFAULT_TIMEOUT_MS));

    const history = existing ? [...existing.messages] : [];
    history.push({ role: 'user', content: cleanPrompt });

    const session = {
      sessionId: sid,
      target: resolved.ref,
      providerName: resolved.provider.name,
      model: resolved.model,
      role: String(role || existing?.role || ''),
      cwd: effCwd,
      mode: effMode,
      permission: effPerm,
      status: 'running',
      text: '',
      reasoning: '',
      error: '',
      steps: existing ? [...existing.steps] : [],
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
    const tools = useTools ? toolDefinitions(effPerm) : [];
    const sysPrompt = useTools
      ? `You are a concise, accurate coding agent operating in workspace "${effCwd}" with permission "${effPerm}". Use the provided tools when you need to inspect or edit files. Answer in the user's language.`
      : 'You are a concise, accurate AI assistant. Answer in the user\'s language.';

    const promise = (async () => {
      const turnStart = Date.now();
      try {
        for (let step = 0; step < stepsLimit; step++) {
          if (ctrl.signal.aborted) throw ctrl.signal.reason || new Error('Đã dừng phiên chạy.');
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
                  touchedFiles: touchedSet,
                  execFn,
                  signal: ctrl.signal,
                });
              } catch (toolErr) {
                stepEntry.ok = false;
                toolOut = `Error: ${sanitizeErrorText(toolErr, resolved.provider.apiKey)}`;
              }
              session.steps.push(stepEntry);
              session.touchedFiles = [...touchedSet];
              session.messages.push({
                role: 'tool',
                toolCallId: tc.id,
                toolName: tc.name,
                content: String(toolOut ?? ''),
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

  return { ask, runSession, getSession, listSessions, cancelSession, deleteSession };
}

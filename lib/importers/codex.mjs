// 100% read-only scanner & parser for OpenAI Codex (~/.codex/).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { normalizeLocalPath, pathCompareKey } from './paths.mjs';

const NOISE_CWD_RES = [
  /[\\/]fleet-wt[\\/]/i,
  /[\\/]appdata[\\/]local[\\/]temp[\\/]/i,
  /[\\/]appdata[\\/]local[\\/]agentfleetdesktop[\\/]/i,
  /[\\/]\.tmp[\\/]/i,
  /[\\/]scratchpad[\\/]/i,
];

function isNoiseCodexCwd(cwd) {
  if (!cwd) return false;
  const s = String(cwd);
  return NOISE_CWD_RES.some((re) => re.test(s));
}

function findLatestSqlite(dir, prefix) {
  if (!fs.existsSync(dir)) return null;
  const re = new RegExp(`^${prefix}_(\\d+)\\.sqlite$`, 'i');
  let best = null;
  let bestVer = -1;
  try {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!ent.isFile()) continue;
      const m = ent.name.match(re);
      if (!m) continue;
      const v = Number(m[1]);
      if (Number.isFinite(v) && v > bestVer) {
        bestVer = v;
        best = path.join(dir, ent.name);
      }
    }
  } catch { /* ignore */ }
  return best;
}

function extractReasoningFromItem(obj) {
  if (!obj || typeof obj !== 'object') return '';
  const parts = [];
  for (const field of [obj.summary, obj.content]) {
    if (!Array.isArray(field)) continue;
    for (const entry of field) {
      if (typeof entry === 'string' && entry.trim()) parts.push(entry.trim());
      else if (typeof entry?.text === 'string' && entry.text.trim()) parts.push(entry.text.trim());
    }
  }
  return parts.join('\n').trim();
}

function formatCodexToolTrace(toolCounts) {
  let total = 0;
  for (const c of toolCounts.values()) total += c;
  if (total === 0) return '';
  const summary = [...toolCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([name, c]) => (c > 1 ? `${name} ×${c}` : name))
    .join(', ');
  return `Tools (${total}): ${summary}`.slice(0, 1200);
}

function finalizeCodexTurns(rawTurns) {
  const messages = [];
  for (const t of rawTurns) {
    if (t.role === 'user') {
      messages.push({
        role: 'user',
        text: t.text,
        ...(t.timestampMs !== null ? { timestampMs: t.timestampMs } : {}),
      });
      continue;
    }
    const toolTrace = formatCodexToolTrace(t.toolCounts);
    let finalText = '';
    const extraNotes = [];
    if (t.finals.length > 0) {
      finalText = t.finals.join('\n\n');
      if (t.commentaries.length > 0) extraNotes.push(...t.commentaries);
    } else if (t.commentaries.length > 0) {
      finalText = t.commentaries[t.commentaries.length - 1];
      if (t.commentaries.length > 1) extraNotes.push(...t.commentaries.slice(0, -1));
    } else if (toolTrace) {
      finalText = `[Completed tool actions]\n${toolTrace}`;
    } else {
      continue;
    }

    const thoughtParts = [];
    if (t.thoughts.length) thoughtParts.push(t.thoughts.join('\n\n'));
    if (extraNotes.length) thoughtParts.push(extraNotes.join('\n\n'));
    if (toolTrace && (t.finals.length > 0 || t.commentaries.length > 0)) thoughtParts.push(toolTrace);
    const thinking = thoughtParts.join('\n\n').trim();

    messages.push({
      role: 'assistant',
      text: finalText,
      ...(thinking ? { thinking } : {}),
      ...(t.startedAtMs !== null ? { startedAtMs: t.startedAtMs } : {}),
      ...(t.timestampMs !== null ? { timestampMs: t.timestampMs } : {}),
    });
  }
  return messages;
}

export function parseCodexHistoryItems(itemRows) {
  const rawTurns = [];
  const ensureAssistant = (ts) => {
    let cur = rawTurns[rawTurns.length - 1];
    if (!cur || cur.role !== 'assistant') {
      cur = { role: 'assistant', finals: [], commentaries: [], thoughts: [], toolCounts: new Map(), startedAtMs: ts, timestampMs: ts };
      rawTurns.push(cur);
    }
    if (ts !== null) {
      if (cur.startedAtMs === null) cur.startedAtMs = ts;
      cur.timestampMs = ts;
    }
    return cur;
  };

  for (const row of itemRows || []) {
    const ts = parseTimestampMs(row.created_at_ms);

    if (row.item_type === 'commandExecution' || row.item_type === 'fileChange' || row.item_type === 'webSearch' || row.item_type === 'mcpToolCall') {
      const cur = ensureAssistant(ts);
      const label = row.item_type === 'commandExecution'
        ? 'Command'
        : row.item_type === 'fileChange'
          ? 'FileChange'
          : row.item_type === 'webSearch'
            ? 'WebSearch'
            : (row.tool_name ? `MCP:${row.tool_name}` : 'MCP');
      cur.toolCounts.set(label, (cur.toolCounts.get(label) || 0) + 1);
      continue;
    }

    let obj;
    try { obj = JSON.parse(row.item_json); } catch { continue; }
    if (!obj || typeof obj !== 'object') continue;

    if (row.item_type === 'reasoning') {
      const r = extractReasoningFromItem(obj);
      if (r) ensureAssistant(ts).thoughts.push(r);
      continue;
    }

    if (row.item_type === 'userMessage') {
      const rawText = extractCodexContentText(obj.content, new Set(['text', 'input_text']));
      const text = stripCodexBoilerplate(rawText);
      if (!text) continue;
      const prev = rawTurns[rawTurns.length - 1];
      if (prev && prev.role === 'user') {
        prev.text = `${prev.text}\n\n${text}`;
      } else {
        rawTurns.push({ role: 'user', text, timestampMs: ts });
      }
      continue;
    }

    if (row.item_type === 'agentMessage') {
      const text = typeof obj.text === 'string' ? obj.text.trim() : '';
      if (!text) continue;
      const cur = ensureAssistant(ts);
      if (obj.phase === 'commentary') cur.commentaries.push(text);
      else cur.finals.push(text);
    }
  }
  return finalizeCodexTurns(rawTurns);
}

function scanCodexSqlite(codexDir, titleById, warnings) {
  const statePath = findLatestSqlite(codexDir, 'state');
  const histPath = findLatestSqlite(codexDir, 'thread_history');
  const projectNamesByKey = new Map();
  const conversations = [];
  if (!statePath || !histPath) return { conversations, projectNamesByKey };

  let sdb = null;
  let hdb = null;
  try {
    sdb = new DatabaseSync(statePath, { readOnly: true });
    hdb = new DatabaseSync(histPath, { readOnly: true });
    try { sdb.exec('PRAGMA busy_timeout = 2000'); } catch { /* ignore */ }
    try { hdb.exec('PRAGMA busy_timeout = 2000'); } catch { /* ignore */ }

    // 1. Read nice desktop project display names
    try {
      const projRows = sdb.prepare(`
        SELECT p.name, r.path as root_path
        FROM projects p
        JOIN project_roots r ON r.project_id = p.id
        ORDER BY p.position, r.position
      `).all();
      for (const r of projRows) {
        const cleanRoot = normalizeLocalPath(r.root_path || '', { resolveReal: false });
        const pk = pathCompareKey(cleanRoot);
        if (pk && r.name && !projectNamesByKey.has(pk)) {
          projectNamesByKey.set(pk, String(r.name).trim());
        }
      }
    } catch { /* older schema without projects table */ }

    // 2. Query only interactive root threads (exclude headless exec, guardian reviews, child subagents)
    let threads = [];
    try {
      threads = sdb.prepare(`
        SELECT t.id, t.name, t.title, t.cwd, t.model, t.git_branch,
               t.created_at, t.updated_at, t.created_at_ms, t.updated_at_ms,
               t.originator, t.source, t.archived
        FROM threads t
        WHERE t.source != 'exec'
          AND t.source NOT LIKE '{"subagent"%'
          AND t.attached_thread_parent_id IS NULL
          AND t.id NOT IN (SELECT child_thread_id FROM thread_spawn_edges)
        ORDER BY t.updated_at DESC
      `).all();
    } catch {
      threads = sdb.prepare(`
        SELECT id, title, cwd, created_at, updated_at, source
        FROM threads
        WHERE source != 'exec'
          AND source NOT LIKE '{"subagent"%'
        ORDER BY updated_at DESC
      `).all();
    }

    let itemsStmt;
    try {
      itemsStmt = hdb.prepare(`
        SELECT item_type,
               CASE WHEN item_type IN ('userMessage', 'agentMessage', 'reasoning') THEN item_json ELSE NULL END AS item_json,
               CASE WHEN item_type = 'mcpToolCall' THEN json_extract(item_json, '$.tool') ELSE NULL END AS tool_name,
               created_at_ms
        FROM thread_items
        WHERE thread_id = ?
          AND item_type IN ('userMessage', 'agentMessage', 'reasoning', 'commandExecution', 'fileChange', 'webSearch', 'mcpToolCall')
        ORDER BY rollout_ordinal ASC
      `);
    } catch {
      itemsStmt = hdb.prepare(`
        SELECT item_type,
               CASE WHEN item_type IN ('userMessage', 'agentMessage', 'reasoning') THEN item_json ELSE NULL END AS item_json,
               NULL AS tool_name,
               created_at_ms
        FROM thread_items
        WHERE thread_id = ?
          AND item_type IN ('userMessage', 'agentMessage', 'reasoning', 'commandExecution', 'fileChange', 'webSearch', 'mcpToolCall')
        ORDER BY rollout_ordinal ASC
      `);
    }

    for (const t of threads) {
      const cwd = normalizeLocalPath(t.cwd || '', { resolveReal: false });
      if (isNoiseCodexCwd(cwd)) continue;
      let itemRows = [];
      try { itemRows = itemsStmt.all(t.id); } catch { continue; }
      const messages = parseCodexHistoryItems(itemRows);
      if (!messages.length) continue;

      const firstUser = messages.find((m) => m.role === 'user');
      const title = String(t.name || '').trim()
        || titleById.get(t.id)
        || String(t.title || '').replace(/\s+/g, ' ').trim().slice(0, 80)
        || snippetTitle(firstUser?.text, t.id);

      conversations.push({
        source: 'codex',
        sourceSessionId: t.id,
        title,
        cwd,
        model: t.model || 'codex',
        gitBranch: t.git_branch || '',
        originator: t.originator || '',
        createdAtMs: parseTimestampMs(t.created_at_ms ?? t.created_at),
        updatedAtMs: parseTimestampMs(t.updated_at_ms ?? t.updated_at),
        messages,
      });
    }
  } catch (err) {
    warnings.push({ source: 'codex', code: 'sqlite-read-error', path: statePath, message: err?.message ?? String(err) });
  } finally {
    try { sdb?.close(); } catch { /* ignore */ }
    try { hdb?.close(); } catch { /* ignore */ }
  }

  return { conversations, projectNamesByKey };
}

// ---- Minimal zero-dependency TOML subset parser for ~/.codex/config.toml ----

function stripTomlComment(line) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
    } else if (inDouble) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') inDouble = false;
    } else {
      if (ch === "'") inSingle = true;
      else if (ch === '"') inDouble = true;
      else if (ch === '#') return line.slice(0, i);
    }
  }
  return line;
}

function unescapeDoubleQuoted(s) {
  return s.replace(/\\(["\\/bfnrt]|u[0-9a-fA-F]{4})/g, (_, esc) => {
    if (esc === 'n') return '\n';
    if (esc === 'r') return '\r';
    if (esc === 't') return '\t';
    if (esc === 'b') return '\b';
    if (esc === 'f') return '\f';
    if (esc[0] === 'u') return String.fromCharCode(parseInt(esc.slice(1), 16));
    return esc;
  });
}

function parseSectionPath(header) {
  const parts = [];
  let i = 0;
  const n = header.length;
  while (i < n) {
    while (i < n && (header[i] === ' ' || header[i] === '\t' || header[i] === '.')) i++;
    if (i >= n) break;
    if (header[i] === "'") {
      // TOML literal string: no backslash escaping
      const end = header.indexOf("'", i + 1);
      if (end < 0) break;
      parts.push(header.slice(i + 1, end));
      i = end + 1;
    } else if (header[i] === '"') {
      let j = i + 1;
      while (j < n) {
        if (header[j] === '\\') { j += 2; continue; }
        if (header[j] === '"') break;
        j++;
      }
      parts.push(unescapeDoubleQuoted(header.slice(i + 1, j)));
      i = j + 1;
    } else {
      let j = i;
      while (j < n && header[j] !== '.' && header[j] !== ' ' && header[j] !== '\t') j++;
      parts.push(header.slice(i, j));
      i = j;
    }
  }
  return parts;
}

function splitTopLevel(str, delim = ',') {
  const out = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  let depthBracket = 0;
  let depthBrace = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inSingle) {
      cur += ch;
      if (ch === "'") inSingle = false;
    } else if (inDouble) {
      cur += ch;
      if (ch === '\\' && i + 1 < str.length) { cur += str[++i]; continue; }
      if (ch === '"') inDouble = false;
    } else {
      if (ch === "'") { inSingle = true; cur += ch; }
      else if (ch === '"') { inDouble = true; cur += ch; }
      else if (ch === '[') { depthBracket++; cur += ch; }
      else if (ch === ']') { depthBracket--; cur += ch; }
      else if (ch === '{') { depthBrace++; cur += ch; }
      else if (ch === '}') { depthBrace--; cur += ch; }
      else if (ch === delim && depthBracket === 0 && depthBrace === 0) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function parseTomlKey(rawKey) {
  const k = rawKey.trim();
  if (k.startsWith("'") && k.endsWith("'")) return k.slice(1, -1);
  if (k.startsWith('"') && k.endsWith('"')) return unescapeDoubleQuoted(k.slice(1, -1));
  return k;
}

function parseTomlValue(raw) {
  const v = raw.trim();
  if (!v) return '';
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (/^[+-]?\d+(?:\.\d+)?$/.test(v)) return Number(v);
  if (v.startsWith("'") && v.endsWith("'")) return v.slice(1, -1);
  if (v.startsWith('"') && v.endsWith('"')) return unescapeDoubleQuoted(v.slice(1, -1));
  if (v.startsWith('[') && v.endsWith(']')) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    return splitTopLevel(inner, ',').map((item) => parseTomlValue(item));
  }
  if (v.startsWith('{') && v.endsWith('}')) {
    const inner = v.slice(1, -1).trim();
    const obj = {};
    if (!inner) return obj;
    for (const pair of splitTopLevel(inner, ',')) {
      const eq = pair.indexOf('=');
      if (eq < 0) continue;
      obj[parseTomlKey(pair.slice(0, eq))] = parseTomlValue(pair.slice(eq + 1));
    }
    return obj;
  }
  return v;
}

function bracketsBalanced(s) {
  let inSingle = false;
  let inDouble = false;
  let b = 0;
  let c = 0;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inSingle) { if (ch === "'") inSingle = false; }
    else if (inDouble) { if (ch === '\\') { i++; continue; } if (ch === '"') inDouble = false; }
    else {
      if (ch === "'") inSingle = true;
      else if (ch === '"') inDouble = true;
      else if (ch === '[') b++;
      else if (ch === ']') b--;
      else if (ch === '{') c++;
      else if (ch === '}') c--;
    }
  }
  return b <= 0 && c <= 0;
}

export function parseCodexConfigToml(tomlText) {
  const lines = String(tomlText || '').split(/\r?\n/);
  const projects = [];
  const seenProj = new Set();
  const mcpServers = {};
  let section = [];

  for (let i = 0; i < lines.length; i++) {
    let line = stripTomlComment(lines[i]).trim();
    if (!line) continue;

    if (line.startsWith('[') && !line.startsWith('[[')) {
      const close = line.lastIndexOf(']');
      if (close > 0) {
        section = parseSectionPath(line.slice(1, close));
        if (section[0] === 'projects' && section[1]) {
          const norm = normalizeLocalPath(section[1], { resolveReal: false });
          const pk = pathCompareKey(norm);
          if (norm && pk && !seenProj.has(pk)) {
            seenProj.add(pk);
            projects.push(norm);
          }
        } else if (section[0] === 'mcp_servers' && section[1]) {
          mcpServers[section[1]] ??= {};
          if (section[2]) {
            mcpServers[section[1]][section[2]] ??= {};
          }
        }
      }
      continue;
    }

    if (section[0] !== 'mcp_servers' || !section[1]) continue;

    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = parseTomlKey(line.slice(0, eq));
    let valRaw = line.slice(eq + 1).trim();
    while (!bracketsBalanced(valRaw) && i + 1 < lines.length) {
      i++;
      valRaw += ` ${stripTomlComment(lines[i]).trim()}`;
    }
    const value = parseTomlValue(valRaw);
    const srv = (mcpServers[section[1]] ??= {});
    if (section[2]) {
      const sub = (srv[section[2]] ??= {});
      sub[key] = value;
    } else {
      srv[key] = value;
    }
  }

  return { projects, mcpServers };
}

// ---- Rollout JSONL session parser ----

function parseTimestampMs(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw > 1e12 ? Math.floor(raw) : Math.floor(raw * 1000);
  }
  if (typeof raw === 'string' && raw.trim()) {
    const t = Date.parse(raw);
    if (Number.isFinite(t)) return t;
  }
  return null;
}

function snippetTitle(text, fallback) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return fallback || 'Codex Session';
  return clean.length > 80 ? `${clean.slice(0, 77).trim()}...` : clean;
}

function stripCodexBoilerplate(text) {
  return String(text || '')
    .replace(/<environment_context>[\s\S]*?<\/environment_context>/gi, '')
    .replace(/<permissions instructions>[\s\S]*?<\/permissions instructions>/gi, '')
    .replace(/<collaboration_mode>[\s\S]*?<\/collaboration_mode>/gi, '')
    .replace(/^#\s*AGENTS\.md instructions[\s\S]*?<\/INSTRUCTIONS>/gi, '')
    .trim();
}

function extractCodexContentText(content, allowedTypes) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  const parts = [];
  for (const item of content) {
    if (!item || typeof item !== 'object') continue;
    if (allowedTypes && !allowedTypes.has(item.type)) continue;
    if (typeof item.text === 'string' && item.text.trim()) {
      parts.push(item.text.trim());
    }
  }
  return parts.join('\n\n').trim();
}

function extractReasoningText(payload) {
  if (!payload || typeof payload !== 'object') return '';
  if (Array.isArray(payload.summary)) {
    const out = [];
    for (const s of payload.summary) {
      if (typeof s === 'string' && s.trim()) out.push(s.trim());
      else if (typeof s?.text === 'string' && s.text.trim()) out.push(s.text.trim());
    }
    if (out.length) return out.join('\n').trim();
  }
  if (typeof payload.text === 'string' && payload.text.trim()) return payload.text.trim();
  return '';
}

export function parseCodexSessionJsonl(jsonlText, { fallbackSessionId = '', titleFromIndex = '' } = {}) {
  const lines = String(jsonlText || '').split(/\r?\n/);
  let sessionId = fallbackSessionId;
  let cwd = '';
  let metaSource = '';
  let createdAtMs = null;
  let updatedAtMs = null;
  let pendingThinking = '';

  const rawTurns = [];
  const fallbackEvents = [];
  const ensureAssistant = (ts) => {
    let cur = rawTurns[rawTurns.length - 1];
    if (!cur || cur.role !== 'assistant') {
      cur = { role: 'assistant', finals: [], commentaries: [], thoughts: [], toolCounts: new Map(), startedAtMs: ts, timestampMs: ts };
      rawTurns.push(cur);
    }
    if (ts !== null) {
      if (cur.startedAtMs === null) cur.startedAtMs = ts;
      cur.timestampMs = ts;
    }
    return cur;
  };

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed[0] !== '{') continue;
    let obj;
    try { obj = JSON.parse(trimmed); } catch { continue; }
    if (!obj || typeof obj !== 'object') continue;

    const ts = parseTimestampMs(obj.timestamp ?? obj.payload?.timestamp);
    if (ts !== null) {
      if (createdAtMs === null || ts < createdAtMs) createdAtMs = ts;
      if (updatedAtMs === null || ts > updatedAtMs) updatedAtMs = ts;
    }

    if (obj.type === 'session_meta' && obj.payload) {
      if (typeof obj.payload.id === 'string' && obj.payload.id.trim()) sessionId = obj.payload.id.trim();
      else if (typeof obj.payload.session_id === 'string' && obj.payload.session_id.trim()) sessionId = obj.payload.session_id.trim();
      if (!cwd && typeof obj.payload.cwd === 'string' && obj.payload.cwd.trim()) {
        cwd = normalizeLocalPath(obj.payload.cwd, { resolveReal: false });
      }
      if (obj.payload.source !== undefined && obj.payload.source !== null) {
        metaSource = typeof obj.payload.source === 'string' ? obj.payload.source : JSON.stringify(obj.payload.source);
      }
      continue;
    }

    if (obj.type === 'turn_context' && obj.payload && !cwd && typeof obj.payload.cwd === 'string' && obj.payload.cwd.trim()) {
      cwd = normalizeLocalPath(obj.payload.cwd, { resolveReal: false });
      continue;
    }

    if (obj.type === 'response_item' && obj.payload) {
      const p = obj.payload;
      if (p.type === 'reasoning') {
        const r = extractReasoningText(p);
        if (r) ensureAssistant(ts).thoughts.push(r);
        continue;
      }
      if (p.type === 'message') {
        if (p.role === 'developer' || p.role === 'system') continue;
        if (p.role === 'user') {
          const rawText = extractCodexContentText(p.content, new Set(['input_text', 'text']));
          const text = stripCodexBoilerplate(rawText);
          if (!text) continue;
          const prev = rawTurns[rawTurns.length - 1];
          if (prev && prev.role === 'user') {
            prev.text = `${prev.text}\n\n${text}`;
          } else {
            rawTurns.push({ role: 'user', text, timestampMs: ts });
          }
        } else if (p.role === 'assistant') {
          const text = extractCodexContentText(p.content, new Set(['output_text', 'text']));
          if (!text) continue;
          const cur = ensureAssistant(ts);
          if (p.phase === 'commentary') cur.commentaries.push(text);
          else cur.finals.push(text);
        }
      }
      continue;
    }

    if (obj.type === 'event_msg' && obj.payload) {
      const p = obj.payload;
      if (p.type === 'user_message' && typeof p.message === 'string' && p.message.trim()) {
        fallbackEvents.push({ role: 'user', text: p.message.trim(), ...(ts !== null ? { timestampMs: ts } : {}) });
      } else if (p.type === 'agent_message' && typeof p.message === 'string' && p.message.trim()) {
        fallbackEvents.push({ role: 'assistant', text: p.message.trim(), ...(ts !== null ? { timestampMs: ts } : {}) });
      }
    }
  }

  const messages = finalizeCodexTurns(rawTurns);
  const finalMessages = messages.length ? messages : fallbackEvents;
  const firstUser = finalMessages.find((m) => m.role === 'user');
  const title = String(titleFromIndex || '').trim() || snippetTitle(firstUser?.text, sessionId);

  return {
    source: 'codex',
    sourceSessionId: sessionId || fallbackSessionId || 'unknown',
    title,
    cwd,
    metaSource,
    model: 'codex',
    createdAtMs,
    updatedAtMs,
    messages: finalMessages,
  };
}

function walkJsonlFiles(dir, out = [], depth = 0) {
  if (depth > 6 || !fs.existsSync(dir)) return out;
  let entries = [];
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) walkJsonlFiles(full, out, depth + 1);
    else if (e.isFile() && e.name.endsWith('.jsonl') && !e.name.endsWith('.lock')) out.push(full);
  }
  return out;
}

export function scanCodex({
  home = os.homedir(),
  codexDir = path.join(home, '.codex'),
} = {}) {
  const warnings = [];
  const projects = [];
  const conversations = [];
  const skills = [];
  const prompts = [];
  const instructions = [];
  let mcpServers = {};

  if (!fs.existsSync(codexDir)) {
    return {
      source: 'codex',
      available: false,
      projects,
      conversations,
      mcpServers,
      skills,
      prompts,
      instructions,
      warnings,
    };
  }

  // 1. config.toml (MCP servers only; do NOT pull 100+ stale [projects] entries)
  const projectMap = new Map(); // pathKey -> { cwd, name, sessionCount }
  const cfgPath = path.join(codexDir, 'config.toml');
  if (fs.existsSync(cfgPath)) {
    try {
      const cfg = parseCodexConfigToml(fs.readFileSync(cfgPath, 'utf8'));
      mcpServers = cfg.mcpServers;
    } catch (err) {
      warnings.push({ source: 'codex', code: 'config-parse-error', path: cfgPath, message: err?.message ?? String(err) });
    }
  }

  // 2. session_index.jsonl (id -> thread_name)
  const titleById = new Map();
  const idxPath = path.join(codexDir, 'session_index.jsonl');
  if (fs.existsSync(idxPath)) {
    try {
      for (const line of fs.readFileSync(idxPath, 'utf8').split(/\r?\n/)) {
        const t = line.trim();
        if (!t) continue;
        try {
          const o = JSON.parse(t);
          if (typeof o?.id === 'string' && typeof o?.thread_name === 'string' && o.thread_name.trim()) {
            titleById.set(o.id.trim(), o.thread_name.trim());
          }
        } catch { /* ignore malformed index line */ }
      }
    } catch { /* ignore */ }
  }

  // 3a. Primary: Codex / ChatGPT Desktop App SQLite stores (state_*.sqlite + thread_history_*.sqlite)
  const seenSessionIds = new Set();
  const sqlRes = scanCodexSqlite(codexDir, titleById, warnings);
  for (const conv of sqlRes.conversations) {
    seenSessionIds.add(conv.sourceSessionId);
    conversations.push(conv);
    if (conv.cwd) {
      const pk = pathCompareKey(conv.cwd);
      if (pk) {
        const entry = projectMap.get(pk) ?? {
          cwd: conv.cwd,
          name: sqlRes.projectNamesByKey.get(pk) || path.basename(conv.cwd) || conv.cwd,
          sessionCount: 0,
        };
        entry.sessionCount++;
        projectMap.set(pk, entry);
      }
    }
  }

  // 3b. Fallback: sessions/**/*.jsonl for older CLI-only sessions (skipping exec/subagent/noise & already-loaded IDs)
  const sessDir = path.join(codexDir, 'sessions');
  const sessionFiles = walkJsonlFiles(sessDir).sort();
  for (const full of sessionFiles) {
    const base = path.basename(full, '.jsonl');
    const idMatch = base.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i);
    const fallbackId = idMatch ? idMatch[1] : base;
    if (seenSessionIds.has(fallbackId)) continue;
    try {
      const raw = fs.readFileSync(full, 'utf8');
      const parsed = parseCodexSessionJsonl(raw, {
        fallbackSessionId: fallbackId,
        titleFromIndex: titleById.get(fallbackId) || '',
      });
      if (seenSessionIds.has(parsed.sourceSessionId)) continue;
      if (parsed.metaSource === 'exec' || String(parsed.metaSource || '').includes('subagent')) continue;
      if (isNoiseCodexCwd(parsed.cwd)) continue;
      if (!parsed.messages.length) continue;
      if (!titleById.has(fallbackId) && titleById.has(parsed.sourceSessionId)) {
        parsed.title = titleById.get(parsed.sourceSessionId);
      }
      parsed.sourcePath = full;
      seenSessionIds.add(parsed.sourceSessionId);
      conversations.push(parsed);
      if (parsed.cwd) {
        const pk = pathCompareKey(parsed.cwd);
        if (pk) {
          const entry = projectMap.get(pk) ?? {
            cwd: parsed.cwd,
            name: sqlRes.projectNamesByKey.get(pk) || path.basename(parsed.cwd) || parsed.cwd,
            sessionCount: 0,
          };
          entry.sessionCount++;
          projectMap.set(pk, entry);
        }
      }
    } catch (err) {
      warnings.push({ source: 'codex', code: 'session-read-error', path: full, message: err?.message ?? String(err) });
    }
  }

  for (const [pk, info] of projectMap.entries()) {
    projects.push({
      source: 'codex',
      name: info.name || path.basename(info.cwd) || info.cwd,
      cwd: info.cwd,
      pathKey: pk,
      sessionCount: info.sessionCount,
    });
  }

  // 4. Skills (~/.codex/skills/*/SKILL.md, skipping dot-dirs like .system)
  const skillsDir = path.join(codexDir, 'skills');
  if (fs.existsSync(skillsDir)) {
    try {
      for (const d of fs.readdirSync(skillsDir, { withFileTypes: true })) {
        if (!d.isDirectory() || d.name.startsWith('.')) continue;
        const skillMd = path.join(skillsDir, d.name, 'SKILL.md');
        if (!fs.existsSync(skillMd)) continue;
        skills.push({
          source: 'codex',
          name: d.name,
          sourceDir: path.join(skillsDir, d.name),
          sourcePath: skillMd,
          content: fs.readFileSync(skillMd, 'utf8'),
        });
      }
    } catch { /* ignore */ }
  }

  // 5. Prompts (~/.codex/prompts/*.md)
  const promptsDir = path.join(codexDir, 'prompts');
  if (fs.existsSync(promptsDir)) {
    try {
      for (const f of fs.readdirSync(promptsDir).filter((x) => x.endsWith('.md')).sort()) {
        const full = path.join(promptsDir, f);
        prompts.push({
          source: 'codex',
          name: f.slice(0, -3),
          sourcePath: full,
          content: fs.readFileSync(full, 'utf8'),
        });
      }
    } catch { /* ignore */ }
  }

  // 6. Global AGENTS.md
  const agentsMdPath = path.join(codexDir, 'AGENTS.md');
  if (fs.existsSync(agentsMdPath)) {
    try {
      const content = fs.readFileSync(agentsMdPath, 'utf8');
      if (content.trim()) {
        instructions.push({
          source: 'codex',
          name: 'from-codex.md',
          sourcePath: agentsMdPath,
          sizeBytes: Buffer.byteLength(content, 'utf8'),
          content,
        });
      }
    } catch { /* ignore */ }
  }

  return {
    source: 'codex',
    available: true,
    projects,
    conversations,
    mcpServers,
    skills,
    prompts,
    instructions,
    warnings,
  };
}

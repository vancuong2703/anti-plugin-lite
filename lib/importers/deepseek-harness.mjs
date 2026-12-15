// 100% read-only scanner & parser for DeepSeek Harness (~/.dsh / $DSH_HOME).
// NEVER reads .credentials.yaml or th-key/ and NEVER evaluates !!js YAML tags.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { normalizeLocalPath, pathCompareKey } from './paths.mjs';

const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd]);
const DEFAULT_MAX_DECOMPRESSED_BYTES = 128 * 1024 * 1024;

const NOISE_CWD_RES = [
  /[\\/]fleet-wt[\\/]/i,
  /[\\/]appdata[\\/]local[\\/]temp(?:[\\/]|$)/i,
  /[\\/]appdata[\\/]local[\\/]agentfleetdesktop(?:[\\/]|$)/i,
  /[\\/]\.tmp(?:[\\/]|$)/i,
  /[\\/]scratchpad(?:[\\/]|$)/i,
];

const FAST_EVENT_NEEDLES = [
  '"session"',
  '"user/message"',
  '"assistant/message"',
  '"session/title"',
  '"model/selection"',
  '"request/header"',
  '"working-directory/change"',
];

const EDIT_TOOL_RE = /^(?:edit|write|multi_edit|multiedit|apply_patch|notebook_edit)$/i;

export function resolveDshDir({ home = os.homedir(), dshDir = '', env = process.env } = {}) {
  if (typeof dshDir === 'string' && dshDir.trim()) {
    return path.resolve(dshDir.trim());
  }
  const resolvedHome = home || os.homedir();
  const envHome = typeof env?.DSH_HOME === 'string' ? env.DSH_HOME.trim() : '';
  if (envHome && path.resolve(resolvedHome) === path.resolve(os.homedir())) {
    return path.resolve(envHome);
  }
  return path.join(resolvedHome, '.dsh');
}

function isNoiseDshCwd(cwd) {
  if (!cwd) return false;
  const s = String(cwd);
  return NOISE_CWD_RES.some((re) => re.test(s));
}

function isSkippableZstdHeader(buf, pos) {
  return pos + 8 <= buf.length
    && (buf[pos] & 0xf0) === 0x50
    && buf[pos + 1] === 0x2a
    && buf[pos + 2] === 0x4d
    && buf[pos + 3] === 0x18;
}

export function decompressZstdFramesSync(buf, { maxBytes = DEFAULT_MAX_DECOMPRESSED_BYTES } = {}) {
  if (typeof zlib.zstdDecompressSync !== 'function') {
    throw new Error('ZSTD_UNSUPPORTED');
  }
  const input = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  const n = input.length;
  if (n === 0) return Buffer.alloc(0);

  const out = [];
  let totalOut = 0;
  let pos = 0;

  while (pos < n && totalOut < maxBytes) {
    if (isSkippableZstdHeader(input, pos)) {
      const skipSize = input.readUInt32LE(pos + 4);
      const nextPos = pos + 8 + skipSize;
      if (!Number.isFinite(nextPos) || nextPos <= pos || nextPos > n) break;
      pos = nextPos;
      continue;
    }

    if (
      pos + 4 > n
      || input[pos] !== 0x28
      || input[pos + 1] !== 0xb5
      || input[pos + 2] !== 0x2f
      || input[pos + 3] !== 0xfd
    ) {
      break;
    }

    let searchFrom = pos + 4;
    let decoded = false;
    while (searchFrom <= n) {
      const next = searchFrom < n ? input.indexOf(ZSTD_MAGIC, searchFrom) : -1;
      const end = next === -1 ? n : next;
      try {
        const chunk = zlib.zstdDecompressSync(input.subarray(pos, end));
        if (totalOut + chunk.length > maxBytes) {
          const remaining = maxBytes - totalOut;
          if (remaining > 0) out.push(chunk.subarray(0, remaining));
          totalOut = maxBytes;
          pos = end;
          decoded = true;
          break;
        }
        out.push(chunk);
        totalOut += chunk.length;
        pos = end;
        decoded = true;
        break;
      } catch {
        if (next === -1) break;
        searchFrom = next + 4;
      }
    }
    if (!decoded) break;
  }

  return Buffer.concat(out);
}

// ---- Safe zero-dependency YAML extractor for @deepseek-ai/dsh-mcp-client in cordis.patch.yml ----

function stripYamlComment(line) {
  let inSingle = false;
  let inDouble = false;
  let inBacktick = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
    } else if (inDouble) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') inDouble = false;
    } else if (inBacktick) {
      if (ch === '\\') { i++; continue; }
      if (ch === '`') inBacktick = false;
    } else {
      if (ch === "'") inSingle = true;
      else if (ch === '"') inDouble = true;
      else if (ch === '`') inBacktick = true;
      else if (ch === '#' && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
    }
  }
  return line;
}

function unquoteYamlString(s) {
  const v = String(s || '').trim();
  if (v.length >= 2 && v.startsWith("'") && v.endsWith("'")) {
    return v.slice(1, -1).replace(/''/g, "'");
  }
  if (v.length >= 2 && v.startsWith('"') && v.endsWith('"')) {
    return v.slice(1, -1).replace(/\\(["\\/bfnrt])/g, (_, esc) => {
      if (esc === 'n') return '\n';
      if (esc === 'r') return '\r';
      if (esc === 't') return '\t';
      if (esc === 'b') return '\b';
      if (esc === 'f') return '\f';
      return esc;
    });
  }
  return v;
}

function splitYamlInlineArray(inner) {
  const out = [];
  let cur = '';
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (inSingle) {
      cur += ch;
      if (ch === "'") inSingle = false;
    } else if (inDouble) {
      cur += ch;
      if (ch === '\\' && i + 1 < inner.length) { cur += inner[++i]; continue; }
      if (ch === '"') inDouble = false;
    } else if (ch === "'") {
      inSingle = true;
      cur += ch;
    } else if (ch === '"') {
      inDouble = true;
      cur += ch;
    } else if (ch === ',') {
      if (cur.trim()) out.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function normalizeDshJsTag(exprRaw) {
  const unwrapped = unquoteYamlString(String(exprRaw || '').trim()).trim();
  if (!unwrapped) return null;
  if (/\bprocess\.cwd\s*\(\s*\)/.test(unwrapped)) return null;

  // Direct process.env.VAR or process.env['VAR'] / process.env["VAR"]
  const directDot = unwrapped.match(/^process\.env\.([A-Za-z_][A-Za-z0-9_]*)$/);
  if (directDot) return `\${${directDot[1]}}`;
  const directBracket = unwrapped.match(/^process\.env\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]$/);
  if (directBracket) return `\${${directBracket[1]}}`;

  // Template literal `...${process.env.VAR}...`
  if (unwrapped.startsWith('`') && unwrapped.endsWith('`') && unwrapped.length >= 2) {
    let body = unwrapped.slice(1, -1);
    let safe = true;
    body = body.replace(/\$\{([^}]+)\}/g, (_, inner) => {
      const t = inner.trim();
      const m1 = t.match(/^process\.env\.([A-Za-z_][A-Za-z0-9_]*)$/);
      if (m1) return `\${${m1[1]}}`;
      const m2 = t.match(/^process\.env\[\s*['"]([A-Za-z_][A-Za-z0-9_]*)['"]\s*\]$/);
      if (m2) return `\${${m2[1]}}`;
      safe = false;
      return '';
    });
    if (safe) return body;
  }

  return null;
}

function normalizeDshYamlValue(raw) {
  const v = String(raw || '').trim();
  if (!v || v === '~' || v === 'null') return null;
  if (/^!!js\b/i.test(v)) {
    return normalizeDshJsTag(v.replace(/^!!js\b/i, '').trim());
  }
  if (v === 'true') return true;
  if (v === 'false') return false;
  if (v.startsWith('[') && v.endsWith(']')) {
    const inner = v.slice(1, -1).trim();
    if (!inner) return [];
    return splitYamlInlineArray(inner)
      .map((item) => normalizeDshYamlValue(item))
      .filter((item) => item !== null && item !== undefined);
  }
  return unquoteYamlString(v);
}

function splitYamlKeyVal(str) {
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (inSingle) {
      if (ch === "'") inSingle = false;
    } else if (inDouble) {
      if (ch === '\\') { i++; continue; }
      if (ch === '"') inDouble = false;
    } else {
      if (ch === "'") inSingle = true;
      else if (ch === '"') inDouble = true;
      else if (ch === ':' && (i + 1 === str.length || /\s/.test(str[i + 1]))) {
        return [unquoteYamlString(str.slice(0, i)), str.slice(i + 1).trim()];
      }
    }
  }
  return null;
}

export function parseDshCordisPatchMcp(yamlText) {
  const mcpServers = {};
  const lines = String(yamlText || '').split(/\r?\n/);

  const blocks = [];
  let cur = null;
  let pluginIndent = -1;
  let configIndent = -1;
  let subSection = '';
  let subIndent = -1;

  const flush = () => {
    if (cur) blocks.push(cur);
    cur = null;
    pluginIndent = -1;
    configIndent = -1;
    subSection = '';
    subIndent = -1;
  };

  for (const rawLine of lines) {
    const stripped = stripYamlComment(rawLine);
    if (!stripped.trim()) continue;
    const indent = stripped.length - stripped.trimStart().length;
    const content = stripped.trim();

    // Wrapper `- insert:` starts an insert list; flush current block and continue
    if (/^-\s+insert\s*:?\s*$/.test(content)) {
      flush();
      continue;
    }

    // Inside config.args multi-line list
    if (cur && configIndent >= 0 && subSection === 'args' && indent >= subIndent && content.startsWith('- ')) {
      const val = normalizeDshYamlValue(content.slice(2));
      if (val !== null && val !== undefined) {
        cur.config.args = Array.isArray(cur.config.args) ? cur.config.args : [];
        cur.config.args.push(String(val));
      }
      continue;
    }

    // List item at top-level or sibling plugin indent starts a new plugin entry
    if (content.startsWith('- ') && (cur === null || indent <= pluginIndent || (configIndent >= 0 && indent < configIndent))) {
      flush();
      cur = { id: '', name: '', config: {} };
      pluginIndent = indent;
      const kv = splitYamlKeyVal(content.slice(2).trim());
      if (kv) {
        const [k, vRaw] = kv;
        if (k === 'id') cur.id = String(normalizeDshYamlValue(vRaw) ?? '');
        else if (k === 'name') cur.name = String(normalizeDshYamlValue(vRaw) ?? '');
      }
      continue;
    }

    if (!cur) continue;

    // Dedent back to or before pluginIndent ends the current block
    if (indent <= pluginIndent) {
      flush();
      continue;
    }

    // Inside config sub-map (env / headers)
    if (configIndent >= 0 && (subSection === 'env' || subSection === 'headers')) {
      if (indent > subIndent) {
        const kv = splitYamlKeyVal(content);
        if (kv) {
          const [k, vRaw] = kv;
          const val = normalizeDshYamlValue(vRaw);
          if (k && val !== null && val !== undefined) {
            cur.config[subSection] = cur.config[subSection] || {};
            cur.config[subSection][k] = String(val);
          }
        }
        continue;
      }
      subSection = '';
      subIndent = -1;
    }

    // Reset args section when dedented back to config key level
    if (subSection === 'args' && indent <= subIndent && !content.startsWith('- ')) {
      subSection = '';
      subIndent = -1;
    }

    // Inside config:
    if (configIndent >= 0 && indent > configIndent) {
      const kv = splitYamlKeyVal(content);
      if (!kv) continue;
      const [k, vRaw] = kv;
      if ((k === 'env' || k === 'headers') && !vRaw) {
        subSection = k;
        subIndent = indent;
        cur.config[k] = cur.config[k] || {};
      } else if (k === 'args' && !vRaw) {
        subSection = 'args';
        subIndent = indent;
        cur.config.args = [];
      } else {
        const val = normalizeDshYamlValue(vRaw);
        if (val !== null && val !== undefined) {
          cur.config[k] = val;
        }
      }
      continue;
    }

    // Leaving config: back to plugin property level
    if (configIndent >= 0 && indent <= configIndent) {
      configIndent = -1;
      subSection = '';
      subIndent = -1;
    }

    const kv = splitYamlKeyVal(content);
    if (!kv) continue;
    const [k, vRaw] = kv;
    if (k === 'id') cur.id = String(normalizeDshYamlValue(vRaw) ?? '');
    else if (k === 'name') cur.name = String(normalizeDshYamlValue(vRaw) ?? '');
    else if (k === 'config' && !vRaw) {
      configIndent = indent;
    }
  }
  flush();

  for (const b of blocks) {
    if (b.name !== '@deepseek-ai/dsh-mcp-client') continue;
    const c = b.config || {};
    const serverName = String(c.serverName || b.id || '').trim();
    if (!serverName) continue;

    const srv = {};
    if (typeof c.command === 'string' && c.command.trim()) srv.command = c.command.trim();
    if (Array.isArray(c.args) && c.args.length) srv.args = c.args.map((a) => String(a));
    if (typeof c.cwd === 'string' && c.cwd.trim()) srv.cwd = c.cwd.trim();
    if (typeof c.url === 'string' && c.url.trim()) srv.url = c.url.trim();
    if (c.env && typeof c.env === 'object' && Object.keys(c.env).length) srv.env = c.env;
    if (c.headers && typeof c.headers === 'object' && Object.keys(c.headers).length) srv.headers = c.headers;
    if (typeof c.disabled === 'boolean') srv.disabled = c.disabled;
    if (typeof c.transport === 'string' && c.transport.trim().toLowerCase() === 'sse') {
      srv.type = 'sse';
    }

    if (srv.command || srv.url) {
      mcpServers[serverName] = srv;
    }
  }

  return mcpServers;
}

// ---- Session JSONL parser ----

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
  if (!clean) return fallback || 'DeepSeek Harness Session';
  return clean.length > 80 ? `${clean.slice(0, 77).trim()}...` : clean;
}

function stripDshUserBoilerplate(text) {
  return String(text || '')
    .replace(/^\uFEFF/, '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .trim();
}

function extractDshUserContent(content) {
  if (typeof content === 'string') return stripDshUserBoilerplate(content);
  if (!Array.isArray(content)) return '';
  const texts = [];
  let imageCount = 0;
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text' && typeof part.text === 'string') {
      const cleaned = stripDshUserBoilerplate(part.text);
      if (cleaned) texts.push(cleaned);
    } else if (part.type === 'image' || part.type === 'image_url') {
      imageCount++;
    }
  }
  if (texts.length) return texts.join('\n\n').trim();
  if (imageCount > 0) return imageCount > 1 ? `[Image ×${imageCount}]` : '[Image]';
  return '';
}

function extractEditedFileFromArgs(rawArgs) {
  let parsed = rawArgs;
  if (typeof rawArgs === 'string') {
    const t = rawArgs.trim();
    if (!t || t[0] !== '{') return '';
    try { parsed = JSON.parse(t); } catch { return ''; }
  }
  if (!parsed || typeof parsed !== 'object') return '';
  const fp = parsed.file_path || parsed.path || parsed.target_file || '';
  return typeof fp === 'string' && fp.trim() ? path.basename(fp.trim()) : '';
}

function extractDshAssistantParts(content) {
  if (typeof content === 'string') return { text: content.trim(), thinking: '', tools: [], editedFiles: [] };
  if (!Array.isArray(content)) return { text: '', thinking: '', tools: [], editedFiles: [] };
  const texts = [];
  const thoughts = [];
  const tools = [];
  const editedFiles = [];
  for (const part of content) {
    if (!part || typeof part !== 'object') continue;
    if (part.type === 'text' && typeof part.text === 'string' && part.text.trim()) {
      texts.push(part.text.trim());
    } else if ((part.type === 'reasoning' || part.type === 'thinking') && typeof (part.text ?? part.thinking) === 'string') {
      const t = String(part.text ?? part.thinking).trim();
      if (t) thoughts.push(t);
    } else if ((part.type === 'tool-call' || part.type === 'tool_use') && typeof part.name === 'string' && part.name.trim()) {
      const tName = part.name.trim();
      tools.push(tName);
      if (EDIT_TOOL_RE.test(tName)) {
        const edited = extractEditedFileFromArgs(part.arguments ?? part.input);
        if (edited) editedFiles.push(edited);
      }
    }
  }
  return {
    text: texts.join('\n\n').trim(),
    thinking: thoughts.join('\n\n').trim(),
    tools,
    editedFiles,
  };
}

function formatToolTrace(toolCounts, editedFiles) {
  let total = 0;
  for (const c of toolCounts.values()) total += c;
  if (total === 0) return '';
  const summary = [...toolCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 12)
    .map(([name, c]) => (c > 1 ? `${name} ×${c}` : name))
    .join(', ');
  const lines = [`Tools (${total}): ${summary}`];
  if (editedFiles.size > 0) {
    lines.push(`Files edited: ${[...editedFiles].slice(0, 15).join(', ')}`);
  }
  return lines.join('\n').slice(0, 1200);
}

function lineMayBeRelevant(line) {
  for (let i = 0; i < FAST_EVENT_NEEDLES.length; i++) {
    if (line.includes(FAST_EVENT_NEEDLES[i])) return true;
  }
  return false;
}

export function parseDeepSeekSessionJsonl(
  jsonlText,
  { fallbackSessionId = '', fallbackCwd = '', titleFromCache = '' } = {},
) {
  const lines = String(jsonlText || '').split(/\r?\n/);
  let sessionId = fallbackSessionId;
  let cwd = fallbackCwd ? normalizeLocalPath(fallbackCwd, { resolveReal: false }) : '';
  let sessionTitle = '';
  let model = '';
  let isSubagent = false;
  let createdAtMs = null;
  let updatedAtMs = null;

  const rawTurns = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed[0] !== '{') continue;
    if (!lineMayBeRelevant(trimmed)) continue;

    let obj;
    try { obj = JSON.parse(trimmed); } catch { continue; }
    if (!obj || typeof obj !== 'object') continue;

    const ts = parseTimestampMs(obj.time ?? obj.createdAt ?? obj.timestamp);
    if (ts !== null) {
      if (createdAtMs === null || ts < createdAtMs) createdAtMs = ts;
      if (updatedAtMs === null || ts > updatedAtMs) updatedAtMs = ts;
    }

    if (obj.type === 'session') {
      if (typeof obj.id === 'string' && obj.id.trim()) sessionId = obj.id.trim();
      if (typeof obj.cwd === 'string' && obj.cwd.trim()) {
        cwd = normalizeLocalPath(obj.cwd, { resolveReal: false });
      }
      if (obj.parentSession || obj.origin === 'subagent' || Number(obj.delegationDepth) > 0) {
        isSubagent = true;
      }
      continue;
    }

    if (obj.type === 'working-directory/change') {
      if (!cwd && typeof obj.data?.cwd === 'string' && obj.data.cwd.trim()) {
        cwd = normalizeLocalPath(obj.data.cwd, { resolveReal: false });
      }
      continue;
    }

    if (obj.type === 'session/title') {
      if (typeof obj.data?.title === 'string' && obj.data.title.trim()) {
        sessionTitle = obj.data.title.trim();
      }
      continue;
    }

    if (obj.type === 'model/selection') {
      if (typeof obj.data?.model === 'string' && obj.data.model.trim()) {
        model = obj.data.model.trim();
      }
      continue;
    }

    if (obj.type === 'request/header') {
      if (!model && typeof obj.data?.header?.config?.model === 'string' && obj.data.header.config.model.trim()) {
        model = obj.data.header.config.model.trim();
      }
      continue;
    }

    if (obj.type === 'user/message') {
      const kind = obj.data?.source?.kind;
      if (kind && kind !== 'user') continue;
      if (!kind) {
        const rawFirst = typeof obj.data?.content === 'string'
          ? obj.data.content.trim()
          : (Array.isArray(obj.data?.content) ? String(obj.data.content[0]?.text || '').trim() : '');
        if (rawFirst.startsWith('<system-reminder>')) continue;
      }
      const text = extractDshUserContent(obj.data?.content);
      if (!text) continue;
      const prev = rawTurns[rawTurns.length - 1];
      if (prev && prev.role === 'user') {
        prev.text = `${prev.text}\n\n${text}`;
      } else {
        rawTurns.push({ role: 'user', text, timestampMs: ts });
      }
      continue;
    }

    if (obj.type === 'assistant/message') {
      const content = obj.data?.message?.content ?? obj.data?.content;
      const { text, thinking, tools, editedFiles } = extractDshAssistantParts(content);
      if (!text && !thinking && !tools.length) continue;
      let cur = rawTurns[rawTurns.length - 1];
      if (!cur || cur.role !== 'assistant') {
        cur = {
          role: 'assistant',
          textBursts: [],
          thoughts: [],
          toolCounts: new Map(),
          editedFiles: new Set(),
          startedAtMs: ts,
          timestampMs: ts,
        };
        rawTurns.push(cur);
      }
      if (text) cur.textBursts.push(text);
      if (thinking) cur.thoughts.push(thinking);
      for (const tName of tools) cur.toolCounts.set(tName, (cur.toolCounts.get(tName) || 0) + 1);
      for (const f of editedFiles) cur.editedFiles.add(f);
      if (ts !== null) {
        if (cur.startedAtMs === null) cur.startedAtMs = ts;
        cur.timestampMs = ts;
      }
    }
  }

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
    const toolTrace = formatToolTrace(t.toolCounts, t.editedFiles);
    if (!t.textBursts.length && !toolTrace) continue;

    const finalText = t.textBursts.length
      ? t.textBursts[t.textBursts.length - 1]
      : `[Completed tool actions]\n${toolTrace}`;
    const intermediate = t.textBursts.length > 1 ? t.textBursts.slice(0, -1) : [];

    const thoughtParts = [];
    if (t.thoughts.length) thoughtParts.push(t.thoughts.join('\n\n'));
    if (intermediate.length) thoughtParts.push(intermediate.join('\n\n'));
    if (toolTrace && t.textBursts.length > 0) thoughtParts.push(toolTrace);
    const thinking = thoughtParts.join('\n\n').trim();

    messages.push({
      role: 'assistant',
      text: finalText,
      ...(thinking ? { thinking } : {}),
      ...(t.startedAtMs !== null ? { startedAtMs: t.startedAtMs } : {}),
      ...(t.timestampMs !== null ? { timestampMs: t.timestampMs } : {}),
    });
  }

  const firstUser = messages.find((m) => m.role === 'user');
  const title = sessionTitle || String(titleFromCache || '').trim() || snippetTitle(firstUser?.text, sessionId);

  return {
    source: 'deepseek-harness',
    sourceSessionId: sessionId || fallbackSessionId || 'unknown',
    title,
    cwd,
    model: model || 'deepseek-harness',
    isSubagent,
    createdAtMs,
    updatedAtMs,
    messages,
  };
}

// ---- Directory scanner ----

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function findSessionDataFile(sessionDir) {
  let entries;
  try { entries = fs.readdirSync(sessionDir, { withFileTypes: true }); } catch { return null; }
  const files = entries.filter((e) => e.isFile()).map((e) => e.name);
  if (files.includes('session.v4.jsonl.zstd')) {
    return { filePath: path.join(sessionDir, 'session.v4.jsonl.zstd'), zstd: true };
  }
  const anyZstd = files.filter((f) => /^session.*\.jsonl\.zstd$/i.test(f)).sort().pop();
  if (anyZstd) return { filePath: path.join(sessionDir, anyZstd), zstd: true };
  const anyJsonl = files.filter((f) => /^session.*\.jsonl$/i.test(f)).sort().pop();
  if (anyJsonl) return { filePath: path.join(sessionDir, anyJsonl), zstd: false };
  return null;
}

function readDshSessionHeaderFast(filePath, isZstd) {
  let fd = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const headBuf = Buffer.alloc(8192);
    const bytesRead = fs.readSync(fd, headBuf, 0, headBuf.length, 0);
    if (bytesRead <= 0) return null;
    const slice = headBuf.subarray(0, bytesRead);
    let firstText = '';
    if (isZstd) {
      if (typeof zlib.zstdDecompressSync !== 'function') return null;
      const nextMagic = slice.indexOf(ZSTD_MAGIC, 4);
      const frameSlice = nextMagic > 0 ? slice.subarray(0, nextMagic) : slice;
      firstText = zlib.zstdDecompressSync(frameSlice).toString('utf8');
    } else {
      firstText = slice.toString('utf8');
    }
    const firstLine = firstText.split(/\r?\n/, 1)[0]?.trim() || '';
    if (!firstLine || firstLine[0] !== '{') return null;
    const obj = JSON.parse(firstLine);
    return obj && obj.type === 'session' ? obj : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function readProjCacheMeta(root, sessionId) {
  if (!sessionId) return { title: '', cwd: '' };
  const safeId = path.basename(sessionId);
  const cachePath = path.join(root, 'storages', 'session_projcache', 'sessions', `${safeId}.json`);
  const parsed = readJsonSafe(cachePath);
  const title = typeof parsed?.record?.rows?.title?.val === 'string'
    ? parsed.record.rows.title.val.trim()
    : '';
  const cwd = typeof parsed?.record?.identity?.cwd === 'string'
    ? normalizeLocalPath(parsed.record.identity.cwd, { resolveReal: false })
    : '';
  return { title, cwd };
}

function collectCordisPatchFiles(root) {
  const out = [];
  const rootPatch = path.join(root, 'cordis.patch.yml');
  if (fs.existsSync(rootPatch)) out.push(rootPatch);

  const profilesDir = path.join(root, 'profiles');
  if (fs.existsSync(profilesDir)) {
    const preferred = ['desktop', 'web', 'headless'];
    const seen = new Set();
    for (const pName of preferred) {
      const fp = path.join(profilesDir, pName, 'cordis.patch.yml');
      if (fs.existsSync(fp)) {
        out.push(fp);
        seen.add(pName);
      }
    }
    try {
      const rest = fs.readdirSync(profilesDir, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !seen.has(d.name))
        .map((d) => d.name)
        .sort();
      for (const pName of rest) {
        const fp = path.join(profilesDir, pName, 'cordis.patch.yml');
        if (fs.existsSync(fp)) out.push(fp);
      }
    } catch { /* ignore */ }
  }
  return out;
}

export function scanDeepSeekHarness({
  home = os.homedir(),
  dshDir = '',
  env = process.env,
} = {}) {
  const root = resolveDshDir({ home, dshDir, env });
  const warnings = [];
  const projects = [];
  const conversations = [];
  const mcpServers = {};
  const skills = [];
  const prompts = [];
  const instructions = [];

  if (!fs.existsSync(root)) {
    return {
      source: 'deepseek-harness',
      available: false,
      root,
      projects,
      conversations,
      mcpServers,
      skills,
      prompts,
      instructions,
      warnings,
    };
  }

  // 1. Read workspace display names from storages/workspace.json
  const projectNamesByKey = new Map();
  const wsData = readJsonSafe(path.join(root, 'storages', 'workspace.json'));
  const wsTable = wsData?.tables?.workspaces;
  if (wsTable && typeof wsTable === 'object') {
    for (const w of Object.values(wsTable)) {
      if (!w || typeof w !== 'object') continue;
      const cleanPath = normalizeLocalPath(w.path || '', { resolveReal: false });
      const pk = pathCompareKey(cleanPath);
      if (pk && typeof w.title === 'string' && w.title.trim() && !projectNamesByKey.has(pk)) {
        projectNamesByKey.set(pk, w.title.trim());
      }
    }
  }

  // 2. Scan sessions/<projSlug>/<sessionId>/session*.jsonl(.zstd)
  const sessionsRoot = path.join(root, 'sessions');
  const projectMap = new Map(); // pathKey -> { cwd, name, sessionCount }
  const seenSessionIds = new Set();
  let zstdUnsupportedWarned = false;

  if (fs.existsSync(sessionsRoot)) {
    let projDirs = [];
    try {
      projDirs = fs.readdirSync(sessionsRoot, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
    } catch { projDirs = []; }

    for (const projSlug of projDirs) {
      const projPath = path.join(sessionsRoot, projSlug);
      let sessEntries = [];
      try {
        sessEntries = fs.readdirSync(projPath, { withFileTypes: true })
          .filter((e) => e.isDirectory())
          .map((e) => e.name)
          .sort();
      } catch { continue; }

      for (const sessDirName of sessEntries) {
        const sessDirPath = path.join(projPath, sessDirName);
        const found = findSessionDataFile(sessDirPath);
        if (!found) continue;

        if (found.zstd && typeof zlib.zstdDecompressSync !== 'function') {
          if (!zstdUnsupportedWarned) {
            zstdUnsupportedWarned = true;
            warnings.push({
              source: 'deepseek-harness',
              code: 'zstd-unsupported',
              path: found.filePath,
              message: 'Current Node runtime does not support zstdDecompressSync; skipping .zstd sessions.',
            });
          }
          continue;
        }

        const fastHeader = readDshSessionHeaderFast(found.filePath, found.zstd);
        if (fastHeader) {
          if (fastHeader.parentSession || fastHeader.origin === 'subagent' || Number(fastHeader.delegationDepth) > 0) {
            continue;
          }
          const headerCwd = normalizeLocalPath(fastHeader.cwd || '', { resolveReal: false });
          if (isNoiseDshCwd(headerCwd)) continue;
        }

        try {
          const rawText = found.zstd
            ? decompressZstdFramesSync(fs.readFileSync(found.filePath)).toString('utf8')
            : fs.readFileSync(found.filePath, 'utf8');
          const cachedMeta = readProjCacheMeta(root, fastHeader?.id || sessDirName);
          const parsed = parseDeepSeekSessionJsonl(rawText, {
            fallbackSessionId: sessDirName,
            fallbackCwd: cachedMeta.cwd,
            titleFromCache: cachedMeta.title,
          });
          if (parsed.isSubagent) continue;
          if (isNoiseDshCwd(parsed.cwd)) continue;
          if (!parsed.messages.length) continue;
          if (seenSessionIds.has(parsed.sourceSessionId)) continue;

          seenSessionIds.add(parsed.sourceSessionId);
          const { isSubagent: _omit, ...conv } = parsed;
          conv.sourcePath = found.filePath;
          conversations.push(conv);

          if (conv.cwd) {
            const pk = pathCompareKey(conv.cwd);
            if (pk) {
              const entry = projectMap.get(pk) ?? {
                cwd: conv.cwd,
                name: projectNamesByKey.get(pk) || path.basename(conv.cwd) || conv.cwd,
                sessionCount: 0,
              };
              entry.sessionCount++;
              projectMap.set(pk, entry);
            }
          }
        } catch (err) {
          warnings.push({
            source: 'deepseek-harness',
            code: 'session-read-error',
            path: found.filePath,
            message: err?.message ?? String(err),
          });
        }
      }
    }
  }

  conversations.sort((a, b) => (b.updatedAtMs ?? b.createdAtMs ?? 0) - (a.updatedAtMs ?? a.createdAtMs ?? 0));

  for (const [pk, info] of projectMap.entries()) {
    projects.push({
      source: 'deepseek-harness',
      name: info.name || path.basename(info.cwd) || info.cwd,
      cwd: info.cwd,
      pathKey: pk,
      sessionCount: info.sessionCount,
    });
  }

  // 3. Scan MCP servers from cordis.patch.yml (root + profiles/*)
  for (const patchFile of collectCordisPatchFiles(root)) {
    try {
      const parsedMcp = parseDshCordisPatchMcp(fs.readFileSync(patchFile, 'utf8'));
      for (const [name, cfg] of Object.entries(parsedMcp)) {
        if (!Object.hasOwn(mcpServers, name)) mcpServers[name] = cfg;
      }
    } catch (err) {
      warnings.push({
        source: 'deepseek-harness',
        code: 'config-parse-error',
        path: patchFile,
        message: err?.message ?? String(err),
      });
    }
  }

  // 4. Skills (<root>/skills/<name>/SKILL.md)
  const skillsDir = path.join(root, 'skills');
  if (fs.existsSync(skillsDir)) {
    try {
      for (const d of fs.readdirSync(skillsDir, { withFileTypes: true })) {
        if (!d.isDirectory() || d.name.startsWith('.')) continue;
        const skillMd = path.join(skillsDir, d.name, 'SKILL.md');
        if (!fs.existsSync(skillMd)) continue;
        skills.push({
          source: 'deepseek-harness',
          name: d.name,
          sourceDir: path.join(skillsDir, d.name),
          sourcePath: skillMd,
          content: fs.readFileSync(skillMd, 'utf8'),
        });
      }
    } catch { /* ignore */ }
  }

  // 5. Global AGENTS.md
  const agentsMdPath = path.join(root, 'AGENTS.md');
  if (fs.existsSync(agentsMdPath)) {
    try {
      const content = fs.readFileSync(agentsMdPath, 'utf8');
      if (content.trim()) {
        instructions.push({
          source: 'deepseek-harness',
          name: 'from-deepseek-harness.md',
          sourcePath: agentsMdPath,
          sizeBytes: Buffer.byteLength(content, 'utf8'),
          content,
        });
      }
    } catch { /* ignore */ }
  }

  return {
    source: 'deepseek-harness',
    available: true,
    root,
    projects,
    conversations,
    mcpServers,
    skills,
    prompts,
    instructions,
    warnings,
  };
}

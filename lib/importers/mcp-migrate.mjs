// 100% read-only normalizer for MCP servers, skills/commands, Claude subagents, and rules
// following Antigravity's migrate-agent-settings specification.
import os from 'node:os';
import path from 'node:path';

export const ALLOWED_MCP_KEYS = Object.freeze([
  'command',
  'args',
  'env',
  'cwd',
  'url',
  'headers',
  'disabled',
  'variables',
]);

export const RULE_MAX_BYTES = 24 * 1024;

const BUILTIN_AGENTS = new Set([
  'self',
  'browser',
  'research',
  'deepagent',
  'review-agent',
  'image-generator',
]);

const DEFAULT_NATIVE_TOOLS = [
  'read_file',
  'edit_file',
  'write_file',
  'run_command',
  'manage_task',
  'search_web',
];

const CLAUDE_TOOL_MAP = {
  read: ['read_file'],
  glob: ['read_file'],
  grep: ['read_file'],
  edit: ['edit_file'],
  multiedit: ['edit_file'],
  write: ['write_file'],
  bash: ['run_command', 'manage_task'],
  websearch: ['search_web'],
  webfetch: ['search_web'],
};

function varTitle(name) {
  return String(name || '')
    .split(/[_-]+/)
    .filter(Boolean)
    .map((w) => w[0].toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

function addVariable(varsMap, name, defaultVal = '') {
  if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) return;
  const existing = varsMap.get(name);
  const desc = defaultVal
    ? `Environment variable ${name} (default: ${defaultVal}).`
    : `Environment variable ${name}.`;
  if (!existing) {
    varsMap.set(name, { name, title: varTitle(name), description: desc });
  } else if (defaultVal && !existing.description.includes('default:')) {
    existing.description = desc;
  }
}

function normalizePlaceholders(str, varsMap) {
  if (typeof str !== 'string') return str;
  // 1. ${env:VAR} -> ${VAR}
  let out = str.replace(/\$\{env:([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
    addVariable(varsMap, name);
    return `\${${name}}`;
  });
  // 2. ${VAR:-default} -> ${VAR}
  out = out.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*):-([^}]*)\}/g, (_, name, def) => {
    addVariable(varsMap, name, def);
    return `\${${name}}`;
  });
  // 3. Existing ${VAR}
  out = out.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_, name) => {
    addVariable(varsMap, name);
    return `\${${name}}`;
  });
  // 4. Bare $VAR (not preceded by $ or \)
  out = out.replace(/(^|[^$\\])\$([A-Za-z_][A-Za-z0-9_]*)\b/g, (_, pre, name) => {
    addVariable(varsMap, name);
    return `${pre}\${${name}}`;
  });
  return out;
}

function isRedundantPassThrough(key, val) {
  if (typeof val !== 'string') return false;
  const v = val.trim();
  return v === `\${${key}}` || v === `$${key}` || v === `\${env:${key}}`;
}

function resolveCwd(rawCwd, { homeDir = os.homedir(), workspaceDir = '' } = {}) {
  if (typeof rawCwd !== 'string' || !rawCwd.trim()) return '';
  let s = rawCwd.trim();
  if (workspaceDir) s = s.replace(/\$\{workspaceFolder\}/g, workspaceDir);
  s = s.replace(/^\$HOME(?=[\\/]|$)/, homeDir).replace(/^~(?=[\\/]|$)/, homeDir);
  return path.isAbsolute(s) ? path.normalize(s) : (workspaceDir ? path.resolve(workspaceDir, s) : path.resolve(s));
}

function isLegacySse(raw, url) {
  if (String(raw?.type || '').toLowerCase() === 'sse') return true;
  if (typeof url === 'string' && url.trim()) {
    try {
      const u = new URL(url.trim());
      if (/\/sse\/?$/i.test(u.pathname)) return true;
    } catch {
      if (/\/sse\/?$/i.test(url.trim())) return true;
    }
  }
  return false;
}

function stableJson(obj) {
  if (obj === null || typeof obj !== 'object') return JSON.stringify(obj);
  if (Array.isArray(obj)) return `[${obj.map(stableJson).join(',')}]`;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableJson(obj[k])}`).join(',')}}`;
}

function serverIdentity(cfg) {
  const norm = {};
  for (const k of ['command', 'args', 'env', 'cwd', 'url', 'headers', 'disabled']) {
    if (cfg?.[k] !== undefined) norm[k] = cfg[k];
  }
  if (Array.isArray(cfg?.variables) && cfg.variables.length) {
    norm.variables = cfg.variables.map((v) => (typeof v === 'string' ? v : v?.name)).filter(Boolean).sort();
  }
  return stableJson(norm);
}

function redactValue(val) {
  if (typeof val !== 'string') return val;
  if (/^\$\{[A-Za-z_][A-Za-z0-9_]*\}$/.test(val.trim())) return val.trim();
  if (/^Bearer\s+\$\{[A-Za-z_][A-Za-z0-9_]*\}$/i.test(val.trim())) return val.trim();
  return '<redacted>';
}

function redactServerPreview(cfg) {
  const out = {};
  if (cfg.command) out.command = cfg.command;
  if (cfg.args) out.args = [...cfg.args];
  if (cfg.cwd) out.cwd = cfg.cwd;
  if (cfg.url) out.url = cfg.url;
  if (cfg.disabled !== undefined) out.disabled = cfg.disabled;
  if (cfg.env) {
    out.env = Object.fromEntries(Object.entries(cfg.env).map(([k, v]) => [k, redactValue(v)]));
  }
  if (cfg.headers) {
    out.headers = Object.fromEntries(Object.entries(cfg.headers).map(([k, v]) => [k, redactValue(v)]));
  }
  if (cfg.variables) out.variables = cfg.variables.map((v) => ({ ...v }));
  return out;
}

export function normalizeMcpServer(
  name,
  raw,
  {
    source = 'imported',
    existingNames = new Set(),
    existingServers = {},
    homeDir = os.homedir(),
    workspaceDir = '',
  } = {},
) {
  if (!name || typeof name !== 'string' || !raw || typeof raw !== 'object') {
    throw new Error('INVALID_MCP_SERVER');
  }
  const varsMap = new Map();
  const warnings = [];
  const config = {};

  if (typeof raw.command === 'string' && raw.command.trim()) {
    config.command = normalizePlaceholders(raw.command.trim(), varsMap);
  }
  if (Array.isArray(raw.args)) {
    config.args = raw.args.map((a) => normalizePlaceholders(String(a), varsMap));
  }
  if (typeof raw.cwd === 'string' && raw.cwd.trim()) {
    config.cwd = resolveCwd(raw.cwd, { homeDir, workspaceDir });
  }

  // Stdio env: drop redundant pass-through entries, normalize remaining placeholders
  if (raw.env && typeof raw.env === 'object' && !Array.isArray(raw.env)) {
    const cleanEnv = {};
    for (const [k, v] of Object.entries(raw.env)) {
      if (v === undefined || v === null) continue;
      const strVal = String(v);
      if (isRedundantPassThrough(k, strVal)) continue;
      cleanEnv[k] = normalizePlaceholders(strVal, varsMap);
    }
    if (Object.keys(cleanEnv).length) config.env = cleanEnv;
  }

  // Remote URL (Claude/Codex `url`, Gemini `httpUrl`)
  const rawUrl = typeof raw.httpUrl === 'string' && raw.httpUrl.trim()
    ? raw.httpUrl.trim()
    : (typeof raw.url === 'string' && raw.url.trim() ? raw.url.trim() : '');
  if (rawUrl) {
    config.url = normalizePlaceholders(rawUrl, varsMap);
  }

  // Headers: merge `headers`, Codex `http_headers`, Codex `env_http_headers`, Codex `bearer_token_env_var`
  const mergedHeaders = {};
  if (raw.headers && typeof raw.headers === 'object') {
    for (const [k, v] of Object.entries(raw.headers)) {
      if (v !== undefined && v !== null) mergedHeaders[k] = normalizePlaceholders(String(v), varsMap);
    }
  }
  if (raw.http_headers && typeof raw.http_headers === 'object') {
    for (const [k, v] of Object.entries(raw.http_headers)) {
      if (v !== undefined && v !== null) mergedHeaders[k] = normalizePlaceholders(String(v), varsMap);
    }
  }
  if (raw.env_http_headers && typeof raw.env_http_headers === 'object') {
    for (const [headerName, envVar] of Object.entries(raw.env_http_headers)) {
      const varName = String(envVar || '').trim();
      if (!varName) continue;
      addVariable(varsMap, varName);
      mergedHeaders[headerName] = `\${${varName}}`;
    }
  }
  if (typeof raw.bearer_token_env_var === 'string' && raw.bearer_token_env_var.trim()) {
    const varName = raw.bearer_token_env_var.trim();
    addVariable(varsMap, varName);
    mergedHeaders.Authorization = `Bearer \${${varName}}`;
  }
  if (Object.keys(mergedHeaders).length) config.headers = mergedHeaders;

  if (typeof raw.disabled === 'boolean') config.disabled = raw.disabled;
  if (varsMap.size) config.variables = [...varsMap.values()];

  if (config.url && isLegacySse(raw, config.url)) {
    warnings.push({
      code: 'legacy-sse',
      message: `Server "${name}" uses legacy SSE transport; consider wrapping with npx -y mcp-remote.`,
      suggestedBridge: { command: 'npx', args: ['-y', 'mcp-remote', config.url] },
    });
  }
  if (config.variables?.length) {
    warnings.push({
      code: 'requires-variables',
      variables: config.variables.map((v) => v.name),
    });
  }

  // Filter strictly to ALLOWED_MCP_KEYS (defensive guarantee)
  for (const k of Object.keys(config)) {
    if (!ALLOWED_MCP_KEYS.includes(k)) delete config[k];
  }

  // Name clash & identical-config check
  let finalName = name;
  let status = 'import';
  const existingCfg = existingServers?.[name];
  if (existingCfg && serverIdentity(existingCfg) === serverIdentity(config)) {
    status = 'skip-identical';
  } else if (existingNames.has(name) || Object.hasOwn(existingServers || {}, name)) {
    const prefix = String(source || 'imported').replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'imported';
    finalName = `${prefix}-${name}`;
    let n = 2;
    while (existingNames.has(finalName) || Object.hasOwn(existingServers || {}, finalName)) {
      finalName = `${prefix}-${name}-${n++}`;
    }
    status = 'renamed';
    warnings.push({ code: 'renamed-on-clash', from: name, to: finalName });
  }

  return {
    source,
    originalName: name,
    name: finalName,
    status,
    config,
    preview: redactServerPreview(config),
    warnings,
  };
}

// ---- Frontmatter parser & skill/agent/rule normalizers ----

function splitFrontmatter(markdown) {
  const txt = String(markdown || '');
  const m = txt.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!m) return { hasFrontmatter: false, meta: {}, body: txt };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    const key = kv[1].trim();
    let val = kv[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    meta[key] = val;
  }
  return { hasFrontmatter: true, meta, body: m[2] };
}

function firstMeaningfulLine(body, fallback) {
  for (const rawLine of String(body || '').split(/\r?\n/)) {
    const line = rawLine.trim().replace(/^#+\s*/, '').trim();
    if (!line || line.startsWith('```') || line.startsWith('---')) continue;
    return line.length > 160 ? `${line.slice(0, 157).trim()}...` : line;
  }
  return fallback;
}

function yamlQuote(val) {
  const s = String(val ?? '').replace(/[\r\n]+/g, ' ').trim();
  if (/[:#\[\]{},&*!|>'"%@`]/.test(s) || !s) {
    return JSON.stringify(s);
  }
  return s;
}

export function normalizeSkillMarkdown(skillName, rawMarkdown, { isCommand = false } = {}) {
  const warnings = [];
  const { hasFrontmatter, meta, body: rawBody } = splitFrontmatter(rawMarkdown);
  let body = rawBody;
  if (isCommand) {
    body = body.replace(/\$ARGUMENTS|\$1|\{\{\s*args\s*\}\}/g, 'Apply this to what the user asked for.');
  }
  const description = (meta.description && String(meta.description).trim())
    || firstMeaningfulLine(body, `Imported skill ${skillName}`);
  const addedFrontmatter = !hasFrontmatter || meta.name !== skillName || !meta.description;
  const frontmatter = `---\nname: ${yamlQuote(skillName)}\ndescription: ${yamlQuote(description)}\n---\n`;
  const content = `${frontmatter}${body.replace(/^\r?\n/, '')}`;
  return {
    name: skillName,
    description,
    content,
    addedFrontmatter,
    warnings,
  };
}

function parseToolsList(rawVal) {
  if (!rawVal) return [];
  const s = String(rawVal).trim();
  const stripped = s.startsWith('[') && s.endsWith(']') ? s.slice(1, -1) : s;
  return stripped
    .split(',')
    .map((x) => x.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean);
}

export function normalizeClaudeAgent(rawName, rawMarkdown, { existingAgentNames = new Set() } = {}) {
  const warnings = [];
  const { meta, body } = splitFrontmatter(rawMarkdown);
  const baseName = String(meta.name || rawName || 'agent')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-|-$/g, '') || 'agent';

  let finalName = baseName;
  if (BUILTIN_AGENTS.has(finalName) || existingAgentNames.has(finalName)) {
    finalName = `claude-${baseName}`;
    warnings.push({ code: 'renamed-on-clash', from: baseName, to: finalName });
  }

  const description = (meta.description && String(meta.description).trim())
    || firstMeaningfulLine(body, `Imported Claude subagent ${finalName}`);

  const rawTools = parseToolsList(meta.tools);
  const mappedTools = [];
  const droppedTools = [];
  if (!rawTools.length) {
    mappedTools.push(...DEFAULT_NATIVE_TOOLS);
  } else {
    const seen = new Set();
    for (const t of rawTools) {
      const hit = CLAUDE_TOOL_MAP[t.toLowerCase()];
      if (!hit) {
        droppedTools.push(t);
        continue;
      }
      for (const nt of hit) {
        if (!seen.has(nt)) {
          seen.add(nt);
          mappedTools.push(nt);
        }
      }
    }
    if (droppedTools.length) {
      warnings.push({ code: 'dropped-unmapped-tools', tools: droppedTools });
    }
  }

  const frontmatter = [
    '---',
    `name: ${yamlQuote(finalName)}`,
    `description: ${yamlQuote(description)}`,
    'subagent: true',
    'mainAgent: false',
    `tools: [${mappedTools.join(', ')}]`,
    '---',
    '',
  ].join('\n');

  return {
    originalName: baseName,
    name: finalName,
    description,
    tools: mappedTools,
    droppedTools,
    content: `${frontmatter}${body.replace(/^\r?\n/, '')}`,
    warnings,
  };
}

export function checkRuleSize(text) {
  const sizeBytes = Buffer.byteLength(String(text || ''), 'utf8');
  return {
    sizeBytes,
    maxBytes: RULE_MAX_BYTES,
    exceedsLimit: sizeBytes > RULE_MAX_BYTES,
  };
}

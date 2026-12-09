// 100% read-only scanner & parser for Claude Code (~/.claude/ and ~/.claude.json).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { claudeSlugForPath, normalizeLocalPath, pathCompareKey } from './paths.mjs';

const SKIP_TYPES = new Set([
  'queue-operation',
  'attachment',
  'data-flow-records',
  'last-prompt',
  'relocated',
  'file-history-snapshot',
  'file-history-delta',
  'atis-latch',
  'api-request-shape',
  'api-request-blob',
  'api-request',
  'agent-name',
  'tools-used',
  'cost-state',
  'mode',
  'derived-from',
  'system',
  'progress',
]);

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
  if (!clean) return fallback || 'Claude Code Session';
  return clean.length > 80 ? `${clean.slice(0, 77).trim()}...` : clean;
}

function stripClaudeBoilerplate(text) {
  const cleaned = String(text || '')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/gi, '')
    .replace(/<local-command-caveat>[\s\S]*?<\/local-command-caveat>/gi, '')
    .replace(/<task-notification>[\s\S]*?<\/task-notification>/gi, '')
    .replace(/<command-name>[\s\S]*?<\/command-name>/gi, '')
    .replace(/<command-message>[\s\S]*?<\/command-message>/gi, '')
    .replace(/<command-args>[\s\S]*?<\/command-args>/gi, '')
    .replace(/<local-command-stdout>[\s\S]*?<\/local-command-stdout>/gi, '')
    .trim();
  if (!cleaned) return '';
  if (/^\[Request interrupted by user(?:\s+for tool use)?\]$/i.test(cleaned)) return '';
  return cleaned;
}

function extractUserText(content) {
  if (typeof content === 'string') return stripClaudeBoilerplate(content);
  if (!Array.isArray(content)) return '';
  const texts = [];
  for (const b of content) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'text' && typeof b.text === 'string') {
      const cleaned = stripClaudeBoilerplate(b.text);
      if (cleaned) texts.push(cleaned);
    }
  }
  return texts.join('\n\n').trim();
}

function extractAssistantParts(content) {
  if (typeof content === 'string') return { text: content.trim(), thinking: '', tools: [], editedFiles: [] };
  if (!Array.isArray(content)) return { text: '', thinking: '', tools: [], editedFiles: [] };
  const texts = [];
  const thoughts = [];
  const tools = [];
  const editedFiles = [];
  for (const b of content) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'text' && typeof b.text === 'string' && b.text.trim()) {
      texts.push(b.text.trim());
    } else if (b.type === 'thinking' && typeof b.thinking === 'string' && b.thinking.trim()) {
      thoughts.push(b.thinking.trim());
    } else if (b.type === 'tool_use' && typeof b.name === 'string' && b.name.trim()) {
      const tName = b.name.trim();
      tools.push(tName);
      if (/^(?:Edit|Write|MultiEdit|NotebookEdit)$/i.test(tName)) {
        const fp = b.input?.file_path || b.input?.path || '';
        if (typeof fp === 'string' && fp.trim()) editedFiles.push(path.basename(fp.trim()));
      }
    }
  }
  return { text: texts.join('\n\n').trim(), thinking: thoughts.join('\n\n').trim(), tools, editedFiles };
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

export function parseClaudeJsonl(jsonlText, { fallbackSessionId = '', fallbackCwd = '' } = {}) {
  const lines = String(jsonlText || '').split(/\r?\n/);
  let sessionId = fallbackSessionId;
  let cwd = fallbackCwd ? normalizeLocalPath(fallbackCwd, { resolveReal: false }) : '';
  let customTitle = '';
  let model = '';
  let gitBranch = '';
  let createdAtMs = null;
  let updatedAtMs = null;

  // Strict alternating turn accumulator: consecutive user interrupts merge; all assistant bursts
  // between two genuine user prompts fold into 1 clean assistant turn.
  const rawTurns = [];

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed[0] !== '{') continue;
    let obj;
    try { obj = JSON.parse(trimmed); } catch { continue; }
    if (!obj || typeof obj !== 'object') continue;

    if (!sessionId && typeof obj.sessionId === 'string' && obj.sessionId.trim()) {
      sessionId = obj.sessionId.trim();
    }
    if (!cwd && typeof obj.cwd === 'string' && obj.cwd.trim()) {
      cwd = normalizeLocalPath(obj.cwd, { resolveReal: false });
    }
    if (!gitBranch && typeof obj.gitBranch === 'string' && obj.gitBranch.trim()) {
      gitBranch = obj.gitBranch.trim();
    }

    const ts = parseTimestampMs(obj.timestamp ?? obj.sentAtMs);
    if (ts !== null) {
      if (createdAtMs === null || ts < createdAtMs) createdAtMs = ts;
      if (updatedAtMs === null || ts > updatedAtMs) updatedAtMs = ts;
    }

    if (obj.type === 'custom-title' && typeof obj.customTitle === 'string' && obj.customTitle.trim()) {
      customTitle = obj.customTitle.trim();
      continue;
    }
    if (SKIP_TYPES.has(obj.type)) continue;
    if (obj.isSidechain === true || obj.isMeta === true) continue;

    if (obj.type === 'user' && obj.message?.role === 'user') {
      const text = extractUserText(obj.message.content);
      if (!text) continue;
      const prev = rawTurns[rawTurns.length - 1];
      if (prev && prev.role === 'user') {
        prev.text = `${prev.text}\n\n${text}`;
      } else {
        rawTurns.push({ role: 'user', text, timestampMs: ts });
      }
    } else if (obj.type === 'assistant' && obj.message?.role === 'assistant') {
      if (!model && typeof obj.message.model === 'string' && obj.message.model.trim()) {
        model = obj.message.model.trim();
      }
      const { text, thinking, tools, editedFiles } = extractAssistantParts(obj.message.content);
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
  const title = customTitle || snippetTitle(firstUser?.text, sessionId);
  return {
    source: 'claude-code',
    sourceSessionId: sessionId || fallbackSessionId || 'unknown',
    title,
    cwd,
    model: model || 'claude-code',
    gitBranch,
    createdAtMs,
    updatedAtMs,
    messages,
  };
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

function collapseClaudeWorktreePath(cwd) {
  if (!cwd) return '';
  const m = String(cwd).match(/^(.+?)[\\/]\.claude[\\/]worktrees[\\/][^\\/]+$/i);
  if (!m) return cwd;
  const parent = normalizeLocalPath(m[1], { resolveReal: false });
  try {
    if (parent && fs.existsSync(parent) && fs.statSync(parent).isDirectory()) {
      return parent;
    }
  } catch { /* ignore */ }
  return cwd;
}

export function scanClaudeCode({
  home = os.homedir(),
  claudeDir = path.join(home, '.claude'),
  claudeJsonPath = path.join(home, '.claude.json'),
} = {}) {
  const warnings = [];
  const projects = [];
  const conversations = [];
  const memories = [];
  const mcpServers = {};
  const skills = [];
  const commands = [];
  const agents = [];
  const instructions = [];

  const claudeJson = readJsonSafe(claudeJsonPath) ?? readJsonSafe(path.join(claudeDir, '.claude.json'));
  const hasDir = fs.existsSync(claudeDir);
  if (!hasDir && !claudeJson) {
    return {
      source: 'claude-code',
      available: false,
      projects,
      conversations,
      memories,
      mcpServers,
      skills,
      commands,
      agents,
      instructions,
      warnings,
    };
  }

  // Map Claude project slugs back to exact original paths from ~/.claude.json
  const slugToPath = new Map();
  if (claudeJson && typeof claudeJson === 'object') {
    if (claudeJson.mcpServers && typeof claudeJson.mcpServers === 'object') {
      for (const [name, cfg] of Object.entries(claudeJson.mcpServers)) {
        if (cfg && typeof cfg === 'object') mcpServers[name] = cfg;
      }
    }
    if (claudeJson.projects && typeof claudeJson.projects === 'object') {
      for (const projPath of Object.keys(claudeJson.projects)) {
        const norm = normalizeLocalPath(projPath, { resolveReal: false });
        const slug = claudeSlugForPath(norm);
        if (slug && !slugToPath.has(slug)) slugToPath.set(slug, norm);
        if (slug && !slugToPath.has(slug.toLowerCase())) slugToPath.set(slug.toLowerCase(), norm);
      }
    }
  }

  // Scan ~/.claude/projects/<slug>/
  const projectsRoot = path.join(claudeDir, 'projects');
  if (fs.existsSync(projectsRoot)) {
    let slugs = [];
    try {
      slugs = fs.readdirSync(projectsRoot, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => d.name)
        .sort();
    } catch { slugs = []; }

    for (const slug of slugs) {
      const slugDir = path.join(projectsRoot, slug);
      let resolvedCwd = collapseClaudeWorktreePath(slugToPath.get(slug) || slugToPath.get(slug.toLowerCase()) || '');
      const projSessions = [];
      const projMemories = [];

      let entries = [];
      try { entries = fs.readdirSync(slugDir, { withFileTypes: true }); } catch { entries = []; }

      for (const e of entries) {
        if (e.isFile() && e.name.endsWith('.jsonl')) {
          const sid = e.name.slice(0, -6);
          const full = path.join(slugDir, e.name);
          try {
            const raw = fs.readFileSync(full, 'utf8');
            const parsed = parseClaudeJsonl(raw, { fallbackSessionId: sid, fallbackCwd: resolvedCwd });
            // Fallback custom-title.json inside <sessionId>/
            const ctPath = path.join(slugDir, sid, 'custom-title.json');
            const ctJson = readJsonSafe(ctPath);
            if (ctJson && typeof ctJson.customTitle === 'string' && ctJson.customTitle.trim()) {
              parsed.title = ctJson.customTitle.trim();
            }
            if (parsed.cwd) parsed.cwd = collapseClaudeWorktreePath(parsed.cwd);
            if (parsed.cwd && !resolvedCwd) resolvedCwd = parsed.cwd;
            else if (!parsed.cwd && resolvedCwd) parsed.cwd = resolvedCwd;
            parsed.projectSlug = slug;
            parsed.sourcePath = full;
            projSessions.push(parsed);
            conversations.push(parsed);
          } catch (err) {
            warnings.push({ source: 'claude-code', code: 'session-read-error', path: full, message: err?.message ?? String(err) });
          }
        }
      }

      const memDir = path.join(slugDir, 'memory');
      if (fs.existsSync(memDir)) {
        try {
          for (const mf of fs.readdirSync(memDir).filter((f) => f.endsWith('.md')).sort()) {
            const mFull = path.join(memDir, mf);
            const content = fs.readFileSync(mFull, 'utf8');
            const rec = {
              source: 'claude-code',
              projectSlug: slug,
              cwd: resolvedCwd,
              fileName: mf,
              sourcePath: mFull,
              sizeBytes: Buffer.byteLength(content, 'utf8'),
              content,
            };
            projMemories.push(rec);
            memories.push(rec);
          }
        } catch (err) {
          warnings.push({ source: 'claude-code', code: 'memory-read-error', path: memDir, message: err?.message ?? String(err) });
        }
      }

      if (projSessions.length || projMemories.length || resolvedCwd) {
        const displayName = resolvedCwd ? path.basename(resolvedCwd) || resolvedCwd : slug;
        projects.push({
          source: 'claude-code',
          slug,
          name: displayName,
          cwd: resolvedCwd,
          pathKey: resolvedCwd ? pathCompareKey(resolvedCwd) : '',
          sessionCount: projSessions.length,
          memoryCount: projMemories.length,
        });
      }
    }
  }

  // Global CLAUDE.md
  const claudeMdPath = path.join(claudeDir, 'CLAUDE.md');
  if (fs.existsSync(claudeMdPath)) {
    try {
      const content = fs.readFileSync(claudeMdPath, 'utf8');
      if (content.trim()) {
        instructions.push({
          source: 'claude-code',
          name: 'from-claude.md',
          sourcePath: claudeMdPath,
          sizeBytes: Buffer.byteLength(content, 'utf8'),
          content,
        });
      }
    } catch { /* ignore */ }
  }

  // Skills: ~/.claude/skills/<name>/SKILL.md
  const skillsDir = path.join(claudeDir, 'skills');
  if (fs.existsSync(skillsDir)) {
    try {
      for (const d of fs.readdirSync(skillsDir, { withFileTypes: true })) {
        if (!d.isDirectory() || d.name.startsWith('.')) continue;
        const skillMd = path.join(skillsDir, d.name, 'SKILL.md');
        if (!fs.existsSync(skillMd)) continue;
        const content = fs.readFileSync(skillMd, 'utf8');
        skills.push({
          source: 'claude-code',
          name: d.name,
          sourceDir: path.join(skillsDir, d.name),
          sourcePath: skillMd,
          content,
        });
      }
    } catch { /* ignore */ }
  }

  // Commands: ~/.claude/commands/*.md
  const commandsDir = path.join(claudeDir, 'commands');
  if (fs.existsSync(commandsDir)) {
    try {
      for (const f of fs.readdirSync(commandsDir).filter((x) => x.endsWith('.md')).sort()) {
        const full = path.join(commandsDir, f);
        commands.push({
          source: 'claude-code',
          name: f.slice(0, -3),
          sourcePath: full,
          content: fs.readFileSync(full, 'utf8'),
        });
      }
    } catch { /* ignore */ }
  }

  // Subagents: ~/.claude/agents/*.md
  const agentsDir = path.join(claudeDir, 'agents');
  if (fs.existsSync(agentsDir)) {
    try {
      for (const f of fs.readdirSync(agentsDir).filter((x) => x.endsWith('.md')).sort()) {
        const full = path.join(agentsDir, f);
        agents.push({
          source: 'claude-code',
          name: f.slice(0, -3),
          sourcePath: full,
          content: fs.readFileSync(full, 'utf8'),
        });
      }
    } catch { /* ignore */ }
  }

  return {
    source: 'claude-code',
    available: true,
    projects,
    conversations,
    memories,
    mcpServers,
    skills,
    commands,
    agents,
    instructions,
    warnings,
  };
}

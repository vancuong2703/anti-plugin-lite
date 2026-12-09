// 100% read-only conflict planner & import ledger reader for Phase 2–4 Importer.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  localPathToFolderUri,
  normalizeLocalPath,
  pathCompareKey,
  readExistingAntigravityProjects,
} from './paths.mjs';
import {
  checkRuleSize,
  normalizeClaudeAgent,
  normalizeMcpServer,
  normalizeSkillMarkdown,
} from './mcp-migrate.mjs';

export function readImportLedger(dataDir) {
  if (!dataDir) return { version: 1, entries: [] };
  const ledgerPath = path.join(dataDir, 'import-ledger.json');
  if (!fs.existsSync(ledgerPath)) return { version: 1, entries: [] };
  try {
    const parsed = JSON.parse(fs.readFileSync(ledgerPath, 'utf8'));
    if (parsed && Array.isArray(parsed.entries)) {
      return { version: parsed.version ?? 1, entries: parsed.entries };
    }
  } catch { /* corrupt ledger treated as empty in read-only scan */ }
  return { version: 1, entries: [] };
}

function collectSkillNamesInDir(dir, outSet) {
  if (!dir || !fs.existsSync(dir)) return;
  try {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue;
      if (fs.existsSync(path.join(dir, d.name, 'SKILL.md'))) {
        outSet.add(d.name.toLowerCase());
      }
    }
  } catch { /* ignore */ }
}

function readMcpJsonInto(filePath, outMap) {
  if (!filePath || !fs.existsSync(filePath)) return;
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    const servers = parsed?.mcpServers;
    if (servers && typeof servers === 'object') {
      for (const [name, cfg] of Object.entries(servers)) {
        if (cfg && typeof cfg === 'object' && !Object.hasOwn(outMap, name)) {
          outMap[name] = cfg;
        }
      }
    }
  } catch { /* ignore */ }
}

export function discoverExistingAntigravitySetup({
  home = os.homedir(),
  appData = path.join(home, '.gemini', 'antigravity'),
  projectsDir = path.join(home, '.gemini', 'config', 'projects'),
  platform = process.platform,
} = {}) {
  const { projects, byPathKey } = readExistingAntigravityProjects(projectsDir, { platform });
  const existingSkills = new Set();
  const existingAgents = new Set();
  const existingMcpServers = {};

  const skillRoots = [
    path.join(appData, 'skills'),
    path.join(home, '.gemini', 'config', 'skills'),
    path.join(home, '.agents', 'skills'),
  ];
  for (const r of skillRoots) collectSkillNamesInDir(r, existingSkills);

  readMcpJsonInto(path.join(appData, 'mcp_config.json'), existingMcpServers);

  const pluginsDir = path.join(home, '.gemini', 'config', 'plugins');
  if (fs.existsSync(pluginsDir)) {
    try {
      for (const d of fs.readdirSync(pluginsDir, { withFileTypes: true })) {
        if (!d.isDirectory()) continue;
        const pRoot = path.join(pluginsDir, d.name);
        collectSkillNamesInDir(path.join(pRoot, 'skills'), existingSkills);
        readMcpJsonInto(path.join(pRoot, 'mcp_config.json'), existingMcpServers);
        const agentsDir = path.join(pRoot, 'agents');
        if (fs.existsSync(agentsDir)) {
          try {
            for (const f of fs.readdirSync(agentsDir).filter((x) => x.endsWith('.md'))) {
              existingAgents.add(f.slice(0, -3).toLowerCase());
            }
          } catch { /* ignore */ }
        }
      }
    } catch { /* ignore */ }
  }

  return {
    projects,
    projectsByPathKey: byPathKey,
    existingSkills,
    existingAgents,
    existingMcpServers,
    existingMcpNames: new Set(Object.keys(existingMcpServers)),
  };
}

export function planImport({
  scans = [],
  appData = null,
  projectsDir = null,
  dataDir = null,
  home = os.homedir(),
  platform = process.platform,
} = {}) {
  const resolvedAppData = appData || path.join(home, '.gemini', 'antigravity');
  const resolvedProjectsDir = projectsDir || path.join(home, '.gemini', 'config', 'projects');

  const existing = discoverExistingAntigravitySetup({
    home,
    appData: resolvedAppData,
    projectsDir: resolvedProjectsDir,
    platform,
  });
  const ledger = readImportLedger(dataDir);
  const ledgerByKey = new Map();
  for (const e of ledger.entries) {
    if (e?.source && e?.sourceSessionId) {
      ledgerByKey.set(`${e.source}::${e.sourceSessionId}`, e);
    }
  }

  const warnings = [];
  const projectPlansByKey = new Map(); // canonicalKey -> plan
  const standaloneProjects = [];

  function registerProject({ source, name, cwd, gizmoId = '' }) {
    const normCwd = cwd ? normalizeLocalPath(cwd, { resolveReal: true }) : '';
    if (!normCwd) {
      const key = `standalone::${source}::${gizmoId || name || 'default'}`;
      let sp = projectPlansByKey.get(key);
      if (!sp) {
        sp = {
          key,
          sources: [source],
          name: name || 'Standalone',
          cwd: '',
          folderUri: '',
          action: 'standalone',
          targetProjectId: 'outside-of-project',
          targetProjectName: 'Outside of Project',
          conversationCount: 0,
        };
        projectPlansByKey.set(key, sp);
        standaloneProjects.push(sp);
      } else if (!sp.sources.includes(source)) {
        sp.sources.push(source);
      }
      return sp;
    }

    const pk = pathCompareKey(normCwd, platform);
    let plan = projectPlansByKey.get(pk);
    if (!plan) {
      const existingMatch = existing.projectsByPathKey.get(pk);
      const existsOnDisk = fs.existsSync(normCwd);
      if (existingMatch) {
        plan = {
          key: pk,
          sources: [source],
          name: existingMatch.name,
          cwd: normCwd,
          folderUri: existingMatch.folderUris[0] || localPathToFolderUri(normCwd),
          action: 'merge-existing',
          targetProjectId: existingMatch.id,
          targetProjectName: existingMatch.name,
          conversationCount: 0,
          importableMemoryCount: 0,
        };
      } else if (existsOnDisk) {
        plan = {
          key: pk,
          sources: [source],
          name: name || path.basename(normCwd) || normCwd,
          cwd: normCwd,
          folderUri: localPathToFolderUri(normCwd),
          action: 'create-project',
          targetProjectId: null,
          targetProjectName: name || path.basename(normCwd) || normCwd,
          conversationCount: 0,
          importableMemoryCount: 0,
        };
      } else {
        plan = {
          key: pk,
          sources: [source],
          name: name || path.basename(normCwd) || normCwd,
          cwd: normCwd,
          folderUri: localPathToFolderUri(normCwd),
          action: 'missing-folder',
          targetProjectId: 'outside-of-project',
          targetProjectName: 'Outside of Project',
          conversationCount: 0,
          importableMemoryCount: 0,
        };
      }
      projectPlansByKey.set(pk, plan);
    } else if (!plan.sources.includes(source)) {
      plan.sources.push(source);
    }
    return plan;
  }

  const conversations = [];
  const mcpServers = [];
  const skills = [];
  const agents = [];
  const memories = [];
  const instructions = [];

  const plannedMcpNames = new Set(existing.existingMcpNames);
  const plannedSkillNames = new Set(existing.existingSkills);
  const plannedAgentNames = new Set(existing.existingAgents);

  for (const scan of scans) {
    if (!scan || !scan.available) continue;
    const source = scan.source || 'unknown';
    if (Array.isArray(scan.warnings)) warnings.push(...scan.warnings);

    // 1. Register projects
    for (const p of scan.projects || []) {
      registerProject({ source, name: p.name, cwd: p.cwd, gizmoId: p.gizmoId });
    }

    // 2. Plan conversations against import-ledger
    for (const c of scan.conversations || []) {
      const projPlan = registerProject({
        source,
        name: c.cwd ? path.basename(c.cwd) : (c.gizmoId ? `ChatGPT (${c.gizmoId})` : 'ChatGPT Export'),
        cwd: c.cwd,
        gizmoId: c.gizmoId,
      });
      projPlan.conversationCount++;

      const msgCount = Array.isArray(c.messages) ? c.messages.length : 0;
      const ledgerHit = ledgerByKey.get(`${source}::${c.sourceSessionId}`);
      let status = 'import';
      let previousCascadeId = null;
      if (msgCount === 0) {
        status = 'skip-empty';
      } else if (ledgerHit) {
        previousCascadeId = ledgerHit.targetCascadeId || null;
        if (msgCount <= (ledgerHit.messageCount ?? 0)) {
          status = 'skip-duplicate';
        } else {
          status = 'update-available';
        }
      }

      conversations.push({
        source,
        sourceSessionId: c.sourceSessionId,
        title: c.title,
        cwd: c.cwd || '',
        projectKey: projPlan.key,
        targetProjectId: projPlan.targetProjectId,
        targetProjectName: projPlan.targetProjectName,
        messageCount: msgCount,
        model: c.model || source,
        createdAtMs: c.createdAtMs ?? null,
        updatedAtMs: c.updatedAtMs ?? null,
        status,
        previousCascadeId,
      });
    }

    // 3. Plan MCP servers
    for (const [srvName, rawCfg] of Object.entries(scan.mcpServers || {})) {
      const norm = normalizeMcpServer(srvName, rawCfg, {
        source,
        existingNames: plannedMcpNames,
        existingServers: existing.existingMcpServers,
        homeDir: home,
      });
      if (norm.status !== 'skip-identical') plannedMcpNames.add(norm.name);
      mcpServers.push(norm);
      for (const w of norm.warnings) warnings.push({ source, server: norm.name, ...w });
    }

    // 4. Plan skills + slash commands + Codex prompts
    const skillInputs = [
      ...(scan.skills || []).map((s) => ({ ...s, isCommand: false })),
      ...(scan.commands || []).map((c) => ({ ...c, isCommand: true })),
      ...(scan.prompts || []).map((p) => ({ ...p, isCommand: true })),
    ];
    for (const s of skillInputs) {
      const key = String(s.name || '').trim().toLowerCase();
      if (!key) continue;
      const norm = normalizeSkillMarkdown(s.name, s.content, { isCommand: s.isCommand });
      const status = plannedSkillNames.has(key) ? 'skip-existing' : 'import';
      if (status === 'import') plannedSkillNames.add(key);
      skills.push({
        source,
        name: norm.name,
        description: norm.description,
        isCommand: s.isCommand,
        sourceDir: s.sourceDir || null,
        sourcePath: s.sourcePath || null,
        addedFrontmatter: norm.addedFrontmatter,
        status,
      });
    }

    // 5. Plan Claude subagents
    for (const a of scan.agents || []) {
      const norm = normalizeClaudeAgent(a.name, a.content, { existingAgentNames: plannedAgentNames });
      plannedAgentNames.add(norm.name.toLowerCase());
      agents.push({
        source,
        originalName: norm.originalName,
        name: norm.name,
        description: norm.description,
        tools: norm.tools,
        droppedTools: norm.droppedTools,
        sourcePath: a.sourcePath || null,
        status: 'import',
        warnings: norm.warnings,
      });
      for (const w of norm.warnings) warnings.push({ source, agent: norm.name, ...w });
    }

    // 6. Plan project memories (Claude memory/*.md -> .agents/rules/claude-memory-*.md)
    for (const m of scan.memories || []) {
      const size = checkRuleSize(m.content);
      const projPlan = m.cwd ? registerProject({ source, name: path.basename(m.cwd), cwd: m.cwd }) : null;
      const targetName = `claude-memory-${m.fileName}`;
      const memStatus = projPlan && projPlan.action !== 'missing-folder' ? 'import' : 'skip-missing-folder';
      if (projPlan && memStatus === 'import') projPlan.importableMemoryCount = (projPlan.importableMemoryCount || 0) + 1;
      memories.push({
        source,
        projectSlug: m.projectSlug,
        cwd: m.cwd || '',
        projectKey: projPlan?.key || '',
        fileName: m.fileName,
        targetName,
        trigger: 'model_decision',
        sizeBytes: size.sizeBytes,
        exceedsLimit: size.exceedsLimit,
        status: memStatus,
      });
      if (size.exceedsLimit) {
        warnings.push({ source, code: 'rule-exceeds-24kb', file: targetName, sizeBytes: size.sizeBytes });
      }
    }

    // 7. Plan global instructions (CLAUDE.md / AGENTS.md)
    for (const inst of scan.instructions || []) {
      const size = checkRuleSize(inst.content);
      instructions.push({
        source,
        name: inst.name,
        sourcePath: inst.sourcePath || null,
        sizeBytes: size.sizeBytes,
        exceedsLimit: size.exceedsLimit,
        status: 'import',
      });
      if (size.exceedsLimit) {
        warnings.push({ source, code: 'rule-exceeds-24kb', file: inst.name, sizeBytes: size.sizeBytes });
      }
    }
  }

  // Keep only projects that actually have conversations, or existing-disk projects with importable memories.
  // Deleted/empty folders with 0 conversations are silently dropped so they never create noise or bogus warnings.
  const projects = [...projectPlansByKey.values()].filter(
    (p) => p.conversationCount > 0 || (p.action !== 'missing-folder' && (p.importableMemoryCount || 0) > 0),
  );
  for (const p of projects) {
    if (p.action === 'missing-folder') {
      warnings.push({
        source: p.sources[0] || 'unknown',
        code: 'missing-folder',
        path: p.cwd,
        message: `Project folder does not exist on disk: ${p.cwd}`,
      });
    }
  }
  const summary = {
    projects: {
      total: projects.length,
      mergeExisting: projects.filter((p) => p.action === 'merge-existing').length,
      createNew: projects.filter((p) => p.action === 'create-project').length,
      missingFolder: projects.filter((p) => p.action === 'missing-folder').length,
      standalone: projects.filter((p) => p.action === 'standalone').length,
    },
    conversations: {
      total: conversations.length,
      import: conversations.filter((c) => c.status === 'import').length,
      skipDuplicate: conversations.filter((c) => c.status === 'skip-duplicate').length,
      updateAvailable: conversations.filter((c) => c.status === 'update-available').length,
      skipEmpty: conversations.filter((c) => c.status === 'skip-empty').length,
    },
    mcpServers: {
      total: mcpServers.length,
      import: mcpServers.filter((m) => m.status === 'import').length,
      renamed: mcpServers.filter((m) => m.status === 'renamed').length,
      skipIdentical: mcpServers.filter((m) => m.status === 'skip-identical').length,
    },
    skills: {
      total: skills.length,
      import: skills.filter((s) => s.status === 'import').length,
      skipExisting: skills.filter((s) => s.status === 'skip-existing').length,
    },
    agents: { total: agents.length },
    memories: {
      total: memories.length,
      import: memories.filter((m) => m.status === 'import').length,
      skipMissingFolder: memories.filter((m) => m.status === 'skip-missing-folder').length,
    },
    instructions: { total: instructions.length },
    warnings: warnings.length,
  };

  return {
    projects,
    conversations,
    mcpServers,
    skills,
    agents,
    memories,
    instructions,
    warnings,
    existingProjects: existing.projects.map((p) => ({ id: p.id, name: p.name })),
    summary,
  };
}

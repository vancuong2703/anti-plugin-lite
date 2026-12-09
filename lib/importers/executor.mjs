// Phase 3 Executor: safely writes imported projects, native Cách B conversations,
// project memories, import-ledger.json, and a reversible Antigravity plugin bundle.
// NEVER modifies or deletes any source files in ~/.claude, ~/.codex, or ChatGPT exports.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { detectGitMetadata } from '../move-conversation.mjs';
import { backupAndWriteConfig } from '../config.mjs';
import {
  localPathToFolderUri,
  normalizeLocalPath,
  pathCompareKey,
  readExistingAntigravityProjects,
} from './paths.mjs';
import {
  RULE_MAX_BYTES,
  normalizeClaudeAgent,
  normalizeSkillMarkdown,
} from './mcp-migrate.mjs';
import { writeNativeConversation } from './native-writer.mjs';
import { readImportLedger } from './planner.mjs';

function writeAtomic(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
  try {
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, filePath);
  } catch (err) {
    try { if (fs.existsSync(tmp)) fs.unlinkSync(tmp); } catch { /* ignore */ }
    throw err;
  }
}

export function writeImportLedger(dataDir, ledger) {
  if (!dataDir) return null;
  const ledgerPath = path.join(dataDir, 'import-ledger.json');
  const payload = {
    version: 1,
    entries: Array.isArray(ledger?.entries) ? ledger.entries : [],
  };
  writeAtomic(ledgerPath, `${JSON.stringify(payload, null, 2)}\n`);
  return ledgerPath;
}

export function sanitizePluginName(name) {
  const cleaned = String(name || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  if (!cleaned || !/^[a-z0-9][a-z0-9-]{0,63}$/.test(cleaned)) {
    return 'imported-agent-setup';
  }
  return cleaned;
}

export function createLocalAntigravityProject({ projectsDir, name, localPath, folderUri = '' } = {}) {
  if (!projectsDir || !localPath) throw new Error('MISSING_PROJECT_PARAMS');
  const normPath = normalizeLocalPath(localPath, { resolveReal: true });
  if (!normPath || !fs.existsSync(normPath) || !fs.statSync(normPath).isDirectory()) {
    throw new Error('PROJECT_FOLDER_MISSING');
  }

  // Re-check existing projects right before creating to guarantee zero duplicates
  const existing = readExistingAntigravityProjects(projectsDir);
  const pk = pathCompareKey(normPath);
  const hit = existing.byPathKey.get(pk);
  if (hit) {
    return { created: false, merged: true, project: hit };
  }

  const id = randomUUID();
  const displayName = String(name || path.basename(normPath) || id).trim();
  const uri = folderUri && /^file:\/\//i.test(folderUri) ? folderUri : localPathToFolderUri(normPath);
  const git = detectGitMetadata(normPath);
  const resource = git
    ? { gitFolder: { folderUri: uri, ...(git.branchName ? { defaultBranch: git.branchName } : {}) } }
    : { folderUri: uri };

  const projectObj = {
    id,
    name: displayName,
    projectResources: { resources: [resource] },
    permissionGrants: { v2Migrated: true },
    settings: {},
    isWorkspaceOnly: false,
  };

  fs.mkdirSync(projectsDir, { recursive: true });
  writeAtomic(path.join(projectsDir, `${id}.json`), `${JSON.stringify(projectObj, null, 2)}\n`);
  return {
    created: true,
    merged: false,
    project: { id, name: displayName, folderUris: [uri], localPaths: [normPath] },
  };
}

function hasRuleFrontmatter(content) {
  return /^---\r?\n[\s\S]*?\btrigger\s*:/m.test(String(content || ''));
}

function copySubdirIfPresent(srcRoot, dstRoot, subName) {
  const srcSub = path.join(srcRoot, subName);
  if (!fs.existsSync(srcSub)) return;
  try {
    if (!fs.statSync(srcSub).isDirectory()) return;
    fs.cpSync(srcSub, path.join(dstRoot, subName), { recursive: true, force: false, errorOnExist: false });
  } catch { /* non-fatal extra asset copy */ }
}

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return null;
  }
}

export function executeImport({
  scans = [],
  plan,
  selection = {},
  appData,
  projectsDir,
  dataDir,
  home = os.homedir(),
  configJson = null,
  pluginsDir = null,
} = {}) {
  if (!plan || !appData || !projectsDir || !dataDir) {
    throw new Error('MISSING_IMPORT_EXEC_PARAMS');
  }

  const resolvedPluginsDir = pluginsDir || path.join(path.dirname(projectsDir), 'plugins');
  const resolvedConfigJson = configJson || path.join(path.dirname(projectsDir), 'config.json');

  const selProjectKeys = new Set(Array.isArray(selection.projectKeys) ? selection.projectKeys : []);
  const selConvKeys = new Set(Array.isArray(selection.conversationKeys) ? selection.conversationKeys : []);
  const selMemoryKeys = new Set(Array.isArray(selection.memoryKeys) ? selection.memoryKeys : []);
  const selMcpNames = new Set(Array.isArray(selection.mcpNames) ? selection.mcpNames : []);
  const wrapSseNames = new Set(Array.isArray(selection.wrapLegacySseNames) ? selection.wrapLegacySseNames : []);
  const selSkillNames = new Set(Array.isArray(selection.skillNames) ? selection.skillNames : []);
  const selAgentNames = new Set(Array.isArray(selection.agentNames) ? selection.agentNames : []);
  const selInstructionNames = new Set(Array.isArray(selection.instructionNames) ? selection.instructionNames : []);
  const projectOverrides = (selection.projectOverrides && typeof selection.projectOverrides === 'object')
    ? selection.projectOverrides
    : {};
  const allowUpdate = selection.allowUpdate === true;
  const pluginName = sanitizePluginName(selection.pluginName);

  // Index full raw items from scans (sidecar-only source of truth; never trusting renderer payloads)
  const rawConvByKey = new Map();
  const rawMemByKey = new Map();
  const rawSkillByKey = new Map();
  const rawAgentByKey = new Map();
  const rawInstByKey = new Map();
  const sourcesTouched = new Set();

  for (const scan of scans) {
    if (!scan || !scan.available) continue;
    const src = scan.source || 'unknown';
    for (const c of scan.conversations || []) {
      rawConvByKey.set(`${src}::${c.sourceSessionId}`, c);
    }
    for (const m of scan.memories || []) {
      rawMemByKey.set(`${m.projectSlug}::${m.fileName}`, m);
    }
    for (const s of [...(scan.skills || []), ...(scan.commands || []), ...(scan.prompts || [])]) {
      rawSkillByKey.set(`${src}::${s.name}`, s);
    }
    for (const a of scan.agents || []) {
      rawAgentByKey.set(`${src}::${a.name}`, a);
    }
    for (const inst of scan.instructions || []) {
      rawInstByKey.set(`${src}::${inst.name}`, inst);
    }
  }

  const errors = [];
  let projectsCreated = 0;
  let projectsMerged = 0;
  const createdProjectIdByKey = new Map();

  // Step A: Create selected local projects (never duplicating existing ones)
  for (const p of plan.projects || []) {
    if (p.action === 'merge-existing') {
      if (selProjectKeys.has(p.key)) projectsMerged++;
      continue;
    }
    if (p.action !== 'create-project' || !selProjectKeys.has(p.key)) continue;
    try {
      const res = createLocalAntigravityProject({
        projectsDir,
        name: p.name,
        localPath: p.cwd,
        folderUri: p.folderUri,
      });
      createdProjectIdByKey.set(p.key, res.project.id);
      if (res.created) projectsCreated++;
      else if (res.merged) projectsMerged++;
    } catch (err) {
      errors.push({ kind: 'project', key: p.key, name: p.name, error: err?.message ?? String(err) });
    }
  }

  // Step B: Import selected conversations using Native Cách B (writeNativeConversation) + update ledger
  const ledger = readImportLedger(dataDir);
  const ledgerIndex = new Map();
  for (let i = 0; i < ledger.entries.length; i++) {
    const e = ledger.entries[i];
    if (e?.source && e?.sourceSessionId) ledgerIndex.set(`${e.source}::${e.sourceSessionId}`, i);
  }
  let conversationsImported = 0;
  let conversationsFailed = 0;
  let ledgerDirty = false;

  for (const cPlan of plan.conversations || []) {
    const key = `${cPlan.source}::${cPlan.sourceSessionId}`;
    if (!selConvKeys.has(key)) continue;
    if (cPlan.status === 'skip-empty') continue;
    if (cPlan.status === 'skip-duplicate' && !allowUpdate) continue;
    if (cPlan.status === 'update-available' && !allowUpdate) continue;

    const rawConv = rawConvByKey.get(key);
    if (!rawConv || !Array.isArray(rawConv.messages) || !rawConv.messages.length) {
      conversationsFailed++;
      errors.push({ kind: 'conversation', key, title: cPlan.title, error: 'CONVERSATION_DATA_MISSING' });
      continue;
    }

    const overrideId = typeof projectOverrides[cPlan.projectKey] === 'string' && projectOverrides[cPlan.projectKey].trim()
      ? projectOverrides[cPlan.projectKey].trim()
      : '';
    const targetProjectId = overrideId
      || createdProjectIdByKey.get(cPlan.projectKey)
      || cPlan.targetProjectId
      || 'outside-of-project';

    try {
      const wRes = writeNativeConversation({
        title: rawConv.title || cPlan.title,
        messages: rawConv.messages,
        targetProjectId,
        appData,
        projectsDir,
        createdAtMs: rawConv.createdAtMs ?? undefined,
        modelName: rawConv.model || cPlan.source,
      });
      conversationsImported++;
      sourcesTouched.add(cPlan.source);
      const entry = {
        source: cPlan.source,
        sourceSessionId: cPlan.sourceSessionId,
        title: wRes.title,
        messageCount: rawConv.messages.length,
        targetProjectId: wRes.targetProjectId,
        targetCascadeId: wRes.cascadeId,
        importedAt: new Date().toISOString(),
      };
      const existingIdx = ledgerIndex.get(key);
      if (existingIdx !== undefined) {
        ledger.entries[existingIdx] = entry;
      } else {
        ledgerIndex.set(key, ledger.entries.length);
        ledger.entries.push(entry);
      }
      ledgerDirty = true;
    } catch (err) {
      conversationsFailed++;
      errors.push({ kind: 'conversation', key, title: cPlan.title, error: err?.message ?? String(err) });
    }
  }
  if (ledgerDirty) {
    writeImportLedger(dataDir, ledger);
  }

  // Step C: Write selected project memories into <cwd>/.agents/rules/claude-memory-*.md (non-overwriting)
  let memoriesWritten = 0;
  let memoriesSkipped = 0;
  for (const mPlan of plan.memories || []) {
    const key = `${mPlan.projectSlug}::${mPlan.fileName}`;
    if (!selMemoryKeys.has(key)) continue;
    if (mPlan.status !== 'import' || mPlan.exceedsLimit) {
      memoriesSkipped++;
      continue;
    }
    const rawMem = rawMemByKey.get(key);
    if (!rawMem || !mPlan.cwd || !fs.existsSync(mPlan.cwd)) {
      memoriesSkipped++;
      continue;
    }
    const targetPath = path.join(mPlan.cwd, '.agents', 'rules', mPlan.targetName);
    if (fs.existsSync(targetPath)) {
      memoriesSkipped++;
      continue;
    }
    try {
      const body = String(rawMem.content || '');
      const outText = hasRuleFrontmatter(body)
        ? body
        : `---\ntrigger: model_decision\ndescription: Imported Claude Code project memory (${mPlan.fileName})\n---\n\n${body}`;
      writeAtomic(targetPath, outText);
      memoriesWritten++;
      sourcesTouched.add(mPlan.source);
    } catch (err) {
      errors.push({ kind: 'memory', key, error: err?.message ?? String(err) });
    }
  }

  // Step D: Build/update reversible plugin bundle (~/.gemini/config/plugins/<pluginName>/)
  const pluginDir = path.join(resolvedPluginsDir, pluginName);
  let mcpWritten = 0;
  let skillsWritten = 0;
  let agentsWritten = 0;
  let rulesWritten = 0;
  const requiredVariables = new Set();

  // D1. MCP servers
  const mcpToWrite = {};
  for (const mPlan of plan.mcpServers || []) {
    if (mPlan.status === 'skip-identical') continue;
    if (!selMcpNames.has(mPlan.name)) continue;
    let cfg = mPlan.config;
    const sseWarn = mPlan.warnings?.find((w) => w.code === 'legacy-sse');
    if (sseWarn && wrapSseNames.has(mPlan.name) && sseWarn.suggestedBridge) {
      cfg = { ...sseWarn.suggestedBridge };
    } else if (Array.isArray(cfg?.variables)) {
      for (const v of cfg.variables) {
        if (v?.name) requiredVariables.add(v.name);
      }
    }
    mcpToWrite[mPlan.name] = cfg;
    sourcesTouched.add(mPlan.source);
  }

  // D2. Skills & commands
  const skillsToWrite = [];
  for (const sPlan of plan.skills || []) {
    if (sPlan.status !== 'import') continue;
    if (!selSkillNames.has(`${sPlan.source}::${sPlan.name}`) && !selSkillNames.has(sPlan.name)) continue;
    const rawSkill = rawSkillByKey.get(`${sPlan.source}::${sPlan.name}`);
    if (!rawSkill) continue;
    const norm = normalizeSkillMarkdown(sPlan.name, rawSkill.content, { isCommand: sPlan.isCommand });
    skillsToWrite.push({ ...sPlan, normalizedContent: norm.content });
    sourcesTouched.add(sPlan.source);
  }

  // D3. Claude subagents
  const agentsToWrite = [];
  for (const aPlan of plan.agents || []) {
    if (!selAgentNames.has(aPlan.name)) continue;
    const rawAgent = rawAgentByKey.get(`${aPlan.source}::${aPlan.originalName}`) || rawAgentByKey.get(`${aPlan.source}::${aPlan.name}`);
    if (!rawAgent) continue;
    const norm = normalizeClaudeAgent(aPlan.name, rawAgent.content);
    agentsToWrite.push({ ...aPlan, normalizedContent: norm.content });
    sourcesTouched.add(aPlan.source);
  }

  // D4. Global instructions (CLAUDE.md, AGENTS.md)
  const rulesToWrite = [];
  for (const iPlan of plan.instructions || []) {
    if (!selInstructionNames.has(`${iPlan.source}::${iPlan.name}`) && !selInstructionNames.has(iPlan.name)) continue;
    if (iPlan.exceedsLimit) {
      errors.push({ kind: 'instruction', name: iPlan.name, error: `RULE_EXCEEDS_24KB (${iPlan.sizeBytes}B > ${RULE_MAX_BYTES}B)` });
      continue;
    }
    const rawInst = rawInstByKey.get(`${iPlan.source}::${iPlan.name}`);
    if (!rawInst) continue;
    rulesToWrite.push({ ...iPlan, rawContent: rawInst.content });
    sourcesTouched.add(iPlan.source);
  }

  let pluginWritten = false;
  let pluginEnabled = null;
  const hasPluginPayload = Object.keys(mcpToWrite).length > 0
    || skillsToWrite.length > 0
    || agentsToWrite.length > 0
    || rulesToWrite.length > 0;

  if (hasPluginPayload) {
    fs.mkdirSync(pluginDir, { recursive: true });

    // Write mcp_config.json (merge with any existing servers in this plugin)
    if (Object.keys(mcpToWrite).length > 0) {
      const mcpPath = path.join(pluginDir, 'mcp_config.json');
      const existingMcp = readJsonSafe(mcpPath);
      const merged = { ...(existingMcp?.mcpServers || {}), ...mcpToWrite };
      writeAtomic(mcpPath, `${JSON.stringify({ mcpServers: merged }, null, 2)}\n`);
      mcpWritten = Object.keys(mcpToWrite).length;
    }

    // Write skills/<name>/SKILL.md (+ scripts/ and references/ if present)
    for (const s of skillsToWrite) {
      const dstDir = path.join(pluginDir, 'skills', s.name);
      const dstFile = path.join(dstDir, 'SKILL.md');
      if (fs.existsSync(dstFile)) continue;
      try {
        fs.mkdirSync(dstDir, { recursive: true });
        writeAtomic(dstFile, s.normalizedContent);
        if (s.sourceDir && fs.existsSync(s.sourceDir)) {
          copySubdirIfPresent(s.sourceDir, dstDir, 'scripts');
          copySubdirIfPresent(s.sourceDir, dstDir, 'references');
        }
        skillsWritten++;
      } catch (err) {
        errors.push({ kind: 'skill', name: s.name, error: err?.message ?? String(err) });
      }
    }

    // Write agents/<name>.md
    for (const a of agentsToWrite) {
      const dstFile = path.join(pluginDir, 'agents', `${a.name}.md`);
      if (fs.existsSync(dstFile)) continue;
      try {
        writeAtomic(dstFile, a.normalizedContent);
        agentsWritten++;
      } catch (err) {
        errors.push({ kind: 'agent', name: a.name, error: err?.message ?? String(err) });
      }
    }

    // Write rules/<name>
    for (const r of rulesToWrite) {
      const dstFile = path.join(pluginDir, 'rules', r.name);
      if (fs.existsSync(dstFile)) continue;
      try {
        const body = String(r.rawContent || '');
        const outText = hasRuleFrontmatter(body) ? body : `---\ntrigger: always_on\n---\n\n${body}`;
        writeAtomic(dstFile, outText);
        rulesWritten++;
      } catch (err) {
        errors.push({ kind: 'instruction', name: r.name, error: err?.message ?? String(err) });
      }
    }

    if (mcpWritten > 0 || skillsWritten > 0 || agentsWritten > 0 || rulesWritten > 0) {
      const sourceList = [...sourcesTouched].join(', ') || 'external agents';
      const pluginJson = {
        name: pluginName,
        displayName: 'Imported Agent Setup',
        version: '1.0.0',
        description: `MCP servers, skills, subagents, and instructions imported from ${sourceList}.`,
      };
      writeAtomic(path.join(pluginDir, 'plugin.json'), `${JSON.stringify(pluginJson, null, 2)}\n`);
      pluginWritten = true;

      // Register in config.json: start disabled if any MCP server declares variables
      pluginEnabled = requiredVariables.size === 0;
      if (resolvedConfigJson) {
        try {
          const curCfg = readJsonSafe(resolvedConfigJson) || {};
          const nextCfg = JSON.parse(JSON.stringify(curCfg));
          nextCfg.plugins = nextCfg.plugins && typeof nextCfg.plugins === 'object' ? nextCfg.plugins : {};
          if (!Object.hasOwn(nextCfg.plugins, pluginName)) {
            nextCfg.plugins[pluginName] = { enabled: pluginEnabled };
            backupAndWriteConfig(fs, path, { configJson: resolvedConfigJson, dataDir }, nextCfg);
          } else {
            pluginEnabled = Boolean(nextCfg.plugins[pluginName]?.enabled);
          }
        } catch (err) {
          errors.push({ kind: 'plugin-config', name: pluginName, error: err?.message ?? String(err) });
        }
      }
    }
  }

  return {
    ok: true,
    projectsCreated,
    projectsMerged,
    conversationsImported,
    conversationsFailed,
    memoriesWritten,
    memoriesSkipped,
    plugin: {
      written: pluginWritten,
      name: pluginName,
      dir: pluginWritten ? pluginDir : '',
      enabled: pluginEnabled,
      mcpWritten,
      skillsWritten,
      agentsWritten,
      rulesWritten,
      requiredVariables: [...requiredVariables],
    },
    errors,
  };
}

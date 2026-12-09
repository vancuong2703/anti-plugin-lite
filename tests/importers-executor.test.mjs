import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createLocalAntigravityProject, executeImport, sanitizePluginName } from '../lib/importers/executor.mjs';
import { planImport, readImportLedger } from '../lib/importers/planner.mjs';

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('sanitizePluginName normalizes unsafe characters and falls back cleanly', () => {
  assert.equal(sanitizePluginName('My Imported Setup!'), 'my-imported-setup');
  assert.equal(sanitizePluginName(''), 'imported-agent-setup');
  assert.equal(sanitizePluginName('---'), 'imported-agent-setup');
});

test('createLocalAntigravityProject creates plain + git projects and merges without duplicating', () => {
  const root = mkTmp('agy-exec-proj-');
  try {
    const projectsDir = path.join(root, 'projects');
    const plainDir = path.join(root, 'plain-app');
    const gitDir = path.join(root, 'git-app');
    fs.mkdirSync(plainDir, { recursive: true });
    fs.mkdirSync(path.join(gitDir, '.git'), { recursive: true });
    fs.writeFileSync(path.join(gitDir, '.git', 'HEAD'), 'ref: refs/heads/main\n');

    const r1 = createLocalAntigravityProject({ projectsDir, name: 'plain-app', localPath: plainDir });
    assert.equal(r1.created, true);
    assert.equal(r1.merged, false);

    // Calling again for same path merges instead of duplicating
    const r1Dup = createLocalAntigravityProject({ projectsDir, name: 'plain-app', localPath: plainDir });
    assert.equal(r1Dup.created, false);
    assert.equal(r1Dup.merged, true);
    assert.equal(r1Dup.project.id, r1.project.id);

    const r2 = createLocalAntigravityProject({ projectsDir, name: 'git-app', localPath: gitDir });
    assert.equal(r2.created, true);
    const savedGit = JSON.parse(fs.readFileSync(path.join(projectsDir, `${r2.project.id}.json`), 'utf8'));
    assert.ok(savedGit.projectResources.resources[0].gitFolder);
    assert.equal(savedGit.projectResources.resources[0].gitFolder.defaultBranch, 'main');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('executeImport writes native Cách B conversations, memories, ledger, and reversible plugin without touching sources', () => {
  const root = mkTmp('agy-exec-full-');
  try {
    const home = path.join(root, 'home');
    const appData = path.join(home, '.gemini', 'antigravity');
    const configDir = path.join(home, '.gemini', 'config');
    const projectsDir = path.join(configDir, 'projects');
    const pluginsDir = path.join(configDir, 'plugins');
    const configJson = path.join(configDir, 'config.json');
    const dataDir = path.join(appData, 'plugin_data', 'agy-lite');
    const workDir = path.join(root, 'my-project');
    const srcSkillDir = path.join(root, 'src-skill');

    fs.mkdirSync(projectsDir, { recursive: true });
    fs.mkdirSync(pluginsDir, { recursive: true });
    fs.mkdirSync(dataDir, { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });
    fs.mkdirSync(path.join(srcSkillDir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(srcSkillDir, 'scripts', 'helper.mjs'), 'export const x = 1;\n');
    fs.writeFileSync(configJson, JSON.stringify({ plugins: {} }, null, 2));

    // Existing memory file that must NOT be overwritten
    const existingMemPath = path.join(workDir, '.agents', 'rules', 'claude-memory-existing.md');
    fs.mkdirSync(path.dirname(existingMemPath), { recursive: true });
    fs.writeFileSync(existingMemPath, 'DO NOT OVERWRITE');

    const scans = [{
      source: 'claude-code',
      available: true,
      root: path.join(home, '.claude'),
      projects: [{ slug: 'my-project', name: 'my-project', cwd: workDir, existsOnDisk: true }],
      conversations: [{
        source: 'claude-code',
        sourceSessionId: 'sess-001',
        title: 'Build feature X',
        cwd: workDir,
        projectSlug: 'my-project',
        createdAtMs: 1700000000000,
        model: 'claude-sonnet',
        messages: [
          { role: 'user', text: 'Help me build X', timestampMs: 1700000000000 },
          { role: 'assistant', text: 'Sure, here is the plan.', timestampMs: 1700000001000 },
        ],
      }],
      memories: [
        { source: 'claude-code', projectSlug: 'my-project', cwd: workDir, fileName: 'notes.md', content: 'Remember to run tests.' },
        { source: 'claude-code', projectSlug: 'my-project', cwd: workDir, fileName: 'existing.md', content: 'NEW CONTENT' },
      ],
      mcpServers: {
        'demo-mcp': { command: 'npx', args: ['-y', '@demo/mcp'], env: { AUTH_HEADER: 'Bearer ${API_TOKEN}' } },
        'legacy-sse': { type: 'sse', url: 'https://example.com/sse' },
      },
      skills: [
        { source: 'claude-code', name: 'my-custom-skill', sourceDir: srcSkillDir, content: 'Always verify outputs.' },
      ],
      commands: [],
      prompts: [],
      agents: [
        { source: 'claude-code', name: 'reviewer', content: '---\nname: reviewer\ndescription: Reviews code\ntools: Read, Grep\n---\n\nReview carefully.' },
      ],
      instructions: [
        { source: 'claude-code', name: 'CLAUDE.md', content: 'Use TypeScript strict mode.' },
      ],
      errors: [],
    }];

    const plan = planImport({ scans, projectsDir, dataDir, home });
    const projKey = plan.projects[0].key;

    const res = executeImport({
      scans,
      plan,
      selection: {
        projectKeys: [projKey],
        conversationKeys: ['claude-code::sess-001'],
        memoryKeys: ['my-project::notes.md', 'my-project::existing.md'],
        mcpNames: ['demo-mcp', 'legacy-sse'],
        wrapLegacySseNames: ['legacy-sse'],
        skillNames: ['claude-code::my-custom-skill'],
        agentNames: ['reviewer'],
        instructionNames: ['claude-code::CLAUDE.md'],
        pluginName: 'my-imported-pack',
      },
      appData,
      projectsDir,
      dataDir,
      home,
      configJson,
      pluginsDir,
    });

    assert.equal(res.ok, true);
    assert.equal(res.projectsCreated, 1);
    assert.equal(res.conversationsImported, 1);
    assert.equal(res.conversationsFailed, 0);
    assert.equal(res.memoriesWritten, 1);
    assert.equal(res.memoriesSkipped, 1);
    assert.equal(res.errors.length, 0);

    // Existing memory file untouched
    assert.equal(fs.readFileSync(existingMemPath, 'utf8'), 'DO NOT OVERWRITE');
    const newMem = fs.readFileSync(path.join(workDir, '.agents', 'rules', 'claude-memory-notes.md'), 'utf8');
    assert.match(newMem, /trigger: model_decision/);
    assert.match(newMem, /Remember to run tests\./);

    // Ledger recorded conversation + DB has native user_version = 1
    const ledger = readImportLedger(dataDir);
    assert.equal(ledger.entries.length, 1);
    const cid = ledger.entries[0].targetCascadeId;
    const dbPath = path.join(appData, 'conversations', `${cid}.db`);
    assert.ok(fs.existsSync(dbPath));
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      const uv = db.prepare('PRAGMA user_version').get();
      assert.equal(uv.user_version, 1);
    } finally {
      db.close();
    }

    // Plugin bundle written, SSE wrapped, config.json starts disabled because API_TOKEN variable is required
    assert.equal(res.plugin.written, true);
    assert.equal(res.plugin.name, 'my-imported-pack');
    assert.equal(res.plugin.enabled, false);
    assert.deepEqual(res.plugin.requiredVariables, ['API_TOKEN']);
    const pluginDir = path.join(pluginsDir, 'my-imported-pack');
    assert.ok(fs.existsSync(path.join(pluginDir, 'plugin.json')));
    const mcpJson = JSON.parse(fs.readFileSync(path.join(pluginDir, 'mcp_config.json'), 'utf8'));
    assert.equal(mcpJson.mcpServers['legacy-sse'].command, 'npx');
    assert.ok(fs.existsSync(path.join(pluginDir, 'skills', 'my-custom-skill', 'SKILL.md')));
    assert.ok(fs.existsSync(path.join(pluginDir, 'skills', 'my-custom-skill', 'scripts', 'helper.mjs')));
    assert.ok(fs.existsSync(path.join(pluginDir, 'agents', 'reviewer.md')));
    assert.ok(fs.existsSync(path.join(pluginDir, 'rules', 'CLAUDE.md')));
    const cfg = JSON.parse(fs.readFileSync(configJson, 'utf8'));
    assert.equal(cfg.plugins['my-imported-pack'].enabled, false);

    // Anti-duplicate: re-planning marks conversation as skip-duplicate and re-running skips it
    const plan2 = planImport({ scans, projectsDir, dataDir, home });
    assert.equal(plan2.conversations[0].status, 'skip-duplicate');
    const res2 = executeImport({
      scans,
      plan: plan2,
      selection: { conversationKeys: ['claude-code::sess-001'] },
      appData,
      projectsDir,
      dataDir,
      home,
      configJson,
      pluginsDir,
    });
    assert.equal(res2.conversationsImported, 0);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

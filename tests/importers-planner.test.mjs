import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  ALLOWED_MCP_KEYS,
  normalizeMcpServer,
  normalizeSkillMarkdown,
  normalizeClaudeAgent,
  checkRuleSize,
} from '../lib/importers/mcp-migrate.mjs';
import { planImport } from '../lib/importers/planner.mjs';

test('normalizeMcpServer filters keys, drops pass-through env, extracts variables, flags legacy SSE, and redacts preview', () => {
  // 1. Stdio server with pass-through env + placeholder spellings + unknown keys
  const stdio = normalizeMcpServer('github', {
    type: 'stdio',
    timeout: 30,
    alwaysAllow: ['*'],
    command: 'npx',
    args: ['-y', '@mcp/github', '--token', '${env:GH_TOKEN}', '--host', '${API_HOST:-github.com}'],
    env: {
      GITHUB_TOKEN: '${GITHUB_TOKEN}', // redundant pass-through -> dropped
      PLAIN_PASS: '$PLAIN_PASS', // redundant pass-through -> dropped
      CUSTOM_URL: 'https://$CUSTOM_HOST/api',
      SECRET_KEY: 'super-secret-literal-value',
    },
    cwd: '~/repos',
  }, { source: 'claude-code', homeDir: 'C:\\Users\\demo' });

  assert.equal(stdio.status, 'import');
  assert.ok(Object.keys(stdio.config).every((k) => ALLOWED_MCP_KEYS.includes(k)));
  assert.equal(stdio.config.env.GITHUB_TOKEN, undefined);
  assert.equal(stdio.config.env.PLAIN_PASS, undefined);
  assert.equal(stdio.config.env.CUSTOM_URL, 'https://${CUSTOM_HOST}/api');
  assert.deepEqual(stdio.config.args, ['-y', '@mcp/github', '--token', '${GH_TOKEN}', '--host', '${API_HOST}']);
  assert.equal(stdio.config.cwd, path.normalize('C:\\Users\\demo\\repos'));
  assert.deepEqual(stdio.config.variables.map((v) => v.name), ['GH_TOKEN', 'API_HOST', 'CUSTOM_HOST']);
  assert.match(stdio.config.variables.find((v) => v.name === 'API_HOST').description, /default: github\.com/);
  // Preview MUST redact literal secret value
  assert.equal(stdio.preview.env.SECRET_KEY, '<redacted>');
  assert.equal(stdio.config.env.SECRET_KEY, 'super-secret-literal-value');

  // 2. Codex remote server with bearer_token_env_var + env_http_headers + legacy SSE URL
  const sse = normalizeMcpServer('legacy', {
    url: 'https://example.com/mcp/sse',
    bearer_token_env_var: 'MCP_BEARER',
    env_http_headers: { 'X-Org': 'ORG_ID' },
  }, { source: 'codex' });
  assert.equal(sse.config.headers.Authorization, 'Bearer ${MCP_BEARER}');
  assert.equal(sse.config.headers['X-Org'], '${ORG_ID}');
  assert.deepEqual(sse.config.variables.map((v) => v.name), ['ORG_ID', 'MCP_BEARER']);
  const sseWarn = sse.warnings.find((w) => w.code === 'legacy-sse');
  assert.ok(sseWarn);
  assert.deepEqual(sseWarn.suggestedBridge, { command: 'npx', args: ['-y', 'mcp-remote', 'https://example.com/mcp/sse'] });
  assert.equal(sse.preview.headers.Authorization, 'Bearer ${MCP_BEARER}');

  // 3. Name clash vs identical skip
  const identical = normalizeMcpServer('github', stdio.config, {
    source: 'codex',
    existingServers: { github: stdio.config },
  });
  assert.equal(identical.status, 'skip-identical');

  const clashed = normalizeMcpServer('github', { command: 'node', args: ['other.js'] }, {
    source: 'codex',
    existingNames: new Set(['github']),
    existingServers: { github: stdio.config },
  });
  assert.equal(clashed.status, 'renamed');
  assert.equal(clashed.name, 'codex-github');
});

test('normalizeSkillMarkdown, normalizeClaudeAgent, and checkRuleSize follow migrate-agent-settings rules', () => {
  const skill = normalizeSkillMarkdown('my-cmd', '# Review PR\nCheck $ARGUMENTS and $1.\n', { isCommand: true });
  assert.equal(skill.addedFrontmatter, true);
  assert.match(skill.content, /^---\nname: my-cmd\ndescription: Review PR\n---/);
  assert.doesNotMatch(skill.content, /\$ARGUMENTS|\$1/);
  assert.match(skill.content, /Apply this to what the user asked for\./);

  const agent = normalizeClaudeAgent('research', '---\nname: research\nmodel: opus\ncolor: blue\ntools: Read, Grep, Edit, Bash, NotebookEdit\n---\nInvestigate deeply.', {});
  assert.equal(agent.name, 'claude-research'); // clashed with built-in "research"
  assert.deepEqual(agent.tools, ['read_file', 'edit_file', 'run_command', 'manage_task']);
  assert.deepEqual(agent.droppedTools, ['NotebookEdit']);
  assert.match(agent.content, /subagent: true/);
  assert.match(agent.content, /mainAgent: false/);
  assert.doesNotMatch(agent.content, /model:|color:/);

  assert.equal(checkRuleSize('short').exceedsLimit, false);
  assert.equal(checkRuleSize('a'.repeat(25 * 1024)).exceedsLimit, true);
});

test('planImport merges duplicate Windows project paths, enforces anti-duplicate ledger, skips installed skills, and writes zero files', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-imp-plan-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const appData = path.join(root, '.gemini', 'antigravity');
  const projectsDir = path.join(root, '.gemini', 'config', 'projects');
  const dataDir = path.join(appData, 'plugin_data', 'agy-lite');
  const existingSkillsDir = path.join(root, '.gemini', 'config', 'skills', 'already-there');
  const wsExisting = path.join(root, 'MÔN_HỌC', 'LSD');
  const wsNew = path.join(root, 'NEW_PROJ');
  const wsMissing = path.join(root, 'DELETED_PROJ');
  const wsDeletedEmpty = path.join(root, 'DELETED_EMPTY');

  fs.mkdirSync(projectsDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });
  fs.mkdirSync(existingSkillsDir, { recursive: true });
  fs.mkdirSync(wsExisting, { recursive: true });
  fs.mkdirSync(wsNew, { recursive: true });

  const toUri = (p) => pathToFileURL(p).href.replace(/^file:\/\/\/([a-zA-Z]):\//, (_, d) => `file:///${d.toLowerCase()}%3A/`);
  fs.writeFileSync(path.join(projectsDir, 'proj-lsd-existing.json'), JSON.stringify({
    id: 'proj-lsd-existing',
    name: 'LSD',
    projectResources: { resources: [{ folderUri: toUri(wsExisting) }] },
  }), 'utf8');
  fs.writeFileSync(path.join(existingSkillsDir, 'SKILL.md'), '---\nname: already-there\ndescription: Installed\n---\n', 'utf8');
  fs.writeFileSync(path.join(dataDir, 'import-ledger.json'), JSON.stringify({
    version: 1,
    entries: [
      { source: 'claude-code', sourceSessionId: 's-dup', messageCount: 2, targetCascadeId: 'cid-old-1' },
      { source: 'claude-code', sourceSessionId: 's-upd', messageCount: 2, targetCascadeId: 'cid-old-2' },
    ],
  }), 'utf8');

  const claudeScan = {
    source: 'claude-code',
    available: true,
    projects: [
      { source: 'claude-code', name: 'LSD', cwd: wsExisting },
      { source: 'claude-code', name: 'NEW_PROJ', cwd: wsNew },
      { source: 'claude-code', name: 'DELETED_PROJ', cwd: wsMissing },
      { source: 'claude-code', name: 'DELETED_EMPTY', cwd: wsDeletedEmpty },
    ],
    conversations: [
      { source: 'claude-code', sourceSessionId: 's-dup', title: 'Dup', cwd: wsExisting, messages: [{ role: 'user', text: 'a' }, { role: 'assistant', text: 'b' }] },
      { source: 'claude-code', sourceSessionId: 's-upd', title: 'Upd', cwd: wsExisting, messages: [{ role: 'user', text: 'a' }, { role: 'assistant', text: 'b' }, { role: 'user', text: 'c' }] },
      { source: 'claude-code', sourceSessionId: 's-new', title: 'New', cwd: wsNew, messages: [{ role: 'user', text: 'hi' }] },
      { source: 'claude-code', sourceSessionId: 's-empty', title: 'Empty', cwd: wsNew, messages: [] },
      { source: 'claude-code', sourceSessionId: 's-missing', title: 'Orphan', cwd: wsMissing, messages: [{ role: 'user', text: 'orphan' }] },
    ],
    memories: [
      { source: 'claude-code', projectSlug: 'lsd', cwd: wsExisting, fileName: 'MEMORY.md', content: 'Remember this.' },
    ],
    mcpServers: { demo: { command: 'node', args: ['srv.js'] } },
    skills: [
      { source: 'claude-code', name: 'already-there', content: 'Dup skill' },
      { source: 'claude-code', name: 'brand-new-skill', content: 'Fresh skill' },
    ],
    commands: [],
    agents: [],
    instructions: [{ source: 'claude-code', name: 'from-claude.md', content: 'Global rule' }],
    warnings: [],
  };

  // Codex scan referencing the SAME wsExisting folder with different casing/slashes
  const codexScan = {
    source: 'codex',
    available: true,
    projects: [{ source: 'codex', name: 'LSD', cwd: wsExisting.replace(/\\/g, '/') }],
    conversations: [
      { source: 'codex', sourceSessionId: 'cx-1', title: 'Codex on LSD', cwd: wsExisting, messages: [{ role: 'user', text: 'hello' }] },
    ],
    mcpServers: {},
    skills: [],
    prompts: [],
    instructions: [],
    warnings: [],
  };

  const plan = planImport({
    scans: [claudeScan, codexScan],
    home: root,
    appData,
    projectsDir,
    dataDir,
  });

  // Duplicate path across Claude + Codex merged into single existing Antigravity project.
  // DELETED_EMPTY (0 conversations, missing folder) is silently dropped with no warning.
  assert.equal(plan.summary.projects.total, 3);
  assert.equal(plan.summary.projects.mergeExisting, 1);
  assert.equal(plan.summary.projects.createNew, 1);
  assert.equal(plan.summary.projects.missingFolder, 1);
  assert.equal(plan.projects.some((p) => p.name === 'DELETED_EMPTY'), false);
  assert.equal(plan.warnings.filter((w) => w.code === 'missing-folder').length, 1);

  const lsdPlan = plan.projects.find((p) => p.action === 'merge-existing');
  assert.equal(lsdPlan.targetProjectId, 'proj-lsd-existing');
  assert.deepEqual(lsdPlan.sources.sort(), ['claude-code', 'codex']);

  // Ledger duplicate/update/empty classification
  assert.equal(plan.summary.conversations.import, 3); // s-new + s-missing + cx-1
  assert.equal(plan.summary.conversations.skipDuplicate, 1); // s-dup
  assert.equal(plan.summary.conversations.updateAvailable, 1); // s-upd
  assert.equal(plan.summary.conversations.skipEmpty, 1); // s-empty

  // Skills deduplication
  assert.equal(plan.summary.skills.skipExisting, 1);
  assert.equal(plan.summary.skills.import, 1);

  // Memories & instructions
  assert.equal(plan.summary.memories.import, 1);
  assert.equal(plan.summary.instructions.total, 1);

  // Confirm strictly read-only: no new files created in projectsDir or conversations/
  assert.equal(fs.readdirSync(projectsDir).length, 1);
  assert.equal(fs.existsSync(path.join(appData, 'conversations')), false);
});

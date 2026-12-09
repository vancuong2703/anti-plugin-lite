import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { DatabaseSync } from 'node:sqlite';
import {
  normalizeLocalPath,
  pathCompareKey,
  localPathToFolderUri,
  claudeSlugForPath,
  readExistingAntigravityProjects,
} from '../lib/importers/paths.mjs';
import { parseClaudeJsonl, scanClaudeCode } from '../lib/importers/claude-code.mjs';
import { parseCodexConfigToml, parseCodexSessionJsonl, scanCodex } from '../lib/importers/codex.mjs';
import {
  extractJsonFromZip,
  parseChatGptConversation,
  parseChatGptExport,
  findChatGptExports,
} from '../lib/importers/chatgpt.mjs';

// Minimal ZIP builder for unit tests (supports method=0 stored and method=8 deflate)
function buildZip(entries) {
  const localParts = [];
  const cdParts = [];
  let offset = 0;

  for (const { name, data, method = 0 } of entries) {
    const nameBuf = Buffer.from(name, 'utf8');
    const rawBuf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8');
    const compBuf = method === 8 ? deflateRawSync(rawBuf) : rawBuf;

    const lfh = Buffer.alloc(30);
    lfh.writeUInt32LE(0x04034b50, 0);
    lfh.writeUInt16LE(20, 4);
    lfh.writeUInt16LE(method, 8);
    lfh.writeUInt32LE(compBuf.length, 18);
    lfh.writeUInt32LE(rawBuf.length, 22);
    lfh.writeUInt16LE(nameBuf.length, 26);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(compBuf.length, 20);
    cd.writeUInt32LE(rawBuf.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);

    localParts.push(lfh, nameBuf, compBuf);
    cdParts.push(cd, nameBuf);
    offset += lfh.length + nameBuf.length + compBuf.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

test('paths helpers normalize Windows/UTF-8 paths, URIs, Claude slugs, and read local Antigravity projects', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-imp-paths-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  assert.equal(normalizeLocalPath('file:///c%3A/M%C3%94N_H%E1%BB%8CC/LSD/', { resolveReal: false }), 'C:\\MÔN_HỌC\\LSD');
  assert.equal(pathCompareKey('c:/MÔN_HỌC/LSD/', 'win32'), 'c:/môn_học/lsd');
  assert.equal(pathCompareKey('file:///C%3A/M%C3%94N_H%E1%BB%8CC/LSD', 'win32'), 'c:/môn_học/lsd');
  assert.equal(localPathToFolderUri('C:\\MÔN_HỌC\\LSD'), 'file:///c%3A/M%C3%94N_H%E1%BB%8CC/LSD');
  assert.equal(claudeSlugForPath('C:\\MÔN_HỌC\\LSD'), 'C--M-N-H-C-LSD');

  const projectsDir = path.join(root, 'projects');
  fs.mkdirSync(projectsDir, { recursive: true });
  fs.writeFileSync(path.join(projectsDir, 'p-lsd.json'), JSON.stringify({
    id: 'p-lsd',
    name: 'LSD',
    projectResources: { resources: [{ folderUri: 'file:///c%3A/M%C3%94N_H%E1%BB%8CC/LSD' }] },
  }), 'utf8');
  fs.writeFileSync(path.join(projectsDir, 'p-git.json'), JSON.stringify({
    id: 'p-git',
    name: 'anti-mode-frontend',
    projectResources: { resources: [{ gitFolder: { folderUri: 'file:///c%3A/TOOL/anti-mode-frontend', defaultBranch: 'main' } }] },
  }), 'utf8');
  fs.writeFileSync(path.join(projectsDir, 'p-cloud.json'), JSON.stringify({
    id: 'p-cloud',
    name: 'Cloud',
    projectResources: {},
  }), 'utf8');

  const { projects, byPathKey } = readExistingAntigravityProjects(projectsDir, { platform: 'win32' });
  assert.equal(projects.length, 2);
  assert.equal(byPathKey.get('c:/môn_học/lsd')?.id, 'p-lsd');
  assert.equal(byPathKey.get('c:/tool/anti-mode-frontend')?.id, 'p-git');
});

test('Claude Code parser filters noise, merges split assistant blocks, and scans projects/memories/skills/agents', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-imp-claude-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const sampleJsonl = [
    JSON.stringify({ type: 'queue-operation', timestamp: '2026-12-08T10:00:00Z' }),
    JSON.stringify({ type: 'user', sessionId: 'sess-1', cwd: 'C:\\MÔN_HỌC\\LSD', timestamp: '2026-12-08T10:00:01Z', message: { role: 'user', content: 'Tóm tắt chương 2' } }),
    JSON.stringify({ type: 'user', sessionId: 'sess-1', isSidechain: true, message: { role: 'user', content: 'Sidechain ignored' } }),
    JSON.stringify({ type: 'user', sessionId: 'sess-1', message: { role: 'user', content: [{ type: 'tool_result', content: 'tool output ignored' }] } }),
    JSON.stringify({ type: 'assistant', requestId: 'req-1', timestamp: '2026-12-08T10:00:02Z', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'thinking', thinking: 'Reading chapter 2' }] } }),
    JSON.stringify({ type: 'assistant', requestId: 'req-1', timestamp: '2026-12-08T10:00:03Z', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Đây là bản tóm tắt chương 2.' }] } }),
    JSON.stringify({ type: 'assistant', requestId: 'req-2', timestamp: '2026-12-08T10:00:04Z', message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Read', input: {} }] } }),
    JSON.stringify({ type: 'custom-title', customTitle: 'Ôn tập LSD Chương 2', sessionId: 'sess-1' }),
    'malformed-json-line',
  ].join('\n');

  const parsed = parseClaudeJsonl(sampleJsonl);
  assert.equal(parsed.sourceSessionId, 'sess-1');
  assert.equal(parsed.title, 'Ôn tập LSD Chương 2');
  assert.equal(parsed.cwd, 'C:\\MÔN_HỌC\\LSD');
  assert.equal(parsed.model, 'claude-opus-5-5');
  assert.equal(parsed.messages.length, 2);
  assert.equal(parsed.messages[0].role, 'user');
  assert.equal(parsed.messages[0].text, 'Tóm tắt chương 2');
  assert.equal(parsed.messages[1].role, 'assistant');
  assert.match(parsed.messages[1].thinking, /Reading chapter 2/);
  assert.match(parsed.messages[1].thinking, /Tools \(1\): Read/);
  assert.equal(parsed.messages[1].text, 'Đây là bản tóm tắt chương 2.');

  // Strict turn folding: strip <system-reminder>, drop [Request interrupted by user],
  // merge consecutive user interrupts, and fold multi-burst assistant progress + tool trace into Thought.
  const multiBurst = [
    JSON.stringify({ type: 'user', sessionId: 's-fold', timestamp: '2026-12-08T10:00:00Z', message: { role: 'user', content: '<system-reminder>worktree note</system-reminder>\nBuild landing page' } }),
    JSON.stringify({ type: 'user', sessionId: 's-fold', timestamp: '2026-12-08T10:00:01Z', message: { role: 'user', content: '[Request interrupted by user]' } }),
    JSON.stringify({ type: 'user', sessionId: 's-fold', timestamp: '2026-12-08T10:00:02Z', message: { role: 'user', content: 'Keep Vietnamese accents' } }),
    JSON.stringify({ type: 'assistant', requestId: 'r1', timestamp: '2026-12-08T10:00:03Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Checking repo...' }, { type: 'tool_use', name: 'Bash', input: {} }] } }),
    JSON.stringify({ type: 'assistant', requestId: 'r2', timestamp: '2026-12-08T10:00:05Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Editing styles...' }, { type: 'tool_use', name: 'Edit', input: { file_path: 'C:\\Work\\index.html' } }] } }),
    JSON.stringify({ type: 'assistant', requestId: 'r3', timestamp: '2026-12-08T10:00:09Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Landing page is complete!' }] } }),
  ].join('\n');
  const folded = parseClaudeJsonl(multiBurst);
  assert.equal(folded.messages.length, 2);
  assert.equal(folded.messages[0].role, 'user');
  assert.equal(folded.messages[0].text, 'Build landing page\n\nKeep Vietnamese accents');
  assert.equal(folded.messages[1].role, 'assistant');
  assert.equal(folded.messages[1].text, 'Landing page is complete!');
  assert.match(folded.messages[1].thinking, /Checking repo\.\.\./);
  assert.match(folded.messages[1].thinking, /Editing styles\.\.\./);
  assert.match(folded.messages[1].thinking, /Files edited: index\.html/);
  assert.ok(folded.messages[1].startedAtMs < folded.messages[1].timestampMs);

  // Full directory scan including memory-only slug recovered from .claude.json
  const claudeDir = path.join(root, '.claude');
  const claudeJsonPath = path.join(root, '.claude.json');
  const slugLsd = claudeSlugForPath('C:\\MÔN_HỌC\\LSD');
  fs.mkdirSync(path.join(claudeDir, 'projects', slugLsd, 'memory'), { recursive: true });
  fs.mkdirSync(path.join(claudeDir, 'skills', 'custom-skill'), { recursive: true });
  fs.mkdirSync(path.join(claudeDir, 'commands'), { recursive: true });
  fs.mkdirSync(path.join(claudeDir, 'agents'), { recursive: true });

  fs.writeFileSync(path.join(claudeDir, 'projects', slugLsd, 'memory', 'MEMORY.md'), '# Notes\nRemember slides.\n', 'utf8');
  fs.writeFileSync(path.join(claudeDir, 'CLAUDE.md'), '# Global rules\nUse UTF-8.\n', 'utf8');
  fs.writeFileSync(path.join(claudeDir, 'skills', 'custom-skill', 'SKILL.md'), 'Do something helpful.', 'utf8');
  fs.writeFileSync(path.join(claudeDir, 'commands', 'review.md'), 'Review $ARGUMENTS carefully.', 'utf8');
  fs.writeFileSync(path.join(claudeDir, 'agents', 'reviewer.md'), '---\nname: reviewer\ntools: Read, Bash\n---\nCheck code.', 'utf8');
  fs.writeFileSync(claudeJsonPath, JSON.stringify({
    mcpServers: { github: { command: 'npx', args: ['-y', '@modelcontextprotocol/server-github'] } },
    projects: { 'C:\\MÔN_HỌC\\LSD': { allowedTools: [] } },
  }), 'utf8');

  const scan = scanClaudeCode({ home: root, claudeDir, claudeJsonPath });
  assert.equal(scan.available, true);
  assert.equal(scan.projects.length, 1);
  assert.equal(scan.projects[0].cwd, 'C:\\MÔN_HỌC\\LSD');
  assert.equal(scan.memories.length, 1);
  assert.equal(scan.memories[0].cwd, 'C:\\MÔN_HỌC\\LSD');
  assert.equal(scan.skills.length, 1);
  assert.equal(scan.commands.length, 1);
  assert.equal(scan.agents.length, 1);
  assert.equal(scan.instructions.length, 1);
  assert.ok(scan.mcpServers.github);
});

test('Codex parser handles TOML single-quoted Windows paths, MCP servers, session_index titles, and rollout JSONL', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-imp-codex-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const toml = `
model = "gpt-5"
[projects.'C:\\MÔN_HỌC\\LSD']
trust_level = "trusted"
[projects.'C:\\TOOL\\anti-mode-frontend']
trust_level = "trusted"

[mcp_servers.context7]
command = "npx"
args = [
  "-y",
  "@upstash/context7-mcp"
]
[mcp_servers.context7.env]
NODE_ENV = "production"

[mcp_servers.remote_api]
url = "https://mcp.example.com/mcp"
bearer_token_env_var = "EXAMPLE_TOKEN"
[mcp_servers.remote_api.env_http_headers]
X-Tenant = "TENANT_ID"
`;
  const cfg = parseCodexConfigToml(toml);
  assert.deepEqual(cfg.projects, ['C:\\MÔN_HỌC\\LSD', 'C:\\TOOL\\anti-mode-frontend']);
  assert.deepEqual(cfg.mcpServers.context7.args, ['-y', '@upstash/context7-mcp']);
  assert.equal(cfg.mcpServers.context7.env.NODE_ENV, 'production');
  assert.equal(cfg.mcpServers.remote_api.bearer_token_env_var, 'EXAMPLE_TOKEN');
  assert.equal(cfg.mcpServers.remote_api.env_http_headers['X-Tenant'], 'TENANT_ID');

  const rollout = [
    JSON.stringify({ type: 'session_meta', timestamp: '2026-12-01T13:27:52Z', payload: { id: '01a231ca-5077-7c50-9d28-9271aad9b302', cwd: 'C:\\TOOL\\anti-mode-frontend' } }),
    JSON.stringify({ type: 'response_item', timestamp: '2026-12-01T13:27:53Z', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'System developer prompt' }] } }),
    JSON.stringify({ type: 'response_item', timestamp: '2026-12-01T13:27:54Z', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context><cwd>C:\\TOOL</cwd></environment_context>\nFix the build script' }] } }),
    JSON.stringify({ type: 'response_item', timestamp: '2026-12-01T13:27:55Z', payload: { type: 'reasoning', summary: [{ text: 'Inspecting package.json' }] } }),
    JSON.stringify({ type: 'response_item', timestamp: '2026-12-01T13:27:56Z', payload: { type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: 'Checking scripts.' }] } }),
    JSON.stringify({ type: 'response_item', timestamp: '2026-12-01T13:27:57Z', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'Fixed build script.' }] } }),
  ].join('\n');

  const sess = parseCodexSessionJsonl(rollout, { titleFromIndex: 'Fix build script' });
  assert.equal(sess.sourceSessionId, '01a231ca-5077-7c50-9d28-9271aad9b302');
  assert.equal(sess.title, 'Fix build script');
  assert.equal(sess.cwd, 'C:\\TOOL\\anti-mode-frontend');
  assert.equal(sess.messages.length, 2);
  assert.equal(sess.messages[0].text, 'Fix the build script');
  assert.match(sess.messages[1].thinking, /Inspecting package\.json/);
  assert.match(sess.messages[1].thinking, /Checking scripts\./);
  assert.equal(sess.messages[1].text, 'Fixed build script.');

  // Full scanCodex skips .system skill dir
  const codexDir = path.join(root, '.codex');
  fs.mkdirSync(path.join(codexDir, 'sessions', '2026', '12', '01'), { recursive: true });
  fs.mkdirSync(path.join(codexDir, 'skills', '.system'), { recursive: true });
  fs.mkdirSync(path.join(codexDir, 'skills', 'codeart2d'), { recursive: true });
  fs.writeFileSync(path.join(codexDir, 'config.toml'), toml, 'utf8');
  fs.writeFileSync(path.join(codexDir, 'session_index.jsonl'), `${JSON.stringify({ id: '01a231ca-5077-7c50-9d28-9271aad9b302', thread_name: 'Indexed Codex Title' })}\n`, 'utf8');
  fs.writeFileSync(path.join(codexDir, 'sessions', '2026', '12', '01', 'rollout-2026-12-01T20-27-52-01a231ca-5077-7c50-9d28-9271aad9b302.jsonl'), rollout, 'utf8');
  fs.writeFileSync(path.join(codexDir, 'skills', '.system', 'SKILL.md'), 'Internal', 'utf8');
  fs.writeFileSync(path.join(codexDir, 'skills', 'codeart2d', 'SKILL.md'), '2D pixel art skill.', 'utf8');

  const scan = scanCodex({ home: root, codexDir });
  assert.equal(scan.available, true);
  assert.equal(scan.conversations.length, 1);
  assert.equal(scan.conversations[0].title, 'Indexed Codex Title');
  assert.deepEqual(scan.skills.map((s) => s.name), ['codeart2d']);
});

test('ChatGPT parser walks current_node branch, skips abandoned siblings, handles thoughts and stored/deflate ZIPs', () => {
  const rawConv = {
    id: 'cgpt-1',
    title: 'Design Discussion',
    gizmo_id: 'g-abc123',
    create_time: 1700000000,
    update_time: 1700000100,
    current_node: 'n-asst-final',
    mapping: {
      root: { id: 'root', parent: null, message: { author: { role: 'system' }, content: { parts: ['sys'] } } },
      'n-user': { id: 'n-user', parent: 'root', message: { author: { role: 'user' }, create_time: 1700000010, content: { parts: ['How to design cache?'] } } },
      'n-abandoned': { id: 'n-abandoned', parent: 'n-user', message: { author: { role: 'assistant' }, create_time: 1700000015, content: { parts: ['Old abandoned reply'] } } },
      'n-thought': { id: 'n-thought', parent: 'n-user', message: { author: { role: 'assistant' }, create_time: 1700000020, content: { content_type: 'thoughts', thoughts: [{ content: 'Consider LRU eviction' }] } } },
      'n-asst-final': { id: 'n-asst-final', parent: 'n-thought', message: { author: { role: 'assistant' }, create_time: 1700000025, metadata: { model_slug: 'gpt-4o' }, content: { parts: ['Use an LRU cache with TTL.'] } } },
    },
  };

  const conv = parseChatGptConversation(rawConv);
  assert.equal(conv.sourceSessionId, 'cgpt-1');
  assert.equal(conv.gizmoId, 'g-abc123');
  assert.equal(conv.model, 'gpt-4o');
  assert.equal(conv.messages.length, 2);
  assert.equal(conv.messages[0].text, 'How to design cache?');
  assert.equal(conv.messages[1].thinking, 'Consider LRU eviction');
  assert.equal(conv.messages[1].text, 'Use an LRU cache with TTL.');

  // Test stored ZIP (method=0) and deflate ZIP (method=8)
  const payload = JSON.stringify([rawConv]);
  const storedZip = buildZip([{ name: 'export/conversations.json', data: payload, method: 0 }]);
  const deflateZip = buildZip([{ name: 'conversations.json', data: payload, method: 8 }]);

  assert.equal(extractJsonFromZip(storedZip), payload);
  const parsedZip = parseChatGptExport({ buffer: deflateZip });
  assert.equal(parsedZip.conversations.length, 1);
  assert.equal(parsedZip.projects[0].gizmoId, 'g-abc123');

  // Guard checks
  assert.throws(() => extractJsonFromZip(Buffer.from('not-a-zip')), /INVALID_ZIP/);
  const missingEntryZip = buildZip([{ name: 'other.json', data: '[]', method: 0 }]);
  assert.throws(() => extractJsonFromZip(missingEntryZip), /ZIP_ENTRY_NOT_FOUND/);
  assert.throws(() => extractJsonFromZip(deflateZip, 'conversations.json', { maxUncompressedBytes: 10 }), /ZIP_TOO_LARGE/);
});

test('scanClaudeCode collapses .claude/worktrees/<name> paths into parent repo when parent exists', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-imp-wt-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const repoDir = path.join(root, 'my-repo');
  const wtDir = path.join(repoDir, '.claude', 'worktrees', 'happy-turing-1234');
  const claudeDir = path.join(root, '.claude');
  const slugDir = path.join(claudeDir, 'projects', 'wt-slug');
  fs.mkdirSync(wtDir, { recursive: true });
  fs.mkdirSync(slugDir, { recursive: true });
  fs.writeFileSync(
    path.join(slugDir, 'sess-wt.jsonl'),
    `${JSON.stringify({ type: 'user', sessionId: 'sess-wt', cwd: wtDir, message: { role: 'user', content: 'Hello from worktree' } })}\n`,
    'utf8',
  );
  const scan = scanClaudeCode({ home: root, claudeDir, claudeJsonPath: path.join(root, '.claude.json') });
  assert.equal(scan.conversations.length, 1);
  assert.equal(scan.conversations[0].cwd, repoDir);
  assert.equal(scan.projects[0].cwd, repoDir);
  assert.equal(scan.projects[0].name, 'my-repo');
});

test('ChatGPT parser merges sharded conversations-000/001.json in ZIP and findChatGptExports auto-discovers in Downloads', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-imp-cgpt-auto-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const c1 = { id: 'c-1', title: 'Shard 1', current_node: 'u1', mapping: { u1: { id: 'u1', parent: null, message: { author: { role: 'user' }, content: { parts: ['Hi 1'] } } } } };
  const c2 = { id: 'c-2', title: 'Shard 2', current_node: 'u2', mapping: { u2: { id: 'u2', parent: null, message: { author: { role: 'user' }, content: { parts: ['Hi 2'] } } } } };
  const shardedZip = buildZip([
    { name: 'conversations-000.json', data: JSON.stringify([c1]), method: 8 },
    { name: 'conversations-001.json', data: JSON.stringify([c2]), method: 8 },
  ]);
  const parsed = parseChatGptExport({ buffer: shardedZip });
  assert.equal(parsed.conversations.length, 2);
  assert.deepEqual(parsed.conversations.map((c) => c.title), ['Shard 1', 'Shard 2']);

  const downloads = path.join(root, 'Downloads');
  fs.mkdirSync(downloads, { recursive: true });
  const zipPath = path.join(downloads, 'my-export-2026.zip');
  fs.writeFileSync(zipPath, shardedZip);
  const found = findChatGptExports({ home: root });
  assert.equal(found.length, 1);
  assert.equal(found[0].filePath, zipPath);
});

test('normalizeLocalPath strips \\\\?\\ prefix and scanCodex reads desktop SQLite threads while filtering noise', (t) => {
  assert.equal(normalizeLocalPath('\\\\?\\C:\\NMCNPM', { resolveReal: false }), 'C:\\NMCNPM');

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-imp-codex-sql-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const codexDir = path.join(root, '.codex');
  fs.mkdirSync(codexDir, { recursive: true });
  const appRepo = 'C:\\Work\\MyApp';

  const sdb = new DatabaseSync(path.join(codexDir, 'state_5.sqlite'));
  const hdb = new DatabaseSync(path.join(codexDir, 'thread_history_1.sqlite'));
  try {
    sdb.exec(`
      CREATE TABLE projects (id TEXT PRIMARY KEY, name TEXT NOT NULL, position INTEGER NOT NULL);
      CREATE TABLE project_roots (project_id TEXT NOT NULL, position INTEGER NOT NULL, path TEXT NOT NULL);
      CREATE TABLE thread_spawn_edges (parent_thread_id TEXT NOT NULL, child_thread_id TEXT PRIMARY KEY, status TEXT NOT NULL);
      CREATE TABLE threads (
        id TEXT PRIMARY KEY, name TEXT, title TEXT, cwd TEXT, model TEXT, git_branch TEXT,
        created_at INTEGER, updated_at INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER,
        originator TEXT, source TEXT, archived INTEGER DEFAULT 0, attached_thread_parent_id TEXT
      );
    `);
    hdb.exec(`
      CREATE TABLE thread_items (
        thread_id TEXT NOT NULL, turn_id TEXT NOT NULL, item_id TEXT NOT NULL,
        rollout_ordinal INTEGER NOT NULL, created_at_ms INTEGER NOT NULL,
        item_type TEXT NOT NULL, item_json TEXT NOT NULL
      );
    `);

    sdb.prepare('INSERT INTO projects (id, name, position) VALUES (?, ?, ?)').run('proj-1', 'My Desktop App', 0);
    sdb.prepare('INSERT INTO project_roots (project_id, position, path) VALUES (?, ?, ?)').run('proj-1', 0, `\\\\?\\${appRepo}`);

    const insThread = sdb.prepare(`
      INSERT INTO threads (id, name, title, cwd, model, git_branch, created_at, updated_at, created_at_ms, updated_at_ms, originator, source, archived, attached_thread_parent_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL)
    `);
    // 1. Valid interactive Codex Desktop thread
    insThread.run('th-real', 'Build UI', 'Build UI', `\\\\?\\${appRepo}`, 'gpt-5', 'main', 1700000000, 1700000100, 1700000000000, 1700000100000, 'Codex Desktop', 'vscode');
    // 2. Headless exec thread -> must be filtered out
    insThread.run('th-exec', 'Auto run', 'Auto run', `\\\\?\\${appRepo}`, 'gpt-5', 'main', 1700000000, 1700000100, 1700000000000, 1700000100000, 'codex_exec', 'exec');
    // 3. Guardian subagent -> must be filtered out
    insThread.run('th-guard', 'Guardian', 'Guardian', `\\\\?\\${appRepo}`, 'gpt-5', 'main', 1700000000, 1700000100, 1700000000000, 1700000100000, 'Codex Desktop', '{"subagent":{"other":"guardian"}}');
    // 4. Spawned child thread -> must be filtered out
    insThread.run('th-child', 'Subagent', 'Subagent', `\\\\?\\${appRepo}`, 'gpt-5', 'main', 1700000000, 1700000100, 1700000000000, 1700000100000, 'Codex Desktop', 'vscode');
    sdb.prepare('INSERT INTO thread_spawn_edges (parent_thread_id, child_thread_id, status) VALUES (?, ?, ?)').run('th-real', 'th-child', 'completed');
    // 5. Noise fleet-wt path -> must be filtered out
    insThread.run('th-wt', 'Fleet', 'Fleet', '\\\\?\\C:\\fleet-wt\\studio_art\\t-abc123', 'gpt-5', 'main', 1700000000, 1700000100, 1700000000000, 1700000100000, 'Codex Desktop', 'vscode');

    const insItem = hdb.prepare('INSERT INTO thread_items (thread_id, turn_id, item_id, rollout_ordinal, created_at_ms, item_type, item_json) VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const tid of ['th-real', 'th-exec', 'th-guard', 'th-child', 'th-wt']) {
      insItem.run(tid, 't1', 'i1', 1, 1700000001000, 'userMessage', JSON.stringify({ type: 'userMessage', content: [{ type: 'text', text: 'Create a sidebar' }] }));
      insItem.run(tid, 't1', 'i2', 2, 1700000002000, 'reasoning', JSON.stringify({ type: 'reasoning', summary: ['Inspect layout'], content: [] }));
      insItem.run(tid, 't1', 'i3', 3, 1700000003000, 'agentMessage', JSON.stringify({ type: 'agentMessage', phase: 'commentary', text: 'Checking files...' }));
      insItem.run(tid, 't1', 'i3b', 4, 1700000003500, 'commandExecution', JSON.stringify({ type: 'commandExecution', command: 'dir', exitCode: 0 }));
      insItem.run(tid, 't1', 'i4', 5, 1700000004000, 'agentMessage', JSON.stringify({ type: 'agentMessage', phase: 'final_answer', text: 'Sidebar created!' }));
    }
  } finally {
    sdb.close();
    hdb.close();
  }

  const scan = scanCodex({ home: root, codexDir });
  assert.equal(scan.available, true);
  assert.equal(scan.conversations.length, 1);
  assert.equal(scan.conversations[0].sourceSessionId, 'th-real');
  assert.equal(scan.conversations[0].cwd, appRepo);
  assert.equal(scan.conversations[0].messages.length, 2);
  assert.equal(scan.conversations[0].messages[0].text, 'Create a sidebar');
  assert.match(scan.conversations[0].messages[1].thinking, /Inspect layout/);
  assert.match(scan.conversations[0].messages[1].thinking, /Checking files\.\.\./);
  assert.match(scan.conversations[0].messages[1].thinking, /Tools \(1\): Command/);
  assert.equal(scan.conversations[0].messages[1].text, 'Sidebar created!');
  assert.equal(scan.projects.length, 1);
  assert.equal(scan.projects[0].name, 'My Desktop App');
});

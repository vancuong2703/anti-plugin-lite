import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import {
  decompressZstdFramesSync,
  parseDeepSeekSessionJsonl,
  parseDshCordisPatchMcp,
  resolveDshDir,
  scanDeepSeekHarness,
} from '../lib/importers/deepseek-harness.mjs';
import { planImport } from '../lib/importers/planner.mjs';
import { executeImport } from '../lib/importers/executor.mjs';

function mkTmp() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'agy-dsh-imp-'));
}

function makeSkippableFrame(payloadBuf) {
  const hdr = Buffer.alloc(8);
  hdr[0] = 0x50;
  hdr[1] = 0x2a;
  hdr[2] = 0x4d;
  hdr[3] = 0x18;
  hdr.writeUInt32LE(payloadBuf.length, 4);
  return Buffer.concat([hdr, payloadBuf]);
}

test('decompressZstdFramesSync decodes concatenated multi-frame Zstd, skips skippable frames, and tolerates truncated tail', () => {
  const f1 = zlib.zstdCompressSync(Buffer.from('{"type":"session","id":"s1"}\n', 'utf8'));
  const skip = makeSkippableFrame(Buffer.from('meta-skip', 'utf8'));
  const f2 = zlib.zstdCompressSync(Buffer.from('{"type":"user/message","seq":1}\n', 'utf8'));
  const f3 = zlib.zstdCompressSync(Buffer.from('{"type":"assistant/message","seq":2}\n', 'utf8'));
  const truncatedTail = Buffer.from([0x28, 0xb5, 0x2f, 0xfd, 0x00, 0xff]);

  const combined = Buffer.concat([f1, skip, f2, f3, truncatedTail]);
  const decoded = decompressZstdFramesSync(combined).toString('utf8');
  assert.equal(
    decoded,
    '{"type":"session","id":"s1"}\n{"type":"user/message","seq":1}\n{"type":"assistant/message","seq":2}\n',
  );
});

test('parseDeepSeekSessionJsonl filters synthetic user injections, strips BOM, prefers latest title, and folds assistant bursts', () => {
  const lines = [
    JSON.stringify({ type: 'session', version: 4, id: 'session-abc', createdAt: 1700000000000, cwd: 'C:\\Work\\Demo', delegationDepth: 0 }),
    JSON.stringify({ type: 'model/selection', seq: 1, time: 1700000000500, data: { provider: 'deepseek-official', model: 'deepseek-flash' } }),
    JSON.stringify({ type: 'user/message', seq: 2, time: 1700000001000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '\uFEFFBuild a fast parser' }] } }),
    JSON.stringify({ type: 'user/message', seq: 3, time: 1700000001100, data: { source: { kind: 'runtime-context' }, content: [{ type: 'text', text: '<system-reminder>cwd</system-reminder>' }] } }),
    JSON.stringify({ type: 'user/message', seq: 4, time: 1700000001200, data: { source: { kind: 'agent-instructions' }, content: [{ type: 'text', text: '<system-reminder>rules</system-reminder>' }] } }),
    JSON.stringify({ type: 'user/message', seq: 5, time: 1700000001300, data: { source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: '<system-reminder>skills</system-reminder>' }] } }),
    JSON.stringify({ type: 'user/message', seq: 6, time: 1700000001400, data: { source: { kind: 'time-context' }, content: [{ type: 'text', text: 'Time sampled...' }] } }),
    JSON.stringify({ type: 'session/title', seq: 7, time: 1700000001500, data: { title: 'Build a fast', source: { kind: 'fallback' } } }),
    JSON.stringify({
      type: 'assistant/message',
      seq: 8,
      time: 1700000002000,
      data: {
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'Checking existing parser layout.' },
            { type: 'text', text: 'Let me inspect the repo first.' },
            { type: 'tool-call', id: 'c1', name: 'read', arguments: '{"file_path":"C:\\\\Work\\\\Demo\\\\index.js"}' },
            { type: 'tool-call', id: 'c2', name: 'edit', arguments: '{"file_path":"C:\\\\Work\\\\Demo\\\\parser.js"}' },
          ],
        },
      },
    }),
    JSON.stringify({ type: 'tool/result', seq: 9, time: 1700000002500, data: { output: 'huge stdout...' } }),
    JSON.stringify({ type: 'user/message', seq: 10, time: 1700000002600, data: { source: { kind: 'subagent-settled' }, content: [{ type: 'text', text: 'Background subagent finished' }] } }),
    JSON.stringify({ type: 'user/message', seq: 11, time: 1700000002700, data: { source: { kind: 'agent-message' }, content: [{ type: 'text', text: 'Agent sent a message' }] } }),
    JSON.stringify({ type: 'user/message', seq: 12, time: 1700000002800, data: { source: { kind: 'compact-checkpoint' }, content: [{ type: 'text', text: 'Checkpoint summary' }] } }),
    JSON.stringify({
      type: 'assistant/message',
      seq: 13,
      time: 1700000003000,
      data: {
        message: {
          role: 'assistant',
          content: [
            { type: 'reasoning', text: 'All tests green.' },
            { type: 'text', text: 'Parser is ready and verified.' },
          ],
        },
      },
    }),
    JSON.stringify({ type: 'session/title', seq: 14, time: 1700000003500, data: { title: 'Fast Zstd Parser Implementation', source: { kind: 'llm' } } }),
    JSON.stringify({ type: 'user/message', seq: 15, time: 1700000004000, data: { source: { kind: 'user' }, content: [{ type: 'image', url: 'attachment://1' }] } }),
    JSON.stringify({ type: 'assistant/message', seq: 16, time: 1700000005000, data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Looks good!' }] } } }),
  ].join('\n');

  const parsed = parseDeepSeekSessionJsonl(lines);
  assert.equal(parsed.source, 'deepseek-harness');
  assert.equal(parsed.sourceSessionId, 'session-abc');
  assert.equal(parsed.title, 'Fast Zstd Parser Implementation');
  assert.equal(parsed.cwd, 'C:\\Work\\Demo');
  assert.equal(parsed.model, 'deepseek-flash');
  assert.equal(parsed.isSubagent, false);
  assert.equal(parsed.messages.length, 4);

  assert.deepEqual(parsed.messages[0], { role: 'user', text: 'Build a fast parser', timestampMs: 1700000001000 });
  assert.equal(parsed.messages[1].role, 'assistant');
  assert.equal(parsed.messages[1].text, 'Parser is ready and verified.');
  assert.equal(parsed.messages[1].startedAtMs, 1700000002000);
  assert.equal(parsed.messages[1].timestampMs, 1700000003000);
  assert.match(parsed.messages[1].thinking, /Checking existing parser layout\./);
  assert.match(parsed.messages[1].thinking, /Let me inspect the repo first\./);
  assert.match(parsed.messages[1].thinking, /Tools \(2\):/);
  assert.match(parsed.messages[1].thinking, /Files edited: parser\.js/);

  assert.equal(parsed.messages[2].role, 'user');
  assert.equal(parsed.messages[2].text, '[Image]');
  assert.equal(parsed.messages[3].text, 'Looks good!');
});

test('parseDshCordisPatchMcp extracts stdio/http/sse MCP blocks safely without evaluating !!js', () => {
  const yaml = `
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      foo:
        apiKeyEnv: SHOULD_BE_IGNORED

- insert:
  - id: mcp-github
    name: '@deepseek-ai/dsh-mcp-client'
    config:
      serverName: github
      transport: stdio
      command: npx
      args: ['-y', '@modelcontextprotocol/server-github']
      cwd: !!js process.cwd()
      env:
        GITHUB_TOKEN: !!js process.env.GITHUB_TOKEN
        DANGEROUS: !!js require('child_process').execSync('calc')

  - id: mcp-web
    name: "@deepseek-ai/dsh-mcp-client"
    config:
      serverName: web
      transport: streamable-http
      url: http://localhost:3000/mcp
      headers:
        Authorization: !!js '\`Bearer \${process.env.MCP_TOKEN}\`'

- id: mcp-legacy
  name: @deepseek-ai/dsh-mcp-client
  config:
    serverName: legacy-sse
    transport: sse
    url: https://example.com/sse
    args:
      - --flag
      - "value"
`;

  const servers = parseDshCordisPatchMcp(yaml);
  assert.deepEqual(Object.keys(servers).sort(), ['github', 'legacy-sse', 'web']);
  assert.equal(servers.github.command, 'npx');
  assert.deepEqual(servers.github.args, ['-y', '@modelcontextprotocol/server-github']);
  assert.equal(servers.github.cwd, undefined);
  assert.deepEqual(servers.github.env, { GITHUB_TOKEN: '${GITHUB_TOKEN}' });
  assert.equal(servers.web.url, 'http://localhost:3000/mcp');
  assert.deepEqual(servers.web.headers, { Authorization: 'Bearer ${MCP_TOKEN}' });
  assert.equal(servers['legacy-sse'].type, 'sse');
  assert.deepEqual(servers['legacy-sse'].args, ['--flag', 'value']);
});

test('scanDeepSeekHarness returns available:false when ~/.dsh is missing and isolates temp home from DSH_HOME', () => {
  const tmp = mkTmp();
  try {
    assert.equal(resolveDshDir({ home: tmp, env: { DSH_HOME: 'C:\\ShouldNotLeak' } }), path.join(tmp, '.dsh'));
    const scan = scanDeepSeekHarness({ home: tmp });
    assert.equal(scan.source, 'deepseek-harness');
    assert.equal(scan.available, false);
    assert.equal(scan.conversations.length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('scanDeepSeekHarness scans zstd + plain jsonl sessions, excludes subagents/noise, reads workspace/projcache/mcp/skills/AGENTS.md, and runs plan+execute E2E', () => {
  const tmp = mkTmp();
  try {
    const fakeHome = path.join(tmp, 'home');
    const dshDir = path.join(fakeHome, '.dsh');
    const projDir = process.cwd();
    const appData = path.join(tmp, 'antigravity');
    const projectsDir = path.join(tmp, 'config', 'projects');
    const dataDir = path.join(tmp, 'data');
    fs.mkdirSync(path.join(dshDir, 'storages', 'session_projcache', 'sessions'), { recursive: true });
    fs.mkdirSync(path.join(dshDir, 'profiles', 'desktop'), { recursive: true });
    fs.mkdirSync(path.join(dshDir, 'skills', 'dsh-helper'), { recursive: true });

    // 1. workspace.json with nice display name
    fs.writeFileSync(path.join(dshDir, 'storages', 'workspace.json'), JSON.stringify({
      tables: {
        workspaces: {
          w1: { path: projDir, title: 'My Awesome App', sessionIds: ['session-root-1'] },
        },
      },
    }));

    // 2. projcache fallback title for session-plain-2
    fs.writeFileSync(
      path.join(dshDir, 'storages', 'session_projcache', 'sessions', 'session-plain-2.json'),
      JSON.stringify({ record: { identity: { cwd: projDir }, rows: { title: { val: 'Cached Title From ProjCache' } } } }),
    );

    // 3. Multi-frame zstd root session
    const rootSessDir = path.join(dshDir, 'sessions', '--proj--', 'session-root-1');
    fs.mkdirSync(rootSessDir, { recursive: true });
    const zstdFrames = Buffer.concat([
      zlib.zstdCompressSync(Buffer.from(`${JSON.stringify({ type: 'session', version: 4, id: 'session-root-1', createdAt: 1700001000000, cwd: projDir, delegationDepth: 0 })}\n`)),
      zlib.zstdCompressSync(Buffer.from(`${JSON.stringify({ type: 'user/message', seq: 1, time: 1700001001000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Hello DSH' }] } })}\n`)),
      zlib.zstdCompressSync(Buffer.from(`${JSON.stringify({ type: 'assistant/message', seq: 2, time: 1700001002000, data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Hi from DSH!' }] } } })}\n`)),
    ]);
    fs.writeFileSync(path.join(rootSessDir, 'session.v4.jsonl.zstd'), zstdFrames);

    // 4. Child subagent zstd session (must be excluded)
    const subSessDir = path.join(dshDir, 'sessions', '--proj--', 'sub-1');
    fs.mkdirSync(subSessDir, { recursive: true });
    fs.writeFileSync(
      path.join(subSessDir, 'session.v4.jsonl.zstd'),
      zlib.zstdCompressSync(Buffer.from(`${JSON.stringify({ type: 'session', version: 4, id: 'sub-1', createdAt: 1700001003000, cwd: projDir, parentSession: 'session-root-1', origin: 'subagent', delegationDepth: 1 })}\n${JSON.stringify({ type: 'user/message', seq: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'subtask' }] } })}\n`)),
    );

    // 5. Noise Temp CWD session (must be excluded)
    const noiseSessDir = path.join(dshDir, 'sessions', '--temp--', 'session-noise-1');
    fs.mkdirSync(noiseSessDir, { recursive: true });
    fs.writeFileSync(
      path.join(noiseSessDir, 'session.v4.jsonl.zstd'),
      zlib.zstdCompressSync(Buffer.from(`${JSON.stringify({ type: 'session', version: 4, id: 'session-noise-1', createdAt: 1700001004000, cwd: 'C:\\Users\\test\\AppData\\Local\\Temp\\run_123', delegationDepth: 0 })}\n${JSON.stringify({ type: 'user/message', seq: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'smoke' }] } })}\n`)),
    );

    // 6. Plain .jsonl fallback session using projcache title
    const plainSessDir = path.join(dshDir, 'sessions', '--proj--', 'session-plain-2');
    fs.mkdirSync(plainSessDir, { recursive: true });
    fs.writeFileSync(
      path.join(plainSessDir, 'session.v4.jsonl'),
      [
        JSON.stringify({ type: 'session', version: 4, id: 'session-plain-2', createdAt: 1700002000000, cwd: projDir, delegationDepth: 0 }),
        JSON.stringify({ type: 'user/message', seq: 1, time: 1700002001000, data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'Plain jsonl prompt' }] } }),
        JSON.stringify({ type: 'assistant/message', seq: 2, time: 1700002002000, data: { message: { role: 'assistant', content: [{ type: 'text', text: 'Plain jsonl answer' }] } } }),
      ].join('\n'),
    );

    // 7. MCP server in profiles/desktop/cordis.patch.yml
    fs.writeFileSync(path.join(dshDir, 'profiles', 'desktop', 'cordis.patch.yml'), [
      '- insert:',
      '  - id: mcp-mem',
      '    name: "@deepseek-ai/dsh-mcp-client"',
      '    config:',
      '      serverName: dsh-memory',
      '      transport: stdio',
      '      command: npx',
      '      args: ["-y", "@modelcontextprotocol/server-memory"]',
    ].join('\n'));

    // 8. Skill & AGENTS.md
    fs.writeFileSync(path.join(dshDir, 'skills', 'dsh-helper', 'SKILL.md'), '---\nname: dsh-helper\ndescription: Helper skill\n---\n\nDo helpful things.');
    fs.writeFileSync(path.join(dshDir, 'AGENTS.md'), '# Global DSH Rules\nAlways verify before done.');

    const scan = scanDeepSeekHarness({ home: fakeHome });
    assert.equal(scan.available, true);
    assert.equal(scan.conversations.length, 2);
    assert.deepEqual(scan.conversations.map((c) => c.sourceSessionId), ['session-plain-2', 'session-root-1']);
    assert.equal(scan.conversations[0].title, 'Cached Title From ProjCache');
    assert.equal(scan.projects.length, 1);
    assert.equal(scan.projects[0].name, 'My Awesome App');
    assert.equal(Object.keys(scan.mcpServers).length, 1);
    assert.equal(scan.skills.length, 1);
    assert.equal(scan.instructions.length, 1);
    assert.equal(scan.instructions[0].name, 'from-deepseek-harness.md');

    // End-to-end plan + execute
    const plan = planImport({ scans: [scan], appData, projectsDir, dataDir, home: fakeHome });
    assert.equal(plan.summary.projects.createNew, 1);
    assert.equal(plan.summary.conversations.import, 2);
    assert.equal(plan.summary.mcpServers.import, 1);
    assert.equal(plan.summary.skills.import, 1);
    assert.equal(plan.summary.instructions.total, 1);

    const execRes = executeImport({
      scans: [scan],
      plan,
      selection: {
        projectKeys: [plan.projects[0].key],
        conversationKeys: ['deepseek-harness::session-root-1'],
        mcpNames: ['dsh-memory'],
        skillNames: ['deepseek-harness::dsh-helper'],
        instructionNames: ['deepseek-harness::from-deepseek-harness.md'],
        pluginName: 'imported-dsh-test',
      },
      appData,
      projectsDir,
      dataDir,
      home: fakeHome,
    });
    assert.equal(execRes.ok, true);
    assert.equal(execRes.projectsCreated, 1);
    assert.equal(execRes.conversationsImported, 1);
    assert.equal(execRes.plugin.written, true);
    assert.equal(execRes.plugin.mcpWritten, 1);
    assert.equal(execRes.plugin.skillsWritten, 1);
    assert.equal(execRes.plugin.rulesWritten, 1);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – tests/session.test.mjs, tests/session-parser.test.mjs, tests/context.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync, utimesSync, openSync, writeSync, closeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { parseSession, sessionStamp, readExternalSessionIds } from '../lib/session.mjs';

const varint = value => { const a = []; let n = BigInt(value); do { let b = Number(n & 127n); n >>= 7n; if (n) b |= 128; a.push(b); } while (n); return Buffer.from(a); };
const integer = (n, value) => Buffer.concat([varint(n * 8), varint(value)]);
const bytes = (n, value) => { const b = Buffer.from(value); return Buffer.concat([varint(n * 8 + 2), varint(b.length), b]); };
const concat = (...parts) => Buffer.concat(parts);
const seconds = s => concat(integer(1, s));
const EPOCH = Date.parse('2025-01-01T00:00:00Z') / 1000;

// One gen_metadata row. usage fields: 2 input, 3 output, 5 cacheRead; 11/12 = ttft/streaming seconds.
function genRow({ steps = [], model = '', input = 0, output = 0, cache = 0, ttft, stream, used, max } = {}) {
  const parts = [bytes(4, concat(integer(2, input), integer(3, output), integer(5, cache)))];
  if (used !== undefined || max !== undefined) parts.push(bytes(9, bytes(10, concat(integer(1, used ?? 0), integer(4, max ?? 0)))));
  if (ttft !== undefined) parts.push(bytes(11, seconds(ttft)));
  if (stream !== undefined) parts.push(bytes(12, seconds(stream)));
  if (model) parts.push(bytes(21, model));
  return concat(bytes(1, concat(...parts)), ...steps.map(i => integer(2, i)));
}

function fixture(t, id, lines, { gens = [], dbSteps } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'agy-session-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const logs = join(root, 'brain', id, '.system_generated', 'logs');
  mkdirSync(logs, { recursive: true });
  mkdirSync(join(root, 'conversations'));
  writeFileSync(join(logs, 'transcript.jsonl'), lines.map(s => typeof s === 'string' ? s : JSON.stringify(s)).join('\n') + '\n');
  if (gens.length || dbSteps) {
    const db = new DatabaseSync(join(root, 'conversations', `${id}.db`));
    db.exec('CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY,data BLOB); CREATE TABLE steps(idx INTEGER PRIMARY KEY,step_type INTEGER,status INTEGER,metadata BLOB);');
    gens.forEach((g, i) => db.prepare('INSERT INTO gen_metadata VALUES (?,?)').run(i, g));
    for (const [idx, created, completed] of dbSteps || []) {
      db.prepare('INSERT INTO steps VALUES (?,?,?,?)').run(idx, 1, 3, concat(bytes(1, seconds(EPOCH + created)), completed === undefined ? Buffer.alloc(0) : bytes(8, seconds(EPOCH + completed))));
    }
    db.close();
  }
  return { root, logs };
}

test('parseSession aggregates per-turn tokens, tool calls, model, speed and durations', t => {
  const { root } = fixture(t, 'turnmeta', [
    { step_index: 0, type: 'SYSTEM_MESSAGE', created_at: '2025-01-01T00:00:00Z', content: 'system preamble' },
    { step_index: 1, type: 'USER_INPUT', created_at: '2025-01-01T00:00:00Z', content: '<USER_REQUEST>turn one</USER_REQUEST>' },
    { step_index: 2, type: 'PLANNER_RESPONSE', created_at: '2025-01-01T00:00:01Z', content: 'reply one' },
    { step_index: 3, type: 'USER_INPUT', created_at: '2025-01-01T00:00:10Z', content: 'turn two' },
    { step_index: 4, type: 'PLANNER_RESPONSE', created_at: '2025-01-01T00:00:11Z', content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: 'ls' } }, { name: 'view_file', args: { AbsolutePath: 'C:\\x\\a.txt' } }, { name: 'grep_search', args: { Query: 'foo' } }, { name: 'custom_tool', args: {} }] },
    { step_index: 5, type: 'GENERIC', created_at: '2025-01-01T00:00:12Z', content: 'ok' },
    { step_index: 6, type: 'PLANNER_RESPONSE', created_at: '2025-01-01T00:00:13Z', content: 'reply two' }
  ], {
    gens: [
      genRow({ steps: [2], model: 'Model A', input: 500, cache: 1500, output: 100, ttft: 2, stream: 5 }),
      genRow({ steps: [4, 6], model: 'Model B', input: 100, cache: 900, output: 50, ttft: 1, stream: 1 })
    ],
    dbSteps: [[1, 0, 1], [2, 1, 8], [3, 10, 10], [4, 11, 12], [5, 12, 14], [6, 13, 20]]
  });
  const s = parseSession(root, 'turnmeta');
  assert.equal(s.id, 'turnmeta');
  assert.equal(s.turns.length, 2);
  const [a, b] = s.turns;
  assert.deepEqual([a.index, a.prompt, a.stepIndexStart, a.stepIndexEnd, a.status], [0, 'turn one', 1, 2, 'complete']);
  assert.deepEqual(a.tokens, { input: 500, output: 100, cacheRead: 1500 });
  assert.equal(a.durationMs, 8000);
  assert.equal(a.completedAtIso, '2025-01-01T00:00:08.000Z');
  assert.deepEqual([b.index, b.prompt, b.stepIndexStart, b.stepIndexEnd, b.status], [1, 'turn two', 3, 6, 'complete']);
  assert.deepEqual(b.tokens, { input: 100, output: 50, cacheRead: 900 });
  assert.equal(b.durationMs, 10000);
  assert.deepEqual(b.toolCalls, [
    { name: 'run_command', summary: 'ls' }, { name: 'view_file', summary: 'a.txt' },
    { name: 'grep_search', summary: 'foo' }, { name: 'custom_tool', summary: 'custom_tool' }
  ]);
  assert.deepEqual(s.totals, { input: 600, output: 150, cacheRead: 2400, total: 3150 });
  assert.equal(s.model, 'Model B');
  assert.equal(s.latestTps, 50);
});

test('a retried request does not fail a running turn, and a trailing error stays visible', t => {
  const steps = [{ step_index: 0, type: 'USER_INPUT', content: 'Read files', created_at: '2026-11-16T00:00:00Z' }, { step_index: 1, type: 'ERROR_MESSAGE', content: 'stream interrupted' }];
  const { root, logs } = fixture(t, 'retry', steps);
  const append = (...more) => appendFileSync(join(logs, 'transcript.jsonl'), more.map(s => JSON.stringify(s)).join('\n') + '\n');
  assert.equal(parseSession(root, 'retry').turns[0].status, 'error');
  append({ step_index: 2, type: 'PLANNER_RESPONSE', content: 'Reading next file', tool_calls: [{ name: 'read_file', args: { Path: 'fixture.md' } }] }, { step_index: 3, type: 'GENERIC', content: 'file result' });
  assert.equal(parseSession(root, 'retry').turns[0].status, 'running');
  append({ step_index: 4, type: 'PLANNER_RESPONSE', content: 'Intermediate update' });
  assert.equal(parseSession(root, 'retry').turns[0].status, 'complete');
  assert.deepEqual(parseSession(root, 'retry').turns[0].toolCalls, [{ name: 'read_file', summary: 'fixture.md' }]);
});

test('session token totals use SQLite generations, including unnamed input-only and cache-only ones', t => {
  const lines = [
    { step_index: 0, type: 'USER_INPUT', content: 'prompt' },
    { step_index: 1, type: 'PLANNER_RESPONSE', content: 'reply', input_tokens: 2, cache_read_tokens: 1, output_tokens: 3 }
  ];
  const { root } = fixture(t, 'totals', lines, {
    gens: [
      genRow({ steps: [1], model: 'Model A', input: 100, cache: 1000, output: 300 }),
      genRow({ input: 50 }),
      genRow({ cache: 100 })
    ]
  });
  const s = parseSession(root, 'totals');
  assert.deepEqual(s.totals, { input: 150, output: 300, cacheRead: 1100, total: 1550 });
  assert.deepEqual(s.turns[0].tokens, { input: 100, output: 300, cacheRead: 1000 });
  // Generations without usage fall back to the transcript's own counts.
  const fb = fixture(t, 'totals-fb', lines, { gens: [genRow({ steps: [1] })] });
  const f = parseSession(fb.root, 'totals-fb');
  assert.deepEqual(f.totals, { input: 2, output: 3, cacheRead: 1, total: 6 });
  assert.deepEqual(f.turns[0].tokens, { input: 2, output: 3, cacheRead: 1 });
});

test('latestTps ignores trailing zero-output aborted requests', t => {
  const { root } = fixture(t, 'zero-tps', [
    { step_index: 0, type: 'USER_INPUT', content: 'hi' },
    { step_index: 1, type: 'PLANNER_RESPONSE', content: 'ok' }
  ], {
    gens: [
      genRow({ steps: [1], model: 'Model A', input: 100, output: 200, ttft: 1, stream: 2 }),
      genRow({ steps: [1], model: 'Model A', input: 100, output: 0, ttft: 2, stream: 1 })
    ]
  });
  assert.equal(parseSession(root, 'zero-tps').latestTps, 100);
  const none = fixture(t, 'no-tps', [{ step_index: 0, type: 'USER_INPUT', content: 'hi' }]);
  assert.equal(parseSession(none.root, 'no-tps').latestTps, null);
});

test('Issue #389: completed blocking notify_user turns are complete, non-blocking stays running', t => {
  const status = (id, steps) => parseSession(fixture(t, id, steps).root, id).turns.at(-1).status;
  assert.equal(status('notify-done', [
    { step_index: 0, type: 'USER_INPUT', content: 'Review my plan' },
    { step_index: 1, type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'notify_user', args: { BlockedOnUser: true, Message: 'Please review.' } }] },
    { step_index: 2, type: 'GENERIC', content: 'Created At: 2026-06-01T10:00:00Z\nCompleted At: 2026-06-01T10:00:01Z\nDelivered' }
  ]), 'complete');
  assert.equal(status('notify-prefixed', [
    { step_index: 0, type: 'USER_INPUT', content: 'Status?' },
    { step_index: 1, type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'default_api:notify_user', args: { Message: 'All done.' } }] },
    { step_index: 2, type: 'GENERIC', content: 'Delivered' }
  ]), 'complete');
  assert.equal(status('notify-nonblocking', [
    { step_index: 0, type: 'USER_INPUT', content: 'Keep working' },
    { step_index: 1, type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'notify_user', args: { BlockedOnUser: false, Message: 'Checkpoint reached.' } }] },
    { step_index: 2, type: 'GENERIC', content: 'Delivered' }
  ]), 'running');
});

test('provider usage replaces the inflated local estimate from the same generation', t => {
  const lines = [{ step_index: 0, type: 'USER_INPUT', content: 'p' }, { step_index: 1, type: 'PLANNER_RESPONSE', content: 'r' }];
  const { root } = fixture(t, 'ctx', lines, { gens: [genRow({ steps: [1], model: 'Model A', input: 148366, cache: 100000, output: 10, used: 312886, max: 256000 })] });
  assert.deepEqual(parseSession(root, 'ctx').context, { usedTokens: 248366, maxTokens: 256000, usedPercent: 97, estimated: false });
  // Without provider usage the client estimate is used and flagged as such.
  const est = fixture(t, 'ctx-est', lines, { gens: [genRow({ steps: [1], model: 'Model A', used: 64000, max: 256000 })] });
  assert.deepEqual(parseSession(est.root, 'ctx-est').context, { usedTokens: 64000, maxTokens: 256000, usedPercent: 25, estimated: true });
});

test('inconsistent or missing capacity stays unknown instead of a fabricated percentage', t => {
  const lines = [{ step_index: 0, type: 'USER_INPUT', content: 'p' }, { step_index: 1, type: 'PLANNER_RESPONSE', content: 'r' }];
  const ctx = (id, gen, extra = lines) => parseSession(fixture(t, id, extra, { gens: [gen] }).root, id).context;
  assert.deepEqual(ctx('est', genRow({ steps: [1], used: 312886, max: 256000 })), { usedTokens: 312886, maxTokens: null, usedPercent: null, estimated: true });
  assert.deepEqual(ctx('mismatch', genRow({ steps: [1], input: 300000, used: 312886, max: 256000 })), { usedTokens: 300000, maxTokens: null, usedPercent: null, estimated: false });
  assert.deepEqual(ctx('nomax', genRow({ steps: [1], input: 100 })), { usedTokens: 100, maxTokens: null, usedPercent: null, estimated: false });
  // Capacity inherited from a single earlier generation of the same model.
  const inherited = fixture(t, 'inherit', lines, { gens: [genRow({ steps: [1], model: 'Model A', input: 10, used: 10, max: 1000 }), genRow({ steps: [1], model: 'Model A', input: 500 })] });
  assert.deepEqual(parseSession(inherited.root, 'inherit').context, { usedTokens: 500, maxTokens: 1000, usedPercent: 50, estimated: false });
  // No database at all: transcript tokens only, never a percentage; nothing at all: null.
  const tr = fixture(t, 'tr', [{ step_index: 0, type: 'USER_INPUT', content: 'p' }, { step_index: 1, type: 'PLANNER_RESPONSE', content: 'r', input_tokens: 800, cache_read_tokens: 200, output_tokens: 5 }]);
  assert.deepEqual(parseSession(tr.root, 'tr').context, { usedTokens: 1000, maxTokens: null, usedPercent: null, estimated: true });
  assert.equal(parseSession(fixture(t, 'empty', [{ step_index: 0, type: 'USER_INPUT', content: 'p' }]).root, 'empty').context, null);
});

test('invalid ids and missing conversations', t => {
  const { root } = fixture(t, 'ok', [{ step_index: 0, type: 'USER_INPUT', content: 'p' }]);
  for (const bad of ['../ok', '', '-x', 'a/b', 'x'.repeat(129), null]) {
    assert.equal(parseSession(root, bad), null);
    assert.equal(sessionStamp(root, bad), '');
  }
  assert.equal(parseSession(root, 'missing'), null);
  assert.equal(sessionStamp(root, 'missing'), '');
});

test('large transcript stays bounded', t => {
  const id = 'big';
  const { root, logs } = fixture(t, id, []);
  const file = join(logs, 'transcript.jsonl');
  const fd = openSync(file, 'w');
  const filler = 'x'.repeat(300);
  let lastPrompt = '';
  let batch = [];
  const flush = () => { writeSync(fd, batch.join('')); batch = []; };
  for (let i = 0; i < 60000; i++) {
    if (i % 2 === 0) { lastPrompt = `prompt-${i}`; batch.push(JSON.stringify({ step_index: i, type: 'USER_INPUT', content: `${lastPrompt} ${filler}` }) + '\n'); }
    else batch.push(JSON.stringify({ step_index: i, type: 'PLANNER_RESPONSE', content: `reply ${filler}` }) + '\n');
    if (batch.length === 1000) flush();
  }
  flush(); closeSync(fd);
  const start = performance.now();
  const s = parseSession(root, id);
  const elapsed = performance.now() - start;
  assert.ok(elapsed < 2000, `took ${elapsed}ms`);
  assert.equal(s.turns.at(-1).prompt, `${lastPrompt} ${filler}`);
  assert.ok(s.turns.length < 30000, 'only the tail is parsed');
  assert.ok(s.turns.every(turn => turn.prompt.startsWith('prompt-')), 'no partial head turn');
});

test('stamp changes when transcript grows', t => {
  const { root, logs } = fixture(t, 'stamp', [{ step_index: 0, type: 'USER_INPUT', content: 'p' }]);
  const before = sessionStamp(root, 'stamp');
  assert.notEqual(before, '');
  assert.equal(sessionStamp(root, 'stamp'), before);
  appendFileSync(join(logs, 'transcript.jsonl'), JSON.stringify({ step_index: 1, type: 'PLANNER_RESPONSE', content: 'more' }) + '\n');
  const after = sessionStamp(root, 'stamp');
  assert.notEqual(after, before);
  const db = new DatabaseSync(join(root, 'conversations', 'stamp.db'));
  db.close();
  const withDb = sessionStamp(root, 'stamp');
  assert.notEqual(withDb, after);
  const future = new Date(Date.now() + 60000);
  utimesSync(join(root, 'conversations', 'stamp.db'), future, future);
  assert.notEqual(sessionStamp(root, 'stamp'), withDb);
});

test('partial flag: false for a full read, true when only the tail is parsed', t => {
  const small = fixture(t, 'small-full', [{ step_index: 0, type: 'USER_INPUT', content: 'p' }]);
  assert.equal(parseSession(small.root, 'small-full').partial, false);
  const { root, logs } = fixture(t, 'big-partial', []);
  const fd = openSync(join(logs, 'transcript.jsonl'), 'w');
  const filler = 'x'.repeat(300);
  let batch = [];
  for (let i = 0; i < 40000; i++) {
    batch.push(JSON.stringify({ step_index: i, type: i % 2 ? 'PLANNER_RESPONSE' : 'USER_INPUT', content: `p${i} ${filler}` }) + '\n');
    if (batch.length === 1000) { writeSync(fd, batch.join('')); batch = []; }
  }
  writeSync(fd, batch.join('')); closeSync(fd);
  assert.equal(parseSession(root, 'big-partial').partial, true);
});

test('readExternalSessionIds extracts from external_worker_run calls, results, and step outputs while ignoring external_list_workers and plain text', t => {
  const stepOutDir = (root, cid, idx) => join(root, 'brain', cid, '.system_generated', 'steps', String(idx));
  const { root } = fixture(t, 'conv-main', [
    { step_index: 0, type: 'USER_INPUT', content: 'Remember ext_999999999999 from chat text' },
    {
      step_index: 1,
      type: 'PLANNER_RESPONSE',
      content: 'Listing workers ext_888888888888',
      tool_calls: [{ name: 'agy-lite_external:external_list_workers', args: {} }],
    },
    {
      step_index: 2,
      type: 'GENERIC',
      content: JSON.stringify({ ok: true, recentWorkers: [{ sessionId: 'ext_777777777777' }] }),
    },
    {
      step_index: 3,
      type: 'PLANNER_RESPONSE',
      content: '',
      tool_calls: [
        { name: 'agy-lite_external:external_worker_run', args: { prompt: 'do x' } },
        { name: 'call_mcp_tool', args: { ServerName: 'agy-lite_external', ToolName: 'external_worker_run', Arguments: { sessionId: 'ext_aaaa1111bbbb', waitOnly: true } } },
      ],
    },
    {
      step_index: 4,
      type: 'GENERIC',
      content: JSON.stringify({ ok: true, sessionId: 'ext_cccc2222dddd', status: 'completed' }),
    },
    {
      step_index: 5,
      type: 'GENERIC',
      content: 'ok',
    },
    {
      step_index: 6,
      type: 'PLANNER_RESPONSE',
      content: '',
      tool_calls: [{ name: 'call_mcp_tool', args: { ToolName: 'external_worker_run', Arguments: {} } }],
    },
    {
      step_index: 7,
      type: 'GENERIC',
      content: 'Result too large, saved to: C:\\tmp\\steps\\7\\output.txt',
    },
  ]);

  mkdirSync(stepOutDir(root, 'conv-main', 7), { recursive: true });
  writeFileSync(
    join(stepOutDir(root, 'conv-main', 7), 'output.txt'),
    `${JSON.stringify({ ok: true, sessionId: 'ext_eeee3333ffff', text: 'A'.repeat(1024) })}`,
  );

  // Also test subagent conversation + >65 cap
  const sub = fixture(t, 'sub-1', [
    {
      step_index: 0,
      type: 'PLANNER_RESPONSE',
      content: '',
      tool_calls: [{ name: 'external_worker_run', args: { sessionId: 'ext_1234567890ab', waitOnly: true } }],
    },
  ]);
  const merged = new Set([
    ...readExternalSessionIds(root, 'conv-main'),
    ...readExternalSessionIds(sub.root, ['sub-1', '../invalid', 'sub-1']),
  ]);
  assert.deepEqual([...merged].sort(), [
    'ext_1234567890ab',
    'ext_aaaa1111bbbb',
    'ext_cccc2222dddd',
    'ext_eeee3333ffff',
  ]);
  assert.equal(merged.has('ext_999999999999'), false);
  assert.equal(merged.has('ext_888888888888'), false);
  assert.equal(merged.has('ext_777777777777'), false);

  // Caps at 65 conversation IDs
  const ids = Array.from({ length: 70 }, (_, idx) => `c${idx}`);
  const lastDir = join(root, 'brain', 'c69', '.system_generated', 'logs');
  mkdirSync(lastDir, { recursive: true });
  writeFileSync(join(lastDir, 'transcript.jsonl'), JSON.stringify({
    step_index: 0,
    type: 'PLANNER_RESPONSE',
    content: '',
    tool_calls: [{ name: 'external_worker_run', args: { sessionId: 'ext_ffffffffffff' } }],
  }) + '\n');
  assert.equal(readExternalSessionIds(root, ids).has('ext_ffffffffffff'), false);
});

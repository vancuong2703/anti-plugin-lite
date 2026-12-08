import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportMarkdown, buildExportFilename, wrapCodeFence, closeUnbalancedFences } from '../lib/export-md.mjs';

const lines = steps => `${steps.map(s => JSON.stringify(s)).join('\n')}\n`;

function setup(id, compact, full) {
  const root = mkdtempSync(join(tmpdir(), 'agy-export-'));
  const logs = join(root, 'brain', id, '.system_generated', 'logs');
  mkdirSync(logs, { recursive: true });
  if (compact) writeFileSync(join(logs, 'transcript.jsonl'), lines(compact));
  if (full) writeFileSync(join(logs, 'transcript_full.jsonl'), lines(full));
  return root;
}

const NOW = new Date(2026, 11, 8, 9, 5, 7);

test('exports turns with prompt, answer, tools and hydrates a truncated step', () => {
  const id = 'conv-1';
  const compact = [
    { step_index: 0, type: 'USER_INPUT', content: '<USER_REQUEST>Hello there</USER_REQUEST>' },
    { step_index: 1, type: 'PLANNER_RESPONSE', content: '', tool_calls: [{ name: 'run_command', args: { CommandLine: 'ls -la' } }] },
    { step_index: 2, type: 'GENERIC', content: 'ok' },
    { step_index: 3, type: 'PLANNER_RESPONSE', content: 'Short...', truncated_fields: ['content'] },
    { step_index: 4, type: 'USER_INPUT', content: 'Second' },
    { step_index: 5, type: 'PLANNER_RESPONSE', content: 'Code:\n```js\nconst a = 1;\n' }
  ];
  const full = [{ step_index: 3, type: 'PLANNER_RESPONSE', content: 'The full final answer' }];
  const root = setup(id, compact, full);
  try {
    const r = exportMarkdown(root, id, { title: 'My Chat', now: NOW });
    assert.equal(r.turnCount, 2);
    assert.equal(r.filename, 'My-Chat-20261208-090507.md');
    assert.match(r.markdown, /^# My Chat\n/);
    assert.match(r.markdown, /## Lượt 1/);
    assert.match(r.markdown, /## Lượt 2/);
    assert.match(r.markdown, /### Bạn\n\nHello there/);
    assert.match(r.markdown, /### Trợ lý/);
    assert.match(r.markdown, /#### Công cụ\n\n- `run_command`: `ls -la`/);
    assert.match(r.markdown, /The full final answer/);
    assert.doesNotMatch(r.markdown, /Short\.\.\./);
    assert.match(r.markdown, /agy-powertools/);
    // Unclosed fence in turn 2 gets closed.
    assert.ok(r.markdown.trimEnd().endsWith('```'));
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('fences containing backticks stay balanced', () => {
  assert.equal(wrapCodeFence('a ``` b', 'js'), '````js\na ``` b\n````');
  assert.equal(closeUnbalancedFences('x\n```\ncode'), 'x\n```\ncode\n```');
  assert.equal(closeUnbalancedFences('x\n```\ncode\n```'), 'x\n```\ncode\n```');
});

test('filename strips forbidden Windows characters', () => {
  const name = buildExportFilename('a<b>c:d"e/f\\g|h?i*j', 'id1', NOW);
  assert.match(name, /^[^<>:"/\\|?*]+-20261208-090507\.md$/);
  assert.equal(buildExportFilename('', 'id1', NOW), 'id1-20261208-090507.md');
  assert.equal(buildExportFilename('con', 'x', NOW), 'chat-con-20261208-090507.md');
});

test('no transcript throws EMPTY_CONVERSATION', () => {
  const root = setup('empty-1', null, null);
  try {
    assert.throws(() => exportMarkdown(root, 'empty-1', { now: NOW }), { code: 'EMPTY_CONVERSATION' });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('invalid id throws INVALID_PARAMS', () => {
  assert.throws(() => exportMarkdown(tmpdir(), '../x'), { code: 'INVALID_PARAMS' });
});

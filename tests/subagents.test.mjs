import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { shortModel, summarizeSubagents } from '../lib/subagents.mjs';

test('shortModel', () => {
  assert.equal(shortModel('Gemini 4 Carbon (High)'), '4 Carbon');
  assert.equal(shortModel('claude-sonnet-5-5'), 'Sonnet 5.5');
  assert.equal(shortModel('Claude Sonnet 5.5 (Thinking)'), 'Sonnet 5.5');
  assert.equal(shortModel(''), '');
});

test('summarizeSubagents drops ids without data', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-sub-'));
  try {
    assert.deepEqual(summarizeSubagents(dir, ['abc', 'def']), { items: {} });
    assert.deepEqual(summarizeSubagents(dir, ['../bad']), { items: {} });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('summarizeSubagents includes updatedAtMs from turns and transcript/db mtime', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agy-sub-ts-'));
  try {
    const logs = join(dir, 'brain', 'sub-1', '.system_generated', 'logs');
    mkdirSync(logs, { recursive: true });
    const tPath = join(logs, 'transcript.jsonl');
    writeFileSync(tPath, [
      JSON.stringify({ step_index: 0, type: 'USER_INPUT', content: 'hi', created_at: '2026-01-01T00:00:00Z' }),
      JSON.stringify({
        step_index: 1,
        type: 'PLANNER_RESPONSE',
        content: '',
        tool_calls: [{ name: 'run_command', args: { CommandLine: 'ls' } }],
      }),
      JSON.stringify({ step_index: 2, type: 'GENERIC', content: 'Completed At: 2026-06-01T12:00:00.000Z' }),
    ].join('\n') + '\n');
    const older = new Date('2026-05-01T00:00:00Z');
    utimesSync(tPath, older, older);

    const res1 = summarizeSubagents(dir, ['sub-1']);
    assert.equal(res1.items['sub-1'].updatedAtMs, Date.parse('2026-06-01T12:00:00.000Z'));

    const newer = new Date('2026-07-01T00:00:00Z');
    utimesSync(tPath, newer, newer);
    const res2 = summarizeSubagents(dir, ['sub-1']);
    assert.ok(res2.items['sub-1'].updatedAtMs >= newer.getTime() - 1000);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

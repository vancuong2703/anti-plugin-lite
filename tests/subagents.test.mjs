import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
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

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  getThinkingMemory,
  setThinkingMemory,
  getAllThinkingMemory,
  clearThinkingMemory,
  getLastExternalMode,
  setLastExternalMode,
} from '../renderer/core/thinking-memory.js';

test('thinking-memory persists per-model tiers & lastExternalMode and rejects invalid values', () => {
  clearThinkingMemory();
  assert.equal(getThinkingMemory('Gemini 4 Neon'), '');
  assert.equal(setThinkingMemory('Gemini 4 Neon', 'xhigh'), true);
  assert.equal(setThinkingMemory('Gemini 4 Carbon', 'high'), true);
  assert.equal(setThinkingMemory('prov_1::qwen4', 'off'), true);
  assert.equal(setThinkingMemory('Gemini 4 Neon', 'invalid-tier'), false);
  assert.equal(setThinkingMemory('', 'high'), false);

  assert.equal(getThinkingMemory('Gemini 4 Neon'), 'xhigh');
  assert.equal(getThinkingMemory('Gemini 4 Carbon'), 'high');
  assert.equal(getThinkingMemory('prov_1::qwen4'), 'off');
  assert.deepEqual(getAllThinkingMemory(), {
    'Gemini 4 Neon': 'xhigh',
    'Gemini 4 Carbon': 'high',
    'prov_1::qwen4': 'off',
  });

  assert.equal(getLastExternalMode(), '');
  assert.equal(setLastExternalMode('orchestrator'), true);
  assert.equal(getLastExternalMode(), 'orchestrator');
  assert.equal(setLastExternalMode('invalid'), false);
  assert.equal(getLastExternalMode(), 'orchestrator');

  clearThinkingMemory();
  assert.equal(getThinkingMemory('Gemini 4 Neon'), '');
  assert.equal(getLastExternalMode(), '');
});

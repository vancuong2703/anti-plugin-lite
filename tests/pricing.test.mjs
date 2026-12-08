import test from 'node:test';
import assert from 'node:assert/strict';
import { modelKey, rateFor, estimateCostUsd } from '../lib/pricing.mjs';

test('modelKey normalizes labels', () => {
  assert.equal(modelKey('Claude Sonnet 5.5 (Thinking)'), 'claude-sonnet-5-5');
  assert.equal(modelKey('Gemini 4 Neon'), 'gemini-4-neon');
  assert.equal(modelKey(null), '');
});

test('rateFor static table', () => {
  assert.deepEqual(rateFor('Gemini 4 Neon'), { input: 3, cache: .15, output: 15 });
  assert.deepEqual(rateFor('gemini-4-carbon', new Date('2026-11-30T12:00:00Z')), { input: 2, cache: .1, output: 10 });
  assert.deepEqual(rateFor('gemini-4-carbon', new Date('2026-12-08T12:00:00Z')), { input: 4, cache: .2, output: 20 });
  assert.equal(rateFor('mystery-model'), null);
});

test('estimateCostUsd', () => {
  assert.equal(estimateCostUsd({ model: 'mystery', input: 1, output: 1, cacheRead: 1 }), null);
  assert.equal(estimateCostUsd({ model: 'gemini-4-neon', input: 1e6, output: 1e6, cacheRead: 1e6 }), 3 + 15 + .15);
});

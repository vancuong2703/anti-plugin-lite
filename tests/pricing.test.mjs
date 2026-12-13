import test from 'node:test';
import assert from 'node:assert/strict';
import { modelKey, resolvePricingKey, modelQuotaGroup, rateFor, estimateCostUsd, defaultPricingTable, sanitizePricingOverrides } from '../lib/pricing.mjs';

test('modelKey normalizes labels', () => {
  assert.equal(modelKey('Claude Sonnet 5.5 (Thinking)'), 'claude-sonnet-5-5');
  assert.equal(modelKey('Gemini 4 Neon'), 'gemini-4-neon');
  assert.equal(modelKey('Orchestrator (Neon)'), 'orchestrator-neon');
  assert.equal(modelKey('Orchestrator (Carbon)'), 'orchestrator-carbon');
  assert.equal(modelKey(null), '');
});

test('rateFor static table, aliases, and overrides', () => {
  assert.deepEqual(rateFor('Gemini 4 Neon'), { input: 3, cache: .15, output: 15 });
  assert.deepEqual(rateFor('Orchestrator (Neon)'), { input: 3, cache: .15, output: 15 });
  assert.deepEqual(rateFor('gemini-4-carbon', new Date('2026-11-30T12:00:00Z')), { input: 2, cache: .1, output: 10 });
  assert.deepEqual(rateFor('gemini-4-carbon', new Date('2026-12-08T12:00:00Z')), { input: 4, cache: .2, output: 20 });
  assert.deepEqual(rateFor('Orchestrator (Carbon)', new Date('2026-12-08T12:00:00Z')), { input: 4, cache: .2, output: 20 });
  assert.deepEqual(rateFor('gemini-3.8-flash-n'), { input: 0.5, cache: 0.05, output: 3 });
  assert.deepEqual(rateFor('Gemini 3.5 Flash Lite'), { input: 0.1, cache: 0.01, output: 0.4 });
  assert.equal(rateFor('mystery-model'), null);
  assert.deepEqual(rateFor('Gemini 4 Neon', new Date(), { 'gemini-4-neon': { input: 6, cache: 0.3, output: 30 } }), { input: 6, cache: 0.3, output: 30 });
  assert.deepEqual(rateFor('mystery-model', new Date(), { 'mystery-model': { input: 1, cache: 0.1, output: 2 } }), { input: 1, cache: 0.1, output: 2 });
});

test('estimateCostUsd, modelQuotaGroup, defaultPricingTable, sanitizePricingOverrides', () => {
  assert.equal(estimateCostUsd({ model: 'mystery', input: 1, output: 1, cacheRead: 1 }), null);
  assert.equal(estimateCostUsd({ model: 'gemini-4-neon', input: 1e6, output: 1e6, cacheRead: 1e6 }), 3 + 15 + .15);
  assert.equal(estimateCostUsd({ model: 'gemini-4-neon', input: 1e6, output: 0, cacheRead: 0 }, new Date(), { 'gemini-4-neon': { input: 5, cache: 0.2, output: 20 } }), 5);
  assert.equal(modelQuotaGroup('Gemini 4 Neon (XHigh)'), 'gemini');
  assert.equal(modelQuotaGroup('Orchestrator (Neon)'), 'gemini');
  assert.equal(modelQuotaGroup('Claude Opus 5.5 (Medium)'), 'claude');
  assert.equal(modelQuotaGroup('GPT-OSS 120B (Medium)'), 'claude');
  assert.equal(modelQuotaGroup('unknown'), 'other');
  const tbl = defaultPricingTable(new Date('2026-12-10T00:00:00Z'));
  assert.ok(tbl.some((r) => r.model === 'gemini-4-neon' && r.group === 'gemini'));
  assert.ok(tbl.some((r) => r.model === 'claude-opus-5-5' && r.group === 'claude'));
  assert.deepEqual(sanitizePricingOverrides({ 'Gemini 4 Neon': { input: 4, cache: 0.2, output: 18 }, bad: { input: -1, cache: 0, output: 0 } }), {
    'gemini-4-neon': { input: 4, cache: 0.2, output: 18 },
  });
});

test('resolvePricingKey and rateFor handle Orchestrator planner vs execution, bare Orchestrator, embedded Claude, and enum 1669', () => {
  const dec10 = new Date('2026-12-10T12:00:00Z');
  assert.equal(resolvePricingKey('Orchestrator (Argon)', { role: 'planner' }), 'gemini-4-argon');
  assert.equal(resolvePricingKey('Orchestrator (Argon)', { role: 'execution' }), 'gemini-4-hydrogen');
  assert.equal(resolvePricingKey('Orchestrator (Neon)', { role: 'planner' }), 'gemini-4-neon');
  assert.equal(resolvePricingKey('Orchestrator (Neon)', { role: 'execution' }), 'gemini-4-hydrogen');
  assert.equal(resolvePricingKey('Orchestrator', { role: 'planner' }), 'gemini-4-carbon');
  assert.equal(resolvePricingKey('Orchestrator', { role: 'execution' }), 'gemini-4-hydrogen');
  assert.equal(resolvePricingKey('Orchestrator (Claude Opus 5.5)'), 'claude-opus-5-5');
  assert.equal(resolvePricingKey('Gemini Flash', { modelEnum: 1669 }), 'gemini-4-hydrogen');

  assert.deepEqual(rateFor('Orchestrator (Argon)', dec10, null, { role: 'planner' }), { input: 4, cache: 0.2, output: 20 });
  assert.deepEqual(rateFor('Orchestrator (Argon)', dec10, null, { role: 'execution' }), { input: 1.5, cache: 0.075, output: 7.5 });
  assert.deepEqual(rateFor('Orchestrator (Claude Opus 5.5)', dec10), { input: 4, cache: 0.2, output: 20 });
  assert.deepEqual(rateFor('Gemini Flash', dec10, null, { modelEnum: 1669 }), { input: 1.5, cache: 0.075, output: 7.5 });

  const execCost = estimateCostUsd({ model: 'Orchestrator (Argon)', role: 'execution', input: 1e6, cacheRead: 0, output: 1e6 }, dec10);
  assert.equal(execCost, 1.5 + 7.5);
  const planCost = estimateCostUsd({ model: 'Orchestrator (Argon)', role: 'planner', input: 1e6, cacheRead: 0, output: 1e6 }, dec10);
  assert.equal(planCost, 4 + 20);
});

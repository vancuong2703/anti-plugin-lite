import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectBrand,
  inferContextWindow,
  formatContextWindow,
  parseContextWindowInput,
  inferThinkingProfile,
  sanitizeModelMeta,
  EXTERNAL_THINKING_LEVELS,
  normalizeServiceTier,
  validateCustomHeadersInput,
  sanitizeCustomHeaders,
  formatCustomHeaders,
} from '../lib/model-meta.mjs';

test('detectBrand identifies all major AI model families accurately', () => {
  assert.equal(detectBrand('qwen4'), 'qwen');
  assert.equal(detectBrand('qwen3-coder-32b'), 'qwen');
  assert.equal(detectBrand('deepseek-r1'), 'deepseek');
  assert.equal(detectBrand('gpt-5-mini'), 'openai');
  assert.equal(detectBrand('o3-mini'), 'openai');
  assert.equal(detectBrand('grok-4'), 'grok');
  assert.equal(detectBrand('claude-sonnet-4-5'), 'claude');
  assert.equal(detectBrand('gemini-2.5-pro'), 'gemini');
  assert.equal(detectBrand('llama-3.3-70b'), 'meta');
  assert.equal(detectBrand('mistral-large'), 'mistral');
  assert.equal(detectBrand('kimi-k2'), 'moonshot');
  assert.equal(detectBrand('glm-4.5'), 'zhipu');
  assert.equal(detectBrand('local-model', 'Ollama (Local)', 'openai'), 'ollama');
  assert.equal(detectBrand('custom-x', 'OpenRouter', 'openai'), 'openrouter');
  assert.equal(detectBrand('mystery-model', 'My Server', 'openai'), 'custom');
});

test('inferContextWindow, formatContextWindow, and parseContextWindowInput', () => {
  assert.equal(inferContextWindow('qwen4'), 524_288);
  assert.equal(inferContextWindow('qwen-4-35b'), 524_288);
  assert.equal(inferContextWindow('qwen3-256k'), 262_144);
  assert.equal(inferContextWindow('qwen3-coder'), 131_072);
  assert.equal(inferContextWindow('deepseek-r1'), 131_072);
  assert.equal(inferContextWindow('claude-opus-4-6'), 200_000);
  assert.equal(inferContextWindow('gemini-2.5-flash'), 1_048_576);
  assert.equal(inferContextWindow('gpt-5'), 1_047_576);
  assert.equal(inferContextWindow('grok-4'), 256_000);
  assert.equal(inferContextWindow('unknown-model'), 0);

  assert.equal(formatContextWindow(131_072), '128K');
  assert.equal(formatContextWindow(262_144), '256K');
  assert.equal(formatContextWindow(524_288), '512K');
  assert.equal(formatContextWindow(1_048_576), '1M');
  assert.equal(formatContextWindow(200_000), '200K');
  assert.equal(formatContextWindow(0), '');

  assert.equal(parseContextWindowInput('128K'), 131_072);
  assert.equal(parseContextWindowInput('512K'), 524_288);
  assert.equal(parseContextWindowInput('1M'), 1_048_576);
  assert.equal(parseContextWindowInput('200000'), 200_000);
  assert.equal(parseContextWindowInput('bad'), 0);
});

test('inferThinkingProfile and sanitizeModelMeta', () => {
  assert.deepEqual(inferThinkingProfile('qwen4', 'openai'), { style: 'qwen', stops: ['off', 'low', 'medium', 'high'] });
  assert.deepEqual(inferThinkingProfile('gpt-5', 'openai'), { style: 'openai', stops: ['off', 'low', 'medium', 'high'] });
  assert.deepEqual(inferThinkingProfile('qwen4', 'openai', { thinkingPreset: '2-step' }), { style: 'qwen', stops: ['off', 'high'] });
  assert.deepEqual(inferThinkingProfile('qwen4', 'openai', { thinkingPreset: 'none' }), { style: 'none', stops: [] });
  assert.deepEqual(inferThinkingProfile('claude-sonnet-4-5', 'anthropic'), { style: 'anthropic', stops: ['off', 'low', 'medium', 'high'] });
  assert.deepEqual(inferThinkingProfile('gemini-2.5-pro', 'gemini'), { style: 'gemini', stops: ['off', 'low', 'medium', 'high'] });

  const clean = sanitizeModelMeta({
    qwen4: { brand: 'qwen', contextWindow: '128K', thinkingPreset: '4-step', thinkingStyle: 'qwen' },
    empty: { brand: 'auto', contextWindow: '' },
    bad: 'nope',
  });
  assert.deepEqual(clean, {
    qwen4: { brand: 'qwen', contextWindow: 131_072, thinkingPreset: '4-step', thinkingStyle: 'qwen' },
  });
});

test('gpt-6* / gpt-5.6-* context windows, xhigh thinking profile, serviceTier & customHeaders helpers', () => {
  assert.ok(EXTERNAL_THINKING_LEVELS.includes('xhigh'));
  assert.equal(inferContextWindow('gpt-6.1-sol'), 500_000);
  assert.equal(inferContextWindow('gpt-6.2-sol'), 500_000);
  assert.equal(inferContextWindow('gpt-6.1-terra'), 500_000);
  assert.equal(inferContextWindow('gpt-6.3-astra'), 272_000);
  assert.equal(inferContextWindow('gpt-6.2-astra'), 272_000);
  assert.equal(inferContextWindow('gpt-6-astra'), 272_000);
  assert.equal(inferContextWindow('gpt-5.6-sol'), 272_000);
  assert.equal(inferContextWindow('codex-auto-review'), 475_000);
  assert.equal(inferContextWindow('gpt-5'), 1_047_576);

  assert.deepEqual(inferThinkingProfile('gpt-6.3-astra', 'openai-responses'), {
    style: 'openai',
    stops: ['off', 'low', 'medium', 'high', 'xhigh'],
  });
  assert.deepEqual(inferThinkingProfile('gpt-5', 'openai', { thinkingPreset: '5-step' }), {
    style: 'openai',
    stops: ['off', 'low', 'medium', 'high', 'xhigh'],
  });

  assert.equal(normalizeServiceTier('ULTRAFAST'), 'ultrafast');
  assert.equal(normalizeServiceTier('priority'), 'priority');
  assert.equal(normalizeServiceTier('unknown-tier'), '');

  const parsedLines = validateCustomHeadersInput(
    'X-OpenAI-Actor-Authorization: cockpit-tools\nx-cockpit-instance-id = ".codex"\n# comment\n',
  );
  assert.equal(parsedLines.ok, true);
  assert.deepEqual(parsedLines.headers, {
    'x-openai-actor-authorization': 'cockpit-tools',
    'x-cockpit-instance-id': '.codex',
  });

  const parsedToml = validateCustomHeadersInput(
    'http_headers = { x-openai-actor-authorization = "cockpit-tools", x-cockpit-service-tier = "client" }',
  );
  assert.equal(parsedToml.ok, true);
  assert.deepEqual(parsedToml.headers, {
    'x-openai-actor-authorization': 'cockpit-tools',
    'x-cockpit-service-tier': 'client',
  });

  assert.equal(validateCustomHeadersInput('authorization: Bearer evil').ok, false);
  assert.equal(validateCustomHeadersInput('host: evil.com').ok, false);
  assert.equal(validateCustomHeadersInput({ 'x-ok': 'good\r\ninjected' }).ok, false);
  assert.equal(validateCustomHeadersInput('malformed-line-no-sep').ok, false);

  assert.deepEqual(
    sanitizeCustomHeaders({ Authorization: 'Bearer nope', 'X-Custom-A': '1', Host: 'bad' }),
    { 'x-custom-a': '1' },
  );
  assert.equal(
    formatCustomHeaders({ 'x-b': '2', 'x-a': '1' }),
    'x-a: 1\nx-b: 2',
  );
});

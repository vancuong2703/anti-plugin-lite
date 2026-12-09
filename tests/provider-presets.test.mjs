import test from 'node:test';
import assert from 'node:assert/strict';
import { TRUSTED_PROVIDER_ORIGINS, isTrustedProviderOrigin } from '../lib/provider-presets.mjs';
import { PROVIDER_PRESETS } from '../lib/ai-provider.mjs';

test('every official https preset origin is in the trusted list; local http presets are not', () => {
  for (const p of PROVIDER_PRESETS) {
    if (!p.baseUrl) continue;
    const u = new URL(p.baseUrl);
    if (u.protocol === 'https:') assert.ok(TRUSTED_PROVIDER_ORIGINS.includes(u.origin), `${p.id} ${u.origin}`);
    else assert.equal(isTrustedProviderOrigin(p.baseUrl), false, `${p.id} is http: always ask`);
  }
  assert.ok(Object.isFrozen(TRUSTED_PROVIDER_ORIGINS));
  for (const o of TRUSTED_PROVIDER_ORIGINS) assert.match(o, /^https:\/\/[a-z0-9.-]+$/);
});

test('trusted origins match exactly, with or without a path', () => {
  assert.equal(isTrustedProviderOrigin('https://api.deepseek.com'), true);
  assert.equal(isTrustedProviderOrigin('https://api.deepseek.com/v1'), true);
  assert.equal(isTrustedProviderOrigin('https://api.openai.com/v1'), true);
  assert.equal(isTrustedProviderOrigin('https://API.OpenAI.com/v1'), true, 'host case does not matter');
  assert.equal(isTrustedProviderOrigin('https://api.openai.com:443/v1'), true, 'default port is the same origin');
  assert.equal(isTrustedProviderOrigin('https://openrouter.ai/api/v1'), true);
  assert.equal(isTrustedProviderOrigin('https://generativelanguage.googleapis.com/v1beta'), true);
});

test('lookalikes, http, ports, subdomains and userinfo are never trusted', () => {
  const bad = [
    'http://api.openai.com/v1',
    'http://api.deepseek.com',
    'https://api.openai.com:8443/v1',
    'https://api.openai.com:80',
    'https://evil.api.openai.com/v1',
    'https://openai.com/v1',
    'https://api.openai.com.evil.example/v1',
    'https://api.openai.com./v1',
    'https://user@api.openai.com/v1',
    'https://user:pw@api.openai.com/v1',
    'https://api.openai.com@evil.example/v1',
    'https://evil.example/https://api.openai.com',
    'https://xn--pi-7ld.openai.com/v1',
    'https://аpi.openai.com/v1',
    'wss://api.openai.com',
    'https://127.0.0.1:11434/v1',
    'http://127.0.0.1:11434/v1',
    'api.openai.com',
    '',
    null,
    undefined,
    42,
    { href: 'https://api.openai.com' },
  ];
  for (const u of bad) assert.equal(isTrustedProviderOrigin(u), false, String(u));
});

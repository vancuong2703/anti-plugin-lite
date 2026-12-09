import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AI_PROTOCOLS,
  PROVIDER_PRESETS,
  isLoopbackHost,
  validateAiEndpoint,
  sanitizeErrorText,
  listModels,
  testConnection,
  chatCompletion,
} from '../lib/ai-provider.mjs';
import {
  parseModelRef,
  formatModelRef,
  maskApiKey,
  createAiProvidersStore,
} from '../lib/ai-providers-store.mjs';

function jsonRes(body, status = 200, headers = {}) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[k.toLowerCase()] ?? headers[k] ?? '' },
    text: async () => text,
    body: { cancel: async () => {} },
  };
}

test('validateAiEndpoint enforces URL safety and loopback vs remote API key rules', () => {
  assert.deepEqual(AI_PROTOCOLS, ['openai', 'openai-responses', 'anthropic', 'gemini']);
  assert.ok(PROVIDER_PRESETS.some((p) => p.id === 'openrouter' && p.protocol === 'openai'));
  assert.ok(isLoopbackHost('localhost'));
  assert.ok(isLoopbackHost('127.0.0.1'));
  assert.ok(isLoopbackHost('::1'));
  assert.equal(isLoopbackHost('127.999.0.1'), false);

  const localOk = validateAiEndpoint({ protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1/', apiKey: '' });
  assert.equal(localOk.ok, true);
  assert.equal(localOk.baseUrl, 'http://127.0.0.1:11434/v1');
  assert.equal(localOk.isLoopback, true);

  assert.equal(validateAiEndpoint({ protocol: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: '' }).code, 'api-key-required');
  assert.equal(validateAiEndpoint({ protocol: 'openai', baseUrl: 'https://user:pass@api.openai.com/v1', apiKey: 'sk-1' }).code, 'credentials-in-url-disallowed');
  assert.equal(validateAiEndpoint({ protocol: 'openai', baseUrl: 'https://api.openai.com/v1?x=1', apiKey: 'sk-1' }).code, 'query-disallowed');
  assert.equal(validateAiEndpoint({ protocol: 'unknown', apiKey: 'sk-1' }).code, 'invalid-provider');
});

test('sanitizeErrorText redacts API keys and redirect strips auth across origins', async () => {
  assert.equal(sanitizeErrorText('Auth failed for sk-secret-1234', 'sk-secret-1234'), 'Auth failed for [REDACTED]');

  const seenHeaders = [];
  let calls = 0;
  const fetcher = async (url, opts) => {
    calls++;
    seenHeaders.push({ url, headers: opts.headers });
    if (calls === 1) return jsonRes('', 302, { location: 'https://other.example.com/v1/models' });
    return jsonRes({ data: [{ id: 'm1' }] });
  };
  const r = await listModels({ protocol: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-secret-1234' }, { fetcher });
  assert.equal(r.ok, true);
  assert.equal(seenHeaders[0].headers.authorization, 'Bearer sk-secret-1234');
  assert.equal(seenHeaders[1].headers.authorization, undefined);

  // HTTPS -> HTTP downgrade rejected
  const downgrade = await listModels(
    { protocol: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-123456' },
    { fetcher: async () => jsonRes('', 302, { location: 'http://api.example.com/v1/models' }) },
  );
  assert.equal(downgrade.ok, false);
});

test('listModels and testConnection work across all 4 protocols + fallback probe', async () => {
  const openai = await listModels(
    { protocol: 'openai', apiKey: 'sk-test-1234' },
    { fetcher: async () => jsonRes({ data: [{ id: 'gpt-4.1' }, { id: 'gpt-4o' }] }) },
  );
  assert.deepEqual(openai, { ok: true, models: ['gpt-4.1', 'gpt-4o'] });

  const anthropic = await listModels(
    { protocol: 'anthropic', apiKey: 'sk-ant-1234' },
    {
      fetcher: async (_u, opts) => {
        assert.equal(opts.headers['x-api-key'], 'sk-ant-1234');
        assert.equal(opts.headers['anthropic-version'], '2023-06-01');
        return jsonRes({ data: [{ id: 'claude-sonnet-4-5' }] });
      },
    },
  );
  assert.deepEqual(anthropic, { ok: true, models: ['claude-sonnet-4-5'] });

  const gemini = await listModels(
    { protocol: 'gemini', apiKey: 'AIza-1234' },
    {
      fetcher: async (_u, opts) => {
        assert.equal(opts.headers['x-goog-api-key'], 'AIza-1234');
        return jsonRes({
          models: [
            { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
            { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
          ],
        });
      },
    },
  );
  assert.deepEqual(gemini, { ok: true, models: ['gemini-2.5-flash'] });

  // Fallback probe when /models returns 404
  let n = 0;
  const fallback = await testConnection(
    { protocol: 'openai', baseUrl: 'https://proxy.example.com/v1', apiKey: 'sk-12345678' },
    {
      model: 'custom-1',
      fetcher: async () => (++n === 1 ? jsonRes('not found', 404) : jsonRes({ choices: [{ message: { content: 'pong' } }] })),
    },
  );
  assert.equal(fallback.ok, true);
  assert.deepEqual(fallback.models, ['custom-1']);
});

test('chatCompletion encodes tools and parses responses for all 4 protocols', async () => {
  const tools = [{ name: 'read_file', description: 'Read file', parameters: { type: 'object', properties: { path: { type: 'string' } } } }];
  const messages = [
    { role: 'user', content: 'Read a.txt' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'tc1', name: 'read_file', arguments: { path: 'a.txt' } }] },
    { role: 'tool', toolCallId: 'tc1', toolName: 'read_file', content: 'hello' },
  ];

  // OpenAI Chat
  const oa = await chatCompletion(
    { protocol: 'openai', apiKey: 'sk-1234' },
    {
      model: 'gpt-4.1',
      messages,
      systemPrompt: 'sys',
      tools,
      fetcher: async (url, opts) => {
        assert.ok(url.endsWith('/chat/completions'));
        const body = JSON.parse(opts.body);
        assert.equal(body.messages[0].role, 'system');
        assert.equal(body.tools[0].function.name, 'read_file');
        return jsonRes({
          choices: [{ message: { content: 'Done', reasoning_content: 'think', tool_calls: [{ id: 'c2', function: { name: 'read_file', arguments: '{"path":"b.txt"}' } }] }, finish_reason: 'tool_calls' }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
        });
      },
    },
  );
  assert.equal(oa.text, 'Done');
  assert.equal(oa.reasoning, 'think');
  assert.deepEqual(oa.toolCalls, [{ id: 'c2', name: 'read_file', arguments: { path: 'b.txt' } }]);
  assert.deepEqual(oa.usage, { input: 10, output: 5, total: 15 });

  // OpenAI Responses
  const or = await chatCompletion(
    { protocol: 'openai-responses', apiKey: 'sk-1234' },
    {
      model: 'gpt-5',
      messages,
      systemPrompt: 'sys',
      tools,
      fetcher: async (url, opts) => {
        assert.ok(url.endsWith('/responses'));
        const body = JSON.parse(opts.body);
        assert.equal(body.instructions, 'sys');
        return jsonRes({
          output: [
            { type: 'reasoning', summary: [{ text: 'plan' }] },
            { type: 'message', content: [{ text: 'Hi' }] },
            { type: 'function_call', call_id: 'fc1', name: 'read_file', arguments: '{"path":"c.txt"}' },
          ],
          usage: { input_tokens: 8, output_tokens: 4, total_tokens: 12 },
        });
      },
    },
  );
  assert.equal(or.text, 'Hi');
  assert.equal(or.reasoning, 'plan');
  assert.deepEqual(or.toolCalls, [{ id: 'fc1', name: 'read_file', arguments: { path: 'c.txt' } }]);

  // Anthropic
  const an = await chatCompletion(
    { protocol: 'anthropic', apiKey: 'sk-ant-1234' },
    {
      model: 'claude-sonnet-4-5',
      messages,
      systemPrompt: 'sys',
      tools,
      fetcher: async (url, opts) => {
        assert.ok(url.endsWith('/messages'));
        const body = JSON.parse(opts.body);
        assert.equal(body.system, 'sys');
        assert.equal(body.tools[0].input_schema.type, 'object');
        return jsonRes({
          content: [
            { type: 'thinking', thinking: 'hmm' },
            { type: 'text', text: 'Answer' },
            { type: 'tool_use', id: 'tu1', name: 'read_file', input: { path: 'd.txt' } },
          ],
          usage: { input_tokens: 12, output_tokens: 6 },
          stop_reason: 'tool_use',
        });
      },
    },
  );
  assert.equal(an.text, 'Answer');
  assert.equal(an.reasoning, 'hmm');
  assert.deepEqual(an.toolCalls, [{ id: 'tu1', name: 'read_file', arguments: { path: 'd.txt' } }]);
  assert.deepEqual(an.usage, { input: 12, output: 6, total: 18 });

  // Gemini
  const gm = await chatCompletion(
    { protocol: 'gemini', apiKey: 'AIza-1234' },
    {
      model: 'gemini-2.5-flash',
      messages,
      systemPrompt: 'sys',
      tools,
      fetcher: async (url, opts) => {
        assert.ok(url.includes('/models/gemini-2.5-flash:generateContent'));
        const body = JSON.parse(opts.body);
        assert.equal(body.systemInstruction.parts[0].text, 'sys');
        assert.equal(body.tools[0].functionDeclarations[0].name, 'read_file');
        return jsonRes({
          candidates: [{ content: { parts: [{ thought: true, text: 'ponder' }, { text: 'OK' }, { functionCall: { name: 'read_file', args: { path: 'e.txt' } } }] }, finishReason: 'STOP' }],
          usageMetadata: { promptTokenCount: 20, candidatesTokenCount: 10, totalTokenCount: 30 },
        });
      },
    },
  );
  assert.equal(gm.text, 'OK');
  assert.equal(gm.reasoning, 'ponder');
  assert.deepEqual(gm.toolCalls, [{ id: 'call_0', name: 'read_file', arguments: { path: 'e.txt' } }]);
  assert.deepEqual(gm.usage, { input: 20, output: 10, total: 30 });
});

// Fake DPAPI: reversible, but the ciphertext never contains the plaintext.
function fakeCrypto() {
  const calls = { protect: 0, unprotect: 0 };
  const enc = (p) => Buffer.from(`ENC:${Buffer.from(p, 'utf8').toString('hex')}`).toString('base64');
  const dec = (c) => {
    const s = Buffer.from(c, 'base64').toString('utf8');
    return s.startsWith('ENC:') ? Buffer.from(s.slice(4), 'hex').toString('utf8') : '';
  };
  return {
    calls,
    protect: async (list) => { calls.protect++; return list.map(enc); },
    unprotect: async (list) => { calls.unprotect++; return list.map(dec); },
  };
}

test('createAiProvidersStore masks keys in list(), preserves key on edit, and persists atomically', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-prov-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  assert.deepEqual(parseModelRef('p1::gpt-4o'), { providerId: 'p1', model: 'gpt-4o' });
  assert.equal(formatModelRef('p1', 'gpt-4o'), 'p1::gpt-4o');
  assert.equal(maskApiKey('sk-1234567890abcd'), '••••abcd');
  assert.equal(maskApiKey('sk-12345'), '••••');

  const crypto = fakeCrypto();
  const store = createAiProvidersStore(dir, { crypto });
  const created = await store.upsert({
    name: 'OpenRouter',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: 'sk-or-v1-secret9999',
    models: 'anthropic/claude-sonnet-4, deepseek/deepseek-chat',
  });
  assert.equal(created.ok, true);
  assert.equal(created.provider.apiKey, undefined);
  assert.equal(created.provider.hasApiKey, true);
  assert.equal(created.provider.apiKeyPreview, '••••9999');
  assert.deepEqual(created.provider.models, ['anthropic/claude-sonnet-4', 'deepseek/deepseek-chat']);

  // Edit without passing apiKey keeps existing secret
  const updated = await store.upsert({
    id: created.provider.id,
    name: 'OpenRouter Pro',
    protocol: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    apiKey: '',
    models: ['anthropic/claude-sonnet-4'],
  });
  assert.equal(updated.ok, true);
  assert.equal((await store.getRaw(created.provider.id)).apiKey, 'sk-or-v1-secret9999');

  // resolveTarget returns raw provider
  const resolved = await store.resolveTarget(`${created.provider.id}::anthropic/claude-sonnet-4`);
  assert.equal(resolved.ok, true);
  assert.equal(resolved.provider.apiKey, 'sk-or-v1-secret9999');

  // Remove
  assert.deepEqual(await store.remove(created.provider.id), { ok: true, removed: true });
  assert.deepEqual(store.list(), []);
  assert.deepEqual(fs.readdirSync(dir).filter((f) => f.endsWith('.tmp')), []);
});

test('API keys are encrypted at rest, decrypted once, and plaintext files are migrated (I2)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-prov-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'ai-providers.json');

  // An old plaintext file.
  fs.writeFileSync(file, JSON.stringify({ version: 1, providers: [
    { id: 'p1', name: 'Old', protocol: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-plain-old-key-1234', models: [] },
    { id: 'p2', name: 'Local', protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', models: [] },
  ] }));
  const crypto = fakeCrypto();
  const store = createAiProvidersStore(dir, { crypto });
  assert.equal(store.list()[0].apiKeyPreview, '••••1234');
  assert.equal((await store.getRaw('p1')).apiKey, 'sk-plain-old-key-1234');
  let disk = fs.readFileSync(file, 'utf8');
  assert.ok(!disk.includes('sk-plain-old-key-1234'), 'migrated file has no plaintext key');
  assert.ok(!fs.readFileSync(`${file}.bak`, 'utf8').includes('sk-plain-old-key-1234'), 'backup has no plaintext key');
  const rec = JSON.parse(disk).providers.find((p) => p.id === 'p1');
  assert.equal(rec.enc, 'dpapi');
  assert.equal(rec.keyHint, '1234');
  assert.equal(JSON.parse(disk).providers.find((p) => p.id === 'p2').enc, undefined);

  // New keys are stored encrypted.
  const r = await store.upsert({ name: 'New', protocol: 'anthropic', apiKey: 'sk-ant-brand-new-5678' });
  assert.equal(r.ok, true);
  disk = fs.readFileSync(file, 'utf8');
  assert.ok(!disk.includes('sk-ant-brand-new-5678'));

  // A fresh process decrypts once and then uses the in-memory cache.
  const crypto2 = fakeCrypto();
  const store2 = createAiProvidersStore(dir, { crypto: crypto2 });
  assert.equal((await store2.getRaw('p1')).apiKey, 'sk-plain-old-key-1234');
  assert.equal((await store2.getRaw('p1')).apiKey, 'sk-plain-old-key-1234');
  assert.equal((await store2.getRaw(r.provider.id)).apiKey, 'sk-ant-brand-new-5678');
  assert.equal(crypto2.calls.protect, 0);
  assert.equal(crypto2.calls.unprotect, 2);
  assert.equal(store2.list().find((p) => p.id === r.provider.id).apiKeyPreview, '••••5678');

  // Undecryptable ciphertext reads as "no key" and is not retried on every call.
  const broken = { calls: { unprotect: 0 }, protect: async (l) => l.map(() => 'QUJD'), unprotect: async (l) => { broken.calls.unprotect++; return l.map(() => ''); } };
  const store3 = createAiProvidersStore(dir, { crypto: broken });
  assert.equal((await store3.getRaw('p1')).apiKey, '');
  await store3.getRaw('p1');
  assert.equal(broken.calls.unprotect, 1);

  // Encryption failure refuses to save instead of writing plaintext.
  const failing = createAiProvidersStore(dir, { crypto: { protect: async () => { throw new Error('x'); }, unprotect: async (l) => l } });
  const f = await failing.upsert({ name: 'F', protocol: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-should-not-land' });
  assert.equal(f.code, 'key-encrypt-failed');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('sk-should-not-land'));
});

test('a corrupt providers file is kept aside, not overwritten (M3)', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-prov-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'ai-providers.json'), '{broken');
  const store = createAiProvidersStore(dir, { crypto: null });
  assert.deepEqual(store.list(), []);
  assert.equal(fs.readdirSync(dir).filter((f) => f.startsWith('ai-providers.json.corrupt-')).length, 1);
});

test('I3: remote endpoints must be https and public; loopback http stays allowed', async () => {
  const { isBlockedAddress, isLoopbackAddress } = await import('../lib/ai-provider.mjs');
  const v = (baseUrl) => validateAiEndpoint({ protocol: 'openai', baseUrl, apiKey: 'k' });
  assert.equal(v('http://api.openai.com/v1').code, 'insecure-http');
  for (const u of ['https://192.168.1.1/cgi-bin', 'https://10.0.0.8/v1', 'https://172.20.0.1/v1', 'https://169.254.169.254/latest',
    'https://[fd00::1]/v1', 'https://[fe80::1]/v1', 'https://0.0.0.0/v1', 'https://[::ffff:127.0.0.1]/v1',
    'https://foo.localhost/v1', 'https://100.64.0.1/v1']) {
    assert.equal(v(u).code, 'blocked-address', u);
  }
  assert.equal(v('http://127.0.0.1:11434/v1').ok, true);
  assert.equal(v('http://localhost:1234/v1').ok, true);
  assert.equal(v('http://[::1]:1234/v1').ok, true);
  assert.equal(v('https://api.example.com/v1').ok, true);
  assert.equal(v('https://8.8.8.8/v1').ok, true);
  assert.equal(v('https://2130706433/v1').isLoopback, true, 'numeric form normalizes to 127.0.0.1');
  assert.equal(isBlockedAddress('::ffff:10.0.0.1'), true);
  assert.equal(isBlockedAddress('2606:4700::1111'), false);
  assert.equal(isBlockedAddress('not-an-ip'), true);
  assert.equal(isLoopbackAddress('127.0.0.5'), true);
  assert.equal(isLoopbackAddress('::1'), true);
  assert.equal(isLoopbackAddress('10.0.0.1'), false);
});

test('I3: guarded lookup rejects private answers and keeps the checked address', async () => {
  const { createGuardedLookup } = await import('../lib/ai-provider.mjs');
  const fake = (answers) => (_h, _o, cb) => cb(null, answers);
  const run = (lk, opts) => new Promise((resolve) => lk('x.example', opts, (err, a, f) => resolve({ err, a, f })));
  let r = await run(createGuardedLookup({ lookup: fake([{ address: '93.184.216.34', family: 4 }]) }), {});
  assert.equal(r.err, null);
  assert.equal(r.a, '93.184.216.34');
  assert.equal(r.f, 4);
  r = await run(createGuardedLookup({ lookup: fake([{ address: '93.184.216.34', family: 4 }]) }), { all: true });
  assert.deepEqual(r.a, [{ address: '93.184.216.34', family: 4 }]);
  for (const bad of ['10.0.0.5', '169.254.169.254', '127.0.0.1', 'fd12::1', '::ffff:192.168.0.1']) {
    r = await run(createGuardedLookup({ lookup: fake([{ address: bad, family: bad.includes(':') ? 6 : 4 }]) }), {});
    assert.equal(r.err?.code, 'EBLOCKED', bad);
  }
  r = await run(createGuardedLookup({ lookup: fake([{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }]) }), {});
  assert.equal(r.err?.code, 'EBLOCKED', 'one private answer poisons the set');
  r = await run(createGuardedLookup({ lookup: fake([{ address: '93.184.216.34', family: 4 }]), loopbackOnly: true }), {});
  assert.equal(r.err?.code, 'EBLOCKED');
  r = await run(createGuardedLookup({ lookup: fake([{ address: '::1', family: 6 }]), loopbackOnly: true }), {});
  assert.equal(r.a, '::1');
});

test('I3/M2: pinned fetch talks to loopback, caps response size, and refuses unsafe targets before connecting', async (t) => {
  const http = await import('node:http');
  const { createPinnedFetch } = await import('../lib/ai-provider.mjs');
  const server = http.createServer((req, res) => {
    if (req.url === '/big') { res.writeHead(200); res.end('x'.repeat(5000)); return; }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => { res.writeHead(201, { 'x-test': 'yes' }); res.end(JSON.stringify({ method: req.method, body, auth: req.headers.authorization })); });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const port = server.address().port;
  const f = createPinnedFetch({ maxBytes: 1000 });
  const res = await f(`http://127.0.0.1:${port}/v1/x`, { method: 'POST', headers: { authorization: 'Bearer k' }, body: 'hi' });
  assert.equal(res.status, 201);
  assert.equal(res.ok, true);
  assert.equal(res.headers.get('X-Test'), 'yes');
  assert.deepEqual(JSON.parse(await res.text()), { method: 'POST', body: 'hi', auth: 'Bearer k' });
  const big = await f(`http://localhost:${port}/big`);
  await assert.rejects(big.text(), /vượt quá/);

  let lookups = 0;
  const g = createPinnedFetch({ lookup: (_h, _o, cb) => { lookups++; cb(null, [{ address: '10.0.0.5', family: 4 }]); } });
  await assert.rejects(g('https://internal.example.test/v1/models'), (e) => e.code === 'EBLOCKED');
  assert.equal(lookups, 1);
  await assert.rejects(g('http://api.example.com/v1'), /https/);
  await assert.rejects(g('https://169.254.169.254/latest'), /bị chặn/);
  assert.equal(lookups, 1, 'IP literals and http never reach DNS/connect');
  const ac = new AbortController();
  ac.abort(new Error('stop-now'));
  await assert.rejects(f(`http://127.0.0.1:${port}/v1/x`, { signal: ac.signal }), /stop-now/);
});

test('I3: error bodies are short and HTML is never echoed; remote cannot redirect to loopback', async () => {
  const html = await listModels({ protocol: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-12345678' },
    { fetcher: async () => jsonRes('<html><title>Router admin</title>secret</html>', 500) });
  assert.equal(html.error, 'HTTP 500');
  const long = await listModels({ protocol: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-12345678' },
    { fetcher: async () => jsonRes({ error: { message: 'e'.repeat(1000) } }, 400) });
  assert.ok(long.error.length <= 220);
  const redir = await listModels({ protocol: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-12345678' },
    { fetcher: async () => jsonRes('', 302, { location: 'http://127.0.0.1:8080/admin' }) });
  assert.equal(redir.ok, false);
  const redir2 = await listModels({ protocol: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-12345678' },
    { fetcher: async () => jsonRes('', 302, { location: 'https://localhost:8443/admin' }) });
  assert.equal(redir2.ok, false);
});

test('N-m4: IPv4-compatible, IPv4-translated and 6to4 IPv6 forms are blocked', async () => {
  const { isBlockedAddress } = await import('../lib/ai-provider.mjs');
  for (const a of ['::7f00:1', '::a9fe:a9fe', '::ffff:0:a00:1', '2002:c0a8:101::1']) assert.equal(isBlockedAddress(a), true, a);
  for (const a of ['2606:4700::1111', '::ffff:8.8.8.8', '2001:4860:4860::8888']) assert.equal(isBlockedAddress(a), false, a);
  assert.equal(validateAiEndpoint({ protocol: 'openai', baseUrl: 'https://[::a9fe:a9fe]/v1', apiKey: 'k' }).code, 'blocked-address');
});

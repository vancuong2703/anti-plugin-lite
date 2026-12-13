import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  AI_PROTOCOLS,
  PROVIDER_PRESETS,
  MAX_STREAM_BYTES,
  isLoopbackHost,
  validateAiEndpoint,
  sanitizeErrorText,
  listModels,
  testConnection,
  chatCompletion,
  readOpenAiSse,
  readResponsesSse,
} from '../lib/ai-provider.mjs';
import {
  parseModelRef,
  formatModelRef,
  maskApiKey,
  createAiProvidersStore,
} from '../lib/ai-providers-store.mjs';

for (const protocol of AI_PROTOCOLS) {
  test(`${protocol}: toolChoice none preserves tools and disables tool calling`, async () => {
    const tools = [{ name: 'read_file', description: 'Read a file', parameters: { type: 'object' } }];
    for (const options of [{ tools, toolChoice: 'none' }, { tools }, { tools: [], toolChoice: 'none' }]) {
      await chatCompletion({ protocol, apiKey: 'sk-test' }, {
        model: 'm', stream: false, ...options,
        fetcher: async (_url, req) => {
          const body = JSON.parse(req.body);
          if (options.tools.length && options.toolChoice === 'none') {
            assert.equal(body.tools.length, 1);
            if (protocol === 'gemini') {
              assert.deepEqual(body.toolConfig, { functionCallingConfig: { mode: 'NONE' } });
            } else {
              assert.deepEqual(body.tool_choice, protocol === 'anthropic' ? { type: 'none' } : 'none');
            }
          } else {
            assert.equal(body.tool_choice, undefined);
            assert.equal(body.toolConfig, undefined);
          }
          return jsonRes({});
        },
      });
    }
  });

  test(`${protocol}: unsupported tool choice drops both tools and choice on schema fallback`, async () => {
    for (const status of [400, 422]) {
      for (const detail of ['Unknown parameter: ' + (protocol === 'gemini' ? 'toolConfig' : 'tool_choice'), 'Additional properties are not permitted']) {
        const bodies = [];
        const tools = [{ name: 'read_file', parameters: { type: 'object' } }];
        await chatCompletion({ protocol, apiKey: 'sk-test' }, {
          model: 'm', messages: [{ role: 'user', content: 'summarize' }],
          tools, toolChoice: 'none', promptCacheKey: 'stable-cache', stream: false, autoRetry: false,
          fetcher: async (_url, req) => {
            bodies.push(JSON.parse(req.body));
            return bodies.length === 1 ? jsonRes({ error: { message: detail } }, status) : jsonRes({});
          },
        });
        assert.equal(bodies.length, 2);
        assert.equal(bodies[0].tools.length, 1);
        assert.equal(bodies[1].tools, undefined);
        assert.equal(bodies[1].tool_choice, undefined);
        assert.equal(bodies[1].toolConfig, undefined);
        if (protocol === 'openai' || protocol === 'openai-responses') {
          assert.equal(bodies[1].prompt_cache_key, 'stable-cache');
        }
        assert.equal(tools.length, 1, 'fallback must not mutate caller tools');
      }
    }
  });
}

test('anthropic: promptCacheKey enables ephemeral caching on system, last tool and penultimate message', async () => {
  const ephemeral = { type: 'ephemeral' };
  const tools = [
    { name: 'first', parameters: { type: 'object' } },
    { name: 'last', parameters: { type: 'object' } },
  ];
  const histories = [
    [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'second' }, { role: 'user', content: 'latest' }],
    [{ role: 'assistant', content: 'reading', toolCalls: [{ id: 'c1', name: 'first', arguments: {} }] }, { role: 'tool', toolCallId: 'c1', content: 'result' }],
    [{ role: 'tool', toolCallId: 'c1', content: 'one' }, { role: 'tool', toolCallId: 'c2', content: 'two' }, { role: 'assistant', content: 'latest' }],
    [{ role: 'user', content: 'only message' }],
    [],
  ];
  for (const messages of histories) {
    const original = structuredClone({ messages, tools });
    for (const promptCacheKey of ['', 'stable-cache']) {
      await chatCompletion({ protocol: 'anthropic', apiKey: 'sk-test' }, {
        model: 'm', messages, systemPrompt: 'sys', tools, promptCacheKey,
        fetcher: async (_url, req) => {
          const body = JSON.parse(req.body);
          if (!promptCacheKey) {
            assert.equal(body.system, 'sys');
            assert.equal(JSON.stringify(body).includes('cache_control'), false);
          } else {
            assert.deepEqual(body.system, [{ type: 'text', text: 'sys', cache_control: ephemeral }]);
            assert.equal(body.tools[0].cache_control, undefined);
            assert.deepEqual(body.tools[1].cache_control, ephemeral);
            if (body.messages.length >= 2) {
              const previous = body.messages.at(-2);
              assert.deepEqual(previous.content.at(-1).cache_control, ephemeral);
              for (const block of previous.content.slice(0, -1)) assert.equal(block.cache_control, undefined);
              if (messages.length === 3 && messages[0].role === 'user') {
                assert.equal(body.messages[0].content, 'first');
                assert.equal(previous.content[0].text, 'second');
              }
            }
            assert.equal(JSON.stringify(body.messages.at(-1) ?? {}).includes('cache_control'), false);
          }
          return jsonRes({});
        },
      });
      assert.deepEqual({ messages, tools }, original, 'cache markers must not mutate caller inputs');
    }
  }
});

test('anthropic: cache_control schema fallback rebuilds a plain body while preserving tools and tool choice', async () => {
  for (const status of [400, 422]) {
    for (const detail of ['Unknown field: cache_control', 'Additional properties are not permitted']) {
      const bodies = [];
      await chatCompletion({ protocol: 'anthropic', apiKey: 'sk-test' }, {
        model: 'm', systemPrompt: 'sys', promptCacheKey: 'stable-cache', autoRetry: false,
        messages: [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'second' }],
        tools: [{ name: 'read_file', parameters: { type: 'object' } }],
        // An explicit cache error must not disable tool choice first.
        toolChoice: detail.includes('cache_control') ? 'none' : '',
        fetcher: async (_url, req) => {
          bodies.push(JSON.parse(req.body));
          return bodies.length === 1 ? jsonRes({ error: { message: detail } }, status) : jsonRes({});
        },
      });
      assert.equal(bodies.length, 2);
      assert.ok(JSON.stringify(bodies[0]).includes('cache_control'));
      assert.equal(JSON.stringify(bodies[1]).includes('cache_control'), false);
      assert.equal(bodies[1].system, 'sys');
      assert.equal(bodies[1].messages[0].content, 'first');
      assert.equal(bodies[1].tools.length, 1);
      assert.deepEqual(bodies[1].tool_choice, bodies[0].tool_choice);
    }
  }
});

test('anthropic: tool choice and cache control fallbacks compose without losing conversation history', async () => {
  const bodies = [];
  await chatCompletion({ protocol: 'anthropic', apiKey: 'sk-test' }, {
    model: 'm', systemPrompt: 'sys', promptCacheKey: 'stable-cache', toolChoice: 'none', autoRetry: false,
    messages: [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'second' }],
    tools: [{ name: 'read_file', parameters: { type: 'object' } }],
    fetcher: async (_url, req) => {
      bodies.push(JSON.parse(req.body));
      return bodies.length <= 2
        ? jsonRes({ error: { message: `Unknown field: ${bodies.length === 1 ? 'tool_choice' : 'cache_control'}` } }, 400)
        : jsonRes({});
    },
  });
  assert.equal(bodies.length, 3);
  assert.equal(bodies[1].tools, undefined);
  assert.equal(bodies[1].tool_choice, undefined);
  assert.ok(JSON.stringify(bodies[1]).includes('cache_control'));
  assert.deepEqual(bodies[2].messages, [{ role: 'user', content: 'first' }, { role: 'assistant', content: 'second' }]);
  assert.equal(bodies[2].system, 'sys');
  assert.equal(JSON.stringify(bodies[2]).includes('cache_control'), false);
});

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

test('audit #2: cross-origin POST-preserving redirects never forward the conversation', async () => {
  for (const status of [307, 308]) {
    let calls = 0;
    await assert.rejects(chatCompletion({ protocol: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-secret' }, {
      model: 'm', messages: [{ role: 'user', content: 'private conversation' }], stream: false, autoRetry: false,
      fetcher: async () => { calls++; return jsonRes('', status, { location: 'https://other.example.com/v1/chat/completions' }); },
    }), /POST.*cross-origin/);
    assert.equal(calls, 1);
  }
  // Same-origin 307 must continue to preserve POST and its body.
  const seen = [];
  await chatCompletion({ protocol: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-secret' }, {
    model: 'm', messages: [{ role: 'user', content: 'private' }], stream: false,
    fetcher: async (_url, req) => { seen.push(req); return seen.length === 1 ? jsonRes('', 307, { location: '/v2/chat/completions' }) : jsonRes({ choices: [] }); },
  });
  assert.equal(seen[1].method, 'POST');
  assert.equal(seen[1].body, seen[0].body);
});

test('audit #2: cross-origin POST-to-GET strips session, thread, credentials and custom headers', async () => {
  for (const status of [301, 302, 303]) {
    const seen = [];
    await chatCompletion({ protocol: 'openai', baseUrl: 'https://api.example.com/v1', apiKey: 'sk-secret', customHeaders: { 'x-private': 'secret' } }, {
      model: 'm', messages: [], stream: false, sessionId: 'private-session',
      fetcher: async (_url, req) => { seen.push(req); return seen.length === 1 ? jsonRes('', status, { location: 'https://other.example.com/result' }) : jsonRes({ choices: [] }); },
    });
    assert.equal(seen[0].headers['session-id'], 'private-session');
    assert.equal(seen[1].method, 'GET');
    assert.equal(seen[1].body, undefined);
    for (const key of ['session-id', 'thread-id', 'authorization', 'x-private', 'content-type']) assert.equal(seen[1].headers[key], undefined, key);
  }
});

test('audit #3: Responses SSE rejects EOF without a terminal event, even with partial tools/text', async () => {
  const partial = [
    'data: {"type":"response.output_text.delta","delta":"Xin chào"}\n\n',
    'data: {"type":"response.output_item.added","output_index":0,"item":{"type":"function_call","name":"write_file","arguments":"{}"}}\n\n',
  ];
  for (const chunks of [[], partial, [...partial, 'data: {"type":"response.completed"']]) {
    await assert.rejects(readResponsesSse(sseRes(chunks)), /cắt ngang.*truncated stream/);
  }
  for (const terminal of ['data: [DONE]', 'data: {"type":"response.completed","response":{"status":"completed"}}', 'data: {"type":"response.incomplete"}']) {
    const res = await readResponsesSse(sseRes([...partial, terminal]));
    assert.equal(res.text, 'Xin chào');
  }
});

test('audit #4: response.incomplete forces finishReason and excludes incomplete function calls', async () => {
  const item = { id: 'fc', call_id: 'call', type: 'function_call', name: 'write_file', arguments: '{}', status: 'incomplete' };
  const event = (payload) => `data: ${JSON.stringify(payload)}\n\n`;
  for (const response of [undefined, { output: [item] }, { status: 'completed', output: [item] }]) {
    const res = await readResponsesSse(sseRes([
      event({ type: 'response.output_text.delta', delta: 'Một phần' }),
      event({ type: 'response.output_item.added', output_index: 0, item: { ...item, status: 'in_progress' } }),
      event({ type: 'response.output_item.done', output_index: 0, item }),
      event({ type: 'response.incomplete', response }),
    ]));
    assert.equal(res.finishReason, 'incomplete');
    assert.equal(res.text, 'Một phần');
    assert.deepEqual(res.toolCalls, []);
  }
  const terminalOnly = await readResponsesSse(sseRes([
    event({ type: 'response.output_item.added', output_index: 2, item: { ...item, status: 'in_progress' } }),
    event({ type: 'response.incomplete', response: { output: [item] } }),
  ]));
  assert.equal(terminalOnly.finishReason, 'incomplete');
  assert.deepEqual(terminalOnly.toolCalls, []);
  const res = await chatCompletion({ protocol: 'openai-responses', apiKey: 'sk-test' }, {
    model: 'm', messages: [], stream: false, fetcher: async () => jsonRes({ status: 'incomplete', output: [item] }),
  });
  assert.equal(res.finishReason, 'incomplete');
  assert.deepEqual(res.toolCalls, []);
});

test('audit #10: ambiguous content types detect fragmented SSE prefixes and preserve all initial bytes', async () => {
  for (const protocol of ['openai', 'openai-responses']) {
    const data = protocol === 'openai'
      ? 'data: {"choices":[{"delta":{"content":"Xin chào"}}]}\n\ndata: [DONE]\n\n'
      : 'data: {"type":"response.output_text.delta","delta":"Xin chào"}\n\ndata: {"type":"response.completed"}\n\n';
    for (const headers of [{}, { 'content-type': 'text/plain' }]) {
      for (const prefix of ['', 'event: message\n', ': ping\n', 'id: 123\n', 'retry: 1000\n']) {
        const wire = Buffer.from(prefix + data);
        const chunks = [Buffer.from(' \n'), ...Array.from(wire.subarray(0, 8), (byte) => Buffer.from([byte])), wire.subarray(8)];
        const res = await chatCompletion({ protocol, apiKey: 'sk-test' }, { model: 'm', messages: [], fetcher: async () => sseRes(chunks, 200, headers) });
        assert.equal(res.text, 'Xin chào', `${protocol}: ${prefix}`);
      }
      const json = protocol === 'openai' ? { choices: [{ message: { content: 'Việt' } }] } : { output_text: 'Việt' };
      const bytes = Buffer.from(JSON.stringify(json));
      const res = await chatCompletion({ protocol, apiKey: 'sk-test' }, { model: 'm', messages: [], fetcher: async () => sseRes(Array.from(bytes, (byte) => Buffer.from([byte])), 200, headers) });
      assert.equal(res.text, 'Việt');
      const empty = await chatCompletion({ protocol, apiKey: 'sk-test' }, { model: 'm', messages: [], fetcher: async () => sseRes([' ', '{}'], 200, headers) });
      assert.equal(empty.text, '');
    }
  }
});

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

test('provider error details redact mock credentials before applying the display limit', async () => {
  const apiKey = 'mock-provider-credential-' + 'k'.repeat(24);
  const prefix = 'e'.repeat(188) + ' ';
  const detail = prefix + apiKey + ' needs attention';
  for (const payload of [{ error: { message: detail } }, detail]) {
    const result = await listModels({ protocol: 'openai', apiKey }, {
      fetcher: async () => jsonRes(payload, 401),
    });
    assert.equal(result.status, 401);
    assert.equal(result.error, 'HTTP 401: ' + (prefix + '[REDACTED] needs attention').slice(0, 200).trim());
  }
});

test('N-m4: IPv4-compatible, IPv4-translated and 6to4 IPv6 forms are blocked', async () => {
  const { isBlockedAddress } = await import('../lib/ai-provider.mjs');
  for (const a of ['::7f00:1', '::a9fe:a9fe', '::ffff:0:a00:1', '2002:c0a8:101::1']) assert.equal(isBlockedAddress(a), true, a);
  for (const a of ['2606:4700::1111', '::ffff:8.8.8.8', '2001:4860:4860::8888']) assert.equal(isBlockedAddress(a), false, a);
  assert.equal(validateAiEndpoint({ protocol: 'openai', baseUrl: 'https://[::a9fe:a9fe]/v1', apiKey: 'k' }).code, 'blocked-address');
});

test('chatCompletion sends thinking parameters across all 4 protocols and scales maxTokens', async () => {
  const bodies = [];
  const mkFetch = (reply) => async (_url, opts) => {
    bodies.push(JSON.parse(opts.body));
    return jsonRes(reply);
  };

  // 1. OpenAI-compatible Qwen -> chat_template_kwargs.enable_thinking + reasoning_effort
  await chatCompletion(
    { protocol: 'openai', baseUrl: 'http://127.0.0.1:8000/v1', apiKey: '' },
    { model: 'qwen4', messages: [{ role: 'user', content: 'hi' }], thinkingLevel: 'high', fetcher: mkFetch({ choices: [{ message: { content: 'ok' } }] }) },
  );
  assert.deepEqual(bodies.at(-1).chat_template_kwargs, { enable_thinking: true });
  assert.equal(bodies.at(-1).reasoning_effort, 'high');
  assert.equal(bodies.at(-1).max_tokens, 16384);

  // Qwen off
  await chatCompletion(
    { protocol: 'openai', baseUrl: 'http://127.0.0.1:8000/v1', apiKey: '' },
    { model: 'qwen4', messages: [{ role: 'user', content: 'hi' }], thinkingLevel: 'off', fetcher: mkFetch({ choices: [{ message: { content: 'ok' } }] }) },
  );
  assert.deepEqual(bodies.at(-1).chat_template_kwargs, { enable_thinking: false });
  assert.equal(bodies.at(-1).reasoning_effort, undefined);

  // 2. OpenAI Responses -> reasoning.effort
  await chatCompletion(
    { protocol: 'openai-responses', apiKey: 'sk-1234' },
    { model: 'gpt-5', messages: [{ role: 'user', content: 'hi' }], thinkingLevel: 'medium', fetcher: mkFetch({ output_text: 'ok' }) },
  );
  assert.deepEqual(bodies.at(-1).reasoning, { effort: 'medium' });

  // 3. Anthropic -> thinking.budget_tokens + temperature: 1 + scaled max_tokens
  await chatCompletion(
    { protocol: 'anthropic', apiKey: 'sk-ant-1234' },
    { model: 'claude-sonnet-4-5', messages: [{ role: 'user', content: 'hi' }], thinkingLevel: 'medium', fetcher: mkFetch({ content: [{ type: 'text', text: 'ok' }] }) },
  );
  assert.deepEqual(bodies.at(-1).thinking, { type: 'enabled', budget_tokens: 6144 });
  assert.equal(bodies.at(-1).temperature, 1);
  assert.ok(bodies.at(-1).max_tokens >= 6144 + 4096);

  // 4. Gemini -> generationConfig.thinkingConfig
  await chatCompletion(
    { protocol: 'gemini', apiKey: 'AIza-1234' },
    { model: 'gemini-2.5-pro', messages: [{ role: 'user', content: 'hi' }], thinkingLevel: 'low', fetcher: mkFetch({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }) },
  );
  assert.deepEqual(bodies.at(-1).generationConfig.thinkingConfig, { thinkingBudget: 2048, includeThoughts: true });
});

test('listModels extracts contextWindow modelMeta when provided & providers store persists brand/modelMeta', async () => {
  const res = await listModels(
    { protocol: 'openai', baseUrl: 'http://127.0.0.1:8000/v1', apiKey: '' },
    { fetcher: async () => jsonRes({ data: [{ id: 'qwen4', max_model_len: 131072 }] }) },
  );
  assert.equal(res.ok, true);
  assert.deepEqual(res.models, ['qwen4']);
  assert.deepEqual(res.modelMeta, { qwen4: { contextWindow: 131072 } });

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-prov-meta-'));
  try {
    const store = createAiProvidersStore(dir, { crypto: null });
    const up = await store.upsert({
      name: 'Colab Qwen',
      protocol: 'openai',
      baseUrl: 'http://127.0.0.1:8000/v1',
      models: ['qwen4'],
      brand: 'qwen',
      contextWindow: '512K',
      modelMeta: { qwen4: { contextWindow: '512K', thinkingStyle: 'qwen', thinkingPreset: '4-step' } },
    });
    assert.equal(up.ok, true);
    assert.equal(up.provider.brand, 'qwen');
    assert.equal(up.provider.contextWindow, 524288);
    assert.deepEqual(up.provider.modelMeta, { qwen4: { contextWindow: 524288, thinkingStyle: 'qwen', thinkingPreset: '4-step' } });
    const listed = store.list();
    assert.equal(listed[0].brand, 'qwen');
    assert.equal(listed[0].contextWindow, 524288);
    assert.equal(listed[0].modelMeta.qwen4.contextWindow, 524288);

    const chatRes = await chatCompletion(
      { protocol: 'openai', baseUrl: 'http://127.0.0.1:8000/v1', apiKey: '' },
      {
        model: 'qwen4',
        messages: [{ role: 'user', content: 'hi' }],
        fetcher: async () => jsonRes({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 10, completion_tokens: 50, total_tokens: 60 } }),
      },
    );
    assert.ok(Number.isFinite(chatRes.durationMs) && chatRes.durationMs >= 1);
    assert.ok(Number.isFinite(chatRes.tps) && chatRes.tps > 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('providers store persists enabled toggle without dropping keys and blocks disabled targets', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-prov-en-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const crypto = fakeCrypto();
  const store = createAiProvidersStore(dir, { crypto });
  const created = await store.upsert({
    name: 'Qwen Colab',
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1',
    apiKey: 'sk-keep-me-1234',
    models: ['qwen4'],
  });
  assert.equal(created.ok, true);
  assert.equal(created.provider.enabled, true);

  // Disable provider -> key preserved on disk & reload, resolveTarget fails with provider-disabled
  const off = await store.upsert({
    id: created.provider.id,
    name: 'Qwen Colab',
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1',
    enabled: false,
  });
  assert.equal(off.ok, true);
  assert.equal(off.provider.enabled, false);
  assert.equal(off.provider.hasApiKey, true);

  const reloaded = createAiProvidersStore(dir, { crypto: fakeCrypto() });
  assert.equal(reloaded.list()[0].enabled, false);
  assert.equal((await reloaded.getRaw(created.provider.id)).apiKey, 'sk-keep-me-1234');
  const blocked = await reloaded.resolveTarget(`${created.provider.id}::qwen4`);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.code, 'provider-disabled');

  // Re-enable provider -> resolves cleanly again
  const on = await reloaded.upsert({
    id: created.provider.id,
    name: 'Qwen Colab',
    protocol: 'openai',
    baseUrl: 'https://api.example.com/v1',
    enabled: true,
  });
  assert.equal(on.ok, true);
  assert.equal(on.provider.enabled, true);
  const ok = await reloaded.resolveTarget(`${created.provider.id}::qwen4`);
  assert.equal(ok.ok, true);
  assert.equal(ok.provider.apiKey, 'sk-keep-me-1234');
});

function sseRes(chunks, status = 200, headers = { 'content-type': 'text/event-stream' }) {
  const enc = new TextEncoder();
  let i = 0;
  const body = new ReadableStream({
    pull(controller) {
      if (i >= chunks.length) {
        controller.close();
        return;
      }
      const c = chunks[i++];
      controller.enqueue(typeof c === 'string' ? enc.encode(c) : c);
    },
  });
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: { get: (k) => headers[k.toLowerCase()] ?? headers[k] ?? '' },
    body,
    text: async () => { throw new Error('Should not call text() on SSE response'); },
  };
}

test('OpenAI SSE streaming handles fragmented chunks, reasoning, chunked tool_calls, usage, and onDelta', async () => {
  const deltas = [];
  let seenBody = null;

  // Fragmented across lines, \n\n boundaries, and multi-byte UTF-8 characters.
  const fullSse = [
    ': keepalive ping\n\n',
    'data: {"choices":[{"delta":{"reasoning_content":"Plan "}}]}\n\n',
    'data: {"choices":[{"delta":{"thinking":"step 2"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"Xin "}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"chào"}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"read_file","arguments":""}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"{\\"path\\":"}}]}}]}\n\n',
    'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"src/app.mjs\\"}"}}]}}],"finish_reason":"tool_calls"}\n\n',
    'data: {"choices":[{"index":0,"delta":{},"finish_reason":"tool_calls"}]}\n\n',
    'data: {"choices":[],"usage":{"prompt_tokens":15,"completion_tokens":9,"total_tokens":24}}\n\n',
    'data: [DONE]\n\n',
  ].join('');

  // Slice into irregular fragments including mid-UTF-8 and mid-event splits.
  const rawBytes = new TextEncoder().encode(fullSse);
  const fragments = [];
  for (let off = 0; off < rawBytes.length; off += 17) {
    fragments.push(rawBytes.slice(off, off + 17));
  }

  const res = await chatCompletion(
    { protocol: 'openai', apiKey: 'sk-stream-1234' },
    {
      model: 'gpt-4.1',
      messages: [{ role: 'user', content: 'Hi' }],
      onDelta(d) {
        deltas.push(d);
        if (deltas.length === 1) throw new Error('ui glitch ignored');
      },
      fetcher: async (_url, opts) => {
        seenBody = JSON.parse(opts.body);
        return sseRes(fragments);
      },
    },
  );

  assert.equal(seenBody.stream, true);
  assert.deepEqual(seenBody.stream_options, { include_usage: true });
  assert.equal(res.text, 'Xin chào');
  assert.equal(res.reasoning, 'Plan step 2');
  assert.deepEqual(res.toolCalls, [{ id: 'call_1', name: 'read_file', arguments: { path: 'src/app.mjs' } }]);
  assert.deepEqual(res.usage, { input: 15, output: 9, total: 24 });
  assert.equal(res.finishReason, 'tool_calls');
  assert.ok(deltas.length >= 5);
  assert.equal(deltas.at(-1).text, 'Xin chào');
  assert.equal(deltas.at(-1).reasoning, 'Plan step 2');
  assert.deepEqual(deltas.at(-1).usage, { input: 15, output: 9, total: 24 });
  assert.ok(typeof deltas[0].firstTokenAt === 'number');

  // Also test AsyncIterable body without explicit content-type (peeks first chunk as SSE) & .message fallback.
  async function* asyncChunks() {
    yield 'data: {"choices":[{"message":{"content":"Hi","reasoning":"why"}}]}\n\n';
    yield 'data: [DONE]\n\n';
  }
  const asyncRes = await chatCompletion(
    { protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '' },
    {
      model: 'local',
      messages: [{ role: 'user', content: 'Hi' }],
      fetcher: async () => ({
        ok: true,
        status: 200,
        headers: { get: () => '' },
        body: asyncChunks(),
      }),
    },
  );
  assert.equal(asyncRes.text, 'Hi');
  assert.equal(asyncRes.reasoning, 'why');

  // stream: false disables streaming fields
  let nonStreamBody = null;
  const nonStream = await chatCompletion(
    { protocol: 'openai', apiKey: 'sk-1234' },
    {
      model: 'gpt-4.1',
      messages: [{ role: 'user', content: 'Hi' }],
      stream: false,
      fetcher: async (_u, opts) => {
        nonStreamBody = JSON.parse(opts.body);
        return jsonRes({ choices: [{ message: { content: 'sync' } }] });
      },
    },
  );
  assert.equal(nonStreamBody.stream, undefined);
  assert.equal(nonStreamBody.stream_options, undefined);
  assert.equal(nonStream.text, 'sync');
});

test('OpenAI streaming retries once without stream_options on HTTP 400/422 rejection', async () => {
  const seenBodies = [];
  const res = await chatCompletion(
    { protocol: 'openai', baseUrl: 'https://proxy.example.com/v1', apiKey: 'sk-retry-1234' },
    {
      model: 'custom-model',
      messages: [{ role: 'user', content: 'Hello' }],
      fetcher: async (_url, opts) => {
        const body = JSON.parse(opts.body);
        seenBodies.push(body);
        if (seenBodies.length === 1) {
          return jsonRes({ error: { message: 'Extra inputs are not permitted: stream_options' } }, 400);
        }
        return sseRes([
          'data: {"choices":[{"delta":{"content":"Recovered"}}]}\n\n',
          'data: [DONE]\n\n',
        ]);
      },
    },
  );

  assert.equal(seenBodies.length, 2);
  assert.equal(seenBodies[0].stream, true);
  assert.deepEqual(seenBodies[0].stream_options, { include_usage: true });
  assert.equal(seenBodies[1].stream, true);
  assert.equal(seenBodies[1].stream_options, undefined);
  assert.equal(res.text, 'Recovered');

  // Unrelated 400 should not retry.
  let unrelatedCalls = 0;
  await assert.rejects(
    chatCompletion(
      { protocol: 'openai', apiKey: 'sk-retry-1234' },
      {
        model: 'bad-model',
        messages: [{ role: 'user', content: 'Hello' }],
        fetcher: async () => {
          unrelatedCalls++;
          return jsonRes({ error: { message: 'Model not found' } }, 400);
        },
      },
    ),
    /HTTP 400: Model not found/,
  );
  assert.equal(unrelatedCalls, 1);
});

test('OpenAI streaming falls back gracefully when server returns JSON despite stream: true', async () => {
  const jsonBody = {
    choices: [{ message: { content: 'Non-streamed reply', reasoning_content: 'r1' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 4, completion_tokens: 3, total_tokens: 7 },
  };

  // Explicit application/json with ReadableStream body
  const enc = new TextEncoder();
  const r1 = await chatCompletion(
    { protocol: 'openai', apiKey: 'sk-json-1234' },
    {
      model: 'gpt-4.1',
      messages: [{ role: 'user', content: 'Hi' }],
      stream: true,
      fetcher: async () => ({
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === 'content-type' ? 'application/json' : '') },
        body: new ReadableStream({
          start(c) { c.enqueue(enc.encode(JSON.stringify(jsonBody))); c.close(); },
        }),
        text: async () => JSON.stringify(jsonBody),
      }),
    },
  );
  assert.equal(r1.text, 'Non-streamed reply');
  assert.equal(r1.reasoning, 'r1');
  assert.deepEqual(r1.usage, { input: 4, output: 3, total: 7 });

  // Streamable body without explicit content-type whose first chunk is JSON
  const r2 = await chatCompletion(
    { protocol: 'openai', apiKey: 'sk-json-1234' },
    {
      model: 'gpt-4.1',
      messages: [{ role: 'user', content: 'Hi' }],
      stream: true,
      fetcher: async () => sseRes([JSON.stringify(jsonBody)], 200, { 'content-type': 'text/plain' }),
    },
  );
  assert.equal(r2.text, 'Non-streamed reply');
  assert.equal(r2.finishReason, 'stop');
});

test('OpenAI SSE mid-stream errors redact API key and enforce idle-timeout, byte limit, and abort', async () => {
  assert.equal(MAX_STREAM_BYTES, 16 * 1024 * 1024);

  // 1. Mid-stream error redacts API key
  await assert.rejects(
    chatCompletion(
      { protocol: 'openai', apiKey: 'sk-secret-key-9999' },
      {
        model: 'gpt-4.1',
        messages: [{ role: 'user', content: 'Hi' }],
        fetcher: async () => sseRes([
          'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',
          'data: {"error":{"message":"Upstream failure for key sk-secret-key-9999"}}\n\n',
        ]),
      },
    ),
    (err) => {
      assert.match(err.message, /HTTP 500: Upstream failure for key \[REDACTED\]/);
      assert.ok(!err.message.includes('sk-secret-key-9999'));
      return true;
    },
  );

  // 2. Idle timeout resets on received chunks, then rejects when stalled
  let stalledCancelled = false;
  const resettableBody = {
    [Symbol.asyncIterator]() {
      let step = 0;
      return {
        async next() {
          step++;
          if (step <= 2) {
            await new Promise((r) => setTimeout(r, 20));
            return { value: `data: {"choices":[{"delta":{"content":"${step}"}}]}\n\n`, done: false };
          }
          await new Promise((r) => setTimeout(r, 200));
          return { value: 'data: [DONE]\n\n', done: false };
        },
        async return() { stalledCancelled = true; },
      };
    },
  };
  await assert.rejects(
    readOpenAiSse({ body: resettableBody }, { idleTimeoutMs: 45 }),
    /Stream không có dữ liệu quá 45ms/,
  );
  assert.equal(stalledCancelled, true);

  // 3. Max byte limit rejection
  await assert.rejects(
    readOpenAiSse(
      sseRes(['data: {"choices":[{"delta":{"content":"' + 'a'.repeat(120) + '"}}]}\n\n']),
      { maxBytes: 64 },
    ),
    /Stream vượt quá giới hạn/,
  );

  // 4. Outer AbortController signal cancels active stream cleanly
  const ac = new AbortController();
  const slowBody = new ReadableStream({
    pull() {
      return new Promise(() => {}); // Never resolves unless cancelled
    },
  });
  const pending = readOpenAiSse({ body: slowBody }, { signal: ac.signal, idleTimeoutMs: 5000 });
  setTimeout(() => ac.abort(new Error('user-cancelled')), 15);
  await assert.rejects(pending, /user-cancelled/);
});

test('OpenAI and OpenAI Responses send sticky session-id, thread-id, and prompt_cache_key without non-portable headers', async () => {
  const seen = [];
  await chatCompletion(
    { protocol: 'openai', apiKey: 'sk-1234' },
    {
      model: 'gpt-5',
      messages: [{ role: 'user', content: 'hi' }],
      sessionId: 'ext_abc123456789',
      stream: false,
      fetcher: async (url, opts) => {
        seen.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
        return jsonRes({
          choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
          usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, prompt_tokens_details: { cached_tokens: 80 } },
        });
      },
    },
  );
  assert.equal(seen[0].headers['session-id'], 'ext_abc123456789');
  assert.equal(seen[0].headers['thread-id'], 'ext_abc123456789');
  assert.equal(seen[0].headers.session_id, undefined);
  assert.equal(seen[0].headers.conversation_id, undefined);
  assert.equal(seen[0].headers['x-codex-turn-state'], undefined);
  assert.equal(seen[0].body.prompt_cache_key, 'ext_abc123456789');

  // Long & control-char sessionId is normalized deterministically to <= 64 chars
  const longSid = `ext_${'a'.repeat(90)}\r\n`;
  await chatCompletion(
    { protocol: 'openai-responses', apiKey: 'sk-1234' },
    {
      model: 'gpt-5-codex',
      messages: [{ role: 'user', content: 'hi' }],
      sessionId: longSid,
      fetcher: async (url, opts) => {
        seen.push({ url, headers: opts.headers, body: JSON.parse(opts.body) });
        return jsonRes({
          output: [{ type: 'message', content: [{ text: 'ok' }] }],
          usage: { input_tokens: 200, output_tokens: 20, total_tokens: 220, input_tokens_details: { cached_tokens: 150 } },
        });
      },
    },
  );
  assert.equal(seen[1].headers['session-id'].length, 64);
  assert.match(seen[1].headers['session-id'], /^[0-9a-f]{64}$/);
  assert.equal(seen[1].headers['thread-id'], seen[1].headers['session-id']);
  assert.equal(seen[1].body.prompt_cache_key, seen[1].headers['session-id']);
  assert.equal(seen[1].headers['x-codex-turn-state'], undefined);
});

test('OpenAI and Responses retry seamlessly without prompt_cache_key (and stream_options) on HTTP 400/422', async () => {
  // 1. OpenAI streaming rejects both prompt_cache_key and stream_options sequentially
  const oaBodies = [];
  const oaHeaders = [];
  const r1 = await chatCompletion(
    { protocol: 'openai', apiKey: 'sk-1234' },
    {
      model: 'gemini-compat',
      messages: [{ role: 'user', content: 'hi' }],
      sessionId: 'ext_sess1',
      fetcher: async (_url, opts) => {
        const b = JSON.parse(opts.body);
        oaBodies.push(b);
        oaHeaders.push(opts.headers);
        if (b.prompt_cache_key) {
          return jsonRes({ error: { message: 'Unknown name "prompt_cache_key"' } }, 400);
        }
        if (b.stream_options) {
          return jsonRes({ error: { message: 'Extra inputs are not permitted: stream_options' } }, 422);
        }
        return sseRes([
          'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n',
          'data: [DONE]\n\n',
        ]);
      },
    },
  );
  assert.equal(r1.text, 'ok');
  assert.equal(oaBodies.length, 3);
  assert.equal(oaBodies[0].prompt_cache_key, 'ext_sess1');
  assert.equal(oaBodies[1].prompt_cache_key, undefined);
  assert.deepEqual(oaBodies[1].stream_options, { include_usage: true });
  assert.equal(oaBodies[2].prompt_cache_key, undefined);
  assert.equal(oaBodies[2].stream_options, undefined);
  assert.equal(oaHeaders[2]['session-id'], 'ext_sess1');

  // 2. OpenAI Responses rejects prompt_cache_key and retries cleanly
  const respBodies = [];
  const r2 = await chatCompletion(
    { protocol: 'openai-responses', apiKey: 'sk-1234' },
    {
      model: 'gpt-5',
      messages: [{ role: 'user', content: 'hi' }],
      sessionId: 'ext_sess2',
      fetcher: async (_url, opts) => {
        const b = JSON.parse(opts.body);
        respBodies.push(b);
        if (b.prompt_cache_key) {
          return jsonRes({ error: { message: 'Unrecognized request argument: prompt_cache_key' } }, 400);
        }
        return jsonRes({
          output: [{ type: 'message', content: [{ text: 'done' }] }],
          usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
        });
      },
    },
  );
  assert.equal(r2.text, 'done');
  assert.equal(respBodies.length, 2);
  assert.equal(respBodies[0].prompt_cache_key, 'ext_sess2');
  assert.equal(respBodies[1].prompt_cache_key, undefined);
});

test('chatCompletion parses cacheRead across OpenAI JSON/SSE, Responses, Anthropic, and Gemini while omitting when 0', async () => {
  // OpenAI JSON (prompt_tokens_details.cached_tokens)
  const oa = await chatCompletion(
    { protocol: 'openai', apiKey: 'sk-1234' },
    {
      model: 'gpt-5',
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      fetcher: async () => jsonRes({
        choices: [{ message: { content: 'a' } }],
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, prompt_tokens_details: { cached_tokens: 75 } },
      }),
    },
  );
  assert.deepEqual(oa.usage, { input: 100, output: 10, total: 110, cacheRead: 75 });

  // OpenAI JSON (DeepSeek prompt_cache_hit_tokens)
  const ds = await chatCompletion(
    { protocol: 'openai', apiKey: 'sk-1234' },
    {
      model: 'deepseek-chat',
      messages: [{ role: 'user', content: 'hi' }],
      stream: false,
      fetcher: async () => jsonRes({
        choices: [{ message: { content: 'b' } }],
        usage: { prompt_tokens: 100, completion_tokens: 10, total_tokens: 110, prompt_cache_hit_tokens: 60 },
      }),
    },
  );
  assert.deepEqual(ds.usage, { input: 100, output: 10, total: 110, cacheRead: 60 });

  // OpenAI SSE streaming
  const sse = await chatCompletion(
    { protocol: 'openai', apiKey: 'sk-1234' },
    {
      model: 'gpt-5',
      messages: [{ role: 'user', content: 'hi' }],
      fetcher: async () => sseRes([
        'data: {"choices":[{"delta":{"content":"c"}}]}\n\n',
        'data: {"choices":[],"usage":{"prompt_tokens":200,"completion_tokens":20,"total_tokens":220,"prompt_tokens_details":{"cached_tokens":180}}}\n\n',
        'data: [DONE]\n\n',
      ]),
    },
  );
  assert.deepEqual(sse.usage, { input: 200, output: 20, total: 220, cacheRead: 180 });

  // OpenAI Responses
  const or = await chatCompletion(
    { protocol: 'openai-responses', apiKey: 'sk-1234' },
    {
      model: 'gpt-5-codex',
      messages: [{ role: 'user', content: 'hi' }],
      fetcher: async () => jsonRes({
        output: [{ type: 'message', content: [{ text: 'd' }] }],
        usage: { input_tokens: 300, output_tokens: 30, total_tokens: 330, input_tokens_details: { cached_tokens: 240 } },
      }),
    },
  );
  assert.deepEqual(or.usage, { input: 300, output: 30, total: 330, cacheRead: 240 });

  // Anthropic
  const an = await chatCompletion(
    { protocol: 'anthropic', apiKey: 'sk-ant-1234' },
    {
      model: 'claude-sonnet-4-5',
      messages: [{ role: 'user', content: 'hi' }],
      fetcher: async () => jsonRes({
        content: [{ type: 'text', text: 'e' }],
        usage: { input_tokens: 20, cache_read_input_tokens: 80, output_tokens: 10 },
      }),
    },
  );
  assert.deepEqual(an.usage, { input: 100, output: 10, total: 110, cacheRead: 80 });

  // Gemini
  const gm = await chatCompletion(
    { protocol: 'gemini', apiKey: 'AIza-1234' },
    {
      model: 'gemini-2.5-flash',
      messages: [{ role: 'user', content: 'hi' }],
      fetcher: async () => jsonRes({
        candidates: [{ content: { parts: [{ text: 'f' }] } }],
        usageMetadata: { promptTokenCount: 150, candidatesTokenCount: 15, totalTokenCount: 165, cachedContentTokenCount: 120 },
      }),
    },
  );
  assert.deepEqual(gm.usage, { input: 150, output: 15, total: 165, cacheRead: 120 });
});

test('P1 #2: non-streaming JSON body honors timeoutMs and signal abort and cancels response body', async () => {
  const mkHangingRes = (status = 200, contentType = 'application/json') => {
    let cancelled = false;
    return {
      get cancelled() { return cancelled; },
      res: {
        ok: status >= 200 && status < 300,
        status,
        headers: new Headers({ 'content-type': contentType }),
        body: { cancel: async () => { cancelled = true; } },
        text: () => new Promise(() => {}), // hangs forever unless raced
      },
    };
  };

  // 1. chatCompletion non-streaming OpenAI JSON body timeout
  const hang1 = mkHangingRes();
  await assert.rejects(
    chatCompletion(
      { protocol: 'openai', apiKey: 'sk-1234' },
      { model: 'gpt-5', messages: [{ role: 'user', content: 'hi' }], stream: false, timeoutMs: 30, fetcher: async () => hang1.res },
    ),
    /Quá thời gian chờ/,
  );
  assert.equal(hang1.cancelled, true);

  // 2. chatCompletion non-OpenAI (anthropic) signal abort during hanging JSON body
  const hang2 = mkHangingRes();
  const ac = new AbortController();
  setTimeout(() => ac.abort(new Error('user aborted')), 20);
  await assert.rejects(
    chatCompletion(
      { protocol: 'anthropic', apiKey: 'sk-ant-1234' },
      { model: 'claude-sonnet-4-5', messages: [{ role: 'user', content: 'hi' }], timeoutMs: 5000, signal: ac.signal, fetcher: async () => hang2.res },
    ),
    /user aborted/,
  );
  assert.equal(hang2.cancelled, true);

  // 3. listModels timeout during hanging JSON body
  const hang3 = mkHangingRes();
  const lm = await listModels(
    { protocol: 'openai', apiKey: 'sk-1234' },
    { timeoutMs: 30, fetcher: async () => hang3.res },
  );
  assert.equal(lm.ok, false);
  assert.match(lm.error, /Quá thời gian chờ/);
  assert.equal(hang3.cancelled, true);

  // 4. The overall deadline now remains active during SSE reads (Milestone 1).
  let streamCancelled = false;
  const encoder = new TextEncoder();
  let step = 0;
  const slowSse = new ReadableStream({
    async pull(controller) {
      await new Promise((r) => setTimeout(r, 25));
      if (streamCancelled) return;
      controller.enqueue(encoder.encode(step++ === 0
        ? 'data: {"choices":[{"delta":{"content":"ok"}}]}\n\n'
        : 'data: [DONE]\n\n'));
    },
    cancel() { streamCancelled = true; },
  });
  await assert.rejects(chatCompletion(
    { protocol: 'openai', apiKey: 'sk-1234' },
    {
      model: 'gpt-5',
      messages: [{ role: 'user', content: 'hi' }],
      stream: true,
      timeoutMs: 30,
      fetcher: async () => new Response(slowSse, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
    },
  ), /Quá thời gian chờ/);
  assert.equal(streamCancelled, true);
});

test('customHeaders sent on listModels & chatCompletion, blocked headers ignored, and stripped on cross-origin redirect', async () => {
  const seenHeaders = [];
  const cfg = {
    protocol: 'openai-responses',
    baseUrl: 'https://codex.example.com/v1',
    apiKey: 'sk-real-key',
    customHeaders: {
      'x-openai-actor-authorization': 'cockpit-tools',
      'x-cockpit-instance-id': '.codex',
      authorization: 'Bearer spoofed',
      host: 'evil.example',
    },
  };

  // listModels with cross-origin redirect strips custom headers + authorization
  let hop = 0;
  const lm = await listModels(cfg, {
    fetcher: async (url, opts) => {
      seenHeaders.push({ url, headers: { ...opts.headers } });
      hop++;
      if (hop === 1) return jsonRes({}, 302, { location: 'https://other.example.com/v1/models' });
      return jsonRes({ data: [{ id: 'gpt-6.3-astra', context_length: 272000 }] });
    },
  });
  assert.equal(lm.ok, true);
  assert.equal(seenHeaders[0].headers['x-openai-actor-authorization'], 'cockpit-tools');
  assert.equal(seenHeaders[0].headers['x-cockpit-instance-id'], '.codex');
  assert.equal(seenHeaders[0].headers.authorization, 'Bearer sk-real-key');
  assert.equal(seenHeaders[0].headers.host, undefined);
  assert.equal(seenHeaders[1].headers['x-openai-actor-authorization'], undefined);
  assert.equal(seenHeaders[1].headers['x-cockpit-instance-id'], undefined);
  assert.equal(seenHeaders[1].headers.authorization, undefined);

  // allowCustomHeaders: false omits custom headers and service_tier
  let captured = null;
  await chatCompletion(
    { ...cfg, serviceTier: 'ultrafast' },
    {
      model: 'gpt-6.3-astra',
      messages: [{ role: 'user', content: 'hi' }],
      allowCustomHeaders: false,
      stream: false,
      fetcher: async (_url, opts) => {
        captured = { headers: opts.headers, body: JSON.parse(opts.body) };
        return jsonRes({ output_text: 'ok' });
      },
    },
  );
  assert.equal(captured.headers['x-openai-actor-authorization'], undefined);
  assert.equal(captured.body.service_tier, undefined);
});

test('openai-responses sends service_tier and xhigh reasoning, with 400/422 compatibility fallbacks', async () => {
  const bodies = [];
  const res = await chatCompletion(
    { protocol: 'openai-responses', apiKey: 'sk-1234', serviceTier: 'ultrafast' },
    {
      model: 'gpt-6.3-astra',
      messages: [{ role: 'user', content: 'hi' }],
      thinkingLevel: 'xhigh',
      stream: false,
      fetcher: async (_url, opts) => {
        const b = JSON.parse(opts.body);
        bodies.push(b);
        if (b.service_tier) {
          return jsonRes({ error: { message: 'Unknown parameter: service_tier' } }, 400);
        }
        if (b.reasoning?.effort === 'xhigh') {
          return jsonRes({ error: { message: 'Invalid reasoning effort: xhigh' } }, 422);
        }
        return jsonRes({ output_text: 'fallback ok' });
      },
    },
  );
  assert.equal(res.text, 'fallback ok');
  assert.equal(bodies.length, 3);
  assert.equal(bodies[0].service_tier, 'ultrafast');
  assert.deepEqual(bodies[0].reasoning, { effort: 'xhigh' });
  assert.equal(bodies[1].service_tier, undefined);
  assert.deepEqual(bodies[1].reasoning, { effort: 'xhigh' });
  assert.deepEqual(bodies[2].reasoning, { effort: 'high' });
});

test('openai-responses SSE streaming parses text deltas, reasoning, streamed function_call, usage cacheRead, and errors', async () => {
  const deltas = [];
  let sentBody = null;
  const res = await chatCompletion(
    { protocol: 'openai-responses', apiKey: 'sk-1234', serviceTier: 'ultrafast' },
    {
      model: 'gpt-6.3-astra',
      messages: [{ role: 'user', content: 'run echo' }],
      thinkingLevel: 'xhigh',
      stream: true,
      onDelta: (d) => deltas.push({ ...d }),
      fetcher: async (_url, opts) => {
        sentBody = JSON.parse(opts.body);
        return sseRes([
          'event: response.created\ndata: {"type":"response.created","response":{"id":"resp_1","status":"in_progress","output":[]}}\n\n',
          'event: response.reasoning_summary_text.delta\ndata: {"type":"response.reasoning_summary_text.delta","delta":"thinking..."}\n\n',
          'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"Hel"}\n\n',
          'event: response.output_text.delta\ndata: {"type":"response.output_text.delta","delta":"lo"}\n\n',
          'event: response.output_item.added\ndata: {"type":"response.output_item.added","output_index":1,"item":{"id":"fc_1","call_id":"call_abc","type":"function_call","name":"echo","arguments":""}}\n\n',
          'event: response.function_call_arguments.delta\ndata: {"type":"response.function_call_arguments.delta","output_index":1,"item_id":"fc_1","delta":"{\\"text\\":\\"hi\\"}"}\n\n',
          'event: response.completed\ndata: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"text":"Hello"}]},{"type":"function_call","call_id":"call_abc","name":"echo","arguments":"{\\"text\\":\\"hi\\"}"}],"usage":{"input_tokens":120,"output_tokens":30,"total_tokens":150,"input_tokens_details":{"cached_tokens":90}}}}\n\n',
        ]);
      },
    },
  );
  assert.equal(sentBody.stream, true);
  assert.equal(sentBody.service_tier, 'ultrafast');
  assert.deepEqual(sentBody.reasoning, { effort: 'xhigh' });
  assert.equal(res.text, 'Hello');
  assert.equal(res.reasoning, 'thinking...');
  assert.deepEqual(res.toolCalls, [{ id: 'call_abc', name: 'echo', arguments: { text: 'hi' } }]);
  assert.deepEqual(res.usage, { input: 120, output: 30, total: 150, cacheRead: 90 });
  assert.ok(deltas.length >= 3);
  assert.equal(deltas.at(-1).text, 'Hello');

  // response.failed surfaces clean error
  await assert.rejects(
    readResponsesSse(sseRes([
      'event: response.failed\ndata: {"type":"response.failed","response":{"error":{"message":"upstream boom"}}}\n\n',
    ])),
    /upstream boom/,
  );
});

test('createAiProvidersStore persists customHeaders & serviceTier, preserves on partial upsert, and rejects blocked headers', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-prov-hdr-'));
  try {
    const store = createAiProvidersStore(dir, { crypto: null });
    const bad = await store.upsert({
      name: 'Bad',
      protocol: 'openai-responses',
      baseUrl: 'https://codex.example.com/v1',
      customHeaders: 'authorization: Bearer evil',
    });
    assert.equal(bad.ok, false);
    assert.equal(bad.code, 'invalid-custom-headers');

    const up = await store.upsert({
      name: 'Codex',
      protocol: 'openai-responses',
      baseUrl: 'https://codex.example.com/v1',
      apiKey: 'sk-test-123456',
      serviceTier: 'ultrafast',
      customHeaders: 'x-openai-actor-authorization: cockpit-tools\nx-cockpit-instance-id = ".codex"',
      models: ['gpt-6.3-astra'],
    });
    assert.equal(up.ok, true);
    assert.equal(up.provider.serviceTier, 'ultrafast');
    assert.deepEqual(up.provider.customHeaders, {
      'x-openai-actor-authorization': 'cockpit-tools',
      'x-cockpit-instance-id': '.codex',
    });

    // Partial upsert (like toggling enabled) preserves customHeaders & serviceTier
    const toggled = await store.upsert({
      id: up.provider.id,
      name: 'Codex',
      protocol: 'openai-responses',
      baseUrl: 'https://codex.example.com/v1',
      enabled: false,
    });
    assert.equal(toggled.ok, true);
    assert.equal(toggled.provider.enabled, false);
    assert.equal(toggled.provider.serviceTier, 'ultrafast');
    assert.deepEqual(toggled.provider.customHeaders, {
      'x-openai-actor-authorization': 'cockpit-tools',
      'x-cockpit-instance-id': '.codex',
    });

    const raw = await store.getRaw(up.provider.id);
    assert.equal(raw.serviceTier, 'ultrafast');
    assert.deepEqual(raw.customHeaders, {
      'x-openai-actor-authorization': 'cockpit-tools',
      'x-cockpit-instance-id': '.codex',
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

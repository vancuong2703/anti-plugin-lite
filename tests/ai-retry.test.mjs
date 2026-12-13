import test from 'node:test';
import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import { isRetryableHttpStatus, isRetryableNetworkError, parseRetryAfterMs, computeBackoffMs, sleepAbortable } from '../lib/ai-retry.mjs';
import { chatCompletion, listModels, testConnection } from '../lib/ai-provider.mjs';

const cfg = { protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1' };
const socketError = (code = 'ECONNRESET') => Object.assign(new Error('socket failure'), { code });
function json(body, status = 200, headers = {}, cancel = async () => {}) {
  return { ok: status >= 200 && status < 300, status,
    headers: { get: k => headers[k] || '' }, body: { cancel }, text: async () => JSON.stringify(body) };
}
const success = () => json({ choices: [{ message: { content: 'ok' } }] });
const httpError = (status, message = 'Budget accounting busy', headers, cancel) => json({ error: { message } }, status, headers, cancel);
const opts = { model: 'test', randomFn: () => 0.5, sleepFn: async () => {} };

function brokenStream(delta, onCancel = () => {}) {
  return { ok: true, status: 200, headers: { get: () => 'text/event-stream' }, body: {
    cancel: async () => onCancel(),
    async *[Symbol.asyncIterator]() {
      if (delta) yield `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`;
      throw socketError();
    },
  } };
}

test('retry classifiers: exact statuses, strict socket symptoms, depth and permanent vetoes', () => {
  for (const status of [429, 502, 503, 504]) assert.equal(isRetryableHttpStatus(status), true);
  for (const status of [400, 401, 403, 404, 422, 500, '503']) assert.equal(isRetryableHttpStatus(status), false);
  for (const code of ['ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT']) {
    assert.equal(isRetryableNetworkError({ cause: { cause: { cause: { code } } } }), true, code);
  }
  assert.equal(isRetryableNetworkError({ cause: { cause: { cause: { cause: socketError() } } } }), false);
  for (const message of ['socket hang up', 'disconnected before secure TLS connection', 'Client network socket disconnected', 'ECONNRESET', 'other side closed']) {
    assert.equal(isRetryableNetworkError(new Error('fetch failed', { cause: new Error(message) })), true);
  }
  for (const err of [new Error('fetch failed'), { name: 'AbortError', cause: socketError() },
    ...['CERT_HAS_EXPIRED', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'ERR_TLS_CERT_ALTNAME_INVALID', 'EBLOCKED', 'INVALID_URL', 'VALIDATION_ERROR'].map(code => ({ code, cause: socketError() })),
    ...[400, 401, 403, 404, 422].map(status => ({ status, cause: socketError() })),
    { message: 'SSRF blocked host', cause: socketError() }]) assert.equal(isRetryableNetworkError(err), false);
});

test('Retry-After parses seconds and HTTP-date; jitter follows 500/1500 schedule', () => {
  const now = Date.parse('2026-01-01T00:00:00Z');
  assert.equal(parseRetryAfterMs('2', now), 2000);
  assert.equal(parseRetryAfterMs('999', now), 5000);
  assert.equal(parseRetryAfterMs('Thu, 01 Jan 2026 00:00:03 GMT', now), 3000);
  for (const value of ['', '-1', '1.5', 'invalid', 'Wed, 31 Dec 2025 23:59:59 GMT']) assert.equal(parseRetryAfterMs(value, now), null);
  assert.equal(computeBackoffMs(0, { random: () => 0 }), 400);
  assert.equal(computeBackoffMs(0, { random: () => 1 }), 600);
  assert.equal(computeBackoffMs(1, { random: () => 0.5 }), 1500);
  assert.equal(computeBackoffMs(9, { random: () => 1 }), 5000);
  assert.equal(computeBackoffMs(0, { retryAfterHeader: '3' }), 3000);
});

test('sleepAbortable removes listeners on success, pre-abort and in-flight abort', async () => {
  const ctrl = new AbortController();
  await sleepAbortable(1, ctrl.signal);
  assert.equal(getEventListeners(ctrl.signal, 'abort').length, 0);
  const pending = sleepAbortable(10000, ctrl.signal);
  ctrl.abort();
  await assert.rejects(pending, { name: 'AbortError' });
  await assert.rejects(sleepAbortable(10000, ctrl.signal), { name: 'AbortError' });
  assert.equal(getEventListeners(ctrl.signal, 'abort').length, 0);
});

test('503 retries successfully and cancels/releases before backoff', async () => {
  let calls = 0, cancels = 0;
  const ctrl = new AbortController();
  const res = await chatCompletion(cfg, { ...opts, signal: ctrl.signal,
    fetcher: async (_url, options) => {
      assert.equal(options.signal.aborted, false);
      return ++calls === 1 ? httpError(503, 'Budget accounting busy', {}, async () => { cancels++; }) : success();
    },
    sleepFn: async delay => {
      assert.equal(delay, 500);
      assert.equal(cancels, 1);
      assert.equal(getEventListeners(ctrl.signal, 'abort').length, 0);
    },
  });
  assert.equal(res.text, 'ok');
  assert.equal(calls, 2);
});

test('ECONNRESET and nested TLS disconnect retry before headers or first SSE delta', async () => {
  for (const failure of [socketError(), new Error('fetch failed', { cause: Object.assign(new Error('Client network socket disconnected before secure TLS connection was established'), { code: 'ECONNRESET' }) })]) {
    let calls = 0;
    assert.equal((await chatCompletion(cfg, { ...opts, fetcher: async () => { if (++calls === 1) throw failure; return success(); } })).text, 'ok');
    assert.equal(calls, 2);
  }
  let calls = 0, cancelled = 0;
  assert.equal((await chatCompletion(cfg, { ...opts, fetcher: async () => ++calls === 1 ? brokenStream(null, () => cancelled++) : success() })).text, 'ok');
  assert.equal(calls, 2);
  assert.ok(cancelled > 0);
});

test('429 honors seconds and HTTP-date Retry-After', async () => {
  for (const header of ['2', new Date(Date.now() + 4000).toUTCString()]) {
    let calls = 0;
    await chatCompletion(cfg, { ...opts,
      fetcher: async () => ++calls === 1 ? httpError(429, 'busy', { 'retry-after': header }) : success(),
      sleepFn: async delay => { if (header === '2') assert.equal(delay, 2000); else assert.ok(delay >= 2500 && delay <= 4000); },
    });
    assert.equal(calls, 2);
  }
});

test('permanent HTTP, certificate, validation and generic fetch errors do not retry', async () => {
  for (const failure of [400, 401, 403, 404, 422, Object.assign(new Error('socket hang up'), { code: 'CERT_HAS_EXPIRED' }), new Error('fetch failed'), Object.assign(new Error('SSRF blocked host'), { code: 'ECONNRESET' })]) {
    let calls = 0;
    await assert.rejects(chatCompletion(cfg, { ...opts, fetcher: async () => {
      calls++;
      if (typeof failure === 'number') return httpError(failure, 'permanent error');
      throw failure;
    } }));
    assert.equal(calls, 1);
  }
});

test('user abort during backoff stops retry and cleans up', async () => {
  const ctrl = new AbortController();
  let calls = 0;
  await assert.rejects(chatCompletion(cfg, { ...opts, signal: ctrl.signal,
    fetcher: async () => { calls++; return httpError(503); },
    sleepFn: async (ms, signal) => {
      const pending = sleepAbortable(ms, signal);
      ctrl.abort();
      return pending;
    },
  }), { name: 'AbortError' });
  assert.equal(calls, 1);
  assert.equal(getEventListeners(ctrl.signal, 'abort').length, 0);
});

test('never replay after text, reasoning or tool-call delta, even without callback or if callback throws', async () => {
  for (const delta of [{ content: 'partial' }, { reasoning_content: 'thinking' }, { tool_calls: [{ index: 0, function: { name: 'read_file', arguments: '{' } }] }]) {
    for (const callback of [undefined, () => { throw new Error('UI failed'); }]) {
      let calls = 0;
      await assert.rejects(chatCompletion(cfg, { ...opts, onDelta: callback, fetcher: async () => { calls++; return brokenStream(delta); } }), { code: 'ECONNRESET' });
      assert.equal(calls, 1);
    }
  }
});

test('schema fallbacks interleave with transient errors within five attempts', async () => {
  const bodies = [];
  const replies = [httpError(400, 'unknown parameter prompt_cache_key'), httpError(503), httpError(422, 'unknown parameter stream_options'), httpError(503), success()];
  const result = await chatCompletion(cfg, { ...opts, sessionId: 'test_session', fetcher: async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    assert.ok(bodies.length <= 5);
    return replies.shift();
  } });
  assert.equal(result.text, 'ok');
  assert.equal(bodies.length, 5);
  assert.equal(bodies[0].prompt_cache_key, 'test_session');
  assert.equal(bodies[1].prompt_cache_key, undefined);
  assert.equal(bodies[3].stream_options, undefined);
  let calls = 0;
  await assert.rejects(chatCompletion(cfg, { ...opts, maxTransientRetries: 20, fetcher: async () => { calls++; return httpError(503); } }));
  assert.equal(calls, 5);
});

test('autoRetry false disables transient retry but preserves compatibility fallback', async () => {
  let calls = 0;
  await assert.rejects(chatCompletion(cfg, { ...opts, autoRetry: false, fetcher: async () => { calls++; return httpError(503); } }));
  assert.equal(calls, 1);
  calls = 0;
  assert.equal((await chatCompletion(cfg, { ...opts, autoRetry: false, sessionId: 'session', fetcher: async () => ++calls === 1 ? httpError(400, 'unknown parameter prompt_cache_key') : success() })).text, 'ok');
  assert.equal(calls, 2);
});

test('deadline prevents backoff without a 250ms reserve; bounds pre-delta stream reads', async () => {
  let sleeps = 0, calls = 0;
  await assert.rejects(chatCompletion(cfg, { ...opts, timeoutMs: 700, sleepFn: async () => { sleeps++; }, fetcher: async () => { calls++; return httpError(503); } }));
  assert.equal(sleeps, 0);
  assert.equal(calls, 1);
  let cancelled = false;
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    await assert.rejects(chatCompletion(cfg, { ...opts, timeoutMs: 20, fetcher: async () => ({ ok: true, status: 200,
      headers: { get: () => 'text/event-stream' }, body: new ReadableStream({ pull: () => new Promise(() => {}), cancel: () => { cancelled = true; } }),
    }) }), /Quá thời gian chờ/);
    assert.equal(cancelled, true);
  } finally { clearTimeout(keepAlive); }
});

test('listModels retries 503, ECONNRESET and pre-body socket failures, cleaning up first', async () => {
  for (const failure of [503, socketError(), 'body']) {
    let calls = 0, cancelled = 0;
    const res = await listModels(cfg, { ...opts, fetcher: async () => {
      if (++calls > 1) return json({ data: [{ id: 'model' }] });
      if (failure === 503) return httpError(503, 'busy', {}, async () => { cancelled++; });
      if (failure === 'body') return { ...json({}), text: async () => { throw socketError(); }, body: { cancel: async () => { cancelled++; } } };
      throw failure;
    }, sleepFn: async () => { if (typeof failure !== 'object') assert.equal(cancelled, 1); } });
    assert.deepEqual(res, { ok: true, models: ['model'] });
    assert.equal(calls, 2);
  }
});

test('listModels retry budget, autoRetry false and testConnection forwarding', async () => {
  for (const autoRetry of [true, false]) {
    let calls = 0;
    assert.equal((await listModels(cfg, { ...opts, autoRetry, fetcher: async () => { calls++; return httpError(503); } })).status, 503);
    assert.equal(calls, autoRetry ? 3 : 1);
  }
  let calls = 0;
  assert.equal((await testConnection(cfg, { autoRetry: false, fetcher: async () => { calls++; return httpError(503); } })).ok, false);
  assert.equal(calls, 1);
  calls = 0;
  assert.equal((await testConnection(cfg, { model: 'test', autoRetry: false, fetcher: async () => ++calls === 1 ? httpError(404) : httpError(503) })).ok, false);
  assert.equal(calls, 2);
});

test('permanent HTTP status still prevents retry when its error body drops the socket', async () => {
  for (const status of [400, 401, 403, 404, 422]) {
    let calls = 0;
    const fetcher = async () => { calls++; return { ...httpError(status), text: async () => { throw socketError(); } }; };
    await assert.rejects(chatCompletion(cfg, { ...opts, fetcher }), { status });
    assert.equal(calls, 1);
    calls = 0;
    assert.equal((await listModels(cfg, { ...opts, fetcher })).status, status);
    assert.equal(calls, 1);
  }
});

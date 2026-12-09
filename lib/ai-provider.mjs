// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/ai-provider.mjs (endpoint validation & multi-protocol AI client)
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';

export const AI_PROTOCOLS = Object.freeze(['openai', 'openai-responses', 'anthropic', 'gemini']);

export const DEFAULT_BASE_URLS = Object.freeze({
  openai: 'https://api.openai.com/v1',
  'openai-responses': 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
});

export const PROVIDER_PRESETS = Object.freeze([
  Object.freeze({ id: 'openai', label: 'OpenAI', protocol: 'openai', baseUrl: 'https://api.openai.com/v1', requiresKey: true, placeholderModel: 'gpt-4.1-mini' }),
  Object.freeze({ id: 'openai-responses', label: 'OpenAI Responses', protocol: 'openai-responses', baseUrl: 'https://api.openai.com/v1', requiresKey: true, placeholderModel: 'gpt-5-mini' }),
  Object.freeze({ id: 'anthropic', label: 'Anthropic (Claude)', protocol: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', requiresKey: true, placeholderModel: 'claude-sonnet-4-5' }),
  Object.freeze({ id: 'gemini', label: 'Google Gemini', protocol: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', requiresKey: true, placeholderModel: 'gemini-2.5-flash' }),
  Object.freeze({ id: 'openrouter', label: 'OpenRouter', protocol: 'openai', baseUrl: 'https://openrouter.ai/api/v1', requiresKey: true, placeholderModel: 'anthropic/claude-sonnet-4' }),
  Object.freeze({ id: 'deepseek', label: 'DeepSeek', protocol: 'openai', baseUrl: 'https://api.deepseek.com/v1', requiresKey: true, placeholderModel: 'deepseek-chat' }),
  Object.freeze({ id: 'groq', label: 'Groq', protocol: 'openai', baseUrl: 'https://api.groq.com/openai/v1', requiresKey: true, placeholderModel: 'llama-3.3-70b-versatile' }),
  Object.freeze({ id: 'ollama', label: 'Ollama (Local)', protocol: 'openai', baseUrl: 'http://127.0.0.1:11434/v1', requiresKey: false, placeholderModel: 'qwen2.5-coder:14b' }),
  Object.freeze({ id: 'lmstudio', label: 'LM Studio (Local)', protocol: 'openai', baseUrl: 'http://127.0.0.1:1234/v1', requiresKey: false, placeholderModel: 'local-model' }),
  Object.freeze({ id: 'custom', label: 'Tùy chỉnh', protocol: 'openai', baseUrl: '', requiresKey: true, placeholderModel: 'model-id' }),
]);

const CONTROL_OR_SPACE_RE = /[\x00-\x1f\x7f\s]/;
const HEADER_UNSAFE_RE = /[\r\n\x00-\x1f\x7f]/;
const IPV4_LOOPBACK_RE = /^127\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const ANTHROPIC_VERSION = '2023-06-01';
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const REDIRECT_CREDENTIAL_HEADERS = ['authorization', 'x-api-key', 'x-goog-api-key'];
const REDIRECT_BODY_HEADERS = ['content-length', 'content-type', 'content-encoding', 'content-language', 'content-location'];
const MAX_REDIRECTS = 5;

function isValidOctet(part) {
  if (!part || (part.length > 1 && part.startsWith('0'))) return false;
  const n = Number(part);
  return Number.isInteger(n) && n >= 0 && n <= 255;
}

export function isLoopbackHost(hostname) {
  if (typeof hostname !== 'string') return false;
  const clean = hostname.trim().toLowerCase();
  if (!clean) return false;
  if (clean === 'localhost' || clean === '::1' || clean === '[::1]') return true;
  const m = IPV4_LOOPBACK_RE.exec(clean);
  if (!m) return false;
  return isValidOctet(m[1]) && isValidOctet(m[2]) && isValidOctet(m[3]);
}

// Private, loopback, link-local (incl. cloud metadata 169.254.169.254), CGNAT, unspecified,
// multicast, reserved and documentation ranges. IPv4-mapped IPv6 is matched against the IPv4 rules.
const BLOCKED = new net.BlockList();
for (const [a, p] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) BLOCKED.addSubnet(a, p, 'ipv4');
for (const [a, p] of [
  ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8], ['2001:db8::', 32], ['100::', 64],
  // IPv4-compatible, IPv4-translated and 6to4 forms can carry private IPv4 addresses (N-m4).
  ['::', 96], ['::ffff:0:0:0', 96], ['2002::', 16],
]) BLOCKED.addSubnet(a, p, 'ipv6');
const LOOPBACK = new net.BlockList();
LOOPBACK.addSubnet('127.0.0.0', 8, 'ipv4');
LOOPBACK.addAddress('::1', 'ipv6');

const bareHost = (h) => String(h || '').replace(/^\[|\]$/g, '');

/** True for any address an outbound provider call must never reach (or a non-IP string). */
export function isBlockedAddress(ip) {
  const fam = net.isIP(bareHost(ip));
  if (!fam) return true;
  return BLOCKED.check(bareHost(ip), fam === 4 ? 'ipv4' : 'ipv6');
}

export function isLoopbackAddress(ip) {
  const fam = net.isIP(bareHost(ip));
  return Boolean(fam) && LOOPBACK.check(bareHost(ip), fam === 4 ? 'ipv4' : 'ipv6');
}

function hasRawAuthorityAtSign(urlStr) {
  const idx = urlStr.indexOf('://');
  if (idx === -1) return false;
  const rest = urlStr.slice(idx + 3);
  const end = rest.search(/[/?#]/);
  const auth = end === -1 ? rest : rest.slice(0, end);
  return auth.includes('@');
}

export function sanitizeErrorText(raw, apiKey = '') {
  let msg = raw instanceof Error ? raw.message : String(raw || 'Request failed');
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (key && key.length >= 4) {
    msg = msg.split(key).join('[REDACTED]');
  }
  return msg.replace(/[\r\n]+/g, ' ').trim().slice(0, 400) || 'Request failed';
}

export function validateAiEndpoint({
  provider,
  protocol,
  baseUrl,
  apiKey = '',
  requireKeyForRemote = true,
  networkPolicy = true,
} = {}) {
  const rawProto = (protocol !== undefined && protocol !== null && protocol !== '') ? protocol : provider;
  const proto = typeof rawProto === 'string' ? rawProto.trim().toLowerCase() : '';
  if (!AI_PROTOCOLS.includes(proto)) {
    return { ok: false, code: 'invalid-provider', error: `Giao thức AI không được hỗ trợ: ${String(rawProto || '')}` };
  }

  let rawUrl;
  if (baseUrl === undefined || baseUrl === null) rawUrl = DEFAULT_BASE_URLS[proto];
  else if (typeof baseUrl === 'string') rawUrl = baseUrl.trim() || DEFAULT_BASE_URLS[proto];
  else return { ok: false, code: 'invalid-url', error: 'Base URL phải là chuỗi ký tự.' };

  if (rawUrl.length > 512 || CONTROL_OR_SPACE_RE.test(rawUrl)) {
    return { ok: false, code: 'invalid-url', error: 'Base URL chứa ký tự không hợp lệ.' };
  }
  if (rawUrl.includes('?')) return { ok: false, code: 'query-disallowed', error: 'Base URL không được chứa query string.' };
  if (rawUrl.includes('#')) return { ok: false, code: 'hash-disallowed', error: 'Base URL không được chứa hash.' };
  if (hasRawAuthorityAtSign(rawUrl)) return { ok: false, code: 'credentials-in-url-disallowed', error: 'Base URL không được nhúng thông tin đăng nhập.' };

  let parsed;
  try { parsed = new URL(rawUrl); } catch { return { ok: false, code: 'invalid-url', error: 'Base URL không hợp lệ.' }; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, code: 'unsupported-protocol', error: `Chỉ hỗ trợ http/https (nhận ${parsed.protocol}).` };
  }
  if (!parsed.hostname) return { ok: false, code: 'invalid-url', error: 'Base URL thiếu tên miền.' };
  if (parsed.username || parsed.password) return { ok: false, code: 'credentials-in-url-disallowed', error: 'Base URL không được nhúng thông tin đăng nhập.' };
  if (parsed.search) return { ok: false, code: 'query-disallowed', error: 'Base URL không được chứa query string.' };
  if (parsed.hash) return { ok: false, code: 'hash-disallowed', error: 'Base URL không được chứa hash.' };

  const loopback = isLoopbackHost(parsed.hostname);
  if (networkPolicy && !loopback) {
    // I3: plaintext http only to this machine; no private/link-local/metadata destinations by IP.
    if (parsed.protocol !== 'https:') {
      return { ok: false, code: 'insecure-http', error: 'Endpoint từ xa phải dùng https:// (http:// chỉ dùng cho localhost/127.0.0.1).' };
    }
    const host = bareHost(parsed.hostname).toLowerCase();
    if ((net.isIP(host) && isBlockedAddress(host)) || host === 'localhost' || host.endsWith('.localhost')) {
      return { ok: false, code: 'blocked-address', error: 'Không cho phép địa chỉ mạng nội bộ, link-local hoặc metadata.' };
    }
  }
  const cleanKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  if (cleanKey && HEADER_UNSAFE_RE.test(cleanKey)) {
    return { ok: false, code: 'invalid-api-key', error: 'API key chứa ký tự điều khiển không hợp lệ.' };
  }
  if (!loopback && requireKeyForRemote && !cleanKey) {
    return { ok: false, code: 'api-key-required', error: 'Cần nhập API key cho endpoint từ xa.' };
  }

  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return {
    ok: true,
    protocol: proto,
    provider: proto,
    origin: parsed.origin,
    baseUrl: `${parsed.origin}${cleanPath}`,
    isLoopback: loopback,
    apiKey: cleanKey,
  };
}

/**
 * dns.lookup wrapper that checks every resolved address before the socket connects, so the
 * connection is pinned to an address that passed the check (no DNS-rebinding window).
 */
export function createGuardedLookup({ lookup = dns.lookup, loopbackOnly = false } = {}) {
  return function guardedLookup(hostname, options, callback) {
    if (typeof options === 'function') { callback = options; options = {}; }
    const opts = typeof options === 'number' ? { family: options } : { ...(options || {}) };
    lookup(hostname, { ...opts, all: true }, (err, addresses) => {
      if (err) { callback(err); return; }
      const list = (Array.isArray(addresses) ? addresses : [{ address: addresses, family: net.isIP(addresses) }])
        .filter((a) => a && typeof a.address === 'string');
      const bad = !list.length || list.some((a) => (loopbackOnly ? !isLoopbackAddress(a.address) : isBlockedAddress(a.address)));
      if (bad) {
        const e = new Error('Địa chỉ đích bị chặn (mạng nội bộ hoặc không an toàn).');
        e.code = 'EBLOCKED';
        callback(e);
        return;
      }
      if (opts.all) callback(null, list.map((a) => ({ address: a.address, family: a.family || net.isIP(a.address) })));
      else callback(null, list[0].address, list[0].family || net.isIP(list[0].address));
    });
  };
}

export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

function wrapResponse(res, maxBytes) {
  let consumed = false;
  return {
    ok: res.statusCode >= 200 && res.statusCode < 300,
    status: res.statusCode,
    headers: {
      get(name) {
        const v = res.headers[String(name).toLowerCase()];
        return Array.isArray(v) ? v.join(', ') : (v ?? null);
      },
    },
    body: { cancel: async () => { res.destroy(); } },
    text() {
      if (consumed) return Promise.reject(new Error('Body đã được đọc.'));
      consumed = true;
      return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > maxBytes) {
            reject(new Error(`Phản hồi vượt quá giới hạn ${Math.max(1, Math.round(maxBytes / 1024))} KB.`));
            res.destroy();
            return;
          }
          chunks.push(c);
        });
        res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        res.on('error', reject);
        res.on('aborted', () => reject(new Error('Kết nối bị ngắt.')));
      });
    },
  };
}

/**
 * Minimal fetch replacement on node:http(s) with the guarded lookup (I3) and a response size cap (M2).
 * Never follows redirects (safeFetch handles them).
 */
export function createPinnedFetch({ lookup = dns.lookup, maxBytes = MAX_RESPONSE_BYTES } = {}) {
  return function pinnedFetch(urlStr, init = {}) {
    return new Promise((resolve, reject) => {
      let u;
      try { u = new URL(urlStr); } catch { reject(new Error('URL không hợp lệ.')); return; }
      const loopback = isLoopbackHost(u.hostname);
      const host = bareHost(u.hostname);
      if (u.protocol !== 'https:' && !(u.protocol === 'http:' && loopback)) {
        reject(new Error('Endpoint từ xa phải dùng https://.'));
        return;
      }
      if (net.isIP(host) && (loopback ? !isLoopbackAddress(host) : isBlockedAddress(host))) {
        reject(new Error('Địa chỉ đích bị chặn (mạng nội bộ hoặc không an toàn).'));
        return;
      }
      const signal = init.signal;
      if (signal?.aborted) { reject(signal.reason instanceof Error ? signal.reason : new Error('Đã hủy yêu cầu.')); return; }
      const mod = u.protocol === 'https:' ? https : http;
      const req = mod.request({
        protocol: u.protocol,
        hostname: host,
        port: u.port || undefined,
        path: `${u.pathname}${u.search}`,
        method: init.method || 'GET',
        headers: { ...(init.headers || {}) },
        agent: false,
        lookup: createGuardedLookup({ lookup, loopbackOnly: loopback }),
        ...(u.protocol === 'https:' && !net.isIP(host) ? { servername: host } : {}),
      }, (res) => {
        signal?.removeEventListener?.('abort', onAbort);
        if (signal) signal.addEventListener('abort', () => res.destroy(signal.reason), { once: true });
        resolve(wrapResponse(res, maxBytes));
      });
      function onAbort() { req.destroy(signal.reason instanceof Error ? signal.reason : new Error('Đã hủy yêu cầu.')); }
      signal?.addEventListener?.('abort', onAbort, { once: true });
      req.on('error', (e) => { signal?.removeEventListener?.('abort', onAbort); reject(e); });
      if (init.body !== undefined && init.body !== null) req.end(init.body);
      else req.end();
    });
  };
}

const defaultFetch = createPinnedFetch();

function getHeaderValue(headers, name) {
  if (!headers) return '';
  if (typeof headers.get === 'function') return headers.get(name) || '';
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return String(v ?? '');
  }
  return '';
}

async function safeFetch(url, options, { protocol, fetcher = defaultFetch, timeoutMs = 60000, signal } = {}) {
  if (typeof fetcher !== 'function') throw new Error('Fetch API không khả dụng.');
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(new Error(`Quá thời gian chờ (${timeoutMs}ms)`)), timeoutMs);
  timer.unref?.();

  try {
    let currentUrl = new URL(url);
    let req = { ...options, redirect: 'manual', signal: ctrl.signal };
    for (let hops = 0; ; hops++) {
      const res = await fetcher(currentUrl.href, req);
      const status = res?.status;
      const loc = REDIRECT_STATUSES.has(status) ? getHeaderValue(res.headers, 'location') : '';
      if (!loc) return res;
      void res.body?.cancel?.().catch?.(() => {});
      if (hops >= MAX_REDIRECTS) throw new Error('Endpoint chuyển hướng quá 5 lần.');

      const nextUrl = new URL(loc, currentUrl);
      if (currentUrl.protocol === 'https:' && nextUrl.protocol === 'http:') {
        throw new Error('Không cho phép chuyển hướng từ HTTPS xuống HTTP.');
      }
      const checkUrl = new URL(nextUrl);
      checkUrl.search = '';
      checkUrl.hash = '';
      const valid = validateAiEndpoint({ protocol, baseUrl: checkUrl.href, requireKeyForRemote: false });
      if (!valid.ok) throw new Error(valid.error);
      if (valid.isLoopback && !isLoopbackHost(currentUrl.hostname)) {
        throw new Error('Không cho phép chuyển hướng từ endpoint từ xa về máy cục bộ.');
      }

      const switchToGet = status === 303 || ((status === 301 || status === 302) && req.method === 'POST');
      const strip = [];
      if (nextUrl.origin !== currentUrl.origin) strip.push(...REDIRECT_CREDENTIAL_HEADERS);
      if (switchToGet) strip.push(...REDIRECT_BODY_HEADERS);
      const headers = Object.fromEntries(
        Object.entries(req.headers || {}).filter(([k]) => !strip.includes(k.toLowerCase())),
      );
      req = { ...req, headers };
      if (switchToGet) {
        req.method = 'GET';
        delete req.body;
      }
      currentUrl = nextUrl;
    }
  } finally {
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  }
}

function authHeaders(protocol, apiKey) {
  const headers = { 'content-type': 'application/json' };
  if (protocol === 'anthropic') {
    headers['anthropic-version'] = ANTHROPIC_VERSION;
    if (apiKey) headers['x-api-key'] = apiKey;
  } else if (protocol === 'gemini') {
    if (apiKey) headers['x-goog-api-key'] = apiKey;
  } else if (apiKey) {
    headers.authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

async function readJsonSafe(res) {
  const text = await res.text();
  if (!text) return { data: null, text: '' };
  try { return { data: JSON.parse(text), text }; } catch { return { data: null, text }; }
}

// Error text returned to the page: the provider's own JSON message, or a short plain-text body.
// HTML pages (e.g. a router admin page) are never echoed; headers never are.
function extractHttpError(status, data, text, apiKey) {
  let detail = data?.error?.message || data?.message || (typeof data?.error === 'string' ? data.error : '');
  if (!detail && typeof text === 'string' && text && !/^\s*</.test(text)) detail = text;
  detail = String(detail || '').slice(0, 200);
  const err = new Error(sanitizeErrorText(detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}`, apiKey));
  err.status = status;
  return err;
}

export async function listModels(cfg, { fetcher = defaultFetch, timeoutMs = 20000, signal } = {}) {
  const ep = validateAiEndpoint({ ...cfg, requireKeyForRemote: true });
  if (!ep.ok) return ep;

  const headers = authHeaders(ep.protocol, ep.apiKey);
  delete headers['content-type'];
  const url = `${ep.baseUrl}/models`;

  try {
    const res = await safeFetch(url, { method: 'GET', headers }, { protocol: ep.protocol, fetcher, timeoutMs, signal });
    const { data, text } = await readJsonSafe(res);
    if (!res.ok) {
      const err = extractHttpError(res.status, data, text, ep.apiKey);
      return { ok: false, code: 'http-error', status: res.status, error: err.message };
    }

    const seen = new Set();
    const models = [];
    const push = (id) => {
      const clean = typeof id === 'string' ? id.trim() : '';
      if (!clean || seen.has(clean)) return;
      seen.add(clean);
      models.push(clean);
    };

    if (ep.protocol === 'gemini') {
      const list = Array.isArray(data?.models) ? data.models : [];
      for (const item of list) {
        const methods = item?.supportedGenerationMethods;
        if (Array.isArray(methods) && !methods.includes('generateContent')) continue;
        push(String(item?.name || '').replace(/^models\//, ''));
      }
    } else {
      const list = Array.isArray(data?.data) ? data.data : (Array.isArray(data) ? data : []);
      for (const item of list) {
        push(typeof item === 'string' ? item : item?.id);
      }
    }

    models.sort((a, b) => a.localeCompare(b));
    return { ok: true, models };
  } catch (err) {
    return { ok: false, code: 'network-error', error: sanitizeErrorText(err, ep.apiKey) };
  }
}

export async function testConnection(cfg, { model = '', fetcher = defaultFetch, timeoutMs = 20000, signal } = {}) {
  const ep = validateAiEndpoint({ ...cfg, requireKeyForRemote: true });
  if (!ep.ok) return ep;

  const started = Date.now();
  const listRes = await listModels(cfg, { fetcher, timeoutMs, signal });
  if (listRes.ok) {
    return {
      ok: true,
      latencyMs: Date.now() - started,
      models: listRes.models,
      modelsCount: listRes.models.length,
    };
  }

  const fallbackModel = String(model || '').trim();
  if (fallbackModel && [404, 405, 501].includes(listRes.status)) {
    try {
      await chatCompletion(cfg, {
        model: fallbackModel,
        messages: [{ role: 'user', content: 'ping' }],
        maxTokens: 8,
        fetcher,
        timeoutMs,
        signal,
      });
      return {
        ok: true,
        latencyMs: Date.now() - started,
        models: [fallbackModel],
        modelsCount: 1,
      };
    } catch (err) {
      return { ok: false, code: 'probe-failed', error: sanitizeErrorText(err, ep.apiKey) };
    }
  }

  return listRes;
}

function safeJsonParse(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try { return JSON.parse(raw); } catch { return {}; }
}

function buildOpenAiBody({ model, messages, systemPrompt, tools, maxTokens }) {
  const out = [];
  if (systemPrompt) out.push({ role: 'system', content: systemPrompt });
  for (const m of messages) {
    if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: m.toolCallId || 'call_0', content: String(m.content ?? '') });
    } else if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length) {
      out.push({
        role: 'assistant',
        content: m.content || null,
        tool_calls: m.toolCalls.map((tc) => ({
          id: tc.id,
          type: 'function',
          function: { name: tc.name, arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments ?? {}) },
        })),
      });
    } else {
      out.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content ?? '') });
    }
  }
  const body = { model, messages: out, max_tokens: maxTokens };
  if (tools.length) {
    body.tools = tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
  }
  return body;
}

function parseOpenAiResponse(data) {
  const choice = data?.choices?.[0] ?? {};
  const msg = choice.message ?? {};
  const text = typeof msg.content === 'string'
    ? msg.content
    : Array.isArray(msg.content) ? msg.content.map((p) => p?.text ?? '').join('') : '';
  const reasoning = typeof msg.reasoning_content === 'string' ? msg.reasoning_content : (typeof msg.reasoning === 'string' ? msg.reasoning : '');
  const toolCalls = Array.isArray(msg.tool_calls)
    ? msg.tool_calls.map((tc, i) => ({
        id: tc.id || `call_${i}`,
        name: tc.function?.name || '',
        arguments: safeJsonParse(tc.function?.arguments),
      })).filter((tc) => tc.name)
    : [];
  const u = data?.usage ?? {};
  const input = Number(u.prompt_tokens) || 0;
  const output = Number(u.completion_tokens) || 0;
  return {
    text,
    reasoning,
    toolCalls,
    usage: { input, output, total: Number(u.total_tokens) || (input + output) },
    finishReason: choice.finish_reason || '',
  };
}

function buildResponsesBody({ model, messages, systemPrompt, tools, maxTokens }) {
  const input = [];
  for (const m of messages) {
    if (m.role === 'tool') {
      input.push({ type: 'function_call_output', call_id: m.toolCallId || 'call_0', output: String(m.content ?? '') });
    } else if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length) {
      if (m.content) input.push({ role: 'assistant', content: String(m.content) });
      for (const tc of m.toolCalls) {
        input.push({
          type: 'function_call',
          call_id: tc.id,
          name: tc.name,
          arguments: typeof tc.arguments === 'string' ? tc.arguments : JSON.stringify(tc.arguments ?? {}),
        });
      }
    } else {
      input.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content ?? '') });
    }
  }
  const body = { model, input, max_output_tokens: maxTokens };
  if (systemPrompt) body.instructions = systemPrompt;
  if (tools.length) {
    body.tools = tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters }));
  }
  return body;
}

function parseResponsesResponse(data) {
  let text = typeof data?.output_text === 'string' ? data.output_text : '';
  const reasoningParts = [];
  const toolCalls = [];
  const outputs = Array.isArray(data?.output) ? data.output : [];
  if (!text) {
    const textParts = [];
    for (const item of outputs) {
      if (item?.type === 'message' && Array.isArray(item.content)) {
        for (const c of item.content) {
          if (typeof c?.text === 'string') textParts.push(c.text);
        }
      }
    }
    text = textParts.join('');
  }
  for (const item of outputs) {
    if (item?.type === 'reasoning' && Array.isArray(item.summary)) {
      for (const s of item.summary) if (typeof s?.text === 'string') reasoningParts.push(s.text);
    } else if (item?.type === 'function_call' && item.name) {
      toolCalls.push({
        id: item.call_id || item.id || `call_${toolCalls.length}`,
        name: item.name,
        arguments: safeJsonParse(item.arguments),
      });
    }
  }
  const u = data?.usage ?? {};
  const input = Number(u.input_tokens) || 0;
  const output = Number(u.output_tokens) || 0;
  return {
    text,
    reasoning: reasoningParts.join('\n'),
    toolCalls,
    usage: { input, output, total: Number(u.total_tokens) || (input + output) },
    finishReason: data?.status || '',
  };
}

function buildAnthropicBody({ model, messages, systemPrompt, tools, maxTokens }) {
  const out = [];
  for (const m of messages) {
    if (m.role === 'tool') {
      const block = { type: 'tool_result', tool_use_id: m.toolCallId || 'call_0', content: String(m.content ?? '') };
      const prev = out[out.length - 1];
      if (prev && prev.role === 'user' && Array.isArray(prev.content) && prev.content[0]?.type === 'tool_result') {
        prev.content.push(block);
      } else {
        out.push({ role: 'user', content: [block] });
      }
    } else if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length) {
      const blocks = [];
      if (m.content) blocks.push({ type: 'text', text: String(m.content) });
      for (const tc of m.toolCalls) {
        blocks.push({ type: 'tool_use', id: tc.id, name: tc.name, input: safeJsonParse(tc.arguments) });
      }
      out.push({ role: 'assistant', content: blocks });
    } else {
      out.push({ role: m.role === 'assistant' ? 'assistant' : 'user', content: String(m.content ?? '') });
    }
  }
  const body = { model, max_tokens: maxTokens, messages: out };
  if (systemPrompt) body.system = systemPrompt;
  if (tools.length) {
    body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
  }
  return body;
}

function parseAnthropicResponse(data) {
  const blocks = Array.isArray(data?.content) ? data.content : [];
  const textParts = [];
  const reasoningParts = [];
  const toolCalls = [];
  for (const b of blocks) {
    if (b?.type === 'text' && typeof b.text === 'string') textParts.push(b.text);
    else if (b?.type === 'thinking' && typeof b.thinking === 'string') reasoningParts.push(b.thinking);
    else if (b?.type === 'tool_use' && b.name) {
      toolCalls.push({ id: b.id || `call_${toolCalls.length}`, name: b.name, arguments: safeJsonParse(b.input) });
    }
  }
  const u = data?.usage ?? {};
  const input = (Number(u.input_tokens) || 0) + (Number(u.cache_read_input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
  const output = Number(u.output_tokens) || 0;
  return {
    text: textParts.join(''),
    reasoning: reasoningParts.join('\n'),
    toolCalls,
    usage: { input, output, total: input + output },
    finishReason: data?.stop_reason || '',
  };
}

function buildGeminiBody({ messages, systemPrompt, tools, maxTokens }) {
  const contents = [];
  for (const m of messages) {
    if (m.role === 'tool') {
      const part = {
        functionResponse: {
          name: m.toolName || 'tool',
          response: { output: String(m.content ?? '') },
        },
      };
      const prev = contents[contents.length - 1];
      if (prev && prev.role === 'user' && prev.parts?.[0]?.functionResponse) prev.parts.push(part);
      else contents.push({ role: 'user', parts: [part] });
    } else if (m.role === 'assistant' && Array.isArray(m.toolCalls) && m.toolCalls.length) {
      const parts = [];
      if (m.content) parts.push({ text: String(m.content) });
      for (const tc of m.toolCalls) {
        parts.push({ functionCall: { name: tc.name, args: safeJsonParse(tc.arguments) } });
      }
      contents.push({ role: 'model', parts });
    } else {
      contents.push({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(m.content ?? '') }] });
    }
  }
  const body = { contents, generationConfig: { maxOutputTokens: maxTokens } };
  if (systemPrompt) body.systemInstruction = { parts: [{ text: systemPrompt }] };
  if (tools.length) {
    body.tools = [{
      functionDeclarations: tools.map((t) => ({ name: t.name, description: t.description, parameters: t.parameters })),
    }];
  }
  return body;
}

function parseGeminiResponse(data) {
  const cand = data?.candidates?.[0] ?? {};
  const parts = Array.isArray(cand.content?.parts) ? cand.content.parts : [];
  const textParts = [];
  const reasoningParts = [];
  const toolCalls = [];
  for (const p of parts) {
    if (p?.thought && typeof p.text === 'string') reasoningParts.push(p.text);
    else if (typeof p?.text === 'string') textParts.push(p.text);
    else if (p?.functionCall?.name) {
      toolCalls.push({
        id: `call_${toolCalls.length}`,
        name: p.functionCall.name,
        arguments: safeJsonParse(p.functionCall.args),
      });
    }
  }
  const u = data?.usageMetadata ?? {};
  const input = Number(u.promptTokenCount) || 0;
  const output = Number(u.candidatesTokenCount) || 0;
  return {
    text: textParts.join(''),
    reasoning: reasoningParts.join('\n'),
    toolCalls,
    usage: { input, output, total: Number(u.totalTokenCount) || (input + output) },
    finishReason: cand.finishReason || '',
  };
}

export async function chatCompletion(cfg, {
  model,
  messages = [],
  systemPrompt = '',
  tools = [],
  maxTokens = 4096,
  signal,
  fetcher = defaultFetch,
  timeoutMs = 120000,
} = {}) {
  const ep = validateAiEndpoint({ ...cfg, requireKeyForRemote: true });
  if (!ep.ok) throw new Error(ep.error);
  const cleanModel = String(model || '').trim();
  if (!cleanModel) throw new Error('Thiếu tên model.');

  let url;
  let body;
  if (ep.protocol === 'openai') {
    url = `${ep.baseUrl}/chat/completions`;
    body = buildOpenAiBody({ model: cleanModel, messages, systemPrompt, tools, maxTokens });
  } else if (ep.protocol === 'openai-responses') {
    url = `${ep.baseUrl}/responses`;
    body = buildResponsesBody({ model: cleanModel, messages, systemPrompt, tools, maxTokens });
  } else if (ep.protocol === 'anthropic') {
    url = `${ep.baseUrl}/messages`;
    body = buildAnthropicBody({ model: cleanModel, messages, systemPrompt, tools, maxTokens });
  } else {
    url = `${ep.baseUrl}/models/${encodeURIComponent(cleanModel)}:generateContent`;
    body = buildGeminiBody({ messages, systemPrompt, tools, maxTokens });
  }

  const headers = authHeaders(ep.protocol, ep.apiKey);
  const res = await safeFetch(url, { method: 'POST', headers, body: JSON.stringify(body) }, { protocol: ep.protocol, fetcher, timeoutMs, signal });
  const { data, text } = await readJsonSafe(res);
  if (!res.ok) throw extractHttpError(res.status, data, text, ep.apiKey);

  if (ep.protocol === 'openai') return parseOpenAiResponse(data);
  if (ep.protocol === 'openai-responses') return parseResponsesResponse(data);
  if (ep.protocol === 'anthropic') return parseAnthropicResponse(data);
  return parseGeminiResponse(data);
}

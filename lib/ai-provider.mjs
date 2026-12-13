// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/ai-provider.mjs (endpoint validation & multi-protocol AI client)
import http from 'node:http';
import https from 'node:https';
import dns from 'node:dns';
import net from 'node:net';
import { createHash } from 'node:crypto';
import { isRetryableHttpStatus, isRetryableNetworkError, computeBackoffMs, sleepAbortable } from './ai-retry.mjs';
import { normalizeServiceTier, sanitizeCustomHeaders } from './model-meta.mjs';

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

function redactErrorKey(message, apiKey) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : '';
  return key.length >= 4 ? message.split(key).join('[REDACTED]') : message;
}

export function sanitizeErrorText(raw, apiKey = '') {
  const msg = raw instanceof Error ? raw.message : String(raw || 'Request failed');
  return redactErrorKey(msg, apiKey).replace(/[\r\n]+/g, ' ').trim().slice(0, 400) || 'Request failed';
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
export const MAX_STREAM_BYTES = 16 * 1024 * 1024;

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
    body: {
      cancel: async () => { res.destroy(); },
      [Symbol.asyncIterator]() {
        if (consumed) throw new Error('Body đã được đọc.');
        consumed = true;
        return res[Symbol.asyncIterator]();
      },
    },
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

async function safeFetchGuarded(url, options, { protocol, fetcher = defaultFetch, timeoutMs = 60000, signal, stripCrossOriginHeaders = [] } = {}) {
  if (typeof fetcher !== 'function') throw new Error('Fetch API không khả dụng.');
  const ctrl = new AbortController();
  const onAbort = () => ctrl.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) ctrl.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => ctrl.abort(new Error(`Quá thời gian chờ (${timeoutMs}ms)`)), timeoutMs);
  timer.unref?.();
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    clearTimeout(timer);
    if (signal) signal.removeEventListener('abort', onAbort);
  };

  try {
    let currentUrl = new URL(url);
    let req = { ...options, redirect: 'manual', signal: ctrl.signal };
    for (let hops = 0; ; hops++) {
      const res = await fetcher(currentUrl.href, req);
      const status = res?.status;
      const loc = REDIRECT_STATUSES.has(status) ? getHeaderValue(res.headers, 'location') : '';
      if (!loc) return { res, signal: ctrl.signal, release };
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
      if (nextUrl.origin !== currentUrl.origin) {
        if (String(req.method).toUpperCase() === 'POST' && !switchToGet) {
          throw new Error('Không cho phép chuyển hướng POST sang origin khác (cross-origin): bảo vệ nội dung hội thoại.');
        }
        strip.push(...REDIRECT_CREDENTIAL_HEADERS, 'session-id', 'thread-id', ...stripCrossOriginHeaders.map((k) => String(k).toLowerCase()));
      }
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
  } catch (err) {
    release();
    throw err;
  }
}

async function safeFetch(url, options, opts = {}) {
  const { res, release } = await safeFetchGuarded(url, options, opts);
  release();
  return res;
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

function applyCustomHeaders(headers, customHeaders) {
  const clean = sanitizeCustomHeaders(customHeaders);
  const added = [];
  for (const [k, v] of Object.entries(clean)) {
    if (Object.hasOwn(headers, k)) continue;
    headers[k] = v;
    added.push(k);
  }
  return added;
}

async function readJsonSafe(res, { signal, timeoutMs } = {}) {
  const cancelBody = () => { void res?.body?.cancel?.().catch?.(() => {}); };
  if (signal?.aborted) {
    cancelBody();
    throw (signal.reason instanceof Error ? signal.reason : new Error('Đã hủy yêu cầu.'));
  }
  const text = await new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      cancelBody();
      reject(err);
    };
    const onAbort = () => {
      fail(signal.reason instanceof Error ? signal.reason : new Error('Đã hủy yêu cầu.'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    else if (Number.isFinite(timeoutMs) && timeoutMs > 0) {
      timer = setTimeout(() => {
        fail(new Error(`Quá thời gian chờ (${timeoutMs}ms)`));
      }, timeoutMs);
      timer.unref?.();
    }
    Promise.resolve().then(() => res.text()).then(
      (val) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      },
      (err) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(err);
      },
    );
  });
  if (!text) return { data: null, text: '' };
  try { return { data: JSON.parse(text), text }; } catch { return { data: null, text }; }
}

// Error text returned to the page: the provider's own JSON message, or a short plain-text body.
// HTML pages (e.g. a router admin page) are never echoed; headers never are.
function extractHttpError(status, data, text, apiKey) {
  let detail = data?.error?.message || data?.message || (typeof data?.error === 'string' ? data.error : '');
  if (!detail && typeof text === 'string' && text && !/^\s*</.test(text)) detail = text;
  // Redact before shortening the detail, so the cutoff can't split a key.
  detail = redactErrorKey(String(detail || ''), apiKey).slice(0, 200);
  const err = new Error(sanitizeErrorText(detail ? `HTTP ${status}: ${detail}` : `HTTP ${status}`, apiKey));
  err.status = status;
  return err;
}

export async function listModels(cfg, {
  fetcher = defaultFetch, timeoutMs = 20000, signal, autoRetry = true, allowCustomHeaders = true,
  maxTransientRetries = 2, sleepFn = sleepAbortable, randomFn = Math.random,
} = {}) {
  const ep = validateAiEndpoint({ ...cfg, requireKeyForRemote: true });
  if (!ep.ok) return ep;
  const headers = authHeaders(ep.protocol, ep.apiKey);
  delete headers['content-type'];
  const customHeaderKeys = allowCustomHeaders !== false ? applyCustomHeaders(headers, cfg?.customHeaders) : [];
  const url = `${ep.baseUrl}/models`;
  const effTimeoutMs = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 20000;
  const deadline = Date.now() + effTimeoutMs;
  const retryLimit = autoRetry !== false ? maxTransientRetries : 0;
  try {
    for (let retries = 0; ; retries++) {
      let fetched = null;
      let failure;
      let retryAfterHeader = '';
      try {
        if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) throw new Error('Quá thời gian chờ.');
        fetched = await safeFetchGuarded(url, { method: 'GET', headers }, { protocol: ep.protocol, fetcher, timeoutMs: remainingMs, signal, stripCrossOriginHeaders: customHeaderKeys });
        retryAfterHeader = getHeaderValue(fetched.res.headers, 'retry-after');
        const { res, signal: guardSig } = fetched;
        const { data, text } = await readJsonSafe(res, { signal: guardSig });
        if (!res.ok) throw extractHttpError(res.status, data, text, ep.apiKey);
        const seen = new Set();
        const models = [];
        const modelMeta = {};
        const extractCtx = (item) => {
          if (!item || typeof item !== 'object') return 0;
          const raw = item.context_length ?? item.max_model_len ?? item.context_window ?? item.max_context_length ?? item.inputTokenLimit ?? item.input_token_limit;
          const n = Number(raw);
          return Number.isFinite(n) && n >= 1024 && n <= 10_000_000 ? Math.round(n) : 0;
        };
        const push = (id, item = null) => {
          const clean = typeof id === 'string' ? id.trim() : '';
          if (!clean || seen.has(clean)) return;
          seen.add(clean);
          models.push(clean);
          const cw = extractCtx(item);
          if (cw > 0) modelMeta[clean] = { contextWindow: cw };
        };

        if (ep.protocol === 'gemini') {
          const list = Array.isArray(data?.models) ? data.models : [];
          for (const item of list) {
            const methods = item?.supportedGenerationMethods;
            if (Array.isArray(methods) && !methods.includes('generateContent')) continue;
            push(String(item?.name || '').replace(/^models\//, ''), item);
          }
        } else {
          const list = Array.isArray(data?.data) ? data.data : (Array.isArray(data) ? data : []);
          for (const item of list) {
            push(typeof item === 'string' ? item : item?.id, typeof item === 'object' ? item : null);
          }
        }

        models.sort((a, b) => a.localeCompare(b));
        return Object.keys(modelMeta).length ? { ok: true, models, modelMeta } : { ok: true, models };
      } catch (err) {
        // A failed error-body read must not turn a permanent HTTP status into a network retry.
        failure = fetched && !fetched.res.ok && err?.status == null && isRetryableNetworkError(err)
          ? Object.assign(new Error(err.message, { cause: err }), { status: fetched.res.status }) : err;
      } finally {
        try { await fetched?.res?.body?.cancel?.(); } catch { /* already consumed/closed */ }
        fetched?.release();
      }
      const delayMs = computeBackoffMs(retries, { retryAfterHeader, random: randomFn });
      if (retries >= retryLimit || signal?.aborted ||
          !(isRetryableHttpStatus(failure?.status) || isRetryableNetworkError(failure)) ||
          deadline - Date.now() <= delayMs + 250) throw failure;
      await sleepFn(delayMs, signal);
    }
  } catch (err) {
    return { ok: false, code: err?.status ? 'http-error' : 'network-error',
      ...(err?.status ? { status: err.status } : {}), error: sanitizeErrorText(err, ep.apiKey) };
  }
}

export async function testConnection(cfg, { model = '', fetcher = defaultFetch, timeoutMs = 20000, signal, autoRetry = true, allowCustomHeaders = true, stream } = {}) {
  const ep = validateAiEndpoint({ ...cfg, requireKeyForRemote: true });
  if (!ep.ok) return ep;

  const started = Date.now();
  const listRes = await listModels(cfg, { fetcher, timeoutMs, signal, autoRetry, allowCustomHeaders });
  if (listRes.ok) {
    return {
      ok: true,
      latencyMs: Date.now() - started,
      models: listRes.models,
      modelsCount: listRes.models.length,
      ...(listRes.modelMeta ? { modelMeta: listRes.modelMeta } : {}),
    };
  }

  const fallbackModel = String(model || '').trim();
  if (fallbackModel && [404, 405, 501].includes(listRes.status)) {
    try {
      await chatCompletion(cfg, {
        model: fallbackModel,
        messages: [{ role: 'user', content: 'ping' }],
        maxTokens: 8,
        autoRetry,
        allowCustomHeaders,
        stream,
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

function normalizeCacheKey(raw) {
  const clean = typeof raw === 'string' ? raw.replace(/[\r\n\x00-\x1f\x7f]/g, '').trim() : '';
  if (!clean) return '';
  return clean.length <= 64 ? clean : createHash('sha256').update(clean).digest('hex');
}

function extractOpenAiCacheRead(u) {
  if (!u || typeof u !== 'object') return 0;
  const raw = u.prompt_tokens_details?.cached_tokens ?? u.input_tokens_details?.cached_tokens ?? u.prompt_cache_hit_tokens;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function buildUsage(input, output, total, cacheRead = 0) {
  const inTok = Number(input) || 0;
  const outTok = Number(output) || 0;
  const totTok = Number(total) || (inTok + outTok);
  const cached = Number.isFinite(Number(cacheRead)) && Number(cacheRead) > 0 ? Math.floor(Number(cacheRead)) : 0;
  return cached > 0
    ? { input: inTok, output: outTok, total: totTok, cacheRead: cached }
    : { input: inTok, output: outTok, total: totTok };
}

function buildOpenAiBody({
  model,
  messages,
  systemPrompt,
  tools,
  toolChoice = '',
  maxTokens,
  thinkingLevel = '',
  thinkingStyle = 'auto',
  stream = false,
  includeUsage = true,
  promptCacheKey = '',
}) {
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
  if (promptCacheKey) body.prompt_cache_key = promptCacheKey;
  if (stream) {
    body.stream = true;
    if (includeUsage !== false) body.stream_options = { include_usage: true };
  }
  if (tools.length) {
    body.tools = tools.map((t) => ({
      type: 'function',
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    if (toolChoice === 'none') body.tool_choice = 'none';
  }
  const lvl = String(thinkingLevel || '').trim().toLowerCase();
  const effStyle = thinkingStyle === 'auto' ? (/qwen|qwq/i.test(model) ? 'qwen' : 'openai') : thinkingStyle;
  if (lvl && effStyle !== 'none') {
    if (effStyle === 'qwen') {
      if (lvl === 'off') {
        body.chat_template_kwargs = { enable_thinking: false };
      } else if (['low', 'medium', 'high', 'xhigh'].includes(lvl)) {
        body.chat_template_kwargs = { enable_thinking: true };
        body.reasoning_effort = lvl === 'xhigh' ? 'high' : lvl;
      }
    } else if (effStyle === 'openai') {
      if (lvl === 'off') {
        body.reasoning_effort = 'none';
      } else if (['low', 'medium', 'high', 'xhigh'].includes(lvl)) {
        body.reasoning_effort = lvl === 'xhigh' ? 'high' : lvl;
      }
    }
  }
  return body;
}

function openStreamSource(body) {
  if (body && typeof body.getReader === 'function') {
    const reader = body.getReader();
    return {
      next: () => reader.read(),
      async close(cancelStream) {
        if (cancelStream) await reader.cancel().catch(() => {});
        try { reader.releaseLock(); } catch {}
      },
    };
  }
  if (body && typeof body[Symbol.asyncIterator] === 'function') {
    const iter = body[Symbol.asyncIterator]();
    return {
      next: () => iter.next(),
      async close(cancelStream) {
        if (cancelStream) {
          await iter.return?.().catch(() => {});
          await body.cancel?.().catch(() => {});
        }
      },
    };
  }
  return null;
}

function nextChunkWithTimeout(readFn, { signal, idleTimeoutMs }) {
  if (signal?.aborted) {
    return Promise.reject(signal.reason instanceof Error ? signal.reason : new Error('Đã hủy yêu cầu.'));
  }
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      signal?.removeEventListener?.('abort', onAbort);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const onAbort = () => {
      fail(signal.reason instanceof Error ? signal.reason : new Error('Đã hủy yêu cầu.'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
    if (Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0) {
      timer = setTimeout(() => {
        fail(new Error(`Stream không có dữ liệu quá ${idleTimeoutMs}ms`));
      }, idleTimeoutMs);
      timer.unref?.();
    }
    Promise.resolve().then(readFn).then(
      (res) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(res);
      },
      (err) => fail(err),
    );
  });
}

function chunkByteLength(chunk) {
  if (typeof chunk === 'string') return Buffer.byteLength(chunk, 'utf8');
  return chunk?.byteLength ?? 0;
}

function extractTextContent(content) {
  if (typeof content === 'string') return content;
  return Array.isArray(content) ? content.map((p) => p?.text ?? '').join('') : '';
}

async function readOpenAiSseFromSource(source, {
  signal,
  idleTimeoutMs = 60000,
  maxBytes = MAX_STREAM_BYTES,
  apiKey = '',
  onDelta,
  initialChunk,
} = {}) {
  const decoder = new TextDecoder('utf-8', { stream: true });
  let buffer = '';
  let text = '';
  let reasoning = '';
  let finishReason = '';
  let usage = { input: 0, output: 0, total: 0 };
  let firstTokenAt = null;
  let totalBytes = 0;
  let sseDone = false;
  let streamEnded = false;
  const toolCallMap = new Map();

  const emitDelta = (changed) => {
    if (!changed || typeof onDelta !== 'function') return;
    try {
      onDelta({ text, reasoning, usage: { ...usage }, firstTokenAt });
    } catch {
      // Ignore callback errors so stream processing completes cleanly.
    }
  };

  const processLine = (rawLine) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!line || !line.startsWith('data:')) return;
    const raw = line.slice(5).trim();
    if (!raw) return;
    if (raw === '[DONE]') {
      sseDone = true;
      return;
    }
    let payload;
    try { payload = JSON.parse(raw); } catch { return; }
    if (!payload || typeof payload !== 'object') return;

    if (payload.error) {
      const fallback = typeof payload.error === 'object' ? JSON.stringify(payload.error) : '';
      throw extractHttpError(500, payload, fallback, apiKey);
    }

    let textChanged = false;
    let reasoningChanged = false;
    let usageChanged = false;
    let toolCallsChanged = false;

    if (payload.usage && typeof payload.usage === 'object') {
      const u = payload.usage;
      usage = buildUsage(u.prompt_tokens, u.completion_tokens, u.total_tokens, extractOpenAiCacheRead(u));
      usageChanged = true;
    }

    const choice = Array.isArray(payload.choices) ? payload.choices[0] : null;
    if (choice && typeof choice === 'object') {
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const delta = choice.delta || choice.message;
      if (delta && typeof delta === 'object') {
        const tChunk = extractTextContent(delta.content);
        if (tChunk) {
          text += tChunk;
          textChanged = true;
          if (firstTokenAt === null) firstTokenAt = Date.now();
        }
        const rChunk = typeof delta.reasoning_content === 'string'
          ? delta.reasoning_content
          : typeof delta.reasoning === 'string'
            ? delta.reasoning
            : typeof delta.thinking === 'string'
              ? delta.thinking
              : '';
        if (rChunk) {
          reasoning += rChunk;
          reasoningChanged = true;
          if (firstTokenAt === null) firstTokenAt = Date.now();
        }
        if (Array.isArray(delta.tool_calls)) {
          for (const tc of delta.tool_calls) {
            if (!tc || typeof tc !== 'object') continue;
            toolCallsChanged = true;
            const idx = Number.isInteger(tc.index) && tc.index >= 0 ? tc.index : toolCallMap.size;
            let entry = toolCallMap.get(idx);
            if (!entry) {
              entry = { id: '', name: '', arguments: '' };
              toolCallMap.set(idx, entry);
            }
            if (typeof tc.id === 'string' && tc.id) entry.id = tc.id;
            if (typeof tc.function?.name === 'string' && tc.function.name) entry.name = tc.function.name;
            if (typeof tc.function?.arguments === 'string') entry.arguments += tc.function.arguments;
            else if (tc.function?.arguments && typeof tc.function.arguments === 'object') {
              entry.arguments = JSON.stringify(tc.function.arguments);
            }
          }
          if (delta.tool_calls.length && firstTokenAt === null) firstTokenAt = Date.now();
        }
      }
    }

    emitDelta(textChanged || reasoningChanged || usageChanged || toolCallsChanged);
  };

  const pushChunk = (chunk, flush = false) => {
    if (chunk !== undefined && chunk !== null) {
      totalBytes += chunkByteLength(chunk);
      if (totalBytes > maxBytes) {
        throw new Error(`Stream vượt quá giới hạn ${Math.max(1, Math.round(maxBytes / 1024))} KB.`);
      }
      buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    }
    if (flush) buffer += decoder.decode();

    const lines = buffer.split('\n');
    buffer = flush ? '' : (lines.pop() ?? '');
    for (const line of lines) {
      processLine(line);
      if (sseDone) break;
    }
  };

  try {
    if (signal?.aborted) {
      throw (signal.reason instanceof Error ? signal.reason : new Error('Đã hủy yêu cầu.'));
    }
    if (initialChunk !== undefined && initialChunk !== null) {
      pushChunk(initialChunk, false);
    }
    while (!sseDone) {
      const { value, done } = await nextChunkWithTimeout(() => source.next(), { signal, idleTimeoutMs });
      if (done) {
        streamEnded = true;
        pushChunk(null, true);
        break;
      }
      if (value !== undefined && value !== null) pushChunk(value, false);
    }
  } finally {
    await source.close(!streamEnded);
  }

  const toolCalls = [...toolCallMap.entries()]
    .sort(([a], [b]) => a - b)
    .map(([idx, tc]) => ({
      id: tc.id || `call_${idx}`,
      name: tc.name,
      arguments: safeJsonParse(tc.arguments),
    }))
    .filter((tc) => tc.name);

  return {
    text,
    reasoning,
    toolCalls,
    usage,
    finishReason,
    ...(firstTokenAt !== null ? { firstTokenAt } : {}),
  };
}

/**
 * Read and parse an OpenAI-compatible Server-Sent Events (SSE) stream.
 * Supports Web ReadableStream and Node AsyncIterable bodies with idle timeout and byte cap.
 */
export async function readOpenAiSse(res, {
  signal,
  idleTimeoutMs = 60000,
  maxBytes = MAX_STREAM_BYTES,
  apiKey = '',
  onDelta,
  initialChunk,
} = {}) {
  const source = openStreamSource(res?.body);
  if (!source) throw new Error('Phản hồi SSE không có stream body.');
  return readOpenAiSseFromSource(source, { signal, idleTimeoutMs, maxBytes, apiKey, onDelta, initialChunk });
}

async function peekStreamPrefix(source, { signal, idleTimeoutMs, maxBytes }) {
  const chunks = [];
  const decoder = new TextDecoder('utf-8');
  let totalBytes = 0;
  let prefixChars = 0;
  let streamEnded = false;
  while (prefixChars < 6) {
    const { value, done } = await nextChunkWithTimeout(() => source.next(), { signal, idleTimeoutMs });
    if (done) { streamEnded = true; break; }
    if (value === undefined || value === null) continue;
    const chunk = typeof value === 'string' ? Buffer.from(value, 'utf8') : Buffer.from(value);
    totalBytes += chunk.length;
    if (totalBytes > maxBytes) throw new Error(`Stream vượt quá giới hạn ${Math.max(1, Math.round(maxBytes / 1024))} KB.`);
    chunks.push(chunk);
    prefixChars += decoder.decode(chunk, { stream: true }).replace(/\s/g, '').length;
  }
  return { firstChunk: Buffer.concat(chunks), totalBytes, streamEnded };
}

async function readOpenAiResponse(res, { useStream, signal, jsonSignal, onStreamStart, idleTimeoutMs, maxBytes, apiKey, onDelta }) {
  const contentType = getHeaderValue(res.headers, 'content-type').toLowerCase();
  const hasStreamBody = Boolean(res?.body && (typeof res.body.getReader === 'function' || typeof res.body[Symbol.asyncIterator] === 'function'));

  if (useStream && contentType.includes('text/event-stream')) {
    onStreamStart?.();
    return readOpenAiSse(res, { signal, idleTimeoutMs, maxBytes, apiKey, onDelta });
  }
  if (!useStream || contentType.includes('application/json') || !hasStreamBody) {
    const { data } = await readJsonSafe(res, { signal: jsonSignal || signal });
    return parseOpenAiResponse(data);
  }

  // Readable stream without explicit JSON/SSE content-type: accumulate a split-safe prefix.
  onStreamStart?.();
  const source = openStreamSource(res.body);
  let totalBytes = 0;
  let streamEnded = false;
  let handoffToSse = false;
  try {
    const peek = await peekStreamPrefix(source, { signal, idleTimeoutMs, maxBytes });
    const { firstChunk } = peek;
    totalBytes = peek.totalBytes;
    streamEnded = peek.streamEnded;
    const trimmed = firstChunk.toString('utf8').trimStart();
    if (trimmed.startsWith('data:') || trimmed.startsWith(':') || trimmed.startsWith('event:') || trimmed.startsWith('id:') || trimmed.startsWith('retry:')) {
      handoffToSse = true;
      return await readOpenAiSseFromSource(source, {
        signal,
        idleTimeoutMs,
        maxBytes,
        apiKey,
        onDelta,
        initialChunk: firstChunk,
      });
    }

    const decoder = new TextDecoder('utf-8', { stream: true });
    let fullText = decoder.decode(firstChunk, { stream: !streamEnded });
    while (!streamEnded) {
      const { value, done } = await nextChunkWithTimeout(() => source.next(), { signal, idleTimeoutMs });
      if (done) {
        streamEnded = true;
        fullText += decoder.decode();
        break;
      }
      if (value === undefined || value === null) continue;
      totalBytes += chunkByteLength(value);
      if (totalBytes > maxBytes) {
        throw new Error(`Stream vượt quá giới hạn ${Math.max(1, Math.round(maxBytes / 1024))} KB.`);
      }
      fullText += typeof value === 'string' ? value : decoder.decode(value, { stream: true });
    }
    let data = null;
    try { data = fullText ? JSON.parse(fullText) : null; } catch { data = null; }
    return parseOpenAiResponse(data);
  } finally {
    if (!handoffToSse) await source.close(!streamEnded);
  }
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
  return {
    text,
    reasoning,
    toolCalls,
    usage: buildUsage(u.prompt_tokens, u.completion_tokens, u.total_tokens, extractOpenAiCacheRead(u)),
    finishReason: choice.finish_reason || '',
  };
}

function buildResponsesBody({
  model,
  messages,
  systemPrompt,
  tools,
  toolChoice = '',
  maxTokens,
  thinkingLevel = '',
  thinkingStyle = 'auto',
  promptCacheKey = '',
  stream = false,
  serviceTier = '',
  allowXhigh = true,
}) {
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
  if (stream) body.stream = true;
  if (systemPrompt) body.instructions = systemPrompt;
  if (promptCacheKey) body.prompt_cache_key = promptCacheKey;
  const cleanTier = normalizeServiceTier(serviceTier);
  if (cleanTier) body.service_tier = cleanTier;
  if (tools.length) {
    body.tools = tools.map((t) => ({ type: 'function', name: t.name, description: t.description, parameters: t.parameters }));
    if (toolChoice === 'none') body.tool_choice = 'none';
  }
  const lvl = String(thinkingLevel || '').trim().toLowerCase();
  if (thinkingStyle !== 'none' && ['low', 'medium', 'high', 'xhigh'].includes(lvl)) {
    body.reasoning = { effort: (lvl === 'xhigh' && !allowXhigh) ? 'high' : lvl };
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
    } else if (item?.type === 'function_call' && item.name && item.status !== 'incomplete') {
      toolCalls.push({
        id: item.call_id || item.id || `call_${toolCalls.length}`,
        name: item.name,
        arguments: safeJsonParse(item.arguments),
      });
    }
  }
  const u = data?.usage ?? {};
  return {
    text,
    reasoning: reasoningParts.join('\n'),
    toolCalls,
    usage: buildUsage(u.input_tokens, u.output_tokens, u.total_tokens, extractOpenAiCacheRead(u)),
    finishReason: data?.status || '',
  };
}

async function readResponsesSseFromSource(source, {
  signal,
  idleTimeoutMs = 60000,
  maxBytes = MAX_STREAM_BYTES,
  apiKey = '',
  onDelta,
  initialChunk,
} = {}) {
  const decoder = new TextDecoder('utf-8', { stream: true });
  let buffer = '';
  let text = '';
  let reasoning = '';
  let finishReason = '';
  let usage = { input: 0, output: 0, total: 0 };
  let firstTokenAt = null;
  let totalBytes = 0;
  let sseDone = false;
  let streamEnded = false;
  let completedResponse = null;
  const toolCallMap = new Map();
  const itemIdToIndex = new Map();

  const emitDelta = (changed) => {
    if (!changed || typeof onDelta !== 'function') return;
    try {
      onDelta({ text, reasoning, usage: { ...usage }, firstTokenAt });
    } catch {
      // Ignore callback errors so stream processing completes cleanly.
    }
  };

  const ensureToolEntry = (idx, itemId = '') => {
    let key = Number.isInteger(idx) && idx >= 0 ? idx : (itemId && itemIdToIndex.has(itemId) ? itemIdToIndex.get(itemId) : toolCallMap.size);
    if (itemId) itemIdToIndex.set(itemId, key);
    let entry = toolCallMap.get(key);
    if (!entry) {
      entry = { id: '', name: '', arguments: '' };
      toolCallMap.set(key, entry);
    }
    return entry;
  };

  const processLine = (rawLine) => {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine;
    if (!line || !line.startsWith('data:')) return;
    const raw = line.slice(5).trim();
    if (!raw) return;
    if (raw === '[DONE]') {
      sseDone = true;
      return;
    }
    let payload;
    try { payload = JSON.parse(raw); } catch { return; }
    if (!payload || typeof payload !== 'object') return;

    const evType = typeof payload.type === 'string' ? payload.type : '';
    if (evType === 'error' || payload.error) {
      const errObj = payload.error || payload;
      const fallback = typeof errObj === 'object' ? JSON.stringify(errObj) : String(errObj);
      throw extractHttpError(500, { error: errObj }, fallback, apiKey);
    }
    if (evType === 'response.failed') {
      const errObj = payload.response?.error || payload.error || { message: 'Response failed' };
      const fallback = typeof errObj === 'object' ? JSON.stringify(errObj) : String(errObj);
      throw extractHttpError(500, { error: errObj }, fallback, apiKey);
    }

    let changed = false;
    if (evType === 'response.output_text.delta' && typeof payload.delta === 'string' && payload.delta) {
      text += payload.delta;
      if (firstTokenAt === null) firstTokenAt = Date.now();
      changed = true;
    } else if (evType === 'response.output_text.done' && typeof payload.text === 'string' && !text) {
      text = payload.text;
      if (firstTokenAt === null) firstTokenAt = Date.now();
      changed = true;
    } else if ((evType === 'response.reasoning_summary_text.delta' || evType === 'response.reasoning_text.delta') && typeof payload.delta === 'string' && payload.delta) {
      reasoning += payload.delta;
      if (firstTokenAt === null) firstTokenAt = Date.now();
      changed = true;
    } else if (evType === 'response.output_item.added' && payload.item?.type === 'function_call') {
      const item = payload.item;
      const entry = ensureToolEntry(payload.output_index, item.id || '');
      entry.status = item.status;
      if (item.call_id || item.id) entry.id = item.call_id || item.id;
      if (item.name) entry.name = item.name;
      if (typeof item.arguments === 'string' && item.arguments) entry.arguments = item.arguments;
      if (firstTokenAt === null) firstTokenAt = Date.now();
      changed = true;
    } else if (evType === 'response.function_call_arguments.delta' && typeof payload.delta === 'string') {
      const entry = ensureToolEntry(payload.output_index, payload.item_id || '');
      entry.arguments += payload.delta;
      if (firstTokenAt === null) firstTokenAt = Date.now();
      changed = true;
    } else if (evType === 'response.function_call_arguments.done') {
      const entry = ensureToolEntry(payload.output_index, payload.item_id || '');
      if (typeof payload.name === 'string' && payload.name) entry.name = payload.name;
      if (typeof payload.arguments === 'string') entry.arguments = payload.arguments;
      changed = true;
    } else if (evType === 'response.output_item.done' && payload.item?.type === 'function_call') {
      const item = payload.item;
      const entry = ensureToolEntry(payload.output_index, item.id || '');
      entry.status = item.status;
      if (item.call_id || item.id) entry.id = item.call_id || item.id;
      if (item.name) entry.name = item.name;
      if (typeof item.arguments === 'string') entry.arguments = item.arguments;
      changed = true;
    } else if (evType === 'response.completed' || evType === 'response.incomplete') {
      if (evType === 'response.incomplete') finishReason = 'incomplete';
      completedResponse = payload.response || null;
      for (const [idx, item] of (Array.isArray(completedResponse?.output) ? completedResponse.output : []).entries()) {
        if (item?.type === 'function_call' && item.status === 'incomplete') {
          ensureToolEntry(idx, item.id || '').status = 'incomplete';
          for (const entry of toolCallMap.values()) {
            if (entry.id && entry.id === (item.call_id || item.id)) entry.status = 'incomplete';
          }
        }
      }
      if (completedResponse) {
        const parsed = parseResponsesResponse(completedResponse);
        if (parsed.text && !text) text = parsed.text;
        if (parsed.reasoning && !reasoning) reasoning = parsed.reasoning;
        if (parsed.usage.total > 0 || parsed.usage.input > 0 || parsed.usage.output > 0) usage = parsed.usage;
        if (parsed.finishReason && evType !== 'response.incomplete') finishReason = parsed.finishReason;
        changed = true;
      }
      sseDone = true;
    }

    emitDelta(changed);
  };

  const pushChunk = (chunk, flush = false) => {
    if (chunk !== undefined && chunk !== null) {
      totalBytes += chunkByteLength(chunk);
      if (totalBytes > maxBytes) {
        throw new Error(`Stream vượt quá giới hạn ${Math.max(1, Math.round(maxBytes / 1024))} KB.`);
      }
      buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    }
    if (flush) buffer += decoder.decode();

    const lines = buffer.split('\n');
    buffer = flush ? '' : (lines.pop() ?? '');
    for (const line of lines) {
      processLine(line);
      if (sseDone) break;
    }
  };

  try {
    if (signal?.aborted) {
      throw (signal.reason instanceof Error ? signal.reason : new Error('Đã hủy yêu cầu.'));
    }
    if (initialChunk !== undefined && initialChunk !== null) {
      pushChunk(initialChunk, false);
    }
    while (!sseDone) {
      const { value, done } = await nextChunkWithTimeout(() => source.next(), { signal, idleTimeoutMs });
      if (done) {
        streamEnded = true;
        pushChunk(null, true);
        break;
      }
      if (value !== undefined && value !== null) pushChunk(value, false);
    }
  } finally {
    await source.close(!streamEnded);
  }

  if (!sseDone) throw new Error('Phản hồi SSE bị cắt ngang (truncated stream): thiếu sự kiện kết thúc.');

  const streamedToolCalls = [...toolCallMap.entries()]
    .filter(([, tc]) => tc.status !== 'incomplete')
    .sort(([a], [b]) => a - b)
    .map(([idx, tc]) => ({
      id: tc.id || `call_${idx}`,
      name: tc.name,
      arguments: safeJsonParse(tc.arguments),
    }))
    .filter((tc) => tc.name);

  if (completedResponse) {
    const parsed = parseResponsesResponse(completedResponse);
    return {
      text: parsed.text || text,
      reasoning: parsed.reasoning || reasoning,
      toolCalls: parsed.toolCalls.length ? parsed.toolCalls : streamedToolCalls,
      usage: (parsed.usage.total > 0 || parsed.usage.input > 0 || parsed.usage.output > 0) ? parsed.usage : usage,
      finishReason: finishReason === 'incomplete' ? finishReason : (parsed.finishReason || finishReason),
      ...(firstTokenAt !== null ? { firstTokenAt } : {}),
    };
  }

  return {
    text,
    reasoning,
    toolCalls: streamedToolCalls,
    usage,
    finishReason,
    ...(firstTokenAt !== null ? { firstTokenAt } : {}),
  };
}

/**
 * Read and parse an OpenAI Responses API Server-Sent Events (SSE) stream.
 */
export async function readResponsesSse(res, {
  signal,
  idleTimeoutMs = 60000,
  maxBytes = MAX_STREAM_BYTES,
  apiKey = '',
  onDelta,
  initialChunk,
} = {}) {
  const source = openStreamSource(res?.body);
  if (!source) throw new Error('Phản hồi SSE không có stream body.');
  return readResponsesSseFromSource(source, { signal, idleTimeoutMs, maxBytes, apiKey, onDelta, initialChunk });
}

async function readResponsesResponse(res, { useStream, signal, jsonSignal, onStreamStart, idleTimeoutMs, maxBytes, apiKey, onDelta }) {
  const contentType = getHeaderValue(res.headers, 'content-type').toLowerCase();
  const hasStreamBody = Boolean(res?.body && (typeof res.body.getReader === 'function' || typeof res.body[Symbol.asyncIterator] === 'function'));

  if (useStream && contentType.includes('text/event-stream')) {
    onStreamStart?.();
    return readResponsesSse(res, { signal, idleTimeoutMs, maxBytes, apiKey, onDelta });
  }
  if (!useStream || contentType.includes('application/json') || !hasStreamBody) {
    const { data } = await readJsonSafe(res, { signal: jsonSignal || signal });
    return parseResponsesResponse(data);
  }

  onStreamStart?.();
  const source = openStreamSource(res.body);
  let totalBytes = 0;
  let streamEnded = false;
  let handoffToSse = false;
  try {
    const peek = await peekStreamPrefix(source, { signal, idleTimeoutMs, maxBytes });
    const { firstChunk } = peek;
    totalBytes = peek.totalBytes;
    streamEnded = peek.streamEnded;
    const trimmed = firstChunk.toString('utf8').trimStart();
    if (trimmed.startsWith('data:') || trimmed.startsWith(':') || trimmed.startsWith('event:') || trimmed.startsWith('id:') || trimmed.startsWith('retry:')) {
      handoffToSse = true;
      return await readResponsesSseFromSource(source, {
        signal,
        idleTimeoutMs,
        maxBytes,
        apiKey,
        onDelta,
        initialChunk: firstChunk,
      });
    }

    const decoder = new TextDecoder('utf-8', { stream: true });
    let fullText = decoder.decode(firstChunk, { stream: !streamEnded });
    while (!streamEnded) {
      const { value, done } = await nextChunkWithTimeout(() => source.next(), { signal, idleTimeoutMs });
      if (done) {
        streamEnded = true;
        fullText += decoder.decode();
        break;
      }
      if (value === undefined || value === null) continue;
      totalBytes += chunkByteLength(value);
      if (totalBytes > maxBytes) {
        throw new Error(`Stream vượt quá giới hạn ${Math.max(1, Math.round(maxBytes / 1024))} KB.`);
      }
      fullText += typeof value === 'string' ? value : decoder.decode(value, { stream: true });
    }
    let data = null;
    try { data = fullText ? JSON.parse(fullText) : null; } catch { data = null; }
    return parseResponsesResponse(data);
  } finally {
    if (!handoffToSse) await source.close(!streamEnded);
  }
}

function buildAnthropicBody({ model, messages, systemPrompt, tools, toolChoice = '', maxTokens, thinkingLevel = '', thinkingStyle = 'auto', enableCacheControl = false }) {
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
  if (systemPrompt) body.system = enableCacheControl
    ? [{ type: 'text', text: systemPrompt, cache_control: { type: 'ephemeral' } }]
    : systemPrompt;
  if (tools.length) {
    body.tools = tools.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters }));
    if (toolChoice === 'none') body.tool_choice = { type: 'none' };
    if (enableCacheControl) body.tools[body.tools.length - 1].cache_control = { type: 'ephemeral' };
  }
  if (enableCacheControl && out.length >= 2) {
    const previous = out[out.length - 2];
    if (typeof previous.content === 'string') {
      previous.content = [{ type: 'text', text: previous.content, cache_control: { type: 'ephemeral' } }];
    } else if (Array.isArray(previous.content) && previous.content.length) {
      const last = previous.content.length - 1;
      previous.content[last] = { ...previous.content[last], cache_control: { type: 'ephemeral' } };
    }
  }
  const lvl = String(thinkingLevel || '').trim().toLowerCase();
  if (lvl && thinkingStyle !== 'none') {
    if (lvl === 'off') {
      body.thinking = { type: 'disabled' };
    } else if (['low', 'medium', 'high', 'xhigh'].includes(lvl)) {
      const budgets = { low: 2048, medium: 6144, high: 12288, xhigh: 16384 };
      const budget = budgets[lvl];
      body.thinking = { type: 'enabled', budget_tokens: budget };
      body.temperature = 1;
      body.max_tokens = Math.max(body.max_tokens, budget + 4096);
    }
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
  const cacheRead = Number(u.cache_read_input_tokens) || 0;
  const input = (Number(u.input_tokens) || 0) + cacheRead + (Number(u.cache_creation_input_tokens) || 0);
  const output = Number(u.output_tokens) || 0;
  return {
    text: textParts.join(''),
    reasoning: reasoningParts.join('\n'),
    toolCalls,
    usage: buildUsage(input, output, input + output, cacheRead),
    finishReason: data?.stop_reason || '',
  };
}

function buildGeminiBody({ messages, systemPrompt, tools, toolChoice = '', maxTokens, thinkingLevel = '', thinkingStyle = 'auto' }) {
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
    if (toolChoice === 'none') body.toolConfig = { functionCallingConfig: { mode: 'NONE' } };
  }
  const lvl = String(thinkingLevel || '').trim().toLowerCase();
  if (lvl && thinkingStyle !== 'none') {
    if (lvl === 'off') {
      body.generationConfig.thinkingConfig = { thinkingBudget: 0 };
    } else if (['low', 'medium', 'high', 'xhigh'].includes(lvl)) {
      const budgets = { low: 2048, medium: 8192, high: 16384, xhigh: 24576 };
      body.generationConfig.thinkingConfig = { thinkingBudget: budgets[lvl], includeThoughts: true };
    }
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
  return {
    text: textParts.join(''),
    reasoning: reasoningParts.join('\n'),
    toolCalls,
    usage: buildUsage(u.promptTokenCount, u.candidatesTokenCount, u.totalTokenCount, u.cachedContentTokenCount),
    finishReason: cand.finishReason || '',
  };
}

export async function chatCompletion(cfg, {
  model,
  messages = [],
  systemPrompt = '',
  tools = [],
  toolChoice = '',
  maxTokens,
  thinkingLevel = '',
  thinkingStyle = 'auto',
  serviceTier,
  allowCustomHeaders = true,
  sessionId = '',
  promptCacheKey = '',
  signal,
  fetcher = defaultFetch,
  timeoutMs = 120000,
  stream,
  onDelta,
  autoRetry = true,
  maxTransientRetries = 2,
  sleepFn = sleepAbortable,
  randomFn = Math.random,
} = {}) {
  const ep = validateAiEndpoint({ ...cfg, requireKeyForRemote: true });
  if (!ep.ok) throw new Error(ep.error);
  const cleanModel = String(model || '').trim();
  if (!cleanModel) throw new Error('Thiếu tên model.');

  const lvl = String(thinkingLevel || '').trim().toLowerCase();
  const effMaxTokens = Number.isFinite(Number(maxTokens)) && Number(maxTokens) > 0
    ? Math.floor(Number(maxTokens))
    : (lvl === 'high' || lvl === 'xhigh' ? 16384 : lvl === 'medium' ? 12288 : lvl === 'low' ? 8192 : 4096);

  const useStream = (ep.protocol === 'openai' || ep.protocol === 'openai-responses') && stream !== false;
  const rawTimeout = Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0 ? Number(timeoutMs) : 120000;
  const idleTimeoutMs = Math.min(Math.max(15000, rawTimeout), 90000);
  const cleanSessionId = normalizeCacheKey(sessionId);
  const cleanCacheKey = normalizeCacheKey(promptCacheKey || cleanSessionId);
  const isOpenAiLike = ep.protocol === 'openai' || ep.protocol === 'openai-responses';
  const cleanServiceTier = normalizeServiceTier(serviceTier !== undefined ? serviceTier : cfg?.serviceTier);

  let url;
  if (ep.protocol === 'openai') {
    url = `${ep.baseUrl}/chat/completions`;
  } else if (ep.protocol === 'openai-responses') {
    url = `${ep.baseUrl}/responses`;
  } else if (ep.protocol === 'anthropic') {
    url = `${ep.baseUrl}/messages`;
  } else {
    url = `${ep.baseUrl}/models/${encodeURIComponent(cleanModel)}:generateContent`;
  }

  const headers = authHeaders(ep.protocol, ep.apiKey);
  if (isOpenAiLike && cleanSessionId) {
    headers['session-id'] = cleanSessionId;
    headers['thread-id'] = cleanSessionId;
  }
  const customHeaderKeys = allowCustomHeaders !== false ? applyCustomHeaders(headers, cfg?.customHeaders) : [];
  const started = Date.now();
  let includeUsage = true;
  let includeToolChoice = Boolean(tools.length && toolChoice === 'none');
  let effectiveTools = tools;
  let includeAnthropicCacheControl = ep.protocol === 'anthropic' && Boolean(cleanCacheKey);
  let includePromptCacheKey = isOpenAiLike && Boolean(cleanCacheKey);
  let includeServiceTier = ep.protocol === 'openai-responses' && allowCustomHeaders !== false && Boolean(cleanServiceTier);
  let allowXhigh = true;
  const deadline = Date.now() + rawTimeout;
  const MAX_TOTAL_ATTEMPTS = 5;
  let attempts = 0;
  let transientRetries = 0;
  let schemaFallbacks = 0;
  let emittedDelta = false;
  const emitDelta = (delta) => {
    emittedDelta = true;
    onDelta?.(delta);
  };
  while (attempts < MAX_TOTAL_ATTEMPTS) {
    attempts++;
    let activeFetch = null;
    let failure;
    let retryAfterHeader = '';
    let schemaFallback = false;
    try {
      if (signal?.aborted) throw signal.reason || new DOMException('Aborted', 'AbortError');
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) throw new Error('Quá thời gian chờ.');
      const bodyOptions = {
        model: cleanModel,
        messages,
        systemPrompt,
        tools: effectiveTools,
        toolChoice: includeToolChoice ? toolChoice : '',
        maxTokens: effMaxTokens,
        thinkingLevel: lvl,
        thinkingStyle,
      };
      const reqBody = ep.protocol === 'openai'
        ? buildOpenAiBody({
            ...bodyOptions,
            stream: useStream,
            includeUsage,
            promptCacheKey: includePromptCacheKey ? cleanCacheKey : '',
          })
        : ep.protocol === 'openai-responses'
          ? buildResponsesBody({
              ...bodyOptions,
              promptCacheKey: includePromptCacheKey ? cleanCacheKey : '',
              stream: useStream,
              serviceTier: includeServiceTier ? cleanServiceTier : '',
              allowXhigh,
            })
          : ep.protocol === 'anthropic'
            ? buildAnthropicBody({ ...bodyOptions, enableCacheControl: includeAnthropicCacheControl })
            : buildGeminiBody(bodyOptions);
      activeFetch = await safeFetchGuarded(url, { method: 'POST', headers, body: JSON.stringify(reqBody) }, { protocol: ep.protocol, fetcher, timeoutMs: remainingMs, signal, stripCrossOriginHeaders: customHeaderKeys });
      retryAfterHeader = getHeaderValue(activeFetch.res.headers, 'retry-after');
      if (!activeFetch.res.ok) {
        const fetched = activeFetch;
        const { data, text } = await readJsonSafe(fetched.res, { signal: fetched.signal });
        if (schemaFallbacks < 3 && (fetched.res.status === 400 || fetched.res.status === 422)) {
          const detail = `${data?.error?.message || ''} ${data?.message || ''} ${typeof data?.error === 'string' ? data.error : ''} ${text || ''}`;
          const unknownField = /extra_forbidden|unrecognized|unknown (field|name|parameter)|additional properties|not permitted/i.test(detail);
          if (includeToolChoice && (/tool_choice|toolConfig/i.test(detail) || (unknownField && !/prompt_cache_key|stream_options|service_tier|cache_control/i.test(detail)))) {
            includeToolChoice = false;
            effectiveTools = [];
            schemaFallback = true;
          } else if (ep.protocol === 'anthropic' && includeAnthropicCacheControl && (/cache_control/i.test(detail) || unknownField)) {
            includeAnthropicCacheControl = false;
            schemaFallback = true;
          } else if (includePromptCacheKey && (/prompt_cache_key/i.test(detail) || (unknownField && !/stream_options|service_tier/i.test(detail)))) {
            includePromptCacheKey = false;
            schemaFallback = true;
          } else if (includeServiceTier && (/service_tier/i.test(detail) || unknownField)) {
            includeServiceTier = false;
            schemaFallback = true;
          } else if (ep.protocol === 'openai-responses' && lvl === 'xhigh' && allowXhigh && /(?:reasoning|effort|xhigh)/i.test(detail)) {
            allowXhigh = false;
            schemaFallback = true;
          } else if (ep.protocol === 'openai' && useStream && includeUsage && (/stream_options/i.test(detail) || unknownField)) {
            includeUsage = false;
            schemaFallback = true;
          }
        }
        failure = extractHttpError(fetched.res.status, data, text, ep.apiKey);
        if (!schemaFallback) throw failure;
      } else {
        let parsed;
        if (ep.protocol === 'openai') {
          parsed = await readOpenAiResponse(activeFetch.res, {
            useStream,
            signal: activeFetch.signal,
            jsonSignal: activeFetch.signal,
            idleTimeoutMs,
            maxBytes: MAX_STREAM_BYTES,
            apiKey: ep.apiKey,
            onDelta: emitDelta,
          });
        } else if (ep.protocol === 'openai-responses') {
          parsed = await readResponsesResponse(activeFetch.res, {
            useStream,
            signal: activeFetch.signal,
            jsonSignal: activeFetch.signal,
            idleTimeoutMs,
            maxBytes: MAX_STREAM_BYTES,
            apiKey: ep.apiKey,
            onDelta: emitDelta,
          });
        } else {
          const { data } = await readJsonSafe(activeFetch.res, { signal: activeFetch.signal });
          parsed = ep.protocol === 'anthropic'
            ? parseAnthropicResponse(data)
            : parseGeminiResponse(data);
        }
        const durationMs = Math.max(1, Date.now() - started);
        const outTok = Number(parsed?.usage?.output) || 0;
        const tps = outTok > 0 ? Number((outTok * 1000 / durationMs).toFixed(1)) : null;
        return { ...parsed, durationMs, tps };
      }
    } catch (err) {
      failure = activeFetch && !activeFetch.res.ok && err?.status == null && isRetryableNetworkError(err)
        ? Object.assign(new Error(err.message, { cause: err }), { status: activeFetch.res.status }) : err;
    } finally {
      try { await activeFetch?.res?.body?.cancel?.(); } catch { /* already consumed/closed */ }
      activeFetch?.release();
    }
    if (schemaFallback && !signal?.aborted && !emittedDelta && attempts < MAX_TOTAL_ATTEMPTS && deadline - Date.now() > 0) {
      schemaFallbacks++;
      continue;
    }
    const delayMs = computeBackoffMs(transientRetries, { retryAfterHeader, random: randomFn });
    if (autoRetry === false || emittedDelta || signal?.aborted || transientRetries >= maxTransientRetries ||
        attempts >= MAX_TOTAL_ATTEMPTS ||
        !(isRetryableHttpStatus(failure?.status) || isRetryableNetworkError(failure)) ||
        deadline - Date.now() <= delayMs + 250) {
      throw failure || new Error('Quá thời gian chờ hoặc hết số lần thử tương thích.');
    }
    transientRetries++;
    await sleepFn(delayMs, signal);
  }
}

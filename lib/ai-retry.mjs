const NETWORK_CODES = new Set([
  'ECONNRESET', 'ETIMEDOUT', 'EPIPE', 'EAI_AGAIN', 'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT', 'UND_ERR_BODY_TIMEOUT',
]);
const SOCKET_MESSAGE_RE = /socket hang up|disconnected before secure tls connection|client network socket disconnected|econnreset|other side closed/i;
const UNSAFE_CODE_RE = /^(?:CERT_|ERR_TLS_CERT_|ERR_SSL_|UNABLE_TO_VERIFY_LEAF_SIGNATURE$|DEPTH_ZERO_SELF_SIGNED_CERT$|EBLOCKED$|ERR_INVALID_|SSRF|HOST_BLOCK|INVALID_|VALIDATION)/i;
const UNSAFE_MESSAGE_RE = /\b(?:ssrf|host[- ]block|blocked host|validation error|certificate|self.signed)\b|địa chỉ đích bị chặn|không cho phép chuyển hướng/i;

export function isRetryableHttpStatus(status) {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

export function isRetryableNetworkError(err) {
  let retryable = false;
  for (let depth = 0, current = err; current && depth <= 3; depth++, current = current.cause) {
    // A permanent/security error anywhere in the chain overrides a socket symptom.
    if (current.name === 'AbortError' || UNSAFE_CODE_RE.test(String(current.code || '')) ||
        UNSAFE_MESSAGE_RE.test(String(current.message || '')) || current.status != null) return false;
    if (NETWORK_CODES.has(current.code) || SOCKET_MESSAGE_RE.test(String(current.message || ''))) retryable = true;
  }
  return retryable;
}

export function parseRetryAfterMs(headerValue, nowMs = Date.now(), maxDelayMs = 5000) {
  if (typeof headerValue !== 'string' || !headerValue.trim()) return null;
  const value = headerValue.trim();
  let delay;
  if (/^\d+$/.test(value)) delay = Number(value) * 1000;
  else {
    // Do not let Date.parse interpret malformed numeric seconds as a date.
    if (!/[a-z]/i.test(value)) return null;
    const date = Date.parse(value);
    if (!Number.isFinite(date)) return null;
    delay = date - nowMs;
  }
  if (!Number.isFinite(delay) || delay < 0) return null;
  return Math.min(delay, maxDelayMs);
}

export function computeBackoffMs(retryIndex, {
  retryAfterHeader = '', baseMs = 500, factor = 3, maxDelayMs = 5000, random = Math.random,
} = {}) {
  const retryAfter = parseRetryAfterMs(retryAfterHeader, Date.now(), maxDelayMs);
  if (retryAfter !== null) return retryAfter;
  return Math.min(maxDelayMs, Math.max(0, Math.round(baseMs * factor ** retryIndex * (0.8 + random() * 0.4))));
}

export function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    let timer;
    const cleanup = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const onAbort = () => {
      cleanup();
      reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'));
    };
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => { cleanup(); resolve(); }, ms);
  });
}

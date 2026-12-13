// Pure model metadata & inference helpers (zero Node built-ins; safe for both sidecar and renderer bundle).

export const THINKING_LEVELS = Object.freeze(['', 'off', 'low', 'medium', 'high', 'xhigh']);
export const EXTERNAL_THINKING_LEVELS = Object.freeze(['', 'off', 'low', 'medium', 'high', 'xhigh']);
export const THINKING_STYLES = Object.freeze(['auto', 'qwen', 'openai', 'anthropic', 'gemini', 'none']);
export const THINKING_PRESETS = Object.freeze(['auto', '5-step', '4-step', '2-step', 'none']);
export const SERVICE_TIERS = Object.freeze(['', 'auto', 'default', 'flex', 'priority', 'fast', 'ultrafast']);
export const BLOCKED_CUSTOM_HEADERS = Object.freeze(new Set([
  'host', 'content-length', 'transfer-encoding', 'connection', 'upgrade', 'te', 'trailer',
  'keep-alive', 'proxy-authorization', 'proxy-connection', 'authorization', 'x-api-key',
  'x-goog-api-key', 'cookie', 'content-type',
]));
export const BRAND_IDS = Object.freeze([
  'auto', 'qwen', 'deepseek', 'openai', 'grok', 'claude', 'gemini',
  'meta', 'mistral', 'moonshot', 'zhipu', 'ollama', 'openrouter', 'custom',
]);

const CONTROL_RE = /[\x00-\x1f\x7f]/;
const HEADER_NAME_RE = /^[a-z0-9!#$%&'*+.^_`|~-]+$/;
const MAX_CUSTOM_HEADERS = 20;
const MAX_HEADER_NAME_LEN = 64;
const MAX_HEADER_VALUE_LEN = 512;
const MAX_META_ENTRIES = 500;
const MAX_MODEL_KEY_LEN = 160;
const MIN_CTX = 1024;
const MAX_CTX = 10_000_000;

function matchBrandText(text) {
  const s = String(text || '').toLowerCase();
  if (!s) return '';
  if (/qwen|qwq/.test(s)) return 'qwen';
  if (/deepseek/.test(s)) return 'deepseek';
  if (/(?:^|[\s/_:-])(?:gpt|chatgpt|o[134](?:$|[-._])|openai)/.test(s)) return 'openai';
  if (/grok|xai/.test(s)) return 'grok';
  if (/claude|anthropic/.test(s)) return 'claude';
  if (/gemini|gemma/.test(s)) return 'gemini';
  if (/(?:^|[^o])llama|meta/.test(s)) return 'meta';
  if (/mistral|mixtral|codestral|pixtral/.test(s)) return 'mistral';
  if (/kimi|moonshot/.test(s)) return 'moonshot';
  if (/glm|zhipu|chatglm/.test(s)) return 'zhipu';
  return '';
}

export function detectBrand(modelId = '', providerName = '', protocol = '') {
  const fromModel = matchBrandText(modelId);
  if (fromModel) return fromModel;
  const prov = String(providerName || '').toLowerCase();
  const fromProv = matchBrandText(prov);
  if (fromProv) return fromProv;
  if (/ollama/.test(prov)) return 'ollama';
  if (/openrouter/.test(prov)) return 'openrouter';
  const proto = String(protocol || '').toLowerCase();
  if (proto === 'anthropic') return 'claude';
  if (proto === 'gemini') return 'gemini';
  if (proto === 'openai-responses') return 'openai';
  return 'custom';
}

export function inferContextWindow(modelId = '') {
  const s = String(modelId || '').toLowerCase().trim();
  if (!s) return 0;

  // Explicit size suffix in model name (e.g. qwen3-256k, llama-1m, model-32k)
  const explicitM = s.match(/(?:^|[-_/\s])(\d+(?:\.\d+)?)m(?:$|[-_/\s])/);
  if (explicitM) {
    const n = Math.round(Number(explicitM[1]) * 1_048_576);
    if (n >= MIN_CTX && n <= MAX_CTX) return n;
  }
  const explicitK = s.match(/(?:^|[-_/\s])(\d+)k(?:$|[-_/\s])/);
  if (explicitK) {
    const k = Number(explicitK[1]);
    if (k >= 4 && k <= 4096) return k % 8 === 0 ? k * 1024 : k * 1000;
  }

  if (/gemini/.test(s)) return 1_048_576;
  if (/gpt-6\.(?:1|2)-sol|gpt-6\.1-terra/.test(s)) return 500_000;
  if (/gpt-6(?:$|[-._])|gpt-5\.6(?:$|[-._])/.test(s)) return 272_000;
  if (/codex-auto-review/.test(s)) return 475_000;
  if (/gpt-5|gpt-4\.1/.test(s)) return 1_047_576;
  if (/claude/.test(s)) return 200_000;
  if (/(?:^|[\s/_:-])o[34](?:$|[-._])/.test(s)) return 200_000;
  if (/gpt-4o|gpt-4-turbo/.test(s)) return 128_000;
  if (/qwen-?4/.test(s)) return 524_288;
  if (/qwen|qwq/.test(s)) return 131_072;
  if (/deepseek/.test(s)) return 131_072;
  if (/grok-4/.test(s)) return 256_000;
  if (/grok/.test(s)) return 131_072;
  if (/llama-?4/.test(s)) return 1_048_576;
  if (/llama/.test(s)) return 131_072;
  if (/kimi|moonshot/.test(s)) return 131_072;
  if (/glm|chatglm/.test(s)) return 131_072;
  if (/mistral|mixtral|codestral/.test(s)) return 128_000;
  return 0;
}

const BINARY_K = new Map([
  [8192, '8K'],
  [16384, '16K'],
  [32768, '32K'],
  [65536, '64K'],
  [131072, '128K'],
  [262144, '256K'],
  [524288, '512K'],
]);

export function formatContextWindow(tokens) {
  const n = Number(tokens);
  if (!Number.isFinite(n) || n <= 0) return '';
  if (BINARY_K.has(n)) return BINARY_K.get(n);
  if (n >= 1_000_000) {
    if (n >= 1_000_000 && n <= 1_060_000) return '1M';
    const m = n / 1_000_000;
    return `${(Math.round(m * 10) / 10).toString().replace(/\.0$/, '')}M`;
  }
  if (n >= 1000) return `${Math.round(n / 1000)}K`;
  return String(Math.round(n));
}

export function parseContextWindowInput(raw) {
  if (typeof raw === 'number') {
    const n = Math.round(raw);
    return Number.isFinite(n) && n >= MIN_CTX && n <= MAX_CTX ? n : 0;
  }
  const s = String(raw ?? '').trim().toLowerCase().replace(/[,\s_]+/g, '');
  if (!s) return 0;
  const mMatch = s.match(/^(\d+(?:\.\d+)?)m$/);
  if (mMatch) {
    const val = Number(mMatch[1]);
    const n = val === 1 ? 1_048_576 : Math.round(val * 1_000_000);
    return n >= MIN_CTX && n <= MAX_CTX ? n : 0;
  }
  const kMatch = s.match(/^(\d+(?:\.\d+)?)k$/);
  if (kMatch) {
    const k = Number(kMatch[1]);
    const pow2 = new Set([4, 8, 16, 32, 64, 128, 256, 512]);
    const n = pow2.has(k) ? k * 1024 : Math.round(k * 1000);
    return n >= MIN_CTX && n <= MAX_CTX ? n : 0;
  }
  if (/^\d+$/.test(s)) {
    const n = Number(s);
    return n >= MIN_CTX && n <= MAX_CTX ? n : 0;
  }
  return 0;
}

export function inferThinkingProfile(modelId = '', protocol = 'openai', meta = null) {
  const rawStyle = typeof meta?.thinkingStyle === 'string' ? meta.thinkingStyle.trim().toLowerCase() : 'auto';
  let style = THINKING_STYLES.includes(rawStyle) && rawStyle !== 'auto' ? rawStyle : 'auto';
  if (style === 'auto') {
    const proto = String(protocol || 'openai').toLowerCase();
    if (proto === 'anthropic') style = 'anthropic';
    else if (proto === 'gemini') style = 'gemini';
    else if (proto === 'openai-responses') style = 'openai';
    else if (/qwen|qwq/i.test(String(modelId || ''))) style = 'qwen';
    else style = 'openai';
  }
  const preset = THINKING_PRESETS.includes(meta?.thinkingPreset) ? meta.thinkingPreset : 'auto';
  if (preset === 'none' || style === 'none') return { style: 'none', stops: [] };
  if (preset === '2-step') return { style, stops: ['off', 'high'] };
  if (preset === '5-step' || (preset === 'auto' && /^gpt-6(?:$|[-._])/i.test(String(modelId || '').trim()))) {
    return { style, stops: ['off', 'low', 'medium', 'high', 'xhigh'] };
  }
  return { style, stops: ['off', 'low', 'medium', 'high'] };
}

export function normalizeServiceTier(raw) {
  if (typeof raw !== 'string') return '';
  const clean = raw.trim().toLowerCase();
  return clean && SERVICE_TIERS.includes(clean) ? clean : '';
}

function splitHeaderEntries(str) {
  let s = str.trim();
  if (!s) return [];
  s = s.replace(/^http_headers\s*=\s*/i, '').trim();
  const isBraceBlock = s.startsWith('{') && s.endsWith('}');
  if (isBraceBlock) s = s.slice(1, -1);

  const items = [];
  let cur = '';
  let quote = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quote) {
      cur += ch;
      if (ch === quote && s[i - 1] !== '\\') quote = '';
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === '\n' || ch === '\r' || (isBraceBlock && ch === ',')) {
      if (cur.trim()) items.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) items.push(cur.trim());
  return items;
}

function unquoteHeaderValue(val) {
  const s = val.trim();
  if (s.length >= 2 && ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'")))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

function parseHeaderLine(line) {
  const colonIdx = line.indexOf(':');
  const eqIdx = line.indexOf('=');
  let sep = -1;
  if (colonIdx > 0 && eqIdx > 0) sep = Math.min(colonIdx, eqIdx);
  else if (colonIdx > 0) sep = colonIdx;
  else if (eqIdx > 0) sep = eqIdx;
  if (sep <= 0) return null;
  const rawName = unquoteHeaderValue(line.slice(0, sep));
  const rawVal = unquoteHeaderValue(line.slice(sep + 1));
  return [rawName, rawVal];
}

export function validateCustomHeadersInput(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true, headers: {} };
  const pairs = [];
  if (typeof raw === 'string') {
    for (const line of splitHeaderEntries(raw)) {
      if (!line || line.startsWith('#')) continue;
      const parsed = parseHeaderLine(line);
      if (!parsed) {
        return { ok: false, code: 'invalid-custom-headers', error: `Header không đúng định dạng (cần "Key: Value" hoặc "key = value"): ${line.slice(0, 60)}` };
      }
      pairs.push(parsed);
    }
  } else if (typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      if (v === undefined || v === null) continue;
      if (typeof v !== 'string') {
        return { ok: false, code: 'invalid-custom-headers', error: `Giá trị header "${String(k).slice(0, 40)}" phải là chuỗi.` };
      }
      pairs.push([k, v]);
    }
  } else {
    return { ok: false, code: 'invalid-custom-headers', error: 'Custom headers phải là chuỗi hoặc object.' };
  }

  const headers = {};
  for (const [rawName, rawVal] of pairs) {
    const name = String(rawName ?? '').trim().toLowerCase();
    const val = String(rawVal ?? '').trim();
    if (!name || name.length > MAX_HEADER_NAME_LEN || !HEADER_NAME_RE.test(name)) {
      return { ok: false, code: 'invalid-custom-headers', error: `Tên header không hợp lệ: "${String(rawName ?? '').slice(0, 40)}".` };
    }
    if (BLOCKED_CUSTOM_HEADERS.has(name)) {
      return { ok: false, code: 'invalid-custom-headers', error: `Header "${name}" được hệ thống bảo vệ và không thể ghi đè.` };
    }
    if (!val || val.length > MAX_HEADER_VALUE_LEN || CONTROL_RE.test(val)) {
      return { ok: false, code: 'invalid-custom-headers', error: `Giá trị header "${name}" không hợp lệ hoặc vượt quá ${MAX_HEADER_VALUE_LEN} ký tự.` };
    }
    if (!Object.hasOwn(headers, name) && Object.keys(headers).length >= MAX_CUSTOM_HEADERS) {
      return { ok: false, code: 'invalid-custom-headers', error: `Tối đa ${MAX_CUSTOM_HEADERS} custom headers cho mỗi nhà cung cấp.` };
    }
    headers[name] = val;
  }
  return { ok: true, headers };
}

export function sanitizeCustomHeaders(raw) {
  if (!raw) return {};
  const pairs = [];
  if (typeof raw === 'string') {
    for (const line of splitHeaderEntries(raw)) {
      if (!line || line.startsWith('#')) continue;
      const parsed = parseHeaderLine(line);
      if (parsed) pairs.push(parsed);
    }
  } else if (typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw)) {
      if (typeof v === 'string') pairs.push([k, v]);
    }
  } else {
    return {};
  }

  const headers = {};
  for (const [rawName, rawVal] of pairs) {
    const name = String(rawName ?? '').trim().toLowerCase();
    const val = String(rawVal ?? '').trim();
    if (!name || name.length > MAX_HEADER_NAME_LEN || !HEADER_NAME_RE.test(name)) continue;
    if (BLOCKED_CUSTOM_HEADERS.has(name)) continue;
    if (!val || val.length > MAX_HEADER_VALUE_LEN || CONTROL_RE.test(val)) continue;
    if (!Object.hasOwn(headers, name) && Object.keys(headers).length >= MAX_CUSTOM_HEADERS) break;
    headers[name] = val;
  }
  return headers;
}

export function formatCustomHeaders(headers) {
  const clean = sanitizeCustomHeaders(headers);
  const keys = Object.keys(clean).sort();
  if (!keys.length) return '';
  return keys.map((k) => `${k}: ${clean[k]}`).join('\n');
}

export function sanitizeModelMeta(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (count >= MAX_META_ENTRIES) break;
    const key = typeof k === 'string' ? k.trim() : '';
    if (!key || key.length > MAX_MODEL_KEY_LEN || CONTROL_RE.test(key)) continue;
    if (!v || typeof v !== 'object' || Array.isArray(v)) continue;
    const entry = {};
    if (typeof v.brand === 'string') {
      const b = v.brand.trim().toLowerCase();
      if (b && b !== 'auto' && BRAND_IDS.includes(b)) entry.brand = b;
    }
    if (v.contextWindow !== undefined && v.contextWindow !== null && v.contextWindow !== '') {
      const cw = parseContextWindowInput(v.contextWindow);
      if (cw > 0) entry.contextWindow = cw;
    }
    if (typeof v.thinkingPreset === 'string') {
      const tp = v.thinkingPreset.trim().toLowerCase();
      if (tp && tp !== 'auto' && THINKING_PRESETS.includes(tp)) entry.thinkingPreset = tp;
    }
    if (typeof v.thinkingStyle === 'string') {
      const ts = v.thinkingStyle.trim().toLowerCase();
      if (ts && ts !== 'auto' && THINKING_STYLES.includes(ts)) entry.thinkingStyle = ts;
    }
    if (Object.keys(entry).length > 0) {
      out[key] = entry;
      count++;
    }
  }
  return out;
}

// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/ai-providers-store.mjs
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { AI_PROTOCOLS, DEFAULT_BASE_URLS, validateAiEndpoint } from './ai-provider.mjs';
import { dpapiCrypto } from './dpapi.mjs';
import {
  BRAND_IDS,
  normalizeServiceTier,
  parseContextWindowInput,
  sanitizeCustomHeaders,
  sanitizeModelMeta,
  validateCustomHeadersInput,
} from './model-meta.mjs';

const CONTROL_RE = /[\x00-\x1f\x7f]/;
const PROVIDER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const MAX_PROVIDERS = 50;
const MAX_MODELS = 500;
const MAX_NAME_LENGTH = 80;
const MAX_API_KEY_LENGTH = 512;
const MAX_CIPHER_LENGTH = 4096;
const B64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const MAX_MODEL_LENGTH = 160;

export function parseModelRef(ref) {
  const trimmed = typeof ref === 'string' ? ref.trim() : '';
  if (!trimmed) return { providerId: '', model: '' };
  const sep = trimmed.indexOf('::');
  if (sep === -1) return { providerId: '', model: trimmed };
  return {
    providerId: trimmed.slice(0, sep).trim(),
    model: trimmed.slice(sep + 2).trim(),
  };
}

export function formatModelRef(providerId, model) {
  const p = typeof providerId === 'string' ? providerId.trim() : '';
  const m = typeof model === 'string' ? model.trim() : '';
  if (!p || !m) return '';
  return `${p}::${m}`;
}

// Only the last 4 characters are ever shown (M1).
export function maskApiKey(key) {
  const clean = typeof key === 'string' ? key.trim() : '';
  if (!clean) return '';
  if (clean.length <= 8) return '••••';
  return `••••${clean.slice(-4)}`;
}

const keyHintOf = (key) => (typeof key === 'string' && key.trim().length > 8 ? key.trim().slice(-4) : '');

function normalizeModels(raw) {
  if (raw === undefined || raw === null) return { ok: true, models: [] };
  let items;
  if (Array.isArray(raw)) items = raw;
  else if (typeof raw === 'string') items = raw.split(/[\r\n,]+/);
  else return { ok: false, code: 'invalid-models', error: 'Danh sách model phải là mảng hoặc chuỗi.' };

  const seen = new Set();
  const models = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const clean = item.trim();
    if (!clean || clean.length > MAX_MODEL_LENGTH || CONTROL_RE.test(clean) || seen.has(clean)) continue;
    seen.add(clean);
    models.push(clean);
    if (models.length >= MAX_MODELS) break;
  }
  return { ok: true, models };
}

function normalizeBrand(raw) {
  if (typeof raw !== 'string') return '';
  const b = raw.trim().toLowerCase();
  return b && b !== 'auto' && BRAND_IDS.includes(b) ? b : '';
}

// On-disk shape. With DPAPI, `apiKey` holds the base64 ciphertext and `enc` is 'dpapi'.
function toDiskRecord(entry) {
  const out = {
    id: entry.id,
    name: entry.name,
    protocol: entry.protocol,
    baseUrl: entry.baseUrl,
    apiKey: entry.apiKey,
    models: [...entry.models],
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
  if (entry.enc) out.enc = entry.enc;
  if (entry.keyHint) out.keyHint = entry.keyHint;
  if (entry.brand) out.brand = entry.brand;
  if (entry.contextWindow > 0) out.contextWindow = entry.contextWindow;
  if (entry.modelMeta && Object.keys(entry.modelMeta).length) out.modelMeta = entry.modelMeta;
  if (entry.serviceTier) out.serviceTier = entry.serviceTier;
  if (entry.customHeaders && Object.keys(entry.customHeaders).length) out.customHeaders = { ...entry.customHeaders };
  if (entry.enabled === false) out.enabled = false;
  return out;
}

function toRawRecord(entry, plainKey) {
  const out = {
    id: entry.id,
    name: entry.name,
    protocol: entry.protocol,
    baseUrl: entry.baseUrl,
    apiKey: plainKey,
    models: [...entry.models],
    enabled: entry.enabled !== false,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
  if (entry.brand) out.brand = entry.brand;
  if (entry.contextWindow > 0) out.contextWindow = entry.contextWindow;
  if (entry.modelMeta && Object.keys(entry.modelMeta).length) out.modelMeta = entry.modelMeta;
  if (entry.serviceTier) out.serviceTier = entry.serviceTier;
  if (entry.customHeaders && Object.keys(entry.customHeaders).length) out.customHeaders = { ...entry.customHeaders };
  return out;
}

function toPublicRecord(entry) {
  const hint = entry.enc ? entry.keyHint : keyHintOf(entry.apiKey);
  const out = {
    id: entry.id,
    name: entry.name,
    protocol: entry.protocol,
    baseUrl: entry.baseUrl,
    hasApiKey: Boolean(entry.apiKey),
    apiKeyPreview: entry.apiKey ? (hint ? `••••${hint}` : '••••') : '',
    models: [...entry.models],
    enabled: entry.enabled !== false,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
  if (entry.brand) out.brand = entry.brand;
  if (entry.contextWindow > 0) out.contextWindow = entry.contextWindow;
  if (entry.modelMeta && Object.keys(entry.modelMeta).length) out.modelMeta = entry.modelMeta;
  if (entry.serviceTier) out.serviceTier = entry.serviceTier;
  if (entry.customHeaders && Object.keys(entry.customHeaders).length) out.customHeaders = { ...entry.customHeaders };
  return out;
}

function sanitizeStored(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || !PROVIDER_ID_RE.test(id)) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || name.length > MAX_NAME_LENGTH || CONTROL_RE.test(name)) return null;
  const protocol = typeof raw.protocol === 'string' ? raw.protocol.trim().toLowerCase() : '';
  if (!AI_PROTOCOLS.includes(protocol)) return null;
  const enc = raw.enc === 'dpapi' ? 'dpapi' : '';
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
  if (enc) {
    if (apiKey && (apiKey.length > MAX_CIPHER_LENGTH || !B64_RE.test(apiKey))) return null;
  } else if (apiKey.length > MAX_API_KEY_LENGTH || CONTROL_RE.test(apiKey)) return null;
  const ep = validateAiEndpoint({
    protocol,
    baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : DEFAULT_BASE_URLS[protocol],
    apiKey: enc ? '' : apiKey,
    requireKeyForRemote: false,
    networkPolicy: false, // keep older records visible so the user can fix them; calls still enforce it
  });
  if (!ep.ok) return null;
  const norm = normalizeModels(raw.models);
  const createdAt = Number.isFinite(raw.createdAt) ? Number(raw.createdAt) : 0;
  const updatedAt = Number.isFinite(raw.updatedAt) ? Number(raw.updatedAt) : createdAt;
  return {
    id,
    name,
    protocol,
    baseUrl: ep.baseUrl,
    apiKey,
    enc: apiKey ? enc : '',
    keyHint: enc && typeof raw.keyHint === 'string' && /^[\x21-\x7e]{1,4}$/.test(raw.keyHint) ? raw.keyHint : '',
    models: norm.ok ? norm.models : [],
    brand: normalizeBrand(raw.brand),
    contextWindow: parseContextWindowInput(raw.contextWindow),
    modelMeta: sanitizeModelMeta(raw.modelMeta),
    serviceTier: normalizeServiceTier(raw.serviceTier),
    customHeaders: sanitizeCustomHeaders(raw.customHeaders),
    enabled: raw.enabled !== false,
    createdAt,
    updatedAt,
  };
}

const defaultCrypto = () => (process.platform === 'win32' ? dpapiCrypto : null);

/**
 * Provider store. API keys are encrypted with DPAPI (CurrentUser) on Windows (I2); `crypto` is
 * injectable ({ protect(string[]) -> Promise<b64[]>, unprotect(b64[]) -> Promise<string[]> }) and
 * null means plaintext (non-Windows). Decrypted keys are cached in memory after the first read.
 */
export function createAiProvidersStore(dataDir, { crypto = defaultCrypto() } = {}) {
  const filePath = path.join(dataDir, 'ai-providers.json');
  const plainCache = new Map(); // ciphertext -> plaintext
  let chain = Promise.resolve();
  const serialized = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };

  function readAll() {
    if (!fs.existsSync(filePath)) return [];
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    } catch {
      // Keep the unreadable file for recovery instead of overwriting it on the next save (M3).
      try { fs.renameSync(filePath, `${filePath}.corrupt-${Date.now()}`); } catch { /* ignore */ }
      return [];
    }
    const rawList = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.providers) ? parsed.providers : []);
    const seen = new Set();
    const out = [];
    for (const item of rawList) {
      const clean = sanitizeStored(item);
      if (!clean || seen.has(clean.id)) continue;
      seen.add(clean.id);
      out.push(clean);
      if (out.length >= MAX_PROVIDERS) break;
    }
    return out;
  }

  function writeAll(providers) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    const payload = JSON.stringify({ version: 2, providers: providers.map(toDiskRecord) }, null, 2);
    fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
    try { if (fs.existsSync(filePath)) fs.copyFileSync(filePath, `${filePath}.bak`); } catch { /* ignore */ }
    fs.renameSync(tmp, filePath);
  }

  async function encryptKey(plain) {
    if (!plain) return { apiKey: '', enc: '', keyHint: '' };
    if (!crypto) return { apiKey: plain, enc: '', keyHint: '' };
    let cipher;
    try { [cipher] = await crypto.protect([plain]); } catch { cipher = ''; }
    if (!cipher) throw new Error('KEY_ENCRYPT_FAILED');
    plainCache.set(cipher, plain);
    return { apiKey: cipher, enc: 'dpapi', keyHint: keyHintOf(plain) };
  }

  const failedCiphers = new Set(); // ciphertexts DPAPI could not decrypt (e.g. copied from another user)
  async function decryptAll(records) {
    const missing = [...new Set(records
      .filter((r) => r.enc && r.apiKey && !plainCache.has(r.apiKey) && !failedCiphers.has(r.apiKey))
      .map((r) => r.apiKey))];
    if (!missing.length || !crypto) return;
    let plains = [];
    try { plains = await crypto.unprotect(missing); } catch { plains = []; }
    missing.forEach((c, i) => { if (plains[i]) plainCache.set(c, plains[i]); else failedCiphers.add(c); });
  }

  const plainKeyOf = (r) => (r.enc ? (plainCache.get(r.apiKey) || '') : r.apiKey);

  // Plaintext records from older versions are encrypted once, on first use (I2).
  let migrated = !crypto;
  let migrationRetryAt = 0;
  function migrate() {
    if (migrated || Date.now() < migrationRetryAt) return Promise.resolve();
    return serialized(migrateInline);
  }
  async function migrateInline() {
    if (migrated || Date.now() < migrationRetryAt) return;
    const providers = readAll();
    const plain = providers.filter((p) => p.apiKey && !p.enc);
    if (plain.length) {
      let ciphers = null;
      try { ciphers = await crypto.protect(plain.map((p) => p.apiKey)); } catch { ciphers = null; }
      if (!Array.isArray(ciphers) || ciphers.length !== plain.length || ciphers.some((c) => !c)) {
        migrationRetryAt = Date.now() + 10 * 60_000; // keys keep working in plaintext; retry later
        return;
      }
      plain.forEach((p, i) => {
        plainCache.set(ciphers[i], p.apiKey);
        p.keyHint = keyHintOf(p.apiKey);
        p.apiKey = ciphers[i];
        p.enc = 'dpapi';
      });
      writeAll(providers);
      // The backup taken by writeAll still holds plaintext keys: replace it with the encrypted file.
      try { fs.copyFileSync(filePath, `${filePath}.bak`); } catch { /* ignore */ }
    }
    migrated = true;
  }

  function list() {
    return readAll().map(toPublicRecord);
  }

  async function listRaw() {
    await migrate();
    const all = readAll();
    await decryptAll(all);
    return all.map((r) => toRawRecord(r, plainKeyOf(r)));
  }

  async function getRaw(id) {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) return null;
    await migrate();
    const found = readAll().find((p) => p.id === cleanId);
    if (!found) return null;
    await decryptAll([found]);
    return toRawRecord(found, plainKeyOf(found));
  }

  // Validates input and reports whether saving it creates a provider or retargets an existing one.
  function planUpsert(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, code: 'invalid-input', error: 'Dữ liệu nhà cung cấp không hợp lệ.' };
    }
    const name = typeof input.name === 'string' ? input.name.trim() : '';
    if (!name || name.length > MAX_NAME_LENGTH || CONTROL_RE.test(name)) {
      return { ok: false, code: 'invalid-name', error: 'Tên nhà cung cấp phải dài 1–80 ký tự.' };
    }
    const rawProto = (input.protocol !== undefined && input.protocol !== null && input.protocol !== '')
      ? input.protocol : input.provider;
    const protocol = typeof rawProto === 'string' ? rawProto.trim().toLowerCase() : '';
    if (!AI_PROTOCOLS.includes(protocol)) {
      return { ok: false, code: 'invalid-protocol', error: `Giao thức không được hỗ trợ: ${String(rawProto || '').slice(0, 40)}` };
    }
    const rawId = typeof input.id === 'string' ? input.id.trim() : '';
    if (rawId && !PROVIDER_ID_RE.test(rawId)) {
      return { ok: false, code: 'invalid-id', error: 'ID nhà cung cấp không hợp lệ.' };
    }
    const providers = readAll();
    const existingIdx = rawId ? providers.findIndex((p) => p.id === rawId) : -1;
    const existing = existingIdx >= 0 ? providers[existingIdx] : null;
    const rawBaseUrl = input.baseUrl === undefined
      ? (existing ? existing.baseUrl : DEFAULT_BASE_URLS[protocol])
      : input.baseUrl;
    const ep = validateAiEndpoint({ protocol, baseUrl: rawBaseUrl, requireKeyForRemote: false });
    if (!ep.ok) return ep;
    const endpointChanged = Boolean(existing) && (existing.protocol !== protocol || existing.baseUrl !== ep.baseUrl);
    return {
      ok: true, name, protocol, rawId, providers, existingIdx, existing, ep,
      isNew: !existing, endpointChanged, origin: ep.origin, baseUrl: ep.baseUrl,
    };
  }

  function upsert(input) {
    return serialized(() => upsertNow(input));
  }

  async function upsertNow(input) {
    await migrateInline();
    const plan = planUpsert(input);
    if (!plan.ok) return plan;
    const { name, protocol, rawId, providers, existingIdx, existing, endpointChanged } = plan;
    if (!existing && providers.length >= MAX_PROVIDERS) {
      return { ok: false, code: 'max-providers', error: `Đã đạt tối đa ${MAX_PROVIDERS} nhà cung cấp.` };
    }

    const freshKey = typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : '';
    let keep = false;
    if (input.clearApiKey === true) {
      keep = false;
    } else if (input.apiKey !== undefined && input.apiKey !== null && typeof input.apiKey !== 'string') {
      return { ok: false, code: 'invalid-api-key', error: 'API key phải là chuỗi.' };
    } else if (!freshKey) {
      // A stored key is bound to its endpoint: retargeting without a fresh key drops it (I1).
      keep = Boolean(existing?.apiKey) && !endpointChanged;
    }
    if (freshKey.length > MAX_API_KEY_LENGTH || CONTROL_RE.test(freshKey)) {
      return { ok: false, code: 'invalid-api-key', error: 'API key không hợp lệ hoặc vượt quá 512 ký tự.' };
    }
    const ep = validateAiEndpoint({ protocol, baseUrl: plan.baseUrl, apiKey: freshKey, requireKeyForRemote: false });
    if (!ep.ok) return ep;
    let keyFields;
    if (keep) keyFields = { apiKey: existing.apiKey, enc: existing.enc, keyHint: existing.keyHint };
    else if (freshKey && input.clearApiKey !== true) {
      try { keyFields = await encryptKey(freshKey); } catch {
        return { ok: false, code: 'key-encrypt-failed', error: 'Không mã hóa được API key (DPAPI). Key chưa được lưu.' };
      }
    } else keyFields = { apiKey: '', enc: '', keyHint: '' };

    let models;
    if (input.models === undefined && existing) {
      models = [...existing.models];
    } else {
      const norm = normalizeModels(input.models);
      if (!norm.ok) return norm;
      models = norm.models;
    }

    const now = Date.now();
    let id = rawId;
    if (!id) {
      const used = new Set(providers.map((p) => p.id));
      do { id = `prov_${randomBytes(6).toString('hex')}`; } while (used.has(id));
    }

    const brand = input.brand !== undefined ? normalizeBrand(input.brand) : (existing?.brand || '');
    const contextWindow = input.contextWindow !== undefined
      ? parseContextWindowInput(input.contextWindow)
      : (existing?.contextWindow || 0);
    const modelMeta = input.modelMeta !== undefined
      ? sanitizeModelMeta(input.modelMeta)
      : sanitizeModelMeta(existing?.modelMeta);
    let serviceTier = existing?.serviceTier || '';
    if (input.serviceTier !== undefined) {
      if (input.serviceTier === null || input.serviceTier === '') {
        serviceTier = '';
      } else if (typeof input.serviceTier !== 'string') {
        return { ok: false, code: 'invalid-service-tier', error: 'Service tier phải là chuỗi.' };
      } else {
        const cleanTier = normalizeServiceTier(input.serviceTier);
        if (input.serviceTier.trim() && !cleanTier) {
          return { ok: false, code: 'invalid-service-tier', error: `Service tier không được hỗ trợ: "${input.serviceTier.trim().slice(0, 40)}".` };
        }
        serviceTier = cleanTier;
      }
    }
    let customHeaders = sanitizeCustomHeaders(existing?.customHeaders);
    if (input.customHeaders !== undefined) {
      const hdrRes = validateCustomHeadersInput(input.customHeaders);
      if (!hdrRes.ok) return hdrRes;
      customHeaders = hdrRes.headers;
    }
    const enabled = input.enabled !== undefined
      ? input.enabled !== false
      : (existing ? existing.enabled !== false : true);

    const record = {
      id,
      name,
      protocol,
      baseUrl: ep.baseUrl,
      ...keyFields,
      models,
      brand,
      contextWindow,
      modelMeta,
      serviceTier,
      customHeaders,
      enabled,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    };

    if (existingIdx >= 0) providers[existingIdx] = record;
    else providers.push(record);

    writeAll(providers);
    return { ok: true, provider: toPublicRecord(record), keyCleared: Boolean(existing?.apiKey) && !record.apiKey && input.clearApiKey !== true };
  }

  function remove(id) {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) return Promise.resolve({ ok: false, code: 'invalid-id', error: 'Thiếu ID nhà cung cấp.' });
    return serialized(() => {
      const providers = readAll();
      const next = providers.filter((p) => p.id !== cleanId);
      if (next.length === providers.length) return { ok: true, removed: false };
      writeAll(next);
      return { ok: true, removed: true };
    });
  }

  async function resolveTarget(ref) {
    const { providerId, model } = parseModelRef(ref);
    if (!providerId || !model) {
      return { ok: false, code: 'invalid-target', error: 'Định dạng model phải là <providerId>::<model>.' };
    }
    const provider = await getRaw(providerId);
    if (!provider) {
      return { ok: false, code: 'provider-not-found', error: `Không tìm thấy nhà cung cấp "${providerId}".` };
    }
    if (provider.enabled === false) {
      return { ok: false, code: 'provider-disabled', error: `Nhà cung cấp "${provider.name}" đang bị tắt.` };
    }
    return { ok: true, provider, model, ref: formatModelRef(provider.id, model) };
  }

  return { filePath, list, listRaw, getRaw, migrate, planUpsert: (input) => { const p = planUpsert(input); return p.ok ? { ok: true, isNew: p.isNew, endpointChanged: p.endpointChanged, origin: p.origin, baseUrl: p.baseUrl, name: p.name } : p; }, upsert, remove, resolveTarget };
}

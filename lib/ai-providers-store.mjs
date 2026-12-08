// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/ai-providers-store.mjs
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { AI_PROTOCOLS, DEFAULT_BASE_URLS, validateAiEndpoint } from './ai-provider.mjs';

const CONTROL_RE = /[\x00-\x1f\x7f]/;
const PROVIDER_ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const MAX_PROVIDERS = 50;
const MAX_MODELS = 500;
const MAX_NAME_LENGTH = 80;
const MAX_API_KEY_LENGTH = 512;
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

export function maskApiKey(key) {
  const clean = typeof key === 'string' ? key.trim() : '';
  if (!clean) return '';
  if (clean.length <= 8) return '••••';
  return `${clean.slice(0, 4)}…${clean.slice(-4)}`;
}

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

function toStoredRecord(entry) {
  return {
    id: entry.id,
    name: entry.name,
    protocol: entry.protocol,
    baseUrl: entry.baseUrl,
    apiKey: entry.apiKey,
    models: [...entry.models],
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

function toPublicRecord(entry) {
  return {
    id: entry.id,
    name: entry.name,
    protocol: entry.protocol,
    baseUrl: entry.baseUrl,
    hasApiKey: Boolean(entry.apiKey),
    apiKeyPreview: maskApiKey(entry.apiKey),
    models: [...entry.models],
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
  };
}

function sanitizeStored(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const id = typeof raw.id === 'string' ? raw.id.trim() : '';
  if (!id || !PROVIDER_ID_RE.test(id)) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim() : '';
  if (!name || name.length > MAX_NAME_LENGTH || CONTROL_RE.test(name)) return null;
  const protocol = typeof raw.protocol === 'string' ? raw.protocol.trim().toLowerCase() : '';
  if (!AI_PROTOCOLS.includes(protocol)) return null;
  const apiKey = typeof raw.apiKey === 'string' ? raw.apiKey.trim() : '';
  if (apiKey.length > MAX_API_KEY_LENGTH || CONTROL_RE.test(apiKey)) return null;
  const ep = validateAiEndpoint({
    protocol,
    baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : DEFAULT_BASE_URLS[protocol],
    apiKey,
    requireKeyForRemote: false,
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
    models: norm.ok ? norm.models : [],
    createdAt,
    updatedAt,
  };
}

export function createAiProvidersStore(dataDir) {
  const filePath = path.join(dataDir, 'ai-providers.json');

  function readAll() {
    if (!fs.existsSync(filePath)) return [];
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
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
    } catch {
      return [];
    }
  }

  function writeAll(providers) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${filePath}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    const payload = JSON.stringify({ version: 1, providers: providers.map(toStoredRecord) }, null, 2);
    fs.writeFileSync(tmp, payload, { encoding: 'utf8', mode: 0o600 });
    fs.renameSync(tmp, filePath);
  }

  function list() {
    return readAll().map(toPublicRecord);
  }

  function listRaw() {
    return readAll().map(toStoredRecord);
  }

  function getRaw(id) {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) return null;
    const found = readAll().find((p) => p.id === cleanId);
    return found ? toStoredRecord(found) : null;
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
    const plan = planUpsert(input);
    if (!plan.ok) return plan;
    const { name, protocol, rawId, providers, existingIdx, existing, endpointChanged } = plan;
    if (!existing && providers.length >= MAX_PROVIDERS) {
      return { ok: false, code: 'max-providers', error: `Đã đạt tối đa ${MAX_PROVIDERS} nhà cung cấp.` };
    }

    const freshKey = typeof input.apiKey === 'string' && input.apiKey.trim() ? input.apiKey.trim() : '';
    let apiKey;
    if (input.clearApiKey === true) {
      apiKey = '';
    } else if (input.apiKey !== undefined && input.apiKey !== null && typeof input.apiKey !== 'string') {
      return { ok: false, code: 'invalid-api-key', error: 'API key phải là chuỗi.' };
    } else if (freshKey) {
      apiKey = freshKey;
    } else {
      // A stored key is bound to its endpoint: retargeting without a fresh key drops it (I1).
      apiKey = existing && !endpointChanged ? existing.apiKey : '';
    }
    if (apiKey.length > MAX_API_KEY_LENGTH || CONTROL_RE.test(apiKey)) {
      return { ok: false, code: 'invalid-api-key', error: 'API key không hợp lệ hoặc vượt quá 512 ký tự.' };
    }
    const ep = validateAiEndpoint({ protocol, baseUrl: plan.baseUrl, apiKey, requireKeyForRemote: false });
    if (!ep.ok) return ep;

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

    const record = {
      id,
      name,
      protocol,
      baseUrl: ep.baseUrl,
      apiKey,
      models,
      createdAt: existing ? existing.createdAt : now,
      updatedAt: now,
    };

    if (existingIdx >= 0) providers[existingIdx] = record;
    else providers.push(record);

    writeAll(providers);
    return { ok: true, provider: toPublicRecord(record), keyCleared: Boolean(existing?.apiKey) && !apiKey && input.clearApiKey !== true };
  }

  function remove(id) {
    const cleanId = typeof id === 'string' ? id.trim() : '';
    if (!cleanId) return { ok: false, code: 'invalid-id', error: 'Thiếu ID nhà cung cấp.' };
    const providers = readAll();
    const next = providers.filter((p) => p.id !== cleanId);
    if (next.length === providers.length) return { ok: true, removed: false };
    writeAll(next);
    return { ok: true, removed: true };
  }

  function resolveTarget(ref) {
    const { providerId, model } = parseModelRef(ref);
    if (!providerId || !model) {
      return { ok: false, code: 'invalid-target', error: 'Định dạng model phải là <providerId>::<model>.' };
    }
    const provider = getRaw(providerId);
    if (!provider) {
      return { ok: false, code: 'provider-not-found', error: `Không tìm thấy nhà cung cấp "${providerId}".` };
    }
    return { ok: true, provider, model, ref: formatModelRef(provider.id, model) };
  }

  return { filePath, list, listRaw, getRaw, planUpsert: (input) => { const p = planUpsert(input); return p.ok ? { ok: true, isNew: p.isNew, endpointChanged: p.endpointChanged, origin: p.origin, baseUrl: p.baseUrl, name: p.name } : p; }, upsert, remove, resolveTarget };
}

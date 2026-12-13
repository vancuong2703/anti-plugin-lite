// Per-model Thinking effort memory + last external mode persistence (renderer-side localStorage with in-memory fallback).

const STORAGE_KEY = 'agyLite.thinkingMemory';
const MODE_KEY = 'agyLite.lastExternalMode';
const VALID_TIERS = new Set(['off', 'low', 'medium', 'high', 'xhigh']);
const VALID_MODES = new Set(['direct', 'orchestrator']);

let memMap = {};
let memLastMode = '';

function readStore() {
  try {
    const ls = globalThis.localStorage;
    if (!ls || typeof ls.getItem !== 'function') return { ...memMap };
    const raw = ls.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const clean = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (typeof k === 'string' && k.trim() && VALID_TIERS.has(v)) clean[k] = v;
    }
    return clean;
  } catch {
    return { ...memMap };
  }
}

function writeStore(map) {
  memMap = { ...map };
  try {
    const ls = globalThis.localStorage;
    if (ls && typeof ls.setItem === 'function') {
      ls.setItem(STORAGE_KEY, JSON.stringify(map));
    }
  } catch { /* ignore private-mode / quota errors */ }
}

export function getThinkingMemory(modelKey) {
  const k = typeof modelKey === 'string' ? modelKey.trim() : '';
  if (!k) return '';
  const map = readStore();
  return VALID_TIERS.has(map[k]) ? map[k] : '';
}

export function setThinkingMemory(modelKey, tier) {
  const k = typeof modelKey === 'string' ? modelKey.trim() : '';
  const t = typeof tier === 'string' ? tier.trim().toLowerCase() : '';
  if (!k || !VALID_TIERS.has(t)) return false;
  const map = readStore();
  if (map[k] === t) return true;
  map[k] = t;
  writeStore(map);
  return true;
}

export function getAllThinkingMemory() {
  return readStore();
}

export function clearThinkingMemory() {
  memMap = {};
  memLastMode = '';
  try {
    const ls = globalThis.localStorage;
    if (ls && typeof ls.removeItem === 'function') {
      ls.removeItem(STORAGE_KEY);
      ls.removeItem(MODE_KEY);
    }
  } catch { /* ignore */ }
}

export function getLastExternalMode() {
  try {
    const ls = globalThis.localStorage;
    if (ls && typeof ls.getItem === 'function') {
      const v = String(ls.getItem(MODE_KEY) || '').trim();
      if (VALID_MODES.has(v)) return v;
    }
  } catch { /* ignore */ }
  return VALID_MODES.has(memLastMode) ? memLastMode : '';
}

export function setLastExternalMode(mode) {
  const m = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
  if (!VALID_MODES.has(m)) return false;
  memLastMode = m;
  try {
    const ls = globalThis.localStorage;
    if (ls && typeof ls.setItem === 'function') ls.setItem(MODE_KEY, m);
  } catch { /* ignore */ }
  return true;
}

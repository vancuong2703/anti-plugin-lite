import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export const CONTEXT_LIMITS = [0, 256000, 500000, 1000000];
export const QUOTA_POLL_SECONDS = [10, 20, 30, 60, 120, 300];
export const LANGUAGES = Object.freeze(['vi', 'en']);
export const EXTERNAL_MODES = Object.freeze(['native', 'direct', 'orchestrator']);
export const EXTERNAL_PERMISSIONS = Object.freeze(['read-only', 'workspace-write', 'workspace-exec']);
export const DEFAULT_RING_COLOR = '#22c55e';

const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
const MODEL_REF_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}::[^\x00-\x1f\x7f]{1,160}$/;
const COLOR_KEYS = new Set(['quota5hColor', 'quotaWeekColor', 'contextColor']);

export const DEFAULTS = Object.freeze({
  enabled: true, language: 'vi', composerBar: true, quotaPollSeconds: 30,
  quota5hColor: DEFAULT_RING_COLOR, quotaWeekColor: DEFAULT_RING_COLOR, contextColor: DEFAULT_RING_COLOR,
  outline: true, vietnamese: true,
  turnTiming: true, toolToggle: true, compact: true, tokenStats: true, accountHistory: true,
  fullTextSearch: true, subagentInfo: true, exportMarkdown: true,
  stageUpdates: true, efficientIO: true, contextLimit: 0, branching: true,
  messageEdit: true, fileMenu: true, runningGroup: true, importer: true,
  externalModels: true, externalMode: 'native', externalDefaultModel: '',
  externalSubagents: true, externalPermission: 'read-only',
  // ISO time of the native confirmation that raised externalPermission. Only the sidecar writes it.
  externalPermissionConfirmedAt: '',
});

export const CONFIRM_MARKER = 'externalPermissionConfirmedAt';
const ISO_RE = /^\d{4}-\d{2}-\d{2}T[0-9:.]{5,18}Z$/;

const valid = (key, v) => {
  if (key === 'contextLimit') return CONTEXT_LIMITS.includes(v);
  if (key === 'quotaPollSeconds') return QUOTA_POLL_SECONDS.includes(v);
  if (key === 'language') return LANGUAGES.includes(v);
  if (key === 'externalMode') return EXTERNAL_MODES.includes(v);
  if (key === 'externalPermission') return EXTERNAL_PERMISSIONS.includes(v);
  if (key === CONFIRM_MARKER) return typeof v === 'string' && (v === '' || ISO_RE.test(v));
  if (key === 'externalDefaultModel') return typeof v === 'string' && v.length <= 240 && (v === '' || MODEL_REF_RE.test(v));
  if (COLOR_KEYS.has(key)) return typeof v === 'string' && HEX_COLOR_RE.test(v);
  return typeof v === 'boolean';
};

export function validatePatch(patch) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw new Error('INVALID_VALUE:patch');
  for (const [k, v] of Object.entries(patch)) {
    if (!Object.hasOwn(DEFAULTS, k)) throw new Error(`UNKNOWN_KEY:${k}`);
    if (!valid(k, v)) throw new Error(`INVALID_VALUE:${k}`);
  }
}

/** Lenient: keeps known keys with valid values, defaults for the rest. */
export function normalizeSettings(obj) {
  const out = { ...DEFAULTS };
  if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
    for (const k of Object.keys(DEFAULTS)) if (Object.hasOwn(obj, k) && valid(k, obj[k])) out[k] = obj[k];
  }
  return out;
}

const hasConfirmedRaise = (o) => typeof o[CONFIRM_MARKER] === 'string' && ISO_RE.test(o[CONFIRM_MARKER]);

export function createSettingsStore(dataDir) {
  const file = path.join(dataDir, 'settings.json');

  function write(next) {
    fs.mkdirSync(dataDir, { recursive: true });
    const tmp = `${file}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
    try { if (fs.existsSync(file)) fs.copyFileSync(file, `${file}.bak`); } catch { /* ignore */ }
    fs.renameSync(tmp, file);
  }

  function read() {
    let raw;
    try { raw = fs.readFileSync(file, 'utf8'); } catch { return { ...DEFAULTS }; }
    let parsed;
    try { parsed = JSON.parse(raw); } catch {
      // Keep the unreadable file for recovery instead of silently resetting over it (M3).
      try { fs.renameSync(file, `${file}.corrupt-${Date.now()}`); } catch { /* ignore */ }
      return { ...DEFAULTS };
    }
    const out = normalizeSettings(parsed);
    // N1 migration: a ceiling above read-only that was never confirmed natively (old default
    // 'workspace-write', or set by the page) drops back to read-only once, and is saved.
    if (out.externalPermission !== 'read-only' && !hasConfirmedRaise(out)) {
      out.externalPermission = 'read-only';
      try { write(out); } catch { /* still returned as read-only */ }
    }
    return out;
  }

  return {
    get: read,
    /** `trusted` is only passed by the sidecar after a native confirmation; the page never can. */
    set(patch, { trusted = false } = {}) {
      let clean = patch;
      if (patch && typeof patch === 'object' && !Array.isArray(patch) && Object.hasOwn(patch, CONFIRM_MARKER) && !trusted) {
        clean = { ...patch };
        delete clean[CONFIRM_MARKER];
      }
      validatePatch(clean);
      const next = { ...read(), ...clean };
      write(next);
      return next;
    },
  };
}

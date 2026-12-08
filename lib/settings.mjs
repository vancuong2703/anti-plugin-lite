import fs from 'node:fs';
import path from 'node:path';

export const CONTEXT_LIMITS = [0, 256000, 500000, 1000000];

export const DEFAULTS = Object.freeze({
  enabled: true, composerBar: true, outline: true, vietnamese: true,
  turnTiming: true, toolToggle: true, compact: true, tokenStats: true,
  fullTextSearch: true, subagentInfo: true, exportMarkdown: true,
  stageUpdates: true, efficientIO: true, contextLimit: 0, branching: true,
  messageEdit: true, fileMenu: true, runningGroup: true, importer: true,
});

const valid = (key, v) =>
  key === 'contextLimit' ? CONTEXT_LIMITS.includes(v) : typeof v === 'boolean';

function validate(patch) {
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

export function createSettingsStore(dataDir) {
  const file = path.join(dataDir, 'settings.json');
  const read = () => {
    try { return normalizeSettings(JSON.parse(fs.readFileSync(file, 'utf8'))); }
    catch { return { ...DEFAULTS }; }
  };
  return {
    get: read,
    set(patch) {
      validate(patch);
      const next = { ...read(), ...patch };
      fs.mkdirSync(dataDir, { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2));
      fs.renameSync(tmp, file);
      return next;
    },
  };
}

import { parseSession, sessionStamp } from './session.mjs';
import { usageStats } from './stats.mjs';
import { summarizeSubagents } from './subagents.mjs';
import { searchTranscripts } from './search.mjs';
import { exportMarkdown } from './export-md.mjs';
import { listOpenWithApps, openFileWithApp, revealInExplorer, parseFileUri, readLocalFileForAttach } from './open-with.mjs';

const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;
const APP_ID_RE = /^[a-z0-9_-]{1,64}$/i;

const checkId = (id) => {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('INVALID_ID');
  return id;
};

const bad = () => new Error('INVALID_PARAMS');
const okId = (id) => typeof id === 'string' && ID_RE.test(id);
const okUri = (u) => typeof u === 'string' && u.length >= 8 && u.length <= 4096 && u.startsWith('file://');
const okPosIntOrNull = (v) => v == null || (Number.isInteger(v) && v > 0);
const RANGES = ['today', '7d', 'all'];
const SCOPES = ['all', 'text', 'code'];
const REAL_DEPS = {
  usageStats, summarizeSubagents, searchTranscripts, exportMarkdown,
  listOpenWithApps, openFileWithApp, revealInExplorer, parseFileUri, readLocalFileForAttach,
};

export function createRpc({ settings, appData, version = '0.1.0', deps = {} }) {
  const d = { ...REAL_DEPS, ...deps };
  const methods = {
    health: () => ({ version }),
    'settings.get': () => settings.get(),
    'settings.set': ({ patch } = {}) => settings.set(patch),
    'session.stamp': ({ id } = {}) => sessionStamp(appData, checkId(id)),
    'session.state': ({ id } = {}) => parseSession(appData, checkId(id)),
    'stats.usage': ({ range } = {}) => {
      if (!RANGES.includes(range)) throw bad();
      return d.usageStats(appData, { range });
    },
    'subagents.stats': ({ ids } = {}) => {
      if (!Array.isArray(ids) || ids.length < 1 || ids.length > 64 || !ids.every(okId)) throw bad();
      return d.summarizeSubagents(appData, ids);
    },
    'search.query': ({ query, scope = 'all', excludeIds = [] } = {}) => {
      if (typeof query !== 'string' || query.length < 1 || query.length > 200) throw bad();
      if (!SCOPES.includes(scope) || !Array.isArray(excludeIds)) throw bad();
      return d.searchTranscripts(query, { appData, scope, excludeIds: excludeIds.slice(0, 500).filter(okId), maxResults: 24 });
    },
    'export.markdown': ({ id, title = '' } = {}) => {
      if (!okId(id)) throw bad();
      return d.exportMarkdown(appData, id, { title: String(title).slice(0, 200) });
    },
    'file.openWithList': () => ({ apps: d.listOpenWithApps() }),
    'file.openWith': ({ uri, appId, line = null, column = null } = {}) => {
      if (!okUri(uri) || typeof appId !== 'string' || !APP_ID_RE.test(appId) || !okPosIntOrNull(line) || !okPosIntOrNull(column)) throw bad();
      return d.openFileWithApp(uri, appId, { line, column });
    },
    'file.reveal': ({ uri } = {}) => {
      if (!okUri(uri)) throw bad();
      return d.revealInExplorer(uri);
    },
    'file.path': ({ uri } = {}) => {
      if (!okUri(uri)) throw bad();
      return { path: d.parseFileUri(uri).filePath };
    },
    'file.attach': ({ uri } = {}) => {
      if (!okUri(uri)) throw bad();
      return d.readLocalFileForAttach(uri);
    },
  };
  return async (method, params = {}) => {
    if (typeof method !== 'string' || !Object.hasOwn(methods, method)) throw new Error(`UNKNOWN_METHOD:${method}`);
    if (!method.startsWith('settings.') && method !== 'health' && settings.get().enabled === false) throw new Error('DISABLED');
    return methods[method](params ?? {});
  };
}

import path from 'node:path';
import { parseSession, sessionStamp } from './session.mjs';
import { readDatabase } from './database.mjs';
import { usageStats } from './stats.mjs';
import { summarizeSubagents } from './subagents.mjs';
import { searchTranscripts } from './search.mjs';
import { exportMarkdown } from './export-md.mjs';
import { listOpenWithApps, openFileWithApp, revealInExplorer, parseFileUri, readLocalFileForAttach } from './open-with.mjs';
import { PROVIDER_PRESETS, listModels as listAiModels, testConnection as testAiConnection } from './ai-provider.mjs';
import { createAiProvidersStore } from './ai-providers-store.mjs';
import { createExternalRunner } from './external-runner.mjs';
import { createAccountHistoryStore } from './account-history.mjs';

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
  readDatabase, usageStats, summarizeSubagents, searchTranscripts, exportMarkdown,
  listOpenWithApps, openFileWithApp, revealInExplorer, parseFileUri, readLocalFileForAttach,
  listAiModels, testAiConnection,
};

export function createRpc({ settings, appData, dataDir = null, version = '0.1.0', deps = {} }) {
  const d = { ...REAL_DEPS, ...deps };
  const resolvedDataDir = dataDir || path.join(appData || '.', 'plugin_data', 'agy-lite');
  const providersStore = deps.providersStore ?? createAiProvidersStore(resolvedDataDir);
  const accountStore = deps.accountStore ?? createAccountHistoryStore(resolvedDataDir);
  const externalRunner = deps.externalRunner ?? createExternalRunner({
    dataDir: resolvedDataDir,
    providersStore,
    settingsStore: settings,
  });

  function resolveProviderConfig(params = {}) {
    const id = typeof params.id === 'string' ? params.id.trim() : '';
    const stored = id ? providersStore.getRaw(id) : null;
    if (id && !stored && !params.protocol && !params.baseUrl) {
      throw new Error('PROVIDER_NOT_FOUND');
    }
    const rawKey = typeof params.apiKey === 'string' ? params.apiKey.trim() : '';
    return {
      protocol: params.protocol || stored?.protocol || '',
      baseUrl: params.baseUrl !== undefined && params.baseUrl !== '' ? params.baseUrl : (stored?.baseUrl ?? ''),
      apiKey: params.clearApiKey ? '' : (rawKey || stored?.apiKey || ''),
    };
  }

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
    'providers.list': () => ({ providers: providersStore.list(), presets: PROVIDER_PRESETS }),
    'providers.upsert': (params = {}) => providersStore.upsert(params),
    'providers.delete': ({ id } = {}) => {
      if (!okId(id)) throw bad();
      const res = providersStore.remove(id);
      const curDefault = settings.get().externalDefaultModel || '';
      if (res.removed && curDefault.startsWith(`${id}::`)) {
        try { settings.set({ externalDefaultModel: '' }); } catch { /* ignore */ }
      }
      return res;
    },
    'providers.test': (params = {}) => d.testAiConnection(resolveProviderConfig(params), { model: String(params.model || '') }),
    'providers.models': (params = {}) => d.listAiModels(resolveProviderConfig(params)),
    'external.run': (params = {}) => {
      const { sessionId, target, prompt, cwd, conversationId, role, permission, maxSteps, timeoutMs, waitMs = 0, waitOnly = false, mode = 'agent' } = params;
      if (!waitOnly && (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 64000)) throw bad();
      let effCwd = typeof cwd === 'string' ? cwd.trim() : '';
      if (!effCwd && okId(conversationId)) {
        try {
          const ws = d.readDatabase(appData, conversationId)?.workspace;
          if (typeof ws === 'string' && ws.startsWith('file://')) effCwd = d.parseFileUri(ws).filePath;
          else if (typeof ws === 'string') effCwd = ws;
        } catch { /* ignore */ }
      }
      return externalRunner.runSession({ sessionId, target, prompt, cwd: effCwd, role, permission, maxSteps, timeoutMs, waitMs, waitOnly, mode });
    },
    'external.poll': ({ sessionId } = {}) => {
      if (!okId(sessionId)) throw bad();
      return externalRunner.getSession(sessionId);
    },
    'external.cancel': ({ sessionId } = {}) => {
      if (!okId(sessionId)) throw bad();
      return externalRunner.cancelSession(sessionId);
    },
    'external.sessions': () => ({ sessions: externalRunner.listSessions() }),
    'external.deleteSession': ({ sessionId } = {}) => {
      if (!okId(sessionId)) throw bad();
      return externalRunner.deleteSession(sessionId);
    },
    'accounts.list': () => accountStore.list(),
    'accounts.sync': (params = {}) => {
      if (typeof params.signedIn !== 'boolean') throw bad();
      accountStore.sync(params);
      return accountStore.list();
    },
    'accounts.remove': ({ email } = {}) => {
      if (typeof email !== 'string' || !email.trim() || email.length > 200) throw bad();
      const res = accountStore.remove(email);
      return { ...res, ...accountStore.list() };
    },
  };
  return async (method, params = {}) => {
    if (typeof method !== 'string' || !Object.hasOwn(methods, method)) throw new Error(`UNKNOWN_METHOD:${method}`);
    if (!method.startsWith('settings.') && !method.startsWith('providers.') && method !== 'accounts.list' && method !== 'accounts.remove' && method !== 'health' && settings.get().enabled === false) throw new Error('DISABLED');
    return methods[method](params ?? {});
  };
}

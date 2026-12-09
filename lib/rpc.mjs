import path from 'node:path';
import { validatePatch, CONFIRM_MARKER } from './settings.mjs';
const PERM_RANK = { 'read-only': 0, 'workspace-write': 1, 'workspace-exec': 2 };
import { parseSession, sessionStamp } from './session.mjs';
import { readDatabase, readWorkspace, listWorkspaces } from './database.mjs';
import { usageStats } from './stats.mjs';
import { summarizeSubagents } from './subagents.mjs';
import { searchTranscripts } from './search.mjs';
import { exportMarkdown } from './export-md.mjs';
import { listOpenWithApps, openFileWithApp, revealInExplorer, parseFileUri, readLocalFileForAttach } from './open-with.mjs';
import { PROVIDER_PRESETS, listModels as listAiModels, testConnection as testAiConnection, validateAiEndpoint } from './ai-provider.mjs';
import { createAiProvidersStore } from './ai-providers-store.mjs';
import { createExternalRunner } from './external-runner.mjs';
import { createAccountHistoryStore } from './account-history.mjs';
import { confirmNative, serializeConfirm } from './confirm.mjs';
import { createPathGuard, isInside, realpathLoose } from './path-guard.mjs';
import fs from 'node:fs';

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
  readDatabase, readWorkspace, listWorkspaces, usageStats, summarizeSubagents, searchTranscripts, exportMarkdown,
  listOpenWithApps, openFileWithApp, revealInExplorer, parseFileUri, readLocalFileForAttach,
  listAiModels, testAiConnection, confirmNative,
  realpath: (p) => realpathLoose(p),
  isDirectory: (p) => fs.statSync(p).isDirectory(),
};
const pathKey = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

export function createRpc({ settings, appData, dataDir = null, version = '0.1.0', deps = {} }) {
  const d = { ...REAL_DEPS, ...deps };
  const confirm = serializeConfirm(d.confirmNative, { now: d.now ?? Date.now });
  const resolvedDataDir = dataDir || path.join(appData || '.', 'plugin_data', 'agy-lite');
  const guard = deps.pathGuard ?? createPathGuard({ dataDir: resolvedDataDir });
  const approvedCwds = new Set(); // realpaths the user approved in a native dialog during this process
  const brainDir = path.join(appData || '.', 'brain');
  const fileGuard = deps.fileGuard ?? createPathGuard({ dataDir: resolvedDataDir, allowInside: [brainDir] });
  const approvedFiles = new Set();
  let rootsCache = { at: 0, roots: [] };
  const providersStore = deps.providersStore ?? createAiProvidersStore(resolvedDataDir);
  const accountStore = deps.accountStore ?? createAccountHistoryStore(resolvedDataDir);
  const externalRunner = deps.externalRunner ?? createExternalRunner({
    dataDir: resolvedDataDir,
    providersStore,
    settingsStore: settings,
  });

  // A stored key is only reused for the exact endpoint it was saved with (I1).
  async function resolveProviderConfig(params = {}) {
    const id = typeof params.id === 'string' ? params.id.trim() : '';
    const stored = id ? await providersStore.getRaw(id) : null;
    if (id && !stored && !params.protocol && !params.baseUrl) {
      throw new Error('PROVIDER_NOT_FOUND');
    }
    const rawKey = typeof params.apiKey === 'string' ? params.apiKey.trim() : '';
    const protocol = params.protocol || stored?.protocol || '';
    const baseUrl = params.baseUrl !== undefined && params.baseUrl !== '' ? params.baseUrl : (stored?.baseUrl ?? '');
    let storedKeyUsable = false;
    if (stored?.apiKey) {
      const ep = validateAiEndpoint({ protocol, baseUrl, requireKeyForRemote: false });
      storedKeyUsable = ep.ok && ep.protocol === stored.protocol && ep.baseUrl === stored.baseUrl;
    }
    return {
      protocol,
      baseUrl,
      apiKey: params.clearApiKey ? '' : (rawKey || (storedKeyUsable ? stored.apiKey : '')),
    };
  }

  function conversationWorkspace(conversationId) {
    if (!okId(conversationId)) return '';
    try {
      const ws = d.readWorkspace(appData, conversationId);
      if (typeof ws === 'string' && ws.startsWith('file://')) return d.parseFileUri(ws).filePath;
      if (typeof ws === 'string') return ws;
    } catch { /* ignore */ }
    return '';
  }

  const safeReal = (p) => { try { return d.realpath(p); } catch { return ''; } };
  const toPath = (ws) => (typeof ws === 'string' && ws.startsWith('file://') ? d.parseFileUri(ws).filePath : ws);

  // Folders a file RPC may touch without asking: the conversation's workspace, every workspace
  // known from the conversation DBs (cached 30 s) and Antigravity's brain folder. Roots that are
  // themselves too broad (drive root, profile, AppData) never count.
  function knownFileRoots(conversationId) {
    if (Date.now() - rootsCache.at > 30_000) {
      let list = [];
      try { list = d.listWorkspaces(appData) || []; } catch { list = []; }
      const roots = [];
      for (const ws of list) {
        try { const r = safeReal(toPath(ws)); if (r && !guard.deniedWorkdir(r)) roots.push(r); } catch { /* skip */ }
      }
      rootsCache = { at: Date.now(), roots };
    }
    const own = conversationWorkspace(conversationId);
    const ownReal = own ? safeReal(own) : '';
    return [...(ownReal && !guard.deniedWorkdir(ownReal) ? [ownReal] : []), ...rootsCache.roots, safeReal(brainDir) || brainDir];
  }

  // File RPCs only act inside known workspaces; anything else needs a native confirmation, and
  // the plugin data folder / ~/.gemini (except brain) are always refused (I8).
  async function checkFileAccess(uri, conversationId, verb) {
    const { filePath } = d.parseFileUri(uri);
    const real = safeReal(filePath) || filePath;
    if (fileGuard.deniedPath(filePath) || fileGuard.deniedPath(real)) throw new Error('PATH_DENIED');
    if (knownFileRoots(conversationId).some((r) => isInside(r, real))) return;
    if (approvedFiles.has(pathKey(real))) return;
    const yes = await confirm({ title: 'Agy Lite', message: `Agy Lite: cho phép ${verb} file nằm ngoài workspace?\n\n${real}`, kind: 'path' });
    if (!yes) throw new Error('PATH_NOT_ALLOWED');
    approvedFiles.add(pathKey(real));
  }

  // Server-side cwd for external.run: the conversation's workspace (or a folder inside it) is allowed;
  // any other folder needs a native confirmation; roots and sensitive folders are always refused (C1).
  async function resolveRunCwd({ cwd, conversationId, sessionId }) {
    const ws = conversationWorkspace(conversationId);
    let prevCwd = '';
    if (okId(sessionId)) {
      const prev = externalRunner.getSession(sessionId);
      if (prev?.ok) prevCwd = prev.cwd || '';
    }
    const requested = (typeof cwd === 'string' ? cwd.trim() : '') || ws || prevCwd;
    if (!requested) return { ok: true, cwd: '' };
    if (!path.isAbsolute(requested)) {
      return { ok: false, code: 'cwd-invalid', error: 'Thư mục làm việc phải là đường dẫn tuyệt đối.' };
    }
    let real;
    try {
      real = d.realpath(requested);
      if (!d.isDirectory(real)) throw new Error('not a dir');
    } catch {
      return { ok: false, code: 'cwd-not-found', error: 'Không tìm thấy thư mục làm việc.' };
    }
    if (guard.deniedWorkdir(requested) || guard.deniedWorkdir(real)) {
      return { ok: false, code: 'cwd-denied', error: 'Không cho phép dùng thư mục này làm workspace (ổ đĩa gốc, thư mục người dùng, AppData hoặc ~/.gemini).' };
    }
    let wsReal = '';
    if (ws) { try { wsReal = d.realpath(ws); } catch { wsReal = ''; } }
    if (wsReal && isInside(wsReal, real)) return { ok: true, cwd: real };
    if (approvedCwds.has(pathKey(real))) return { ok: true, cwd: real };
    const yes = await confirm({
      title: 'Agy Lite',
      message: `Agy Lite: cho phép model ngoài làm việc trong thư mục này (ngoài workspace của cuộc trò chuyện)?\n\n${real}`,
      kind: 'cwd',
    });
    if (!yes) return { ok: false, code: 'cwd-denied', error: 'Bạn đã từ chối cho model ngoài dùng thư mục này.' };
    approvedCwds.add(pathKey(real));
    return { ok: true, cwd: real };
  }

  const methods = {
    health: () => ({ version }),
    'settings.get': () => settings.get(),
    'settings.set': async ({ patch } = {}) => {
      // The confirmation marker is sidecar-only: a page-supplied value is dropped (N1).
      if (patch && typeof patch === 'object' && !Array.isArray(patch) && Object.hasOwn(patch, CONFIRM_MARKER)) {
        patch = { ...patch };
        delete patch[CONFIRM_MARKER];
      }
      validatePatch(patch);
      const cur = settings.get().externalPermission;
      const want = patch.externalPermission;
      // Every raise of the ceiling needs a native confirmation, workspace-write included (N1):
      // writing .git/config or hooks in a workspace is already code execution.
      if (want !== undefined && PERM_RANK[want] > (PERM_RANK[cur] ?? 0)) {
        const message = want === 'workspace-exec'
          ? 'Agy Lite: cho phép model ngoài chạy lệnh trong workspace?\n\nQuyền này tương đương toàn quyền của bạn trên máy: model có thể chạy bất kỳ lệnh PowerShell nào.'
          : 'Agy Lite: cho phép model ngoài ghi và sửa file trong workspace?\n\nModel có thể thay đổi mã nguồn của bạn.';
        const yes = await confirm({ title: 'Agy Lite', message, kind: 'permission' });
        if (!yes) throw new Error('CONFIRM_DENIED');
        return settings.set({ ...patch, [CONFIRM_MARKER]: new Date().toISOString() }, { trusted: true });
      }
      return settings.set(patch);
    },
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
    'file.openWith': async ({ uri, appId, line = null, column = null, conversationId } = {}) => {
      if (!okUri(uri) || typeof appId !== 'string' || !APP_ID_RE.test(appId) || !okPosIntOrNull(line) || !okPosIntOrNull(column)) throw bad();
      await checkFileAccess(uri, conversationId, 'mở');
      return d.openFileWithApp(uri, appId, { line, column });
    },
    'file.reveal': async ({ uri, conversationId } = {}) => {
      if (!okUri(uri)) throw bad();
      await checkFileAccess(uri, conversationId, 'mở thư mục chứa');
      return d.revealInExplorer(uri);
    },
    'file.path': ({ uri } = {}) => {
      if (!okUri(uri)) throw bad();
      return { path: d.parseFileUri(uri).filePath };
    },
    'file.attach': async ({ uri, conversationId } = {}) => {
      if (!okUri(uri)) throw bad();
      await checkFileAccess(uri, conversationId, 'đính kèm (gửi nội dung)');
      return d.readLocalFileForAttach(uri);
    },
    'providers.list': () => ({ providers: providersStore.list(), presets: PROVIDER_PRESETS }),
    'providers.upsert': async (params = {}) => {
      const plan = await providersStore.planUpsert(params);
      if (!plan.ok) return plan;
      if (plan.isNew || plan.endpointChanged) {
        const message = plan.isNew
          ? `Agy Lite: lưu nhà cung cấp API mới tới ${plan.origin}?`
          : `Agy Lite: đổi địa chỉ nhà cung cấp API "${plan.name}" sang ${plan.origin}?`;
        const yes = await confirm({ title: 'Agy Lite', message: `${message}\n\nAPI key và nội dung trò chuyện sẽ được gửi tới địa chỉ này.`, kind: `provider:${plan.origin}` });
        if (!yes) return { ok: false, code: 'confirm-denied', error: 'Bạn đã từ chối lưu nhà cung cấp này.' };
      }
      return providersStore.upsert(params);
    },
    'providers.delete': async ({ id } = {}) => {
      if (!okId(id)) throw bad();
      const res = await providersStore.remove(id);
      const curDefault = settings.get().externalDefaultModel || '';
      if (res.removed && curDefault.startsWith(`${id}::`)) {
        try { settings.set({ externalDefaultModel: '' }); } catch { /* ignore */ }
      }
      return res;
    },
    'providers.test': async (params = {}) => d.testAiConnection(await resolveProviderConfig(params), { model: String(params.model || '').slice(0, 160) }),
    'providers.models': async (params = {}) => d.listAiModels(await resolveProviderConfig(params)),
    'external.run': async (params = {}) => {
      const { sessionId, target, prompt, cwd, conversationId, role, permission, maxSteps, timeoutMs, waitMs = 0, waitOnly = false, mode = 'agent' } = params;
      if (sessionId !== undefined && sessionId !== null && sessionId !== '' && !okId(sessionId)) throw bad();
      if (target !== undefined && target !== null && (typeof target !== 'string' || target.length > 240)) throw bad();
      if (role !== undefined && role !== null && (typeof role !== 'string' || role.length > 80)) throw bad();
      if (cwd !== undefined && cwd !== null && (typeof cwd !== 'string' || cwd.length > 1024)) throw bad();
      if (permission !== undefined && permission !== null && typeof permission !== 'string') throw bad();
      if (waitOnly) {
        if (!okId(sessionId)) throw bad();
        return externalRunner.runSession({ sessionId, waitMs, waitOnly: true });
      }
      if (typeof prompt !== 'string' || !prompt.trim() || prompt.length > 64000) throw bad();
      if (settings.get().externalModels === false) throw new Error('FEATURE_DISABLED');
      const effMode = mode === 'chat' ? 'chat' : 'agent';
      let effCwd = '';
      if (effMode === 'agent') {
        const res = await resolveRunCwd({ cwd, conversationId, sessionId });
        if (!res.ok) return res;
        effCwd = res.cwd;
      }
      return externalRunner.runSession({ sessionId, target, prompt, cwd: effCwd, inheritCwd: false, role, permission, maxSteps, timeoutMs, waitMs, waitOnly: false, mode: effMode });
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
      if (settings.get().accountHistory !== false) accountStore.sync(params);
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

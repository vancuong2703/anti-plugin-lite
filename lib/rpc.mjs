import path from 'node:path';
import { validatePatch, CONFIRM_MARKER, PERM_RANK, AUTO_PERMISSIONS } from './settings.mjs';
import { EXTERNAL_THINKING_LEVELS, normalizeServiceTier, sanitizeCustomHeaders } from './model-meta.mjs';
import { parseSession, sessionStamp, readExternalSessionIds } from './session.mjs';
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
import { createQuotaMeterStore } from './quota-meter.mjs';
import { confirmNative } from './confirm.mjs';
import { createApprovalBroker } from './approval.mjs';
import { createApprovalsStore, APPROVAL_ACTIONS } from './approvals-store.mjs';
import { isTrustedProviderOrigin } from './provider-presets.mjs';
import { createPathGuard, isInside, realpathLoose } from './path-guard.mjs';
import { moveLocalConversation } from './move-conversation.mjs';
import { scanClaudeCode } from './importers/claude-code.mjs';
import { scanCodex } from './importers/codex.mjs';
import { scanDeepSeekHarness } from './importers/deepseek-harness.mjs';
import { parseChatGptExport, findChatGptExports } from './importers/chatgpt.mjs';
import { planImport, readImportLedger } from './importers/planner.mjs';
import { executeImport } from './importers/executor.mjs';
import { pickChatGptFile } from './importers/file-picker.mjs';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';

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
const IMPORT_SOURCES = new Set(['claude-code', 'codex', 'chatgpt', 'deepseek-harness']);
const IMPORT_SCAN_TTL_MS = 30 * 60 * 1000;
const IMPORT_SCAN_MAX = 5;
const CHATGPT_MAX_BYTES = 50 * 1024 * 1024;
const CHATGPT_MAX_B64_CHARS = 70_000_000;
const REAL_DEPS = {
  readDatabase, readWorkspace, listWorkspaces, usageStats, summarizeSubagents, readExternalSessionIds, searchTranscripts, exportMarkdown,
  listOpenWithApps, openFileWithApp, revealInExplorer, parseFileUri, readLocalFileForAttach,
  listAiModels, testAiConnection, confirmNative, moveLocalConversation,
  scanClaudeCode, scanCodex, scanDeepSeekHarness, parseChatGptExport, findChatGptExports, planImport, readImportLedger, executeImport, pickChatGptFile,
  realpath: (p) => realpathLoose(p),
  isDirectory: (p) => fs.statSync(p).isDirectory(),
};
const pathKey = (p) => (process.platform === 'win32' ? path.resolve(p).toLowerCase() : path.resolve(p));

function sanitizePlanForUi(plan) {
  if (!plan || typeof plan !== 'object') return plan;
  return {
    ...plan,
    mcpServers: Array.isArray(plan.mcpServers)
      ? plan.mcpServers.map(({ config: _omit, ...rest }) => rest)
      : [],
  };
}

export function createRpc({ settings, appData, dataDir = null, projectsDir = null, configJson = null, pluginsDir = null, home = null, version = '0.1.0', deps = {} }) {
  const d = { ...REAL_DEPS, settingsStore: settings, ...deps };
  // Every question goes through the approval broker: in-app card first (deps.showInApp, wired to
  // lib/cdp.mjs by the host), native dialog as fallback, one shared anti-spam gate (N2).
  const approval = deps.approval ?? createApprovalBroker({
    showInApp: typeof d.showInApp === 'function' ? d.showInApp : null,
    nativeConfirm: d.confirmNative,
    now: d.now ?? Date.now,
  });
  const lang = () => (settings.get()?.language === 'en' ? 'en' : 'vi');
  const tr = (vi, en) => (lang() === 'en' ? en : vi);
  // Every RPC question is a yes/no: only an explicit 'once' allows.
  const ask = async ({ kind, title, message, detail }) => (await approval.request({
    kind, title, message, detail, choices: ['once', 'deny'], lang: lang(),
  })) === 'once';
  const resolvedDataDir = dataDir || path.join(appData || '.', 'plugin_data', 'agy-lite');
  const resolvedProjectsDir = projectsDir || path.join(path.dirname(appData || '.'), 'config', 'projects');
  const resolvedConfigJson = configJson || path.join(path.dirname(resolvedProjectsDir), 'config.json');
  const resolvedPluginsDir = pluginsDir || path.join(path.dirname(resolvedProjectsDir), 'plugins');
  const resolvedHome = home || os.homedir();
  const importScans = new Map();
  const nowFn = () => (typeof d.now === 'function' ? d.now() : Date.now());
  function pruneImportScans() {
    const cutoff = nowFn() - IMPORT_SCAN_TTL_MS;
    for (const [k, v] of importScans) {
      if (v.createdAt < cutoff) importScans.delete(k);
    }
    while (importScans.size > IMPORT_SCAN_MAX) {
      const oldestKey = importScans.keys().next().value;
      if (oldestKey === undefined) break;
      importScans.delete(oldestKey);
    }
  }
  function getCachedScan(scanId) {
    if (typeof scanId !== 'string' || !ID_RE.test(scanId)) throw bad();
    pruneImportScans();
    const entry = importScans.get(scanId);
    if (!entry) throw new Error('SCAN_NOT_FOUND');
    return entry;
  }
  const guard = deps.pathGuard ?? createPathGuard({ dataDir: resolvedDataDir });
  const approvedCwds = new Set(); // realpaths the user approved (in-app card or native dialog) during this process
  const brainDir = path.join(appData || '.', 'brain');
  const fileGuard = deps.fileGuard ?? createPathGuard({ dataDir: resolvedDataDir, allowInside: [brainDir] });
  const approvedFiles = new Set();
  let rootsCache = { at: 0, roots: [] };
  const providersStore = deps.providersStore ?? createAiProvidersStore(resolvedDataDir);
  const accountStore = deps.accountStore ?? createAccountHistoryStore(resolvedDataDir);
  const quotaMeter = deps.quotaMeter ?? createQuotaMeterStore({ dataDir: resolvedDataDir, appData });
  const approvalsStore = deps.approvalsStore ?? createApprovalsStore(resolvedDataDir);
  const externalRunner = deps.externalRunner ?? createExternalRunner({
    dataDir: resolvedDataDir,
    providersStore,
    settingsStore: settings,
    approval,
    approvalsStore,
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
    const ep = validateAiEndpoint({ protocol, baseUrl, requireKeyForRemote: false });
    const endpointMatched = Boolean(stored) && ep.ok && ep.protocol === stored.protocol && ep.baseUrl === stored.baseUrl;
    const storedKeyUsable = endpointMatched && Boolean(stored?.apiKey);
    const allowCustom = settings.get().externalCustomHeaders !== false;
    const rawHeaders = params.customHeaders !== undefined
      ? sanitizeCustomHeaders(params.customHeaders)
      : (endpointMatched ? sanitizeCustomHeaders(stored?.customHeaders) : {});
    const rawTier = params.serviceTier !== undefined
      ? normalizeServiceTier(params.serviceTier)
      : (endpointMatched ? normalizeServiceTier(stored?.serviceTier) : '');
    return {
      protocol,
      baseUrl,
      apiKey: params.clearApiKey ? '' : (rawKey || (storedKeyUsable ? stored.apiKey : '')),
      ...(allowCustom && Object.keys(rawHeaders).length ? { customHeaders: rawHeaders } : {}),
      ...(allowCustom && rawTier ? { serviceTier: rawTier } : {}),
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

  // File RPCs only act inside known workspaces; anything else needs the user's approval, and
  // the plugin data folder / ~/.gemini (except brain) are always refused (I8).
  async function checkFileAccess(uri, conversationId, verb) {
    const { filePath } = d.parseFileUri(uri);
    const real = safeReal(filePath) || filePath;
    if (fileGuard.deniedPath(filePath) || fileGuard.deniedPath(real)) throw new Error('PATH_DENIED');
    if (knownFileRoots(conversationId).some((r) => isInside(r, real))) return;
    if (approvedFiles.has(pathKey(real))) return;
    const yes = await ask({
      kind: 'path',
      title: tr(`Cho phép ${verb.vi} file nằm ngoài workspace?`, `Allow Agy Lite to ${verb.en} a file outside the workspace?`),
      message: tr('File này không thuộc workspace nào đã biết.', 'This file is not inside any known workspace.'),
      detail: real,
    });
    if (!yes) throw new Error('PATH_NOT_ALLOWED');
    approvedFiles.add(pathKey(real));
  }

  // Server-side cwd for external.run: the conversation's workspace (or a folder inside it) is allowed;
  // any other folder needs the user's approval; roots and sensitive folders are always refused (C1).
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
    const yes = await ask({
      kind: 'cwd',
      title: tr('Cho phép model ngoài làm việc trong thư mục này?', 'Allow the external model to work in this folder?'),
      message: tr('Thư mục này nằm ngoài workspace của cuộc trò chuyện.', "This folder is outside the conversation's workspace."),
      detail: real,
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
      // Raising into an auto-allow ceiling ('workspace-write' or 'workspace-exec') needs approval.
      // Switching to 'ask' (or lowering) never prompts because 'ask' prompts per action.
      if (want !== undefined && AUTO_PERMISSIONS.has(want) && PERM_RANK[want] > (PERM_RANK[cur] ?? 0)) {
        const exec = want === 'workspace-exec';
        const yes = await ask({
          kind: 'permission',
          title: exec
            ? tr('Cho phép model ngoài chạy lệnh trong workspace?', 'Allow external models to run commands in the workspace?')
            : tr('Cho phép model ngoài ghi và sửa file trong workspace?', 'Allow external models to write and edit files in the workspace?'),
          message: exec
            ? tr('Quyền này tương đương toàn quyền của bạn trên máy: model có thể chạy bất kỳ lệnh PowerShell nào.', 'This equals your full rights on this machine: the model can run any PowerShell command.')
            : tr('Model có thể thay đổi mã nguồn của bạn.', 'The model can change your source code.'),
          detail: '',
        });
        if (!yes) throw new Error('CONFIRM_DENIED');
        return settings.set(patch, { confirmedAt: new Date().toISOString() });
      }
      return settings.set(patch);
    },
    'dotGit.status': (params) => {
      const p = params ?? {};
      if (typeof p !== 'object' || Array.isArray(p) || Object.keys(p).length) throw bad();
      const cfg = settings.get();
      const enabled = cfg?.enabled === true && cfg?.dotGitEnabled === true;
      if (!enabled) return { provider: 'dot-git-mcp', enabled, status: 'disabled' };
      return d.dotGitStatus?.() ?? { provider: 'dot-git-mcp', enabled, status: 'unavailable' };
    },
    'dotGit.jobs': (params) => {
      const p = params ?? {};
      if (typeof p !== 'object' || Array.isArray(p) || Object.keys(p).length) throw bad();
      const cfg = settings.get();
      if (cfg?.enabled !== true || cfg?.dotGitEnabled !== true) return { jobs: [] };
      return { jobs: d.dotGitJobs?.list() ?? [] };
    },
    'session.stamp': ({ id } = {}) => sessionStamp(appData, checkId(id)),
    'session.state': ({ id } = {}) => parseSession(appData, checkId(id)),
    'stats.usage': ({ range } = {}) => {
      if (!RANGES.includes(range)) throw bad();
      return d.usageStats(appData, dataDir ? { range, dataDir } : { range });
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
      await checkFileAccess(uri, conversationId, { vi: 'mở', en: 'open' });
      return d.openFileWithApp(uri, appId, { line, column });
    },
    'file.reveal': async ({ uri, conversationId } = {}) => {
      if (!okUri(uri)) throw bad();
      await checkFileAccess(uri, conversationId, { vi: 'mở thư mục chứa', en: 'reveal' });
      return d.revealInExplorer(uri);
    },
    'file.path': ({ uri } = {}) => {
      if (!okUri(uri)) throw bad();
      return { path: d.parseFileUri(uri).filePath };
    },
    'file.attach': async ({ uri, conversationId } = {}) => {
      if (!okUri(uri)) throw bad();
      await checkFileAccess(uri, conversationId, { vi: 'đính kèm (gửi nội dung)', en: 'attach (send the content of)' });
      return d.readLocalFileForAttach(uri);
    },
    'providers.list': () => ({ providers: providersStore.list(), presets: PROVIDER_PRESETS }),
    'providers.upsert': async (params = {}) => {
      const plan = await providersStore.planUpsert(params);
      if (!plan.ok) return plan;
      // A request that stores a new key always asks, whatever the origin (C3): with the page's own
      // key even an official origin is an exfiltration channel (the key owner reads the logs).
      // Without a new key, an official preset origin (https, exact origin, lib/provider-presets.mjs)
      // is saved silently; any other new or changed endpoint asks.
      const setsKey = typeof params.apiKey === 'string' && params.apiKey.trim() !== '' && params.clearApiKey !== true;
      if (setsKey || ((plan.isNew || plan.endpointChanged) && !isTrustedProviderOrigin(plan.baseUrl))) {
        const yes = await ask({
          kind: `provider:${plan.origin}`,
          title: plan.endpointChanged
            ? tr(`Đổi địa chỉ nhà cung cấp API "${plan.name}" sang ${plan.origin}?`, `Change the address of API provider "${plan.name}" to ${plan.origin}?`)
            : tr(`Lưu nhà cung cấp ${plan.origin}?`, `Save provider ${plan.origin}?`),
          message: tr('API key và nội dung trò chuyện sẽ được gửi tới đây.', 'The API key and conversation content will be sent there.'),
          detail: plan.origin,
        });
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
    'providers.test': async (params = {}) => {
      const cur = settings.get();
      return d.testAiConnection(await resolveProviderConfig(params), {
        model: String(params.model || '').slice(0, 160),
        autoRetry: cur.externalAutoRetry !== false,
        allowCustomHeaders: cur.externalCustomHeaders !== false,
        stream: cur.externalResponsesStream !== false,
      });
    },
    'providers.models': async (params = {}) => {
      const cur = settings.get();
      return d.listAiModels(await resolveProviderConfig(params), {
        autoRetry: cur.externalAutoRetry !== false,
        allowCustomHeaders: cur.externalCustomHeaders !== false,
      });
    },
    'external.run': async (params = {}) => {
      const { sessionId, target, prompt, cwd, conversationId, role, permission, maxSteps, timeoutMs, waitMs = 0, waitOnly = false, mode = 'agent', thinkingLevel = '' } = params;
      if (sessionId !== undefined && sessionId !== null && sessionId !== '' && !okId(sessionId)) throw bad();
      if (target !== undefined && target !== null && (typeof target !== 'string' || target.length > 240)) throw bad();
      if (role !== undefined && role !== null && (typeof role !== 'string' || role.length > 80)) throw bad();
      if (cwd !== undefined && cwd !== null && (typeof cwd !== 'string' || cwd.length > 1024)) throw bad();
      if (permission !== undefined && permission !== null && typeof permission !== 'string') throw bad();
      if (thinkingLevel !== undefined && thinkingLevel !== null && (typeof thinkingLevel !== 'string' || !EXTERNAL_THINKING_LEVELS.includes(thinkingLevel))) throw bad();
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
      return externalRunner.runSession({
        sessionId,
        target,
        prompt,
        cwd: effCwd,
        inheritCwd: false,
        conversationId: okId(conversationId) ? conversationId : '',
        role,
        permission,
        maxSteps,
        timeoutMs,
        waitMs,
        waitOnly: false,
        mode: effMode,
        thinkingLevel: thinkingLevel || '',
      });
    },
    'external.poll': ({ sessionId } = {}) => {
      if (!okId(sessionId)) throw bad();
      return externalRunner.getSession(sessionId);
    },
    'external.cancel': ({ sessionId } = {}) => {
      if (!okId(sessionId)) throw bad();
      return externalRunner.cancelSession(sessionId);
    },
    'external.sessions': ({ conversationId, subagentIds } = {}) => {
      const all = externalRunner.listSessions();
      if (conversationId === undefined || conversationId === null || conversationId === '') {
        return { sessions: all };
      }
      if (!okId(conversationId)) throw bad();
      if (!all.length) return { sessions: [] };
      const ownedConvIds = new Set([
        conversationId,
        ...(Array.isArray(subagentIds) ? subagentIds.filter(okId).slice(0, 64) : []),
      ]);
      const linkedExtIds = d.readExternalSessionIds(appData, [...ownedConvIds]);
      return {
        sessions: all.filter((s) => (
          (s.conversationId && ownedConvIds.has(s.conversationId))
          || (s.sessionId && linkedExtIds?.has?.(s.sessionId))
        )),
      };
    },
    'external.deleteSession': ({ sessionId } = {}) => {
      if (!okId(sessionId)) throw bad();
      return externalRunner.deleteSession(sessionId);
    },
    'accounts.list': (params = {}) => accountStore.list(Date.now(), {
      preferGroup: typeof params?.preferGroup === 'string' ? params.preferGroup.slice(0, 80) : '',
    }),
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
    'accounts.resetQuota': ({ groupKey = 'gemini', scope = 'all' } = {}) => {
      if (typeof groupKey !== 'string' || !groupKey.trim() || groupKey.length > 80) throw bad();
      if (!['all', 'weekly', '5h'].includes(scope)) throw bad();
      const res = accountStore.recordGlobalReset({ groupKey, scope, source: 'manual' });
      return { ...res, ...accountStore.list() };
    },
    'accounts.undoReset': ({ id } = {}) => {
      if (typeof id !== 'string' || !id.trim() || id.length > 64) throw bad();
      const res = accountStore.removeGlobalReset(id);
      return { ...res, ...accountStore.list() };
    },
    'approvals.list': () => ({ grants: approvalsStore.list() }),
    'approvals.revoke': ({ workspaceRoot, action } = {}) => {
      if (typeof workspaceRoot !== 'string' || !workspaceRoot.trim() || workspaceRoot.length > 1024) throw bad();
      if (!APPROVAL_ACTIONS.includes(action)) throw bad();
      return approvalsStore.revoke(workspaceRoot, action);
    },
    'conversations.move': ({ cascadeId, targetProjectId, dryRun = false } = {}) => {
      if (!okId(cascadeId)) throw bad();
      if (targetProjectId !== 'outside-of-project' && !okId(targetProjectId)) throw bad();
      if (typeof dryRun !== 'boolean') throw bad();
      if (settings.get().moveConversation === false) throw new Error('DISABLED');
      return d.moveLocalConversation({
        cascadeId,
        targetProjectId,
        dryRun,
        appData,
        projectsDir: resolvedProjectsDir,
        dataDir: resolvedDataDir,
      });
    },
    'import.scan': ({ sources = ['claude-code'], chatgptFilePath = '', chatgptBase64 = '', chatgptFileName = '', autoDiscoverChatGpt = false } = {}) => {
      if (settings.get().importer === false) throw new Error('DISABLED');
      if (!Array.isArray(sources) || sources.length === 0 || sources.length > 5 || !sources.every((s) => typeof s === 'string' && IMPORT_SOURCES.has(s))) {
        throw bad();
      }
      const uniqueSources = [...new Set(sources)];
      const scans = [];
      let chatgptFile = null;
      let detectedChatGptFiles = [];

      const scanChatGptFromPath = (p, autoMeta = null) => {
        if (p.length > 1024 || !path.isAbsolute(p)) throw bad();
        const ext = path.extname(p).toLowerCase();
        if (ext !== '.json' && ext !== '.zip') throw new Error('UNSUPPORTED_FILE_TYPE');
        const real = safeReal(p) || p;
        if (fileGuard.deniedPath(p) || fileGuard.deniedPath(real)) throw new Error('PATH_DENIED');
        let st;
        try { st = fs.statSync(real); } catch { throw new Error('FILE_NOT_FOUND'); }
        if (!st.isFile()) throw new Error('FILE_NOT_FOUND');
        if (st.size > CHATGPT_MAX_BYTES) throw new Error('CHATGPT_FILE_TOO_LARGE');
        const parsed = d.parseChatGptExport({ filePath: real });
        chatgptFile = autoMeta || { filePath: real, fileName: path.basename(real), sizeBytes: st.size, mtimeMs: st.mtimeMs };
        return parsed;
      };

      for (const src of uniqueSources) {
        if (src === 'claude-code') {
          scans.push(d.scanClaudeCode({ home: resolvedHome }));
        } else if (src === 'codex') {
          scans.push(d.scanCodex({ home: resolvedHome }));
        } else if (src === 'deepseek-harness') {
          scans.push(d.scanDeepSeekHarness({ home: resolvedHome }));
        } else if (src === 'chatgpt') {
          if (typeof chatgptBase64 === 'string' && chatgptBase64.length > 0) {
            if (chatgptBase64.length > CHATGPT_MAX_B64_CHARS) throw new Error('CHATGPT_FILE_TOO_LARGE');
            const buf = Buffer.from(chatgptBase64, 'base64');
            if (buf.length > CHATGPT_MAX_BYTES) throw new Error('CHATGPT_FILE_TOO_LARGE');
            const safeName = typeof chatgptFileName === 'string' ? path.basename(chatgptFileName).slice(0, 200) : 'conversations.json';
            try {
              scans.push(d.parseChatGptExport({ buffer: buf, fileName: safeName }));
              chatgptFile = { filePath: '', fileName: safeName, sizeBytes: buf.length };
            } catch (err) {
              scans.push({ source: 'chatgpt', available: false, root: '', projects: [], conversations: [], memories: [], mcpServers: {}, skills: [], commands: [], prompts: [], agents: [], instructions: [], errors: [err?.message || String(err)] });
            }
          } else if (typeof chatgptFilePath === 'string' && chatgptFilePath.trim()) {
            const p = chatgptFilePath.trim();
            try {
              scans.push(scanChatGptFromPath(p));
            } catch (err) {
              if (err?.message === 'INVALID_PARAMS' || err?.message === 'PATH_DENIED') throw err;
              scans.push({ source: 'chatgpt', available: false, root: '', projects: [], conversations: [], memories: [], mcpServers: {}, skills: [], commands: [], prompts: [], agents: [], instructions: [], errors: [err?.message || String(err)] });
            }
          } else if (autoDiscoverChatGpt === true) {
            try {
              detectedChatGptFiles = d.findChatGptExports({ home: resolvedHome }) || [];
            } catch { detectedChatGptFiles = []; }
            const candidate = detectedChatGptFiles.find((f) => f?.filePath && !fileGuard.deniedPath(f.filePath));
            if (candidate) {
              try {
                scans.push(scanChatGptFromPath(candidate.filePath, candidate));
              } catch (err) {
                scans.push({ source: 'chatgpt', available: false, root: '', projects: [], conversations: [], memories: [], mcpServers: {}, skills: [], commands: [], prompts: [], agents: [], instructions: [], errors: [err?.message || String(err)] });
              }
            } else {
              scans.push({ source: 'chatgpt', available: false, root: '', projects: [], conversations: [], memories: [], mcpServers: {}, skills: [], commands: [], prompts: [], agents: [], instructions: [], errors: [] });
            }
          } else {
            scans.push({ source: 'chatgpt', available: false, root: '', projects: [], conversations: [], memories: [], mcpServers: {}, skills: [], commands: [], prompts: [], agents: [], instructions: [], errors: ['Chưa chọn file ChatGPT export (.json hoặc .zip).'] });
          }
        }
      }
      const plan = d.planImport({ scans, projectsDir: resolvedProjectsDir, dataDir: resolvedDataDir, home: resolvedHome });
      const scanId = `imp_${randomBytes(8).toString('hex')}`;
      importScans.set(scanId, { scans, createdAt: nowFn() });
      pruneImportScans();
      return {
        ok: true,
        scanId,
        chatgptFile,
        detectedChatGptFiles,
        sources: scans.map((s) => ({
          source: s.source,
          available: Boolean(s.available),
          root: s.root || '',
          errors: Array.isArray(s.errors) ? s.errors : [],
        })),
        plan: sanitizePlanForUi(plan),
      };
    },
    'import.plan': ({ scanId } = {}) => {
      if (settings.get().importer === false) throw new Error('DISABLED');
      const entry = getCachedScan(scanId);
      const plan = d.planImport({ scans: entry.scans, projectsDir: resolvedProjectsDir, dataDir: resolvedDataDir, home: resolvedHome });
      return { ok: true, scanId, plan: sanitizePlanForUi(plan) };
    },
    'import.apply': async ({ scanId, selection = {} } = {}) => {
      if (settings.get().importer === false) throw new Error('DISABLED');
      if (!selection || typeof selection !== 'object' || Array.isArray(selection)) throw bad();
      const entry = getCachedScan(scanId);
      const plan = d.planImport({ scans: entry.scans, projectsDir: resolvedProjectsDir, dataDir: resolvedDataDir, home: resolvedHome });
      const nProj = Array.isArray(selection.projectKeys) ? selection.projectKeys.length : 0;
      const nConv = Array.isArray(selection.conversationKeys) ? selection.conversationKeys.length : 0;
      const nMem = Array.isArray(selection.memoryKeys) ? selection.memoryKeys.length : 0;
      const nMcp = Array.isArray(selection.mcpNames) ? selection.mcpNames.length : 0;
      const nSkill = Array.isArray(selection.skillNames) ? selection.skillNames.length : 0;
      const nAgent = Array.isArray(selection.agentNames) ? selection.agentNames.length : 0;
      const nInst = Array.isArray(selection.instructionNames) ? selection.instructionNames.length : 0;
      const detail = tr(
        `${nProj} dự án, ${nConv} hội thoại, ${nMem} bộ nhớ, ${nMcp} MCP, ${nSkill} kỹ năng, ${nAgent} subagent, ${nInst} chỉ dẫn`,
        `${nProj} projects, ${nConv} conversations, ${nMem} memories, ${nMcp} MCP, ${nSkill} skills, ${nAgent} subagents, ${nInst} instructions`,
      );
      const yes = await ask({
        kind: 'import',
        title: tr('Xác nhận nhập dữ liệu vào Antigravity?', 'Confirm importing data into Antigravity?'),
        message: tr(
          'Hội thoại sẽ được tạo ở định dạng gốc của Antigravity và cấu hình MCP/kỹ năng sẽ đóng gói thành 1 plugin độc lập. File nguồn sẽ không bị sửa hoặc xóa.',
          'Conversations will be written in native Antigravity format and MCP/skills will be packaged as a reversible plugin. Source files will not be modified or deleted.',
        ),
        detail,
      });
      if (!yes) {
        return { ok: false, code: 'confirm-denied', error: tr('Bạn đã hủy nhập dữ liệu.', 'Import cancelled.') };
      }
      return d.executeImport({
        scans: entry.scans,
        plan,
        selection,
        appData,
        projectsDir: resolvedProjectsDir,
        dataDir: resolvedDataDir,
        home: resolvedHome,
        configJson: resolvedConfigJson,
        pluginsDir: resolvedPluginsDir,
      });
    },
    'import.pickFile': async () => {
      if (settings.get().importer === false) throw new Error('DISABLED');
      return d.pickChatGptFile();
    },
    'import.history': () => {
      if (settings.get().importer === false) throw new Error('DISABLED');
      return { ok: true, ...d.readImportLedger(resolvedDataDir) };
    },
    'quotaMeter.tick': (params = {}) => {
      if (typeof params.signedIn !== 'boolean') throw bad();
      if (settings.get().quotaMeter === false) return { ok: true, finalizedCount: 0, disabled: true };
      return quotaMeter.sync(params);
    },
    'quotaMeter.summary': () => quotaMeter.summary(),
    'quotaMeter.accountDetail': ({ email } = {}) => {
      if (typeof email !== 'string' || !email.trim() || email.length > 200) throw bad();
      return quotaMeter.accountDetail(email);
    },
    'quotaMeter.finalizeNow': ({ email = '', groupKey = '', window = '' } = {}) => {
      if (email !== undefined && (typeof email !== 'string' || email.length > 200)) throw bad();
      if (groupKey !== undefined && (typeof groupKey !== 'string' || groupKey.length > 80)) throw bad();
      if (window !== undefined && window !== '' && !['5h', 'weekly'].includes(window)) throw bad();
      if (settings.get().quotaMeter === false) throw new Error('DISABLED');
      return quotaMeter.finalizeNow({ email, groupKey, window });
    },
    'quotaMeter.deleteRun': ({ runId } = {}) => {
      if (typeof runId !== 'string' || !runId.trim() || runId.length > 80) throw bad();
      return quotaMeter.deleteRun(runId);
    },
    'quotaMeter.clearAccount': ({ email } = {}) => {
      if (typeof email !== 'string' || !email.trim() || email.length > 200) throw bad();
      return quotaMeter.clearAccount(email);
    },
    'quotaMeter.setPricing': ({ overrides = null, resetDefaults = false } = {}) => {
      if (typeof resetDefaults !== 'boolean') throw bad();
      if (!resetDefaults && (!overrides || typeof overrides !== 'object' || Array.isArray(overrides))) throw bad();
      return quotaMeter.setPricing({ overrides, resetDefaults });
    },
  };
  const ALWAYS_ALLOWED_RPC = new Set([
    'health', 'dotGit.status', 'dotGit.jobs',
    'accounts.list', 'accounts.remove', 'accounts.resetQuota', 'accounts.undoReset',
    'quotaMeter.summary', 'quotaMeter.accountDetail', 'quotaMeter.deleteRun', 'quotaMeter.clearAccount', 'quotaMeter.setPricing',
  ]);
  return async (method, params = {}) => {
    if (typeof method !== 'string' || !Object.hasOwn(methods, method)) throw new Error(`UNKNOWN_METHOD:${method}`);
    if (!method.startsWith('settings.') && !method.startsWith('providers.') && !method.startsWith('approvals.') && !ALWAYS_ALLOWED_RPC.has(method) && settings.get().enabled === false) throw new Error('DISABLED');
    return methods[method](params ?? {});
  };
}

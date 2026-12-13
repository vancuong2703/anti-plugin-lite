// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/native-host.mjs (connectCdp, isHubTarget, attach)
import fs from 'node:fs';
import { randomUUID } from 'node:crypto';
import { CARD_SOURCE } from './approval-card.mjs';
import { exposeNativeScope, NATIVE_METHOD } from './native-bridge.mjs';

export const MAX_PAYLOAD = 512 * 1024;
export const MAX_REPLY = 4 * 1024 * 1024;
export const BINDING = '__agyLiteHost';
// In-app approvals: a second binding that only exists in our own isolated world (see showInApp).
export const APPROVAL_BINDING = '__agyLiteApproval';
export const APPROVAL_WORLD = 'agy-lite-approval';
export const IN_APP_WAIT_MS = 2000;
export const APPROVAL_TIMEOUT_MS = 120_000;
const MAX_APPROVAL_PAYLOAD = 1024;
const CHOICES_FULL = ['once', 'always', 'deny'];
const CHOICES_ONCE = ['once', 'deny'];
const noInApp = () => Object.assign(new Error('NO_INAPP'), { code: 'NO_INAPP' });
const SLOW_POLL_MS = 30000;
const NATIVE_RETRY_MS = 30000;
const HUB_TITLE_RE = /^(?:\(\d+\) )?(?:Antigravity(?:\s*(?:\([^)]+\)|\[[^\]]+\]))?|.+ - Antigravity)$/;
const HUB_PATH_RE = /^\/(?:c\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}|customizations|automations)(?:\/|$)/;

export function readDevToolsPort(file) {
  try {
    const first = fs.readFileSync(file, 'utf8').split(/\r?\n/)[0].trim();
    if (!/^\d+$/.test(first)) return null;
    const n = Number(first);
    return n > 0 && n < 65536 ? n : null;
  } catch { return null; }
}

const LOOPBACK_ORIGIN_RE = /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/;

export function isLoopbackWs(wsUrl) {
  try {
    const u = new URL(wsUrl);
    return u.protocol === 'ws:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  } catch { return false; }
}

export function isHubTarget(target) {
  if (!target || target.type !== 'page') return false;
  let url;
  try { url = new URL(target.url); } catch { return false; }
  if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return false;
  return HUB_TITLE_RE.test(target.title || '') || HUB_PATH_RE.test(url.pathname);
}

export function connectCdp(wsUrl, { connectTimeoutMs = 4000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(wsUrl);
    const pending = new Map();
    const listeners = new Map();
    let seq = 0;
    const emit = (event, params) => { for (const fn of listeners.get(event) || []) { try { fn(params); } catch { /* listener errors never break the socket */ } } };
    const timeout = setTimeout(() => { socket.close(); reject(new Error('CDP_CONNECT_TIMEOUT')); }, connectTimeoutMs);
    socket.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('CDP_UNAVAILABLE')); });
    socket.addEventListener('close', () => {
      for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('CDP_CLOSED')); }
      pending.clear();
      emit('close');
    });
    socket.addEventListener('message', (e) => {
      let m;
      try { m = JSON.parse(e.data); } catch { return; }
      if (m.id !== undefined) {
        const p = pending.get(m.id);
        if (!p) return;
        clearTimeout(p.timer); pending.delete(m.id);
        if (m.error) p.reject(new Error(m.error.message)); else p.resolve(m.result);
      } else if (m.method) emit(m.method, m.params);
    });
    socket.addEventListener('open', () => {
      clearTimeout(timeout);
      resolve({
        send(method, params = {}, timeoutMs = method === 'Runtime.evaluate' ? 15000 : 5000) {
          if (socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error('CDP_CLOSED'));
          return new Promise((res, rej) => {
            const id = ++seq;
            const timer = setTimeout(() => { pending.delete(id); rej(new Error(`CDP_TIMEOUT:${method}`)); }, timeoutMs);
            pending.set(id, { resolve: res, reject: rej, timer });
            socket.send(JSON.stringify({ id, method, params }));
          });
        },
        on(event, fn) {
          if (!listeners.has(event)) listeners.set(event, new Set());
          listeners.get(event).add(fn);
        },
        close() { try { socket.close(); } catch { /* already closed */ } },
      });
    });
  });
}

async function fetchTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) });
  if (!res.ok) throw new Error(`HTTP_${res.status}`);
  return res.json();
}

export function createHost({
  portFile, getSource, dispatch, pollMs = 5000, connect = connectCdp, listTargets = fetchTargets,
  inAppWaitMs = IN_APP_WAIT_MS, approvalTimeoutMs = APPROVAL_TIMEOUT_MS, cardSource = CARD_SOURCE,
  exposeNative = exposeNativeScope, now = Date.now,
}) {
  const attached = new Map(); // target id -> client
  let timer = null;
  let stopped = true;
  let polling = false;
  const sessions = new Map(); // client -> approval session (isolated world state)
  const worldWaiters = new Set(); // callbacks run whenever an isolated world may have become usable
  const pendingCards = new Map(); // request id -> { client, contextId, choices, resolve, timer }

  const notifyWorld = () => { for (const fn of [...worldWaiters]) fn(); };
  const settleCard = (id, choice) => {
    const p = pendingCards.get(id);
    if (!p) return;
    pendingCards.delete(id);
    clearTimeout(p.timer);
    p.resolve(choice);
  };
  const denyCards = (pred) => { for (const [id, p] of [...pendingCards]) if (pred(p)) settleCard(id, 'deny'); };

  // Answers from the card. Only the isolated world this host created, in the top frame, on a
  // loopback origin counts; the page's main world, iframes and other worlds are dropped silently.
  function onApproval(client, params, trusted) {
    if (params?.name !== APPROVAL_BINDING) return;
    const contextId = params.executionContextId;
    if (!trusted(contextId)) return;
    const raw = String(params.payload ?? '');
    if (raw.length > MAX_APPROVAL_PAYLOAD) return;
    let m;
    try { m = JSON.parse(raw); } catch { return; }
    if (!m || typeof m.id !== 'string') return;
    const p = pendingCards.get(m.id);
    if (!p || p.client !== client || p.contextId !== contextId) return;
    if (!p.choices.includes(m.choice)) return;
    settleCard(m.id, m.choice);
  }

  const readySession = () => { for (const ap of sessions.values()) if (ap.ready()) return ap; return null; };
  function waitForWorld() {
    const now = readySession();
    if (now) return Promise.resolve(now);
    for (const ap of sessions.values()) ap.ensure();
    return new Promise((resolve) => {
      let t = null;
      const done = (v) => { clearTimeout(t); worldWaiters.delete(check); resolve(v); };
      const check = () => { const ap = readySession(); if (ap || stopped) done(ap); };
      t = setTimeout(() => done(readySession()), inAppWaitMs);
      worldWaiters.add(check);
    });
  }

  /**
   * Shows the approval card in the hub page and resolves with the user's choice
   * ('once' | 'always' | 'deny'). Rejects with NO_INAPP when no usable isolated world exists
   * within inAppWaitMs or the card cannot be mounted. Unanswered cards are denied after
   * approvalTimeoutMs; a navigation, a destroyed world or a closed socket also deny.
   */
  async function showInApp(request = {}) {
    if (stopped) throw noInApp();
    const ap = await waitForWorld();
    if (!ap) throw noInApp();
    const id = randomUUID();
    const r = request && typeof request === 'object' ? request : {};
    const choices = Array.isArray(r.choices) && r.choices.length === 3 && r.choices.includes('always') ? CHOICES_FULL : CHOICES_ONCE;
    const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');
    const effectiveTimeoutMs = Number.isFinite(r.timeoutMs) && r.timeoutMs > 0
      ? Math.min(approvalTimeoutMs, Math.floor(r.timeoutMs))
      : approvalTimeoutMs;
    const spec = {
      id, binding: APPROVAL_BINDING, choices: [...choices], lang: r.lang === 'en' ? 'en' : 'vi',
      title: str(r.title, 200), message: str(r.message, 1000), detail: str(r.detail, 2000),
      // m2: if the sidecar goes away the card removes itself a little after our own timeout.
      expiresInMs: effectiveTimeoutMs + 5000,
    };
    const { client } = ap;
    const contextId = ap.worldId;
    return new Promise((resolve, reject) => {
      const entry = { client, contextId, choices, resolve, timer: null };
      pendingCards.set(id, entry);
      const cancelInPage = () => {
        const expr = `globalThis.__agyLiteApprovalCards?.get(${JSON.stringify(id)})?.()`;
        client.send('Runtime.evaluate', { expression: expr, contextId }).catch(() => {});
      };
      const fail = () => {
        if (pendingCards.get(id) !== entry) return; // already settled (navigation, stop)
        pendingCards.delete(id);
        cancelInPage(); // m2: a half-mounted card must not stay on screen next to the native dialog
        reject(noInApp());
      };
      client.send('Runtime.evaluate', { expression: `${cardSource}(${JSON.stringify(spec)})`, contextId, returnByValue: true })
        .then((res) => {
          if (res?.exceptionDetails || res?.result?.value !== true) { fail(); return; }
          if (pendingCards.get(id) !== entry) return;
          entry.timer = setTimeout(() => {
            settleCard(id, 'deny');
            cancelInPage();
          }, effectiveTimeoutMs);
        }, fail);
    });
  }

  // Replies are capped like requests (I6): an oversized result becomes REPLY_TOO_LARGE.
  const reply = (client, contextId, id, payload) => {
    let body;
    try { body = JSON.stringify(payload); } catch { body = JSON.stringify({ ok: false, error: 'REPLY_UNSERIALIZABLE' }); }
    if (body.length > MAX_REPLY) body = JSON.stringify({ ok: false, error: 'REPLY_TOO_LARGE' });
    const expr = `globalThis.__agyLiteReceive?.(${JSON.stringify(id)},${JSON.stringify(body)})`;
    return client.send('Runtime.evaluate', { expression: expr, contextId }).catch(() => {});
  };

  async function onBinding(client, params, trusted, nativeFor) {
    if (params?.name !== BINDING) return;
    if (!trusted(params.executionContextId)) return; // iframes / isolated worlds: drop silently
    const raw = String(params.payload ?? '');
    const contextId = params.executionContextId;
    if (raw.length > MAX_PAYLOAD) {
      const m = /^\{"id":("(?:[^"\\]|\\.){0,64}"|-?\d+)/.exec(raw.slice(0, 200));
      if (m) { try { await reply(client, contextId, JSON.parse(m[1]), { ok: false, error: 'PAYLOAD_TOO_LARGE' }); } catch { /* ignore */ } }
      return;
    }
    let req;
    try { req = JSON.parse(raw); } catch { return; }
    if (!req || typeof req.method !== 'string') return;
    try {
      const result = req.method === NATIVE_METHOD ? await nativeFor(contextId) : await dispatch(req.method, req.params ?? {});
      await reply(client, contextId, req.id, { ok: true, result: result === undefined ? null : result });
    } catch (e) {
      await reply(client, contextId, req.id, { ok: false, error: e?.message || String(e) });
    }
  }

  async function attach(target) {
    if (!isLoopbackWs(target.webSocketDebuggerUrl)) throw new Error('WS_NOT_LOOPBACK');
    const client = await connect(target.webSocketDebuggerUrl);
    attached.set(target.id, client);
    client.on('close', () => {
      sessions.delete(client);
      denyCards((p) => p.client === client);
      if (attached.get(target.id) !== client) return;
      attached.delete(target.id);
      if (!stopped && !polling) { clearTimeout(timer); timer = setTimeout(poll, pollMs); }
    });
    // Only the top frame's main world on a loopback origin may talk to the host.
    let topFrameId = target.id;
    const contexts = new Map(); // executionContextId -> { frameId, origin } (default worlds only)
    const trusted = (id) => {
      const c = contexts.get(id);
      return Boolean(c) && c.frameId === topFrameId && LOOPBACK_ORIGIN_RE.test(c.origin || '');
    };
    client.on('Runtime.executionContextCreated', (p) => {
      const c = p?.context;
      if (c?.auxData?.isDefault === true) contexts.set(c.id, { frameId: c.auxData.frameId, origin: c.origin });
    });
    // Scope exposure is cached per context (a reload gets a new context id); failures retry after 30 s.
    const nativeByContext = new Map(); // contextId -> { at, promise }
    const nativeFor = async (contextId) => {
      const hit = nativeByContext.get(contextId);
      if (hit) {
        const r = await hit.promise;
        if (r?.ok || now() - hit.at < NATIVE_RETRY_MS) return r;
        if (nativeByContext.get(contextId) !== hit) return nativeFor(contextId);
      }
      const entry = { at: now(), promise: Promise.resolve().then(() => exposeNative(client, contextId)).catch((e) => ({ ok: false, error: e?.message || String(e) })) };
      nativeByContext.set(contextId, entry);
      return entry.promise;
    };
    client.on('Runtime.executionContextDestroyed', (p) => { contexts.delete(p?.executionContextId); nativeByContext.delete(p?.executionContextId); });
    client.on('Runtime.executionContextsCleared', () => { contexts.clear(); nativeByContext.clear(); });
    client.on('Runtime.bindingCalled', (p) => { onBinding(client, p, trusted, nativeFor); });

    // Approval world: created by us with Page.createIsolatedWorld in the top frame. Only the
    // context id returned by that call counts, and only while it is alive, in the current top
    // frame and on a loopback origin (an extension's world with the same name does not).
    const ap = { client, worldId: null, gen: 0, creating: false };
    const worlds = new Map(); // executionContextId -> { frameId, origin, name } (non-default worlds)
    const approvalTrusted = (id) => {
      if (ap.worldId === null || id !== ap.worldId) return false;
      const w = worlds.get(id);
      return Boolean(w) && w.name === APPROVAL_WORLD && w.frameId === topFrameId && LOOPBACK_ORIGIN_RE.test(w.origin || '');
    };
    ap.ready = () => approvalTrusted(ap.worldId);
    const dropWorld = () => {
      ap.worldId = null;
      denyCards((p) => p.client === client);
    };
    ap.create = async () => {
      const gen = ++ap.gen;
      ap.creating = true;
      try {
        await client.send('Runtime.addBinding', { name: APPROVAL_BINDING, executionContextName: APPROVAL_WORLD });
        const r = await client.send('Page.createIsolatedWorld', { frameId: topFrameId, worldName: APPROVAL_WORLD });
        if (gen === ap.gen && Number.isInteger(r?.executionContextId)) { ap.worldId = r.executionContextId; notifyWorld(); }
      } catch { /* in-app approvals unavailable here: the broker falls back to the native dialog */ }
      if (gen === ap.gen) ap.creating = false;
    };
    ap.ensure = () => { if (ap.worldId === null && !ap.creating && sessions.get(client) === ap) ap.create(); };
    client.on('Runtime.executionContextCreated', (p) => {
      const c = p?.context;
      if (!c || c.auxData?.isDefault !== false) return;
      worlds.set(c.id, { frameId: c.auxData?.frameId, origin: c.origin, name: c.name });
      notifyWorld();
    });
    client.on('Runtime.executionContextDestroyed', (p) => {
      worlds.delete(p?.executionContextId);
      if (p?.executionContextId === ap.worldId) dropWorld();
    });
    client.on('Runtime.executionContextsCleared', () => { worlds.clear(); dropWorld(); });
    client.on('Page.frameNavigated', (p) => {
      const f = p?.frame;
      if (!f || f.parentId) return; // child frames never host the card
      if (typeof f.id === 'string' && f.id) topFrameId = f.id;
      dropWorld();
      ap.create();
    });
    client.on('Runtime.bindingCalled', (p) => { onApproval(client, p, approvalTrusted); });
    sessions.set(client, ap);
    try {
      const source = getSource();
      await client.send('Runtime.enable');
      await client.send('Runtime.addBinding', { name: BINDING });
      await client.send('Page.enable');
      const tree = await client.send('Page.getFrameTree').catch(() => null);
      if (tree?.frameTree?.frame?.id) topFrameId = tree.frameTree.frame.id;
      await client.send('Page.addScriptToEvaluateOnNewDocument', { source });
      const r = await client.send('Runtime.evaluate', { expression: source });
      if (r?.exceptionDetails) throw new Error(r.exceptionDetails.text || 'EVALUATE_FAILED');
      await ap.create();
    } catch (e) {
      sessions.delete(client);
      attached.delete(target.id);
      client.close();
      throw e;
    }
  }

  async function poll() {
    if (stopped || polling) return;
    polling = true;
    try {
      const port = readDevToolsPort(portFile);
      if (port) {
        const targets = await listTargets(port);
        for (const t of targets) {
          if (!isHubTarget(t) || attached.has(t.id)) continue;
          try { await attach(t); } catch { /* retry next poll */ }
        }
      }
    } catch { /* Antigravity not reachable yet */ }
    polling = false;
    if (stopped) return;
    // Slow down once attached; closing the last socket resets to fast cadence.
    timer = setTimeout(poll, attached.size > 0 ? SLOW_POLL_MS : pollMs);
  }

  return {
    start() { if (!stopped) return; stopped = false; poll(); },
    stop() {
      stopped = true;
      clearTimeout(timer);
      for (const c of attached.values()) c.close();
      attached.clear();
      sessions.clear();
      denyCards(() => true);
      notifyWorld();
    },
    showInApp,
  };
}

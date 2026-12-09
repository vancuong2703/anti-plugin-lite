// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/native-host.mjs (connectCdp, isHubTarget, attach)
import fs from 'node:fs';

export const MAX_PAYLOAD = 512 * 1024;
export const MAX_REPLY = 4 * 1024 * 1024;
export const BINDING = '__agyLiteHost';
const SLOW_POLL_MS = 30000;
const HUB_TITLE_RE = /^(?:\(\d+\) )?Antigravity(?:\s*(?:\([^)]+\)|\[[^\]]+\]))?$/;
const HUB_PATH_RE = /^\/(?:c\/[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}|customizations|automations)(?:\/|$)/;

export function readDevToolsPort(file) {
  try {
    const first = fs.readFileSync(file, 'utf8').split(/\r?\n/)[0].trim();
    if (!/^\d+$/.test(first)) return null;
    const n = Number(first);
    return n > 0 && n < 65536 ? n : null;
  } catch { return null; }
}

const LOOPBACK_ORIGIN_RE = /^https:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/;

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
  if (url.protocol !== 'https:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) return false;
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

export function createHost({ portFile, getSource, dispatch, pollMs = 5000, connect = connectCdp, listTargets = fetchTargets }) {
  const attached = new Map(); // target id -> client
  let timer = null;
  let stopped = true;
  let polling = false;

  // Replies are capped like requests (I6): an oversized result becomes REPLY_TOO_LARGE.
  const reply = (client, contextId, id, payload) => {
    let body;
    try { body = JSON.stringify(payload); } catch { body = JSON.stringify({ ok: false, error: 'REPLY_UNSERIALIZABLE' }); }
    if (body.length > MAX_REPLY) body = JSON.stringify({ ok: false, error: 'REPLY_TOO_LARGE' });
    const expr = `globalThis.__agyLiteReceive?.(${JSON.stringify(id)},${JSON.stringify(body)})`;
    return client.send('Runtime.evaluate', { expression: expr, contextId }).catch(() => {});
  };

  async function onBinding(client, params, trusted) {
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
      const result = await dispatch(req.method, req.params ?? {});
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
    client.on('Runtime.executionContextDestroyed', (p) => { contexts.delete(p?.executionContextId); });
    client.on('Runtime.executionContextsCleared', () => { contexts.clear(); });
    client.on('Runtime.bindingCalled', (p) => { onBinding(client, p, trusted); });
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
    } catch (e) {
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
    },
  };
}

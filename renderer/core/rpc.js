// RPC client renderer -> sidecar. Replies arrive via globalThis.__agyLiteReceive(id, jsonString).
export function createRpcClient({ host, timeoutMs = 15000 } = {}) {
  const pending = new Map();
  let nextId = 1;

  function call(method, params, opts) {
    const limit = Number.isFinite(opts?.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : timeoutMs;
    return new Promise((resolve, reject) => {
      const send = host ?? globalThis.__agyLiteHost;
      if (typeof send !== 'function') return reject(new Error('NO_HOST'));
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('TIMEOUT'));
      }, limit);
      pending.set(id, { resolve, reject, timer });
      try {
        send(JSON.stringify({ id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        pending.delete(id);
        reject(e);
      }
    });
  }

  function receive(id, json) {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    let msg;
    try {
      msg = typeof json === 'string' ? JSON.parse(json) : json;
    } catch {
      return p.reject(new Error('BAD_REPLY'));
    }
    if (msg && msg.ok) p.resolve(msg.result);
    else p.reject(new Error(String(msg?.error ?? 'UNKNOWN_ERROR')));
  }

  globalThis.__agyLiteReceive = receive;
  return { call, receive };
}

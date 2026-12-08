export function currentConversationId(pathname) {
  const m = /\/c\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,127})(?:[/?#]|$)/.exec(pathname ?? '');
  return m ? m[1] : null;
}

// Polls session.stamp on every tick; fetches session.state only when stamp or id changed.
export function createSessionWatcher({ rpc, getId, ticker }) {
  const listeners = new Set();
  let started = false;
  let busy = false;
  let lastId;
  let lastStamp;
  let lastState;
  let hasEmitted = false;

  const emit = (state, id) => {
    lastState = state;
    hasEmitted = true;
    for (const fn of [...listeners]) {
      try { fn(state, id); } catch { /* listener errors must not break the watcher */ }
    }
  };

  async function poll() {
    if (busy) return;
    busy = true;
    try {
      const id = getId();
      if (id == null) {
        if (!hasEmitted || lastId != null || lastState !== null) emit(null, null);
        lastId = null;
        lastStamp = undefined;
        return;
      }
      const stamp = await rpc.call('session.stamp', { id });
      const key = JSON.stringify(stamp);
      if (id === lastId && key === lastStamp) return;
      const state = await rpc.call('session.state', { id });
      lastId = id;
      lastStamp = key;
      emit(state, id);
    } catch {
      // transient RPC failure: retry on next tick
    } finally {
      busy = false;
    }
  }

  return {
    subscribe(fn) {
      listeners.add(fn);
      if (hasEmitted) fn(lastState, lastId ?? null);
      if (!started) {
        started = true;
        ticker.subscribe(poll);
        poll();
      }
      return () => listeners.delete(fn);
    },
  };
}

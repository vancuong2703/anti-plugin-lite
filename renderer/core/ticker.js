// The single renderer ticker. Runs only while the document is visible.
export function createTicker({
  intervalMs = 2000,
  isVisible = () => globalThis.document?.visibilityState === 'visible',
  onTick,
} = {}) {
  const subs = new Set();
  if (onTick) subs.add(onTick);

  function tick() {
    if (!isVisible()) return;
    for (const fn of [...subs]) {
      try { fn(); } catch { /* keep ticking */ }
    }
  }

  const timer = setInterval(tick, intervalMs);
  timer.unref?.();

  return {
    tick,
    subscribe(fn) { subs.add(fn); return () => subs.delete(fn); },
    stop() { clearInterval(timer); subs.clear(); },
  };
}

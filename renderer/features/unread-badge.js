import { currentConversationId } from '../core/conversation.js';

const BADGE_RE = /^\(\d+\) /;
const THROTTLE_MS = 250;
const TERMINAL_REASONS = [1, 2, 3, 6, 11];

export function stripBadge(title) {
  return String(title ?? '').replace(BADGE_RE, '');
}

export function badgeTitle(title, n) {
  const base = stripBadge(title);
  return n > 0 ? `(${n}) ${base}` : base;
}

// Ported from agy-powertools native-client.js runningConversationIds (isActiveSummary).
function isRunning(s) {
  if (!s || s.killed) return false;
  const st = s.status;
  if (st === 2 || st === 4) return true;
  return st === 1 && Boolean(s.notFullyIdle) && !TERMINAL_REASONS.includes(s.latestExecutorTerminationReason);
}

// prev: ids that were running (id -> status). Returns the new running map and the updated unread set.
// openId (optional): the conversation currently open; cleared from unread when focused.
export function nextUnread(prev, summaries, focused, unread, openId = null) {
  const statuses = new Map();
  const nextSet = new Set(unread);
  const all = summaries ?? {};
  for (const id of Object.keys(all)) {
    if (isRunning(all[id])) statuses.set(id, all[id].status);
  }
  for (const id of prev.keys()) {
    if (statuses.has(id) || !(id in all)) continue;
    if (!focused) nextSet.add(id);
  }
  if (focused && openId) nextSet.delete(openId);
  return { statuses, unread: nextSet };
}

export const unreadBadgeFeature = {
  id: 'unread-badge',
  settingKey: 'unreadBadge',
  requires: ['store'],
  mount(ctx) {
    const store = ctx.caps.store;
    let statuses = new Map();
    let unread = new Set();
    let timer = null;

    const isFocused = () => document.visibilityState !== 'hidden' && (typeof document.hasFocus !== 'function' || document.hasFocus());
    const openId = () => currentConversationId(globalThis.location?.pathname);

    function applyTitle() {
      const want = badgeTitle(document.title, unread.size);
      if (document.title !== want) document.title = want; // idempotent: the observer re-run is a no-op
    }

    function evaluate() {
      timer = null;
      let summaries;
      try { summaries = store.getState()?.trajectorySummaries?.summaries; } catch { return; }
      const r = nextUnread(statuses, summaries, isFocused(), unread, openId());
      statuses = r.statuses;
      unread = r.unread;
      applyTitle();
    }

    function schedule() {
      if (timer == null) timer = setTimeout(evaluate, THROTTLE_MS);
    }

    function onFocus() {
      if (!isFocused()) return;
      const id = openId();
      if (id) unread.delete(id);
      applyTitle();
      schedule();
    }

    const unsub = store.subscribe(schedule);
    const titleEl = document.querySelector('title');
    let observer = null;
    if (titleEl && typeof MutationObserver === 'function') {
      observer = new MutationObserver(applyTitle);
      observer.observe(titleEl, { childList: true, characterData: true, subtree: true });
    }
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onFocus);
    evaluate();

    return () => {
      if (timer != null) clearTimeout(timer);
      timer = null;
      try { unsub?.(); } catch { /* ignore */ }
      observer?.disconnect();
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onFocus);
      unread.clear();
      document.title = stripBadge(document.title);
    };
  },
};

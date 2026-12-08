// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/native-ui.js (sidebar running group)
import { el, svgEl, injectStyle } from '../core/dom.js';
import { currentConversationId } from '../core/conversation.js';
import { navigateToConversation } from '../core/navigate.js';

const GROUP_ATTR = 'data-agy-lite-running-group';
const NAV_SEL = '[data-testid="sidebar-navigation-items"]';
const CHEVRON_PATH = 'M480-344 240-584l56-56 184 184 184-184 56 56-240 240Z';

const PRIORITY = { waiting: 0, running: 1, stopping: 2 };

const CSS = `
[${GROUP_ATTR}] {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 6px 8px 4px;
  border-bottom: 1px solid var(--border, rgba(128,128,128,0.16));
  margin-bottom: 4px;
}
[${GROUP_ATTR}][hidden] { display: none; }
[${GROUP_ATTR}] .agy-rg-hdr {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  padding: 2px 6px;
  border: 0;
  background: transparent;
  color: var(--muted-foreground, #8a8f98);
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.02em;
  cursor: pointer;
  border-radius: 6px;
  text-align: left;
}
[${GROUP_ATTR}] .agy-rg-hdr:hover {
  background: var(--secondary, rgba(128,128,128,0.12));
  color: var(--foreground, inherit);
}
[${GROUP_ATTR}] .agy-rg-chev {
  transition: transform 140ms ease;
  flex-shrink: 0;
}
[${GROUP_ATTR}][data-collapsed="true"] .agy-rg-chev {
  transform: rotate(-90deg);
}
[${GROUP_ATTR}] .agy-rg-count {
  margin-left: auto;
  font-variant-numeric: tabular-nums;
  opacity: 0.85;
}
[${GROUP_ATTR}] .agy-rg-list {
  display: flex;
  flex-direction: column;
  gap: 1px;
}
[${GROUP_ATTR}][data-collapsed="true"] .agy-rg-list { display: none; }
[${GROUP_ATTR}] .agy-rg-row {
  display: flex;
  align-items: center;
  gap: 7px;
  width: 100%;
  padding: 5px 8px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: var(--foreground, inherit);
  font-size: 12.5px;
  cursor: pointer;
  text-align: left;
}
[${GROUP_ATTR}] .agy-rg-row:hover,
[${GROUP_ATTR}] .agy-rg-row[data-current="true"] {
  background: var(--secondary, rgba(128,128,128,0.14));
}
[${GROUP_ATTR}] .agy-rg-dot {
  width: 7px;
  height: 7px;
  border-radius: 9999px;
  flex-shrink: 0;
  background: #22c55e;
  animation: agy-rg-pulse 1.8s ease-in-out infinite;
}
[${GROUP_ATTR}] .agy-rg-dot[data-status="waiting"] { background: #f59e0b; }
[${GROUP_ATTR}] .agy-rg-dot[data-status="stopping"] { background: #94a3b8; }
[${GROUP_ATTR}] .agy-rg-title {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
[${GROUP_ATTR}] .agy-rg-badges {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  flex-shrink: 0;
}
[${GROUP_ATTR}] .agy-rg-badge {
  font-size: 10.5px;
  line-height: 1.2;
  padding: 1px 5px;
  border-radius: 9999px;
  background: var(--secondary, rgba(128,128,128,0.18));
  color: var(--muted-foreground, #8a8f98);
  white-space: nowrap;
}
[${GROUP_ATTR}] .agy-rg-badge[data-kind="waiting"] {
  background: rgba(245, 158, 11, 0.18);
  color: #f59e0b;
}
@keyframes agy-rg-pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.45; transform: scale(0.85); }
}
@media (prefers-reduced-motion: reduce) {
  [${GROUP_ATTR}] .agy-rg-dot { animation: none; }
}
`;

function classifyStatus(s) {
  if (!s || typeof s !== 'object') return null;
  if (s.trajectoryType === 23 || s.trajectoryType === 'TRAJECTORY_TYPE_BACKGROUND') return null;
  if (s.annotations?.archived === true || s.archived === true) return null;
  if (s.killed === true || s.annotations?.killed === true) return null;

  const raw = s.status ?? s.runStatus;
  if (
    s.waitingForUser === true ||
    s.hasPendingApproval === true ||
    s.pendingApproval === true ||
    raw === 4 ||
    raw === 'CASCADE_RUN_STATUS_WAITING_FOR_USER' ||
    raw === 'WAITING_FOR_USER'
  ) return 'waiting';

  if (
    s.isStopping === true ||
    raw === 3 ||
    raw === 'CASCADE_RUN_STATUS_STOPPING' ||
    raw === 'STOPPING'
  ) return 'stopping';

  if (
    s.isRunning === true ||
    raw === 2 ||
    raw === 'CASCADE_RUN_STATUS_RUNNING' ||
    raw === 'RUNNING'
  ) return 'running';

  return null;
}

function parentIdOf(s) {
  const p = s?.parentCascadeId || s?.parentId || s?.annotations?.parentCascadeId || s?.rootCascadeId || null;
  return typeof p === 'string' && p ? p : null;
}

function timestampOf(s) {
  const raw = s?.lastModifiedTime ?? s?.updatedAt ?? s?.createdTime ?? s?.createdAt ?? 0;
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  if (typeof raw === 'string') {
    const n = Date.parse(raw);
    return Number.isFinite(n) ? n : 0;
  }
  if (raw && typeof raw === 'object' && 'seconds' in raw) {
    return Number(raw.seconds) * 1000 + Math.floor((Number(raw.nanos) || 0) / 1e6);
  }
  return 0;
}

function titleOf(id, s) {
  const t = s?.summary || s?.annotations?.title || s?.title;
  return typeof t === 'string' && t.trim() ? t.trim() : id;
}

function higherStatus(a, b) {
  if (!a) return b;
  if (!b) return a;
  return PRIORITY[b] < PRIORITY[a] ? b : a;
}

export function collectRunningItems(state, currentCid = null) {
  const summaries = state?.trajectorySummaries?.summaries ?? {};
  const forks = state?.ephemeralFork?.forks;
  const all = { ...summaries };
  if (forks && typeof forks === 'object') {
    const entries = Array.isArray(forks) ? forks.map((f) => [f?.id || f?.cascadeId, f]) : Object.entries(forks);
    for (const [id, f] of entries) {
      if (id && f && !(id in all)) all[id] = f;
    }
  }

  const resolveRoot = (id) => {
    let cur = id;
    const seen = new Set([cur]);
    for (let depth = 0; depth < 8; depth++) {
      const p = parentIdOf(all[cur]);
      if (!p || seen.has(p) || !(p in all)) break;
      seen.add(p);
      cur = p;
    }
    return cur;
  };

  const buckets = new Map();
  for (const [id, s] of Object.entries(all)) {
    const st = classifyStatus(s);
    if (!st) continue;
    const rootId = resolveRoot(id);
    const rootSummary = all[rootId];
    if (rootSummary && (rootSummary.trajectoryType === 23 || rootSummary.annotations?.archived === true || rootSummary.killed === true)) {
      continue;
    }
    let entry = buckets.get(rootId);
    if (!entry) {
      entry = {
        id: rootId,
        title: titleOf(rootId, rootSummary ?? s),
        status: st,
        activeSubagents: 0,
        isCurrent: Boolean(currentCid && rootId === currentCid),
        updatedAt: timestampOf(rootSummary ?? s),
      };
      buckets.set(rootId, entry);
    } else {
      entry.status = higherStatus(entry.status, st);
      entry.updatedAt = Math.max(entry.updatedAt, timestampOf(s));
    }
    if (rootId !== id) entry.activeSubagents += 1;
  }

  return [...buckets.values()].sort((a, b) => {
    const p = PRIORITY[a.status] - PRIORITY[b.status];
    if (p !== 0) return p;
    if (b.updatedAt !== a.updatedAt) return b.updatedAt - a.updatedAt;
    return a.id.localeCompare(b.id);
  });
}

export const runningGroupFeature = {
  id: 'running-group',
  settingKey: 'runningGroup',
  requires: ['store'],
  mount(ctx) {
    const removeStyle = injectStyle('running-group', CSS);
    let collapsed = false;
    let scheduled = false;
    let disposed = false;

    const chevron = svgEl('svg', {
      width: 13, height: 13, viewBox: '0 -960 960 960', fill: 'currentColor',
      class: 'agy-rg-chev', 'aria-hidden': 'true',
    }, svgEl('path', { d: CHEVRON_PATH }));
    const countEl = el('span', { class: 'agy-rg-count' }, '0');
    const hdrBtn = el('button', {
      type: 'button',
      class: 'agy-rg-hdr',
      'aria-expanded': 'true',
      onClick: () => {
        collapsed = !collapsed;
        rootEl.setAttribute('data-collapsed', String(collapsed));
        hdrBtn.setAttribute('aria-expanded', String(!collapsed));
      },
    }, chevron, 'Đang chạy', countEl);

    const listEl = el('div', { class: 'agy-rg-list', role: 'list' });
    const rootEl = el('section', {
      [GROUP_ATTR]: '',
      'data-collapsed': 'false',
      'aria-label': 'Hội thoại đang chạy',
      hidden: true,
    }, hdrBtn, listEl);

    function ensureMounted() {
      const nav = document.querySelector(NAV_SEL);
      if (!nav || !nav.parentNode) return false;
      if (rootEl.parentNode !== nav.parentNode || nav.nextSibling !== rootEl) {
        nav.parentNode.insertBefore(rootEl, nav.nextSibling);
      }
      return true;
    }

    function render() {
      if (disposed) return;
      ensureMounted();
      let state = null;
      try { state = ctx.caps.store?.getState?.(); } catch { state = null; }
      const cid = currentConversationId();
      const items = collectRunningItems(state, cid);
      countEl.textContent = String(items.length);

      if (!items.length) {
        rootEl.setAttribute('hidden', '');
        listEl.textContent = '';
        return;
      }
      rootEl.removeAttribute('hidden');
      listEl.textContent = '';

      for (const item of items) {
        const badges = el('span', { class: 'agy-rg-badges' });
        if (item.status === 'waiting') {
          badges.append(el('span', { class: 'agy-rg-badge', 'data-kind': 'waiting' }, 'Chờ duyệt'));
        } else if (item.status === 'stopping') {
          badges.append(el('span', { class: 'agy-rg-badge', 'data-kind': 'stopping' }, 'Đang dừng'));
        }
        if (item.activeSubagents > 0) {
          badges.append(el('span', { class: 'agy-rg-badge', 'data-kind': 'subagents' }, `${item.activeSubagents} subagent`));
        }

        const row = el('button', {
          type: 'button',
          class: 'agy-rg-row',
          role: 'listitem',
          'data-conversation-id': item.id,
          'data-status': item.status,
          'data-current': String(item.isCurrent),
          title: item.title,
          onClick: () => {
            navigateToConversation(ctx.caps.router, item.id);
          },
        },
        el('span', { class: 'agy-rg-dot', 'data-status': item.status, 'aria-hidden': 'true' }),
        el('span', { class: 'agy-rg-title' }, item.title),
        badges,
        );
        listEl.append(row);
      }
    }

    function scheduleRender() {
      if (scheduled || disposed) return;
      scheduled = true;
      Promise.resolve().then(() => {
        scheduled = false;
        render();
      });
    }

    render();
    const unsubStore = typeof ctx.caps.store?.subscribe === 'function'
      ? ctx.caps.store.subscribe(scheduleRender)
      : null;
    const unsubTick = ctx.ticker?.subscribe?.(scheduleRender);

    return () => {
      disposed = true;
      unsubStore?.();
      unsubTick?.();
      rootEl.remove();
      removeStyle();
    };
  },
};

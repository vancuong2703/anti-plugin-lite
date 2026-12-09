// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/native-ui.js (sidebar running group)
import { el, svgEl, injectStyle } from '../core/dom.js';
import { currentConversationId } from '../core/conversation.js';
import { navigateToConversation } from '../core/navigate.js';
import { classifyStatus, isExcludedSummary } from '../core/status.js';

export { classifyStatus };
const RENDER_THROTTLE_MS = 250;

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

function parentIdOf(s, fork = null) {
  const meta = s?.trajectoryMetadata ?? {};
  const p = meta.parentConversationId
    || s?.parentConversationId
    || meta.parentCascadeId
    || s?.parentCascadeId
    || s?.baseTrajectoryIdentifier?.identifier?.value
    || meta.baseTrajectoryIdentifier?.identifier?.value
    || s?.parentId
    || s?.annotations?.parentCascadeId
    || fork?.parentConversationId
    || null;
  return typeof p === 'string' && p.trim() ? p.trim() : null;
}

function isChildSummary(s, fork = null) {
  if (!s || typeof s !== 'object') return false;
  const meta = s.trajectoryMetadata ?? {};
  return Boolean(
    parentIdOf(s, fork)
    || Number(s.nestingDepth || meta.nestingDepth || 0) > 0
    || s.trajectoryType === 22
    || meta.trajectoryType === 22
    || s.isSideQuestion
    || meta.isSideQuestion,
  );
}

function timestampOf(s) {
  const raw = s?.lastModifiedTime ?? s?.updatedAt ?? s?.trajectoryMetadata?.createdAt ?? s?.createdTime ?? s?.createdAt ?? 0;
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
  const externalSummaries = state?.trajectorySummaries?.externalSummaries ?? {};
  const forksRaw = state?.ephemeralFork?.forks;
  const forkMap = {};
  if (forksRaw && typeof forksRaw === 'object') {
    const entries = Array.isArray(forksRaw) ? forksRaw.map((f) => [f?.id || f?.cascadeId, f]) : Object.entries(forksRaw);
    for (const [id, f] of entries) {
      if (id && f) forkMap[id] = f;
    }
  }

  const all = { ...summaries };
  for (const [id, s] of Object.entries(externalSummaries)) {
    if (id && s && !(id in all)) all[id] = s;
  }
  for (const [id, f] of Object.entries(forkMap)) {
    if (id && f && !(id in all)) all[id] = f;
  }

  const resolveRoot = (id) => {
    let cur = id;
    const seen = new Set([cur]);
    for (let depth = 0; depth < 8; depth++) {
      const item = all[cur];
      const root = item?.trajectoryMetadata?.rootConversationId || item?.rootConversationId;
      if (typeof root === 'string' && root.trim() && root.trim() !== cur) return root.trim();
      const p = parentIdOf(item, forkMap[cur]);
      if (!p || seen.has(p)) break;
      seen.add(p);
      cur = p;
      if (!(cur in all)) break;
    }
    return cur;
  };

  const buckets = new Map();
  for (const [id, s] of Object.entries(all)) {
    const st = classifyStatus(s);
    if (!st) continue;
    const rootId = resolveRoot(id);
    if (rootId === id && isChildSummary(s, forkMap[id])) continue;
    const rootSummary = all[rootId];
    if (rootSummary && isExcludedSummary(rootSummary)) continue;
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
    let lastSig = null;
    let lastRenderAt = -Infinity;
    let throttleTimer = null;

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
        lastSig = null;
        return;
      }
      rootEl.removeAttribute('hidden');

      const sig = items.map((i) => `${i.id}|${i.status}|${i.activeSubagents}|${i.title}|${i.isCurrent ? 1 : 0}`).join('|');
      if (sig === lastSig) return;
      lastSig = sig;

      // Update rows in place keyed by id so a click is never lost to a replaced node.
      const existing = new Map();
      for (const r of [...(listEl.childNodes ?? [])]) {
        const rid = r.getAttribute?.('data-conversation-id');
        if (rid) existing.set(rid, r);
      }
      let prev = null;
      for (const item of items) {
        let row = existing.get(item.id);
        existing.delete(item.id);
        if (!row) {
          row = el('button', {
            type: 'button',
            class: 'agy-rg-row',
            role: 'listitem',
            'data-conversation-id': item.id,
            onClick: () => {
              navigateToConversation(ctx.caps.router, item.id);
            },
          });
        }
        row.setAttribute('data-status', item.status);
        row.setAttribute('data-current', String(item.isCurrent));
        row.setAttribute('title', item.title);
        const badges = el('span', { class: 'agy-rg-badges' });
        if (item.status === 'waiting') {
          badges.append(el('span', { class: 'agy-rg-badge', 'data-kind': 'waiting' }, 'Chờ duyệt'));
        } else if (item.status === 'stopping') {
          badges.append(el('span', { class: 'agy-rg-badge', 'data-kind': 'stopping' }, 'Đang dừng'));
        }
        if (item.activeSubagents > 0) {
          badges.append(el('span', { class: 'agy-rg-badge', 'data-kind': 'subagents' }, `${item.activeSubagents} subagent`));
        }
        // Rebuild only the row's children (the button itself stays mounted).
        while (row.firstChild) row.removeChild(row.firstChild);
        row.append(
          el('span', { class: 'agy-rg-dot', 'data-status': item.status, 'aria-hidden': 'true' }),
          el('span', { class: 'agy-rg-title' }, item.title),
          badges,
        );
        const want = prev ? prev.nextSibling : listEl.firstChild;
        if (row !== want) listEl.insertBefore(row, want);
        prev = row;
      }
      for (const r of existing.values()) r.remove();
    }

    function scheduleRender() {
      if (scheduled || disposed) return;
      scheduled = true;
      const wait = Math.max(0, lastRenderAt + RENDER_THROTTLE_MS - Date.now());
      const run = () => {
        throttleTimer = null;
        scheduled = false;
        if (disposed) return;
        lastRenderAt = Date.now();
        render();
      };
      if (wait === 0) Promise.resolve().then(run);
      else throttleTimer = setTimeout(run, wait);
    }

    render();
    const unsubStore = typeof ctx.caps.store?.subscribe === 'function'
      ? ctx.caps.store.subscribe(scheduleRender)
      : null;
    const unsubTick = ctx.ticker?.subscribe?.(scheduleRender);

    return () => {
      disposed = true;
      clearTimeout(throttleTimer);
      unsubStore?.();
      unsubTick?.();
      rootEl.remove();
      removeStyle();
    };
  },
};

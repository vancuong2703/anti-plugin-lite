// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/native-ui.js (sidebar running group)
import { el, svgEl, injectStyle } from '../core/dom.js';
import { getLang, tr } from '../core/i18n.js';
import { syncTypography } from '../core/typography.js';
import { currentConversationId } from '../core/conversation.js';
import { navigateToConversation } from '../core/navigate.js';
import { classifyStatus, isExcludedSummary } from '../core/status.js';

export { classifyStatus };
const RENDER_THROTTLE_MS = 250;

const GROUP_ATTR = 'data-agy-lite-running-group';
const COMPLETED_ATTR = 'data-agy-lite-completed-group';
const COMPLETED_KEY = 'agy-lite.completed-unseen.v1';
const MAX_UNSEEN = 100;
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
  font-family: var(--agy-lite-sb-row-font, var(--agy-lite-font-family, inherit));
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
  color: var(--agy-lite-sb-hdr-color, var(--muted-foreground, #8a8f98));
  opacity: var(--agy-lite-sb-hdr-opacity, 0.55);
  font-family: var(--agy-lite-sb-hdr-font, inherit);
  font-size: var(--agy-lite-sb-hdr-size, var(--text-sm, 12px));
  font-weight: var(--agy-lite-sb-hdr-weight, 500);
  line-height: var(--agy-lite-sb-hdr-lh, 16px);
  letter-spacing: var(--agy-lite-sb-hdr-ls, -0.015em);
  cursor: pointer;
  border-radius: 6px;
  text-align: left;
  transition: background-color 140ms ease, opacity 140ms ease;
}
[${GROUP_ATTR}] .agy-rg-hdr:hover {
  background: var(--sidebar-muted, var(--secondary, rgba(128,128,128,0.12)));
  opacity: 0.9;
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
  padding: var(--agy-lite-sb-row-pad, 5px 8px 6px 10px);
  border: 0;
  border-radius: var(--agy-lite-sb-row-radius, 8px);
  background: transparent;
  color: var(--agy-lite-sb-row-color, var(--secondary-foreground, var(--foreground, inherit)));
  font-family: var(--agy-lite-sb-row-font, inherit);
  font-size: var(--agy-lite-sb-row-size, var(--text-base, 14px));
  font-weight: var(--agy-lite-sb-row-weight, 400);
  line-height: var(--agy-lite-sb-row-lh, 20px);
  letter-spacing: var(--agy-lite-sb-row-ls, normal);
  cursor: pointer;
  text-align: left;
  transition: background-color 140ms ease, color 140ms ease;
}
[${GROUP_ATTR}] .agy-rg-row:hover,
[${GROUP_ATTR}] .agy-rg-row[data-current="true"] {
  background: var(--sidebar-muted, var(--secondary, rgba(128,128,128,0.14)));
  color: var(--foreground, inherit);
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
[${GROUP_ATTR}] .agy-rg-dot[data-status="completed"] {
  background: var(--primary, #3b82f6);
  animation: none;
}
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
  font-family: inherit;
  font-size: 10px;
  font-weight: 600;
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

function collectSummaries(state) {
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

  return { all, forkMap };
}

export function collectRunningItems(state, currentCid = null, { all, forkMap } = collectSummaries(state)) {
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

// Use the same notion of an active root as Running. A new snapshot of old
// idle chats is not a completion, and missing/hidden roots are not new results.
export function updateUnseenCompletions(previousActive, activeItems, summaries, unseen, viewedId) {
  const active = new Set(activeItems.map(({ id }) => id));
  const pending = new Set(unseen);
  for (const id of active) pending.delete(id);
  for (const id of previousActive) {
    const summary = summaries[id];
    if (active.has(id) || !summary || isExcludedSummary(summary) || isChildSummary(summary)) continue;
    pending.add(id);
  }
  if (viewedId) pending.delete(viewedId);
  for (const id of pending) {
    const summary = summaries[id];
    if (summary && (isExcludedSummary(summary) || isChildSummary(summary))) pending.delete(id);
  }
  const ordered = [...pending].slice(-MAX_UNSEEN);
  const items = ordered.slice().reverse().flatMap((id) => summaries[id]
    ? [{ id, title: titleOf(id, summaries[id]), status: 'completed', activeSubagents: 0, isCurrent: false }]
    : []);
  return { active, unseen: ordered, items };
}

function readUnseen() {
  try {
    const ids = JSON.parse(globalThis.localStorage?.getItem(COMPLETED_KEY) ?? '[]');
    return Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && /^[\w-]{1,128}$/.test(id)).slice(-MAX_UNSEEN) : [];
  } catch { return []; }
}

function sidebarGroup({ id, settingKey, groupAttr, labels, completed = false }) {
  return {
    id, settingKey, liveSettingKeys: ['language'], requires: ['store'],
    mount: (ctx) => mountSidebarGroup(ctx, { id, groupAttr, labels, completed }),
  };
}

function mountSidebarGroup(ctx, { id, groupAttr, labels, completed }) {
  const removeStyle = injectStyle(id, CSS.replaceAll(GROUP_ATTR, groupAttr));
  let activeIds = new Set();
  let unseenIds = completed ? readUnseen() : [];
  let completionItems = [];
  let lastSources = [];
  let lastViewed;
  let snapshot;
  let settings = ctx.settings ?? {};
  let collapsed = false;
  let scheduled = false;
  let disposed = false;
  let lastSig = null;
  let lastRenderAt = -Infinity;
  let throttleTimer = null;

  const L = () => getLang(settings);
  const chevron = svgEl('svg', {
    width: 13, height: 13, viewBox: '0 -960 960 960', fill: 'currentColor',
    class: 'agy-rg-chev', 'aria-hidden': 'true',
  }, svgEl('path', { d: CHEVRON_PATH }));
  const hdrLabelEl = el('span', {}, tr(L(), ...labels.title));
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
  }, chevron, hdrLabelEl, countEl);

  const listEl = el('div', { class: 'agy-rg-list', role: 'list' });
  const rootEl = el('section', {
    [groupAttr]: '',
    'data-collapsed': 'false',
    'aria-label': tr(L(), ...labels.aria),
    hidden: true,
  }, hdrBtn, listEl);

  function updateLabels() {
    const lang = L();
    hdrLabelEl.textContent = tr(lang, ...labels.title);
    rootEl.setAttribute('aria-label', tr(lang, ...labels.aria));
  }

  ctx.onSettings?.((next) => {
    settings = next ?? {};
    updateLabels();
    lastSig = null;
    render();
  });

  function ensureMounted() {
    const nav = document.querySelector(NAV_SEL);
    if (!nav || !nav.parentNode) return false;
    const running = nav.nextSibling;
    const anchor = completed && running?.hasAttribute?.(GROUP_ATTR) ? running : nav;
    if (rootEl.parentNode !== nav.parentNode || anchor.nextSibling !== rootEl) {
      nav.parentNode.insertBefore(rootEl, anchor.nextSibling);
    }
    syncTypography(document, rootEl);
    return true;
  }

  function collect() {
    let state;
    try { state = ctx.caps.store?.getState?.(); } catch { return []; }
    const cid = currentConversationId(globalThis.location?.pathname);
    if (!completed) return collectRunningItems(state, cid);
    if (!state?.trajectorySummaries) return completionItems;
    const { summaries, externalSummaries } = state.trajectorySummaries;
    const sources = [summaries, externalSummaries, state.ephemeralFork?.forks];
    const changed = sources.some((value, index) => value !== lastSources[index]) || !snapshot;
    const viewed = document.visibilityState !== 'hidden'
      && (typeof document.hasFocus !== 'function' || document.hasFocus()) ? cid : null;
    if (!changed && viewed === lastViewed) return completionItems;
    if (changed) {
      lastSources = sources;
      const collected = collectSummaries(state);
      snapshot = { all: collected.all, running: collectRunningItems(state, null, collected) };
    }
    lastViewed = viewed;
    const next = updateUnseenCompletions(activeIds, snapshot.running, snapshot.all, unseenIds, viewed);
    activeIds = next.active;
    if (next.unseen.length !== unseenIds.length || next.unseen.some((id, i) => id !== unseenIds[i])) {
      unseenIds = next.unseen;
      try { globalThis.localStorage?.setItem(COMPLETED_KEY, JSON.stringify(unseenIds)); } catch { /* keep in memory */ }
    }
    completionItems = next.items;
    return completionItems;
  }

  function render() {
    if (disposed) return;
    ensureMounted();
    const lang = L();
    const items = collect();
    countEl.textContent = String(items.length);

    if (!items.length) {
      rootEl.setAttribute('hidden', '');
      listEl.textContent = '';
      lastSig = null;
      return;
    }
    rootEl.removeAttribute('hidden');

    const sig = `${lang}|` + items.map((i) => `${i.id}|${i.status}|${i.activeSubagents}|${i.title}|${i.isCurrent ? 1 : 0}`).join('|');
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
        badges.append(el('span', { class: 'agy-rg-badge', 'data-kind': 'waiting' }, tr(lang, 'Chờ duyệt', 'Waiting')));
      } else if (item.status === 'stopping') {
        badges.append(el('span', { class: 'agy-rg-badge', 'data-kind': 'stopping' }, tr(lang, 'Đang dừng', 'Stopping')));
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
  const unsubStore = ctx.caps.store?.subscribe?.(() => {
    // Track even turns ending faster than the DOM rendering throttle.
    if (completed) collect();
    scheduleRender();
  });
  if (completed) {
    globalThis.window?.addEventListener('focus', scheduleRender);
    globalThis.window?.addEventListener('popstate', scheduleRender);
    document.addEventListener?.('visibilitychange', scheduleRender);
  }
  const unsubTick = ctx.ticker?.subscribe?.(scheduleRender);

  return () => {
    disposed = true;
    clearTimeout(throttleTimer);
    unsubStore?.();
    unsubTick?.();
    if (completed) {
      globalThis.window?.removeEventListener('focus', scheduleRender);
      globalThis.window?.removeEventListener('popstate', scheduleRender);
      document.removeEventListener?.('visibilitychange', scheduleRender);
    }
    rootEl.remove();
    removeStyle();
  };
}

export const runningGroupFeature = sidebarGroup({
  id: 'running-group', settingKey: 'runningGroup', groupAttr: GROUP_ATTR,
  labels: { title: ['Đang chạy', 'Running'], aria: ['Hội thoại đang chạy', 'Running conversations'] },
});

export const completedGroupFeature = sidebarGroup({
  id: 'completed-group', settingKey: 'completedGroup', groupAttr: COMPLETED_ATTR, completed: true,
  labels: { title: ['Đã xong, chưa xem', 'Unseen results'], aria: ['Hội thoại đã xong, chưa xem', 'Conversations with unseen results'] },
});

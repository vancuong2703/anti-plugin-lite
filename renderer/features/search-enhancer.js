// Full-text search inside the app's conversation picker (fast-pick): adds a results panel under the list.
import { el, svgEl } from '../core/dom.js';
import { jumpAfterNavigate } from '../core/navigate.js';
import { subagentIdSet } from '../core/subagents.js';

const FASTPICK = '[data-testid="fastpick"]';
const INPUT = '[data-testid="fastpick-input"]';
const LISTBOX = '[role="listbox"]';
const DEBOUNCE_MS = 200;
const MAX_QUERY = 200;
const MAX_EXCLUDE = 500;

const ROW_CLASS = 'group px-2.5 cursor-pointer flex items-center justify-between rounded-lg min-h-8 py-1 text-foreground data-[highlighted]:bg-secondary data-[highlighted]:text-foreground';
const TAB_ON = 'px-2 py-0.5 rounded-md text-compact cursor-pointer bg-secondary text-foreground';
const TAB_OFF = 'px-2 py-0.5 rounded-md text-compact cursor-pointer text-muted-foreground';

const TABS = [['all', 'Tất cả'], ['text', 'Văn bản'], ['code', 'Code']];
const KIND_LABELS = { prompt: 'Bạn hỏi', response: 'Trả lời', code: 'Code', command: 'Lệnh', output: 'Kết quả lệnh' };

export const kindLabel = (kind) => KIND_LABELS[kind] ?? '';

// Query is searchable at >= 2 chars, or 1 char when it is non-ASCII (e.g. a single CJK/Vietnamese letter).
export function queryReady(q) {
  const s = String(q ?? '').trim();
  return s.length >= 2 || (s.length === 1 && /[^\x00-\x7f]/.test(s));
}

// Split a snippet around its match: [before, match, after]. Out-of-range indexes degrade to no highlight.
export function splitSnippet(snippet, matchIndex, matchLength) {
  const s = String(snippet ?? '');
  const i = Number.isInteger(matchIndex) ? matchIndex : -1;
  const n = Number.isInteger(matchLength) ? matchLength : 0;
  if (i < 0 || n <= 0 || i > s.length) return [s, '', ''];
  return [s.slice(0, i), s.slice(i, i + n), s.slice(i + n)];
}

function searchIcon() {
  return svgEl('svg', { width: 16, height: 16, viewBox: '0 -960 960 960', fill: 'currentColor', class: 'text-secondary-foreground shrink-0' },
    svgEl('path', { d: 'M784-120 532-372q-30 24-69 38t-83 14q-109 0-184.5-75.5T120-580q0-109 75.5-184.5T380-840q109 0 184.5 75.5T640-580q0 44-14 83t-38 69l252 252-56 56ZM380-400q75 0 127.5-52.5T560-580q0-75-52.5-127.5T380-760q-75 0-127.5 52.5T200-580q0 75 52.5 127.5T380-400Z' }));
}

function sendEscape(target) {
  if (!target || typeof target.dispatchEvent !== 'function') return;
  const opts = { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true };
  let ev;
  if (typeof KeyboardEvent === 'function') ev = new KeyboardEvent('keydown', opts);
  else { ev = new Event('keydown', opts); ev.key = 'Escape'; }
  target.dispatchEvent(ev);
}

export const searchEnhancerFeature = {
  id: 'search-enhancer',
  settingKey: 'fullTextSearch',
  requires: [],
  mount(ctx) {
    const { rpc, caps = {} } = ctx;
    let fastpick = null;
    let panel = null;
    let body = null;
    let tabsEl = null;
    let scope = 'all';
    let timer = null;
    let seq = 0;
    let lastQuery = '';
    let unlisten = null;
    let disposed = false;
    let pending = null; // fast-pick seen before its input/list rendered

    const store = () => caps.store;
    const inputOf = () => fastpick?.querySelector?.(INPUT) ?? null;

    function titleFor(hit) {
      try {
        const s = store()?.getState?.()?.trajectorySummaries?.summaries?.[hit.conversationId];
        const t = s && (s.summary || s.annotations?.title);
        if (t) return String(t);
      } catch { /* fall back */ }
      return String(hit.fallbackTitle ?? hit.conversationId ?? '');
    }

    function clearBody() { if (body) body.textContent = ''; }

    function renderTabs() {
      if (!tabsEl) return;
      tabsEl.textContent = '';
      for (const [value, label] of TABS) {
        tabsEl.append(el('button', {
          type: 'button', class: value === scope ? TAB_ON : TAB_OFF,
          onClick: () => { if (scope === value) return; if (timer != null) { clearTimeout(timer); timer = null; } scope = value; renderTabs(); if (lastQuery) run(lastQuery); },
        }, label));
      }
    }

    function onPick(hit) {
      sendEscape(inputOf());
      Promise.resolve()
        .then(() => jumpAfterNavigate(hit, { router: caps.router }))
        .catch(() => {});
    }

    function renderRow(hit) {
      const [before, match, after] = splitSnippet(hit.snippet, hit.matchIndex, hit.matchLength);
      const lbl = kindLabel(hit.kind);
      const sub = el('span', { class: 'font-normal text-muted-foreground truncate' },
        lbl ? `${lbl}: ` : '', before, match ? el('mark', null, match) : null, after || null);
      const row = el('div', {
        role: 'option', class: ROW_CLASS,
        onClick: () => onPick(hit),
        onMouseenter: () => row.setAttribute('data-highlighted', ''),
        onMouseleave: () => row.removeAttribute?.('data-highlighted'),
      },
      el('div', { class: 'flex items-center gap-2 min-w-0 flex-1' }, searchIcon(),
        el('div', { class: 'flex flex-col gap-1 min-w-0 flex-1' },
          el('span', { class: 'font-normal truncate' }, titleFor(hit)), sub)));
      return row;
    }

    function render(results) {
      if (!panel) return;
      panel.hidden = false;
      countEl.textContent = `${results.length} kết quả`;
      clearBody();
      if (!results.length) {
        body.append(el('div', { class: 'px-2.5 py-2 text-compact text-muted-foreground' }, 'Không tìm thấy trong nội dung.'));
        return;
      }
      for (const hit of results) body.append(renderRow(hit));
    }

    function excludeIds() {
      try { return [...subagentIdSet(store()?.getState?.())].slice(0, MAX_EXCLUDE); } catch { return []; }
    }

    async function run(query) {
      const mine = ++seq;
      let reply;
      if (panel) {
        panel.hidden = false;
        countEl.textContent = '';
        clearBody();
        body.append(el('div', { 'data-agy-lite-search-loading': '', class: 'px-2.5 py-2 text-compact text-muted-foreground' }, 'Đang tìm…'));
      }
      try {
        reply = await rpc.call('search.query', { query, scope, excludeIds: excludeIds() });
      } catch { reply = { results: [] }; }
      if (disposed || mine !== seq) return; // stale reply
      render(Array.isArray(reply?.results) ? reply.results : []);
    }

    function onInput() {
      if (timer != null) clearTimeout(timer);
      timer = null;
      const raw = String(inputOf()?.value ?? '').trim().slice(0, MAX_QUERY);
      lastQuery = '';
      if (!queryReady(raw)) {
        seq++; // drop in-flight replies
        if (panel) panel.hidden = true;
        clearBody();
        return;
      }
      lastQuery = raw;
      timer = setTimeout(() => { timer = null; run(raw); }, DEBOUNCE_MS);
    }

    let countEl = null;

    function buildPanel() {
      countEl = el('span', null, '');
      tabsEl = el('div', { class: 'flex items-center gap-1 px-2 pb-1' });
      body = el('div', { class: 'flex flex-col gap-1 overflow-y-auto max-h-[30vh] p-1' });
      panel = el('div', { 'data-agy-lite-search-panel': '', class: 'border-t border-border' },
        el('div', { class: 'flex items-center justify-between px-3 pt-1.5 pb-1 text-xs text-muted-foreground' },
          el('span', null, 'Trong nội dung'), countEl),
        tabsEl, body);
      panel.hidden = true;
      renderTabs();
    }

    function place() {
      const list = fastpick.querySelector(LISTBOX);
      const host = list?.parentNode;
      if (!host || !host.parentNode) return false;
      host.parentNode.insertBefore(panel, host.nextSibling ?? null);
      return true;
    }

    function attach(node) {
      if (!node.querySelector(INPUT) || !node.querySelector(LISTBOX)) return false;
      fastpick = node;
      scope = 'all';
      buildPanel();
      if (!place()) { teardownPanel(); return false; }
      fastpick.addEventListener('input', onInput);
      unlisten = () => fastpick?.removeEventListener?.('input', onInput);
      if (String(inputOf()?.value ?? '')) onInput();
      return true;
    }

    function teardownPanel() {
      if (timer != null) clearTimeout(timer);
      timer = null;
      seq++;
      unlisten?.();
      unlisten = null;
      panel?.remove();
      panel = body = tabsEl = countEl = null;
      fastpick = null;
      lastQuery = '';
    }

    const findIn = (node) => {
      if (!node || node.nodeType !== 1) return null;
      if (node.matches?.(FASTPICK)) return node;
      return node.querySelector?.(FASTPICK) ?? null;
    };

    function onMutations(records) {
      if (disposed) return;
      if (fastpick) {
        if (!fastpick.isConnected) { teardownPanel(); }
        else {
          if (panel && !panel.isConnected) place();
          return;
        }
      }
      if (pending) {
        if (!pending.isConnected) pending = null;
        else if (attach(pending)) { pending = null; return; }
      }
      for (const r of records) {
        for (const n of r.addedNodes ?? []) {
          const fp = findIn(n);
          if (!fp) continue;
          if (attach(fp)) { pending = null; return; }
          pending = fp;
        }
      }
    }

    const observer = new MutationObserver(onMutations);
    observer.observe(document.body, { childList: true, subtree: true });
    // A fast-pick that is already open when the feature mounts.
    const existing = document.querySelector?.(FASTPICK);
    if (existing) attach(existing);

    return () => {
      disposed = true;
      observer.disconnect();
      teardownPanel();
    };
  },
};

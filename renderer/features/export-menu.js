import { el, svgEl } from '../core/dom.js';
import { subscribeMenus, rowForMenu } from '../core/menu-observer.js';

const ROW_SEL = '[data-testid="conversation-row-sidebar"]';
const MENU_SEL = '[role="menu"]';
const RENAME_SEL = '[data-testid="conversation-rename-menu-item"]';
const SPLIT_SEL = '[data-testid="conversation-split-submenu"]';
const SEPARATOR_SEL = '[role="separator"]';
const MARK = 'data-agy-lite-export';
const TOAST_ATTR = 'data-agy-lite-toast';
const LABEL = 'Xuất Markdown';
const TOAST_MS = 4000;

const ITEM_CLASS = 'agy-overlay-item group w-full pr-2 pl-2 [&:has(>svg:first-child)]:pl-1.5 [&:has(>[data-icon]:first-child)]:pl-1.5 [&:has(>.material-symbols-outlined:first-child)]:pl-1.5 text-left text-compact cursor-pointer data-[disabled]:cursor-not-allowed outline-none no-focus-ring transition-colors select-none flex items-center rounded-md pointer-coarse:min-h-11 data-[disabled]:opacity-50 py-1 gap-1.5 focus:bg-secondary focus:text-foreground data-[highlighted]:bg-secondary data-[highlighted]:text-foreground text-secondary-foreground';
const POPOVER_CLASS = 'agy-overlay surface-glass bg-card text-foreground rounded-[10px] border border-border shadow-md outline-none no-focus-ring min-w-[160px] scrollbar-none flex flex-col animate-slideIn p-1 gap-px';
const DOWNLOAD_PATH = 'M480-320 280-520l56-58 104 104v-326h80v326l104-104 56 58-200 200ZM240-160q-33 0-56.5-23.5T160-240v-120h80v120h480v-120h80v120q0 33-23.5 56.5T720-160H240Z';

function titleFromStore(store, id) {
  try {
    const s = store?.getState?.()?.trajectorySummaries?.summaries?.[id];
    const t = s?.summary || s?.annotations?.title;
    return typeof t === 'string' && t ? t : null;
  } catch { return null; }
}

function titleFromRow(row) {
  const a = row?.querySelector?.('a');
  const t = a?.getAttribute?.('aria-label');
  return t || null;
}

function downloadBlob(filename, markdown) {
  const blob = new Blob([markdown], { type: 'text/markdown' });
  const url = URL.createObjectURL(blob);
  const a = el('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function safeName(title, id) {
  const base = String(title || id || 'conversation').replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80) || 'conversation';
  return `${base}.md`;
}

// Opens the save dialog synchronously (needs transient user activation). Returns a promise of the
// file handle, or null when the API is unavailable / throws synchronously.
function openPicker(suggestedName) {
  const picker = globalThis.showSaveFilePicker;
  if (typeof picker !== 'function') return null;
  try {
    const p = Promise.resolve(picker.call(globalThis, {
      suggestedName,
      types: [{ description: 'Markdown', accept: { 'text/markdown': ['.md'] } }],
    }));
    p.catch(() => {});
    return p;
  } catch (e) {
    const p = Promise.reject(e);
    p.catch(() => {});
    return p;
  }
}

export const exportMenuFeature = {
  id: 'export-menu',
  settingKey: 'exportMarkdown',
  requires: [],
  mount(ctx) {
    let lastId = null;
    let lastRow = null;
    let lastAt = 0;
    let toast = null;
    let toastTimer = null;

    function showToast(text) {
      if (toast) toast.remove();
      clearTimeout(toastTimer);
      toast = el('div', {
        class: POPOVER_CLASS,
        [TOAST_ATTR]: '',
        style: 'position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:8px 12px;max-width:360px;',
      }, text);
      document.body.append(toast);
      const mine = toast;
      toastTimer = setTimeout(() => { mine.remove(); if (toast === mine) toast = null; }, TOAST_MS);
    }

    function closeMenu() {
      try {
        const Ev = globalThis.KeyboardEvent;
        document.dispatchEvent(new Ev('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
      } catch { /* ignore */ }
    }

    async function run(id, title) {
      // Open the picker first (keeps user activation); cancel => no RPC at all.
      let handle = null;
      const handleP = openPicker(safeName(title, id));
      if (handleP) {
        try {
          handle = await handleP;
        } catch (e) {
          if (e?.name === 'AbortError') return;
          if (e?.name !== 'SecurityError' && e?.name !== 'NotAllowedError') {
            showToast(`Không xuất được: ${e?.message ?? e}`);
            return;
          }
        }
      }
      let res;
      try {
        res = await ctx.rpc.call('export.markdown', { id, title }, { timeoutMs: 60000 });
      } catch (e) {
        if (handle) { try { await handle.remove?.(); } catch { /* ignore */ } }
        showToast(`Không xuất được: ${e?.message ?? e}`);
        return;
      }
      try {
        if (handle) {
          const w = await handle.createWritable();
          await w.write(res.markdown);
          await w.close();
        } else {
          downloadBlob(res.filename, res.markdown);
        }
        showToast(`Đã lưu ${res.filename}`);
      } catch (e) {
        showToast(`Không xuất được: ${e?.message ?? e}`);
      }
    }

    function onPointer(ev) {
      const row = ev.target?.closest?.(ROW_SEL);
      if (!row) return;
      const id = row.getAttribute('data-cascade-id');
      if (id) { lastId = id; lastRow = row; lastAt = Date.now(); }
    }

    function inject(menu) {
      if (!menu.querySelector(RENAME_SEL) || menu.querySelector(`[${MARK}]`)) return;
      const rowEl = rowForMenu(menu, { row: lastRow, at: lastAt });
      const id = rowEl?.getAttribute?.('data-cascade-id');
      if (!id) return;
      const title = titleFromStore(ctx.caps?.store, id) ?? titleFromRow(rowEl) ?? id;
      const item = el('div', {
        role: 'menuitem',
        class: ITEM_CLASS,
        tabindex: '-1',
        [MARK]: '',
        onmouseenter: () => item.setAttribute('data-highlighted', ''),
        onmouseleave: () => item.removeAttribute?.('data-highlighted'),
        onclick: (e) => {
          e.preventDefault?.();
          e.stopPropagation?.();
          closeMenu();
          run(id, title);
        },
      },
      svgEl('svg', { width: 16, height: 16, viewBox: '0 -960 960 960', fill: 'currentColor', class: 'text-secondary-foreground shrink-0' },
        svgEl('path', { d: DOWNLOAD_PATH })),
      el('span', { class: 'truncate' }, LABEL));
      const split = menu.querySelector(SPLIT_SEL);
      if (split?.parentNode) {
        split.parentNode.insertBefore(item, split.nextSibling);
        return;
      }
      const seps = menu.querySelectorAll(SEPARATOR_SEL);
      const last = seps[seps.length - 1];
      if (last?.parentNode) last.parentNode.insertBefore(item, last);
      else menu.append(item);
    }

    const unsubMenus = subscribeMenus(inject);

    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('contextmenu', onPointer, true);

    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('contextmenu', onPointer, true);
      unsubMenus();
      clearTimeout(toastTimer);
      toast?.remove();
      toast = null;
      document.querySelectorAll(`[${MARK}]`).forEach((n) => n.remove());
    };
  },
};

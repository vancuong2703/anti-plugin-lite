// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/native-ui.js (file context menu & attach)
import { el, svgEl, injectStyle } from '../core/dom.js';
import { providerValues } from '../core/bindings.js';
import { currentConversationId } from '../core/conversation.js';

const MENU_ATTR = 'data-agy-lite-file-menu';
const SUBMENU_ATTR = 'data-agy-lite-file-open-with-menu';
const TOAST_ATTR = 'data-agy-lite-file-toast';
const CHAT_SCOPE_SEL = '[data-testid="agent-response"], [data-testid="user-input-step"]';
const FILE_LINK_SEL = '[data-uri^="file://"], a[href^="file://"]';
const TREEITEM_SEL = '[role="treeitem"]';
const TREE_ICON_SEL = '[data-testid="file-tree-node-icon"]';
const INPUT_BOX_SEL = '[data-testid="agent-input-box"]';
const TOAST_MS = 3500;

const POPOVER_CLASS = 'agy-overlay surface-glass bg-card text-foreground rounded-[10px] border border-border shadow-md outline-none no-focus-ring min-w-[196px] scrollbar-none flex flex-col animate-slideIn p-1 gap-px';
const ITEM_CLASS = 'agy-overlay-item group w-full pr-2 pl-2 [&:has(>svg:first-child)]:pl-1.5 text-left text-compact cursor-pointer data-[disabled]:cursor-not-allowed outline-none no-focus-ring transition-colors select-none flex items-center rounded-md py-1 gap-1.5 hover:bg-secondary hover:text-foreground focus:bg-secondary focus:text-foreground text-secondary-foreground';

const ICONS = {
  attach: 'M720-330q0 104-73 177T470-80q-104 0-177-73t-73-177v-370q0-75 52.5-127.5T400-880q75 0 127.5 52.5T580-700v350q0 46-32 78t-78 32q-46 0-78-32t-32-78v-370h80v370q0 13 8.5 21.5T470-320q13 0 21.5-8.5T500-350v-350q-1-42-29.5-71T400-800q-42 0-71 29t-29 71v370q-1 71 49 120.5T470-160q70 0 119-49.5T640-330v-390h80v390Z',
  openWith: 'M200-120q-33 0-56.5-23.5T120-200v-560q0-33 23.5-56.5T200-840h280v80H200v560h560v-280h80v280q0 33-23.5 56.5T760-120H200Zm188-212-56-56 372-372H560v-80h280v280h-80v-144L388-332Z',
  reveal: 'M160-160q-33 0-56.5-23.5T80-240v-480q0-33 23.5-56.5T160-800h240l80 80h320q33 0 56.5 23.5T880-640v400q0 33-23.5 56.5T800-160H160Zm0-80h640v-400H447l-80-80H160v480Z',
  copy: 'M360-240q-33 0-56.5-23.5T280-320v-480q0-33 23.5-56.5T360-880h360q33 0 56.5 23.5T780-800v480q0 33-23.5 56.5T720-240H360Zm0-80h360v-480H360v480ZM200-80q-33 0-56.5-23.5T120-160v-560h80v560h440v80H200Z',
  chevron: 'M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z',
};

const CSS = `
[${MENU_ATTR}], [${SUBMENU_ATTR}] {
  position: fixed;
  z-index: 2147483646;
  font-family: var(--agy-lite-font-family, inherit);
  font-size: var(--text-compact, 13px);
}
[${MENU_ATTR}] [role="separator"], [${SUBMENU_ATTR}] [role="separator"] {
  height: 1px;
  margin: 4px 6px;
  background: var(--border, rgba(128,128,128,0.25));
}
[${MENU_ATTR}] .agy-lite-fm-arrow {
  margin-left: auto;
  opacity: 0.7;
}
`;

function iconSvg(pathD, size = 15) {
  return svgEl('svg', {
    width: size, height: size, viewBox: '0 -960 960 960', fill: 'currentColor',
    class: 'text-secondary-foreground shrink-0', 'aria-hidden': 'true',
  }, svgEl('path', { d: pathD }));
}

function getFiber(node) {
  if (!node || typeof node !== 'object') return null;
  const key = Object.keys(node).find((k) => k.startsWith('__reactFiber$'));
  return key ? node[key] : null;
}

export function resolveFileTarget(target) {
  if (!target || typeof target.closest !== 'function') return null;

  const chatScope = target.closest(CHAT_SCOPE_SEL);
  if (chatScope) {
    const link = target.closest(FILE_LINK_SEL);
    if (link) {
      const uri = link.getAttribute?.('data-uri') || link.getAttribute?.('href') || '';
      if (uri.startsWith('file://')) {
        return { uri, isDirectory: false, source: 'chat', el: link };
      }
    }
  }

  const treeItem = target.closest(TREEITEM_SEL);
  if (treeItem) {
    let f = getFiber(treeItem);
    for (let i = 0; i < 6 && f; i++, f = f.return) {
      const entry = f.memoizedProps?.entry;
      if (typeof entry?.uri === 'string' && entry.uri.startsWith('file://')) {
        return {
          uri: entry.uri,
          isDirectory: entry.fileType === 2 || Boolean(entry.isDirectory),
          source: 'tree',
          el: treeItem,
        };
      }
    }
    const iconEl = treeItem.querySelector?.(TREE_ICON_SEL);
    if (iconEl) {
      let cf = getFiber(iconEl);
      for (let i = 0; i < 6 && cf; i++, cf = cf.child) {
        const uri = cf.memoizedProps?.uri;
        if (typeof uri === 'string' && uri.startsWith('file://')) {
          return {
            uri,
            isDirectory: Boolean(cf.memoizedProps?.isDirectory),
            source: 'tree',
            el: treeItem,
          };
        }
      }
    }
  }

  return null;
}

function findComposerHandles(sourceEl) {
  const doc = sourceEl?.ownerDocument ?? globalThis.document;
  const inputBox = doc?.querySelector?.(INPUT_BOX_SEL);
  if (!inputBox) return { box: null, editor: null };
  let values = [];
  try { values = providerValues(inputBox); } catch { values = []; }
  const ibCtx = values.find((v) => v && typeof v === 'object' && ('inputBoxRef' in v || typeof v.getLexicalEditor === 'function'));
  const box = ibCtx?.inputBoxRef?.current ?? null;
  const editor = (typeof ibCtx?.getLexicalEditor === 'function' ? ibCtx.getLexicalEditor() : null)
    ?? box?.lexicalRef?.current
    ?? null;
  return { box, editor };
}

function decodeBase64ToBytes(b64) {
  if (typeof globalThis.atob === 'function') {
    const bin = globalThis.atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes;
  }
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

export async function attachFileToComposer(fileInfo, sourceEl, lexical) {
  if (!fileInfo || !fileInfo.uri) return { ok: false, reason: 'INVALID_FILE' };
  const { box, editor } = findComposerHandles(sourceEl);

  if (fileInfo.mode === 'media' && fileInfo.base64) {
    if (typeof box?.attachFiles !== 'function') return { ok: false, reason: 'NO_COMPOSER' };
    const bytes = decodeBase64ToBytes(fileInfo.base64);
    const FileCtor = globalThis.File;
    const file = typeof FileCtor === 'function'
      ? new FileCtor([bytes], fileInfo.name || 'attachment', { type: fileInfo.mimeType || 'application/octet-stream' })
      : { name: fileInfo.name || 'attachment', type: fileInfo.mimeType || 'application/octet-stream', size: bytes.length, bytes };
    await box.attachFiles([file]);
    editor?.focus?.();
    box.getInputCardElement?.()?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    return { ok: true, mode: 'media' };
  }

  if (!editor) return { ok: false, reason: 'NO_EDITOR' };
  if (!fileInfo.isDirectory && typeof lexical?.MUa === 'function') {
    lexical.MUa(editor, fileInfo.uri);
    editor.focus?.();
    box?.getInputCardElement?.()?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    return { ok: true, mode: 'mention' };
  }
  if (typeof lexical?.Gy === 'function' && typeof lexical?.Shd === 'function') {
    const kind = fileInfo.kind || (fileInfo.isDirectory ? 'directory' : 'file');
    lexical.Gy(editor, lexical.Shd(kind, fileInfo.uri));
    editor.focus?.();
    box?.getInputCardElement?.()?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
    return { ok: true, mode: 'mention' };
  }
  return { ok: false, reason: 'NO_LEXICAL' };
}

function clampPosition(x, y, width, height) {
  const vw = globalThis.innerWidth || 1280;
  const vh = globalThis.innerHeight || 800;
  const pad = 8;
  return {
    left: Math.max(pad, Math.min(x, vw - width - pad)),
    top: Math.max(pad, Math.min(y, vh - height - pad)),
  };
}

export const fileMenuFeature = {
  id: 'file-menu',
  settingKey: 'fileMenu',
  requires: [],
  mount(ctx) {
    const withCid = (p) => {
      const cid = currentConversationId(globalThis.location?.pathname);
      return cid ? { ...p, conversationId: cid } : p;
    };
    const isDenied = (err) => /PATH_NOT_ALLOWED|PATH_DENIED/.test(String(err?.message ?? err));
    const DENIED_MSG = 'Không có quyền với file ngoài workspace.';
    const callRpc = (m, p) => (typeof ctx.rpc === 'function' ? ctx.rpc(m, p) : ctx.rpc.call(m, p));
    const removeStyle = injectStyle('file-menu', CSS);
    let menuEl = null;
    let anchorEl = null;
    let submenuEl = null;
    let toastEl = null;
    let toastTimer = null;
    let cachedApps = null;
    let appsPromise = null;
    let disposed = false;

    function showToast(text) {
      if (disposed) return;
      if (toastEl) toastEl.remove();
      clearTimeout(toastTimer);
      toastEl = el('div', {
        class: POPOVER_CLASS,
        [TOAST_ATTR]: '',
        style: 'position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:8px 12px;max-width:360px;',
      }, text);
      document.body.append(toastEl);
      const mine = toastEl;
      toastTimer = setTimeout(() => { mine.remove(); if (toastEl === mine) toastEl = null; }, TOAST_MS);
    }

    function closeSubmenu() {
      if (submenuEl) { submenuEl.remove(); submenuEl = null; }
    }

    function closeMenu() {
      closeSubmenu();
      if (menuEl) { menuEl.remove(); menuEl = null; }
    }

    async function loadApps() {
      if (cachedApps) return cachedApps;
      if (!appsPromise) {
        appsPromise = callRpc('file.openWithList', {})
          .then((res) => { cachedApps = Array.isArray(res?.apps) ? res.apps : []; return cachedApps; })
          .catch((err) => { appsPromise = null; throw err; });
      }
      return appsPromise;
    }

    async function openSubmenu(anchorItem, hit) {
      closeSubmenu();
      const sub = el('div', { class: POPOVER_CLASS, role: 'menu', [SUBMENU_ATTR]: '' });
      const rect = anchorItem.getBoundingClientRect?.() ?? { right: 220, top: 80, left: 20 };
      const vw = globalThis.innerWidth || 1280;
      const preferLeft = rect.right + 210 > vw ? Math.max(8, rect.left - 204) : rect.right + 4;
      const pos = clampPosition(preferLeft, rect.top, 200, 260);
      sub.setAttribute('style', `left:${pos.left}px;top:${pos.top}px;`);
      sub.append(el('div', { class: 'px-2 py-1 text-compact text-muted-foreground' }, 'Đang tải…'));
      document.body.append(sub);
      submenuEl = sub;

      let apps;
      try {
        apps = await loadApps();
      } catch {
        if (submenuEl !== sub) return;
        sub.textContent = '';
        sub.append(el('div', { class: 'px-2 py-1 text-compact text-muted-foreground' }, 'Không lấy được danh sách ứng dụng'));
        return;
      }
      if (disposed || submenuEl !== sub) return;
      sub.textContent = '';

      const editors = apps.filter((a) => a.kind === 'editor');
      const others = apps.filter((a) => a.kind !== 'editor');
      const addAppBtn = (app) => {
        sub.append(el('button', {
          type: 'button',
          role: 'menuitem',
          class: ITEM_CLASS,
          'data-agy-lite-open-with-app': app.id,
          onClick: async (ev) => {
            ev.stopPropagation();
            closeMenu();
            try {
              const r = await callRpc('file.openWith', withCid({ uri: hit.uri, appId: app.id }));
              if (r?.revealed) showToast('Loại file này không mở trực tiếp được; đã mở thư mục chứa file.');
            } catch (err) {
              const msg = String(err?.message ?? err);
              if (isDenied(err)) showToast(DENIED_MSG);
              else showToast(msg.includes('RUNNABLE_FILE_BLOCKED')
                ? 'Chặn mở trực tiếp tệp thực thi bằng ứng dụng mặc định.'
                : 'Không thể mở file bằng ứng dụng đã chọn.');
            }
          },
        }, app.label));
      };

      for (const app of editors) addAppBtn(app);
      if (editors.length && others.length) sub.append(el('div', { role: 'separator' }));
      for (const app of others) addAppBtn(app);
      if (!apps.length) {
        sub.append(el('div', { class: 'px-2 py-1 text-compact text-muted-foreground' }, 'Không tìm thấy ứng dụng'));
      }
    }

    function openMenu(hit, x, y) {
      anchorEl = hit?.el ?? null;
      closeMenu();
      const menu = el('div', { class: POPOVER_CLASS, role: 'menu', [MENU_ATTR]: '' });
      const pos = clampPosition(x, y, 210, 150);
      menu.setAttribute('style', `left:${pos.left}px;top:${pos.top}px;`);

      const attachItem = el('button', {
        type: 'button',
        role: 'menuitem',
        class: ITEM_CLASS,
        'data-agy-lite-file-attach': '',
        onMouseEnter: closeSubmenu,
        onClick: async (ev) => {
          ev.stopPropagation();
          closeMenu();
          try {
            const info = await callRpc('file.attach', withCid({ uri: hit.uri }));
            const res = await attachFileToComposer(info, hit.el, ctx.caps.lexical);
            if (!res.ok) showToast('Không thể đính kèm vào ô nhập chat.');
            else showToast('Đã đính kèm vào chat.');
          } catch (err) {
            showToast(isDenied(err) ? DENIED_MSG : 'Không thể đính kèm file.');
          }
        },
      }, iconSvg(ICONS.attach), 'Đính kèm vào chat');

      const openWithItem = el('button', {
        type: 'button',
        role: 'menuitem',
        class: ITEM_CLASS,
        'data-agy-lite-file-open-with': '',
        onMouseEnter: () => { openSubmenu(openWithItem, hit); },
        onClick: (ev) => {
          ev.stopPropagation();
          openSubmenu(openWithItem, hit);
        },
      },
      iconSvg(ICONS.openWith),
      'Mở bằng',
      el('span', { class: 'agy-lite-fm-arrow', 'aria-hidden': 'true' }, iconSvg(ICONS.chevron, 14)),
      );

      const revealItem = el('button', {
        type: 'button',
        role: 'menuitem',
        class: ITEM_CLASS,
        'data-agy-lite-file-reveal': '',
        onMouseEnter: closeSubmenu,
        onClick: async (ev) => {
          ev.stopPropagation();
          closeMenu();
          try {
            await callRpc('file.reveal', withCid({ uri: hit.uri }));
          } catch (err) {
            showToast(isDenied(err) ? DENIED_MSG : 'Không thể mở thư mục chứa file.');
          }
        },
      }, iconSvg(ICONS.reveal), 'Mở thư mục chứa file');

      const copyPathItem = el('button', {
        type: 'button',
        role: 'menuitem',
        class: ITEM_CLASS,
        'data-agy-lite-file-copy-path': '',
        onMouseEnter: closeSubmenu,
        onClick: async (ev) => {
          ev.stopPropagation();
          closeMenu();
          try {
            const res = await callRpc('file.path', { uri: hit.uri });
            if (res?.path && globalThis.navigator?.clipboard?.writeText) {
              await globalThis.navigator.clipboard.writeText(res.path);
              showToast('Đã sao chép đường dẫn');
            } else {
              showToast('Không thể sao chép đường dẫn.');
            }
          } catch {
            showToast('Không thể sao chép đường dẫn.');
          }
        },
      }, iconSvg(ICONS.copy), 'Sao chép đường dẫn');

      menu.append(attachItem, openWithItem, el('div', { role: 'separator' }), revealItem, copyPathItem);
      document.body.append(menu);
      menuEl = menu;
    }

    const onContextMenu = (ev) => {
      const hit = resolveFileTarget(ev.target);
      if (!hit) return;
      ev.preventDefault();
      ev.stopPropagation();
      openMenu(hit, Number(ev.clientX) || 0, Number(ev.clientY) || 0);
    };

    const onKeyDown = (ev) => {
      if (ev.key === 'Escape' && menuEl) closeMenu();
    };

    const onOutsidePointer = (ev) => {
      if (!menuEl) return;
      const t = ev.target;
      if (t?.closest?.(`[${MENU_ATTR}], [${SUBMENU_ATTR}]`)) return;
      closeMenu();
    };

    const onDismiss = () => { if (menuEl) closeMenu(); };
    // Close only on scrolls of the page or an ancestor of the anchor; ignore chat auto-scroll elsewhere.
    const onScroll = (ev) => {
      if (!menuEl) return;
      const t = ev?.target;
      if (!t || t === document || t === document.documentElement || t === document.body) { closeMenu(); return; }
      if (t.closest?.(`[${MENU_ATTR}], [${SUBMENU_ATTR}]`)) return;
      if (anchorEl && typeof t.contains === 'function' && t.contains(anchorEl)) closeMenu();
    };

    document.addEventListener('contextmenu', onContextMenu, true);
    document.addEventListener('keydown', onKeyDown, true);
    document.addEventListener('mousedown', onOutsidePointer, true);
    document.addEventListener('scroll', onScroll, true);
    globalThis.addEventListener?.('resize', onDismiss);
    globalThis.addEventListener?.('blur', onDismiss);

    return () => {
      disposed = true;
      closeMenu();
      clearTimeout(toastTimer);
      toastEl?.remove();
      toastEl = null;
      removeStyle();
      document.removeEventListener('contextmenu', onContextMenu, true);
      document.removeEventListener('keydown', onKeyDown, true);
      document.removeEventListener('mousedown', onOutsidePointer, true);
      document.removeEventListener('scroll', onScroll, true);
      globalThis.removeEventListener?.('resize', onDismiss);
      globalThis.removeEventListener?.('blur', onDismiss);
    };
  },
};

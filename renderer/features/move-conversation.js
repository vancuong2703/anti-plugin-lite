// Move local conversations between local Antigravity projects in-place (zero prompts sent, strictly local-only).
import { el, svgEl, injectStyle } from '../core/dom.js';
import { getLang, tr } from '../core/i18n.js';
import { subscribeMenus, rowForMenu } from '../core/menu-observer.js';

const ROW_SEL = '[data-testid="conversation-row-sidebar"]';
const RENAME_SEL = '[data-testid="conversation-rename-menu-item"]';
const SPLIT_SEL = '[data-testid="conversation-split-submenu"]';
const BRANCH_SEL = '[data-agy-lite-branch]';
const EXPORT_SEL = '[data-agy-lite-export]';
const SEPARATOR_SEL = '[role="separator"]';
const MENU_MARK = 'data-agy-lite-move';
const MODAL_MARK = 'data-agy-lite-move-modal';
const TOAST_MARK = 'data-agy-lite-move-toast';
const TOAST_MS = 5000;

const ITEM_CLASS = 'agy-overlay-item group w-full pr-2 pl-2 [&:has(>svg:first-child)]:pl-1.5 [&:has(>[data-icon]:first-child)]:pl-1.5 [&:has(>.material-symbols-outlined:first-child)]:pl-1.5 text-left text-compact cursor-pointer data-[disabled]:cursor-not-allowed outline-none no-focus-ring transition-colors select-none flex items-center rounded-md pointer-coarse:min-h-11 data-[disabled]:opacity-50 py-1 gap-1.5 focus:bg-secondary focus:text-foreground data-[highlighted]:bg-secondary data-[highlighted]:text-foreground text-secondary-foreground';
const POPOVER_CLASS = 'agy-overlay surface-glass bg-card text-foreground rounded-xl border border-border shadow-md outline-none no-focus-ring min-w-[160px] scrollbar-none flex flex-col animate-slideIn p-1 gap-px';
const BTN_CLS = 'agy-button inline-flex items-center justify-center rounded-full h-7 px-3 text-sm font-medium bg-secondary text-secondary-foreground hover:text-foreground cursor-pointer border border-border transition-colors whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed';
const BTN_PRIMARY_CLS = 'agy-button inline-flex items-center justify-center rounded-full h-7 px-3.5 text-sm font-medium bg-primary text-primary-foreground cursor-pointer border border-transparent transition-opacity hover:opacity-90 whitespace-nowrap disabled:opacity-50 disabled:cursor-not-allowed';

const MOVE_PATH = 'M508-360H360v-80h148l-64-64 56-56 160 160-160 160-56-56 64-64ZM160-160q-33 0-56.5-23.5T80-240v-480q0-33 23.5-56.5T160-800h240l80 80h320q33 0 56.5 23.5T880-640v400q0 33-23.5 56.5T800-160H160Zm0-80h640v-400H447l-80-80H160v480Zm0 0v-480 480Z';
const FOLDER_PATH = 'M160-160q-33 0-56.5-23.5T80-240v-480q0-33 23.5-56.5T160-800h240l80 80h320q33 0 56.5 23.5T880-640v400q0 33-23.5 56.5T800-160H160Zm0-80h640v-400H447l-80-80H160v480Zm0 0v-480 480Z';
const CLOSE_PATH = 'm256-200-56-56 224-224-224-224 56-56 224 224 224-224 56 56-224 224 224 224-56 56-224-224-224 224Z';
const CHECK_PATH = 'M382-240 154-468l57-57 171 171 367-367 57 57-424 424Z';
const SEARCH_PATH = 'M781.69-136.92L530.46-388.16q-30,24.77-69,38.77t-80.69,14q-102.46,0-173.54-71.08T136.16-580t71.08-173.54t173.54-71.08t173.54,71.08T625.38-580q0,42.85-14.38,81.85t-38.38,67.85L823.84-179.08l-42.15,42.15ZM380.77-395.38q77.31,0 130.96-53.65T565.39-580T511.73-710.96T380.77-764.62T249.81-710.96T196.15-580t53.65,130.96t130.96,53.65Z';

const CSS = `
[${MODAL_MARK}]{position:fixed;inset:0;z-index:2147483640;display:flex;align-items:center;justify-content:center;padding:16px;background:rgba(0,0,0,.35);font-family:var(--font-sans,var(--agy-lite-font-family,inherit))}
[${MODAL_MARK}] .agy-move-card{width:100%;max-width:440px;max-height:min(82vh,600px);display:flex;flex-direction:column;overflow:hidden}
[${MODAL_MARK}] .agy-move-list{max-height:280px;overflow-y:auto;display:flex;flex-direction:column;gap:2px}
[${MODAL_MARK}] .agy-move-row{width:100%;text-align:left;border:none;outline:none;border-radius:8px;padding:7px 10px;display:flex;align-items:center;justify-content:space-between;gap:10px;cursor:pointer;background:transparent;color:var(--secondary-foreground,inherit);transition:background 120ms ease,color 120ms ease}
[${MODAL_MARK}] .agy-move-row:hover:not(:disabled){background:var(--secondary,rgba(128,128,128,.12));color:var(--foreground,inherit)}
[${MODAL_MARK}] .agy-move-row[data-selected="true"]{background:var(--secondary,rgba(128,128,128,.18));color:var(--foreground,inherit)}
[${MODAL_MARK}] .agy-move-row:disabled{opacity:.55;cursor:not-allowed}
`;

function iconSvg(d, size = 16, cls = 'text-secondary-foreground shrink-0') {
  return svgEl('svg', {
    width: size, height: size, viewBox: '0 -960 960 960', fill: 'currentColor',
    class: cls, 'aria-hidden': 'true',
  }, svgEl('path', { d }));
}

export function uriToDisplayPath(uri) {
  if (typeof uri !== 'string' || !uri.trim()) return '';
  let s = uri.trim();
  if (/^file:\/\//i.test(s)) s = s.replace(/^file:\/\//i, '');
  try { s = decodeURIComponent(s); } catch { /* keep raw */ }
  if (/^\/[a-zA-Z]:[\\/]/.test(s)) {
    return `${s[1].toUpperCase()}:${s.slice(3).replace(/\//g, '\\')}`;
  }
  if (/^[a-zA-Z]:[\\/]/.test(s)) {
    return `${s[0].toUpperCase()}:${s.slice(2).replace(/\//g, '\\')}`;
  }
  return s;
}

export function isLocalMovableConversation(summary) {
  if (!summary || typeof summary !== 'object') {
    return { movable: false, isLocal: false, reason: 'not_found', currentProjectId: 'outside-of-project', workspaceUris: [] };
  }
  if (summary.cloud) {
    return { movable: false, isLocal: false, reason: 'cloud', currentProjectId: 'outside-of-project', workspaceUris: [] };
  }
  const metaProjectId = String(summary.trajectoryMetadata?.projectId || '').trim();
  const envId = String(summary.trajectoryMetadata?.environmentId || '').trim();
  if (metaProjectId.startsWith('rc~') || envId.startsWith('rc~')) {
    return { movable: false, isLocal: false, reason: 'remote', currentProjectId: metaProjectId, workspaceUris: [] };
  }
  if (summary.trajectoryType === 22 || summary.trajectoryType === 23) {
    return { movable: false, isLocal: false, reason: 'internal', currentProjectId: metaProjectId || 'outside-of-project', workspaceUris: [] };
  }
  if (summary.parentConversationId || summary.annotations?.coordinator) {
    return { movable: false, isLocal: false, reason: 'subagent', currentProjectId: metaProjectId || 'outside-of-project', workspaceUris: [] };
  }
  const currentProjectId = metaProjectId || String(summary.annotations?.projectId || '').trim() || 'outside-of-project';
  const rawUris = Array.isArray(summary.trajectoryMetadata?.workspaceUris) && summary.trajectoryMetadata.workspaceUris.length
    ? summary.trajectoryMetadata.workspaceUris
    : (Array.isArray(summary.workspaces) ? summary.workspaces.map((w) => w?.workspaceFolderAbsoluteUri).filter(Boolean) : []);
  const workspaceUris = rawUris.filter((u) => typeof u === 'string' && u.trim());
  const isRunning = !summary.killed && (Boolean(summary.notFullyIdle) || summary.status === 2);
  if (isRunning) {
    return { movable: false, isLocal: true, reason: 'running', currentProjectId, workspaceUris };
  }
  return { movable: true, isLocal: true, reason: '', currentProjectId, workspaceUris };
}

export function listLocalTargetProjects(storeState, currentProjectId = 'outside-of-project', lang = 'vi') {
  const projects = Array.isArray(storeState?.sidebarProjects?.projects) ? storeState.sidebarProjects.projects : [];
  const cur = String(currentProjectId || 'outside-of-project').trim() || 'outside-of-project';
  const out = [];
  const seen = new Set();
  for (const p of projects) {
    if (!p || !p.id || p.id === 'outside-of-project' || seen.has(p.id)) continue;
    const uris = Array.isArray(p.folderUris) ? p.folderUris.filter((u) => typeof u === 'string' && u.trim()) : [];
    if (!uris.length || !uris.every((u) => /^file:\/\//i.test(u))) continue;
    seen.add(p.id);
    out.push({
      id: p.id,
      name: String(p.name || p.id).trim(),
      folderUris: uris,
      displayPath: uriToDisplayPath(uris[0]),
      isCurrent: p.id === cur,
      isStandalone: false,
    });
  }
  if (cur !== 'outside-of-project') {
    out.push({
      id: 'outside-of-project',
      name: tr(lang, 'Ngoài dự án (Độc lập)', 'Outside of Project (Standalone)'),
      folderUris: [],
      displayPath: '',
      isCurrent: false,
      isStandalone: true,
    });
  }
  return out;
}

export function buildAnnotations(fields, schema) {
  const annSchema = schema?.YF?.ConversationAnnotationsSchema;
  if (annSchema && typeof schema?.Wb === 'function') {
    return schema.Wb(annSchema, fields);
  }
  return { ...fields };
}

export async function moveConversationInPlace({
  service = null,
  rpc,
  cascadeId,
  targetProjectId,
  previousProjectId = '',
  schema = null,
  settleMs = 150,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
} = {}) {
  if (!cascadeId || !targetProjectId) throw new Error('INVALID_MOVE_PARAMS');
  const callRpc = (m, p, o) => (typeof rpc === 'function' ? rpc(m, p, o) : rpc.call(m, p, o));

  // Step 0: Preflight validation before mutating any live annotation state.
  await callRpc('conversations.move', { cascadeId, targetProjectId, dryRun: true }, { timeoutMs: 15000 });

  // Step 1: Notify Language Server first (for real target projects only) so the sidebar updates
  // projectId immediately and flushes its annotation before we patch disk files.
  let annotatedLive = false;
  if (targetProjectId !== 'outside-of-project' && typeof service?.updateConversationAnnotations === 'function') {
    try {
      await service.updateConversationAnnotations([cascadeId], buildAnnotations({ projectId: targetProjectId }, schema), true);
      annotatedLive = true;
    } catch { /* non-fatal: sidecar disk patch still runs */ }
  }
  if (annotatedLive && settleMs > 0) {
    await sleep(settleMs);
  }

  // Step 2: Atomically patch conversations/<id>.db, conversation_summaries.db, and summary cache on disk.
  try {
    const res = await callRpc('conversations.move', { cascadeId, targetProjectId }, { timeoutMs: 15000 });
    return { ...res, annotatedLive };
  } catch (err) {
    if (
      annotatedLive
      && previousProjectId
      && previousProjectId !== 'outside-of-project'
      && typeof service?.updateConversationAnnotations === 'function'
    ) {
      try {
        await service.updateConversationAnnotations([cascadeId], buildAnnotations({ projectId: previousProjectId }, schema), true);
      } catch { /* best-effort rollback */ }
    }
    throw err;
  }
}

function titleFromStore(store, id) {
  try {
    const s = store?.getState?.()?.trajectorySummaries?.summaries?.[id];
    const t = s?.annotations?.title || s?.summary;
    return typeof t === 'string' && t.trim() ? t.trim() : null;
  } catch { return null; }
}

function titleFromRow(row) {
  const a = row?.querySelector?.('a');
  const t = a?.getAttribute?.('aria-label');
  return t ? String(t).trim() : null;
}

export const moveConversationFeature = {
  id: 'move-conversation',
  settingKey: 'moveConversation',
  extraSettingKeys: ['language'],
  requires: ['service', 'store'],
  mount(ctx) {
    const lang = getLang(ctx.settings);
    const removeStyle = injectStyle('move-conversation', CSS);
    let lastRow = null;
    let lastAt = 0;
    let modal = null;
    let toast = null;
    let toastTimer = null;

    function showToast(text) {
      if (toast) toast.remove();
      clearTimeout(toastTimer);
      toast = el('div', {
        class: POPOVER_CLASS,
        [TOAST_MARK]: '',
        style: 'position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:8px 12px;max-width:380px;',
      }, text);
      document.body?.append(toast);
      const mine = toast;
      toastTimer = setTimeout(() => { mine.remove(); if (toast === mine) toast = null; }, TOAST_MS);
    }

    function closeMenu() {
      try {
        const Ev = globalThis.KeyboardEvent;
        if (typeof Ev === 'function') {
          document.dispatchEvent(new Ev('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
        }
      } catch { /* ignore */ }
    }

    function closeModal() {
      if (modal) {
        modal.remove();
        modal = null;
      }
    }

    function onDocKey(ev) {
      if (ev.key === 'Escape' && modal) {
        ev.preventDefault?.();
        ev.stopPropagation?.();
        closeModal();
      }
    }

    function setDisabled(node, flag) {
      if (!node) return;
      node.disabled = Boolean(flag);
      if (flag) node.setAttribute('disabled', '');
      else node.removeAttribute?.('disabled');
    }

    function openMoveModal({ cascadeId, title, currentProjectId }) {
      closeModal();
      if (!document.body) return;
      const st = ctx.caps?.store?.getState?.() ?? {};
      const projects = listLocalTargetProjects(st, currentProjectId, lang);
      const curProjObj = (st?.sidebarProjects?.projects || []).find((p) => p?.id === currentProjectId);
      const fromProjectName = curProjObj?.name || tr(lang, 'Ngoài dự án', 'Outside of Project');

      let query = '';
      let selectedId = projects.find((p) => !p.isCurrent)?.id || '';
      let selectedProj = null;
      let busy = false;
      let errMsg = '';

      const backdrop = el('div', {
        [MODAL_MARK]: '',
        role: 'dialog',
        'aria-modal': 'true',
        onclick: (ev) => { if (ev.target === backdrop && !busy) closeModal(); },
      });
      const card = el('div', {
        class: 'agy-move-card agy-overlay surface-glass bg-card text-foreground rounded-2xl border border-border shadow-md p-4 gap-3',
      });
      backdrop.append(card);
      modal = backdrop;
      document.body.append(backdrop);

      const closeBtn = el('button', {
        type: 'button',
        class: 'agy-button inline-flex items-center justify-center rounded-md h-7 w-7 text-muted-foreground hover:text-foreground hover:bg-secondary cursor-pointer border-none bg-transparent shrink-0',
        'aria-label': tr(lang, 'Đóng', 'Close'),
        onclick: () => { if (!busy) closeModal(); },
      }, iconSvg(CLOSE_PATH, 16, 'shrink-0'));

      const header = el('div', { class: 'flex items-start justify-between gap-2' },
        el('div', { class: 'flex flex-col gap-0.5 min-w-0' },
          el('div', { class: 'text-base font-medium text-foreground' }, tr(lang, 'Chuyển hội thoại sang dự án khác', 'Move conversation to project')),
          el('div', { class: 'text-sm text-muted-foreground truncate' }, `${title} · ${fromProjectName}`)),
        closeBtn);

      const desc = el('div', { class: 'text-xs text-muted-foreground leading-snug px-0.5' }, tr(
        lang,
        'Chuyển nguyên trạng toàn bộ lịch sử chat và thư mục làm việc (workspace) sang dự án local mới — không gửi thêm tin nhắn, không tốn quota.',
        'Moves the original conversation and its workspace folder intact to the selected local project — no new prompt sent, zero quota used.',
      ));

      let searchInput = null;
      const searchWrap = projects.length > 5
        ? (() => {
            searchInput = el('input', {
              type: 'text',
              value: query,
              placeholder: tr(lang, 'Tìm dự án local…', 'Search local projects…'),
              class: 'w-full h-full pl-2 pr-3 bg-transparent outline-none no-focus-ring text-sm text-foreground placeholder:text-muted-foreground',
              'data-agy-lite-move-search': '',
              oninput: (ev) => { query = ev.target?.value ?? ''; renderDynamic(); },
            });
            return el('div', { class: 'agy-field focus-within-ring relative flex items-center h-8 rounded-full bg-muted border border-border' },
              iconSvg(SEARCH_PATH, 15, 'text-muted-foreground shrink-0 ml-2.5'),
              searchInput);
          })()
        : null;

      const listBox = el('div', { class: 'agy-move-list', 'data-native-scrollbar': '' });
      const errEl = el('div', { class: 'text-sm px-1', style: 'color:var(--destructive,#e5534b);display:none' });

      const cancelBtn = el('button', {
        type: 'button',
        class: BTN_CLS,
        'data-agy-lite-move-cancel': '',
        onclick: () => { if (!busy) closeModal(); },
      }, tr(lang, 'Hủy', 'Cancel'));

      const confirmBtn = el('button', {
        type: 'button',
        class: BTN_PRIMARY_CLS,
        'data-agy-lite-move-confirm': '',
        onclick: async () => {
          const target = selectedProj;
          if (!target || busy) return;
          busy = true;
          errMsg = '';
          renderDynamic();
          const schema = ctx.caps?.cascadeSchema || ctx.caps?.lexical || null;
          try {
            await moveConversationInPlace({
              service: ctx.caps.service,
              rpc: ctx.rpc,
              cascadeId,
              targetProjectId: target.id,
              previousProjectId: currentProjectId,
              schema,
            });
            closeModal();
            showToast(tr(
              lang,
              `Đã chuyển nguyên trạng sang "${target.name}". Nếu hội thoại này đang mở sẵn, hãy mở lại Antigravity để agent nhận thư mục làm việc mới.`,
              `Moved intact to "${target.name}". If this chat was already open, reopen Antigravity to refresh its working directory.`,
            ));
          } catch (e) {
            busy = false;
            errMsg = `${tr(lang, 'Không chuyển được', 'Move failed')}: ${e?.message ?? e}`;
            renderDynamic();
          }
        },
      }, tr(lang, 'Chuyển', 'Move'));

      const footer = el('div', { class: 'flex items-center justify-end gap-2 pt-1 border-t border-border' },
        cancelBtn,
        confirmBtn);

      card.append(
        header,
        desc,
        ...(searchWrap ? [searchWrap] : []),
        listBox,
        errEl,
        footer,
      );

      function renderDynamic() {
        listBox.textContent = '';
        const q = query.trim().toLowerCase();
        const filtered = projects.filter((p) => !q || p.name.toLowerCase().includes(q) || p.displayPath.toLowerCase().includes(q));
        if (!filtered.some((p) => p.id === selectedId && !p.isCurrent)) {
          selectedId = filtered.find((p) => !p.isCurrent)?.id || '';
        }
        selectedProj = filtered.find((p) => p.id === selectedId && !p.isCurrent) || null;

        if (!filtered.length) {
          listBox.append(el('div', { class: 'px-2 py-4 text-sm text-muted-foreground text-center' },
            projects.length
              ? tr(lang, 'Không tìm thấy dự án phù hợp.', 'No matching local projects.')
              : tr(lang, 'Chưa có dự án local nào khác để chuyển.', 'No other local projects available.')));
        } else {
          for (const p of filtered) {
            const isSel = selectedId === p.id && !p.isCurrent;
            listBox.append(el('button', {
              type: 'button',
              class: 'agy-move-row',
              disabled: p.isCurrent || busy,
              'data-agy-lite-move-target': p.id,
              'data-selected': isSel ? 'true' : 'false',
              onclick: () => { selectedId = p.id; errMsg = ''; renderDynamic(); },
            },
            el('span', { class: 'flex items-center gap-2 min-w-0' },
              iconSvg(FOLDER_PATH, 16, 'text-muted-foreground shrink-0'),
              el('span', { class: 'flex flex-col min-w-0' },
                el('span', { class: 'text-sm font-medium text-foreground truncate' }, p.name),
                p.displayPath ? el('span', { class: 'text-xs text-muted-foreground truncate' }, p.displayPath) : null)),
            p.isCurrent
              ? el('span', { class: 'text-xs px-1.5 py-0.5 rounded-full bg-secondary text-muted-foreground shrink-0' }, tr(lang, 'Hiện tại', 'Current'))
              : isSel ? iconSvg(CHECK_PATH, 16, 'text-foreground shrink-0') : null));
          }
        }

        errEl.textContent = errMsg;
        errEl.style.display = errMsg ? '' : 'none';
        setDisabled(closeBtn, busy);
        setDisabled(searchInput, busy);
        setDisabled(cancelBtn, busy);
        setDisabled(confirmBtn, busy || !selectedProj);
        confirmBtn.textContent = busy ? tr(lang, 'Đang chuyển…', 'Moving…') : tr(lang, 'Chuyển', 'Move');
      }

      renderDynamic();
    }

    function onPointer(ev) {
      const row = ev.target?.closest?.(ROW_SEL);
      if (!row) return;
      if (row.getAttribute('data-cascade-id')) {
        lastRow = row;
        lastAt = Date.now();
      }
    }

    function inject(menu) {
      if (!menu.querySelector(RENAME_SEL) || menu.querySelector(`[${MENU_MARK}]`)) return;
      const rowEl = rowForMenu(menu, { row: lastRow, at: lastAt });
      const id = rowEl?.getAttribute?.('data-cascade-id');
      if (!id) return;
      const summary = ctx.caps?.store?.getState?.()?.trajectorySummaries?.summaries?.[id];
      const check = isLocalMovableConversation(summary);
      if (!check.isLocal) return; // strictly local conversations only

      const title = titleFromStore(ctx.caps?.store, id) ?? titleFromRow(rowEl) ?? id;
      const item = el('div', {
        role: 'menuitem',
        class: ITEM_CLASS,
        tabindex: '-1',
        [MENU_MARK]: '',
        onmouseenter: () => item.setAttribute('data-highlighted', ''),
        onmouseleave: () => item.removeAttribute?.('data-highlighted'),
        onclick: (e) => {
          e.preventDefault?.();
          e.stopPropagation?.();
          closeMenu();
          if (!check.movable && check.reason === 'running') {
            showToast(tr(lang, 'Hãy đợi hội thoại chạy xong trước khi chuyển dự án.', 'Wait for the conversation to finish running before moving.'));
            return;
          }
          openMoveModal({ cascadeId: id, title, currentProjectId: check.currentProjectId });
        },
      },
      iconSvg(MOVE_PATH, 16),
      el('span', { class: 'truncate' }, tr(lang, 'Chuyển sang dự án…', 'Move to project…')));

      const anchor = menu.querySelector(BRANCH_SEL) || menu.querySelector(EXPORT_SEL) || menu.querySelector(SPLIT_SEL);
      if (anchor?.parentNode) {
        anchor.parentNode.insertBefore(item, anchor.nextSibling);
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
    document.addEventListener('keydown', onDocKey, true);

    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('contextmenu', onPointer, true);
      document.removeEventListener('keydown', onDocKey, true);
      unsubMenus();
      clearTimeout(toastTimer);
      toast?.remove();
      toast = null;
      closeModal();
      document.querySelectorAll(`[${MENU_MARK}]`).forEach((n) => n.remove());
      removeStyle();
    };
  },
};

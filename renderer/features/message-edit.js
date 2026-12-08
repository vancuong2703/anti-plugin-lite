// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/native-client.js (beginEdit, submitEdit) & lib/native-ui.js (MessageEdit)
import { el, svgEl, injectStyle } from '../core/dom.js';
import { providerValues } from '../core/bindings.js';
import { currentConversationId } from '../core/conversation.js';

const USER_STEP_SEL = '[data-testid="user-input-step"]';
const USER_ACTIONS_SEL = '[data-testid="user-message-actions"]';
const INPUT_BOX_SEL = '[data-testid="agent-input-box"]';
const SEND_BTN_SEL = '[data-testid="send-button"],button[aria-label="Send message"],button[data-agy-original-aria-label="Send message"],button[aria-label="Gửi tin nhắn"]';
const POPUP_SEL = '[role="listbox"],[role="menu"],[data-select-popup],[data-agy-lite-select-popup],[data-agy-lite-popover]';

const BTN_MARK = 'data-agy-lite-edit-btn';
const HOST_MARK = 'data-agy-lite-edit-host';
const TARGET_MARK = 'data-agy-editing-target';
const SLOT_MARK = 'data-agy-editor-slot';
const TOAST_MARK = 'data-agy-lite-edit-toast';

const EDIT_PATH = 'M200-200h57l391-391-57-57-391 391v57Zm-80 80v-170l528-527q12-11 26.5-17t30.5-6q16 0 31 6t26 18l55 56q12 11 17.5 26t5.5 30q0 16-5.5 30.5T817-647L290-120H120Zm640-584-56-56 56 56Zm-141 85-28-29 57 57-29-28Z';
const EDIT_BTN_CLASS = 'agy-button agy-button-icon-sm inline-flex items-center justify-center rounded-md h-6 w-6 text-muted-foreground hover:text-foreground hover:bg-secondary cursor-pointer transition-colors outline-none no-focus-ring';
const POPOVER_CLASS = 'agy-overlay surface-glass bg-card text-foreground rounded-[10px] border border-border shadow-md outline-none no-focus-ring min-w-[160px] scrollbar-none flex flex-col animate-slideIn p-1 gap-px';

const CSS = `[data-testid="user-input-step"][data-agy-editing-target] > :not([data-agy-editor-slot]){display:none!important}`;

function editIcon() {
  return svgEl('svg', {
    width: 15, height: 15, viewBox: '0 -960 960 960', fill: 'currentColor',
    class: 'shrink-0', 'aria-hidden': 'true',
  }, svgEl('path', { d: EDIT_PATH }));
}

export function replaceText(items, text) {
  const list = Array.isArray(items) ? items : [];
  let replaced = false;
  const out = [];
  for (const item of list) {
    if (item?.chunk?.case === 'text') {
      if (!replaced) {
        out.push({ ...item, chunk: { ...item.chunk, value: text } });
        replaced = true;
      }
      continue;
    }
    out.push(item);
  }
  if (!replaced) out.unshift({ chunk: { case: 'text', value: text } });
  return out;
}

function collectNodeText(node) {
  if (!node || typeof node !== 'object') return '';
  if (typeof node.text === 'string') return node.text;
  if (node.type === 'linebreak') return '\n';
  if (Array.isArray(node.children)) return node.children.map(collectNodeText).join('');
  return '';
}

export function extractEditorText(editor, inputBox) {
  try {
    const json = editor?.getEditorState?.()?.toJSON?.();
    const rootChildren = json?.root?.children;
    if (Array.isArray(rootChildren)) {
      return rootChildren.map(collectNodeText).join('\n').trim();
    }
  } catch { /* fall back to DOM */ }
  const ce = inputBox?.querySelector?.('[contenteditable="true"]');
  return String(ce?.innerText ?? ce?.textContent ?? '').trim();
}

export function readUserMessageProps(stepEl) {
  if (!stepEl) return null;
  try {
    const key = Object.keys(stepEl).find((k) => k.startsWith('__reactFiber$'));
    for (let f = key ? stepEl[key] : null, d = 0; f && d < 30; f = f.return, d++) {
      const p = f.memoizedProps;
      if (p?.step?.items && p.metadata && p.cascadeId) return p;
    }
  } catch { /* ignore */ }
  return null;
}

function requiresModEnter(target) {
  try {
    const key = target && Object.keys(target).find((k) => k.startsWith('__reactFiber$'));
    for (let f = key ? target[key] : null, d = 0; f && d < 25; f = f.return, d++) {
      const p = f.memoizedProps;
      if (typeof p?.sendWithModEnter === 'boolean') return p.sendWithModEnter;
      if (typeof p?.sendWithEnter === 'boolean') return !p.sendWithEnter;
    }
  } catch { /* ignore */ }
  return false;
}

async function hydrateMedia(mediaList, stepHandler) {
  const out = [];
  for (const item of Array.isArray(mediaList) ? mediaList : []) {
    if (!item) continue;
    if (item.payload?.case === 'inlineData' && item.payload.value?.length > 0) {
      out.push(item);
      continue;
    }
    if (item.uri && typeof stepHandler?.resolveArtifactUrl === 'function' && typeof fetch === 'function') {
      try {
        const url = await stepHandler.resolveArtifactUrl(item.uri);
        if (url) {
          const res = await fetch(url);
          const bytes = new Uint8Array(await res.arrayBuffer());
          out.push({ ...item, uri: '', payload: { case: 'inlineData', value: bytes } });
          continue;
        }
      } catch { /* keep original item */ }
    }
    out.push(item);
  }
  return out;
}

export const messageEditFeature = {
  id: 'message-edit',
  settingKey: 'messageEdit',
  requires: ['service', 'lexical'],
  mount(ctx) {
    const { HU, IJ, LN, I } = ctx.caps.lexical;
    const removeStyle = injectStyle('message-edit', CSS);
    const editSubmissions = new Set();
    let activeEdit = null;
    let toast = null;
    let toastTimer = null;

    function showToast(text) {
      toast?.remove?.();
      clearTimeout(toastTimer);
      if (!document.body) return;
      toast = el('div', {
        class: POPOVER_CLASS,
        [TOAST_MARK]: '',
        style: 'position:fixed;right:16px;bottom:16px;z-index:2147483647;padding:8px 12px;max-width:360px;',
      }, text);
      document.body.append(toast);
      const mine = toast;
      toastTimer = setTimeout(() => { mine.remove(); if (toast === mine) toast = null; }, 4000);
    }

    function isConversationBusy(cid) {
      if (editSubmissions.has(cid)) return true;
      try {
        const s = ctx.caps?.store?.getState?.()?.trajectorySummaries?.summaries?.[cid];
        if (!s || s.killed) return false;
        return s.status === 2 || s.status === 3 || s.status === 4;
      } catch {
        return false;
      }
    }

    function restoreEditorSnapshot(editor, box, snap) {
      if (!snap) return;
      try {
        if (snap.state && typeof editor?.setEditorState === 'function') editor.setEditorState(snap.state);
        else if (snap.json && typeof editor?.setEditorState === 'function') editor.setEditorState(IJ(editor, snap.json));
      } catch { /* ignore */ }
      try {
        if (snap.media) box?.setMediaAttachments?.(snap.media);
      } catch { /* ignore */ }
    }

    function endInlineEdit(edit, restoreDraft = true) {
      if (!edit) return;
      if (activeEdit === edit) activeEdit = null;
      edit.cleanupListeners?.();
      // The composer's home may be gone (route change re-rendered the chat): never move it into a
      // detached parent, and do not touch an editor that is no longer ours.
      const homeAlive = Boolean(edit.homeParent?.isConnected ?? true);
      if (!homeAlive) restoreDraft = false;
      try {
        if (homeAlive && edit.homeParent && edit.inputBox) {
          if (edit.homeNext && edit.homeNext.parentNode === edit.homeParent) {
            edit.homeParent.insertBefore(edit.inputBox, edit.homeNext);
          } else {
            edit.homeParent.append(edit.inputBox);
          }
        }
      } catch { /* ignore */ }
      edit.inlineHost?.remove?.();
      edit.stepEl?.removeAttribute?.(TARGET_MARK);
      if (restoreDraft) restoreEditorSnapshot(edit.editor, edit.box, edit.saved);
    }

    function cancelEdit() {
      if (activeEdit) endInlineEdit(activeEdit, true);
    }

    const routeNow = () => currentConversationId(globalThis.location?.pathname);

    // Cancel when the conversation changed or the edited step left the DOM (React unmounted it).
    function checkEditAlive() {
      const edit = activeEdit;
      if (!edit) return;
      if (edit.stepEl?.isConnected === false || routeNow() !== edit.routeId) cancelEdit();
    }

    async function submitEdit(edit) {
      if (!edit || editSubmissions.has(edit.cascadeId)) return;
      const text = extractEditorText(edit.editor, edit.inputBox);
      const media = [...(edit.box?.getMediaAttachments?.() ?? edit.media ?? [])];
      if (!text && !media.length) return;
      const items = replaceText(edit.messageItems, text);
      let editJson = null;
      try { editJson = LN(items); } catch { /* ignore */ }
      const editSnap = {
        state: edit.editor?.getEditorState?.() ?? null,
        json: editJson,
        media,
      };

      editSubmissions.add(edit.cascadeId);
      endInlineEdit(edit, true);
      let optimistic = null;
      let reverted = false;
      try {
        optimistic = edit.optCtx?.applyOptimisticRevert?.(edit.cascadeId, edit.stepIndex - 1);
        await edit.chatCtx.stepHandler.revertToIndex(edit.cascadeId, edit.stepIndex - 1, { conversationOnly: true });
        reverted = true;
        await edit.chatCtx.sendMessage({
          type: 1,
          cascadeId: edit.cascadeId,
          items,
          media,
          resend: 'edit',
          commentOverrides: edit.comments,
        });
      } catch (err) {
        if (reverted) {
          restoreEditorSnapshot(edit.editor, edit.box, editSnap);
          showToast(`Đã hoàn tác nhưng gửi lại lỗi (đã giữ bản nháp): ${err?.message ?? err}`);
        } else {
          showToast(`Không sửa được tin nhắn: ${err?.message ?? err}`);
        }
      } finally {
        editSubmissions.delete(edit.cascadeId);
        try { optimistic?.dispose?.(); } catch { /* ignore */ }
      }
    }

    async function beginEdit(stepEl) {
      const msg = readUserMessageProps(stepEl);
      if (!msg) return;
      const stepIndex = HU(msg.metadata);
      if (!Number.isInteger(stepIndex) || stepIndex < 0) return;
      const cascadeId = msg.cascadeId;
      if (isConversationBusy(cascadeId)) {
        showToast('Hội thoại đang chạy, chưa thể sửa tin nhắn.');
        return;
      }

      const providers = providerValues(stepEl);
      const chatCtx = providers.find((v) => v && typeof v.stepHandler?.revertToIndex === 'function');
      const ibCtx = providers.find((v) => v && v.inputBoxRef && typeof v.getLexicalEditor === 'function');
      const optCtx = providers.find((v) => v && typeof v.applyOptimisticRevert === 'function');
      const box = ibCtx?.inputBoxRef?.current ?? chatCtx?.inputBoxRef?.current;
      const editor = box?.lexicalRef?.current ?? ibCtx?.getLexicalEditor?.();
      const inputBox = document.querySelector?.(INPUT_BOX_SEL);
      if (!chatCtx || !editor || !inputBox || !inputBox.parentNode) return;

      const media = await hydrateMedia(msg.step?.media, chatCtx.stepHandler);
      if (isConversationBusy(cascadeId)) return;
      if (activeEdit) cancelEdit();

      const saved = {
        state: editor.getEditorState?.() ?? null,
        json: (() => { try { return JSON.stringify(editor.getEditorState?.()?.toJSON?.()); } catch { return null; } })(),
        media: [...(box?.getMediaAttachments?.() ?? [])],
      };

      const homeParent = inputBox.parentNode;
      const homeNext = inputBox.nextSibling;

      try {
        editor.setEditorState(IJ(editor, LN(msg.step.items || [])));
        box?.setMediaAttachments?.(media);
        chatCtx.restoreReviewComments?.({ cascadeId, comments: msg.step });
      } catch (e) {
        showToast(`Không nạp được nội dung tin nhắn: ${e?.message ?? e}`);
        return;
      }

      const statusEl = el('div', { role: 'status', class: 'text-xs text-muted-foreground' }, '');
      const banner = el('div', { class: 'flex items-center justify-between gap-2 px-2 py-1 rounded-lg bg-secondary text-xs text-muted-foreground' },
        el('span', { class: 'truncate' }, 'Đang sửa tin nhắn (gửi sẽ tạo lại từ lượt này)'),
        el('button', {
          type: 'button',
          'data-agy-lite-edit-cancel': '',
          class: 'text-foreground hover:underline cursor-pointer shrink-0',
          onclick: (e) => { e?.preventDefault?.(); e?.stopPropagation?.(); cancelEdit(); },
        }, 'Hủy'));
      const inlineHost = el('div', {
        [SLOT_MARK]: '',
        [HOST_MARK]: '',
        class: 'w-full flex flex-col gap-1.5',
      }, banner, statusEl);

      stepEl.setAttribute(TARGET_MARK, '');
      if (stepEl.firstChild) stepEl.insertBefore(inlineHost, stepEl.firstChild);
      else stepEl.append(inlineHost);
      inlineHost.append(inputBox);

      const edit = {
        routeId: routeNow(),
        cascadeId,
        stepIndex,
        stepEl,
        inlineHost,
        inputBox,
        homeParent,
        homeNext,
        chatCtx,
        optCtx,
        box,
        editor,
        saved,
        media,
        messageItems: msg.step.items || [],
        comments: {
          artifactComments: msg.step.artifactComments,
          fileDiffComments: msg.step.fileDiffComments,
          fileComments: msg.step.fileComments,
        },
        cleanupListeners: null,
      };

      const hasOpenPopup = () => Boolean(document.querySelector?.(POPUP_SEL));
      const onKeyDown = (ev) => {
        if (ev.key === 'Escape' && !ev.defaultPrevented && !hasOpenPopup()) {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          cancelEdit();
          return;
        }
        if (ev.key !== 'Enter' || ev.isComposing || ev.keyCode === 229 || ev.shiftKey || ev.altKey || hasOpenPopup()) return;
        const inEditor = ev.target?.closest?.('[contenteditable="true"]') || ev.target?.getAttribute?.('contenteditable') === 'true';
        if (!inEditor) return;
        const modReq = requiresModEnter(ev.target);
        const hasMod = Boolean(ev.ctrlKey || ev.metaKey);
        if (hasMod || (!modReq && !hasMod)) {
          ev.preventDefault?.();
          ev.stopPropagation?.();
          submitEdit(edit);
        }
      };
      const onClick = (ev) => {
        const btn = ev.target?.closest?.(SEND_BTN_SEL);
        if (!btn || btn.disabled || btn.getAttribute?.('disabled') != null) return;
        ev.preventDefault?.();
        ev.stopPropagation?.();
        submitEdit(edit);
      };

      inlineHost.addEventListener('keydown', onKeyDown, true);
      inlineHost.addEventListener('click', onClick, true);
      edit.cleanupListeners = () => {
        inlineHost.removeEventListener('keydown', onKeyDown, true);
        inlineHost.removeEventListener('click', onClick, true);
      };
      activeEdit = edit;
    }

    function attachButtons() {
      const steps = document.querySelectorAll?.(USER_STEP_SEL) ?? [];
      for (const stepEl of steps) {
        const actions = stepEl.querySelector?.(USER_ACTIONS_SEL);
        if (!actions || actions.querySelector?.(`[${BTN_MARK}]`)) continue;
        const msg = readUserMessageProps(stepEl);
        if (!msg) continue;
        if (I?.CortexStepStatus?.CLEARED != null && msg.status === I.CortexStepStatus.CLEARED) continue;
        const chatCtx = providerValues(stepEl).find((v) => v && typeof v.stepHandler?.revertToIndex === 'function');
        if (chatCtx?.stepHandler?.isViewOnlyMode?.()) continue;
        const btn = el('button', {
          type: 'button',
          class: EDIT_BTN_CLASS,
          [BTN_MARK]: '',
          'aria-label': 'Sửa tin nhắn',
          title: 'Sửa tin nhắn',
          onclick: (e) => {
            e?.preventDefault?.();
            e?.stopPropagation?.();
            beginEdit(stepEl);
          },
        }, editIcon());
        actions.append(btn);
      }
    }

    const onTick = () => { checkEditAlive(); attachButtons(); };
    const unsubTick = ctx.ticker?.subscribe?.(onTick);
    globalThis.addEventListener?.('popstate', checkEditAlive);
    attachButtons();

    return () => {
      cancelEdit();
      globalThis.removeEventListener?.('popstate', checkEditAlive);
      unsubTick?.();
      clearTimeout(toastTimer);
      toast?.remove?.();
      toast = null;
      document.querySelectorAll?.(`[${BTN_MARK}]`).forEach((n) => n.remove());
      removeStyle();
    };
  },
};

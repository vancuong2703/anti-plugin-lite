// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/native-client.js (fork) & lib/native-ui.js (branchAndNavigate)
import { el, svgEl } from '../core/dom.js';
import { currentConversationId } from '../core/conversation.js';
import { navigateToConversation } from '../core/navigate.js';

const ROW_SEL = '[data-testid="conversation-row-sidebar"]';
const MENU_SEL = '[role="menu"]';
const RENAME_SEL = '[data-testid="conversation-rename-menu-item"]';
const SPLIT_SEL = '[data-testid="conversation-split-submenu"]';
const EXPORT_SEL = '[data-agy-lite-export]';
const SEPARATOR_SEL = '[role="separator"]';
const RESP_SEL = '[data-testid="agent-response"]';
const MENU_MARK = 'data-agy-lite-branch';
const TURN_MARK = 'data-agy-lite-branch-turn';
const TOAST_MARK = 'data-agy-lite-branch-toast';
const ID_RE = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/;

const ITEM_CLASS = 'agy-overlay-item group w-full pr-2 pl-2 [&:has(>svg:first-child)]:pl-1.5 [&:has(>[data-icon]:first-child)]:pl-1.5 [&:has(>.material-symbols-outlined:first-child)]:pl-1.5 text-left text-compact cursor-pointer data-[disabled]:cursor-not-allowed outline-none no-focus-ring transition-colors select-none flex items-center rounded-md pointer-coarse:min-h-11 data-[disabled]:opacity-50 py-1 gap-1.5 focus:bg-secondary focus:text-foreground data-[highlighted]:bg-secondary data-[highlighted]:text-foreground text-secondary-foreground';
const TURN_BTN_CLASS = 'agy-button agy-button-icon-sm inline-flex items-center justify-center rounded-md h-6 w-6 text-muted-foreground hover:text-foreground hover:bg-secondary cursor-pointer transition-colors outline-none no-focus-ring';
const POPOVER_CLASS = 'agy-overlay surface-glass bg-card text-foreground rounded-[10px] border border-border shadow-md outline-none no-focus-ring min-w-[160px] scrollbar-none flex flex-col animate-slideIn p-1 gap-px';
const FORK_PATH = 'M520-160v-246q0-23-9-44t-26-37L360-612v132h-80v-280h280v80H428l115 115q27 27 42 63t15 76v266h-80Zm-240 0v-240h80v240h-80Zm240-440v-200h80v200h-80Z';

const ACTION_LABELS = new Set(['copy', 'sao chép', 'good response', 'phản hồi tốt', 'bad response', 'phản hồi chưa tốt']);

function forkIcon(size = 16) {
  return svgEl('svg', {
    width: size, height: size, viewBox: '0 -960 960 960', fill: 'currentColor',
    class: 'text-secondary-foreground shrink-0', 'aria-hidden': 'true',
  }, svgEl('path', { d: FORK_PATH }));
}

export function nextBranchTitle(sourceTitle, existingTitles = []) {
  const base = String(sourceTitle ?? '').trim().replace(/\s*\(\d+\)$/, '').trim() || 'Hội thoại phân nhánh';
  const taken = new Set(Array.from(existingTitles ?? [], (t) => String(t ?? '').trim()));
  let k = 1;
  while (taken.has(`${base} (${k})`)) k++;
  return `${base} (${k})`;
}

export async function resolveForkPoint(service, conversationId, stepIndex, HU) {
  if (stepIndex === -1 || typeof HU !== 'function' || typeof service?.getCascadeTrajectory !== 'function') {
    return stepIndex;
  }
  const data = await service.getCascadeTrajectory({ cascadeId: conversationId });
  const steps = data?.trajectory?.steps ?? [];
  const next = steps.find((step) => {
    const idx = HU(step?.metadata);
    return Number.isInteger(idx) && idx > stepIndex && step?.step?.case === 'userInput';
  });
  return next ? HU(next.metadata) - 1 : -1;
}

export async function forkWithFallback(service, conversationId, stepIndex = -1, { Wb, YF, I, HU, exact = false } = {}) {
  if (!ID_RE.test(String(conversationId ?? ''))) throw new Error('INVALID_CONVERSATION_ID');
  if (!Number.isInteger(stepIndex) || stepIndex < -1) throw new Error('INVALID_STEP_INDEX');
  const forkAtStepIndex = exact ? stepIndex : await resolveForkPoint(service, conversationId, stepIndex, HU);
  try {
    const res = await service.forkConversation({
      sourceCascadeId: conversationId,
      forkAtStepIndex,
      targetForkWorkspace: 1,
    });
    return {
      conversationId: res?.newCascadeId,
      projectId: res?.newProjectId || '',
      forkedAtStepIndex: res?.forkedAtStepIndex ?? forkAtStepIndex,
      promotedViaSideQuestion: false,
    };
  } catch (err) {
    const msg = String(err?.message || err || '');
    if (!/invoked subagents/i.test(msg) || typeof service.startCascade !== 'function') throw err;
    const sqId = globalThis.crypto?.randomUUID?.() ?? `sq-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
    const schema = YF?.BaseTrajectoryIdentifierSchema || I?.BaseTrajectoryIdentifierSchema;
    const baseTrajectoryIdentifier = schema && typeof Wb === 'function'
      ? Wb(schema, { identifier: { case: 'cascadeId', value: conversationId } })
      : { identifier: { case: 'cascadeId', value: conversationId } };
    let started = false;
    try {
      await service.startCascade({
        cascadeId: sqId,
        trajectoryType: 22,
        source: 1,
        baseTrajectoryIdentifier,
      });
      started = true;
      const res = await service.forkConversation({
        sourceCascadeId: sqId,
        forkAtStepIndex,
        targetForkWorkspace: 1,
      });
      return {
        conversationId: res?.newCascadeId,
        projectId: res?.newProjectId || '',
        forkedAtStepIndex: res?.forkedAtStepIndex ?? forkAtStepIndex,
        promotedViaSideQuestion: true,
      };
    } finally {
      if (started && typeof service.deleteCascadeTrajectory === 'function') {
        try { await service.deleteCascadeTrajectory(sqId); } catch { /* ignore cleanup errors */ }
      }
    }
  }
}

export function renameForkedConversation(service, newId, title, { Wb, YF, delayMs = 450, onTimer } = {}) {
  if (!newId || !title || typeof service?.updateConversationAnnotations !== 'function') return Promise.resolve();
  const apply = () => {
    const schema = YF?.ConversationAnnotationsSchema;
    const annotations = schema && typeof Wb === 'function' ? Wb(schema, { title }) : { title };
    return Promise.resolve(service.updateConversationAnnotations([newId], annotations, true)).catch(() => {});
  };
  const first = apply();
  if (delayMs > 0) {
    const t = setTimeout(() => { apply(); }, delayMs);
    onTimer?.(t);
  }
  return first;
}

function readStepIndexFromFiber(elNode, HU) {
  if (!elNode || typeof HU !== 'function') return -1;
  try {
    const key = Object.keys(elNode).find((k) => k.startsWith('__reactFiber$'));
    for (let f = key ? elNode[key] : null, d = 0; f && d < 20; f = f.return, d++) {
      const p = f.memoizedProps;
      if (p?.metadata) {
        const idx = HU(p.metadata);
        if (Number.isInteger(idx) && idx >= 0) return idx;
      }
      if (p?.step?.metadata) {
        const idx = HU(p.step.metadata);
        if (Number.isInteger(idx) && idx >= 0) return idx;
      }
      if (Number.isInteger(p?.turn?.stepIndexEnd) && p.turn.stepIndexEnd >= 0) return p.turn.stepIndexEnd;
    }
  } catch { /* ignore */ }
  return -1;
}

function findResponseActionRow(respEl) {
  let scope = respEl?.parentElement;
  for (let i = 0; i < 3 && scope; i++) {
    const btns = [...(scope.querySelectorAll?.('button') ?? [])];
    const match = btns.find((b) => {
      if (b.closest?.('[data-testid="user-input-step"], [data-markdown-root], .surface-composer-card')) return false;
      const a1 = String(b.getAttribute?.('aria-label') ?? '').trim().toLowerCase();
      const a2 = String(b.getAttribute?.('data-agy-original-aria-label') ?? '').trim().toLowerCase();
      return ACTION_LABELS.has(a1) || ACTION_LABELS.has(a2);
    });
    if (match?.parentElement) return match.parentElement;
    scope = scope.parentElement;
  }
  return null;
}

export const branchingFeature = {
  id: 'branching',
  settingKey: 'branching',
  requires: ['service'],
  mount(ctx) {
    const service = ctx.caps.service;
    let lastId = null;
    let lastRow = null;
    let toast = null;
    let toastTimer = null;
    const timers = new Set();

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

    function collectTitles() {
      const titles = [];
      try {
        const summaries = ctx.caps?.store?.getState?.()?.trajectorySummaries?.summaries ?? {};
        for (const s of Object.values(summaries)) {
          const t = s?.annotations?.title || s?.summary;
          if (t) titles.push(t);
        }
      } catch { /* ignore */ }
      return titles;
    }

    function sourceTitleFor(id, rowEl) {
      try {
        const s = ctx.caps?.store?.getState?.()?.trajectorySummaries?.summaries?.[id];
        const t = s?.annotations?.title || s?.summary;
        if (t) return t;
      } catch { /* ignore */ }
      const a = rowEl?.querySelector?.('a');
      return a?.getAttribute?.('aria-label') || '';
    }

    function closeMenu() {
      try {
        const Ev = globalThis.KeyboardEvent;
        if (typeof Ev === 'function') {
          document.dispatchEvent(new Ev('keydown', { key: 'Escape', code: 'Escape', keyCode: 27, bubbles: true, cancelable: true }));
        }
      } catch { /* ignore */ }
    }

    async function branchAndNavigate(id, stepIndex = -1, rowEl = null) {
      if (!id) return;
      const schema = ctx.caps?.cascadeSchema ?? ctx.caps?.lexical ?? {};
      const HU = ctx.caps?.lexical?.HU ?? null;
      const title = nextBranchTitle(sourceTitleFor(id, rowEl), collectTitles());
      try {
        const res = await forkWithFallback(service, id, stepIndex, { Wb: schema.Wb, YF: schema.YF, I: schema.I, HU });
        if (!res?.conversationId) throw new Error('Không nhận được mã hội thoại mới');
        renameForkedConversation(service, res.conversationId, title, {
          Wb: schema.Wb,
          YF: schema.YF,
          onTimer: (t) => timers.add(t),
        });
        await navigateToConversation(ctx.caps?.router ?? null, res.conversationId);
      } catch (e) {
        showToast(`Không phân nhánh được: ${e?.message ?? e}`);
      }
    }

    function onPointer(ev) {
      const row = ev.target?.closest?.(ROW_SEL);
      if (!row) return;
      const id = row.getAttribute?.('data-cascade-id');
      if (id) { lastId = id; lastRow = row; }
    }

    function injectMenu(menu) {
      if (!menu.querySelector?.(RENAME_SEL) || menu.querySelector?.(`[${MENU_MARK}]`)) return;
      const id = lastId;
      if (!id) return;
      const rowRef = lastRow;
      const item = el('div', {
        role: 'menuitem',
        class: ITEM_CLASS,
        tabindex: '-1',
        [MENU_MARK]: '',
        onmouseenter: () => item.setAttribute('data-highlighted', ''),
        onmouseleave: () => item.removeAttribute?.('data-highlighted'),
        onclick: (e) => {
          e?.preventDefault?.();
          e?.stopPropagation?.();
          closeMenu();
          branchAndNavigate(id, -1, rowRef);
        },
      }, forkIcon(16), el('span', { class: 'truncate' }, 'Phân nhánh'));

      const split = menu.querySelector(SPLIT_SEL);
      if (split?.parentNode) { split.parentNode.insertBefore(item, split); return; }
      const exp = menu.querySelector(EXPORT_SEL);
      if (exp?.parentNode) { exp.parentNode.insertBefore(item, exp); return; }
      const seps = menu.querySelectorAll(SEPARATOR_SEL);
      const last = seps[seps.length - 1];
      if (last?.parentNode) last.parentNode.insertBefore(item, last);
      else menu.append(item);
    }

    function scanMenu(node) {
      if (node?.nodeType !== 1) return;
      if (node.matches?.(MENU_SEL)) { injectMenu(node); return; }
      for (const m of node.querySelectorAll?.(MENU_SEL) ?? []) injectMenu(m);
    }

    function attachResponseButtons() {
      const cid = currentConversationId(globalThis.location?.pathname);
      if (!cid) return;
      const HU = ctx.caps?.lexical?.HU ?? null;
      const resps = document.querySelectorAll?.(RESP_SEL) ?? [];
      for (const resp of resps) {
        const row = findResponseActionRow(resp);
        if (!row || row.querySelector?.(`[${TURN_MARK}]`)) continue;
        const btn = el('button', {
          type: 'button',
          class: TURN_BTN_CLASS,
          [TURN_MARK]: '',
          'aria-label': 'Phân nhánh từ lượt này',
          title: 'Phân nhánh từ lượt này',
          onclick: (e) => {
            e?.preventDefault?.();
            e?.stopPropagation?.();
            const stepIdx = readStepIndexFromFiber(resp, HU);
            branchAndNavigate(cid, stepIdx);
          },
        }, forkIcon(14));
        row.append(btn);
      }
    }

    let observer = null;
    if (typeof MutationObserver === 'function' && document.body) {
      observer = new MutationObserver((records) => {
        for (const r of records) for (const n of r.addedNodes ?? []) scanMenu(n);
      });
      observer.observe(document.body, { childList: true, subtree: true });
    }

    document.addEventListener?.('pointerdown', onPointer, true);
    document.addEventListener?.('contextmenu', onPointer, true);
    const unsubTick = ctx.ticker?.subscribe?.(attachResponseButtons);
    attachResponseButtons();

    return () => {
      document.removeEventListener?.('pointerdown', onPointer, true);
      document.removeEventListener?.('contextmenu', onPointer, true);
      observer?.disconnect?.();
      unsubTick?.();
      clearTimeout(toastTimer);
      for (const t of timers) clearTimeout(t);
      timers.clear();
      toast?.remove?.();
      toast = null;
      document.querySelectorAll?.(`[${MENU_MARK}], [${TURN_MARK}]`).forEach((n) => n.remove());
    };
  },
};

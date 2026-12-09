import { el, injectStyle } from '../core/dom.js';
import { getLang, tr } from '../core/i18n.js';
import { pickQuotaBuckets, barModel, quotaGroupsModel, fmtPollInterval, quotaRingColor } from './quota.js';

const TRIGGER = '.surface-composer-card [data-testid="model-selector-trigger"]';
const QUOTA_ITEM_SEL = '[data-agy-lite-item="quota5h"],[data-agy-lite-item="quotaWeek"]';
const POPOVER_CLASS = 'agy-overlay surface-glass bg-card text-foreground rounded-[10px] border border-border shadow-md outline-none no-focus-ring min-w-[240px] max-w-[300px] scrollbar-none flex flex-col animate-slideIn p-2 gap-1.5';
const SVGNS = 'http://www.w3.org/2000/svg';
const DEFAULT_POLL_SECONDS = 30;
const RETRY_TICKS = 5; // 10 s
const DEFAULT_COLOR = '#22c55e';
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const R = 13;
const C = 2 * Math.PI * R;

const safeColor = (v) => (typeof v === 'string' && HEX_RE.test(v) ? v : DEFAULT_COLOR);

export function buildCss({ quota5hColor, quotaWeekColor, contextColor } = {}) {
  const c5h = safeColor(quota5hColor);
  const cWk = safeColor(quotaWeekColor);
  const cCtx = safeColor(contextColor);
  return `
[data-agy-lite-root="composer-bar"]{display:inline-flex;flex:none;align-items:center;gap:10px;margin-inline:8px;font-family:var(--font-sans,var(--agy-lite-font-family,inherit));font-size:var(--text-sm,12px);font-weight:var(--font-weight-medium,500);line-height:var(--text-sm--line-height,1.333);font-variant-numeric:tabular-nums;color:var(--secondary-foreground,var(--foreground,#27272a));white-space:nowrap}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item]{display:inline-flex;align-items:center;gap:5px}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item="quota5h"],[data-agy-lite-root="composer-bar"] [data-agy-lite-item="quotaWeek"],[data-agy-lite-root="composer-bar"] [data-agy-lite-item="context"]{cursor:pointer;transition:color 120ms ease}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item="quota5h"]:hover,[data-agy-lite-root="composer-bar"] [data-agy-lite-item="quotaWeek"]:hover,[data-agy-lite-root="composer-bar"] [data-agy-lite-item="context"]:hover{color:var(--foreground,inherit)}
[data-agy-lite-root="composer-bar"] svg{width:16px;height:16px;flex-shrink:0;transform:rotate(-90deg)}
[data-agy-lite-root="composer-bar"] .agy-lite-track{stroke:var(--muted-foreground,currentColor);opacity:.4}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item="quota5h"] .agy-lite-arc{stroke:${c5h}}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item="quotaWeek"] .agy-lite-arc{stroke:${cWk}}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item="context"] .agy-lite-arc{stroke:${cCtx}}
`;
}

export const CSS = buildCss();

function makeRing() {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('shape-rendering', 'geometricPrecision');
  for (const cls of ['agy-lite-track', 'agy-lite-arc']) {
    const c = document.createElementNS(SVGNS, 'circle');
    c.setAttribute('class', cls);
    c.setAttribute('cx', '16');
    c.setAttribute('cy', '16');
    c.setAttribute('r', String(R));
    c.setAttribute('fill', 'none');
    c.setAttribute('stroke-width', cls === 'agy-lite-arc' ? '4' : '3');
    if (cls === 'agy-lite-arc') {
      c.setAttribute('stroke-dasharray', String(C));
      c.setAttribute('stroke-dashoffset', String(C));
      c.setAttribute('stroke-linecap', 'round');
    }
    svg.append(c);
  }
  return svg;
}

// Walk up from the trigger past non-flex ancestors; return the child of the first
// flex ancestor (so the bar lands in the same row). Never leaves the composer card.
export function flexAnchor(trigger, getDisplay = (n) => getComputedStyle(n).display) {
  let anchor = trigger;
  for (;;) {
    const p = anchor.parentNode;
    if (!p || p.classList?.contains('surface-composer-card')) return trigger;
    const d = getDisplay(p);
    if (d === 'flex' || d === 'inline-flex') return anchor;
    anchor = p;
  }
}

export const composerBarFeature = {
  id: 'composer-bar',
  settingKey: 'composerBar',
  extraSettingKeys: ['language', 'quotaPollSeconds', 'quota5hColor', 'quotaWeekColor', 'contextColor'],
  requires: ['quota'],
  mount(ctx) {
    const service = ctx.caps.quota;
    const lang = getLang(ctx.settings);
    const pollSec = Number(ctx.settings?.quotaPollSeconds) || DEFAULT_POLL_SECONDS;
    const pollTicks = Math.max(1, Math.round(pollSec / 2));
    const c5h = safeColor(ctx.settings?.quota5hColor);
    const cWk = safeColor(ctx.settings?.quotaWeekColor);
    const root = document.createElement('span');
    root.setAttribute('data-agy-lite-root', 'composer-bar');
    const removeStyle = injectStyle('composer-bar', buildCss(ctx.settings));

    let disposed = false;
    let summary = null;
    let modelLabel = null;
    let quota = null;
    let state = null;
    let inflight = false;
    let hasPolledOnce = false;
    let wait = 0; // ticks until the next poll; 0 = poll now
    let kinds = '';
    let pop = null;
    let popAnchor = null;
    const nodes = new Map(); // kind -> {wrap, arc, text, percent, tip, label}

    function rebuild(items) {
      nodes.clear();
      root.textContent = '';
      for (const it of items) {
        const wrap = document.createElement('span');
        wrap.setAttribute('data-agy-lite-item', it.kind);
        const n = { wrap, arc: null, text: document.createElement('span'), percent: undefined, tip: undefined, label: undefined };
        if (it.kind !== 'speed') {
          const ring = makeRing();
          n.arc = ring.lastChild;
          wrap.append(ring);
        }
        wrap.append(n.text);
        root.append(wrap);
        nodes.set(it.kind, n);
      }
    }

    function render() {
      const items = barModel({ quota, state, lang });
      const k = items.map((i) => i.kind).join(',');
      if (k !== kinds) { kinds = k; rebuild(items); }
      for (const it of items) {
        const n = nodes.get(it.kind);
        if (n.label !== it.text) { n.label = it.text; n.text.textContent = it.text; }
        if (n.tip !== it.tooltip) { n.tip = it.tooltip; n.wrap.setAttribute('title', it.tooltip); }
        if (n.arc && n.percent !== it.percent) {
          n.percent = it.percent;
          const frac = Math.min(1, Math.max(0, (it.percent ?? 0) / 100));
          n.arc.setAttribute('stroke-dashoffset', String(C * (1 - frac)));
          if (it.kind === 'quota5h' || it.kind === 'quotaWeek') {
            const base = it.kind === 'quotaWeek' ? cWk : c5h;
            if (n.arc.style) n.arc.style.stroke = quotaRingColor(it.percent, base);
          }
        }
      }
    }

    function positionPopover() {
      const r = popAnchor?.getBoundingClientRect?.();
      if (!pop || !r || !pop.style) return;
      pop.style.position = 'fixed';
      pop.style.zIndex = '2147483000';
      pop.style.left = `${Math.max(8, Math.round(r.left))}px`;
      pop.style.bottom = `${Math.round((globalThis.innerHeight ?? 0) - r.top + 6)}px`;
    }

    function resetLabel(b) {
      if (b.countdown && b.resetClock) return lang === 'en' ? `${b.countdown} left · ${b.resetClock}` : `còn ${b.countdown} · ${b.resetClock}`;
      if (b.countdown) return lang === 'en' ? `${b.countdown} left` : `còn ${b.countdown}`;
      if (b.resetClock) return lang === 'en' ? `resets at ${b.resetClock}` : `reset lúc ${b.resetClock}`;
      return b.percent >= 100 ? tr(lang, 'Đầy', 'Full') : '';
    }

    function renderPopover() {
      if (!pop) return;
      pop.textContent = '';
      const refreshBtn = el('button', {
        type: 'button',
        'data-agy-lite-quota-refresh': '',
        disabled: inflight,
        class: 'text-xs text-muted-foreground hover:text-foreground cursor-pointer disabled:opacity-50',
        onclick: () => { if (!inflight) poll(true); },
      }, inflight ? tr(lang, 'Đang cập nhật…', 'Updating…') : tr(lang, 'Làm mới', 'Refresh'));
      pop.append(el('div', { class: 'flex items-center justify-between gap-2 px-1' },
        el('span', { class: 'text-sm font-medium' }, tr(lang, 'Hạn mức sử dụng', 'Usage quota')),
        refreshBtn));

      const groups = quotaGroupsModel(summary, modelLabel, Date.now(), lang);
      if (!groups.length) {
        pop.append(el('div', { class: 'px-1 py-1 text-sm text-muted-foreground' }, inflight ? tr(lang, 'Đang tải…', 'Loading…') : tr(lang, 'Chưa có dữ liệu hạn mức.', 'No quota data yet.')));
      } else {
        for (const g of groups) {
          const box = el('div', { class: 'border-t border-border pt-1.5 px-1 flex flex-col gap-1.5' },
            el('div', { class: 'flex items-center gap-1.5 min-w-0' },
              el('span', { class: `h-1.5 w-1.5 rounded-full shrink-0 ${g.active ? 'bg-primary' : 'bg-muted-foreground/40'}` }),
              el('span', { class: 'text-sm font-medium truncate' }, g.name)));
          for (const b of g.buckets) {
            const fillColor = quotaRingColor(b.percent, b.window === 'weekly' ? cWk : c5h);
            const info = resetLabel(b);
            box.append(el('div', { class: 'flex flex-col gap-1 tabular-nums' },
              el('div', { class: 'flex items-center justify-between gap-2 text-xs' },
                el('span', { class: 'text-muted-foreground shrink-0' }, b.label),
                el('span', { class: 'flex items-center gap-1.5 min-w-0' },
                  info ? el('span', { class: 'text-muted-foreground truncate' }, info) : null,
                  el('span', { class: 'font-medium text-foreground shrink-0' }, `${b.percent}%`))),
              el('div', { class: 'h-1.5 w-full overflow-hidden rounded-full bg-muted' },
                el('div', { class: 'h-full rounded-full', style: `width:${b.percent}%;background:${fillColor}` }))));
          }
          pop.append(box);
        }
      }
      const curEmail = ctx.caps?.store?.getState?.()?.userStatus?.email || '';
      pop.append(el('div', { class: 'border-t border-border pt-1 px-1 flex items-center justify-between gap-2 text-xs text-muted-foreground' },
        el('span', { class: 'truncate' }, curEmail || tr(lang, `Tự động cập nhật mỗi ${fmtPollInterval(pollSec, lang)}`, `Auto-refresh every ${fmtPollInterval(pollSec, lang)}`)),
        el('button', {
          type: 'button',
          class: 'text-xs text-muted-foreground hover:text-foreground cursor-pointer shrink-0',
          onclick: () => {
            closePopover();
            try {
              const Ev = globalThis.CustomEvent;
              if (typeof Ev === 'function') document.dispatchEvent(new Ev('agy-lite:open-panel', { detail: { page: 'accounts' } }));
            } catch { /* ignore */ }
          },
        }, tr(lang, 'Tài khoản…', 'Accounts…'))));
      if (curEmail) {
        pop.append(el('div', { class: 'px-1 text-[11px] text-muted-foreground' }, tr(lang, `Tự động cập nhật mỗi ${fmtPollInterval(pollSec, lang)}`, `Auto-refresh every ${fmtPollInterval(pollSec, lang)}`)));
      }
      positionPopover();
    }

    function closePopover() {
      pop?.remove?.();
      pop = null;
      popAnchor = null;
    }

    function openPopover(target) {
      closePopover();
      if (!document.body) return;
      pop = el('div', { class: POPOVER_CLASS, 'data-agy-lite-popover': 'quota' });
      popAnchor = target;
      document.body.append(pop);
      renderPopover();
    }

    function onDocClick(ev) {
      const t = ev.target;
      const item = t?.closest?.(QUOTA_ITEM_SEL) ?? null;
      if (item) {
        if (pop && popAnchor === item) closePopover();
        else openPopover(item);
      } else if (pop && !(pop.contains?.(t))) {
        closePopover();
      }
    }

    function onDocKey(ev) {
      if (ev.key === 'Escape' && pop) closePopover();
    }

    function recomputeQuota() {
      quota = summary ? pickQuotaBuckets(summary, modelLabel) : null;
    }

    const anchors = new WeakMap(); // trigger -> anchor

    function attach(trigger) {
      let anchor = anchors.get(trigger);
      if (!anchor || !anchor.isConnected || !anchor.parentNode) {
        anchor = flexAnchor(trigger);
        anchors.set(trigger, anchor);
      }
      const parent = anchor.parentNode;
      if (parent && (root.parentNode !== parent || root.previousSibling !== anchor)) {
        parent.insertBefore(root, anchor.nextSibling);
      }
    }

    function poll(forceRefresh = false) {
      inflight = true;
      hasPolledOnce = true;
      renderPopover();
      let p;
      try { p = Promise.resolve(service.retrieveUserQuotaSummary({ forceRefresh: Boolean(forceRefresh) })); } catch (e) { p = Promise.reject(e); }
      p.then((s) => {
        if (disposed) return;
        summary = s;
        wait = pollTicks;
        recomputeQuota();
        render();
        try {
          const Ev = globalThis.CustomEvent;
          if (typeof Ev === 'function') document.dispatchEvent(new Ev('agy-lite:quota-updated', { detail: { summary: s } }));
        } catch { /* ignore */ }
      }, () => {
        if (!disposed) wait = RETRY_TICKS;
      }).finally(() => {
        inflight = false;
        if (!disposed) renderPopover();
      });
    }

    function onTick() {
      if (disposed) return;
      const trigger = document.querySelector(TRIGGER);
      if (trigger) {
        const label = (trigger.textContent ?? '').trim();
        if (label !== modelLabel) {
          modelLabel = label;
          if (summary) { recomputeQuota(); render(); renderPopover(); }
        }
        attach(trigger);
      } else if (root.isConnected) {
        root.remove();
        closePopover();
      }
      if (!inflight) {
        if (wait > 0) wait--;
        if (wait <= 0 && trigger) poll(hasPolledOnce);
      }
    }

    document.addEventListener?.('click', onDocClick, true);
    document.addEventListener?.('keydown', onDocKey, true);

    const unsubSession = ctx.session.subscribe((s) => {
      state = s ?? null;
      render();
    });
    const unsubTick = ctx.ticker.subscribe(onTick);
    onTick();

    return () => {
      disposed = true;
      document.removeEventListener?.('click', onDocClick, true);
      document.removeEventListener?.('keydown', onDocKey, true);
      closePopover();
      unsubTick?.();
      unsubSession?.();
      root.remove();
      removeStyle();
    };
  },
};

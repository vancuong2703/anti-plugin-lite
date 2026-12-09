import { el, svgEl, injectStyle } from '../core/dom.js';
import { getLang, tr } from '../core/i18n.js';
import { pickQuotaBuckets, barModel, quotaGroupsModel, fmtPollInterval, quotaRingColor } from './quota.js';

const TRIGGER = '.surface-composer-card [data-testid="model-selector-trigger"]';
const QUOTA_ITEM_SEL = '[data-agy-lite-item="quota5h"],[data-agy-lite-item="quotaWeek"]';
const POPOVER_CLASS = 'agy-overlay surface-glass bg-card text-foreground rounded-xl border border-border shadow-md outline-none no-focus-ring scrollbar-none flex flex-col animate-slideIn p-1 gap-px select-none';
const SVGNS = 'http://www.w3.org/2000/svg';
const DEFAULT_POLL_SECONDS = 30;
const RETRY_TICKS = 5; // 10 s
const DEFAULT_COLOR = '#22c55e';
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const R = 13;
const C = 2 * Math.PI * R;

const REFRESH_D = 'M480-160q-134 0-227-93t-93-227q0-134 93-227t227-93q69 0 132 28.5T720-690v-110h80v280H520v-80h168q-32-56-87.5-88T480-720q-100 0-170 70t-70 170q0 100 70 170t170 70q77 0 139-44t87-116h84q-28 106-114 173t-196 67Z';
const ACCOUNT_D = 'M234-276q51-39 114-61.5T480-360q69 0 132 22.5T726-276q35-41 54.5-93T800-480q0-133-93.5-226.5T480-800q-133 0-226.5 93.5T160-480q0 59 19.5 111t54.5 93Zm246-164q-59 0-99.5-40.5T340-580q0-59 40.5-99.5T480-720q59 0 99.5 40.5T620-580q0 59-40.5 99.5T480-440Zm0 360q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Z';
const CHEVRON_R_D = 'M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z';

const iconSvg = (d, size, cls = 'shrink-0') => svgEl('svg', {
  width: size,
  height: size,
  viewBox: '0 -960 960 960',
  fill: 'currentColor',
  class: cls,
  'aria-hidden': 'true',
}, svgEl('path', { d }));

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
[data-agy-lite-popover="quota"]{width:280px;max-width:calc(100vw - 16px);font-family:var(--font-sans,var(--agy-lite-font-family,inherit));font-size:var(--text-sm,12px)}
[data-agy-lite-popover="quota"] svg.agy-lite-ring{width:16px;height:16px;flex-shrink:0;transform:rotate(-90deg)}
[data-agy-lite-popover="quota"] .agy-lite-track{stroke:var(--muted-foreground,currentColor);opacity:.4}
[data-agy-lite-popover="quota"] .agy-lite-spin{animation:agy-lite-spin .9s linear infinite}
@keyframes agy-lite-spin{to{transform:rotate(360deg)}}
`;
}

export const CSS = buildCss();

function makeRing() {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', 'agy-lite-ring');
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

function makeQuotaRing(percent, color) {
  const ring = makeRing();
  const frac = Math.min(1, Math.max(0, (percent ?? 0) / 100));
  const arc = ring.lastChild;
  if (arc) {
    arc.setAttribute('stroke-dashoffset', String(C * (1 - frac)));
    arc.setAttribute('stroke', color);
  }
  return ring;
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
      const vw = globalThis.innerWidth ?? 1280;
      pop.style.position = 'fixed';
      pop.style.zIndex = '2147483000';
      pop.style.left = `${Math.max(8, Math.min(Math.round(r.left), Math.max(8, vw - 288)))}px`;
      pop.style.bottom = `${Math.round((globalThis.innerHeight ?? 0) - r.top + 6)}px`;
    }

    function resetLabel(b) {
      if (b.countdown && b.resetClock) return lang === 'en' ? `${b.countdown} left · ${b.resetClock}` : `còn ${b.countdown} · ${b.resetClock}`;
      if (b.countdown) return lang === 'en' ? `${b.countdown} left` : `còn ${b.countdown}`;
      if (b.resetClock) return lang === 'en' ? `resets at ${b.resetClock}` : `reset lúc ${b.resetClock}`;
      return b.percent >= 100 ? tr(lang, 'Đầy', 'Full') : '';
    }

    const sep = () => el('div', { role: 'separator', class: 'h-px bg-border mx-1 my-1' });

    function renderPopover() {
      if (!pop) return;
      pop.textContent = '';
      const refreshBtn = el('button', {
        type: 'button',
        'data-agy-lite-quota-refresh': '',
        disabled: inflight,
        class: 'inline-flex items-center gap-1 h-6 px-2 rounded-full text-xs font-medium text-muted-foreground hover:bg-secondary hover:text-foreground transition-colors cursor-pointer border-none bg-transparent disabled:opacity-50',
        onclick: () => { if (!inflight) poll(true); },
      },
      iconSvg(REFRESH_D, 13, inflight ? 'agy-lite-spin shrink-0' : 'shrink-0'),
      inflight ? tr(lang, 'Đang cập nhật…', 'Updating…') : tr(lang, 'Làm mới', 'Refresh'));

      pop.append(el('div', { class: 'px-2 pt-1.5 pb-1 flex items-center justify-between gap-2' },
        el('span', { class: 'text-sm font-medium text-muted-foreground' }, tr(lang, 'Hạn mức sử dụng', 'Usage quota')),
        refreshBtn));

      const groups = quotaGroupsModel(summary, modelLabel, Date.now(), lang);
      if (!groups.length) {
        pop.append(sep(), el('div', { class: 'px-2 py-3 text-sm text-muted-foreground text-center' },
          inflight ? tr(lang, 'Đang tải…', 'Loading…') : tr(lang, 'Chưa có dữ liệu hạn mức.', 'No quota data yet.')));
      } else {
        for (const g of groups) {
          pop.append(sep());
          const box = el('div', { class: 'flex flex-col gap-0.5 py-0.5' },
            el('div', { class: 'flex items-center justify-between gap-2 px-2 pt-0.5 pb-0.5' },
              el('span', { class: 'text-compact font-medium text-foreground truncate' }, g.name),
              g.active
                ? el('span', { class: 'text-[11px] font-medium leading-none px-1.5 py-0.5 rounded-full bg-secondary text-secondary-foreground shrink-0' }, tr(lang, 'Đang dùng', 'Active'))
                : null));
          for (const b of g.buckets) {
            const fillColor = quotaRingColor(b.percent, b.window === 'weekly' ? cWk : c5h);
            const isLow = b.percent <= 20;
            const hasResetDetail = Boolean(b.countdown || b.resetClock);
            const detail = hasResetDetail ? resetLabel(b) : '';
            const fullTag = !hasResetDetail && b.percent >= 100 ? tr(lang, 'Đầy', 'Full') : '';
            box.append(el('div', {
              class: 'grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-2 py-1 rounded-md text-sm tabular-nums',
              'data-agy-lite-quota-row': `${b.window}`,
            },
            el('span', { class: 'text-secondary-foreground font-medium truncate' }, b.label),
            el('span', { class: 'flex items-center justify-end gap-1.5 shrink-0' },
              fullTag ? el('span', { class: 'text-xs text-muted-foreground' }, fullTag) : null,
              el('span', { class: isLow ? 'font-semibold text-foreground' : 'font-medium text-foreground', style: isLow ? `color:${fillColor}` : null }, `${b.percent}%`),
              makeQuotaRing(b.percent, fillColor)),
            detail ? el('span', { class: 'col-span-2 text-xs text-muted-foreground truncate' }, detail) : null));
          }
          pop.append(box);
        }
      }

      const curEmail = ctx.caps?.store?.getState?.()?.userStatus?.email || '';
      const pollText = tr(lang, `Tự động cập nhật mỗi ${fmtPollInterval(pollSec, lang)}`, `Auto-refresh every ${fmtPollInterval(pollSec, lang)}`);
      pop.append(sep(), el('button', {
        type: 'button',
        'data-agy-lite-quota-accounts': '',
        class: 'agy-overlay-item w-full text-left transition-colors duration-150 select-none rounded-md flex items-center justify-between gap-2 px-2 py-1.5 outline-none no-focus-ring cursor-pointer border-none bg-transparent hover:bg-secondary text-secondary-foreground hover:text-foreground',
        onclick: () => {
          closePopover();
          try {
            const Ev = globalThis.CustomEvent;
            if (typeof Ev === 'function') document.dispatchEvent(new Ev('agy-lite:open-panel', { detail: { page: 'accounts' } }));
          } catch { /* ignore */ }
        },
      },
      el('span', { class: 'flex items-center gap-2 min-w-0' },
        iconSvg(ACCOUNT_D, 16, 'text-muted-foreground shrink-0'),
        el('span', { class: 'flex flex-col min-w-0' },
          el('span', { class: 'text-sm font-medium text-foreground truncate' }, curEmail || tr(lang, 'Tài khoản', 'Accounts')),
          el('span', { class: 'text-xs text-muted-foreground truncate' }, pollText))),
      el('span', { class: 'inline-flex items-center gap-0.5 text-xs font-medium text-muted-foreground shrink-0' },
        curEmail ? el('span', {}, tr(lang, 'Tài khoản', 'Accounts')) : null,
        iconSvg(CHEVRON_R_D, 14, 'shrink-0'))));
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

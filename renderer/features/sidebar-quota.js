import { el, svgEl, injectStyle } from '../core/dom.js';
import { getLang, tr } from '../core/i18n.js';
import { pickQuotaBuckets, sidebarQuotaModel, quotaGroupsModel, extractQuotaGroups, fmtPollInterval, quotaRingColor } from './quota.js';
import { recommendAccountSwitch } from '../../lib/account-recommend.mjs';

const TRIGGER = '.surface-composer-card [data-testid="model-selector-trigger"]';
const SETTINGS_BTN = '[data-testid="settings-button"]';
const ENTRY_SEL = '[data-agy-lite-entry]';
const SIDEBAR_SEL = '[role="navigation"][aria-label="Sidebar"]';
const QUOTA_ITEM_SEL = '[data-agy-lite-item="quota5h"],[data-agy-lite-item="quotaWeek"]';
const POPOVER_CLASS = 'agy-overlay surface-glass bg-card text-foreground rounded-xl border border-border shadow-md outline-none no-focus-ring scrollbar-none flex flex-col animate-slideIn p-1 gap-px select-none';
const SVGNS = 'http://www.w3.org/2000/svg';
const DEFAULT_POLL_SECONDS = 30;
const RETRY_TICKS = 5; // 10 s
const DEFAULT_COLOR = '#22c55e';
const HEX_RE = /^#[0-9a-fA-F]{6}$/;

const SQ_R = 17.5;
const SQ_C = 2 * Math.PI * SQ_R;
const POP_R = 13;
const POP_C = 2 * Math.PI * POP_R;

const REFRESH_D = 'M480-160q-134 0-227-93t-93-227q0-134 93-227t227-93q69 0 132 28.5T720-690v-110h80v280H520v-80h168q-32-56-87.5-88T480-720q-100 0-170 70t-70 170q0 100 70 170t170 70q77 0 139-44t87-116h84q-28 106-114 173t-196 67Z';
const ACCOUNT_D = 'M234-276q51-39 114-61.5T480-360q69 0 132 22.5T726-276q35-41 54.5-93T800-480q0-133-93.5-226.5T480-800q-133 0-226.5 93.5T160-480q0 59 19.5 111t54.5 93Zm246-164q-59 0-99.5-40.5T340-580q0-59 40.5-99.5T480-720q59 0 99.5 40.5T620-580q0 59-40.5 99.5T480-440Zm0 360q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Z';
const CHEVRON_R_D = 'M504-480 320-664l56-56 240 240-240 240-56-56 184-184Z';

const safeColor = (v) => (typeof v === 'string' && HEX_RE.test(v) ? v : DEFAULT_COLOR);

const iconSvg = (d, size, cls = 'shrink-0') => svgEl('svg', {
  width: size,
  height: size,
  viewBox: '0 -960 960 960',
  fill: 'currentColor',
  class: cls,
  'aria-hidden': 'true',
}, svgEl('path', { d }));

export function buildSidebarQuotaCss({ quota5hColor, quotaWeekColor } = {}) {
  const c5h = safeColor(quota5hColor);
  const cWk = safeColor(quotaWeekColor);
  return `
[data-agy-lite-root="sidebar-quota"]{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:0;box-sizing:border-box;padding:4px 0;margin:0 0 4px;border-radius:10px;border:1px solid rgba(128,128,128,.16);border-color:color-mix(in srgb,var(--border,#d4d4d8) 65%,transparent);background:transparent;font-family:var(--font-sans,var(--agy-lite-font-family,inherit));font-variant-numeric:tabular-nums}
[data-agy-lite-root="sidebar-quota"]:empty{display:none}
[data-agy-lite-root="sidebar-quota"] .agy-sq-card{display:flex;align-items:center;gap:7px;min-width:0;box-sizing:border-box;padding:4px 6px 4px 9px;border:0;border-radius:7px;background:transparent;color:var(--foreground,inherit);text-align:left;cursor:pointer;transition:background-color 140ms ease}
[data-agy-lite-root="sidebar-quota"] .agy-sq-card:hover{background:var(--sidebar-muted,rgba(128,128,128,.08))}
[data-agy-lite-root="sidebar-quota"] .agy-sq-ring-wrap{position:relative;width:38px;height:38px;flex-shrink:0;display:inline-flex;align-items:center;justify-content:center}
[data-agy-lite-root="sidebar-quota"] .agy-sq-svg{width:38px;height:38px;transform:rotate(-90deg)}
[data-agy-lite-root="sidebar-quota"] .agy-sq-track{stroke:var(--muted-foreground,currentColor);opacity:.28}
[data-agy-lite-root="sidebar-quota"] [data-agy-lite-item="quota5h"] .agy-sq-arc{stroke:${c5h}}
[data-agy-lite-root="sidebar-quota"] [data-agy-lite-item="quotaWeek"] .agy-sq-arc{stroke:${cWk}}
[data-agy-lite-root="sidebar-quota"] .agy-sq-pct{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:700;line-height:1;color:var(--foreground,inherit);pointer-events:none}
[data-agy-lite-root="sidebar-quota"] .agy-sq-meta{display:flex;flex-direction:column;min-width:0;gap:1px}
[data-agy-lite-root="sidebar-quota"] .agy-sq-label{font-size:11px;font-weight:700;line-height:1.15;letter-spacing:.02em;color:var(--foreground,inherit)}
[data-agy-lite-root="sidebar-quota"] .agy-sq-sub{font-size:10.5px;line-height:1.15;color:var(--muted-foreground,#8a8f98);white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
[data-agy-lite-root="sidebar-quota"] .agy-sq-switch{grid-column:1 / -1;display:flex;align-items:center;justify-content:space-between;gap:6px;margin:2px 6px 0;padding:3px 7px;border-radius:6px;border:1px solid rgba(245,158,11,.35);background:rgba(245,158,11,.10);color:var(--foreground,inherit);font-size:10.5px;line-height:1.25;cursor:pointer;text-align:left;overflow:hidden}
[data-agy-lite-root="sidebar-quota"] .agy-sq-switch:hover{background:rgba(245,158,11,.18)}
[data-agy-lite-root="sidebar-quota"] .agy-sq-switch-text{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0;flex:1}
[data-agy-lite-popover="quota"]{width:280px;max-width:calc(100vw - 16px);font-family:var(--font-sans,var(--agy-lite-font-family,inherit));font-size:var(--text-sm,12px)}
[data-agy-lite-popover="quota"] svg.agy-lite-ring{width:16px;height:16px;flex-shrink:0;transform:rotate(-90deg)}
[data-agy-lite-popover="quota"] .agy-lite-track{stroke:var(--muted-foreground,currentColor);opacity:.4}
[data-agy-lite-popover="quota"] .agy-lite-spin{animation:agy-lite-spin .9s linear infinite}
@keyframes agy-lite-spin{to{transform:rotate(360deg)}}
@media (prefers-reduced-motion: reduce){[data-agy-lite-popover="quota"] .agy-lite-spin{animation:none}}
`;
}

function makeSidebarRing() {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', 'agy-sq-svg');
  svg.setAttribute('viewBox', '0 0 44 44');
  svg.setAttribute('width', '38');
  svg.setAttribute('height', '38');
  svg.setAttribute('shape-rendering', 'geometricPrecision');
  for (const cls of ['agy-sq-track', 'agy-sq-arc']) {
    const c = document.createElementNS(SVGNS, 'circle');
    c.setAttribute('class', cls);
    c.setAttribute('cx', '22');
    c.setAttribute('cy', '22');
    c.setAttribute('r', String(SQ_R));
    c.setAttribute('fill', 'none');
    c.setAttribute('stroke-width', '4');
    if (cls === 'agy-sq-arc') {
      c.setAttribute('stroke-dasharray', String(SQ_C));
      c.setAttribute('stroke-dashoffset', String(SQ_C));
      c.setAttribute('stroke-linecap', 'round');
    }
    svg.append(c);
  }
  return svg;
}

function makePopQuotaRing(percent, color) {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', 'agy-lite-ring');
  svg.setAttribute('viewBox', '0 0 32 32');
  svg.setAttribute('shape-rendering', 'geometricPrecision');
  for (const cls of ['agy-lite-track', 'agy-lite-arc']) {
    const c = document.createElementNS(SVGNS, 'circle');
    c.setAttribute('class', cls);
    c.setAttribute('cx', '16');
    c.setAttribute('cy', '16');
    c.setAttribute('r', String(POP_R));
    c.setAttribute('fill', 'none');
    c.setAttribute('stroke-width', cls === 'agy-lite-arc' ? '4' : '3');
    if (cls === 'agy-lite-arc') {
      const frac = Math.min(1, Math.max(0, (percent ?? 0) / 100));
      c.setAttribute('stroke-dasharray', String(POP_C));
      c.setAttribute('stroke-dashoffset', String(POP_C * (1 - frac)));
      c.setAttribute('stroke-linecap', 'round');
      c.setAttribute('stroke', color);
    }
    svg.append(c);
  }
  return svg;
}

export const sidebarQuotaFeature = {
  id: 'sidebar-quota',
  settingKey: 'sidebarQuota',
  extraSettingKeys: ['language', 'quotaPollSeconds', 'quota5hColor', 'quotaWeekColor', 'accountHistory', 'accountSwitchRecommend'],
  requires: ['quota'],
  mount(ctx) {
    const service = ctx.caps.quota;
    const lang = getLang(ctx.settings);
    const canRecommend = Boolean(ctx.rpc && ctx.settings?.accountHistory !== false && ctx.settings?.accountSwitchRecommend !== false);
    const callRpc = (m, p) => (typeof ctx.rpc === 'function' ? ctx.rpc(m, p) : ctx.rpc?.call?.(m, p));
    const pollSec = Number(ctx.settings?.quotaPollSeconds) || DEFAULT_POLL_SECONDS;
    const pollTicks = Math.max(1, Math.round(pollSec / 2));
    const c5h = safeColor(ctx.settings?.quota5hColor);
    const cWk = safeColor(ctx.settings?.quotaWeekColor);
    const root = document.createElement('div');
    root.setAttribute('data-agy-lite-root', 'sidebar-quota');
    const removeStyle = injectStyle('sidebar-quota', buildSidebarQuotaCss(ctx.settings));

    let disposed = false;
    let accountReqSeq = 0;
    let quotaReqSeq = 0;
    let summary = null;
    let modelLabel = null;
    let quota = null;
    let inflight = false;
    let hasPolledOnce = false;
    let wait = 0;
    let kinds = '';
    let pop = null;
    let popAnchor = null;
    let accSnapshot = null;
    let switchHintBtn = null;
    const nodes = new Map();

    function openAccountsPanel() {
      try {
        const Ev = globalThis.CustomEvent;
        if (typeof Ev === 'function') document.dispatchEvent(new Ev('agy-lite:open-panel', { detail: { page: 'accounts' } }));
      } catch { /* ignore */ }
    }

    function currentRecommendation() {
      if (!canRecommend || !accSnapshot) return null;
      const curEmail = String(ctx.caps?.store?.getState?.()?.userStatus?.email || '').trim().toLowerCase();
      if (summary && curEmail) {
        const liveGroups = extractQuotaGroups(summary);
        if (liveGroups.length) {
          const liveActive = { email: curEmail, status: 'active', groups: liveGroups };
          const hist = (accSnapshot.history || []).filter((a) => a.email !== curEmail);
          return recommendAccountSwitch({ active: liveActive, history: hist }, { preferGroup: modelLabel || '' });
        }
      }
      return accSnapshot.recommendation ?? recommendAccountSwitch(
        { active: accSnapshot.active ?? null, history: accSnapshot.history ?? [] },
        { preferGroup: modelLabel || '' },
      );
    }

    function refreshAccounts() {
      if (!canRecommend || disposed) return;
      const seq = ++accountReqSeq;
      let req;
      try { req = Promise.resolve(callRpc('accounts.list', { preferGroup: modelLabel || '' })); }
      catch { return; }
      req.then((data) => {
        if (disposed || seq !== accountReqSeq || !data || typeof data !== 'object') return;
        accSnapshot = {
          active: data.active ?? null,
          history: Array.isArray(data.history) ? data.history : [],
          recommendation: data.recommendation ?? null,
        };
        render();
        if (pop) renderPopover();
      }, () => { /* ignore */ });
    }

    function rebuild(items) {
      nodes.clear();
      switchHintBtn = null;
      root.textContent = '';
      for (const it of items) {
        const card = document.createElement('button');
        card.setAttribute('type', 'button');
        card.className = 'agy-sq-card';
        card.setAttribute('data-agy-lite-item', it.kind);

        const ringWrap = document.createElement('div');
        ringWrap.className = 'agy-sq-ring-wrap';
        const svg = makeSidebarRing();
        const arc = svg.lastChild;
        const pctEl = document.createElement('span');
        pctEl.className = 'agy-sq-pct';
        ringWrap.append(svg, pctEl);

        const meta = document.createElement('div');
        meta.className = 'agy-sq-meta';
        const labelEl = document.createElement('span');
        labelEl.className = 'agy-sq-label';
        labelEl.textContent = it.label;
        const subEl = document.createElement('span');
        subEl.className = 'agy-sq-sub';
        meta.append(labelEl, subEl);

        card.append(ringWrap, meta);
        root.append(card);
        nodes.set(it.kind, { card, arc, pctEl, subEl, percent: undefined, sub: undefined, tip: undefined });
      }
    }

    function render() {
      const items = sidebarQuotaModel({ quota, lang });
      const k = items.map((i) => i.kind).join(',');
      if (k !== kinds) {
        kinds = k;
        rebuild(items);
      }
      for (const it of items) {
        const n = nodes.get(it.kind);
        if (!n) continue;
        const pctTxt = `${it.percent}%`;
        if (n.pctEl.textContent !== pctTxt) n.pctEl.textContent = pctTxt;
        if (n.sub !== it.subtext) {
          n.sub = it.subtext;
          n.subEl.textContent = it.subtext;
        }
        if (n.tip !== it.tooltip) {
          n.tip = it.tooltip;
          n.card.setAttribute('title', it.tooltip);
        }
        if (n.percent !== it.percent) {
          n.percent = it.percent;
          const frac = Math.min(1, Math.max(0, (it.percent ?? 0) / 100));
          n.arc.setAttribute('stroke-dashoffset', String(SQ_C * (1 - frac)));
        }
        const base = it.kind === 'quotaWeek' ? cWk : c5h;
        if (n.arc.style) n.arc.style.stroke = quotaRingColor(it.percent, base);
      }

      const rec = currentRecommendation();
      if (rec?.shouldSwitch && rec.urgency === 'high' && rec.recommended?.email) {
        const c = rec.recommended;
        const label = `⇄ ${tr(lang, 'Đổi', 'Switch')}: ${c.email} (${c.targetUsable}%)`;
        const tip = tr(
          lang,
          `Tài khoản hiện tại sắp hết quota (${rec.activeUsable}%). Nhấn để sao chép ${c.email} (${c.targetUsable}%) và mở mục Tài khoản.`,
          `Current account quota is low (${rec.activeUsable}%). Click to copy ${c.email} (${c.targetUsable}%) and open Accounts.`,
        );
        if (!switchHintBtn) {
          switchHintBtn = document.createElement('button');
          switchHintBtn.setAttribute('type', 'button');
          switchHintBtn.className = 'agy-sq-switch';
          switchHintBtn.setAttribute('data-agy-lite-switch-hint', c.email);
          const span = document.createElement('span');
          span.className = 'agy-sq-switch-text';
          switchHintBtn.append(span);
          switchHintBtn.onclick = () => {
            const email = switchHintBtn?.getAttribute('data-agy-lite-switch-hint') || '';
            if (email) {
              try { void globalThis.navigator?.clipboard?.writeText?.(email); } catch { /* ignore */ }
            }
            openAccountsPanel();
          };
          root.append(switchHintBtn);
        }
        switchHintBtn.setAttribute('data-agy-lite-switch-hint', c.email);
        switchHintBtn.setAttribute('title', tip);
        if (switchHintBtn.firstChild) switchHintBtn.firstChild.textContent = label;
      } else if (switchHintBtn) {
        switchHintBtn.remove();
        switchHintBtn = null;
      }
    }

    function positionPopover() {
      const r = root.getBoundingClientRect?.() ?? popAnchor?.getBoundingClientRect?.();
      if (!pop || !r || !pop.style) return;
      const vw = globalThis.innerWidth ?? 1280;
      const vh = globalThis.innerHeight ?? 800;
      pop.style.position = 'fixed';
      pop.style.zIndex = '2147483000';
      pop.style.left = `${Math.max(8, Math.min(Math.round(r.left ?? 8), Math.max(8, vw - 288)))}px`;
      pop.style.bottom = `${Math.max(8, Math.round(vh - (r.top ?? vh) + 6))}px`;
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
              makePopQuotaRing(b.percent, fillColor)),
            detail ? el('span', { class: 'col-span-2 text-xs text-muted-foreground truncate' }, detail) : null));
          }
          pop.append(box);
        }
      }

      const rec = currentRecommendation();
      if (rec?.shouldSwitch && rec.recommended) {
        const c = rec.recommended;
        const copyTxt = tr(lang, 'Chép', 'Copy');
        let resetCopy;
        const copyBtn = el('button', {
          type: 'button',
          'data-agy-lite-popover-copy': c.email,
          class: 'inline-flex items-center h-6 px-2 rounded-md text-xs font-medium bg-secondary text-foreground hover:opacity-90 cursor-pointer border-none shrink-0',
          'aria-live': 'polite',
          onclick: async (ev) => {
            ev?.stopPropagation?.();
            if (copyBtn.disabled) return;
            clearTimeout(resetCopy);
            copyBtn.disabled = true;
            copyBtn.textContent = tr(lang, 'Đang chép…', 'Copying…');
            try {
              await globalThis.navigator.clipboard.writeText(c.email);
              copyBtn.textContent = tr(lang, 'Đã chép', 'Copied');
            } catch {
              copyBtn.textContent = tr(lang, 'Lỗi sao chép', 'Copy failed');
            } finally {
              copyBtn.disabled = false;
            }
            resetCopy = setTimeout(() => { copyBtn.textContent = copyTxt; }, 1500);
          },
        }, copyTxt);
        const gainTxt = rec.gainPercent != null ? ` (+${rec.gainPercent}%)` : '';
        pop.append(sep(), el('div', {
          'data-agy-lite-popover-recommend': c.email,
          'data-urgency': rec.urgency,
          class: 'px-2 py-1.5 rounded-md flex items-center justify-between gap-2 cursor-pointer hover:bg-secondary/60',
          onclick: () => { closePopover(); openAccountsPanel(); },
        },
        el('div', { class: 'flex flex-col min-w-0' },
          el('span', { class: 'text-xs font-medium', style: rec.urgency === 'high' ? 'color:#f59e0b;' : 'color:#22c55e;' },
            rec.urgency === 'high'
              ? tr(lang, 'Nên đổi tài khoản', 'Switch recommended')
              : tr(lang, 'Gợi ý tài khoản khác', 'Better quota available')),
          el('span', { class: 'text-sm font-medium text-foreground truncate' }, c.email),
          el('span', { class: 'text-xs text-muted-foreground truncate' }, `${c.targetUsable}%${gainTxt}`)),
        copyBtn));
      }

      const curEmail = ctx.caps?.store?.getState?.()?.userStatus?.email || '';
      const pollText = (!rec?.shouldSwitch && rec?.bestAlternative)
        ? tr(
            lang,
            `Dự phòng: ${rec.bestAlternative.email} (${rec.bestAlternative.targetUsable}%)`,
            `Backup: ${rec.bestAlternative.email} (${rec.bestAlternative.targetUsable}%)`,
          )
        : tr(lang, `Tự động cập nhật mỗi ${fmtPollInterval(pollSec, lang)}`, `Auto-refresh every ${fmtPollInterval(pollSec, lang)}`);
      pop.append(sep(), el('button', {
        type: 'button',
        'data-agy-lite-quota-accounts': '',
        class: 'agy-overlay-item w-full text-left transition-colors duration-150 select-none rounded-md flex items-center justify-between gap-2 px-2 py-1.5 outline-none no-focus-ring cursor-pointer border-none bg-transparent hover:bg-secondary text-secondary-foreground hover:text-foreground',
        onclick: () => {
          closePopover();
          openAccountsPanel();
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
      if (item && root.contains?.(item)) {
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

    function findAnchor() {
      const settingsBtn = document.querySelector(SETTINGS_BTN);
      if (settingsBtn?.parentNode?.parentNode) {
        const footerRow = settingsBtn.parentNode;
        return { mode: 'before', container: footerRow.parentNode, ref: footerRow };
      }
      const entry = document.querySelector(ENTRY_SEL);
      if (entry?.parentNode?.parentNode) {
        const footerRow = entry.parentNode;
        return { mode: 'before', container: footerRow.parentNode, ref: footerRow };
      }
      if (entry?.parentNode) {
        return { mode: 'before', container: entry.parentNode, ref: entry };
      }
      const sidebar = document.querySelector(SIDEBAR_SEL);
      if (sidebar) {
        return { mode: 'append', container: sidebar, ref: null };
      }
      return null;
    }

    function attach() {
      const target = findAnchor();
      if (!target || !target.container) {
        if (root.isConnected) {
          root.remove();
          closePopover();
        }
        return false;
      }
      if (target.mode === 'before') {
        if (root.parentNode !== target.container || root.nextSibling !== target.ref) {
          target.container.insertBefore(root, target.ref);
        }
      } else if (root.parentNode !== target.container) {
        target.container.append(root);
      }
      return true;
    }

    function poll(forceRefresh = false) {
      const seq = ++quotaReqSeq;
      inflight = true;
      hasPolledOnce = true;
      renderPopover();
      let p;
      try { p = Promise.resolve(service.retrieveUserQuotaSummary({ forceRefresh: Boolean(forceRefresh) })); } catch (e) { p = Promise.reject(e); }
      p.then((s) => {
        if (disposed || seq !== quotaReqSeq) return;
        summary = s;
        wait = pollTicks;
        recomputeQuota();
        render();
        try {
          const Ev = globalThis.CustomEvent;
          if (typeof Ev === 'function') document.dispatchEvent(new Ev('agy-lite:quota-updated', { detail: { summary: s } }));
        } catch { /* ignore */ }
        refreshAccounts();
      }, () => {
        if (!disposed && seq === quotaReqSeq) wait = RETRY_TICKS;
      }).finally(() => {
        if (disposed || seq !== quotaReqSeq) return;
        inflight = false;
        if (!disposed) renderPopover();
      });
    }

    function onTick() {
      if (disposed) return;
      const attached = attach();
      const trigger = document.querySelector(TRIGGER);
      if (trigger) {
        const label = (trigger.textContent ?? '').trim();
        if (label !== modelLabel) {
          modelLabel = label;
          if (summary) { recomputeQuota(); render(); renderPopover(); }
        }
      }
      if (!inflight) {
        if (wait > 0) wait--;
        if (wait <= 0 && (attached || trigger)) poll(hasPolledOnce);
      }
    }

    const onAccountsSynced = () => refreshAccounts();
    document.addEventListener?.('click', onDocClick, true);
    document.addEventListener?.('keydown', onDocKey, true);
    if (canRecommend) document.addEventListener?.('agy-lite:accounts-synced', onAccountsSynced);

    const unsubTick = ctx.ticker.subscribe(onTick);
    onTick();
    refreshAccounts();

    return () => {
      disposed = true;
      document.removeEventListener?.('click', onDocClick, true);
      document.removeEventListener?.('keydown', onDocKey, true);
      if (canRecommend) document.removeEventListener?.('agy-lite:accounts-synced', onAccountsSynced);
      closePopover();
      unsubTick?.();
      root.remove();
      removeStyle();
    };
  },
};

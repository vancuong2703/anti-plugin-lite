import { injectStyle } from '../core/dom.js';
import { pickQuotaBuckets, barModel } from './quota.js';

const TRIGGER = '.surface-composer-card [data-testid="model-selector-trigger"]';
const SVGNS = 'http://www.w3.org/2000/svg';
const POLL_TICKS = 30; // 60 s at 2 s/tick
const RETRY_TICKS = 5; // 10 s
const R = 6;
const C = 2 * Math.PI * R;

export const CSS = `
[data-agy-lite-root="composer-bar"]{display:inline-flex;flex:none;align-items:center;gap:8px;margin-inline:8px;font-size:11px;line-height:1;color:var(--muted-foreground,#8a8a8a);white-space:nowrap}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item]{display:inline-flex;align-items:center;gap:4px}
[data-agy-lite-root="composer-bar"] svg{width:16px;height:16px;transform:rotate(-90deg)}
[data-agy-lite-root="composer-bar"] .agy-lite-track{stroke:currentColor;opacity:.25}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item="quota5h"] .agy-lite-arc{stroke:#3b82f6}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item="quotaWeek"] .agy-lite-arc{stroke:#a855f7}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item="context"] .agy-lite-arc{stroke:var(--primary,#8a8a8a)}
`;

function makeRing() {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  for (const cls of ['agy-lite-track', 'agy-lite-arc']) {
    const c = document.createElementNS(SVGNS, 'circle');
    c.setAttribute('class', cls);
    c.setAttribute('cx', '8');
    c.setAttribute('cy', '8');
    c.setAttribute('r', String(R));
    c.setAttribute('fill', 'none');
    c.setAttribute('stroke-width', '2');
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
  requires: ['service'],
  mount(ctx) {
    const service = ctx.caps.service;
    const root = document.createElement('span');
    root.setAttribute('data-agy-lite-root', 'composer-bar');
    const removeStyle = injectStyle('composer-bar', CSS);

    let disposed = false;
    let summary = null;
    let modelLabel = null;
    let quota = null;
    let state = null;
    let inflight = false;
    let wait = 0; // ticks until the next poll; 0 = poll now
    let kinds = '';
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
      const items = barModel({ quota, state });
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
        }
      }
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

    function poll() {
      inflight = true;
      let p;
      try { p = Promise.resolve(service.retrieveUserQuotaSummary({ forceRefresh: false })); } catch (e) { p = Promise.reject(e); }
      p.then((s) => {
        if (disposed) return;
        summary = s;
        wait = POLL_TICKS;
        recomputeQuota();
        render();
      }, () => {
        if (!disposed) wait = RETRY_TICKS;
      }).finally(() => { inflight = false; });
    }

    function onTick() {
      if (disposed) return;
      const trigger = document.querySelector(TRIGGER);
      if (trigger) {
        const label = (trigger.textContent ?? '').trim();
        if (label !== modelLabel) {
          modelLabel = label;
          if (summary) { recomputeQuota(); render(); }
        }
        attach(trigger);
      } else if (root.isConnected) {
        root.remove();
      }
      if (!inflight) {
        if (wait > 0) wait--;
        if (wait <= 0 && trigger) poll();
      }
    }

    const unsubSession = ctx.session.subscribe((s) => {
      state = s ?? null;
      render();
    });
    const unsubTick = ctx.ticker.subscribe(onTick);
    onTick();

    return () => {
      disposed = true;
      unsubTick?.();
      unsubSession?.();
      root.remove();
      removeStyle();
    };
  },
};

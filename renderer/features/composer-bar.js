import { injectStyle } from '../core/dom.js';
import { getLang } from '../core/i18n.js';
import { barModel } from './quota.js';

const TRIGGER = '.surface-composer-card [data-testid="model-selector-trigger"]';
const SVGNS = 'http://www.w3.org/2000/svg';
const DEFAULT_COLOR = '#22c55e';
const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const R = 13;
const C = 2 * Math.PI * R;

const safeColor = (v) => (typeof v === 'string' && HEX_RE.test(v) ? v : DEFAULT_COLOR);

export function buildCss({ contextColor } = {}) {
  const cCtx = safeColor(contextColor);
  // Wrap lower-priority metrics out of the single visible line before crowding the send button.
  return `
[data-agy-lite-root="composer-bar"]{display:inline-flex;flex:0 1 auto;flex-wrap:wrap;align-content:flex-start;min-width:0;--agy-meter-h:max(24px,1.5em);max-height:var(--agy-meter-h);overflow:hidden;align-items:center;gap:10px;margin-inline:8px;font-family:var(--agy-lite-font-family,var(--font-sans,inherit));font-size:var(--text-sm,12px);font-weight:var(--font-weight-normal,400);line-height:var(--text-sm--line-height,1.333);font-variant-numeric:tabular-nums;color:var(--secondary-foreground,var(--foreground,#27272a));white-space:nowrap}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item]{display:inline-flex;align-items:center;gap:5px;height:var(--agy-meter-h);min-width:0}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item] > span{overflow:hidden;text-overflow:ellipsis}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item="context"]{flex:0 1 auto;padding:0;border:0;border-radius:4px;background:transparent;color:inherit;font:inherit;font-variant-numeric:tabular-nums;letter-spacing:inherit;cursor:pointer;transition:color 120ms ease}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item="context"]:focus-visible{outline:2px solid var(--ring,currentColor);outline-offset:-2px}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item="context"]:hover{color:var(--foreground,inherit)}
[data-agy-lite-root="composer-bar"] svg{width:16px;height:16px;flex-shrink:0;transform:rotate(-90deg)}
[data-agy-lite-root="composer-bar"] .agy-lite-track{stroke:var(--muted-foreground,currentColor);opacity:.4}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item="context"] .agy-lite-arc{stroke:${cCtx}}
[data-agy-lite-root="composer-bar"] [data-agy-lite-item="cacheHit"] .agy-lite-arc{stroke:#3b82f6}
`;
}

export const CSS = buildCss();

function makeRing() {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', 'agy-lite-ring');
  svg.setAttribute('aria-hidden', 'true');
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
  extraSettingKeys: ['language', 'contextColor', 'cacheHitBadge'],
  requires: [],
  mount(ctx) {
    const lang = getLang(ctx.settings);
    const showCacheHit = ctx.settings?.cacheHitBadge !== false;
    const root = document.createElement('span');
    root.setAttribute('data-agy-lite-root', 'composer-bar');
    const removeStyle = injectStyle('composer-bar', buildCss(ctx.settings));

    let disposed = false;
    let state = null;
    let kinds = '';
    const nodes = new Map(); // kind -> {wrap, arc, text, percent, tip, label}

    function rebuild(items) {
      // Keep the context trigger mounted when speed/cache samples arrive or disappear.
      for (const [kind, n] of nodes) {
        if (kind === 'context' && items[0]?.kind === kind) continue;
        n.wrap.remove();
        nodes.delete(kind);
      }
      for (const it of items) {
        if (nodes.has(it.kind)) continue;
        const wrap = document.createElement(it.kind === 'context' ? 'button' : 'span');
        if (it.kind === 'context') {
          wrap.setAttribute('type', 'button');
          wrap.setAttribute('aria-expanded', 'false');
        }
        wrap.setAttribute('data-agy-lite-item', it.kind);
        const n = { wrap, arc: null, text: document.createElement('span'), percent: undefined, tip: undefined, label: undefined };
        if (it.kind === 'context' || it.kind === 'cacheHit') {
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
      const items = barModel({ state, lang, showCacheHit });
      const k = items.map((i) => i.kind).join(',');
      if (k !== kinds) { kinds = k; rebuild(items); }
      for (const it of items) {
        const n = nodes.get(it.kind);
        if (n.label !== it.text) {
          n.label = it.text;
          n.text.textContent = it.text;
          if (it.kind === 'context') n.wrap.setAttribute('aria-label', (lang === 'en' ? 'Context ' : 'Ngữ cảnh ') + it.text);
        }
        if (n.tip !== it.tooltip) { n.tip = it.tooltip; n.wrap.setAttribute('title', it.tooltip); }
        if (n.arc && n.percent !== it.percent) {
          n.percent = it.percent;
          const frac = Math.min(1, Math.max(0, (it.percent ?? 0) / 100));
          n.arc.setAttribute('stroke-dashoffset', String(C * (1 - frac)));
        }
      }
    }

    const anchors = new WeakMap(); // trigger -> anchor

    function attach(trigger) {
      let anchor = anchors.get(trigger);
      if (!anchor || !anchor.isConnected || !anchor.parentNode) {
        anchor = flexAnchor(trigger);
        anchors.set(trigger, anchor);
      }
      const parent = anchor.parentNode;
      const afterTrigger = anchor.nextSibling;
      const afterRef = afterTrigger?.nodeType === 1 && afterTrigger.hasAttribute?.('data-agy-lite-thinking-trigger')
        ? afterTrigger
        : anchor;
      if (parent && (root.parentNode !== parent || root.previousSibling !== afterRef)) {
        parent.insertBefore(root, afterRef.nextSibling);
      }
    }

    function onTick() {
      if (disposed) return;
      const trigger = document.querySelector(TRIGGER);
      if (trigger) {
        attach(trigger);
      } else if (root.isConnected) {
        root.remove();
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

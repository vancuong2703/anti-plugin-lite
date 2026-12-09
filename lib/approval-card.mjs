// In-app approval card. This module runs in two places:
//  - in Node, for unit tests (mountApprovalCard with a fake DOM env);
//  - in the Antigravity page, inside the isolated world 'agy-lite-approval' that lib/cdp.mjs creates.
//    CARD_SOURCE is the stringified, self-contained version evaluated there.
// Every function below that ends up in CARD_SOURCE may only use its parameters, browser globals and
// the names injected by CARD_SOURCE (see the list there).
//
// Security model: page scripts (app code, plugin iframes, rendered model output) are untrusted.
//  - The host is a built-in <div> (a custom element name could be pre-defined by the page and
//    expose the closed shadow root through ElementInternals, C2). Its closed shadow root is
//    watched: any mutation the card did not make itself is a deny.
//  - Nothing from the page's CSS reaches the card except colours: `:host { all: initial }` cuts
//    inheritance, the stylesheet has no var() and no `inherit`, fonts are generic families only
//    (a page @font-face cannot redefine them), and the page's theme colours are read here, checked
//    (CSS.supports + a strict syntax allow-list), resolved to sRGB and written back as literal
//    rgb() values. Text colours are forced to a contrast of at least 4.5:1 (C1).
//  - The card is a modal <dialog> in the top layer. A click only counts when it is trusted, a real
//    pointer click (pointerdown and click both >= 500 ms after the card (re)appeared), the document
//    is visible, elementFromPoint hits the host, no page top-layer element sits under the point, and
//    (where IntersectionObserver v2 exists) the button was last observed as isVisible (I1).
//  - If the page removes or hides the card it is re-attached once; the second time it is a deny.

export const CLICK_DELAY_MS = 500;
export const HOST_TAG = 'div';
export const HOST_STYLE = 'display: contents !important;';
export const TOP_LAYER_PSEUDOS = Object.freeze([':modal', ':popover-open', ':fullscreen']);
export const SHADOW_OBSERVE = Object.freeze({ subtree: true, childList: true, characterData: true, attributes: true });
export const MIN_CONTRAST = 4.5;

// Fallback palettes, close to Antigravity's dark and light themes. [r, g, b, a].
export const THEMES = Object.freeze({
  dark: Object.freeze({
    bg: [28, 28, 31, 1], text: [236, 236, 236, 1], mutedText: [160, 164, 172, 1], border: [58, 58, 64, 1],
    detailBg: [40, 40, 44, 1], secondary: [52, 52, 58, 1], primary: [236, 236, 236, 1],
  }),
  light: Object.freeze({
    bg: [255, 255, 255, 1], text: [24, 24, 27, 1], mutedText: [82, 82, 91, 1], border: [222, 222, 226, 1],
    detailBg: [244, 244, 245, 1], secondary: [234, 234, 237, 1], primary: [24, 24, 27, 1],
  }),
});

/**
 * Syntax allow-list for a page colour value: hex, a bare keyword, or one colour function
 * (rgb/rgba/hsl/hsla/oklch/oklab/lab/lch/color) with no nested function. No url(), image, var(),
 * gradients, light-dark(), relative colours, or CSS-wide keywords.
 */
export function isSafeColorText(v) {
  if (typeof v !== 'string') return false;
  const s = v.trim();
  if (!s || s.length > 100) return false;
  if (/url\(|image|var\(|[;{}<>\\'"@!]/i.test(s)) return false;
  if (/^(inherit|initial|unset|revert|revert-layer|currentcolor)$/i.test(s)) return false;
  return /^(#[0-9a-f]{3,8}|[a-z]{3,30}|(rgba?|hsla?|oklch|oklab|lab|lch|color)\([0-9a-z.,%/ +-]{1,80}\))$/i.test(s);
}

/**
 * Builds the card colours from the page theme. io: { read(name) -> string, supports(prop, v) -> bool,
 * toRgb(v) -> [r,g,b,a] | null, prefersDark }. Everything in the result is an opaque [r,g,b,1].
 */
export function buildTheme(io) {
  const o = io && typeof io === 'object' ? io : {};
  const valid = (c) => Array.isArray(c) && c.length === 4 && c.every((x) => typeof x === 'number' && Number.isFinite(x))
    && c[0] >= 0 && c[0] <= 255 && c[1] >= 0 && c[1] <= 255 && c[2] >= 0 && c[2] <= 255 && c[3] >= 0 && c[3] <= 1;
  const pick = (name) => {
    let v;
    try { v = String(o.read(name) ?? '').trim(); } catch { return null; }
    if (!isSafeColorText(v)) return null;
    try { if (o.supports('color', v) !== true) return null; } catch { return null; }
    let c;
    try { c = o.toRgb(v); } catch { return null; }
    return valid(c) ? c : null;
  };
  const over = (c, under) => {
    const a = c[3];
    return [c[0] * a + under[0] * (1 - a), c[1] * a + under[1] * (1 - a), c[2] * a + under[2] * (1 - a), 1].map((x, i) => (i < 3 ? Math.round(x) : x));
  };
  const lum = (c) => {
    const ch = (x) => { const s = x / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * ch(c[0]) + 0.7152 * ch(c[1]) + 0.0722 * ch(c[2]);
  };
  const contrast = (a, b) => { const x = lum(a); const y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const BLACK = [0, 0, 0, 1];
  const WHITE = [255, 255, 255, 1];
  const readable = (cands, against) => {
    for (const c of cands) {
      if (!c) continue;
      const solid = over(c, against);
      if (contrast(solid, against) >= MIN_CONTRAST) return solid;
    }
    return contrast(BLACK, against) >= contrast(WHITE, against) ? BLACK : WHITE;
  };

  const pageBg = pick('--background');
  const bg = pageBg && pageBg[3] === 1 ? pageBg : (o.prefersDark === false ? THEMES.light.bg : THEMES.dark.bg);
  const base = lum(bg) < 0.3 ? THEMES.dark : THEMES.light;
  const fg = pick('--foreground');
  const text = readable([fg, base.text], bg);
  const mutedText = readable([pick('--muted-foreground'), base.mutedText, text], bg);
  const border = over(pick('--border') || base.border, bg);
  const detailBg = over(pick('--muted') || base.detailBg, bg);
  const detailText = readable([fg, base.text], detailBg);
  const secondary = over(pick('--secondary') || base.secondary, bg);
  const secondaryText = readable([fg, base.text], secondary);
  const pagePrimary = pick('--primary');
  const primary = pagePrimary && pagePrimary[3] === 1 ? pagePrimary : base.primary;
  const primaryText = readable([], primary); // fixed: black or white, whichever reads better
  return { bg: [...bg], text, mutedText, border, detailBg, detailText, secondary, secondaryText, primary: [...primary], primaryText };
}

/** Card stylesheet with literal colours only: no var(), no inherit, generic fonts, fixed sizes. */
export function cardCss(theme) {
  const c = (x) => `rgb(${Math.round(x[0])}, ${Math.round(x[1])}, ${Math.round(x[2])})`;
  const t = theme;
  return `
:host { all: initial !important; display: contents !important; }
dialog, dialog * {
  box-sizing: border-box; font-family: system-ui, sans-serif; font-style: normal; font-weight: 400;
  font-variant: normal; font-feature-settings: normal; font-kerning: auto; font-stretch: normal;
  text-transform: none; letter-spacing: normal; word-spacing: normal; text-shadow: none; text-indent: 0;
  -webkit-text-fill-color: currentColor; -webkit-text-stroke: 0; -webkit-text-security: none;
  text-decoration: none; direction: ltr; unicode-bidi: isolate; writing-mode: horizontal-tb;
  filter: none; mix-blend-mode: normal; opacity: 1; visibility: visible;
}
dialog {
  margin: auto; padding: 24px; width: 460px; max-width: calc(100vw - 64px); max-height: calc(100vh - 64px); overflow: auto;
  background: ${c(t.bg)}; color: ${c(t.text)}; border: 1px solid ${c(t.border)}; border-radius: 16px;
  box-shadow: 0 25px 50px -12px rgba(0, 0, 0, 0.35); font-size: 14px; line-height: 1.5; outline: none;
  user-select: none; -webkit-user-select: none; transform: none;
}
dialog::backdrop { background: rgba(0, 0, 0, 0.3); }
.title { display: block; margin: 0 0 6px; font-size: 18px; font-weight: 500; line-height: 1.35; color: ${c(t.text)}; overflow-wrap: anywhere; }
.message { display: block; margin: 0 0 14px; font-size: 13px; color: ${c(t.mutedText)}; white-space: pre-wrap; overflow-wrap: anywhere; }
.detail {
  display: block; margin: 0 0 18px; padding: 8px 10px; max-height: 180px; overflow: auto;
  background: ${c(t.detailBg)}; color: ${c(t.detailText)}; border: 1px solid ${c(t.border)}; border-radius: 12px;
  font-family: ui-monospace, monospace; font-size: 12px; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere;
}
.actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
button {
  display: inline-flex; align-items: center; justify-content: center; height: 28px; padding: 0 12px; margin: 0;
  border: none; border-radius: 9999px; font-size: 13px; font-weight: 500; line-height: 1; white-space: nowrap;
  cursor: pointer; background: ${c(t.secondary)}; color: ${c(t.secondaryText)};
}
button.primary { background: ${c(t.primary)}; color: ${c(t.primaryText)}; }
button:hover { box-shadow: inset 0 0 0 999px rgba(127, 127, 127, 0.18); }
button:focus-visible { outline: 2px solid ${c(t.text)}; outline-offset: 2px; }
`;
}

/** Default stylesheet (fallback dark palette), for reference and tests. */
export const CARD_CSS = cardCss(buildTheme({}));

/** Button labels in display order (deny first, the allow choice last and primary). */
export function cardLabels(choices, lang) {
  const en = lang === 'en';
  const full = Array.isArray(choices) && choices.length === 3 && choices.includes('always');
  if (full) {
    return [
      { choice: 'deny', label: en ? 'Deny' : 'Từ chối', primary: false },
      { choice: 'always', label: en ? 'Always for this workspace' : 'Luôn cho workspace này', primary: false },
      { choice: 'once', label: en ? 'Once' : 'Một lần', primary: true },
    ];
  }
  return [
    { choice: 'deny', label: en ? 'Deny' : 'Từ chối', primary: false },
    { choice: 'once', label: en ? 'Allow' : 'Cho phép', primary: true },
  ];
}

/**
 * Pure click check. Returns null when the click may count, otherwise the reason it is ignored.
 * st: { now, shownAt, downAt (time of the trusted pointerdown on this button), visibilityState,
 *       hit (elementFromPoint result), host, ioVisible (true | false | undefined when IO v2 is off) }
 */
export function decideClick(ev, st) {
  if (!ev || ev.isTrusted !== true) return 'untrusted';
  if (!(ev.detail >= 1)) return 'keyboard';
  if (st.visibilityState !== 'visible') return 'hidden-document';
  if (st.viewTransition === true) return 'view-transition';
  if (!(st.now - st.shownAt >= CLICK_DELAY_MS)) return 'too-soon';
  if (typeof st.downAt !== 'number' || !(st.downAt - st.shownAt >= CLICK_DELAY_MS)) return 'too-soon';
  if (st.downOk === false) return 'down-obscured';
  if (!st.hit || st.hit !== st.host) return 'obscured';
  if (st.ioVisible === false) return 'occluded';
  return null;
}

/**
 * Mounts one card. env: { document, getComputedStyle, MutationObserver, IntersectionObserver?,
 * HTMLDivElement, CSSStyleSheet?, theme? (buildTheme io), now, setInterval, clearInterval,
 * report(choice), registry (Map id -> cancel) }. Returns { cancel }.
 * Throws if there is no document; reports 'deny' if the host cannot be built safely.
 */
export function mountApprovalCard(spec, env) {
  const doc = env.document;
  const s = spec && typeof spec === 'object' ? spec : {};
  const str = (v) => (typeof v === 'string' ? v : '');
  const labels = cardLabels(s.choices, s.lang);
  let done = false;
  const refuse = () => { done = true; try { env.report('deny'); } catch { /* ignore */ } return { cancel() {} }; };

  // C2: a built-in <div> from this world's own prototype chain, never a custom element name.
  let host;
  let root;
  try {
    host = doc.createElement(HOST_TAG);
    const Div = env.HTMLDivElement;
    if (typeof Div !== 'function' || !(host instanceof Div) || Object.getPrototypeOf(host) !== Div.prototype) return refuse();
    root = host.attachShadow({ mode: 'closed' });
    if (!root) return refuse();
  } catch {
    return refuse();
  }

  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text; // text only, never innerHTML
    return n;
  };

  let theme;
  try { theme = buildTheme(env.theme || {}); } catch { theme = buildTheme({}); }
  const css = cardCss(theme);
  let adopted = false;
  try {
    // m4: constructed sheets are not subject to the page's style-src CSP.
    if (typeof env.CSSStyleSheet === 'function' && 'adoptedStyleSheets' in root) {
      const sheet = new env.CSSStyleSheet();
      sheet.replaceSync(css);
      root.adoptedStyleSheets = [sheet];
      adopted = true;
    }
  } catch { adopted = false; }
  if (!adopted) root.appendChild(el('style', '', css));

  const dialog = el('dialog', 'card');
  dialog.setAttribute('aria-modal', 'true');
  dialog.setAttribute('aria-labelledby', 'agy-lite-approval-title');
  dialog.setAttribute('tabindex', '-1');
  const title = el('h2', 'title', str(s.title));
  title.setAttribute('id', 'agy-lite-approval-title');
  dialog.appendChild(title);
  if (str(s.message)) dialog.appendChild(el('p', 'message', str(s.message)));
  if (str(s.detail)) dialog.appendChild(el('pre', 'detail', str(s.detail)));
  const actions = el('div', 'actions');
  dialog.appendChild(actions);
  root.appendChild(dialog);

  const mountedAt = env.now();
  const expiresInMs = Number.isFinite(s.expiresInMs) && s.expiresInMs > 0 ? s.expiresInMs : 0;
  let shownAt = 0;
  let reattached = 0;
  let observer = null;
  let shadowObserver = null;
  let io = null;
  let interval = null;
  const ioVisible = new Map(); // element -> latest isVisible (IntersectionObserver v2)
  let lastDown = null; // { button, at, ok } of the latest trusted pointerdown

  // Changes the card makes itself (open attribute on show/close) must not look like tampering:
  // pending records are checked first, then the card's own records are discarded.
  const selfMutate = (fn) => {
    if (shadowObserver) {
      const before = shadowObserver.takeRecords();
      if (before.length) { finish('deny'); return false; }
    }
    try { fn(); } finally { if (shadowObserver) shadowObserver.takeRecords(); }
    return true;
  };

  const show = () => {
    lastDown = null;
    dialog.showModal();
    if (typeof dialog.focus === 'function') dialog.focus(); // no button focused: Enter does nothing
    shownAt = env.now();
  };
  const attach = () => {
    host.removeAttribute?.('inert');
    host.removeAttribute?.('popover');
    host.removeAttribute?.('hidden');
    host.setAttribute('style', HOST_STYLE);
    doc.documentElement.appendChild(host);
    show();
  };

  // N2: view-transition pseudo-elements paint above the top layer and can freeze a fake card.
  function hasViewTransition() {
    try {
      if (doc.activeViewTransition != null) return true;
      const anims = typeof doc.documentElement?.getAnimations === 'function'
        ? doc.documentElement.getAnimations({ subtree: true }) : null;
      if (Array.isArray(anims)) {
        for (const a of anims) {
          const ps = a?.effect?.pseudoElement;
          if (typeof ps === 'string' && ps.startsWith('::view-transition')) return true;
        }
      }
    } catch { /* ignore */ }
    return false;
  }

  function cardVisible() {
    if (!host.isConnected || host.parentNode !== doc.documentElement) return false;
    if (host.getAttribute('style') !== HOST_STYLE) return false;
    if (host.hasAttribute?.('inert') || host.hasAttribute?.('popover') || host.hasAttribute?.('hidden')) return false;
    if (doc.documentElement?.hasAttribute?.('inert')) return false;
    if (!dialog.open) return false;
    if (typeof dialog.checkVisibility === 'function'
      && !dialog.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false;
    const cs = env.getComputedStyle(dialog);
    if (!cs || cs.display === 'none' || cs.visibility !== 'visible' || Number(cs.opacity) < 1) return false;
    // N4: extreme page zoom on <html> multiplies into the host; fail closed instead of hanging.
    const htmlCs = env.getComputedStyle(doc.documentElement);
    for (const zRaw of [htmlCs?.zoom, cs.zoom]) {
      const z = Number(zRaw);
      if (Number.isFinite(z) && z > 0 && (z < 0.5 || z > 2)) return false;
    }
    return true;
  }

  // Top-layer elements of the page (light DOM) that may sit above the card. Once the card has been
  // raised above an element it is remembered; if that element re-opens (toggle event) it may be
  // above the card again and is forgotten. Elements without a box are assumed to cover the point.
  // Each pseudo-class is queried on its own, so one unsupported selector does not disable the rest (m3).
  const raisedOver = new Set();
  function topLayerElements() {
    const out = [];
    for (const sel of TOP_LAYER_PSEUDOS) {
      try { for (const n of doc.querySelectorAll(sel)) if (n !== host && !out.includes(n)) out.push(n); } catch { /* unsupported */ }
    }
    return out;
  }
  function peekOverlayAt(x, y) {
    const list = topLayerElements();
    for (const n of list) {
      if (raisedOver.has(n)) continue;
      const r = typeof n.getBoundingClientRect === 'function' ? n.getBoundingClientRect() : null;
      if (!r || (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) return true;
    }
    return false;
  }
  function overlayAt(x, y) {
    const list = topLayerElements();
    let found = false;
    for (const n of list) {
      if (raisedOver.has(n)) continue;
      const r = typeof n.getBoundingClientRect === 'function' ? n.getBoundingClientRect() : null;
      if (!r || (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) found = true;
    }
    if (found) for (const n of list) raisedOver.add(n);
    return found;
  }
  function onToggle(ev) { if (ev?.newState === 'open' && ev.target !== host) raisedOver.delete(ev.target); }
  function onBeforeToggle(ev) {
    if (done || ev?.target === host) return;
    if (ev?.newState === 'open') { raisedOver.delete(ev.target); return; }
    if (ev?.newState === 'closed') {
      // N1: a popover retreating synchronously in capture pointerdown restarts the click delay.
      lastDown = null;
      shownAt = env.now();
    }
  }

  function finish(choice) {
    if (done) return;
    done = true;
    lastDown = null;
    try { observer?.disconnect(); } catch { /* ignore */ }
    try { shadowObserver?.disconnect(); } catch { /* ignore */ }
    try { io?.disconnect(); } catch { /* ignore */ }
    try { if (interval !== null) env.clearInterval(interval); } catch { /* ignore */ }
    try { doc.removeEventListener('visibilitychange', onVisibility); } catch { /* ignore */ }
    try { doc.removeEventListener('toggle', onToggle, true); } catch { /* ignore */ }
    try { doc.removeEventListener('beforetoggle', onBeforeToggle, true); } catch { /* ignore */ }
    try { dialog.close(); } catch { /* ignore */ }
    try { host.remove(); } catch { /* ignore */ }
    try { env.registry?.delete(s.id); } catch { /* ignore */ }
    try { env.report(choice); } catch { /* ignore */ }
  }

  function tampered() {
    if (done) return;
    lastDown = null;
    if (reattached >= 1) { finish('deny'); return; }
    reattached += 1;
    selfMutate(() => {
      try { dialog.close(); } catch { /* ignore */ }
      try { host.remove(); } catch { /* ignore */ }
      try { attach(); } catch { finish('deny'); }
    });
  }

  function check() {
    if (done) return;
    // m2: a card nobody listens to any more (sidecar gone) removes itself.
    if (expiresInMs && env.now() - mountedAt > expiresInMs) { finish('deny'); return; }
    if (!cardVisible()) tampered();
  }

  function onVisibility() { if (!done && doc.visibilityState === 'visible') { lastDown = null; shownAt = env.now(); } }

  // N1: check visibility, overlay, view-transition and IO v2 at pointerdown so an overlay hidden
  // between pointerdown and click cannot sneak past.
  function onPointerDown(button, ev) {
    if (done || ev?.isTrusted !== true) return;
    const now = env.now();
    if (!cardVisible()) { lastDown = { button, at: now, ok: false }; return; }
    const hit = typeof doc.elementFromPoint === 'function' ? doc.elementFromPoint(ev?.clientX, ev?.clientY) : null;
    const ok = doc.visibilityState === 'visible'
      && !hasViewTransition()
      && now - shownAt >= CLICK_DELAY_MS
      && hit === host
      && !peekOverlayAt(ev?.clientX, ev?.clientY)
      && (io ? ioVisible.get(button) === true : true);
    lastDown = { button, at: now, ok };
  }

  function onClick(choice, button, ev) {
    if (done) return;
    if (!cardVisible()) { tampered(); return; }
    if (hasViewTransition()) { lastDown = null; return; }
    if (overlayAt(ev?.clientX, ev?.clientY)) {
      // Something of the page's sits in the top layer (maybe a pointer-events:none overlay on top
      // of the card): raise the card again and restart the delay.
      lastDown = null;
      selfMutate(() => { try { dialog.close(); show(); } catch { finish('deny'); } });
      return;
    }
    const down = lastDown && lastDown.button === button ? lastDown : null;
    const hit = typeof doc.elementFromPoint === 'function' ? doc.elementFromPoint(ev?.clientX, ev?.clientY) : null;
    const st = {
      now: env.now(),
      shownAt,
      downAt: down ? down.at : undefined,
      downOk: down ? down.ok : false,
      visibilityState: doc.visibilityState,
      viewTransition: hasViewTransition(),
      hit,
      host,
      ioVisible: io ? ioVisible.get(button) === true : undefined,
    };
    if (decideClick(ev, st)) return;
    finish(choice);
  }

  const buttons = [];
  for (const l of labels) {
    const b = el('button', l.primary ? 'primary' : '', l.label);
    b.setAttribute('type', 'button');
    b.setAttribute('data-choice', l.choice);
    b.addEventListener('pointerdown', (ev) => onPointerDown(b, ev));
    b.addEventListener('click', (ev) => onClick(l.choice, b, ev));
    actions.appendChild(b);
    buttons.push(b);
  }

  dialog.addEventListener('keydown', (ev) => {
    if (ev?.key === 'Escape') { ev.preventDefault?.(); finish('deny'); return; }
    if (ev?.key === 'Enter' || ev?.key === ' ' || ev?.key === 'Spacebar') ev.preventDefault?.();
  });
  dialog.addEventListener('cancel', (ev) => { ev?.preventDefault?.(); finish('deny'); });
  dialog.addEventListener('close', () => { check(); });

  attach();
  doc.addEventListener('visibilitychange', onVisibility);
  doc.addEventListener('toggle', onToggle, true);
  doc.addEventListener('beforetoggle', onBeforeToggle, true);
  observer = new env.MutationObserver(() => check());
  observer.observe(doc.documentElement, { childList: true });
  observer.observe(host, { attributes: true });
  // C2: nothing but the card may touch its shadow tree.
  shadowObserver = new env.MutationObserver((records) => { if (records && records.length) finish('deny'); });
  shadowObserver.observe(root, SHADOW_OBSERVE);
  // I1: IntersectionObserver v2 reports anything painted over the buttons (including top-layer
  // overlays inside the page's own shadow roots, opacity and filters). Unavailable: other checks only.
  if (typeof env.IntersectionObserver === 'function') {
    try {
      io = new env.IntersectionObserver((entries) => {
        for (const e of entries || []) ioVisible.set(e.target, e.isVisible === true);
      }, { trackVisibility: true, delay: 100 });
      if (io.trackVisibility !== true) { io.disconnect(); io = null; } else { io.observe(dialog); for (const b of buttons) io.observe(b); }
    } catch { io = null; }
  }
  if (typeof env.setInterval === 'function') interval = env.setInterval(check, 250);
  try { env.registry?.set(s.id, () => finish('deny')); } catch { /* ignore */ }
  return { cancel: () => finish('deny') };
}

/** Browser env for the isolated world: the binding is captured once, at mount time. */
export function browserEnv(spec) {
  const g = globalThis;
  const bind = g[spec.binding];
  if (typeof bind !== 'function') throw new Error('NO_BINDING');
  if (!g.document?.documentElement) throw new Error('NO_DOCUMENT');
  const registry = g.__agyLiteApprovalCards || (g.__agyLiteApprovalCards = new Map());
  let ctx = null;
  try {
    const cv = g.document.createElement('canvas');
    cv.width = 1; cv.height = 1;
    ctx = typeof cv.getContext === 'function' ? cv.getContext('2d', { willReadFrequently: true }) : null;
  } catch { ctx = null; }
  const theme = {
    read: (name) => g.getComputedStyle(g.document.documentElement).getPropertyValue(name),
    supports: (prop, v) => Boolean(g.CSS && typeof g.CSS.supports === 'function' && g.CSS.supports(prop, v)),
    toRgb: (v) => {
      if (!ctx) return null;
      ctx.clearRect(0, 0, 1, 1);
      ctx.fillStyle = 'rgba(0, 0, 0, 0)';
      ctx.fillStyle = v;
      ctx.fillRect(0, 0, 1, 1);
      const d = ctx.getImageData(0, 0, 1, 1).data;
      return [d[0], d[1], d[2], d[3] / 255];
    },
    prefersDark: (() => { try { return g.matchMedia('(prefers-color-scheme: dark)').matches; } catch { return true; } })(),
  };
  return {
    document: g.document,
    getComputedStyle: (n) => g.getComputedStyle(n),
    MutationObserver: g.MutationObserver,
    IntersectionObserver: g.IntersectionObserver,
    HTMLDivElement: g.HTMLDivElement,
    CSSStyleSheet: g.CSSStyleSheet,
    theme,
    now: () => g.performance.now(),
    setInterval: (fn, ms) => g.setInterval(fn, ms),
    clearInterval: (id) => g.clearInterval(id),
    report: (choice) => bind(JSON.stringify({ id: spec.id, choice })),
    registry,
  };
}

// Expression that evaluates to (spec) => true; throws when there is no binding or document.
export const CARD_SOURCE = `(() => {
const CLICK_DELAY_MS = ${JSON.stringify(CLICK_DELAY_MS)};
const HOST_TAG = ${JSON.stringify(HOST_TAG)};
const HOST_STYLE = ${JSON.stringify(HOST_STYLE)};
const TOP_LAYER_PSEUDOS = ${JSON.stringify(TOP_LAYER_PSEUDOS)};
const SHADOW_OBSERVE = ${JSON.stringify(SHADOW_OBSERVE)};
const MIN_CONTRAST = ${JSON.stringify(MIN_CONTRAST)};
const THEMES = ${JSON.stringify(THEMES)};
const isSafeColorText = ${isSafeColorText.toString()};
const buildTheme = ${buildTheme.toString()};
const cardCss = ${cardCss.toString()};
const cardLabels = ${cardLabels.toString()};
const decideClick = ${decideClick.toString()};
const mountApprovalCard = ${mountApprovalCard.toString()};
const browserEnv = ${browserEnv.toString()};
return (spec) => {
  const env = browserEnv(spec);
  for (const cancel of [...env.registry.values()]) { try { cancel(); } catch {} }
  mountApprovalCard(spec, env);
  return true;
};
})()`;

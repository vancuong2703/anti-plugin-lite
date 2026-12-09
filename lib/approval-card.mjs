// In-app approval card. This module runs in two places:
//  - in Node, for unit tests (mountApprovalCard with a fake DOM env);
//  - in the Antigravity page, inside the isolated world 'agy-lite-approval' that lib/cdp.mjs creates.
//    CARD_SOURCE is the stringified, self-contained version evaluated there.
// Every function below that ends up in CARD_SOURCE may only use its parameters, browser globals and
// the constants injected by CARD_SOURCE (CLICK_DELAY_MS, HOST_TAG, HOST_STYLE, CARD_CSS,
// TOP_LAYER_SELECTOR, cardLabels, decideClick, mountApprovalCard, browserEnv).
//
// Security model: page scripts (app code, plugin iframes, rendered model output) are untrusted.
// The card lives in a closed shadow root (page code cannot reach its nodes), is shown as a modal
// <dialog> in the top layer, and only accepts a click when:
//   event.isTrusted, a pointer click (detail >= 1, so Enter/Space do nothing),
//   >= 500 ms since the card (re)appeared, document visible, and elementFromPoint hits the host.
// If the page removes or hides the card it is re-attached once; the second time it is a deny.

export const CLICK_DELAY_MS = 500;
export const HOST_TAG = 'agy-lite-approval';
export const HOST_STYLE = 'display: contents !important;';
export const TOP_LAYER_SELECTOR = ':modal, :popover-open, :fullscreen';

// Mirrors the native Antigravity Settings dialog (renderer/features/panel.js, class map C):
// bg-background, border-border, rounded-2xl, shadow-2xl, bg-black/30 backdrop, rounded-full
// h-7 text-sm buttons (bg-secondary / bg-primary). Tailwind classes do not apply inside a shadow
// root, so the same CSS variables are used directly, each with a fallback.
export const CARD_CSS = `
dialog {
  box-sizing: border-box; margin: auto; padding: 24px;
  width: min(460px, calc(100vw - 64px)); max-height: calc(100vh - 64px); overflow: auto;
  background: var(--background, #1c1c1f); color: var(--foreground, #ececec);
  border: 1px solid var(--border, rgba(128,128,128,0.28));
  border-radius: var(--nux-radius-2xl, 16px);
  box-shadow: 0 25px 50px -12px rgba(0,0,0,0.35);
  font-family: inherit; font-size: var(--text-base, 14px); line-height: 1.5;
  outline: none; opacity: 1; visibility: visible;
  animation: agy-lite-approval-in 120ms ease-out;
}
dialog::backdrop { background: rgba(0,0,0,0.3); }
/* transform only: an opacity animation would make the card fail its own visibility check */
@keyframes agy-lite-approval-in { from { transform: scale(0.97); } to { transform: none; } }
.title { margin: 0 0 6px; font-size: 18px; font-weight: 500; line-height: 1.35; color: var(--foreground, #ececec); overflow-wrap: anywhere; }
.message { margin: 0 0 14px; font-size: var(--text-sm, 13px); color: var(--muted-foreground, #8a8f98); white-space: pre-wrap; overflow-wrap: anywhere; }
.detail {
  margin: 0 0 18px; padding: 8px 10px; max-height: 180px; overflow: auto;
  background: var(--muted, rgba(128,128,128,0.12)); color: var(--foreground, #ececec);
  border: 1px solid var(--border, rgba(128,128,128,0.28)); border-radius: var(--nux-radius-md, 12px);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 12px; line-height: 1.45;
  white-space: pre-wrap; overflow-wrap: anywhere;
}
.actions { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; }
button {
  display: inline-flex; align-items: center; justify-content: center; box-sizing: border-box;
  height: 28px; padding: 0 12px; border: none; border-radius: 9999px; margin: 0;
  font-family: inherit; font-size: var(--text-sm, 13px); font-weight: 500; line-height: 1; white-space: nowrap;
  cursor: pointer; user-select: none; transition: background-color 120ms, color 120ms, opacity 120ms;
  background: var(--secondary, rgba(128,128,128,0.18)); color: var(--secondary-foreground, var(--foreground, #ececec));
}
button:hover { color: var(--foreground, #ececec); opacity: 0.85; }
button.primary { background: var(--primary, #ececec); color: var(--primary-foreground, #18181b); }
button.primary:hover { opacity: 0.9; }
button:focus-visible { outline: 2px solid var(--ring, var(--border, rgba(128,128,128,0.6))); outline-offset: 2px; }
`;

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
 * st: { now, shownAt, visibilityState, hit (elementFromPoint result), host }
 */
export function decideClick(ev, st) {
  if (!ev || ev.isTrusted !== true) return 'untrusted';
  if (!(ev.detail >= 1)) return 'keyboard';
  if (st.visibilityState !== 'visible') return 'hidden-document';
  if (!(st.now - st.shownAt >= CLICK_DELAY_MS)) return 'too-soon';
  if (!st.hit || st.hit !== st.host) return 'obscured';
  return null;
}

/**
 * Mounts one card. env: { document, getComputedStyle, MutationObserver, now, setInterval,
 * clearInterval, report(choice), registry (Map id -> cancel) }. Returns { cancel }.
 * Throws if the card cannot be shown (the sidecar then falls back to the native dialog).
 */
export function mountApprovalCard(spec, env) {
  const doc = env.document;
  const s = spec && typeof spec === 'object' ? spec : {};
  const str = (v) => (typeof v === 'string' ? v : '');
  const labels = cardLabels(s.choices, s.lang);
  const el = (tag, cls, text) => {
    const n = doc.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text; // text only, never innerHTML
    return n;
  };

  const host = doc.createElement(HOST_TAG);
  const root = host.attachShadow({ mode: 'closed' });
  const style = el('style', '', CARD_CSS);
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
  root.appendChild(style);
  root.appendChild(dialog);

  let shownAt = 0;
  let reattached = 0;
  let done = false;
  let observer = null;
  let interval = null;

  const show = () => {
    dialog.showModal();
    if (typeof dialog.focus === 'function') dialog.focus(); // no button focused: Enter does nothing
    shownAt = env.now();
  };
  const attach = () => {
    host.setAttribute('style', HOST_STYLE);
    doc.documentElement.appendChild(host);
    show();
  };

  function cardVisible() {
    if (!host.isConnected || host.parentNode !== doc.documentElement) return false;
    if (host.getAttribute('style') !== HOST_STYLE) return false;
    if (!dialog.open) return false;
    if (typeof dialog.checkVisibility === 'function'
      && !dialog.checkVisibility({ opacityProperty: true, visibilityProperty: true, contentVisibilityAuto: true })) return false;
    const cs = env.getComputedStyle(dialog);
    if (!cs || cs.display === 'none' || cs.visibility !== 'visible' || Number(cs.opacity) < 1) return false;
    return true;
  }

  // Top-layer elements of the page (light DOM) that may sit above the card. Once the card has been
  // raised above an element it is remembered; if that element re-opens (toggle event) it may be
  // above the card again and is forgotten. Elements without a box are assumed to cover the point.
  const raisedOver = new Set();
  function overlayAt(x, y) {
    let list;
    try { list = doc.querySelectorAll(TOP_LAYER_SELECTOR); } catch { return false; }
    let found = false;
    for (const n of list) {
      if (n === host || raisedOver.has(n)) continue;
      const r = typeof n.getBoundingClientRect === 'function' ? n.getBoundingClientRect() : null;
      if (!r || (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)) found = true;
    }
    if (found) for (const n of list) if (n !== host) raisedOver.add(n);
    return found;
  }
  function onToggle(ev) { if (ev?.newState === 'open' && ev.target !== host) raisedOver.delete(ev.target); }

  function finish(choice) {
    if (done) return;
    done = true;
    try { observer?.disconnect(); } catch { /* ignore */ }
    try { if (interval !== null) env.clearInterval(interval); } catch { /* ignore */ }
    try { doc.removeEventListener('visibilitychange', onVisibility); } catch { /* ignore */ }
    try { doc.removeEventListener('toggle', onToggle, true); } catch { /* ignore */ }
    try { dialog.close(); } catch { /* ignore */ }
    try { host.remove(); } catch { /* ignore */ }
    try { env.registry?.delete(s.id); } catch { /* ignore */ }
    try { env.report(choice); } catch { /* ignore */ }
  }

  function tampered() {
    if (done) return;
    if (reattached >= 1) { finish('deny'); return; }
    reattached += 1;
    try { dialog.close(); } catch { /* ignore */ }
    try { host.remove(); } catch { /* ignore */ }
    try { attach(); } catch { finish('deny'); }
  }

  function check() { if (!done && !cardVisible()) tampered(); }

  function onVisibility() { if (!done && doc.visibilityState === 'visible') shownAt = env.now(); }

  function onClick(choice, ev) {
    if (done) return;
    if (!cardVisible()) { tampered(); return; }
    if (overlayAt(ev?.clientX, ev?.clientY)) {
      // Something of the page's sits in the top layer (maybe a pointer-events:none overlay on top
      // of the card): raise the card again and restart the delay.
      try { dialog.close(); show(); } catch { finish('deny'); }
      return;
    }
    const hit = typeof doc.elementFromPoint === 'function' ? doc.elementFromPoint(ev?.clientX, ev?.clientY) : null;
    if (decideClick(ev, { now: env.now(), shownAt, visibilityState: doc.visibilityState, hit, host })) return;
    finish(choice);
  }

  for (const l of labels) {
    const b = el('button', l.primary ? 'primary' : '', l.label);
    b.setAttribute('type', 'button');
    b.setAttribute('data-choice', l.choice);
    b.addEventListener('click', (ev) => onClick(l.choice, ev));
    actions.appendChild(b);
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
  observer = new env.MutationObserver(() => check());
  observer.observe(doc.documentElement, { childList: true });
  observer.observe(host, { attributes: true });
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
  return {
    document: g.document,
    getComputedStyle: (n) => g.getComputedStyle(n),
    MutationObserver: g.MutationObserver,
    now: () => g.performance.now(),
    setInterval: (fn, ms) => g.setInterval(fn, ms),
    clearInterval: (id) => g.clearInterval(id),
    report: (choice) => bind(JSON.stringify({ id: spec.id, choice })),
    registry,
  };
}

// Expression that evaluates to (spec) => true; throws when the card cannot be mounted.
export const CARD_SOURCE = `(() => {
const CLICK_DELAY_MS = ${JSON.stringify(CLICK_DELAY_MS)};
const HOST_TAG = ${JSON.stringify(HOST_TAG)};
const HOST_STYLE = ${JSON.stringify(HOST_STYLE)};
const TOP_LAYER_SELECTOR = ${JSON.stringify(TOP_LAYER_SELECTOR)};
const CARD_CSS = ${JSON.stringify(CARD_CSS)};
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

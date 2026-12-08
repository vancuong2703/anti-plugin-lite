// One shared document MutationObserver for injecting items into [role="menu"] popovers (M3),
// plus helper to find the sidebar row a menu belongs to (M1).
const MENU_SEL = '[role="menu"]';
const ROW_SEL = '[data-testid="conversation-row-sidebar"]';

const subscribers = new Set();
let observer = null;
let observedBody = null;
let observerCtor = null;

function scan(node) {
  if (node?.nodeType !== 1) return;
  if (node.matches?.(MENU_SEL)) { dispatch(node); return; }
  for (const m of node.querySelectorAll?.(MENU_SEL) ?? []) dispatch(m);
}

function dispatch(menu) {
  for (const fn of [...subscribers]) {
    try { fn(menu); } catch { /* one feature must not break others */ }
  }
}

export function subscribeMenus(fn) {
  subscribers.add(fn);
  if (observer && (observedBody !== document.body || observerCtor !== globalThis.MutationObserver)) {
    try { observer.disconnect(); } catch { /* ignore */ }
    observer = null;
  }
  if (!observer && typeof MutationObserver === 'function' && document.body) {
    observedBody = document.body;
    observerCtor = globalThis.MutationObserver;
    observer = new MutationObserver((records) => {
      for (const r of records) for (const n of r.addedNodes ?? []) scan(n);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }
  return () => {
    subscribers.delete(fn);
    if (!subscribers.size && observer) { observer.disconnect(); observer = null; }
  };
}

// The row whose trigger opened this menu: the element whose aria-controls matches the menu id
// (or the menu's aria-labelledby), else any row with an expanded/open trigger. Null when unknown.
export function rowForMenu(menu) {
  try {
    const q = (sel) => [...(document.querySelectorAll?.(sel) ?? [])];
    const id = menu?.getAttribute?.('id');
    if (id) {
      for (const t of q(`[aria-controls="${id}"]`)) {
        const r = t.closest?.(ROW_SEL);
        if (r) return r;
      }
    }
    const lb = menu?.getAttribute?.('aria-labelledby');
    if (lb) {
      for (const tid of lb.split(/\s+/).filter(Boolean)) {
        for (const t of q(`[id="${tid}"]`)) {
          const r = t.closest?.(ROW_SEL);
          if (r) return r;
        }
      }
    }
    for (const t of q('[aria-expanded="true"]')) {
      const r = t.closest?.(ROW_SEL);
      if (r) return r;
    }
    for (const t of q('[data-state="open"]')) {
      const r = t.closest?.(ROW_SEL);
      if (r) return r;
    }
  } catch { /* ignore */ }
  return null;
}

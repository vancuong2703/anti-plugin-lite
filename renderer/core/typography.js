// Dynamically reads Antigravity's live computed typography (font-family, font-size, weight,
// line-height, letter-spacing, color, padding, border-radius) from native DOM elements and
// exposes them as CSS custom properties so Agy Lite UI always matches the running app.

const GROUP_ATTRS = ['data-agy-lite-running-group', 'data-agy-lite-completed-group'];

const clean = (v) => (typeof v === 'string' && v.trim() ? v.trim() : '');

function safeCS(el, getCS) {
  if (!el || typeof getCS !== 'function') return null;
  try { return getCS(el) || null; } catch { return null; }
}

function outsidePluginGroups(node) {
  for (let cur = node; cur; cur = cur.parentNode) {
    if (GROUP_ATTRS.some((attr) => cur.hasAttribute?.(attr))) return false;
  }
  return true;
}

function queryAllSafe(root, sel) {
  if (!root || typeof root.querySelectorAll !== 'function') return [];
  try { return [...root.querySelectorAll(sel)]; } catch { return []; }
}

function querySafe(root, sel) {
  if (!root || typeof root.querySelector !== 'function') return null;
  try { return root.querySelector(sel); } catch { return null; }
}

function findRowTitleNode(row) {
  if (!row) return null;
  const trunc = querySafe(row, 'span.truncate');
  if (trunc) return trunc;
  const spans = queryAllSafe(row, 'span');
  const leaf = spans.find((s) => !(s.children?.length || s.childNodes?.some?.((c) => c.nodeType === 1)) && clean(s.textContent).length > 1);
  return leaf || row;
}

export function readAppTypography(doc = globalThis.document, getCS = globalThis.getComputedStyle) {
  const out = {};
  const cs = safeCS(doc?.body || doc?.documentElement, getCS);
  if (!cs) return out;
  if (clean(cs.fontFamily)) out['--agy-lite-font-family'] = clean(cs.fontFamily);
  if (clean(cs.fontSize)) out['--agy-lite-font-size'] = clean(cs.fontSize);
  if (clean(cs.lineHeight)) out['--agy-lite-line-height'] = clean(cs.lineHeight);
  return out;
}

export function readSidebarTypography(doc = globalThis.document, getCS = globalThis.getComputedStyle) {
  const out = {};
  if (!doc || typeof getCS !== 'function') return out;
  const sidebar = querySafe(doc, '[role="navigation"][aria-label="Sidebar"]')
    || querySafe(doc, '[data-testid="sidebar-navigation-items"]')?.parentNode
    || null;
  if (!sidebar) return out;

  // Section header sample (e.g. "Dự án" / "Projects" h2)
  const hdr = queryAllSafe(sidebar, 'h2').find(outsidePluginGroups) || null;
  const hdrCs = safeCS(hdr, getCS);
  if (hdrCs) {
    if (clean(hdrCs.fontFamily)) out['--agy-lite-sb-hdr-font'] = clean(hdrCs.fontFamily);
    if (clean(hdrCs.fontSize)) out['--agy-lite-sb-hdr-size'] = clean(hdrCs.fontSize);
    if (clean(hdrCs.fontWeight)) out['--agy-lite-sb-hdr-weight'] = clean(hdrCs.fontWeight);
    if (clean(hdrCs.lineHeight)) out['--agy-lite-sb-hdr-lh'] = clean(hdrCs.lineHeight);
    if (clean(hdrCs.letterSpacing)) out['--agy-lite-sb-hdr-ls'] = clean(hdrCs.letterSpacing);
    if (clean(hdrCs.color)) out['--agy-lite-sb-hdr-color'] = clean(hdrCs.color);
    if (clean(hdrCs.opacity)) out['--agy-lite-sb-hdr-opacity'] = clean(hdrCs.opacity);
  }

  // Conversation row sample (preferred: [data-testid="conversation-row-sidebar"])
  let row = queryAllSafe(sidebar, '[data-testid="conversation-row-sidebar"]').find(outsidePluginGroups) || null;
  if (!row) {
    const link = queryAllSafe(sidebar, 'a[href^="/c/"]').find(outsidePluginGroups);
    row = link?.parentNode || null;
  }
  if (!row) {
    const nav = querySafe(sidebar, '[data-testid="sidebar-navigation-items"]');
    row = querySafe(nav, 'a, button');
  }
  if (row) {
    const rowCs = safeCS(row, getCS);
    if (rowCs) {
      const pad = clean(rowCs.padding);
      if (pad && pad !== '0px') out['--agy-lite-sb-row-pad'] = pad;
      const rad = clean(rowCs.borderRadius);
      if (rad && rad !== '0px') out['--agy-lite-sb-row-radius'] = rad;
    }
    const titleNode = findRowTitleNode(row);
    const titleCs = safeCS(titleNode, getCS) || rowCs;
    if (titleCs) {
      if (clean(titleCs.fontFamily)) out['--agy-lite-sb-row-font'] = clean(titleCs.fontFamily);
      if (clean(titleCs.fontSize)) out['--agy-lite-sb-row-size'] = clean(titleCs.fontSize);
      if (clean(titleCs.fontWeight)) out['--agy-lite-sb-row-weight'] = clean(titleCs.fontWeight);
      if (clean(titleCs.lineHeight)) out['--agy-lite-sb-row-lh'] = clean(titleCs.lineHeight);
      if (clean(titleCs.letterSpacing)) out['--agy-lite-sb-row-ls'] = clean(titleCs.letterSpacing);
      if (clean(titleCs.color)) out['--agy-lite-sb-row-color'] = clean(titleCs.color);
    }
  }

  return out;
}

export function applyCssVars(target, vars) {
  if (!target?.style || typeof target.style.setProperty !== 'function' || !vars) return;
  for (const [k, v] of Object.entries(vars)) {
    const val = clean(v);
    if (!val) continue;
    try {
      const cur = typeof target.style.getPropertyValue === 'function' ? target.style.getPropertyValue(k).trim() : '';
      if (cur !== val) target.style.setProperty(k, val);
    } catch { /* ignore */ }
  }
}

export function syncTypography(doc = globalThis.document, target = doc?.documentElement, getCS = globalThis.getComputedStyle) {
  const vars = {
    ...readAppTypography(doc, getCS),
    ...readSidebarTypography(doc, getCS),
  };
  applyCssVars(target, vars);
  return vars;
}

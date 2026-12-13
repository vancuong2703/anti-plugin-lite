// Optional native metrics, sampled only from Overview controls (never from injected rows).
const HOST = '[data-testid="overview-panel-host"]';
const PANEL = '[data-testid="overview-panel"]';
const ROW = '[data-testid="overview-panel-row-terminal"], [data-testid^="overview-panel-row-"]';
const SECTION_NAME = /^(?:subagents?|tác nhân phụ|trợ lý phụ)(?:\s+\d+)?$/iu;
const BACKGROUND_NAME = /^(?:background tasks|tác vụ nền)(?:\s+\d+)?$/iu;

function isInjected(el) {
  return !!(el?.hasAttribute?.('data-agy-lite-ext-sidebar') || el?.hasAttribute?.('data-agy-lite-dot-history'));
}

function nativeSection(root, name, selector) {
  const explicit = root?.querySelector?.(selector);
  if (explicit && root.contains?.(explicit)) return explicit;
  for (const candidate of root?.children ?? []) {
    if (isInjected(candidate)) continue;
    const head = candidate.querySelector?.('button, [role="button"], h2, h3, [role="heading"]');
    if (name.test((head?.textContent || '').trim())) return candidate;
  }
  return null;
}

function collectContainers(root, maxDepth = 3) {
  if (!root) return [];
  const out = [];
  const queue = [[root, 0]];
  while (queue.length) {
    const [node, depth] = queue.shift();
    if (!node || isInjected(node) || node.getAttribute?.('data-testid') === 'conversation-view') continue;
    out.push(node);
    if (depth >= maxDepth) continue;
    for (const child of node.children ?? []) queue.push([child, depth + 1]);
  }
  return out;
}

export function findOverviewLayout(doc = globalThis.document) {
  const host = doc?.querySelector?.(HOST);
  const fallbackRow = doc?.querySelector?.(ROW);
  const panel = host?.querySelector?.(PANEL) || (() => {
    const p = doc?.querySelector?.(PANEL);
    return p && p !== fallbackRow ? p : null;
  })();
  const hostIsViewport = Boolean(
    host?.querySelector?.('[data-testid="conversation-view"], [data-testid="overview-panel-host-gutter"], [data-testid="overview-panel-settled-sentinel"]')
  );
  if (hostIsViewport && !panel && !fallbackRow) {
    return { host: null, before: null, header: null, row: null };
  }
  const roots = collectContainers(panel || (hostIsViewport ? null : host), 3);
  for (const candidate of roots) {
    const sub = nativeSection(candidate, SECTION_NAME, ':scope > [data-testid*="subagent"][data-testid$="-section"]');
    const background = nativeSection(candidate, BACKGROUND_NAME, ':scope > [data-testid*="background"][data-testid$="-section"]');
    if (!sub && !background) continue;
    const primary = sub || background;
    const header = primary?.querySelector?.('button, [role="button"], h2, h3, [role="heading"]');
    const entries = [...(primary?.querySelectorAll?.('button, [role="button"], a') ?? [])].filter(el => el !== header);
    const nativeRow = entries.find(el => el.textContent?.trim()) || fallbackRow;
    return { host:candidate, before:background ?? null, header, row:nativeRow };
  }
  const divideParent = fallbackRow?.parentNode?.parentNode;
  if (divideParent && /\bdivide-y\b/.test(String(divideParent.className || ''))) {
    return { host:divideParent, before:null, header:null, row:fallbackRow };
  }
  const panelDivide = panel?.querySelector?.('.divide-y');
  if (panelDivide) {
    return { host:panelDivide, before:null, header:null, row:fallbackRow };
  }
  return { host:fallbackRow?.parentNode || panel || (hostIsViewport ? null : host) || null, before:null, header:null, row:fallbackRow };
}

export function applyOverviewTheme(target, { header, row }, readStyle = globalThis.getComputedStyle) {
  if (!target?.style?.setProperty || typeof readStyle !== 'function') return;
  const setVar = (key, value) => {
    if (value && value !== 'normal' && target.style.getPropertyValue?.(key) !== value) {
      target.style.setProperty(key, value);
    }
  };
  const rowLabel = row?.querySelector?.('span.truncate, [data-testid$="-title"]') || row;
  const headerLabel = header?.querySelector?.('span') || header;
  for (const [prefix, node] of [['row', rowLabel], ['header', headerLabel]]) {
    if (!node) continue;
    let cs;
    try { cs = readStyle(node); } catch { continue; }
    for (const [name, value] of [['font', cs?.fontFamily], ['size', cs?.fontSize], ['weight', cs?.fontWeight],
      ['line', cs?.lineHeight], ['tracking', cs?.letterSpacing], ['color', cs?.color]]) {
      setVar(`--agy-ov-${prefix}-${name}`, value);
    }
    if (prefix === 'header' && cs?.opacity != null) {
      const op = Number(cs.opacity);
      if (Number.isFinite(op) && op > 0 && op <= 1) setVar('--agy-ov-header-opacity', String(cs.opacity));
    }
  }
  if (header) {
    try {
      const hcs = readStyle(header);
      if (hcs?.padding && hcs.padding !== '0px') setVar('--agy-ov-header-pad', hcs.padding);
    } catch { /* ignore */ }
  }
}

export function mountOverviewSection(node, layout, { mate, afterMate = false } = {}) {
  if (!layout.host) return;
  applyOverviewTheme(node, layout);
  if (node.parentNode === layout.host && (!layout.before || node.nextSibling === layout.before || node.nextSibling === mate)) return;
  const before = mate?.parentNode === layout.host && !afterMate ? mate : layout.before;
  if (before && layout.host.insertBefore) layout.host.insertBefore(node, before);
  else if (node.parentNode !== layout.host) layout.host.append(node);
}

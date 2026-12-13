// Optional native metrics, sampled only from Overview controls (never from injected rows).
const HOST = '[data-testid="overview-panel-host"]';
const ROW = '[data-testid="overview-panel-row-terminal"], [data-testid^="overview-panel-row-"]';
const SECTION_NAME = /^(?:subagents?|tác nhân phụ|trợ lý phụ)(?:\s+\d+)?$/iu;
const BACKGROUND_NAME = /^(?:background tasks|tác vụ nền)(?:\s+\d+)?$/iu;

function nativeSection(root, name, selector) {
  const explicit = root?.querySelector?.(selector);
  if (explicit && root.contains?.(explicit)) return explicit;
  for (const candidate of root?.children ?? []) {
    if (candidate.hasAttribute?.('data-agy-lite-ext-sidebar') || candidate.hasAttribute?.('data-agy-lite-dot-history')) continue;
    const head = candidate.querySelector?.('button, [role="button"], h2, h3, [role="heading"]');
    if (name.test((head?.textContent || '').trim())) return candidate;
  }
  return null;
}

export function findOverviewLayout(doc = globalThis.document) {
  const host = doc?.querySelector?.(HOST);
  const fallbackRow = doc?.querySelector?.(ROW);
  const roots = [host, ...(host?.children ?? [])].filter(Boolean);
  for (const candidate of roots) {
    const sub = nativeSection(candidate, SECTION_NAME, ':scope > [data-testid*="subagent"][data-testid$="-section"]');
    const background = nativeSection(candidate, BACKGROUND_NAME, ':scope > [data-testid*="background"][data-testid$="-section"]');
    if (!sub && !background) continue;
    const header = sub?.querySelector?.('button, [role="button"], h2, h3, [role="heading"]');
    const entries = [...(sub?.querySelectorAll?.('button, [role="button"], a') ?? [])].filter(el => el !== header);
    const nativeRow = entries.find(el => el.textContent?.trim()) || fallbackRow;
    return { host:candidate, before:background ?? null, header, row:nativeRow };
  }
  return { host:fallbackRow?.parentNode || host || null, before:null, header:null, row:fallbackRow };
}

export function applyOverviewTheme(target, { header, row }, readStyle = globalThis.getComputedStyle) {
  if (!target?.style?.setProperty || typeof readStyle !== 'function') return;
  const rowLabel = row?.querySelector?.('span.truncate, [data-testid$="-title"]') || row;
  const headerLabel = header?.querySelector?.('span') || header;
  for (const [prefix, node] of [['row', rowLabel], ['header', headerLabel]]) {
    if (!node) continue;
    let cs;
    try { cs = readStyle(node); } catch { continue; }
    for (const [name, value] of [['font', cs?.fontFamily], ['size', cs?.fontSize], ['weight', cs?.fontWeight],
      ['line', cs?.lineHeight], ['tracking', cs?.letterSpacing], ['color', cs?.color]]) {
      if (value && value !== 'normal' && target.style.getPropertyValue?.(`--agy-ov-${prefix}-${name}`) !== value) {
        target.style.setProperty(`--agy-ov-${prefix}-${name}`, value);
      }
    }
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

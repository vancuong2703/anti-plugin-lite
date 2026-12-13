import { connectCdp, isHubTarget, isLoopbackWs, readDevToolsPort } from './cdp.mjs';
import { agyPaths } from './paths.mjs';

export const UI_SNAPSHOT_REGIONS = Object.freeze(['overview', 'composer', 'sidebar', 'panel', 'popover']);
export const MAX_CONTEXT_CHARS = 6000;

// This function is serialized, not invoked in the host. Never read form values or aggregate textContent.
function snapshotRegion(region) {
  const selectors = {
    overview:['[data-testid="overview-panel"]', '[data-testid="overview-panel-host-gutter"]'],
    composer:['[data-agy-lite-composer-bar]', '[data-testid*="composer"]', 'form'],
    sidebar:['[role="navigation"][aria-label="Sidebar"]'],
    panel:['[data-agy-lite-panel]', '[data-agy-lite-overlay]'],
    popover:['[data-agy-lite-popover]'],
  };
  const forbidden = '[data-testid="conversation-view"], .agy-es-dtext, textarea, input, [contenteditable]:not([contenteditable="false"]), [data-message-id], [data-message-author-role], article, .prose, .markdown, [class*="message" i], [class*="prose" i], [data-testid*="message" i], [data-testid*="transcript" i], [data-testid*="chat" i]';
  const safe = (text, max) => String(text || '').replace(/[\x00-\x1f\x7f]/g, '').trim().slice(0, max);
  const label = el => {
    if (!el.matches('button, [role="button"], h1, h2, h3, h4, h5, h6, [role="heading"], [data-agy-lite-badge], .badge')) return undefined;
    // Direct text nodes only: never pull prose out of nested children or accessibility descriptions.
    const text = Array.from(el.childNodes).filter(n => n.nodeType === 3).map(n => n.nodeValue).join(' ');
    const chromeLabel = safe(text.replace(/\b[^\s@]+@[^\s@]+\b/g, '').replace(/(?:[A-Za-z]:[\\/]|\/)[^\s]+/g, ''), 28);
    // Fail closed for dynamic chat titles, account names and other user-authored chrome text.
    return /^(?:overview|new chat|send|stop|cancel|close|settings|subagents|providers|api providers|models|tools|search|attach|add|remove|save|apply|back|next|more|open|enabled|disabled|on|off|ready|pending|done|sidebar|composer|panel|chats|history|automations|customizations)$/i.test(chromeLabel) ? chromeLabel : undefined;
  };
  let root;
  for (const selector of selectors[region]) {
    root = document.querySelector(selector);
    if (root) {
      if (region === 'composer' && selector === '[data-agy-lite-composer-bar]') root = root.parentElement;
      if (root) break;
    }
  }
  const css = getComputedStyle(document.documentElement);
  const tokens = {};
  for (const key of ['--foreground','--muted-foreground','--border','--background','--card','--secondary','--ring','--agy-lite-font-family']) tokens[key] = safe(css.getPropertyValue(key), 120);
  const nodes = [];
  const walk = (el, depth) => {
    if (depth > 5 || nodes.length >= 45 || el.closest(forbidden)) return;
    const s = getComputedStyle(el), r = el.getBoundingClientRect();
    const agyAttrs = {};
    for (const a of el.attributes) {
      if (a.name.startsWith('data-agy-lite-') && a.name.length <= 80 && a.value.length <= 40 && /^[\w .:-]*$/.test(a.value)) agyAttrs[a.name] = a.value;
    }
    nodes.push({ tag:el.tagName.toLowerCase(), testid:safe(el.getAttribute('data-testid'), 80), role:safe(el.getAttribute('role'), 40),
      ariaExpanded:['true','false'].includes(el.getAttribute('aria-expanded')) ? el.getAttribute('aria-expanded') : undefined,
      agyAttrs, cls:safe(el.getAttribute('class'), 120), rect:{ x:r.x, y:r.y, w:r.width, h:r.height },
      style:{ font:s.fontFamily, size:s.fontSize, weight:s.fontWeight, line:s.lineHeight, color:s.color, bg:s.backgroundColor,
        opacity:s.opacity, pad:s.padding, gap:s.gap, radius:s.borderRadius, borderTop:s.borderTop, borderBottom:s.borderBottom }, label:label(el) });
    for (const child of el.children) { if (nodes.length >= 45) break; walk(child, depth + 1); }
  };
  if (root) walk(root, 0);
  return { viewport:{ w:innerWidth, h:innerHeight, dpr:devicePixelRatio }, colorScheme:matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light', tokens, nodes };
}

export function buildUiSnapshotExpression(region) {
  if (!UI_SNAPSHOT_REGIONS.includes(region)) throw Error('Invalid UI snapshot region.');
  return `(${snapshotRegion.toString()})(${JSON.stringify(region)})`;
}

export function sanitizeSnapshotPayload(raw, { maxChars = 4500, hasSecretFn } = {}) {
  if (!Number.isSafeInteger(maxChars) || maxChars < 2 || maxChars > MAX_CONTEXT_CHARS) throw Error('Invalid snapshot character limit.');
  const clean = value => value.replace(/(?:[A-Za-z]:[\\/]Users[\\/][^\\/\s"<>]+|\/(?:Users|home)\/[^/\s"<>]+)/gi, '~')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '');
  const text = JSON.stringify(raw, (_key, value) => typeof value === 'string' ? clean(value) : value);
  if (typeof text !== 'string') throw Error('Invalid UI snapshot payload.');
  if (hasSecretFn?.(text)) throw Error('UI snapshot contains a possible secret.');
  let context = text;
  const truncated = text.length > maxChars;
  if (truncated) {
    // Retain valid compact JSON, trimming whole nodes first rather than cutting JSON syntax.
    const payload = JSON.parse(text);
    if (Array.isArray(payload?.nodes)) {
      while (payload.nodes.length && JSON.stringify(payload).length > maxChars) payload.nodes.pop();
      context = JSON.stringify(payload);
    }
    if (context.length > maxChars) {
      let lo = 0, hi = text.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (JSON.stringify(text.slice(0, mid)).length <= maxChars) lo = mid; else hi = mid - 1;
      }
      if (lo && /[\uD800-\uDBFF]/.test(text[lo - 1])) lo--;
      context = JSON.stringify(text.slice(0, lo));
    }
  }
  return { context, bytes:Buffer.byteLength(context, 'utf8'), truncated };
}

const unavailable = () => ({ ok:false, status:'unavailable', hint:'Antigravity DevTools port is unavailable; ensure Antigravity is running with remote debugging enabled.' });

export async function captureLiveUiSnapshot({ region, readPort = readDevToolsPort, devToolsPortFile = agyPaths().devToolsPortFile,
  fetchFn = fetch, connect = connectCdp, isHub = isHubTarget, hasSecretFn } = {}) {
  if (!UI_SNAPSHOT_REGIONS.includes(region)) throw Error('Invalid UI snapshot region.');
  let client, raw;
  try {
    const port = readPort(devToolsPortFile);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return unavailable();
    const response = await fetchFn(`http://127.0.0.1:${port}/json/list`, { signal:AbortSignal.timeout(3000) });
    if (!response.ok) return unavailable();
    const targets = await response.json();
    const target = Array.isArray(targets) && targets.find(t => isHub(t) && isLoopbackWs(t.webSocketDebuggerUrl));
    if (!target) return unavailable();
    client = await connect(target.webSocketDebuggerUrl);
    const result = await client.send('Runtime.evaluate', { expression:buildUiSnapshotExpression(region), returnByValue:true, throwOnSideEffect:true });
    if (result?.exceptionDetails || !result?.result || result.result.value === undefined) return unavailable();
    raw = result.result.value;
  } catch {
    return unavailable();
  } finally {
    try { await client?.close(); } catch { /* Closing must not leak transport errors. */ }
  }
  const sanitized = sanitizeSnapshotPayload(raw, { hasSecretFn });
  return { ok:true, region, env:{ platform:process.platform, node:process.version }, ...sanitized };
}

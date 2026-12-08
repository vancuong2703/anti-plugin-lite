// Read-only live probe of the Antigravity renderer. Usage: node scripts/probe.mjs
import { fileURLToPath } from 'node:url';
import { readDevToolsPort, isHubTarget, connectCdp } from '../lib/cdp.mjs';
import { agyPaths } from '../lib/paths.mjs';

// Runs inside the page. Must stay read-only: no clicks, no mutation.
async function probeInPage() {
  const out = {};
  const guard = async (fn) => { try { return await fn(); } catch (e) { return { error: String(e?.message || e) }; } };

  const SELECTORS = [
    '[data-testid="model-selector-trigger"]',
    '.surface-composer-card',
    '[data-testid="conversation-navigator"]',
    '[data-testid="worked-for-collapsible"]',
    '[role="navigation"][aria-label="Sidebar"]',
    '[data-testid="agent-response"]',
    '[data-testid="user-input-step"]',
    'input[placeholder="Search for conversations..."]',
    '.surface-composer-card [data-testid="model-selector-trigger"]',
  ];
  out.selectors = await guard(() => {
    const r = {};
    for (const s of SELECTORS) r[s] = document.querySelectorAll(s).length;
    return r;
  });

  const fiberOf = (el) => el?.[Object.keys(el).find((k) => k.startsWith('__reactFiber$'))];
  const fnNames = (obj) => {
    const names = new Set();
    for (let o = obj; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
      for (const k of Object.getOwnPropertyNames(o)) {
        try { if (typeof obj[k] === 'function' && k !== 'constructor') names.add(k); } catch {}
      }
    }
    return [...names].sort().slice(0, 80);
  };
  const keysOf = (v, n) => (v && typeof v === 'object' ? Object.keys(v).slice(0, n) : []);
  let quotaSvc = null;

  out.fiber = await guard(() => {
    const el = document.querySelector('[data-testid="model-selector-trigger"]')
      || document.querySelector('[data-testid="agent-input-box"]')
      || document.body.firstElementChild;
    const values = [];
    for (let n = fiberOf(el); n; n = n.return) {
      if (n.tag === 10) values.push(n.memoizedProps?.value);
    }
    const f = { providers: values.length };
    const q = values.find((v) => typeof v?.retrieveUserQuotaSummary === 'function');
    if (q) { quotaSvc = q; f.quotaService = { found: true, methods: fnNames(q) }; } else f.quotaService = { found: false };
    const c = values.find((v) => typeof v?.forkConversation === 'function');
    f.conversationService = c ? { found: true, methods: fnNames(c) } : { found: false };
    // store may be the provider value itself or its .store property
    const candidates = values.flatMap((v) => [v, v?.store]);
    const s = candidates.find((v) => typeof v?.getState === 'function' && typeof v?.dispatch === 'function');
    if (!s) { f.store = { found: false }; return f; }
    const state = s.getState();
    const ts = state?.trajectorySummaries;
    const shape = { type: typeof ts };
    if (ts && typeof ts === 'object') {
      shape.keys = Object.keys(ts).slice(0, 20);
      const first = ts instanceof Map ? [...ts.values()][0] : Array.isArray(ts) ? ts[0] : ts[Object.keys(ts)[0]];
      shape.firstEntryKeys = keysOf(first, 30);
    }
    f.store = {
      found: true,
      viaStoreProp: !values.includes(s),
      stateKeys: Object.keys(state || {}).slice(0, 60),
      trajectorySummariesShape: shape,
    };
    return f;
  });

  const redact = (v) => {
    if (typeof v === 'string') return (v.includes('@') || (v.length > 40 && !/\s/.test(v))) ? '<redacted>' : v;
    if (Array.isArray(v)) return v.map(redact);
    if (v && typeof v === 'object') { const o = {}; for (const k of Object.keys(v)) o[k] = redact(v[k]); return o; }
    return v;
  };
  const plain = (v, depth, seen) => {
    if (typeof v === 'bigint') return v.toString();
    if (typeof v === 'function' || typeof v === 'symbol') return undefined;
    if (!v || typeof v !== 'object') return v;
    if (seen.has(v)) return '<cycle>';
    if (depth >= 8) return '<max-depth>';
    seen.add(v);
    try {
      if (typeof v.toJson === 'function') {
        try { return plain(v.toJson(), depth + 1, seen); } catch {}
      }
      if (Array.isArray(v)) return v.map((x) => plain(x, depth + 1, seen));
      const o = {};
      for (const k of Object.keys(v)) o[k] = plain(v[k], depth + 1, seen);
      return o;
    } finally { seen.delete(v); }
  };
  out.quota = await guard(async () => {
    if (!quotaSvc) return { skipped: 'quota service not found' };
    const raw = await Promise.race([
      quotaSvc.retrieveUserQuotaSummary({ forceRefresh: false }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('quota timeout 10s')), 10000)),
    ]);
    return redact(plain(raw, 0, new Set()));
  });

  out.title = document.title;
  out.path = location.pathname;
  out.ua = navigator.userAgent;
  return out;
}

export function probeExpression() {
  return `(${probeInPage.toString()})()`;
}

async function main() {
  const port = readDevToolsPort(agyPaths().devToolsPortFile);
  if (!port) { console.error('probe: no DevToolsActivePort file (is Antigravity running with remote debugging?)'); return 1; }
  let list;
  try { list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })).json(); }
  catch (e) { console.error(`probe: cannot list targets on port ${port}: ${e.message}`); return 1; }
  const hubs = list.filter(isHubTarget);
  if (!hubs.length) { console.error('probe: no hub target found'); return 1; }
  const targets = [];
  for (const t of hubs) {
    const cdp = await connectCdp(t.webSocketDebuggerUrl);
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: probeExpression(), awaitPromise: true, returnByValue: true }, 20000);
      targets.push({ title: t.title, url: t.url, result: r.exceptionDetails ? { error: r.exceptionDetails.text } : r.result?.value });
    } catch (e) {
      targets.push({ title: t.title, url: t.url, result: { error: String(e?.message || e) } });
    } finally { cdp.close(); }
  }
  console.log(JSON.stringify({ targets }, null, 2));
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((c) => process.exit(c), (e) => { console.error(`probe: ${e.message}`); process.exit(1); });
}

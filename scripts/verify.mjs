// Read-only check that Agy Lite is attached in the Antigravity renderer. Usage: node scripts/verify.mjs
import { fileURLToPath } from 'node:url';
import { readDevToolsPort, isHubTarget, connectCdp } from '../lib/cdp.mjs';
import { agyPaths } from '../lib/paths.mjs';

export const EXPECTED_MOUNTED = [
  'panel',
  'compact',
  'outline',
  'i18n-vi',
  'composer-bar',
  'sidebar-quota',
  'unread-badge',
  'turn-timing',
  'context-popover',
  'search-enhancer',
  'export-menu',
  'request-config',
  'branching',
  'message-edit',
  'file-menu',
  'running-group',
  'completed-group',
  'external-model',
  'account-tracker',
  'move-conversation',
  'importer',
  'quota-meter',
  'thinking-bar',
  'external-subagents-sidebar',
];

export const VERIFY_EXPRESSION = `(() => {
  const a = globalThis.__agyLite;
  return {
    attached: !!a,
    version: a ? a.version ?? null : null,
    mounted: a ? a.registry.mounted() : [],
    unavailable: a ? a.registry.unavailable() : [],
    nativeScope: !!globalThis.__agyLiteNativeScope,
  };
})()`;

async function main() {
  const port = readDevToolsPort(agyPaths().devToolsPortFile);
  if (!port) { console.error('verify: no DevToolsActivePort file (is Antigravity running with remote debugging?)'); return 1; }
  let list;
  try { list = await (await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(3000) })).json(); }
  catch (e) { console.error(`verify: cannot list targets on port ${port}: ${e.message}`); return 1; }
  const hubs = list.filter(isHubTarget);
  if (!hubs.length) { console.error('verify: no hub target found'); return 1; }
  let result = { attached: false, version: null, mounted: [], unavailable: [], nativeScope: false };
  for (const t of hubs) {
    const cdp = await connectCdp(t.webSocketDebuggerUrl);
    try {
      const r = await cdp.send('Runtime.evaluate', { expression: VERIFY_EXPRESSION, returnByValue: true }, 10000);
      const v = r.exceptionDetails ? null : r.result?.value;
      if (v?.attached) { result = v; break; }
    } catch { /* try next target */ } finally { cdp.close(); }
  }
  result.missingExpected = EXPECTED_MOUNTED.filter((id) => !result.mounted.includes(id));
  console.log(JSON.stringify(result, null, 2));
  return result.attached ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((c) => process.exit(c), (e) => { console.error(`verify: ${e.message}`); process.exit(1); });
}

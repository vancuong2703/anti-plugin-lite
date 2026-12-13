// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – lib/native-host.mjs nativeSource guard
const LOOPBACK_ORIGIN_RE = '^https?:\\/\\/(?:127\\.0\\.0\\.1|localhost|\\[::1\\])(?::\\d+)?$';

export function buildSource({ version, settings, rendererJs }) {
  const v = JSON.stringify(version);
  return `if (new RegExp(${JSON.stringify(LOOPBACK_ORIGIN_RE)}).test(location.origin) && window === window.top && globalThis.__agyLite?.version !== ${v} && globalThis.__agyLiteBootPending !== ${v}) {
globalThis.__agyLiteBootPending = ${v};
try {
globalThis.__agyLiteVersion = ${v};
globalThis.__agyLiteInitialSettings = ${JSON.stringify(settings)};
${rendererJs}
} catch (e) { delete globalThis.__agyLiteBootPending; throw e; }
}`;
}

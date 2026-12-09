// Official API origins of the built-in provider presets (lib/ai-provider.mjs PROVIDER_PRESETS and
// DEFAULT_BASE_URLS; renderer/features/panel.js shows the same presets, fetched from the sidecar).
// Saving a provider that points at one of these needs no confirmation: the key can only reach
// the vendor it was issued by. Local http presets (Ollama, LM Studio) are deliberately absent.
// tests/provider-presets.test.mjs fails if a new https preset is added without updating this list.
export const TRUSTED_PROVIDER_ORIGINS = Object.freeze([
  'https://api.openai.com',
  'https://api.anthropic.com',
  'https://generativelanguage.googleapis.com',
  'https://openrouter.ai',
  'https://api.deepseek.com',
  'https://api.groq.com',
]);

const TRUSTED = new Set(TRUSTED_PROVIDER_ORIGINS);

/**
 * True only for an https URL whose exact origin is in the list: no other scheme, no explicit
 * non-default port, no subdomain or suffix lookalike, and no userinfo anywhere in the URL.
 */
export function isTrustedProviderOrigin(url) {
  if (typeof url !== 'string' || !url || url.length > 2048 || url.includes('@')) return false;
  let u;
  try { u = new URL(url); } catch { return false; }
  if (u.protocol !== 'https:' || u.username || u.password || u.port !== '') return false;
  return TRUSTED.has(u.origin);
}

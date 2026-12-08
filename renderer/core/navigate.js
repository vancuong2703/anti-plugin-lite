// Navigation helpers: route to a conversation and jump to a turn inside it.
import { providerValues } from './bindings.js';
import { currentConversationId } from './conversation.js';

const NAVIGATOR = '[data-testid="conversation-navigator"]';
const USER_STEP = '[data-testid="user-input-step"]';

export async function navigateToConversation(router, id) {
  try {
    if (!router || typeof router.navigate !== 'function') throw new Error('no router');
    await router.navigate({ to: '/c/$cascadeId', params: { cascadeId: id } });
  } catch {
    globalThis.location.assign('/c/' + id);
  }
}

export function jumpToTurn({ stepIndexStart, turnNumber } = {}, doc = globalThis.document) {
  try {
    const nav = doc?.querySelector?.(NAVIGATOR);
    if (nav) {
      const ctx = providerValues(nav).find((v) => v && typeof v.jumpTo === 'function' && Array.isArray(v.turns));
      if (ctx) {
        const index = ctx.turns.findIndex((t) => t && t.startStepIndex === stepIndexStart);
        if (index >= 0) { ctx.jumpTo(index); return true; }
      }
    }
  } catch { /* fall through to DOM fallback */ }
  try {
    const steps = doc?.querySelectorAll?.(USER_STEP);
    const target = steps?.[(turnNumber ?? 0) - 1];
    if (target && typeof target.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'start' });
      return true;
    }
  } catch { /* not found */ }
  return false;
}

const DELAYS = [0, 150, 450, 1000];
const EXPIRE_MS = 8000;

export async function jumpAfterNavigate(hit, {
  router,
  doc = globalThis.document,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  getPath = () => doc?.location?.pathname ?? globalThis.location?.pathname,
} = {}) {
  const id = hit?.conversationId;
  if (id && currentConversationId(getPath()) !== id) {
    await navigateToConversation(router, id);
  }
  let elapsed = 0;
  for (let i = 0; elapsed < EXPIRE_MS; i++) {
    const at = i < DELAYS.length ? DELAYS[i] : elapsed + 1000;
    if (at > elapsed) await sleep(at - elapsed);
    elapsed = at;
    // Never jump in the previous conversation's DOM while the router is still switching.
    if (id && currentConversationId(getPath()) !== id) continue;
    if (jumpToTurn(hit, doc)) return true;
  }
  return false;
}

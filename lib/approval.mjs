// Approval broker: one entry point for every "may I?" question the sidecar asks the user.
// It tries the in-app card first (lib/cdp.mjs showInApp, rendered in an isolated world the page
// cannot script) and falls back to the native Windows dialog (lib/confirm.mjs confirmNative) when
// no usable isolated world exists (NO_INAPP). The anti-spam gate covers both paths.

export const NO_INAPP = 'NO_INAPP';
export const CHOICES_FULL = Object.freeze(['once', 'always', 'deny']);
export const CHOICES_ONCE = Object.freeze(['once', 'deny']);

export const APPROVAL_COOLDOWN_MS = 60_000;
export const APPROVAL_WINDOW_MS = 10 * 60_000;
export const APPROVAL_MAX_PER_WINDOW = 5;

const MAX_TITLE = 200;
const MAX_MESSAGE = 1000;
const MAX_DETAIL = 2000;
const MAX_KIND = 300;

// Control characters (except tab and newline) and bidi overrides/isolates/marks are replaced so a
// path, command or provider name cannot visually reorder the prompt.
const UNSAFE_RE = /[\x00-\x08\x0b-\x1f\x7f‎‏‪-‮⁦-⁩]/g;
const cleanText = (v, max) => (typeof v === 'string' ? v.replace(/\r\n?/g, '\n').replace(UNSAFE_RE, ' ').slice(0, max) : '');

const sameList = (a, b) => Array.isArray(a) && a.length === b.length && a.every((x, i) => x === b[i]);

/** Normalizes a request: known choice sets only, cleaned and capped text, lang 'vi' | 'en'. */
export function normalizeApprovalRequest(input = {}) {
  const r = input && typeof input === 'object' ? input : {};
  const kind = typeof r.kind === 'string' && r.kind ? r.kind.slice(0, MAX_KIND) : 'default';
  return {
    kind,
    title: cleanText(r.title, MAX_TITLE),
    message: cleanText(r.message, MAX_MESSAGE),
    detail: cleanText(r.detail, MAX_DETAIL),
    choices: sameList(r.choices, CHOICES_FULL) ? [...CHOICES_FULL] : [...CHOICES_ONCE],
    lang: r.lang === 'en' ? 'en' : 'vi',
  };
}

/**
 * Anti-spam gate (N2), shared by the broker and serializeConfirm:
 *  - one prompt at a time; a concurrent request is refused (no cooldown for that refusal);
 *  - after a deny (or an error/timeout) the same `kind` is refused for 60 s without a prompt;
 *  - at most 5 prompts in any rolling 10 minutes across all kinds.
 * `run(kind, fn)` calls fn() (which resolves to 'once' | 'always' | 'deny') or returns 'deny'.
 */
export function createPromptGate({
  now = Date.now, cooldownMs = APPROVAL_COOLDOWN_MS, windowMs = APPROVAL_WINDOW_MS, maxPerWindow = APPROVAL_MAX_PER_WINDOW,
} = {}) {
  let busy = false;
  const blockedUntil = new Map(); // kind -> time
  let shown = []; // prompt start times
  return {
    async run(kind, fn) {
      if (busy) return 'deny';
      const k = typeof kind === 'string' && kind ? kind.slice(0, MAX_KIND) : 'default';
      const t = now();
      if ((blockedUntil.get(k) ?? 0) > t) return 'deny';
      shown = shown.filter((x) => t - x < windowMs);
      if (shown.length >= maxPerWindow) return 'deny';
      shown.push(t);
      busy = true;
      let result = 'deny';
      try {
        const r = await fn();
        result = r === 'once' || r === 'always' ? r : 'deny';
      } catch { result = 'deny'; } finally { busy = false; }
      if (result === 'deny') blockedUntil.set(k, now() + cooldownMs);
      else blockedUntil.delete(k);
      return result;
    },
  };
}

const isNoInApp = (e) => e?.code === NO_INAPP || e?.message === NO_INAPP;

/** Native dialogs have no detail block: title, detail first (so it survives truncation), then message. */
export function nativeMessage(req) {
  return [`Agy Lite: ${req.title}`.trim(), req.detail, req.message].filter(Boolean).join('\n\n');
}

/**
 * createApprovalBroker({ showInApp, nativeConfirm, now }) -> { request(req) }
 *   request({ kind, title, message, detail, choices, lang }) -> Promise<'once'|'always'|'deny'>
 *   - showInApp(req) resolves to the user's choice; it rejects with NO_INAPP when the card cannot
 *     be shown (then nativeConfirm is used: true -> 'once', anything else -> 'deny');
 *   - any other in-app failure is a 'deny' (never a second prompt);
 *   - an answer outside req.choices is a 'deny'.
 */
export function createApprovalBroker({
  showInApp = null, nativeConfirm = null, now = Date.now,
  cooldownMs = APPROVAL_COOLDOWN_MS, windowMs = APPROVAL_WINDOW_MS, maxPerWindow = APPROVAL_MAX_PER_WINDOW,
} = {}) {
  const gate = createPromptGate({ now, cooldownMs, windowMs, maxPerWindow });

  async function native(req) {
    if (typeof nativeConfirm !== 'function') return 'deny';
    try {
      return (await nativeConfirm({ title: 'Agy Lite', message: nativeMessage(req), kind: req.kind })) === true ? 'once' : 'deny';
    } catch { return 'deny'; }
  }

  async function ask(req) {
    if (typeof showInApp === 'function') {
      try {
        const r = await showInApp({ ...req, choices: [...req.choices] });
        return req.choices.includes(r) ? r : 'deny';
      } catch (e) {
        if (!isNoInApp(e)) return 'deny';
      }
    }
    return native(req);
  }

  return {
    request(input) {
      const req = normalizeApprovalRequest(input);
      return gate.run(req.kind, () => ask(req));
    },
  };
}

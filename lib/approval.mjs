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

export const APPROVAL_MAX_QUEUE = 3;
export const APPROVAL_MAX_QUEUE_WAIT_MS = 120_000;
export const APPROVAL_MIN_DISPLAY_MS = 10_000;
export const ACTION_MAX_PER_WINDOW = 30;

/** Kinds whose deny starts a 60 s cooldown: the one-off questions the page can trigger at will. */
export const isCooldownKind = (k) => k === 'permission' || k === 'path' || k === 'cwd' || k.startsWith('provider:');
/** Per-action questions (T2: `action:<workspaceRoot>:<write|exec>`), asked by the external model's tools. */
export const isActionKind = (k) => k.startsWith('action:');

/**
 * Anti-spam gate (N2), shared by the broker and serializeConfirm:
 *  - one prompt on screen at a time. Further requests wait in FIFO order, at most `maxQueue`
 *    (3) of them; beyond that a request is refused at once. A waiting request is checked against
 *    the rules below only when its turn comes (so a deny just before it can cool it down);
 *  - cooldown: after a deny (or an error/timeout) a request of the same kind is refused for 60 s
 *    without a prompt. Only for kinds 'permission', 'provider:<origin>', 'path' and 'cwd';
 *  - cap: at most 5 prompts in any rolling 10 minutes across all kinds except 'action:*';
 *  - 'action:*' kinds (one question per file write / command of the external model) have no
 *    cooldown and do not count towards the cap above; they have their own cap of 30 prompts in
 *    any rolling 10 minutes.
 * `run(kind, fn)` calls fn() (which resolves to 'once' | 'always' | 'deny') or returns 'deny'.
 */
export function createPromptGate({
  now = Date.now, cooldownMs = APPROVAL_COOLDOWN_MS, windowMs = APPROVAL_WINDOW_MS, maxPerWindow = APPROVAL_MAX_PER_WINDOW,
  maxQueue = APPROVAL_MAX_QUEUE, maxQueueWaitMs = APPROVAL_MAX_QUEUE_WAIT_MS, maxActionsPerWindow = ACTION_MAX_PER_WINDOW,
} = {}) {
  let busy = false;
  const queue = []; // { resolve, enqueuedAt, timer } of waiting requests, FIFO
  const blockedUntil = new Map(); // kind -> time
  let shown = []; // prompt start times (non-action kinds)
  let shownActions = []; // prompt start times (action:* kinds)

  const next = () => {
    while (queue.length) {
      const entry = queue.shift();
      if (entry.timer) clearTimeout(entry.timer);
      if (maxQueueWaitMs > 0 && now() - entry.enqueuedAt >= maxQueueWaitMs) {
        entry.resolve(false);
        continue;
      }
      entry.resolve(true);
      return;
    }
    busy = false;
  };

  async function turn(k, fn, waitedMs) {
    // busy is true here and stays true until next() hands over or clears it.
    try {
      const t = now();
      const action = isActionKind(k);
      if (!action && (blockedUntil.get(k) ?? 0) > t) return 'deny';
      if (action) {
        shownActions = shownActions.filter((x) => t - x < windowMs);
        if (shownActions.length >= maxActionsPerWindow) return 'deny';
        shownActions.push(t);
      } else {
        shown = shown.filter((x) => t - x < windowMs);
        if (shown.length >= maxPerWindow) return 'deny';
        shown.push(t);
      }
      let result = 'deny';
      try {
        const r = await fn(waitedMs);
        result = r === 'once' || r === 'always' ? r : 'deny';
      } catch { result = 'deny'; }
      if (result === 'deny' && isCooldownKind(k)) blockedUntil.set(k, now() + cooldownMs);
      else if (result !== 'deny') blockedUntil.delete(k);
      return result;
    } finally {
      next();
    }
  }

  return {
    async run(kind, fn) {
      const k = typeof kind === 'string' && kind ? kind.slice(0, MAX_KIND) : 'default';
      const enqueuedAt = now();
      if (busy) {
        if (queue.length >= maxQueue) return 'deny';
        const granted = await new Promise((resolve) => {
          const entry = { resolve, enqueuedAt, timer: null };
          if (maxQueueWaitMs > 0 && Number.isFinite(maxQueueWaitMs)) {
            entry.timer = setTimeout(() => {
              const idx = queue.indexOf(entry);
              if (idx >= 0) {
                queue.splice(idx, 1);
                resolve(false);
              }
            }, maxQueueWaitMs);
            entry.timer.unref?.();
          }
          queue.push(entry);
        });
        if (!granted) return 'deny';
      } else {
        busy = true;
      }
      const waitedMs = Math.max(0, now() - enqueuedAt);
      return turn(k, fn, waitedMs);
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
  maxQueueWaitMs = APPROVAL_MAX_QUEUE_WAIT_MS, minDisplayMs = APPROVAL_MIN_DISPLAY_MS,
} = {}) {
  const gate = createPromptGate({ now, cooldownMs, windowMs, maxPerWindow, maxQueueWaitMs });

  async function native(req, timeoutMs) {
    if (typeof nativeConfirm !== 'function') return 'deny';
    try {
      const opts = { title: 'Agy Lite', message: nativeMessage(req), kind: req.kind };
      const res = timeoutMs !== undefined ? await nativeConfirm(opts, { timeoutMs }) : await nativeConfirm(opts);
      return res === true ? 'once' : 'deny';
    } catch { return 'deny'; }
  }

  async function ask(req, waitedMs) {
    // N3: queued page-RPC prompts share the 120 s budget (< 130 s renderer timeout) so a card
    // never appears after the UI already gave up with TIMEOUT.
    let timeoutMs;
    if (!isActionKind(req.kind) && waitedMs > 0 && maxQueueWaitMs > 0) {
      const remaining = maxQueueWaitMs - waitedMs;
      if (remaining < minDisplayMs) return 'deny';
      timeoutMs = remaining;
    }
    if (typeof showInApp === 'function') {
      try {
        const payload = timeoutMs !== undefined
          ? { ...req, choices: [...req.choices], timeoutMs }
          : { ...req, choices: [...req.choices] };
        const r = await showInApp(payload);
        return req.choices.includes(r) ? r : 'deny';
      } catch (e) {
        if (!isNoInApp(e)) return 'deny';
      }
    }
    return native(req, timeoutMs);
  }

  return {
    request(input) {
      const req = normalizeApprovalRequest(input);
      return gate.run(req.kind, (waitedMs) => ask(req, waitedMs));
    },
  };
}

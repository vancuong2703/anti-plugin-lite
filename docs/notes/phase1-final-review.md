# Final whole-branch review: Agy Lite Phase 1 (feat/p1-core-ui, e98efb8..7be4a5f)

Reviewer: final code reviewer (single pass, no subagents). Method: superpowers code-reviewer template.
Scope: I read every source file at HEAD 7be4a5f: lib/*, sidecars/host/*, renderer/core/*, renderer/features/*, renderer/settings-ui.js, scripts/install|uninstall|verify|build, tools/measure-ram.ps1. I checked the tests by name and setup and ran `npm test`, which passed 122/122. I skipped the body of renderer/i18n/vi-dict.js because it is generated. I did not run anything that touches the live app or ~/.gemini.

## Verdict

**Ready after fixes.** No Critical findings. There are 3 Important findings. All are small, local fixes, roughly 5–30 lines each. I1 must land before Phase 2 adds file or CLI RPC methods, and fixing it now is cheaper.

Counts: Critical 0 · Important 3 · Minor 11.

## Strengths

- **The RPC surface is small and closed.** Methods are looked up with `Object.hasOwn` (lib/rpc.mjs:19), so prototype keys are unreachable. Every id is checked against the spec regex three times: in rpc, session and database. `settings.set` validates both keys and value types. Replies are built with `JSON.stringify(JSON.stringify(payload))`, so no page data can be injected into the reply expression (lib/cdp.mjs:85-88).
- **Constraints I verified:**
  - The DB is opened `readOnly: true` plus `PRAGMA query_only=1` (lib/database.mjs:247-248).
  - Writes happen only to plugin_data/agy-lite, config.json and launcher-state, never to conversations/ or brain/.
  - config.json is backed up before every write, on both install and uninstall (lib/config.mjs:25-35).
  - The only network calls are `http://127.0.0.1:<port>/json/list` and the CDP WebSocket. See M1 for a hardening gap.
  - Tests use temp homes and fake runners. No test calls `agyPaths()` without args.
- **The injection guard is correct.** The bundle runs only on an https loopback origin, in the top window, once per version, with a pending flag (lib/bundle.mjs:6). `boot()` disposes the previous version's instance. Registry, ticker, capability loop, observers and title badge all unmount cleanly.
- **Each feature restores what it changes:**
  - i18n restores text and attributes only if they are still its own value.
  - turn-timing restores label, title, cursor and listener.
  - unread-badge strips its badge.
  - composer-bar and panel remove their nodes and styles.
- **Resilience is designed in.** Missing capabilities disable only the dependent features, and the first apply never waits on capabilities (fix from T6). The slow capability loop fixes the T8 PRIORITY carry. The installer tolerates locked files (T14).

## Critical

None.

## Important

### I1. The CDP binding answers calls from any execution context in the page (ledger PRIORITY item)
- **Where:** lib/cdp.mjs:90-108 (`onBinding`), lib/cdp.mjs:122 (`Runtime.addBinding` without a context restriction).
- **What's wrong:** `Runtime.addBinding({name})` installs `__agyLiteHost` in every execution context of the target. That includes same-process iframes: about:blank, srcdoc, data: and sandboxed frames that render model or web content. `onBinding` never checks `params.executionContextId`, and the reply is evaluated in that same context.
- **Failure scenario:** Any script running in such a frame can do this:
  1. Define its own `globalThis.__agyLiteReceive`.
  2. Call `__agyLiteHost('{"id":1,"method":"session.state","params":{"id":"<uuid>"}}')`.
  3. Receive the parsed conversation: every turn's full prompt text and tool command lines.

  The same frame can call `settings.set` to flip any setting, including `enabled:false`. Today the impact is limited, because conversation ids are UUIDs and the methods are read-only. In Phase 2 the same channel is planned to carry file-path RPC, export, the importer writer and `agy` CLI execution (spec §7, §8). At that point this becomes Critical.
- **Fix (about 15 lines):**
  - Before `Runtime.enable`, subscribe to `Runtime.executionContextCreated`, `Runtime.executionContextDestroyed` and `Runtime.executionContextsCleared`.
  - Keep a `Set` of allowed context ids where `ctx.auxData?.isDefault && ctx.auxData.frameId === target.id` (for a page target, the main frame id equals the target id) and `ctx.origin` matches `LOOPBACK_ORIGIN_RE`.
  - In `onBinding`, drop the call without replying if `executionContextId` is not in the set.
  - Add a cdp test: a call from context 8 (non-main) gets no dispatch and no reply.

### I2. On the reload path, features can mount before `<body>` exists, then get disabled for the whole session
- **Where:** renderer/index.js:51 (first `registry.apply` right after one RPC round trip), renderer/features/i18n-vi.js:225-226 (`scan(document.body)` and `observer.observe(document.body, …)`), renderer/core/features.js:38-46 (3 retries back-to-back, then dead for the session), renderer/features/unread-badge.js:82 (`querySelector('title')` may be null).
- **Failure scenario:** `Page.addScriptToEvaluateOnNewDocument` runs the bundle when the document is created, before parsing.
  1. The window reloads (Ctrl+R, app reload after sign-in, renderer crash recovery). `boot()` then awaits only one `settings.get` round trip, which takes a few ms, before mounting.
  2. If the HTML parser is still in `<head>`, for example blocked on a classic `/main.js`, `document.body` is null.
  3. i18n-vi's `scan(null)` throws a TypeError. The registry retries 3 times in the same microtask and marks it `unavailable: error` until the next reload.
  4. unread-badge mounts without its `<title>` observer, so the app's title updates silently drop the badge.

  Live acceptance only exercised the `Runtime.evaluate` path on an already-loaded page, so this path is unverified.
- **Fix (2 lines):** In `boot()`, before the first `registry.apply`, add `if (document.readyState === 'loading') await new Promise(r => document.addEventListener('DOMContentLoaded', r, { once: true }));`. Optionally, let `apply()` retry a failed mount on a later apply instead of 3 times back-to-back (the T6 deferred minor).

### I3. Turn-timing pairs DOM turns with session turns by position; on long conversations the positions differ
- **Where:** renderer/features/turn-timing.js:88-93 (`state.turns[i]` for the i-th DOM user step), lib/session.mjs:38-50 (transcripts over 8 MiB are parsed from the last 4 MiB only), lib/session.mjs:138 (user inputs with "stream was interrupted" content are skipped).
- **Failure scenario (from combining T3 and T13):**
  - A long agent session's transcript.jsonl passes 8 MiB. Tool outputs make this common.
  - `turns[0]` is then some mid-conversation turn, but the DOM's first `user-input-step` is the real turn 1.
  - Every "Worked for" label shows another turn's duration and completion tooltip. DOM turns past `turns.length` get nothing.
  - One interrupted-stream prompt shifts every later label by one.
  - If the app ever virtualizes early turns, the same mismatch happens (T13 deferred note).
  - Nothing signals the error. The user sees plausible but wrong numbers.
- **Fix:**
  - Have `parseSession` return the starting turn number of the window (`firstTurnOrdinal`, or `truncated: true`). Keep interrupted inputs as turns with `status:'error'` instead of dropping them.
  - Or, in turn-timing, align from the end: DOM group i maps to `turns[turns.length - groups.length + i]`, and mismatched counts at the head are skipped.
  - Add a test with a transcript larger than 8 MiB, or with an injected window offset.

## Minor

### M1. The WebSocket URL from /json/list is used without checking it (fix before merge: cheap, and it enforces a binding constraint in code)
- **Where:** lib/cdp.mjs:29, :111.
- **Scenario:** DevToolsActivePort is stale after a launch without the flag, and another local process now owns that port. That process can return a target whose `url` passes `isHubTarget` but whose `webSocketDebuggerUrl` points off-host. The sidecar would then open an outbound socket, push the bundle, and serve RPC to it.
- **Fix:** Require `new URL(wsUrl)` to be `ws:`, hostname `127.0.0.1` or `localhost`, and the same port. Otherwise skip the target.

### M2. The slow capability loop ignores visibility and runs forever while any capability is missing (ledger T11 item, called PRIORITY in the brief)
- **Where:** renderer/core/bindings.js:77-82.
- **Cost:** Every 5 s, one `querySelector` and a walk over about 100 fiber providers, only while a capability is missing. That is negligible CPU and no RAM growth, but it breaks spec §6.3 ("one setInterval… only when visible").
- **Fix:** Drive `step()` from `ticker.subscribe` every Nth tick. The ticker is already gated on visibility, and the loop's own timer goes away. Alternatively, skip when `document.visibilityState === 'hidden'`.
- **Triage:** Can wait.

### M3. The `session.state` reply size is unbounded and carries data Phase 1 never uses
- **Where:** lib/session.mjs:142 (full `prompt` text per turn), lib/cdp.mjs:85-87.
- **What happens:** The request is capped at 512 KB, but the reply is not. While an agent runs, the stamp changes on almost every tick. Each change re-sends every turn's full prompt: pasted logs of 50 turns × 20 KB come to about 1 MB every 2 s. It is double-encoded into a `Runtime.evaluate` expression and parsed twice in the renderer.
- **Fix:** Truncate `prompt` (for example to 200 chars), or drop it until a feature needs it. This feeds R8, the sidecar sub-budget.

### M4. Session consumers ignore which conversation the state belongs to
- **Where:** renderer/features/turn-timing.js:85, :118-119; renderer/features/composer-bar.js:161-164.
- **What happens:**
  - After switching conversations, the first tick runs turn-timing with the previous conversation's state, before the new RPC answers. Labels and context % flash wrong values.
  - If the new conversation's state is `null`, `apply()` returns early without restoring the old records.
- **Fix:** The watcher already emits `(state, id)`. Ignore state whose id is not `currentConversationId(location.pathname)`, and restore all records when the state is null.

### M5. Escape closes the panel and also reaches the app
- **Where:** renderer/features/panel.js:257.
- **What happens:** The capture-phase keydown handler does not call `stopPropagation()`, so the app also acts on the same Escape.
- **Fix:** Call `ev.stopPropagation()` when the overlay is open.

### M6. The injected UI stays after the sidecar stops or the plugin is disabled or uninstalled while the app runs
- **Where:** sidecars/host/main.mjs:25, scripts/uninstall.mjs:37.
- **What happens:** On Windows the sidecar is usually terminated without a signal, so the page keeps its features until reload. Then `session.stamp` RPC times out every 15 s. The uninstall message does not ask the user to reopen Antigravity.
- **Fix:** Add "Hãy mở lại Antigravity" to the uninstall message. Optionally, have `shutdown` evaluate `globalThis.__agyLite?.dispose()` on a best-effort basis.

### M7. Some English and raw codes show in the Vietnamese UI
- **Where:** renderer/features/panel.js:180 shows `"<feature-id>: thiếu error"`; :145 shows raw codes such as `Lỗi: TIMEOUT` and `INVALID_VALUE:x`.
- **Fix:** Map codes to Vietnamese (`error` → `lỗi khi khởi động`), and show Vietnamese feature names.

### M8. Turn-timing saves the i18n-translated label as the "original"
- **Where:** renderer/features/turn-timing.js:107.
- **What happens:** i18n-vi mounts first and has already translated "Worked for …" (WORKED_RE matches `Đã xử lý`). After turning both features off, the label stays in Vietnamese until React re-renders it.
- **Triage:** Cosmetic, can wait.

### M9. A bare `--home` falls back to the real home folder (ledger T7; fix before merge: 1 line, protects the "tests never touch ~/.gemini" constraint)
- **Where:** scripts/install.mjs:14-15, scripts/uninstall.mjs:10-11.
- **What happens:** `argv[homeIdx+1]` is undefined, so `agyPaths` uses its default of `os.homedir()`.
- **Fix:** Throw if `--home` has no value.

### M10. `Runtime.enable` streams every console event to the sidecar and makes V8 keep logged arguments
- **Where:** lib/cdp.mjs:121.
- **What happens:** This is needed for `bindingCalled`, and it matches Powertools. The cost was within the measured +5 MB renderer delta.
- **Fix:** If renderer RAM grows later, consider periodic `Runtime.discardConsoleEntries`. Can wait.

### M11. `enableLite` has small correctness gaps
- **Where:** lib/config.mjs:3-14.
- **What happens:**
  - It reports "Đã tắt agy-powertools" even when Powertools was already off (ledger T14).
  - It overwrites any existing `plugins['agy-lite']` object.
  - An array `plugins` silently loses the entry when serialized.
- **Fix:** Push to `changed` only if `pt.enabled !== false`. Merge the agy-lite entry. Treat an array as `{}`.
- **Triage:** Can wait.

## Deferred-minor triage (from progress.md)

| Ledger item | Decision | Reason |
|---|---|---|
| T4 PRIORITY: binding reachable from any frame context (cdp.mjs onBinding) | **Fix before merge**: I1 | Data read plus settings write from untrusted frames; becomes Critical once Phase 2 RPCs land |
| T11 (brief PRIORITY): slow capability loop not paused when hidden / runs forever if store never resolves | Can wait: M2 | Negligible cost; fold into the ticker when convenient |
| T6: 3-failure feature dead forever; mount retries back-to-back | Fix together with I2 (the readiness wait is the must-have; spreading retries is optional) | Back-to-back retries turn a transient DOM-not-ready into a session-long outage |
| T13: turns index mapping assumes no virtualized early turns | **Fix before merge**: I3 | Same root cause as the >8 MiB transcript window; wrong data shown silently |
| T7: bare `--home` falls back to real home | **Fix before merge**: M9 | One line; guards a binding constraint |
| T4: payload cap counts UTF-16 chars not bytes | Can wait | Worst case about 1.5 MB, harmless |
| T4: unparseable id → no reply | Can wait | Caller times out after 15 s |
| T4: stop() during in-flight attach leaks client | Can wait | stop() is followed by process.exit |
| T4: bundle throw after partial side effects retried every pollMs | Can wait | Only module-level throws reach this path; boot errors are async |
| T4: rpc default version hardcoded | Can wait | main.mjs always passes the version |
| T4: re-attach/slow-poll tests thin; connectCdp untested | Can wait | Add with I1's tests if convenient |
| T1: paths relative fallback when APPDATA missing | Can wait | APPDATA is always set on Windows |
| T1: tmp cleanup on rename failure | Can wait | A leftover settings.json.tmp is harmless |
| T2: unused checkpoint decoders | Can wait | Dead code only |
| T2: cached DB object returned by reference | Can wait | I found no caller that mutates it |
| T2: corrupt DB not cached | Can wait | Re-read only when the stamp changes |
| T3: no compaction handling; ID regex duplicated | Can wait | Context uses the latest generation; duplication is cosmetic |
| T6: unavailable() stale entries for disabled features | Can wait | Fixed by "drops entries of switched-off features" (test present) |
| T6: same-version re-eval duplicates instance | Can wait | Blocked by the bundle guard and pending flag |
| T6: dispose leaves RPC timers | Can wait | Timers expire harmlessly within 15 s |
| T6: conversation regex unanchored | Can wait | Only pathname is passed in |
| T6: watcher first poll while hidden | Can wait | One RPC |
| T6: no live settings re-apply | Resolved | `applySettings` in index.js:45-48 |
| T6: trigger never appears → apply never runs (CARRY T8) | Resolved | Fallback onCaps in bindings.js |
| T6: watchCapabilities promise has no .catch | Can wait | Nothing inside throws; at worst a console warning |
| T6: registry.apply idempotence on second call unverified | Can wait | Covered indirectly by the re-mount tests |
| T7: duplicate Desktop/OneDrive paths | Can wait | SET_SCRIPT is idempotent |
| T7: .bak files accumulate | Can wait | Small files |
| T7: enableLite array/overwrite edge cases | Can wait | M11 |
| T7: parse config before touching installDir | Can wait | No data loss; plugin files just update first |
| T7: launcher-state not deleted / not cleared after revert; stale added entries dropped silently | Can wait | Edge cases around Powertools reinstalls; fix in a later installer pass |
| T7: test gaps (backup equality, non-lite keys) | Can wait | Backup equality is now tested in the uninstall test |
| T8: no boot()/applySettings test; panel DOM untested | Can wait (add a boot test with I2's fix if cheap) | Covered by live acceptance |
| T8: verify.mjs connect outside try | Can wait | Rejection is caught by main's handler |
| T8: entry lacks Enter/Space keydown | Resolved | Entry is now a `<button>` |
| T8: single sidebar selector | Resolved / can wait | Settings-button anchor plus sidebar fallback |
| T8 PRIORITY: watchCapabilities stops after 30 attempts | Resolved | Slow loop (T11); see M2 for its own cost |
| T9: dead powertools completion rule; brittle @layer test | Can wait | Cosmetic |
| T10: months unused; flush/observer path untested; rescan of queued descendants; prune only >3000; linkMenuPairs not ported | Can wait | Performance is fine per RAM measurement |
| T10: dist/renderer.js about 274 KB | Can wait | Renderer delta measured at +5 MB |
| T10: replace-template word not regex-escaped | Can wait | Dictionary is trusted data |
| T11: fallback onCaps leaves reported=null → redundant re-apply | Can wait | One extra idempotent apply |
| T11: model label = trigger textContent unverified live | Can wait | User's manual test OK |
| T12: store.subscribe unguarded; nextUnread not fully in try | Can wait | A throw becomes a mount failure, which is visible in the unavailable list |
| T12: empty summaries resets running history | Can wait | Could miss one unread transition |
| T12: user stop while unfocused raises badge | Can wait | Same as the reference behaviour |
| T12: real-time sleeps in test | Can wait | About 1 s test time |
| T13: findLabel first matching span; rec.text captured once; toolToggle on→off untested | Can wait | Live check OK; see M8 |
| T14 install fix: lstatSync ENOENT race; mid-file import; dead EBUSY stub | Can wait | Low risk |
| T14: uninstall config I/O uses fs not fsImpl | Can wait | Test-injection only |
| T14: "Đã tắt agy-powertools" printed when already disabled | Can wait | M11 |
| R8: sidecar 69–70 MB vs 50 MB sub-budget | Can wait (must be done before Phase 2 per R8) | User's total target of 100 MB is met (+69 MB); M3 helps |

## Declined to judge

- **The `--remote-debugging-port=0` exposure added to shortcuts.** The spec requires it and Powertools does the same, so it is a product decision, not an implementation defect.
- **`service.retrieveUserQuotaSummary({forceRefresh:false})` every 60 s while visible.** This is the app's own API client making its own request. Agy Lite code makes no outbound connection.
- **Turn-timing rewriting `textContent` of a React-managed span.** React could lose later updates to that node. The label is only rewritten for completed turns, and the live test was OK.
- **Capability references (service, store) never refreshed after a React remount.** Not observed live, and nothing in the spec covers it.
- **Spec §6.2 items not built:** the `/main.js` declared-name cache and `Target.setDiscoverTargets`. The plan replaced them with a 30 s slow poll, a reasonable simplification.
- **Body of renderer/i18n/vi-dict.js.** Generated data.
- **Sidecar RAM sub-budget.** Ruled on in R8 and accepted by the user; listed in the triage table only.

## Recommendations

1. Land I1, I2, I3, M1 and M9 as one fix round. Each comes with a unit test: non-main context rejected; boot waits for DOMContentLoaded; turn-timing alignment with a truncated `turns`; ws URL validation; bare `--home` throws.
2. Before Phase 2 adds RPC methods, add a per-method parameter schema next to `checkId`, for example path allow-listing for open-with and import. That keeps the RPC table the single place where input is validated.
3. Fold the R8 RAM work and M3 (prompt truncation) into the first Phase 2 task, before new sidecar features land.

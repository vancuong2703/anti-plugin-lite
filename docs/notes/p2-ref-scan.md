# P2 reference scan: agy-powertools (read-only)

Root: `C:\TOOL\anti-mode-frontend\.ref\agy-powertools` (v2.19.21). Paths below are relative to `lib/` unless noted.

## 1. transcript-search.mjs (380 lines)

Imports: `node:fs` (sync + promises), `node:timers/promises` (setImmediate), `./session-parser.mjs` (`getAppDataDir`). No other lib modules.

Exports:
- `isValidConversationId(id): boolean` (L13), regex `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`.
- `searchTranscripts(query, options={}): Reply` (L275, sync).
- `searchTranscriptsAsync(query, options={}): Promise<Reply>` (L319, budget default 2500 ms, batches of 16 stat calls, yields to loop).

Options: `appDataDir`, `scope` ('all'|'text'|'code'), `conversationIds` (whitelist, max 500), `excludeIds`, `maxConversations` (250), `maxResults` (40, hard cap 100), `maxPerConversation` (3), `maxFileBytes` (8 MiB), `tailBytes` (4 MiB), `budgetMs` (async only).

What it searches: ONLY `<appDataDir>/brain/<convId>/.system_generated/logs/transcript.jsonl` (L157). It does NOT read DB steps or `transcript_full.jsonl`. Query must be >=2 chars or contain non-ASCII (L133). Case-insensitive; matches also the JSON-escaped forms of the needle (L30-38).

Matching sources by step type (L93-128):
- `USER_INPUT`: text inside `<USER_REQUEST>...</USER_REQUEST>` -> kind `prompt`, or fenced code block -> `code`.
- `PLANNER_RESPONSE`: `tool_calls[].args.CommandLine` when tool name contains `run_command` -> kind `command`; `content` -> `response` or fenced `code`.
- `GENERIC` with "Command output:" marker -> kind `output`.

Result shape (per hit, L255-265):
```js
{
  conversationId: "a1b2c3",
  fallbackTitle: "Fix login bug",     // first line of first user prompt, max 80 chars, or '会话'
  turnNumber: 3,                      // 1-based USER_INPUT count
  stepIndexStart: 14,                 // step_index of turn's USER_INPUT
  stepIndex: 17,                      // step_index of matching step
  kind: "code",                       // prompt|response|code|command|output
  snippet: "…return foo(bar)…",       // ~200 chars, ellipsis when trimmed
  matchIndex: 1, matchLength: 3,      // offsets inside snippet
  copyText: "…first 600 chars…",      // '' for prompt/response
  timestampMs: 1765190000000          // step.created_at or file mtime
}
```
Reply: `{ query, scope, results: [], scannedConversations, truncated }`. Results are newest-first (`matches.reverse()` in `addMatches`, L272).

Ranking: none beyond recency. Conversations sorted by transcript mtime desc (L168); per conversation keeps the last `maxPerConversation` matches (L254, `shift()`), then reversed to newest-first.

Limits: skip files > `maxFileBytes`, reading only the last `tailBytes` (L224) plus a prefix scan (`scanTranscriptPrefix`, L189-220) to count turn numbers. Incremental chunked reads via a generator (`scanTranscript`, L222). Size: 380 lines.

## 2. Subagents

### subagents.mjs (96 lines)
Imports: `./pricing.mjs` (`estimateCost`) only.
Exports:
- `shortSubagentModel(label=''): string` (L5). Maps e.g. "Gemini 4 Carbon (High)" -> "4 Carbon"; "claude-sonnet-5-5" -> "Sonnet 5.5"; '未知模型' -> ''.
- `estimateRequestsCost(requests=[], rates=[], options={}): number|null` (L33).
- `summarizeSubagentSession(parsed, rates=[], options={}): Summary|null` (L46).
- `aggregateSubagentTotals(entries=[]): Totals` (L63) - sums `telemetry` fields, computes `cacheHitPercent`, `costUsd`.

Summary shape:
```js
{ conversationId, modelName: "Claude Sonnet 5.5", shortModel: "Sonnet 5.5",
  contextWindow: { usedTokens, inputTokens, cacheReadTokens, outputTokens, models: [...] },
  telemetry: { requestCount, errorCount, toolCount, stepCount, totalTokens, inputTokens,
               cacheReadTokens, outputTokens, cacheHitPercent, tps, peakTps, ... },
  costUsd: 0.0123 | null }
```
`telemetry`/`contextWindow` are produced by `parseSessionData` (session-parser.mjs L313; return at ~L630-653).

### RPC `subagents.stats` dispatch
- `lib/native-host.mjs` L1363-1412 (`request.method === 'subagents.stats'`). Input `{conversationIds: string[]}` (validated regex, dedup, max 64). Output `{ items: { [id]: Summary } }`.
- SSH path: `lib/ssh-remote.mjs` L415 (`req.method === 'subagents'`), L892-893 (`call(host,'subagents',...)`).
- Local: `parseSessionData(id,{includeSessions:false,strict:true})` with a 1024-entry cache keyed by `conversationStateFilesStamp` + pricing stamp (L1376-1400). Items with zero steps/requests/context are dropped.
- Renderer caller: `lib/native-ui.js` L4931 (batches up to 64 pending ids, per-id signature cache).

### native-client.js `subagents(conversationId, activeChildren)` L1113-1140 (+ helpers)
Finds children from Redux-like store `store().getState().trajectorySummaries.summaries` (`store()` L~30-31 via `providers`).
- Candidate parent link (`parentIdOfSummary`, L425-436): first of `trajectoryMetadata.parentConversationId`, `entry.parentConversationId`, `trajectoryMetadata.parentCascadeId`, `entry.parentCascadeId`, `baseTrajectoryIdentifier.identifier.value` (entry or meta).
- Root link: `trajectoryMetadata.rootConversationId` or `entry.rootConversationId`.
- `belongs(id)` (L1118-1127) walks parent chain up to depth 8.
- Live children from `collectActiveChildren(state, cid)` (L570): active executions, `rootId`, `anonymous`, `isSideQuestion` flags. Children with `child.rootId === conversationId` get stubbed in summaries.
- Output per subagent (L1131-1139): `{ id, parentId, depth, typeName, role, title, status: 'running'|'stopping'|'killed'|'done', isSideQuestion?, stepCount, createdAtMs, lastModifiedAtMs }`. Sorted by depth, createdAt, id.
- Brain folders are NOT used for discovery; they are used only for stats (`brain/<id>/...`).
- Stats (model, context, tokens, cost) come from the server RPC above, not from `subagents()`.

### Pricing table: `lib/pricing.mjs`
- Constants at L5-15: `SOURCE` (AI Studio pricing), `baseline` array for `gemini-4-carbon`, `gemini-4-argon` (with `until:'2026-12-01'`, `next` = standard rate), `gemini-4-neon`, `gemini-4-hydrogen`; `partnerBaseline` for `claude-opus-5-5`, `claude-sonnet-5-5` (input/output/cache/cacheWrite per 1M tokens USD).
- Format: `{ model, input, cache, output, cacheWrite?, until?, next?: {input,cache,output}, source, verifiedAt }`. USD per million tokens.
- Key mapping: `pricingKey(request)` L17-32; `modelKey(label)` L16. Longest-prefix match in `resolveActiveRate` (L43-57).
- `resolveRate(rate, {pricingMode, date})` L34 (promo vs standard).
- `estimateCost(request, rates, options)` L59: `(inputTokens*input + cacheReadTokens*cache + outputTokens*output)/1e6`, ignores cacheWrite.
- Store: `createPricingStore(directory, {home, env, fetcher})` L158 (fetches official pages, cached JSON); `parseOfficialPricing` L83, `parsePartnerPricing` L108.
- Imports: `node:fs`, `node:path`, `./atomic-fs.mjs`, `./proxy.mjs`.

## 3. Markdown export (session-parser.mjs)

- `buildExportFilename(title, conversationId='', now=new Date()): string` L737 -> `<sanitized-title>-<timestamp>.md`.
- `formatConversationMarkdown(parsed, {includeTools, includeThinking, title, now}): string` L866-950. Input = output of `parseSessionData` (`parsed.turns`).
- `exportConversationMarkdown(conversationId, {includeTools=false, includeThinking=false, title='', now, appDataDir}={}): {ok, filename, markdown, turnCount}` L1000-1055. Reads `transcript.jsonl` then `transcript_full.jsonl` (`hydrateTruncatedSteps` L265), calls `parseSessionData(..., {strict:true, includeTranscriptContent:true, transcriptSteps})`. Throws codes `INVALID_CONVERSATION_ID`, `EMPTY_CONVERSATION`. Max read 32 MiB (L952).
- Helpers: `wrapCodeFence` L744, `formatInlineCode` L755, `closeUnbalancedFences` L766, `collectTurnAssistantMessages` L786, `collectTurnThinking` L800, `formatToolCallSummary` L819, `formatTurnStatsLine` L842, `readExportTranscript` L969, `parseExportSteps` L988.

Save path (renderer, no RPC for saving):
- RPC `session.exportMarkdown` (`native-host.mjs` L1339-1370; params `{conversationId, includeTools, includeThinking, title}`; reply `{ok, filename, markdown, turnCount}`).
- Modal `ExportMarkdownModal({conversationId,title,onClose})` `native-ui.js` L5538; calls `request('session.exportMarkdown')` at L5650; `downloadMarkdownFile` L5592-5608 creates a Blob + `<a download>` and clicks it. Also `copyMarkdownText` (copy to clipboard). No `showSaveFilePicker` is used. Opened by `openExportMarkdownModal(id)` L8165.
- Menu insertion: `extendedMenu` wraps the global menu hook (`globalThis[lHc]`, L8195-8215). It adds `{id:'agy-native-export-md', testId:'agy-export-markdown-menu-item', label:'导出 Markdown' / 'Export Markdown'}` before the item with `id==='split'` (fallback index 3). Archived fallback menu at L9121/L9132.

## 4. analytics.mjs usageDashboard / requestEvents

- `requestEvents(database, conversationId, generationOwners, generationSpeeds)` L14-~90: maps a parsed DB (`database.generations`, `database.times`, `database.workspace`) to request events `{timestampMs, role, inputTokens, cacheReadTokens, outputTokens, ttftMs, tps, ...}`. Filters generations with any model/error/tokens.
- `usageDashboard(appDataDir, {force, refreshActive, maxAgeMs}={})` L246: scans `<dataDir>/conversations/*.db` (regex `^[\w-]+\.db$`, L121) across dirs from `resolveUsageDataDirs` (L90; `antigravity-cli` and `antigravity` app dirs).
- Output: `{ requests: [...], totalRequests, errors: [...], totalErrors, days: [{date:'YYYY-MM-DD', requests, tokens}], updatedAtMs }` (L~330-340).
- Time range: no explicit range option. Constants: archive retention 90 days, max 20000 archived requests (L187-188); "active" DB = modified within 24 h (`ACTIVE_DB_AGE_MS`, L10). Merged with archive via `mergeUsageArchive` (L219).
- Caching: in-memory `cache` TTL 30 s (`DASHBOARD_CACHE_TTL_MS`, L9); per-file `fileEventsCache` keyed by `fileStamp(db)|walFileStamp(db-wal)` (L127, L134); on-disk events cache flushed every 5 min (`DB_CACHE_FLUSH_INTERVAL_MS`, L123, `DB_CACHE_VERSION=4`); `archiveMemCache` TTL 5 min.
- Imports: `node:crypto`, `node:fs`, `node:path`, `./database.mjs` (`readDatabase`, `walFileStamp`), `./dashboard.mjs` (several helpers). Re-exports `distributionProjects, projectIdentity, summarizeProjects` (L7).

## 5. NativeSearchEnhancer (native-ui.js L9234-~9400)

Mount: `native-ui.js` L7708-7720. Finds `input[placeholder="Search for conversations..."]` (or `data-agy-original-placeholder`), climbs to its card (stops at `[data-testid="fast-pick-viewport"]` or an ancestor containing `[role="listbox"], .overflow-y-auto`), and `renderRoot('native-search', card, ..., h(NativeSearchEnhancer,{input}))`. Gated by `options.sessionSearch`.

Behavior:
- Mirrors input value (`input` event + 120 ms poll, L9240-9248). Ready when trimmed query >=2 chars or has non-ASCII.
- Debounce 160 ms (L9252-9270), then `request('sessions.search', {query, scope, excludeIds: dir.subagentIds.slice(0,500), maxResults: 24})`. Stale responses dropped via `seqRef`.
- Scope tabs `data-testid="agy-native-search-scope-{all|text|code}"`.
- Panel `data-testid="agy-native-search-panel"`; count `agy-native-search-count`; spinner `agy-native-search-spinner`; list `agy-native-search-results`; each row `agy-native-search-hit` with `data-conversation-id`; empty state `agy-native-search-empty`.
- Snippet highlighted with `<mark>` using `matchIndex/matchLength` (`renderSnippet`, L9284-ish).
- Copy button for `copyText` (code/command/output only).
- Click (L9349-9352): `closeModal()` (calls `providers(input)` `selectOrClose` or dispatches Escape), then `jumpToSearchHit({...hit, projectId})`.

Navigation:
- `jumpToSearchHit(hit)` L3162-3173: stores `pendingTurnJump={conversationId, stepIndexStart, expiresAt: now+8000}`, awaits `navigateToConversation`, then retries `tryFlushPendingTurnJump` at 0/150/450 ms (L3153-3161).
- `navigateToConversation(newId, projectId)` L8127-8139: `adapter.router().navigate({to:'/c/$cascadeId', params:{cascadeId}, search:{project}})`; fallback `location.assign('/c/<id>')`.
- Turn jump: `adapter.navigateTurn({stepIndexStart})` -> `native-client.js` `navigateTurn(turn)` L1581-1592:
  1. Find `providers(source)` entry with `jumpTo()` function and `turns[]` array; `index = turns.findIndex(t => t.startStepIndex === turn.stepIndexStart)`; call `nav.jumpTo(index)`.
  2. Fallback: iterate `[data-testid="user-input-step"]`, match `HU(message.metadata) === stepIndexStart` (HU = step-index reader from the app bundle), then `scrollIntoView({block:'start', behavior:'smooth'})`.

## 6. router() in native-client.js

- `fiber(element)` L~10: reads `element[Object.keys(el).find(k => k.startsWith('__reactFiber$'))]`.
- `providers(element)` L~11-18: walks `fiber.return` chain, collects every node with `tag === 10` (React ContextProvider) and `memoizedProps.value !== undefined`, returns `[{type, value}]`.
- `pageSource()` L~27: first match of `[aria-label="Message input"]`, `[data-agy-original-aria-label="Message input"]`, else `a[href="/customizations"]`, else `#root` first child, else body.
- `router()` L31: `providers(pageSource()).map(p=>p.value).find(v => typeof v?.navigate === 'function' && typeof v?.buildRouteTree === 'function')`.
- Other context lookups of the same shape: `store()` (value with `getState` and `dispatch`), `service()` (`forkConversation`), `overview()` (`cascadeId` + `togglePanel` + `setOverlayOpen`).
- Used by `openSubagent` (L~1155-1160: `router().navigate({to:`/c/${id}`})`) and `navigateToConversation` (native-ui.js L8128).

## Blockers / notes
- None blocking. Sizes/line numbers are from a direct read; minor offsets (+/-2) possible for helper functions noted as "~".
- `native-ui.js` is 9845 lines and `native-client.js` 2125 lines; the search code is the only part of native-ui.js relevant here.
- No file in `.ref` was modified; no scripts were run.

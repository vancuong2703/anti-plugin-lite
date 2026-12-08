# Agy Lite giai đoạn 2 (dữ liệu): kế hoạch triển khai

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Thêm F5 (thống kê token từng chat và toàn bộ), F8 (tìm kiếm toàn văn trong ô tìm hội thoại), F12 (thông tin subagent) và F15 (xuất Markdown) vào Agy Lite.

**Architecture:** Sidecar thêm 4 module Node thuần (`pricing`/`subagents`, `stats`, `search`, `export-md`), mỗi module có một RPC. Các module chỉ đọc file và DB khi renderer gọi, không có timer nền, không ghi cache ra đĩa. Renderer thêm 4 tính năng, mỗi cái một file. Giao diện dùng đúng class gốc của Antigravity, giống cách cửa sổ Agy Lite đã làm ở giai đoạn 1.

**Tech Stack:** Node 24 ESM (`node:sqlite`, `node:fs`), `node --test`, esbuild IIFE, DOM thuần với fake tự viết trong test.

**Spec:** `docs/superpowers/specs/2026-12-08-agy-lite-design.md` (mục 5 nhóm dữ liệu, 6.3, 8, 9). Tham khảo Powertools: `docs/notes/p2-ref-scan.md` (đường dẫn, dòng, shape dữ liệu). Probe trực tiếp ngày 2026-12-08: xem mục "Điểm gắn trong app" bên dưới.

## Global Constraints

- Không gọi mạng ra ngoài. Chỉ dùng loopback `127.0.0.1`. Bảng giá là bảng tĩnh trong code và chỉ tính USD.
- Chỉ đọc `~/.gemini/antigravity/conversations/*.db` (read-only, `PRAGMA query_only=1`) và `brain/<id>/.system_generated/logs/transcript*.jsonl`. Không ghi gì vào hai thư mục này.
- Không ghi cache ra đĩa, không có timer nền ở sidecar. Cache trong bộ nhớ phải có giới hạn và khóa theo stamp `mtime:size`.
- RPC kiểm tra đầu vào:
  - id theo `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`.
  - mảng id tối đa 64 phần tử.
  - query là chuỗi dài 1–200 ký tự.
  - giá trị enum phải nằm trong danh sách cho phép.
  - Sai đầu vào thì throw `INVALID_PARAMS`.
- Test không bao giờ chạm `~/.gemini` thật: dùng thư mục tạm và fixture tự dựng.
- Implementer không bao giờ chạy `sidecars/host/main.mjs`, `scripts/probe.mjs`, `scripts/verify.mjs`, `install`/`uninstall`, hay bất cứ thứ gì kết nối app thật.
- Chữ trên giao diện bằng tiếng Việt, đúng nguyên văn trong kế hoạch này.
- Giao diện dùng class gốc của app, không tự viết CSS nếu class gốc đã có.
- Mỗi tính năng renderer tự mount/unmount sạch theo công tắc của nó (`tokenStats`, `fullTextSearch`, `subagentInfo`, `exportMarkdown`; các key này đã có sẵn trong `lib/settings.mjs` và `renderer/settings-ui.js`).
- RAM: tổng Agy Lite tăng thêm ≤ 100 MB Private (hiện đang ≈ 69 MB).

## Review Focus

1. Thống kê toàn bộ trên khoảng 420 file DB: quét lần lượt từng file và giải phóng sau mỗi file. Sidecar không được giữ object DB lớn sau khi quét. Lần quét thứ hai dùng cache theo stamp, phải nhanh hơn nhiều.
2. Hội thoại không có `transcript.jsonl` hoặc DB (mới tạo, bị xóa, hay là subagent): mọi RPC phải trả kết quả rỗng hợp lệ, không throw làm hỏng giao diện.
3. Từ khóa chứa ký tự đặc biệt hoặc tiếng Việt có dấu, ví dụ `"`, `\`, `ổn`: tìm vẫn đúng và không lỗi regex. Snippet dùng `textContent`, không bao giờ dùng `innerHTML` với nội dung hội thoại.
4. Bấm kết quả tìm kiếm khi đang ở hội thoại khác phải chuyển đúng hội thoại rồi nhảy tới đúng lượt. Nếu lượt đó không có trong DOM thì vẫn mở đúng hội thoại, không lỗi.
5. Menu "…" mở cho hội thoại A rồi mở cho hội thoại B: mục "Xuất Markdown" phải xuất đúng hội thoại của menu đang mở, không bị lẫn.

## Điểm gắn trong app (probe ngày 2026-12-08, Antigravity 2.38.0)

- **Router:** là provider value có `navigate` và `buildRouteTree` đều là hàm. Lấy được từ fiber của `[data-testid="model-selector-trigger"]` hoặc `[data-testid="settings-button"]`. Gọi `router.navigate({ to: '/c/$cascadeId', params: { cascadeId: id } })`, fallback là `location.assign('/c/' + id)`.
- **Nhảy tới lượt:** dùng provider value có hàm `jumpTo` và mảng `turns`, lấy từ fiber của `[data-testid="conversation-navigator"]` (cách của ref `native-client.js` navigateTurn L1581-1592). Tìm `index = turns.findIndex(t => t.startStepIndex === stepIndexStart)` rồi gọi `jumpTo(index)`. Fallback là cuộn tới `[data-testid="user-input-step"]` thứ `turnNumber - 1` bằng `scrollIntoView({block:'start'})`.
- **Dòng hội thoại ở sidebar:** `[data-testid="conversation-row-sidebar"][data-cascade-id]`. Nút menu là `[data-testid="conversation-kebab"]`.
- **Menu hội thoại:** `[role="menu"]` có chứa `[data-testid="conversation-rename-menu-item"]`. Các mục theo thứ tự: Đổi tên, Ghim…, Pin Entire Project, Đánh dấu chưa đọc, Move to Project, separator, Sao chép, `conversation-split-submenu` (Chia đôi), separator, `conversation-archive-menu-item`, `conversation-delete-menu-item`.
  - Class của mục menu (`div[role=menuitem]`): `agy-overlay-item group w-full pr-2 pl-2 [&:has(>svg:first-child)]:pl-1.5 [&:has(>[data-icon]:first-child)]:pl-1.5 [&:has(>.material-symbols-outlined:first-child)]:pl-1.5 text-left text-compact cursor-pointer data-[disabled]:cursor-not-allowed outline-none no-focus-ring transition-colors select-none flex items-center rounded-md pointer-coarse:min-h-11 data-[disabled]:opacity-50 py-1 gap-1.5 focus:bg-secondary focus:text-foreground data-[highlighted]:bg-secondary data-[highlighted]:text-foreground text-secondary-foreground`.
  - Bên trong mục: `svg[width=16 height=16 viewBox="0 -960 960 960" fill=currentColor class="text-secondary-foreground shrink-0"]` rồi `span.truncate`.
- **Ô tìm hội thoại (fast-pick):** mở bằng `[data-testid="sidebar-search-button"]` hoặc Ctrl+K.
  - Hộp chính là `[data-testid="fastpick"]`. Ô nhập là `[data-testid="fastpick-input"]`; placeholder đã bị F4 dịch, nên **không dùng placeholder làm selector**.
  - Danh sách là `[role="listbox"]` (class `flex flex-col gap-1 overflow-y-auto max-h-[50vh] p-1`), nằm trong `div.border-t border-border h-fit rounded-b-xl overflow-hidden`.
  - Mỗi dòng là `div[role=option]` với class `group px-2.5 cursor-pointer flex items-center justify-between rounded-lg min-h-8 py-1 text-foreground data-[highlighted]:bg-secondary data-[highlighted]:text-foreground`. Bên trong: `div.flex items-center gap-2 min-w-0 flex-1` > svg 16px, rồi `div.flex flex-col gap-1 min-w-0 flex-1` chứa tiêu đề `span.font-normal truncate` và phụ đề `span.font-normal text-muted-foreground truncate`.
  - Đóng bằng cách dispatch `keydown` Escape lên ô nhập.
- **Popover gốc (dùng cho popover context):** class `agy-overlay surface-glass bg-card text-foreground rounded-[10px] border border-border shadow-md outline-none no-focus-ring min-w-[160px] scrollbar-none flex flex-col animate-slideIn p-1 gap-px`.
- **Subagent:** lấy từ `store.getState().trajectorySummaries.summaries[id]`. Cha của một hội thoại là giá trị đầu tiên có trong các trường `trajectoryMetadata.parentConversationId`, `parentConversationId`, `trajectoryMetadata.parentCascadeId`, `parentCascadeId` (ref `native-client.js` parentIdOfSummary L425-436). Tiêu đề lấy từ `summary` hoặc `annotations.title`.

## Cách chạy (quyết định của leader)

Các task cùng đợt không đụng chung file nào nên chạy song song. Mỗi implementer chỉ `git add` file của mình; nếu gặp `.git/index.lock` thì chờ vài giây rồi commit lại. Đợt A gồm T1–T5. Đợt B gồm T6, sau đó T7–T10 chạy song song. Đợt C gồm T11 và T12.

---

### Task 1: Bảng giá và tóm tắt subagent (sidecar)

**Files:** Create `lib/pricing.mjs`, `lib/subagents.mjs`. Test `tests/pricing.test.mjs`, `tests/subagents.test.mjs`.

**Interfaces:**
- Produces:
  - `modelKey(label): string`
  - `rateFor(model, date = new Date()): {input, cache, output} | null`
  - `estimateCostUsd({model, input, output, cacheRead}, date?): number | null`
  - `summarizeSubagents(appData, ids): { items: { [id]: { model, shortModel, tokens:{input,output,cacheRead,total}, context:{usedTokens,maxTokens,usedPercent}|null, costUsd } } }`
- Consumes: `parseSession(appData, id)` từ `lib/session.mjs` (trả về `{totals, context, model, …}`).

- [ ] Viết test:
  - `modelKey('Claude Sonnet 5.5 (Thinking)') === 'claude-sonnet-5-5'`.
  - `rateFor('Gemini 4 Neon')` trả về `{input:3, cache:.15, output:15}`.
  - Với `gemini-4-carbon`: ngày `2026-11-30` trả về `{input:2, cache:.1, output:10}`; ngày `2026-12-08` trả về `{input:4, cache:.2, output:20}`.
  - Model lạ thì `estimateCostUsd` trả về `null`.
  - `estimateCostUsd({model:'gemini-4-neon', input:1e6, output:1e6, cacheRead:1e6})` bằng `3 + 15 + .15`.
  - `shortModel`: "Gemini 4 Carbon (High)" → "4 Carbon"; "claude-sonnet-5-5" → "Sonnet 5.5".
  - `summarizeSubagents` với appData tạm và id không có dữ liệu thì trả `items:{}`.
- [ ] Chạy test, thấy FAIL.
- [ ] Viết code. Bảng giá chép nguyên `baseline` và `partnerBaseline` từ `.ref/agy-powertools/lib/pricing.mjs` L5-15, có logic `until/next`. Bỏ phần fetch, proxy và atomic. `shortModel` chuyển thể từ `subagents.mjs` L5. Công thức chi phí là `(input*rate.input + cacheRead*rate.cache + output*rate.output)/1e6`.
- [ ] Chạy test, thấy PASS. Commit `feat: static pricing and subagent summary`.

### Task 2: Thống kê token toàn bộ (sidecar)

**Files:** Create `lib/stats.mjs`. Modify `lib/database.mjs` (chỉ thêm option `cache:false`). Test `tests/stats.test.mjs`.

**Interfaces:**
- Produces: `usageStats(appData, { range: 'today'|'7d'|'all', now = Date.now(), top = 20 }): { range, totals:{input,output,cacheRead,total,requests}, conversations:[{id,input,output,cacheRead,total,requests,lastMs}], scanned, cached }`. `conversations` xếp theo `total` giảm dần, cắt còn `top` phần tử.
- Consumes: `readDatabase(appData, id, {force, cache:false})`. Mỗi generation trong kết quả có token và thời điểm: nếu generation chưa có thời điểm thì lấy `createdAtMs` từ step chứa nó (xem `database.mjs` L260-275).

- [ ] Viết test. Dựng DB SQLite tạm bằng helper fixture có sẵn trong test database/session; nếu chưa có thì tạo `tests/helpers/fixture-db.mjs`. Dựng 3 hội thoại với generation rải ở hôm nay, 3 ngày trước và 30 ngày trước, rồi kiểm tra:
  - `range:'today'` chỉ đếm generation hôm nay theo ngày local của `now`.
  - `'7d'` gồm 7 ngày local tính cả hôm nay.
  - `'all'` đếm tất cả.
  - `totals` bằng tổng của các hội thoại.
  - Xếp hạng giảm dần theo `total`.
  - Gọi lần hai khi file không đổi thì `cached === số file`. Đổi một file thì chỉ file đó bị đọc lại.
  - File `.db` hỏng bị bỏ qua, không throw.
- [ ] Chạy test, thấy FAIL.
- [ ] Viết code:
  - Quét `<appData>/conversations/*.db` theo regex `^[\w-]+\.db$`, lần lượt từng file.
  - Mỗi file chỉ giữ lại bản tóm tắt theo ngày: `Map<YYYY-MM-DD local, {input,output,cacheRead,requests}>`. Khóa cache là stamp `mtime:size` của `.db` và `-wal`, tối đa 2000 mục.
  - `readDatabase(..., {cache:false})` không đưa kết quả vào LRU 16.
  - Không giữ object DB sau khi tóm tắt.
- [ ] Chạy test, thấy PASS. Commit `feat: global token usage stats`.

### Task 3: Tìm kiếm toàn văn (sidecar)

**Files:** Create `lib/search.mjs`. Test `tests/search.test.mjs`.

**Interfaces:**
- Produces: `searchTranscripts(query, { appData, scope:'all'|'text'|'code', excludeIds:[], maxResults:24, budgetMs:2500 }): Promise<{ query, scope, results:[{conversationId, fallbackTitle, turnNumber, stepIndexStart, stepIndex, kind, snippet, matchIndex, matchLength, timestampMs}], scannedConversations, truncated }>`.

- [ ] Viết test bằng fixture `brain/<id>/.system_generated/logs/transcript.jsonl` tự dựng. Dạng dòng xem trong `searchTranscripts` của ref, `transcript-search.mjs` L93-128. Các trường hợp:
  - Tìm thấy trong prompt, response, code fence, lệnh `run_command` và output, mỗi loại đúng `kind`.
  - `scope:'code'` chỉ trả `code|command|output`.
  - Query `"ổn"` khớp chữ có dấu.
  - Query `a"b\c` không throw.
  - Query 1 ký tự ASCII trả `results:[]`.
  - `excludeIds` bị loại.
  - `turnNumber` đếm USER_INPUT từ 1.
  - Kết quả mới nhất đứng trước.
  - `maxResults` được tôn trọng.
- [ ] Chạy test, thấy FAIL.
- [ ] Viết code: chép `.ref/agy-powertools/lib/transcript-search.mjs` (380 dòng), thay `getAppDataDir` bằng tham số `appData`, giữ các giới hạn `maxFileBytes 8 MiB` / `tailBytes 4 MiB`, và chỉ export bản async (đặt tên `searchTranscripts`). Thêm header ghi nguồn MIT như các file đã chép trước đó.
- [ ] Chạy test, thấy PASS. Commit `feat: transcript full-text search`.

### Task 4: Xuất Markdown (sidecar)

**Files:** Create `lib/export-md.mjs`. Test `tests/export-md.test.mjs`.

**Interfaces:**
- Produces:
  - `exportMarkdown(appData, id, { title = '', now = new Date() }): { filename, markdown, turnCount }`. Throw `EMPTY_CONVERSATION` khi không có lượt nào.
  - `buildExportFilename(title, id, now): string`.

- [ ] Viết test bằng fixture transcript (có cả `transcript_full.jsonl` để hydrate một step bị cắt):
  - Markdown có `# <title>` và mỗi lượt có `## Lượt N`, prompt, câu trả lời cuối và tóm tắt tool.
  - Code fence chứa ```` ``` ```` bên trong vẫn đóng đúng, theo `wrapCodeFence` / `closeUnbalancedFences`.
  - Tên file được làm sạch ký tự cấm trên Windows (`<>:"/\|?*`) và có dạng `<title>-YYYYMMDD-HHmmss.md`.
  - Hội thoại không có transcript thì throw `EMPTY_CONVERSATION`.
- [ ] Chạy test, thấy FAIL.
- [ ] Viết code: chuyển thể `formatConversationMarkdown`, `exportConversationMarkdown` và các helper L737-1055 của `.ref/agy-powertools/lib/session-parser.mjs`. Đọc thẳng transcript, không dùng parseSessionData của ref; viết một hàm gom lượt riêng đủ cho export. Giới hạn đọc 32 MiB. Nhãn tiếng Việt: "Lượt", "Bạn", "Trợ lý", "Công cụ". Thêm header ghi nguồn.
- [ ] Chạy test, thấy PASS. Commit `feat: markdown export formatter`.

### Task 5: Router, nhảy lượt và danh sách subagent (renderer core)

**Files:** Modify `renderer/core/bindings.js` (thêm finder `router`). Create `renderer/core/navigate.js`, `renderer/core/subagents.js`, `renderer/core/format.js`. Test `tests/navigate.test.mjs`, `tests/subagent-list.test.mjs`, `tests/format.test.mjs`.

`format.js`: `formatTokens(n)`: 999 → "999", 12345 → "12.3K", 1234567 → "1.23M", null → "–". `formatUsd(n)`: 0.1234 → "~$0.12", 0.004 → "~$0.004" (giữ 1 chữ số có nghĩa khi < 0.01), null → "".

**Interfaces:**
- Produces:
  - Capability `router`: provider value có hàm `navigate` và `buildRouteTree`.
  - `navigateToConversation(router, id): Promise<void>`: gọi `router.navigate({to:'/c/$cascadeId', params:{cascadeId:id}})`; nếu không có router hoặc navigate throw thì `location.assign('/c/'+id)`.
  - `jumpToTurn({ stepIndexStart, turnNumber }, doc = document): boolean`.
  - `jumpAfterNavigate(hit, {router, doc, sleep}): Promise<boolean>`: thử ở các mốc 0/150/450/1000 ms, hết hạn sau 8 s.
  - `listSubagents(state, conversationId): [{id, title, depth}]`: đi theo chuỗi cha tối đa 8 cấp.
  - `subagentIdSet(state): Set<string>`: mọi id có cha.

- [ ] Viết test với fake fiber, fake store và fake DOM:
  - Finder `router` chọn đúng value có cả hai hàm và bỏ qua value chỉ có `navigate`.
  - `jumpToTurn` gọi `jumpTo(index)` khi navigator có `turns`. Nếu không có thì fallback `scrollIntoView` trên user-input-step thứ `turnNumber-1`. Không tìm thấy gì thì trả `false`.
  - `listSubagents` trả cả con và cháu, không trả hội thoại khác.
  - Fallback `location.assign` được gọi khi `navigate` throw.
- [ ] Chạy test, thấy FAIL. Viết code. Chạy test, thấy PASS. Commit `feat: router capability, turn jump, subagent list`.

### Task 6: Nối RPC (sidecar)

**Files:** Modify `lib/rpc.mjs`, `tests/rpc.test.mjs`.

**Interfaces (RPC, tất cả đều bị chặn khi `enabled:false` như các RPC hiện có):**
- `stats.usage {range}` → `usageStats(appData, {range})`. `range` phải nằm trong enum.
- `subagents.stats {ids}` → `summarizeSubagents(appData, ids)`. `ids` là mảng 1–64 id hợp lệ.
- `search.query {query, scope='all', excludeIds=[]}` → `searchTranscripts(query, {appData, scope, excludeIds: excludeIds.slice(0,500) đã lọc theo regex, maxResults:24})`. Query là chuỗi 1–200 ký tự.
- `export.markdown {id, title=''}` → `exportMarkdown(appData, id, {title: String(title).slice(0,200)})`.

- [ ] Viết test cho từng method: tham số sai thì throw `INVALID_PARAMS`, khi bị tắt thì throw `DISABLED`, tham số đúng thì gọi đúng hàm (inject các hàm qua `createRpc({..., deps})` để test không đọc đĩa thật). Viết code. Chạy `npm test`. Commit `feat: phase 2 RPC methods`.

### Task 7: Popover context: token của chat và subagent (F5 từng chat + F12)

**Files:** Create `renderer/features/context-popover.js`. Test `tests/context-popover.test.mjs`.

**Interfaces:**
- Produces `contextPopoverFeature`: `{id:'context-popover', settingKey:'tokenStats', extraSettingKeys:['subagentInfo'], requires:['store'], mount(ctx)}`.
- Consumes:
  - `ctx.rpc` dùng `session.state {id}` (lấy `totals`) và `subagents.stats {ids}`.
  - `ctx.caps.store`, `listSubagents` (Task 5).
  - `currentConversationId`.
  - Phần tử `[data-agy-lite-item="context"]` do composer-bar tạo ra.

- [ ] Viết test:
  - Bấm vào `[data-agy-lite-item="context"]` mở popover (class popover gốc ở trên, `data-agy-lite-popover`). Bấm lần nữa, bấm ra ngoài hoặc Esc thì đóng.
  - Popover có tiêu đề "Token của hội thoại này" và các dòng "Đầu vào", "Đầu ra", "Cache", "Tổng" với số đã định dạng bởi `formatTokens` từ `renderer/core/format.js` (Task 5).
  - Khi `subagentInfo` bật: có mục "Subagent". Mỗi subagent một dòng `"<shortModel> · <title>"`, phụ đề `"context <x>% · tổng <tokens> · ~$<cost 2 chữ số>"`; nếu không có giá thì bỏ phần `~$`. Không có subagent thì hiện "Không có subagent."
  - Khi `subagentInfo` tắt thì không có mục đó.
  - Đang tải thì hiện "Đang tải…". RPC lỗi thì hiện `"Lỗi: <message>"`.
  - Unmount gỡ listener và popover.
- [ ] Viết code. Popover gắn vào `document.body`, định vị phía trên chỉ báo bằng `getBoundingClientRect`. Dòng chữ dùng `text-sm`/`text-muted-foreground`.
- [ ] Chạy test, thấy PASS. Commit `feat: context popover with chat tokens and subagents`.

### Task 8: Trang Thống kê trong cửa sổ Agy Lite (F5 toàn bộ)

**Files:** Modify `renderer/features/panel.js` (chỉ trang `stats`). Test `tests/panel.test.mjs`.

**Interfaces:**
- Consumes:
  - `ctx.rpc` dùng `stats.usage {range}`.
  - `ctx.caps.store` để lấy tiêu đề từ `trajectorySummaries.summaries[id].summary`, hoặc `annotations.title`, hoặc `id.slice(0,8)`.
  - `formatTokens`, `formatUsd` từ `renderer/core/format.js` (Task 5).

- [ ] Viết test:
  - Trang `stats` có hàng chọn mốc gồm 3 nút "Hôm nay", "7 ngày", "Tất cả". Mặc định là "7 ngày". Nút chọn dùng class `bg-secondary text-foreground`, các nút còn lại dùng `text-muted-foreground`.
  - Mở trang hoặc đổi mốc thì gọi `stats.usage` đúng `range`.
  - Card "Tổng" gồm các dòng "Đầu vào", "Đầu ra", "Cache", "Tổng", "Số request".
  - Card "Tốn nhiều token nhất" gồm tối đa 20 dòng tiêu đề kèm tổng token. Bấm vào một dòng thì đóng cửa sổ và gọi `navigateToConversation`.
  - Đang quét thì hiện "Đang quét…". Có kết quả thì footer hiện `"Đã quét <n> hội thoại"`. Lỗi thì hiện `"Lỗi: …"`.
  - Khi `tokenStats` tắt: trang hiện "Thống kê token đang tắt." và không gọi RPC.
- [ ] Viết code theo markup trang, card và row gốc đã dùng trong `panel.js`. Chạy test, thấy PASS. Commit `feat: global token stats page`.

### Task 9: Tìm kiếm toàn văn trong ô tìm hội thoại (F8)

**Files:** Create `renderer/features/search-enhancer.js`. Test `tests/search-enhancer.test.mjs`.

**Interfaces:**
- Produces `searchEnhancerFeature`: `{id:'search-enhancer', settingKey:'fullTextSearch', requires:[], mount(ctx)}`. Dùng `ctx.caps.router` và `ctx.caps.store` nếu có.
- Consumes: `search.query`, `navigateToConversation`, `jumpAfterNavigate`, `subagentIdSet`.

- [ ] Viết test:
  - Khi `[data-testid="fastpick"]` xuất hiện, gắn panel `[data-agy-lite-search-panel]` ngay sau phần tử cha của `[role=listbox]`, bên trong fastpick.
  - Gõ query ≥ 2 ký tự (hoặc có ký tự non-ASCII) thì sau debounce 200 ms gọi `search.query` với `excludeIds` là các id subagent. Response cũ bị bỏ qua.
  - Panel có tiêu đề nhỏ "Trong nội dung" và `"<n> kết quả"`. Có 3 tab "Tất cả" / "Văn bản" / "Code" để đổi `scope`.
  - Mỗi kết quả dùng class `div[role=option]` gốc:
    - tiêu đề hội thoại (lấy từ store, nếu không có thì `fallbackTitle`);
    - phụ đề là nhãn loại cộng snippet. Nhãn loại: prompt "Bạn hỏi", response "Trả lời", code "Code", command "Lệnh", output "Kết quả lệnh".
    - Phần khớp được bọc `<mark>` dựng bằng DOM. Không có `innerHTML`.
  - Không có kết quả thì hiện "Không tìm thấy trong nội dung."
  - Bấm một kết quả thì dispatch Escape lên ô nhập, gọi `navigateToConversation`, rồi `jumpAfterNavigate`.
  - Fastpick đóng hoặc feature unmount thì panel và observer được gỡ.
- [ ] Viết code. Dùng một MutationObserver trên `document.body` với `childList` + `subtree`, nhưng chỉ xử lý khi node thêm vào có chứa `[data-testid="fastpick"]`. Chạy test, thấy PASS. Commit `feat: full-text search in conversation picker`.

### Task 10: "Xuất Markdown" trong menu hội thoại (F15)

**Files:** Create `renderer/features/export-menu.js`. Test `tests/export-menu.test.mjs`.

**Interfaces:**
- Produces `exportMenuFeature`: `{id:'export-menu', settingKey:'exportMarkdown', requires:[], mount(ctx)}`.
- Consumes: `export.markdown {id, title}`. Tiêu đề lấy từ store, nếu không có thì `aria-label` của link trong dòng hội thoại.

- [ ] Viết test:
  - Có listener `pointerdown` và `contextmenu` ở capture phase trên `document`. Khi target nằm trong `[data-testid="conversation-row-sidebar"]`, ghi nhớ `data-cascade-id` của dòng đó.
  - Khi `[role=menu]` có `[data-testid="conversation-rename-menu-item"]` xuất hiện, chèn `div[role=menuitem][data-agy-lite-export]` với class mục menu gốc, icon tải xuống (path `M480-320 280-520l56-58 104 104v-326h80v326l104-104 56 58-200 200ZM240-160q-33 0-56.5-23.5T160-240v-120h80v120h480v-120h80v120q0 33-23.5 56.5T720-160H240Z`) và chữ "Xuất Markdown". Mục này nằm ngay sau `[data-testid="conversation-split-submenu"]`; nếu không có thì đứng trước separator cuối.
  - Mở menu cho A rồi cho B thì xuất đúng B.
  - Bấm vào mục: đóng menu bằng Escape, gọi RPC rồi lưu file. Nếu có `showSaveFilePicker` thì dùng nó với `suggestedName` là filename và type `text/markdown`; người dùng hủy (`AbortError`) thì im lặng. Nếu không có thì tải xuống bằng Blob + `a[download]`.
  - Thành công hiện toast `"Đã lưu <filename>"`; lỗi hiện `"Không xuất được: <message>"`. Toast có `data-agy-lite-toast`, class popover gốc, góc dưới phải, tự tắt sau 4 s.
- [ ] Viết code. Chạy test, thấy PASS. Commit `feat: export conversation to markdown from menu`.

### Task 11: Đăng ký tính năng và dọn

**Files:** Modify `renderer/features/index.js`, `renderer/settings-ui.js` (chỉ bổ sung mô tả cho 4 key đang để trống: tokenStats "Token từng hội thoại trong popover context và trang Thống kê.", fullTextSearch "Tìm trong nội dung tin nhắn, code và lệnh ngay trong ô tìm hội thoại.", subagentInfo "Model, context, token và chi phí ước tính của từng subagent.", exportMarkdown "Thêm mục Xuất Markdown vào menu hội thoại."), `scripts/verify.mjs` (danh sách mong đợi). Test: cập nhật test liên quan.

- [ ] Đăng ký `context-popover`, `search-enhancer`, `export-menu` trong FEATURES. Trang stats đã nằm trong panel. Chạy `npm test` và `npm run build`. Commit `feat: register phase 2 features`.

### Task 12: Nghiệm thu giai đoạn 2 (leader làm cùng người dùng)

- [ ] `npm test`, rồi cài bằng `install.ps1`. Nạp bản mới vào app đang chạy hoặc mở lại app, rồi chạy `node scripts/verify.mjs`. Mong đợi `mounted` có thêm `context-popover, search-enhancer, export-menu` và `unavailable` rỗng.
- [ ] Kiểm tra trực tiếp bằng CDP và ảnh chụp:
  - popover context có token và subagent;
  - trang Thống kê ở cả 3 mốc;
  - tìm một từ có trong nội dung rồi bấm kết quả, phải nhảy đúng lượt;
  - "Xuất Markdown" trong menu.
- [ ] Đo RAM tắt/bật như ở giai đoạn 1, kèm một lần đo ngay sau khi mở trang Thống kê với mốc "Tất cả". Ghi vào `docs/notes/ram.md`. Mong đợi tổng tăng thêm ≤ 100 MB Private.
- [ ] Người dùng thử tay. Commit `docs: phase 2 acceptance results`.

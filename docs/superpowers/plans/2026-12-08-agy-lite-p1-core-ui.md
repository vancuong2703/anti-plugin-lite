# Agy Lite – Kế hoạch 1: Khung + Giao diện

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Cài được plugin `agy-lite` vào Antigravity 2.38 trên Windows. Plugin có sidecar, cơ chế chèn vào renderer, bảng Agy Lite và 6 tính năng giao diện: F1 thanh chỉ báo, F2 huy hiệu chưa đọc, F3 mục lục, F4 tiếng Việt, F6 thời lượng lượt, F13 bố cục thu gọn.

**Architecture:** Sidecar Node (`lib/`, `sidecars/host/main.mjs`) kết nối CDP qua `DevToolsActivePort`, chèn một bundle IIFE (`dist/renderer.js`, build bằng esbuild từ `renderer/`) vào hub page, và trả lời RPC qua binding `__agyLiteHost`. Renderer dò binding nội bộ thành *capability map*. Mỗi tính năng là một module `{id, settingKey, requires, mount}` do registry bật/tắt theo settings.

**Tech Stack:** Node ≥ 22.13 (ESM, `node:sqlite`, `node:test`, WebSocket có sẵn), esbuild (devDependency duy nhất), PowerShell để vá shortcut.

**Spec:** `docs/superpowers/specs/2026-12-08-agy-lite-design.md`. Bản tham chiếu `ref:` là `.ref/agy-powertools/` (commit `3a26f313`).

## Global Constraints

- Chỉ Windows. Antigravity cài ở `%LOCALAPPDATA%\Programs\Antigravity`, bản 2.38.0.
- Tên plugin `agy-lite`. Cài vào `~/.gemini/config/plugins/agy-lite`. Dữ liệu ở `~/.gemini/antigravity/plugin_data/agy-lite`.
- Cổng debug đọc từ dòng 1 của `%APPDATA%\Antigravity\DevToolsActivePort`. Cờ shortcut: `--remote-debugging-port=0`.
- Không gọi mạng ra ngoài, trừ loopback `127.0.0.1`.
- Không ghi bất kỳ file nào trong `~/.gemini/antigravity/conversations` hay `brain`. DB mở read-only (`PRAGMA query_only=1`).
- Id hội thoại phải khớp `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`. Payload binding tối đa 512 KB.
- Ngân sách RAM, đo bằng `tools/measure-ram.ps1`: sidecar ≤ 50 MB Private; tổng tăng thêm ≤ 100 MB Private.
- Sidecar không có HTTP server, không có cache ghi ra đĩa, không có timer nền ngoài vòng tìm target.
- Renderer chỉ có một ticker 2 s, và nó chỉ chạy khi `document.visibilityState === 'visible'`.
- Mọi selector và thuộc tính mà Agy Lite tạo ra đều có tiền tố `data-agy-lite-` hoặc `agy-lite-`. Biến global có tiền tố `__agyLite`.
- File chép hoặc chuyển thể từ Powertools phải có dòng đầu `// Adapted from agy-powertools (MIT, (c) WhiteBr1ck) – <ref path>`.
- Chữ trên UI viết bằng tiếng Việt, đúng như ghi trong kế hoạch.
- Commit message kết thúc bằng `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

## Review Focus

1. **Window reload hoặc mở cửa sổ thứ hai:** bundle chỉ chạy một lần mỗi document (có guard). Không được nhân đôi UI. Test nằm trong Task 4.
2. **Màn hình chưa mở hội thoại (landing):** thanh F1 chỉ hiện quota, không lỗi, không gọi `session.state`. Test nằm trong Task 6 và Task 11.
3. **Hội thoại rất lớn (transcript > 20 MB):** `session.state` vẫn trả trong < 2 s, chỉ đọc phần đuôi. Test nằm trong Task 3.
4. **Sidecar khởi động lại khi renderer vẫn sống:** RPC đang chờ phải reject vì timeout. Sau khi attach lại, không chèn lần hai. Test nằm trong Task 4 và Task 6.
5. **Antigravity cập nhật làm thiếu binding:** chỉ tính năng cần binding đó bị liệt vào "không khả dụng", bảng Agy Lite vẫn mở được. Test nằm trong Task 6.

---

## Cấu trúc file

```
package.json, .gitignore, LICENSE (MIT), NOTICE
plugin.json
sidecars/host/sidecar.json, sidecars/host/main.mjs
lib/paths.mjs        đường dẫn Windows/Antigravity
lib/settings.mjs     schema + store
lib/protobuf.mjs     (adapted) wire reader
lib/database.mjs     (adapted) đọc conversations/<id>.db
lib/session.mjs      (adapted) transcript + DB → SessionState
lib/cdp.mjs          tìm cổng, target, kết nối, chèn, binding
lib/rpc.mjs          dispatcher RPC
lib/bundle.mjs       ghép guard + globals + dist/renderer.js
lib/config.mjs       sửa ~/.gemini/config/config.json
lib/shortcuts.mjs    vá .lnk (PowerShell)
renderer/index.js
renderer/core/{rpc,bindings,features,ticker,conversation,dom}.js
renderer/features/{panel,compact,outline,i18n-vi,composer-bar,unread-badge,turn-timing}.js
renderer/i18n/vi-dict.js
renderer/settings-ui.js   danh sách công tắc + nhãn tiếng Việt
scripts/build.mjs, install.mjs, uninstall.mjs, install.ps1, uninstall.ps1, probe.mjs, verify.mjs
tests/*.test.mjs, tests/fixtures/
docs/notes/probe-2.38.0.md
```

---

### Task 1: Khung repo, settings và paths

**Files:**
- Create: `package.json`, `LICENSE`, `NOTICE`, `plugin.json`, `lib/paths.mjs`, `lib/settings.mjs`
- Test: `tests/settings.test.mjs`, `tests/paths.test.mjs`

**Interfaces:**
- Produces:
  - `agyPaths({home=os.homedir(), env=process.env}={}) -> {gemini, configJson, installDir, dataDir, appData, conversationsDir, brainDir, devToolsPortFile, agyCli}`. `appData` lấy theo `env.ANTIGRAVITY_APP_DATA_DIR`, nếu không có thì là `<home>/.gemini/antigravity`. `devToolsPortFile` = `<env.APPDATA>/Antigravity/DevToolsActivePort`. `agyCli` = `<env.LOCALAPPDATA>/agy/bin/agy.exe`.
  - `DEFAULTS` (frozen), `CONTEXT_LIMITS = [0, 256000, 500000, 1000000]`, `normalizeSettings(obj) -> Settings`, `createSettingsStore(dataDir) -> {get(): Settings, set(patch): Settings}`.
  - Settings keys và giá trị mặc định: `enabled:true, composerBar:true, outline:true, vietnamese:true, turnTiming:true, toolToggle:true, compact:true, tokenStats:true, fullTextSearch:true, subagentInfo:true, exportMarkdown:true, stageUpdates:true, efficientIO:true, contextLimit:0, branching:true, messageEdit:true, fileMenu:true, runningGroup:true, importer:true`.

- [ ] **Step 1:** Tạo `package.json` gồm `name: "agy-lite"`, `version: "0.1.0"`, `type: "module"`, `engines.node: ">=22.13"`, `scripts.test: "node --test tests/"`, `scripts.build: "node scripts/build.mjs"`, `devDependencies.esbuild: "^0.28.2"`. Chạy `npm install`. Tạo `LICENSE` (MIT, tác giả là người dùng repo) và `NOTICE` (ghi nguồn agy-powertools MIT, commit `3a26f313`, kèm nguyên văn LICENSE gốc từ `.ref/agy-powertools/LICENSE`). Tạo `plugin.json` gồm `{name:"agy-lite", displayName:"Agy Lite", version:"0.1.0", description:"Bản rút gọn, nhẹ RAM của Agy Powertools."}`.
- [ ] **Step 2: Viết test thất bại** trong `tests/settings.test.mjs`:
  - `defaults match spec`: `normalizeSettings({})` deepEqual DEFAULTS. `DEFAULTS.contextLimit === 0`, `DEFAULTS.stageUpdates === true`.
  - `rejects unknown key`: `store.set({foo:1})` throws message `UNKNOWN_KEY:foo`. File trên đĩa không đổi.
  - `rejects invalid value`: `set({contextLimit:123})` throws `INVALID_VALUE:contextLimit`. `set({compact:'yes'})` throws `INVALID_VALUE:compact`.
  - `persists atomically`: `set({compact:false})`, rồi một store mới tạo trên cùng dir `get().compact === false`. Không còn file `*.tmp` sót lại.
  - `corrupt file falls back to defaults`: ghi `"{bad"` vào `settings.json`, `get()` deepEqual DEFAULTS.
  
  Trong `tests/paths.test.mjs`: với `env={APPDATA:'C:/A', LOCALAPPDATA:'C:/L'}` và `home='C:/H'`, kiểm tra `devToolsPortFile === 'C:/A/Antigravity/DevToolsActivePort'` (so sánh sau `path.normalize`), `installDir` kết thúc bằng `.gemini/config/plugins/agy-lite`, `dataDir` kết thúc bằng `.gemini/antigravity/plugin_data/agy-lite`.
- [ ] **Step 3:** Chạy `npm test`. Mong đợi: FAIL vì chưa có module.
- [ ] **Step 4:** Cài đặt `lib/paths.mjs` và `lib/settings.mjs`. Ghi file atomic: ghi `settings.json.tmp` rồi `renameSync`.
- [ ] **Step 5:** Chạy `npm test`. Mong đợi: PASS.
- [ ] **Step 6:** Commit `feat: scaffold agy-lite with settings and paths`.

### Task 2: Đọc protobuf và database

**Files:**
- Create: `lib/protobuf.mjs` (adapted từ `ref: lib/protobuf.mjs`, nguyên file), `lib/database.mjs` (adapted từ `ref: lib/database.mjs`)
- Test: `tests/database.test.mjs`

**Interfaces:**
- Produces: `readDatabase(appDataDir, id, {force=false}={}) -> {generations: Generation[], steps: Step[], workspace: string|null} | null`. Cache LRU theo stamp `mtime:size` của `.db` và `-wal`, **tối đa 16 mục**. `Generation = {stepIndices:number[], model:string|null, usage:{input, output, cacheRead, thinking}, context:{usedTokens, maxTokens}|null, startedAtMs, finishedAtMs, requestId}`. `Step = {idx, stepType, status, createdAtMs, completedAtMs}`.

- [ ] **Step 1:** Port các test liên quan tới DB từ `ref: tests/session.test.mjs` (`reads provider timings and actual context capacity from protobuf`) và `ref: tests/session-parser.test.mjs` (`database parse cache keeps 128 entries…`, đổi 128 thành **16**). Dùng lại cách các test đó tự dựng file `.db` bằng `node:sqlite` cùng bytes protobuf. Thêm test `returns null for missing db and for invalid id '../x'`.
- [ ] **Step 2:** Chạy `node --test tests/database.test.mjs`. Mong đợi: FAIL.
- [ ] **Step 3:** Port `protobuf.mjs`. Port `readDatabase` và `decodeGeneration` cùng các decoder phụ trợ, gồm checkpoint, workspace và `KNOWN_MODEL_ENUMS`. Bỏ phần không thuộc interface trên. Mở DB với `readOnly:true`, thêm `PRAGMA query_only=1`, `busy_timeout=1000`.
- [ ] **Step 4:** Chạy lại. Mong đợi: PASS.
- [ ] **Step 5:** Commit `feat: read Antigravity conversation databases`.

### Task 3: Phân tích phiên (SessionState)

**Files:**
- Create: `lib/session.mjs` (adapted từ `ref: lib/session-parser.mjs` parseSessionData/readIntentTail, `ref: lib/context.mjs` contextSnapshot)
- Test: `tests/session.test.mjs`, `tests/fixtures/` (nếu cần)

**Interfaces:**
- Consumes: `readDatabase` (Task 2).
- Produces:
  - `sessionStamp(appDataDir, id) -> string`: ghép `mtime:size` của transcript, `.db` và `-wal`. Trả `''` nếu không có file.
  - `parseSession(appDataDir, id) -> SessionState | null`.
  - `SessionState = {id, turns: Turn[], totals:{input, output, cacheRead, total}, context:{usedTokens, maxTokens, usedPercent, estimated:boolean}|null, latestTps:number|null, model:string|null}`.
  - `Turn = {index, stepIndexStart, stepIndexEnd, prompt, status:'running'|'complete'|'error', completedAtIso:string|null, durationMs:number|null, toolCalls:{name:string, summary:string}[], tokens:{input, output, cacheRead}}`.

- [ ] **Step 1:** Port các test sau sang shape mới:
  - Từ `ref: tests/session.test.mjs`: `parseSessionData aggregates per-turn model, cache hit rate, tokens, and speed` và `a retried request does not fail a running turn…`.
  - Từ `ref: tests/session-parser.test.mjs`: `session token totals use SQLite requests…`, `parseSessionData latestTps ignores trailing zero-output aborted requests`, `Issue #389: completed blocking notify_user turns…`.
  - Từ `ref: tests/context.test.mjs`: `provider usage replaces the inflated local estimate…`, `inconsistent or missing capacity stays unknown…`.
  
  Thêm:
  - `large transcript stays bounded`: sinh transcript 20 MB (60.000 dòng USER_INPUT/PLANNER_RESPONSE). `parseSession` xong trong < 2000 ms, `turns.at(-1).prompt` đúng với dòng USER_INPUT cuối.
  - `stamp changes when transcript grows`.
- [ ] **Step 2:** Chạy `node --test tests/session.test.mjs`. Mong đợi: FAIL.
- [ ] **Step 3:** Cài đặt. Transcript > 8 MiB thì chỉ đọc 4 MiB cuối, giống cách `ref: transcript-search.mjs` scanTranscriptPrefix/tail. Turn bị cắt ở đầu file thì bỏ. `toolCalls.summary` lấy theo `classify()` của ref (CommandLine / Path / Query). Không tính chi phí.
- [ ] **Step 4:** Chạy lại. Mong đợi: PASS.
- [ ] **Step 5:** Commit `feat: parse session state from transcript and database`.

### Task 4: CDP host, RPC và bundle

**Files:**
- Create: `lib/cdp.mjs` (adapted từ `ref: lib/native-host.mjs` connectCdp L182-222, isHubTarget L163-179, attach/inject L2510-2545), `lib/rpc.mjs`, `lib/bundle.mjs`
- Test: `tests/cdp.test.mjs`, `tests/rpc.test.mjs`, `tests/bundle.test.mjs`

**Interfaces:**
- Consumes: `createSettingsStore`, `parseSession`, `sessionStamp`, `agyPaths`.
- Produces:
  - `readDevToolsPort(file) -> number|null`.
  - `isHubTarget(target) -> boolean`.
  - `connectCdp(wsUrl, {connectTimeoutMs=4000}) -> Promise<{send(method, params, timeoutMs?), on(event, fn), close()}>`.
  - `createHost({portFile, getSource:() => string, dispatch:(method, params) => Promise<any>, pollMs=5000}) -> {start(), stop()}`.
  - `createRpc({settings, appData}) -> (method, params) => Promise<any>`. Các method của kế hoạch này:
    - `health -> {version}`
    - `settings.get -> Settings`
    - `settings.set {patch} -> Settings`
    - `session.stamp {id} -> string`
    - `session.state {id} -> SessionState|null`
  - `buildSource({version, settings, rendererJs}) -> string`.
  - Giao thức binding:
    - Renderer gọi `__agyLiteHost(JSON.stringify({id, method, params}))`.
    - Host trả lời bằng `Runtime.evaluate` biểu thức `globalThis.__agyLiteReceive(<id>, <json {ok, result|error}>)`.

- [ ] **Step 1: Viết test thất bại.**
  - `readDevToolsPort`: `"59382\n/devtools/browser/x"` → 59382. File thiếu → null. `"abc"` → null.
  - `isHubTarget`: true với `{type:'page', url:'https://127.0.0.1:1234/c/abc', title:'Antigravity'}` và với title `'(3) Antigravity'`. False với `plugin://swarm--x`, `devtools://`, và `type:'iframe'`.
  - rpc:
    - `session.state` với `{id:'../etc'}` throws `INVALID_ID`.
    - Method lạ throws `UNKNOWN_METHOD:x`.
    - `settings.set` chuyển tiếp lỗi `INVALID_VALUE:…`.
    - Khi `enabled:false`, chỉ còn `health` và `settings.*` dùng được. Các method khác throws `DISABLED`.
  - bundle:
    - Source chạy hai lần trong `vm` có `location.origin` và `window===window.top` giả lập thì phần thân chỉ chạy một lần (đếm qua một biến global).
    - Version khác thì chạy lại.
    - `__agyLiteInitialSettings` bằng settings đã truyền vào.
  - Host với CDP giả: `bindingCalled` mang payload > 512 KB thì trả lỗi `PAYLOAD_TOO_LARGE`. `dispatch` lỗi thì trả `{ok:false, error:message}`.
- [ ] **Step 2:** Chạy `npm test`. Mong đợi: FAIL.
- [ ] **Step 3:** Cài đặt.
  - `createHost` poll `/json/list` mỗi `pollMs` cho tới khi attach được ít nhất một hub. Sau đó giãn ra 30 s mỗi lần, đủ để bắt cửa sổ mới hoặc khôi phục khi mất kết nối. Khi socket đóng thì quay lại nhịp `pollMs`.
  - Attach mỗi hub target chưa attach theo thứ tự: `Runtime.enable` → `Runtime.addBinding('__agyLiteHost')` → `Page.enable` → `Page.addScriptToEvaluateOnNewDocument(source)` → `Runtime.evaluate(source)`.
  - Khi socket đóng thì bỏ target khỏi danh sách đã attach.
  - Dùng `WebSocket` global của Node.
- [ ] **Step 4:** Chạy lại. Mong đợi: PASS.
- [ ] **Step 5:** Commit `feat: CDP host with binding RPC and guarded bundle`.

### Task 5: Dò app thật (probe) trên Antigravity 2.38.0

**Files:**
- Create: `scripts/probe.mjs`, `docs/notes/probe-2.38.0.md`, `tests/fixtures/quota-summary.json`

**Interfaces:**
- Consumes: `readDevToolsPort`, `isHubTarget`, `connectCdp`, `agyPaths`.
- Produces: tài liệu probe. Các task 6, 10, 11, 12 và 13 dùng đúng selector và đường dẫn binding ghi trong đó.

- [ ] **Step 1:** Viết `scripts/probe.mjs`.
  - Script kết nối hub target và `Runtime.evaluate` một khối kiểm tra **chỉ đọc**, rồi in JSON gồm:
    - Số phần tử khớp từng selector: `[data-testid="model-selector-trigger"]`, `.surface-composer-card`, `[data-testid="conversation-navigator"]`, `[data-testid="worked-for-collapsible"]`, `[role="navigation"][aria-label="Sidebar"]`, `[data-testid="agent-response"]`, `[data-testid="user-input-step"]`, `input[placeholder="Search for conversations..."]`.
    - Có tìm được hay không, từ fiber của `model-selector-trigger` (walk `return`, `tag===10`): provider có `retrieveUserQuotaSummary` và `forkConversation`, provider có `getState` và `dispatch`. Kèm danh sách key cấp 1 của `getState()`.
    - Kết quả `retrieveUserQuotaSummary({forceRefresh:false})`. Trước khi in, thay mọi chuỗi có `@` hoặc trông giống token (dài > 40, không có khoảng trắng) bằng `"<redacted>"`.
    - `document.title`, `location.pathname`.
  - Cách walk fiber chuyển thể từ `ref: lib/native-client.js` (fiber, providers, service, store; khoảng L1–40).
- [ ] **Step 2 (leader làm với người dùng):** Nhờ người dùng mở một hội thoại đã có ít nhất một lượt hoàn thành. Chạy `node scripts/probe.mjs > docs/notes/probe-2.38.0.json`. Mong đợi: exit 0, mọi selector ≥ 1 (riêng `conversation-navigator` có thể là 0 nếu hội thoại chỉ có 1 lượt), cả hai provider đều tìm thấy.
- [ ] **Step 3:** Viết `docs/notes/probe-2.38.0.md`: bảng selector, cách tìm `service` và `store`, cấu trúc quota summary. Chép phần quota đã redact vào `tests/fixtures/quota-summary.json`. Selector nào ra 0 thì tìm selector thay thế bằng một lần probe khác, rồi ghi lại.
- [ ] **Step 4:** Commit `docs: probe Antigravity 2.38.0 internals`.

### Task 6: Lõi renderer

**Files:**
- Create: `renderer/index.js`, `renderer/core/rpc.js`, `renderer/core/bindings.js`, `renderer/core/features.js`, `renderer/core/ticker.js`, `renderer/core/conversation.js`, `renderer/core/dom.js`, `scripts/build.mjs`
- Test: `tests/renderer-core.test.mjs`

**Interfaces:**
- Consumes: kết quả probe (Task 5) cho bindings.
- Produces:
  - `createRpcClient({host = globalThis.__agyLiteHost, timeoutMs = 15000}) -> {call(method, params): Promise, receive(id, json)}`. Hàm này gán `globalThis.__agyLiteReceive = receive`.
  - `resolveCapabilities(doc = document) -> {caps: {service, store}, missing: string[]}`. Các kế hoạch sau sẽ thêm `cascadeSchema`, `protoCreate`, `protoClone`, `lexical`, `router`.
  - `createFeatureRegistry({caps}) -> {register(feature), apply(settings, ctx), unavailable(): {id, missing:string[]}[], disposeAll()}`.
    - `Feature = {id, settingKey: string|null, requires: string[], alwaysOn?: boolean, mount(ctx) -> (() => void)}`.
    - Tính năng có `settingKey: null` luôn chạy khi `settings.enabled`.
    - Tính năng có `alwaysOn: true` chạy cả khi `enabled:false`. Chỉ bảng Agy Lite dùng cờ này.
    - `mount` throw 3 lần thì tính năng bị đưa vào `unavailable` với `missing:['error']`.
  - `createTicker({intervalMs = 2000, isVisible = () => document.visibilityState === 'visible', onTick})`.
  - `currentConversationId(pathname) -> string|null`: khớp `/c/<id>`.
  - `createSessionWatcher({rpc, getId, ticker}) -> {subscribe(fn: (state: SessionState|null, id) => void)}`. Mỗi tick gọi `session.stamp`. Chỉ gọi `session.state` khi stamp hoặc id đổi. Id là null thì phát `null` và không gọi RPC nào.
  - `ctx = {rpc, caps, settings, session: SessionWatcher, ticker}`.
  - `el(tag, attrs, ...children)`, `injectStyle(id, css) -> remove()`.
  - `scripts/build.mjs`: esbuild `renderer/index.js` → `dist/renderer.js`, format `iife`, `minify: true`, target `chrome130`.

- [ ] **Step 1: Viết test thất bại**, dùng fake thay cho DOM:
  - rpc: `call` không có reply thì reject `TIMEOUT` sau `timeoutMs` (dùng `timeoutMs = 50`). `receive` khớp id thì resolve. Reply có `{ok:false, error:'X'}` thì reject `X`.
  - registry:
    - Feature cần `'store'` khi caps thiếu store: không mount, `unavailable()` chứa `{id, missing:['store']}`. Các feature khác vẫn mount.
    - Tắt `settingKey` thì gọi đúng hàm unmount một lần.
    - `mount` throw 3 lần thì vào `unavailable`.
  - `currentConversationId('/c/abc-1') === 'abc-1'`, `currentConversationId('/') === null`.
  - Watcher: id null thì `rpc.call` không được gọi. Stamp không đổi thì `session.state` chỉ được gọi một lần qua 3 tick.
  - Ticker: `isVisible` trả false thì `onTick` không chạy.
- [ ] **Step 2:** Chạy `npm test`. Mong đợi: FAIL.
- [ ] **Step 3:** Cài đặt.
  - `bindings.js` walk fiber đúng theo cách đã ghi ở `docs/notes/probe-2.38.0.md`.
  - `index.js`: tạo rpc → `settings.get` → `resolveCapabilities` (thử lại mỗi 1 s, tối đa 30 lần, cho tới khi DOM có `model-selector-trigger`) → registry → đăng ký các feature có trong `renderer/features/` → `apply(settings)`.
  - Expose `globalThis.__agyLite = {registry, rpc, version}` để `verify.mjs` đọc.
- [ ] **Step 4:** Chạy `npm test && npm run build`. Mong đợi: PASS, có `dist/renderer.js`.
- [ ] **Step 5:** Commit `feat: renderer core with capability-gated feature registry`.

### Task 7: Sidecar entry, cài và gỡ

**Files:**
- Create: `sidecars/host/sidecar.json`, `sidecars/host/main.mjs`, `lib/config.mjs`, `lib/shortcuts.mjs`, `scripts/install.mjs`, `scripts/uninstall.mjs`, `install.ps1`, `uninstall.ps1`
- Test: `tests/install.test.mjs`

**Interfaces:**
- Consumes: Task 1, Task 4, Task 6 (`dist/renderer.js`).
- Produces:
  - `enableLite(config) -> {config, changed: string[]}`: đặt `plugins['agy-lite'] = {enabled:true}`. Nếu đã có `plugins['agy-powertools']` thì đặt `enabled = false` và đưa `'agy-powertools'` vào `changed`.
  - `disableLite(config) -> config`: xóa `plugins['agy-lite']` và `sidecars` có key bắt đầu bằng `agy-lite/`.
  - `planShortcuts(infos: {path, isAntigravity, hasDebugFlag}[]) -> {toPatch: string[], preexisting: string[]}`.
  - `listShortcutInfos() -> Promise<info[]>`, `setDebugFlag(paths, on: boolean) -> Promise<void>`: làm qua PowerShell `WScript.Shell`. Các thư mục quét: Desktop, OneDrive Desktop, Start Menu Programs, `…\User Pinned\TaskBar`.
  - `launcher-state.json` trong dataDir có dạng `{added: string[], preexisting: string[]}`.

- [ ] **Step 1: Viết test thất bại:**
  - `enableLite`: với config có `agy-powertools:{enabled:true}` thì Powertools thành false, lite thành true, và các plugin khác (ví dụ `canva`) giữ nguyên deepEqual.
  - `disableLite`: xóa đúng key của lite.
  - `planShortcuts`: info `[{a, isAntigravity:true, hasDebugFlag:false}, {b, true, true}, {c, false, false}]` → `toPatch:['a']`, `preexisting:['b']`.
  - `install.mjs --home <tmp> --skip-shortcuts`: tạo `installDir` chứa `plugin.json`, `sidecars/host/sidecar.json` (với `command` bằng `process.execPath`, `args ["main.mjs"]`, `restart_policy "always"`, `has_web_ui false`), `dist/renderer.js` và `lib/`. Tạo bản sao lưu `config.json.bak-*` trong dataDir.
  - `uninstall.mjs --home <tmp> --skip-shortcuts`: xóa `installDir`. Key `agy-powertools` vẫn còn và vẫn là `enabled:false`.
- [ ] **Step 2:** Chạy `npm test`. Mong đợi: FAIL.
- [ ] **Step 3:** Cài đặt.
  - `main.mjs`: đọc settings → `createRpc` → `createHost` với `getSource` = `buildSource` đọc `dist/renderer.js` cạnh file cài. Bắt `SIGTERM` để gọi `stop()`.
  - `install.mjs` chạy `scripts/build.mjs` trước khi copy. Copy theo danh sách cố định, không copy `tests/`, `.ref/`, `docs/`.
  - `install.ps1` và `uninstall.ps1` chỉ gọi `node scripts/install.mjs` / `uninstall.mjs` và chuyển tiếp tham số.
  - Nếu ở Task 8 Step 5 thấy Antigravity không khởi động sidecar khi `has_web_ui:false`: đổi thành `true` kèm `ui_config` rỗng, rồi ghi lý do vào `docs/notes/probe-2.38.0.md`.
- [ ] **Step 4:** Chạy `npm test`. Mong đợi: PASS.
- [ ] **Step 5:** Commit `feat: sidecar entry and Windows installer`.

### Task 8: Bảng Agy Lite và verify

**Files:**
- Create: `renderer/features/panel.js`, `renderer/settings-ui.js`, `scripts/verify.mjs`
- Test: `tests/settings-ui.test.mjs`

**Interfaces:**
- Consumes: registry, rpc, `el`, `injectStyle`.
- Produces:
  - `SETTINGS_UI: {group, key, label, description, kind:'toggle'|'select', options?, dependsOn?}[]`.
  - Feature `panel` (settingKey null, requires [], `alwaysOn: true`). Feature này chạy cả khi `enabled:false`, để người dùng bật lại được.
  - `verify.mjs` in JSON `{attached, version, mounted: string[], unavailable: [...]}` và thoát với mã 1 nếu `attached === false`.

- [ ] **Step 1: Viết test thất bại** cho `SETTINGS_UI`:
  - Mọi key (trừ `enabled`) đều có trong `DEFAULTS`.
  - Mọi key trong `DEFAULTS` (trừ `enabled`) có đúng một mục.
  - `toolToggle.dependsOn === 'turnTiming'`.
  - `contextLimit.options` deepEqual `[[0,'Tắt'],[256000,'256K'],[500000,'500K'],[1000000,'1M']]`.
- [ ] **Step 2:** Chạy. Mong đợi: FAIL.
- [ ] **Step 3:** Cài đặt.
  - **Nhãn và mô tả, giữ đúng chữ:**
    - Nhóm **Giao diện**:
      - `composerBar` "Thanh chỉ báo khung nhập": "Quota 5h, quota tuần, context và tốc độ token cạnh nút chọn model."
      - `outline` "Luôn hiện mục lục hội thoại": "Giữ thanh điều hướng các lượt luôn hiển thị."
      - `vietnamese` "Giao diện tiếng Việt": "Dịch menu, nút và hộp thoại. Không dịch nội dung chat."
      - `turnTiming` "Thời lượng mỗi lượt": "Hiện thời gian hoàn thành ở đầu mỗi lượt trả lời."
      - `toolToggle` "Bấm thời lượng để mở/đóng công cụ": "Bấm nhãn thời lượng để mở hoặc thu gọn chi tiết công cụ của lượt."
      - `compact` "Bố cục thu gọn": "Giảm khoảng trắng, giữ nguyên cỡ chữ."
    - Nhóm **Dữ liệu**:
      - `tokenStats` "Thống kê token"
      - `fullTextSearch` "Tìm kiếm toàn văn"
      - `subagentInfo` "Thông tin subagent"
      - `exportMarkdown` "Xuất Markdown"
    - Nhóm **Agent**:
      - `stageUpdates` "Cập nhật theo giai đoạn": "Agent báo tiến độ ngắn trong lúc làm việc."
      - `efficientIO` "Tìm kiếm & đọc song song": "Agent gom các thao tác tìm và đọc độc lập vào một lượt."
      - `contextLimit` "Giới hạn context": "Tự nén context khi vượt ngưỡng."
    - Nhóm **Hội thoại**:
      - `branching` "Phân nhánh hội thoại"
      - `messageEdit` "Sửa tin nhắn"
      - `fileMenu` "Menu chuột phải cho file"
      - `runningGroup` "Nhóm hội thoại đang chạy"
      - `importer` "Nhập hội thoại"
  - **Cách hiển thị:**
    - Mục "Agy Lite" (`data-agy-lite-entry`) gắn vào cuối `[role="navigation"][aria-label="Sidebar"]` (hoặc selector thay thế trong probe). Bấm vào mở modal `data-agy-lite-panel` gồm 3 tab: "Thống kê", "Nhập hội thoại", "Cài đặt".
    - Hai tab đầu hiện "Sẽ có ở bản tiếp theo."
    - Tab Cài đặt:
      - Key chưa có feature đăng ký thì hiện nhãn "(chưa có)" và bị vô hiệu.
      - Có mục "Không khả dụng" liệt kê `unavailable()`.
      - Có nút "Tắt Agy Lite" / "Bật Agy Lite" để gửi `settings.set({enabled})`.
    - Đổi công tắc thì gọi `settings.set` rồi `registry.apply`.
    - Màu lấy từ biến CSS của trang. Đóng modal bằng Esc hoặc bấm ra ngoài.
  - `verify.mjs` đọc `globalThis.__agyLite` qua CDP.
- [ ] **Step 4:** Chạy `npm test`. Mong đợi: PASS.
- [ ] **Step 5 (leader làm với người dùng): kiểm tra Giai đoạn 0.**
  - Chạy `npm run build && powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1`.
  - Nhờ người dùng mở lại Antigravity, rồi chạy `node scripts/verify.mjs`. Mong đợi: `attached:true`, `mounted` chứa `panel`.
  - Người dùng mở bảng Agy Lite, bật/tắt thử một công tắc.
  - Đo RAM bằng `tools/measure-ram.ps1`, lần lượt tắt và bật Agy Lite. Mỗi lần thay đổi `config.json` thì khởi động lại app. Ghi kết quả vào `docs/notes/ram.md`. Mong đợi: sidecar ≤ 50 MB Private.
- [ ] **Step 6:** Commit `feat: Agy Lite panel and live verify script`.

### Task 9: F13 bố cục thu gọn + F3 mục lục

**Files:**
- Create: `renderer/features/compact.js`, `renderer/features/outline.js`
- Test: `tests/css-features.test.mjs`

**Interfaces:**
- Produces:
  - Feature `compact`: settingKey `compact`, requires `[]`. Đặt `html[data-agy-lite-compact]` và chèn CSS.
  - Feature `outline`: settingKey `outline`, requires `[]`. Đặt `html[data-agy-lite-outline]` và chèn CSS.
  - Mỗi feature export `CSS`.

- [ ] **Step 1: Viết test thất bại:**
  - `CSS` của compact chứa `html[data-agy-lite-compact]` và không có selector nào thiếu tiền tố đó.
  - Outline CSS nhắm `[data-testid="conversation-navigator"]` (hoặc selector probe).
  - `mount` trên document giả đặt attribute, và hàm unmount gỡ cả attribute lẫn `<style>`.
- [ ] **Step 2:** Chạy. Mong đợi: FAIL.
- [ ] **Step 3:** Cài đặt. Chuyển thể CSS từ `ref: lib/native-ui.js` L508–513 (outline) và L535–566 (compact). Đổi tiền tố attribute. Bỏ phần quy tắc của `compact-turn-meta`.
- [ ] **Step 4:** Chạy. Mong đợi: PASS.
- [ ] **Step 5:** Commit `feat: compact layout and pinned outline`.

### Task 10: F4 giao diện tiếng Việt

**Files:**
- Create: `renderer/i18n/vi-dict.js` (adapted từ `ref: lib/locales/vi.mjs`: entries, patterns, uiEntries, months), `renderer/features/i18n-vi.js` (adapted từ `ref: lib/native-i18n.js` localizer L1078–1321)
- Test: `tests/i18n.test.mjs`

**Interfaces:**
- Produces:
  - `createTranslator(dict) -> (text: string) -> string|null`. Thứ tự tra: `entries`, rồi `uiEntries`, rồi `patterns` (regex có capture, template `$1`). Có cache tối đa 4096 mục.
  - `EXCLUDE_SELECTOR` (string).
  - Feature `i18n-vi`: settingKey `vietnamese`, requires `[]`.

- [ ] **Step 1: Viết test thất bại:**
  - Lấy 3 cặp có thật trong `vi.mjs` entries: dịch đúng nguyên văn.
  - Khoảng trắng ở đầu và cuối được giữ nguyên.
  - Chuỗi không có trong từ điển trả `null`.
  - Lấy 1 pattern có capture trong `vi.mjs`: kết quả có giá trị capture.
  - `EXCLUDE_SELECTOR` chứa `[data-markdown-root]`, `[translate="no"]`, `[data-agy-lite-panel]`.
- [ ] **Step 2:** Chạy. Mong đợi: FAIL.
- [ ] **Step 3:** Cài đặt.
  - `mount`: một TreeWalker quét `document.body` và một MutationObserver (childList, subtree, characterData, attributeFilter `placeholder`, `title`, `aria-label`). Lưu bản gốc trong `WeakMap` để unmount khôi phục lại.
  - Xử lý mutation theo lô trong `requestAnimationFrame`.
  - Không mang theo bảng zh và custom-i18n.
- [ ] **Step 4:** Chạy. Mong đợi: PASS.
- [ ] **Step 5:** Commit `feat: Vietnamese UI localization`.

### Task 11: F1 thanh chỉ báo khung nhập

**Files:**
- Create: `renderer/features/composer-bar.js`, `renderer/features/quota.js`
- Test: `tests/composer-bar.test.mjs`

**Interfaces:**
- Consumes: `ctx.caps.service`, `ctx.session`, `tests/fixtures/quota-summary.json`.
- Produces:
  - `pickQuotaBuckets(summary, modelLabel) -> {fiveHour: Bucket|null, weekly: Bucket|null}`. `Bucket = {remaining: number /*0..1*/, resetAtIso: string|null}`. Chuyển thể từ `ref: native-ui.js` serializeQuotaGroups + resolveComposerQuotaBuckets (~L6650–6700), theo cấu trúc đã ghi trong probe.
  - `barModel({quota, state}) -> Item[]`. `Item = {kind:'quota5h'|'quotaWeek'|'context'|'speed', percent?, text, tooltip}`. Thứ tự **luôn là** quota5h, quotaWeek, context, speed. Mục nào không có dữ liệu thì bỏ khỏi mảng.
  - Feature `composer-bar`: settingKey `composerBar`, requires `['service']`.

- [ ] **Step 1: Viết test thất bại:**
  - Từ fixture: `pickQuotaBuckets(fixture, '<model trong fixture>')` cho `remaining` trong [0,1] và có `resetAtIso`.
  - `barModel({quota:{fiveHour:{remaining:0.62}, weekly:{remaining:0.4}}, state:{context:{usedPercent:86.7}, latestTps:133.5}})` trả kinds `['quota5h','quotaWeek','context','speed']` và text `['62%','40%','86.7%','133.5 tok/s']`.
  - `state:null` (landing) chỉ còn 2 mục quota.
  - `quota:null` thì bắt đầu bằng `context`.
  - Tooltip của `context` chứa tổng token chat dạng `Input … · Output … · Cache …`, rút gọn theo `K`/`M`.
- [ ] **Step 2:** Chạy. Mong đợi: FAIL.
- [ ] **Step 3:** Cài đặt.
  - Gọi `retrieveUserQuotaSummary({forceRefresh:false})` mỗi 60 s qua ticker (đếm tick). Lỗi thì 10 s sau thử lại.
  - Vẽ các vòng SVG nhỏ cạnh `[data-testid="model-selector-trigger"]` trong `.surface-composer-card`, gốc `data-agy-lite-root="composer-bar"`. Màu quota 5h dùng tông xanh dương, quota tuần dùng tông tím. Tooltip quota là "Còn X% · reset lúc HH:mm dd/MM".
  - Tự gắn lại khi composer bị render lại: kiểm tra mỗi tick, không dùng thêm observer.
- [ ] **Step 4:** Chạy. Mong đợi: PASS.
- [ ] **Step 5:** Commit `feat: composer quota, context and speed bar`.

### Task 12: F2 huy hiệu chưa đọc

**Files:**
- Create: `renderer/features/unread-badge.js`
- Test: `tests/unread-badge.test.mjs`

**Interfaces:**
- Consumes: `ctx.caps.store`.
- Produces:
  - `stripBadge(title) -> string`.
  - `badgeTitle(title, n) -> string`.
  - `nextUnread(prev: Map<id,status>, summaries, focused: boolean, unread: Set<id>) -> {statuses: Map, unread: Set}`.
  - Feature `unread-badge`: settingKey **null**, requires `['store']`.

- [ ] **Step 1: Viết test thất bại:**
  - `badgeTitle('Antigravity', 2) === '(2) Antigravity'`, `badgeTitle('(5) Antigravity', 0) === 'Antigravity'`, `stripBadge('(12) X') === 'X'`.
  - Hội thoại chuyển running → idle khi `focused:false` thì được thêm vào `unread`. Cùng chuyển đổi đó khi `focused:true` thì không thêm.
  - Hội thoại đang mở được bỏ khỏi `unread` khi focus.
- [ ] **Step 2:** Chạy. Mong đợi: FAIL.
- [ ] **Step 3:** Cài đặt.
  - Trạng thái running lấy theo `ref: native-client.js` runningConversationIds (L540–569), dựa trên `store().getState().trajectorySummaries`.
  - Gọi `subscribe` của store nếu có, nếu không thì dựa vào ticker.
  - Một MutationObserver trên `<title>` để áp lại huy hiệu, có cờ chống lặp. Sự kiện focus thì xóa unread của hội thoại đang mở.
- [ ] **Step 4:** Chạy. Mong đợi: PASS.
- [ ] **Step 5:** Commit `feat: unread badge in window title`.

### Task 13: F6 thời lượng lượt + bấm để mở/đóng công cụ

**Files:**
- Create: `renderer/features/turn-timing.js`
- Test: `tests/turn-timing.test.mjs`

**Interfaces:**
- Consumes: `ctx.session` (Turn.completedAtIso, durationMs, toolCalls, status).
- Produces:
  - `formatDuration(ms) -> string`.
  - `timingLabel(turn) -> string|null`.
  - Feature `turn-timing`: settingKey `turnTiming`, requires `[]`. Phần mở/đóng công cụ chỉ chạy khi `settings.toolToggle` bật.

- [ ] **Step 1: Viết test thất bại:**
  - `formatDuration`: `45000 → '45s'`, `83000 → '1m 23s'`, `3723000 → '1h 2m'`, `900 → '<1s'`.
  - `timingLabel` với `status:'running'` → null. Với `status:'complete', durationMs:83000` → `'⏱ 1m 23s'`.
- [ ] **Step 2:** Chạy. Mong đợi: FAIL.
- [ ] **Step 3:** Cài đặt.
  - Ghép turn với phần tử `[data-testid="worked-for-collapsible"]` theo cách của `ref: native-ui.js` (~L8006–8110, findWorkedCollapsible, theo thứ tự lượt).
  - Đổi text của nhãn và lưu text gốc để unmount khôi phục.
  - Khi `toolToggle` bật: bấm nhãn thì gọi click lên trigger collapsible gốc của Antigravity. Không tự vẽ danh sách công cụ.
  - Tooltip hiện thời điểm hoàn thành `HH:mm:ss dd/MM`.
- [ ] **Step 4:** Chạy. Mong đợi: PASS.
- [ ] **Step 5:** Commit `feat: turn duration label with tool toggle`.

### Task 14: Nghiệm thu Giai đoạn 1 (leader làm với người dùng)

- [ ] **Step 1:** Chạy `npm test`. Mong đợi: toàn bộ PASS.
- [ ] **Step 2:** Cài lại bằng `install.ps1`, nhờ người dùng mở lại app, rồi chạy `node scripts/verify.mjs`. Mong đợi: `mounted` chứa `panel, compact, outline, i18n-vi, composer-bar, unread-badge, turn-timing` và `unavailable` rỗng.
- [ ] **Step 3:** Đo RAM tắt/bật như Task 8 Step 5, ghi vào `docs/notes/ram.md`. Mong đợi: tổng tăng thêm ≤ 100 MB Private. Nếu vượt thì dừng lại, tìm nguyên nhân trước khi làm kế hoạch 2.
- [ ] **Step 4:** Người dùng thử tay từng tính năng theo danh sách:
  - Thanh khung nhập đúng thứ tự.
  - Huy hiệu `(N)` hiện khi một hội thoại chạy nền xong.
  - Mục lục luôn hiện.
  - Menu đã thành tiếng Việt.
  - Nhãn thời lượng hiện, bấm vào mở/đóng công cụ.
  - Bố cục đã gọn.
  - Bảng Agy Lite bật/tắt được từng mục.
- [ ] **Step 5:** Commit `docs: phase 1 acceptance results`.

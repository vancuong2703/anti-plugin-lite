# Agy Lite: thiết kế

Ngày: 2026-12-08 · Trạng thái: chờ duyệt · Đã qua builder check

## 1. Mục đích

Người dùng đang chạy **Agy Powertools 2.19.21** (plugin cho Google Antigravity 2.0) và thấy nó tốn RAM. Đo trên máy họ (Windows 11, mở app bằng shortcut, đo sau 90 giây):

| | Powertools tắt | Powertools bật | Chênh lệch |
|---|---|---|---|
| Working Set | 1852 MB | 2324 MB | +472 MB |
| Private | 804 MB | 1128 MB | **+324 MB** |

Họ muốn một bản **lite**: chỉ giữ 17 tính năng họ thật sự dùng, phần lớn mượn cách làm của Powertools, và tốn ít RAM hơn hẳn.

**Thước đo thành công:** dùng cùng phương pháp đo như trên, phần RAM Private tăng thêm khi bật Agy Lite **≤ 100 MB** (Powertools là 324 MB). 17 tính năng chạy đúng trên bản Antigravity đang cài trên máy.

## 2. Mục tiêu, không phải mục tiêu, phản mục tiêu

**Mục tiêu**
- Có đủ 17 tính năng ở mục 5.
- Mỗi tính năng có công tắc bật/tắt riêng, trừ huy hiệu chưa đọc (F2) luôn bật.
- Khi Antigravity cập nhật làm hỏng một chỗ móc vào, chỉ tính năng dùng chỗ đó tắt đi, phần còn lại vẫn chạy và Antigravity không bị lỗi.

**Không phải mục tiêu**
- Không hỗ trợ macOS, Linux, WSL, SSH remote. Chỉ làm cho Windows.
- Không có: đa tài khoản, proxy, đồng bộ nhiều máy, tự cập nhật, dashboard biểu đồ, dịch bằng AI, subagent ngoài, hiệu ứng WebGL/beam/quả cầu 3D, 12 ngôn ngữ còn lại.
- Không gọi mạng ra ngoài: không lấy tỷ giá, không tải bảng giá, không check GitHub.

**Phản mục tiêu** (nếu xảy ra thì coi như thất bại, dù tính năng vẫn chạy)
- RAM tăng thêm gần bằng Powertools.
- Plugin làm mất, hỏng hoặc sửa hội thoại sẵn có của người dùng. Riêng F10 (sửa tin nhắn) thì được phép, vì đó là hành vi gốc của Antigravity khi người dùng chủ động sửa.
- Chạy song song với Powertools rồi chèn chồng UI lên nhau.
- Có tiến trình hoặc timer chạy nền liên tục làm việc nặng (quét database, parse file) khi người dùng không mở gì.

## 3. Ràng buộc

- **Nền tảng:** Windows 11. Antigravity cài ở `%LOCALAPPDATA%\Programs\Antigravity`. Node v24.20.0 có trong PATH; ngoài ra Antigravity có sẵn `agy-node`. Engine yêu cầu Node ≥ 22.13 (cần `node:sqlite`).
- **Cách plugin chạy được:** Antigravity nạp plugin từ `~/.gemini/config/plugins/<name>/` (gồm `plugin.json` và `sidecars/<x>/sidecar.json`), bật/tắt qua `~/.gemini/config/config.json` → `plugins.<name>.enabled`. Sidecar là một tiến trình Node do Antigravity khởi động.
- **Giao diện chỉ chèn vào được qua cổng debug:** Antigravity phải chạy với `--remote-debugging-port=0`. Chromium ghi cổng vào `%APPDATA%\Antigravity\DevToolsActivePort`. Sidecar kết nối CDP, rồi chèn script bằng `Page.addScriptToEvaluateOnNewDocument` cộng với `Runtime.evaluate`.
- **Antigravity không có API công khai.** Mọi chỗ móc vào đều dựa trên nội bộ chưa công bố: tên đã minify, React fiber, `data-testid`, trường protobuf. Ở thời điểm thiết kế đã xác nhận được trên Antigravity 2.33–2.38. Phải dò theo hình dạng (shape) như Powertools đang làm, không hard-code tên minify.
- **Giấy phép:** Powertools dùng MIT. Mọi file chép hoặc chuyển thể phải giữ thông báo bản quyền gốc, kèm một file `NOTICE` ghi nguồn (commit `3a26f313` của `github.com/WhiteBr1ck/agy-powertools`).
- **Bản tham chiếu:** `.ref/agy-powertools/` trong repo này (bị gitignore). Các đường dẫn `ref:` bên dưới trỏ vào đó.
- **Môi trường thật để kiểm thử:** người xây chạy ngay trên máy của người dùng. Antigravity đang cài bản **2.38.0** (trong khoảng Powertools hỗ trợ). App đang chạy với cổng debug, nên người xây có thể kết nối CDP trực tiếp để dò binding, selector và kiểm tra từng tính năng. Mỗi lần cần đóng hoặc mở lại app, phải nhắc người dùng trước nếu họ có thể đang làm việc trong đó.
- **`agy` CLI đã kiểm tra trên máy:** nằm ở `%LOCALAPPDATA%\agy\bin\agy`. Có các cờ `-p/--print`, `--output-format text|json|stream-json`, `--json-schema <chuỗi hoặc file>`, `--mode accept-edits|auto|plan`, `--model`, `--print-timeout`, và lệnh con `conversations (list, clean, compact)`.
- **Shortcut hiện có** (Powertools đã vá sẵn cờ debug, ghi trong `plugin_data/agy-powertools/launcher-state.json`): Start Menu `Antigravity.lnk`, taskbar `User Pinned\TaskBar\Antigravity.lnk`, `OneDrive\Desktop\Antigravity.lnk`.

## 4. Cách tiếp cận

| Cách | Mô tả | Đánh đổi |
|---|---|---|
| A. Cắt gọt Powertools | Fork toàn bộ rồi xóa phần thừa | Nhanh có bản chạy được, nhưng code ~72k dòng đan xen trong các file 9–10k dòng, xóa dễ sót phần chạy ngầm nên RAM giảm ít |
| B. Viết mới hoàn toàn | Tự dò lại toàn bộ nội bộ Antigravity | Gọn nhất nhưng lâu, nhiều lỗi, làm lại những gì Powertools đã giải xong |
| **C. Khung mới + mượn có chọn lọc** ✅ | Tự viết khung (sidecar, cài đặt, UI) cho đúng 17 mục, chép hoặc chuyển thể những module "khó" đã được kiểm chứng | Gần gọn như B, rủi ro gần thấp như A |

**Người dùng chọn C**, vì mục đích là giảm RAM (A khó đạt) mà không phải dò lại từ đầu (B).

## 5. Tính năng (đã chốt với người dùng)

Ký hiệu nguồn: `ref:` là file trong Powertools để tham khảo.

### Nhóm giao diện

**F1. Thanh chỉ báo ở khung nhập.** Các chỉ báo nằm cạnh nút chọn model (`[data-testid="model-selector-trigger"]` trong `.surface-composer-card`), theo đúng thứ tự: **quota 5h → quota tuần → context → tok/s**.
- Quota 5h và quota tuần là hai vòng tròn nhỏ riêng, có % **còn lại**, mỗi cái một màu. Rê chuột vào sẽ hiện thời điểm reset. Chỉ để xem, không bấm được.
- Dữ liệu quota lấy từ chính service của Antigravity: `service().retrieveUserQuotaSummary({forceRefresh})`. Plugin **không đọc token**. Poll mỗi 60 s, khi lỗi thì chờ 10 s rồi thử lại. Chọn nhóm quota theo model đang chọn. ref: `native-ui.js` refreshAccount (~L1845–1945), resolveComposerQuotaBuckets (~L6650–6700).
- Context và tok/s giống Powertools. Rê chuột vào context sẽ hiện **tổng token của chat này** (input / output / cache), là một phần của F5. ref: `context.mjs` contextSnapshot, `session-parser.mjs` parseSessionData.

**F2. Huy hiệu chưa đọc.** Khi một hội thoại chạy xong lúc cửa sổ không được focus, tiêu đề đổi thành `(N) Antigravity`, taskbar cũng hiện theo. Focus lại hoặc mở hội thoại đó thì số tự giảm. **Luôn bật, không có công tắc.** ref: `native-ui.js` syncTaskbarBadge (~L9440–9482).

**F3. Luôn hiện mục lục hội thoại.** Dùng CSS ép `[data-testid="conversation-navigator"]` luôn hiện. Không tự vẽ mục lục riêng: nếu thanh gốc không tồn tại thì bỏ qua, không làm gì. ref: `native-ui.js` L508–513.

**F4. Giao diện tiếng Việt.** Chỉ có tiếng Việt. Từ điển lấy từ `ref: lib/locales/vi.mjs` (entries, patterns, uiEntries). Cơ chế là TreeWalker kết hợp MutationObserver, thay text node và các thuộc tính `placeholder`/`title`/`aria-label`. Không dịch nội dung chat, code, terminal (`[data-markdown-root]`, v.v.). ref: `native-i18n.js` localizer (~L1078–1321). Cắt bỏ phần zh/zh-TW và custom-i18n hot reload.

**F6. Thời lượng mỗi lượt, bấm để mở/đóng công cụ.** Đổi nhãn `[data-testid="worked-for-collapsible"]` thành thời gian của lượt. Bấm vào nhãn đó là mở hoặc đóng toàn bộ chi tiết công cụ của lượt. Không có thống kê cuối lượt (turnMeta). ref: `native-ui.js` ~L8006–8110, Completion ~L6555–6572.

**F13. Bố cục thu gọn.** Khoảng 35 dòng CSS gắn với `html[data-agy-lite-compact]`. ref: `native-ui.js` ~L535–566.

### Nhóm dữ liệu (sidecar đọc file, chỉ đọc khi có yêu cầu)

**F5. Thống kê token.**
- *Từng chat:* hiện trong popover của chỉ báo context (F1).
- *Toàn bộ:* tab "Thống kê" trong bảng Agy Lite (mục 6.4). Lọc theo hôm nay / 7 ngày / từ trước đến nay. Hiện tổng input / output / cache và danh sách hội thoại tốn nhiều token nhất. **Không có biểu đồ.**
- Chỉ quét database khi mở tab. Kết quả cache trong bộ nhớ theo stamp `mtime:size` của từng file, **không ghi cache ra đĩa** và không có timer nền. ref: `analytics.mjs` usageDashboard/requestEvents, `database.mjs`, `protobuf.mjs`.

**F8. Tìm kiếm toàn văn** trong ô tìm hội thoại gốc (`input[placeholder="Search for conversations..."]`). Tìm trong nội dung tin nhắn, code và lệnh, rồi nhảy tới đúng lượt. Gần như chép nguyên `ref: lib/transcript-search.mjs` (pure Node). UI chuyển thể từ `native-ui.js` NativeSearchEnhancer (~L9234–9300).

**F12. Thông tin subagent.** Mỗi subagent hiện model, context, token và chi phí ước tính. ref: `subagents.mjs`, `native-client.js` subagents() (~L1113–1140), RPC `subagents.stats`. *Vị trí hiển thị:* Powertools đặt trong bảng Overview. Lite đặt ở popover của chỉ báo context (F1), có thêm mục "Subagent".

**F15. Xuất Markdown.** Thêm mục "Xuất Markdown" vào menu của hội thoại. Hiện hộp thoại lưu file. Gần như chép nguyên `ref: session-parser.mjs` exportConversationMarkdown / formatConversationMarkdown (~L737–1055).

### Nhóm móc sâu (cần binding nội bộ của renderer)

**F7. Chèn hướng dẫn vào request.** Có hai công tắc: "Cập nhật theo giai đoạn" (`stageUpdates`) và "Tìm kiếm & đọc song song" (`efficientIO`). Cả hai **mặc định bật**, vì người dùng chủ động chọn. Văn bản prompt chép nguyên từ `ref: native-client.js` L1338–1339. Cơ chế: bọc resolver CascadeConfig và `sendUserCascadeMessage`, sau đó thêm `PromptSection` vào `plannerConfig.promptSectionCustomizationConfig.appendPromptSections`. ref: configureRequest (~L1340–1408).

**F14. Giới hạn context.** Có các mức: Tắt (mặc định), 256k, 500k, 1M. Cơ chế là đặt `checkpointConfig.maxTokenLimit/tokenThreshold` trong cùng hàm configureRequest với F7.

**F9. Phân nhánh hội thoại.** Thêm "Phân nhánh" vào menu hội thoại và một nút ở chân mỗi câu trả lời. Gọi `forkConversation({sourceCascadeId, forkAtStepIndex, targetForkWorkspace:1})`, sau đó đặt tên mới `<tên gốc> (k)` qua `updateConversationAnnotations` rồi chuyển sang hội thoại mới. Nếu gặp lỗi "invoked subagents" thì dùng cách dự phòng side-question như Powertools. ref: `native-client.js` ~L1630–1724, `native-ui.js` branchAndNavigate (~L8142–8156).

**F10. Sửa tin nhắn tại chỗ.** Thêm nút sửa trên tin nhắn của người dùng. Khung nhập gốc được nạp lại nội dung cũ. Khi gửi: `revertToIndex(cascadeId, stepIndex-1, {conversationOnly:true})` rồi `sendMessage({..., resend:'edit'})`. Nếu gửi lỗi sau khi đã revert thì trả bản nháp về khung nhập. Esc để hủy. ref: `native-client.js` ~L1736–2121.

**F11. Menu chuột phải cho file.** Áp dụng cho liên kết `file://` trong chat và cây Files. Có các hành động: mở bằng ứng dụng (kèm nhảy dòng), mở thư mục chứa file, copy đường dẫn, đính kèm vào chat. Danh sách ứng dụng và cú pháp nhảy dòng (VS Code `-g file:line:col`, Notepad++ `-n`, v.v.) lấy từ `ref: launcher.mjs` discoverOpenWithApps / openFileWithApp (~L3121–3300). Chỉ phần Windows.

**F16. Nhóm hội thoại đang chạy.** Ghim các chat đang chạy, subagent và mục chờ duyệt lên đầu thanh bên. Nhóm tự ẩn khi không có gì chạy. Trạng thái "đang chạy" lấy từ store của Antigravity (`trajectorySummaries`). ref: `native-sidebar-monitor.js`, `native-client.js` runningConversationIds (~L540–569). Bỏ preview hover-card và beam.

### Nhóm nhập hội thoại

**F17. Nhập hội thoại từ Claude Code và ChatGPT thành hội thoại gốc của Antigravity.** Đây là tính năng mới, Powertools không có. Xem chi tiết ở mục 7.

## 6. Kiến trúc

### 6.1 Thành phần

```
~/.gemini/config/plugins/agy-lite/
  plugin.json
  sidecars/host/sidecar.json      command node main.mjs, restart_policy always, has_web_ui false (*)
  sidecars/host/main.mjs          entry
  lib/  (sidecar, Node ESM)
    cdp.mjs          tìm cổng debug, /json/list, kết nối WebSocket, attach hub target, inject, binding RPC
    rpc.mjs          bảng method RPC (một switch duy nhất)
    settings.mjs     settings.json trong plugin_data/agy-lite, validate, ghi atomic
    protobuf.mjs     (chép) wire reader
    database.mjs     (chuyển thể) đọc conversations/<id>.db bằng node:sqlite, read-only
    session.mjs      (chuyển thể) parse transcript và DB → turns, tokens, context, tok/s
    stats.mjs        (chuyển thể) tổng hợp token toàn cục theo yêu cầu
    search.mjs       (chép) transcript-search
    export-md.mjs    (chép) formatter Markdown
    open-with.mjs    (chuyển thể) tìm ứng dụng mở file trên Windows, cú pháp nhảy dòng
    import/          F17: claude-code.mjs, chatgpt.mjs, mapper.mjs, agy-cli.mjs, writer.mjs
  renderer/  (chạy trong trang, nối thành một IIFE)
    bindings.js      (chuyển thể) dò binding theo shape, chỉ những binding cần dùng
    adapter.js       service(), store(), fork, edit, configureRequest, running, unread
    i18n-vi.js       localizer chỉ tiếng Việt cộng từ điển vi
    ui/*.js          từng tính năng một file, mỗi file export {id, mount(), unmount()}
    styles.css
  scripts/install.mjs, uninstall.mjs, install.ps1
```
(*) Nếu Antigravity bắt buộc `has_web_ui` thì để true và trả một trang trống. Người xây kiểm tra.

### 6.2 Vòng đời

1. Antigravity khởi động sidecar. Sidecar đọc `DevToolsActivePort` và poll `/json/list` **mỗi 5 s**, nhưng chỉ cho tới khi đã attach. Sau đó chỉ poll lại khi CDP mất kết nối hoặc có target mới, nghe qua `Target.setDiscoverTargets` thay vì poll nếu làm được.
2. Khi attach hub target (trang https loopback, tiêu đề "Antigravity"): thêm binding `__agyLiteHost`, rồi đọc danh sách tên khai báo trong `/main.js` (cache theo phiên bản Antigravity trong `plugin_data/agy-lite/`). Sau đó inject IIFE, có guard theo version và hash để không chạy hai lần.
3. Trong renderer: `bindings.js` dò binding và trả về một **bản đồ khả năng** (capability map), ví dụ `{service, store, cascadeSchema, lexical, router, …: true/false}`. Mỗi tính năng khai báo những khả năng nó cần (ví dụ F7 và F14 cần `cascadeSchema` và `service`; F10 cần `service` và `lexical`). Thiếu khả năng nào thì **chỉ tắt những tính năng cần nó** và ghi vào danh sách "tính năng không khả dụng" (hiện trong tab Cài đặt). Không throw làm hỏng cả gói. *(Quyết định của leader.)*
4. Mỗi tính năng tự mount khi công tắc bật và unmount sạch khi tắt: gỡ DOM, observer, timer, CSS.

### 6.3 Ngân sách tài nguyên (để đạt mục tiêu RAM)

- Sidecar không có web server, không có runtime HTTP server, không ghi cache thống kê ra đĩa, không gọi mạng ra ngoài.
- Cache DB/parse trong bộ nhớ có giới hạn: tối đa 16 hội thoại (Powertools dùng 128). Thống kê toàn cục duyệt từng file một, tổng hợp xong thì bỏ object chi tiết.
- Renderer: một `setInterval` chung mỗi 2 s, chỉ chạy khi `document.visibilityState === 'visible'`. Mỗi tick chỉ gọi RPC `stamp` (rẻ). RPC `state` (nặng) chỉ gọi khi stamp của hội thoại hiện tại đổi.
- MutationObserver: một observer cho i18n và một cho các mount point UI. Không có nhiều observer phủ cả document.
- **Cách đo:** dùng `tools/measure-ram.ps1` (chính script đã đo ở mục 1). Script cộng toàn bộ tiến trình `Antigravity.exe`; sidecar cũng chạy dưới tên `Antigravity.exe`, nên con số **đã bao gồm sidecar**. Mỗi lần đo: mở app bằng shortcut, chờ 90 giây, đo một lần với Agy Lite tắt và một lần bật. Ngoài cửa sổ chính, không mở thêm hội thoại nào.
- **Chia ngân sách** *(quyết định của leader)*: sidecar ≤ 50 MB Private (sidecar Node của các plugin khác đo được ~39–48 MB), phần renderer và GPU tăng thêm ≤ 50 MB. Tổng ≤ 100 MB.
- **Cổng kiểm tra theo giai đoạn:** sau mỗi giai đoạn ở mục 9 đều đo. Con số cộng dồn tới giai đoạn đó phải ≤ 100 MB. Nếu vượt thì dừng lại xử lý trước khi làm tiếp.

### 6.4 Bảng Agy Lite

Thêm một mục "Agy Lite" vào cuối thanh bên trái. Bấm vào sẽ mở một modal tự vẽ bằng DOM thuần, dùng biến màu theme của Antigravity, không phụ thuộc component nội bộ. Modal có 3 tab:
- **Thống kê:** F5 toàn cục.
- **Nhập hội thoại:** F17.
- **Cài đặt:** các công tắc theo nhóm, mục chọn giới hạn context, danh sách tính năng không khả dụng, nút "Tắt Agy Lite".

Lý do: Powertools dùng route `/powertools` và component nội bộ (createFileRoute, HC/JC…). Cách đó đẹp hơn nhưng thêm nhiều binding dễ gãy và tốn RAM. Đây là quyết định của leader, người dùng chưa xem giao diện này.

### 6.5 Cài đặt và gỡ

- `install.ps1` sẽ: chép vào `~/.gemini/config/plugins/agy-lite`, đặt `plugins.agy-lite.enabled=true`, **đặt `plugins.agy-powertools.enabled=false`** (không gỡ Powertools, để có thể bật lại), và đảm bảo các shortcut Antigravity có `--remote-debugging-port=0` (logic vá `.lnk` qua PowerShell, chuyển thể từ `ref: launcher.mjs` configureLaunchers nhánh win32). Trước khi sửa `config.json` thì sao lưu.
- Không tự đóng Antigravity. Cài xong thì báo người dùng mở lại app.
- Phạm vi vá shortcut: Desktop (kể cả OneDrive Desktop), Start Menu Programs, `User Pinned\TaskBar`. Shortcut đã có cờ debug từ trước (do Powertools vá) thì ghi là `preexisting` và không bao giờ gỡ cờ của nó.
- `uninstall.ps1` gỡ plugin. Nó chỉ gỡ cờ debug ở những shortcut mà chính Agy Lite đã thêm (ghi trong `launcher-state.json`). Nó không tự bật lại Powertools mà in ra hướng dẫn.
- Nghiệm thu từng giai đoạn gồm `scripts/verify.mjs` (kiểm tra tự động qua CDP) và người dùng thử tay các tính năng của giai đoạn đó.

## 7. F17: nhập hội thoại

### 7.1 Hành vi người dùng thấy

Tab "Nhập hội thoại" có các bước:
1. Chọn nguồn: **Claude Code**, sidecar liệt kê `~/.claude/projects/*/*.jsonl` kèm tiêu đề, ngày và số tin; hoặc **ChatGPT**, người dùng chọn file `conversations.json` từ bản xuất dữ liệu, plugin liệt kê các hội thoại bên trong.
2. Chọn một hoặc nhiều hội thoại, chọn workspace đích (mặc định là thư mục `cwd` ghi trong file Claude Code, nếu có).
3. Bấm Nhập. Thanh tiến trình hiện cho từng hội thoại. Xong thì hội thoại xuất hiện trong danh sách của Antigravity với tiêu đề có tiền tố `[Claude Code]` hoặc `[ChatGPT]`, mở ra được và **chat tiếp được**.

### 7.2 Chuyển đổi

- Tin nhắn người dùng thành bước USER_INPUT, tin nhắn assistant thành bước phản hồi của planner. Khối thinking (nếu có) giữ lại thành thinking.
- Ánh xạ công cụ cố định, không cần AI. Tên tham số phải đối chiếu lại với transcript thật của Antigravity trên máy:

  | Claude Code | Antigravity |
  |---|---|
  | Bash | run_command (CommandLine, Cwd) |
  | Read | view_file (AbsolutePath) |
  | Edit / MultiEdit / Write | edit_file / write_file (TargetFile) |
  | Grep | search (Query/Pattern) |
  | Glob | find_by_name (Pattern) |

- **Phần lệch chuẩn** (công cụ không có bản tương đương như subagent/Task, WebSearch, MCP lạ, code interpreter hay tạo ảnh của ChatGPT; hoặc output công cụ dài hơn 8.000 ký tự) được gửi cho **`agy` CLI**: `agy -p "<prompt>" --output-format json --json-schema <schema> --mode plan --model <model nhanh>`. CLI trả JSON theo schema: hoặc là một bước công cụ Antigravity tương đương, hoặc là một bước văn bản mô tả ngắn, hoặc bản rút gọn output. Không truyền `--dangerously-skip-permissions`.
- Nếu `agy` không chạy được thì phần lệch chuẩn chỉ ghi thành văn bản mô tả, có thông báo cho người dùng.
- Hội thoại tạm mà `agy -p` tạo ra phải được dọn sau khi nhập xong (dùng `agy conversations` hoặc `deleteCascadeTrajectory`). Người xây kiểm tra cách nào hoạt động.

### 7.3 Ghi vào Antigravity: rủi ro lớn nhất, cần spike trước

Những gì đã biết từ code Powertools:
- Mỗi hội thoại gồm: `~/.gemini/antigravity/conversations/<id>.db` (SQLite: `steps(idx, step_type, status, metadata, step_payload)`, `gen_metadata(idx, data)`, `trajectory_metadata_blob(id='main', data)`) và `~/.gemini/antigravity/brain/<id>/.system_generated/logs/transcript.jsonl`.
- Powertools chỉ *đọc* DB, và chỉ giải mã metadata cùng checkpoint, **không giải mã `step_payload` của tin nhắn/công cụ**. Không có RPC nào nhận một danh sách bước dựng sẵn. `forkConversation` chỉ sao chép từ hội thoại có sẵn.
- UI đọc hội thoại qua RPC của language server (`getCascadeTrajectory`, `trajectorySummaries`). Chưa rõ server có tự nhận một file `.db` mới hay không.

Hướng khả thi nhất (giả thuyết): schema protobuf của các bước có sẵn trong bundle renderer (protobuf-es, cùng module với `CascadeConfigSchema`). Có thể dựng bước bằng chính schema đó trong renderer (`create(Schema, …)` rồi `toBinary`), gửi bytes về sidecar để ghi `.db` và `transcript.jsonl`.

**Spike bắt buộc trước khi xây F17** (giai đoạn 4), kết quả ghi vào `docs/superpowers/specs/f17-spike.md`:
1. Khi Antigravity đang đóng: chép một hội thoại có sẵn (`.db` và thư mục `brain/<id>`) sang một UUID mới. Mở app, kiểm tra hội thoại mới có hiện không, mở được không, gửi tiếp tin được không. Cần sửa gì thêm, ví dụ `conversation_summaries.db` hay id bên trong file?
2. Tìm schema của step trong bundle renderer. Thử dựng lại đúng một bước từ bytes có sẵn (decode → encode phải ra giống hệt).
3. Thử ghi một hội thoại tối thiểu tự dựng: 1 lượt người dùng, 1 phản hồi, 1 `run_command`.

**Nếu spike thất bại** (Antigravity không nhận file tự dựng, hoặc không chat tiếp được): **người dùng đã duyệt trước là tự chuyển sang "cách A"**. Cách A tạo một hội thoại mới trong workspace đích, đặt tiêu đề có tiền tố như trên, và đính kèm lịch sử cũ thành file Markdown. File này dùng chung formatter với F15; các phần lệch chuẩn vẫn qua `agy` như mục 7.2, và output dài được rút gọn. Tin nhắn đầu tiên dặn agent đọc lịch sử và chờ người dùng hỏi tiếp, không tự làm gì. Chat tiếp được bình thường. Báo kết quả spike cho người dùng, nhưng không cần hỏi lại.

**An toàn:** F17 chỉ tạo file mới, không bao giờ ghi đè hay sửa file hội thoại đã có. Ghi khi Antigravity đang chạy chỉ được phép nếu spike chứng minh là an toàn. Nếu không an toàn thì nhập theo **hàng đợi**: lưu yêu cầu nhập vào `plugin_data/agy-lite/import-queue/`, và lần mở app tiếp theo sidecar sẽ ghi file *trước khi* attach. Nếu spike cho thấy phải ghi trước khi language server khởi động mà sidecar không kịp, người xây dùng cách khác trong cùng tinh thần, ví dụ một bước ở launcher, rồi ghi lý do lại. *(Hàng đợi là mặc định leader đề xuất, người dùng không phản đối.)*

## 8. Xử lý lỗi và an toàn

- Mọi hook trong renderer được bọc try/catch. Khi lỗi lặp lại 3 lần, tính năng đó tự tắt trong phiên và hiện trong mục "không khả dụng".
- Hook request (F7, F14): nếu không tìm thấy schema thì không chèn gì và gửi request gốc nguyên vẹn. Không bao giờ được làm hỏng việc gửi tin.
- Bảng RPC kiểm tra tham số đầu vào: id hội thoại theo regex `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$`. Đường dẫn file phải nằm trong workspace hoặc là file người dùng chọn. Payload binding tối đa 512 KB.
- Chỉ đọc DB ở chế độ read-only (`PRAGMA query_only`), trừ phần ghi file mới của F17.

## 9. Các giai đoạn

| Giai đoạn | Nội dung | Điều kiện xong |
|---|---|---|
| 0 | Khung: cài/gỡ, sidecar, CDP và inject, bindings, settings, bảng Agy Lite | Cài được, bảng mở được, đo RAM nền |
| 1 | F1, F2, F3, F4, F6, F13 | Chạy trên máy người dùng, đo RAM |
| 2 | F5, F8, F12, F15 | Như trên |
| 3 | F7, F14, F9, F10, F11, F16 | Như trên |
| 4 | Spike F17, rồi F17 gốc (hoặc cách A nếu spike thất bại) | Nhập thành công một hội thoại Claude Code và một hội thoại ChatGPT, chat tiếp được |

## 10. Kiểm thử

- `node --test` cho các module thuần: protobuf, parse DB và transcript (dùng fixture trong `ref: tests/`), stats, search, export-md, open-with argv, importer và mapper (fixture tự tạo cho Claude Code jsonl và ChatGPT json).
- Kiểm tra trên app thật qua CDP: một script `scripts/verify.mjs` kết nối cổng debug và kiểm tra từng tính năng đã mount (selector `data-agy-lite-*`), liệt kê binding thiếu.
- Đo RAM: chuyển thể script đo đã dùng ở mục 1, chạy ở mỗi giai đoạn.

## 11. Quyết định của leader (người dùng chưa xác nhận rõ)

- Tên plugin `agy-lite`, code đặt ở `C:\TOOL\anti-mode-frontend`.
- Chỉ hỗ trợ Windows.
- Cài Agy Lite thì tắt (không gỡ) Powertools.
- Có bảng Agy Lite riêng (modal), thay cho route và trang như Powertools.
- F12 hiện trong popover context, không có bảng Overview.
- Chi phí ước tính (F12) dùng bảng giá tĩnh trong code, chỉ tính USD, không tải giá mới.
- F7 mặc định bật, F14 mặc định tắt.
- Thống kê toàn cục không có biểu đồ, lọc theo 3 mốc thời gian.
- Tiền tố tiêu đề `[Claude Code]` / `[ChatGPT]` cho hội thoại nhập.

## 12. Để người xây quyết

- Cách chia nhỏ module, đặt tên hàm, cách ghép IIFE (nối file hay dùng esbuild).
- Màu của hai vòng quota, kiểu popover, bố cục modal, trong giới hạn dùng biến theme của Antigravity.
- Chiến lược cache cụ thể, miễn là đúng ngân sách ở mục 6.3.
- Model cụ thể dùng cho `agy -p`. Chọn model nhanh nhất có trong `agy`.

# Bàn giao công việc — Hoàn tất F17 Native Importer & Local Conversation Mover

- **Ngày cập nhật:** 2026-12-09
- **Dự án:** `c:\TOOL\anti-mode-frontend` (Agy Lite `0.1.0`, chạy trên Antigravity `2.39`, Windows 11, PowerShell 5.1)
- **Tài liệu bàn giao liền trước:** `docs/notes/handoff-import-and-move-2026-12-09.md`

---

## 1. Trạng thái Repo, Commit & Bản cài hiện tại

- **Nhánh:** `main` @ `3affa33` (đã đồng bộ hoàn toàn với `origin/main` — `https://github.com/vancuong2703/anti-plugin-lite.git`).
- **2 commit lớn đã hoàn tất và push:**
  1. `bded301` — `feat: add lossless local conversation mover, quota popover rings, and early quota reset sync` (20 files):
     - Rà soát và sửa 7 lỗi ổn định cho chức năng chuyển hội thoại cục bộ (`move-conversation`).
  2. `3affa33` — `feat: add native data importer for Claude Code, ChatGPT/Codex app, and ChatGPT Web` (29 files, quét bí mật `NO_SECRETS_FOUND`):
     - Hoàn thiện toàn bộ F17 Importer từ Spike Cách B (`GO`), parser/planner, executor/ledger + 5 RPC bảo mật, đến UI native trong Antigravity Settings.
- **Kiểm thử & bản cài đặt:**
  - `npm test`: **477/477 pass, 0 fail**.
  - `npm run build` & `powershell -ExecutionPolicy Bypass -File install.ps1`: **exit code 0** (`Đã cài Agy Lite 0.1.0. Hãy mở lại Antigravity.`).
- **Lưu ý working tree:**
  - File `docs/notes/Tiếp-Tục-Phiên-Làm-Việc-Claude-20261208-231305.md` là ghi chú cá nhân untracked và **chứa email cá nhân** → **tuyệt đối không `git add` hay commit** file này.
  - File bàn giao hiện tại (`docs/notes/handoff-f17-complete-2026-12-09.md`) được tạo mới trên đĩa và chưa commit/push.

---

## 2. Những phần đã hoàn thành & kiểm chứng

### Giai đoạn 1 — Local Conversation Mover (`move-conversation`, commit `bded301`)
- Kiểm toán và xử lý 7 lỗi ổn định cho luồng chuyển hội thoại cục bộ giữa các workspace.

### Spike Cách B — Native Antigravity 2.39 SQLite Contract (`docs/superpowers/specs/f17-spike.md`)
- Kết luận **GO — Cách B**: ghi trực tiếp SQLite hội thoại native theo đúng contract của Antigravity 2.39:
  - `PRAGMA page_size = 32768;` **trước** `PRAGMA journal_mode = WAL;` và `CREATE TABLE`.
  - `PRAGMA user_version = 1;`.
  - Ghi đúng `raw_summary` Field `16` và cột SQL `last_user_input_step_index` bằng chỉ số thực của user step cuối cùng (tránh `-1`), cùng `startedAtMs` / `completedMs`.

### Giai đoạn 2–4 — F17 Native Importer (commit `3affa33`)
- **Backend & Parsers (`lib/importers/`):**
  - `native-writer.mjs`: ghi SQLite conversation native theo Cách B + cập nhật summary chuẩn.
  - `paths.mjs`: chuẩn hóa đường dẫn cục bộ (`normalizeLocalPath`, bóc tiền tố `\\?\` trên Windows), gom `.claude/worktrees/*` về repo cha.
  - `claude-code.mjs`: đọc JSONL từ `~/.claude/projects/`, lọc `<system-reminder>` / noise, gộp chặt chẽ 1:1 theo từng lượt (turn-folding) và gấp tiến trình trung gian + tool trace gọn vào phần **Thought**.
  - `codex.mjs`: đọc trực tiếp hội thoại tương tác của **ChatGPT / Codex Desktop App trên Windows** từ `~/.codex/state_<N>.sqlite` + `thread_history_<N>.sqlite` (`source != 'exec' AND source NOT LIKE '{"subagent"%' AND attached_thread_parent_id IS NULL`), lọc nhiễu (`fleet-wt`, `Temp`, `AgentFleetDesktop`, subagent/exec), tách sạch `commentary` vào Thought thay vì dính liền vào `final_answer`.
  - `chatgpt.mjs`: hỗ trợ đọc file export `conversations.json` và file `.zip` (kể cả dạng chia mảnh `conversations-*.json`).
  - `file-picker.mjs`: hộp thoại chọn file native dùng WPF `Microsoft.Win32.OpenFileDialog` (`PresentationFramework`, `-STA`, `-WindowStyle Hidden`, `windowsHide: false`), tránh giới hạn `512 KB` CDP `PAYLOAD_TOO_LARGE`.
  - `mcp-migrate.mjs`, `planner.mjs`, `executor.mjs`: chuẩn hóa MCP (ẩn giá trị nhạy cảm trong preview), lập kế hoạch import (bỏ qua thư mục trống 0 hội thoại), thực thi ghi nguyên tử và lưu lịch sử vào `import-ledger.json`.
- **RPC & Sidecar (`lib/rpc.mjs`, `sidecars/host/main.mjs`, `renderer/core/rpc.js`):**
  - 5 RPC: `import.scan`, `import.plan`, `import.apply`, `import.history`, `import.pickFile`.
  - `import.apply` và `import.pickFile` được khai báo trong `APPROVAL_METHODS` với timeout `130s`.
- **Giao diện người dùng (`renderer/features/import-wizard.js`, `importer.js`, `panel.js`, `settings-ui.js`):**
  - Mở **Agy Lite → Nhập dữ liệu** **không tự động quét**.
  - Hiển thị 3 dòng nguồn độc lập theo chuẩn UI gốc Antigravity (Claude Code, ChatGPT/Codex Desktop App, ChatGPT Web Export) + mục **Lịch sử nhập**.
  - Chọn một nguồn sẽ mở cửa sổ modal kích thước cố định **`880×620px`** dạng 2 cột theo phong cách Settings gốc (`bg-sidebar` 200px bên trái + cây **Dự án → Hội thoại lồng nhau** bên phải), dùng 100% class và CSS variable native của Antigravity; phím `Esc` chỉ đóng modal import.
- **Unit Tests:**
  - `tests/importers-native-writer.test.mjs`, `tests/importers-parsers.test.mjs`, `tests/importers-planner.test.mjs`, `tests/importers-executor.test.mjs`, `tests/import-wizard.test.mjs`, cùng cập nhật `panel.test.mjs`, `rpc.test.mjs`, `rpc-client-approval-timeout.test.mjs`, `settings-ui.test.mjs`.

---

## 3. Kiểm chứng thực tế trên Antigravity 2.39 (Live End-to-End)

Sau khi build, cài `Agy Lite 0.1.0` và mở lại Antigravity 2.39, đã kiểm chứng trực tiếp trên 2 hội thoại import thực tế:

- **Reconciliation của Antigravity (`reconcile_summaries.go`):**
  - `checked 243 conversations, restored 2, cached 241, skipped 0, dropped 0 in 47ms` — không có hội thoại nào bị skip hay drop.
- **Hội thoại Claude Code → workspace `NMCNPM`** (`6d90beaa-d079-4785-b0eb-8d6b75ab1ae1`, *Landing page Cinem với motion*):
  - Mở lại mượt, người dùng gửi tiếp câu hỏi follow-up thành công (`status:OK`, `37ms`).
  - Native tools (`step_type = 132`) chạy bình thường trên lượt mới, số step tăng `2 → 10`, `last_user_input_step_index = 2`, `PRAGMA integrity_check = ok`.
- **Hội thoại ChatGPT/Codex Desktop → workspace `OS_XV6`** (`7030145c-f22f-46ce-9c07-92eeddee1c54`, *Giải thích yêu cầu Project 2*):
  - Hiển thị gọn 2 step (`[14, 15]`) kèm Thought trace thu gọn được, `PRAGMA integrity_check = ok`.
- **Cơ sở dữ liệu tổng & Ledger:**
  - `conversation_summaries.db`: `PRAGMA integrity_check = ok`.
  - `~/.gemini/antigravity/plugin_data/agy-lite/import-ledger.json`: ghi nhận đầy đủ 3 hội thoại đã import (`ab9af460` → `274ee3aa` trong `Inet-conection`, `919675e7` → `6d90beaa` trong `NMCNPM`, `01a1ae74` → `7030145c` trong `OS_XV6`).

---

## 4. Phương pháp import đã chốt & Đề xuất mở rộng

### Phương pháp tối ưu đã chốt: **Turn-Folded Native Cách B**
- Chỉ ghi cặp step chuẩn `step_type = 14` (`USER_INPUT`) và `step_type = 15` (`PLANNER_RESPONSE`) kèm trường Thought (`field 3`) chứa tiến trình trung gian và tóm tắt tool calls.
- **Không giả lập `step_type = 132` (tool call)** từ nguồn ngoài vì Antigravity kiểm tra schema tool nội bộ khi replay lên LLM (rất dễ gây lỗi 400 ở lượt hỏi tiếp theo).

### Đề xuất mở rộng (tùy chọn cho các phiên sau)
1. **Cắt gọn hội thoại quá dài (> 30 lượt):** tóm tắt hoặc gộp các lượt cũ để tránh phình context khi người dùng tiếp tục trò chuyện.
2. **Footer `Files edited` tùy chọn:** hiển thị danh sách tệp đã chỉnh sửa gọn cuối câu trả lời nếu người dùng muốn theo dõi nhanh thay đổi.
3. **Liên kết ảnh cục bộ (`imageView.path`):** hỗ trợ gắn tham chiếu ảnh cục bộ từ các hội thoại có ảnh đính kèm.
4. **Test trực tiếp với file `.zip` export thật từ `chatgpt.com`:** hiện đã có unit test đầy đủ cho định dạng sharded `conversations-*.json`, có thể chạy thử thêm một lần với file export thực tế của người dùng khi có nhu cầu.
5. **Dọn nhánh/worktree cũ đã merge (tùy chọn):** rà lại và dọn các nhánh tạm cũ nếu còn tồn đọng sau khi người dùng xác nhận.

---

## 5. Quy tắc & Ràng buộc an toàn cho phiên sau

- **Môi trường:** Windows 11 + PowerShell 5.1 (không dùng `&&`, nối lệnh bằng `;` và kiểm tra `$LASTEXITCODE`; viết file UTF-8 không BOM, giữ nguyên dấu tiếng Việt).
- **Bảo vệ dữ liệu nguồn:** Tuyệt đối chỉ đọc (`read-only`) đối với `~/.claude` và `~/.codex`, không sửa hay xóa bất kỳ file nguồn nào.
- **Không đóng ứng dụng đột ngột:** Không kill hoặc tự ý khởi động lại tiến trình `Antigravity.exe`.
- **An toàn bí mật & Git:**
  - Không bao giờ `git add` hoặc commit `docs/notes/Tiếp-Tục-Phiên-Làm-Việc-Claude-20261208-231305.md`.
  - Không in, log hay commit API key, token, `.env` hoặc email cá nhân.
  - Hỏi xác nhận trước khi `git push`, xóa file hoặc thao tác force.
- **Quy trình kiểm chứng trước khi bàn giao thay đổi code:** luôn chạy đầy đủ `npm test` → `npm run build` → `powershell -ExecutionPolicy Bypass -File install.ps1` và kiểm tra kết quả.

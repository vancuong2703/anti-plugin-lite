# Bàn giao công việc Agy Lite — 2026-12-09

> Tài liệu bàn giao cho phiên làm việc mới trên dự án **Agy Lite** (`c:\TOOL\anti-mode-frontend`, phiên bản `0.1.0`, chạy trên **Antigravity 2.39**, Windows 11).

---

## 1. Trạng thái Repo & Bản cài hiện tại

- **Nhánh hiện tại:** `main` tại commit `ab4a9f7` (đã đồng bộ với `origin/main` sau khi gộp `feat/inapp-approval`: T1/T2 in-app approval, Antigravity 2.39 closure-scope bridge, đồng bộ UI 2.39, typography động, thanh dưới sắc nét).
- **Trạng thái kiểm chứng gần nhất:**
  - `npm test`: **453/453 pass, 0 fail**.
  - `npm run build`: build `dist/renderer.js` sạch (exit code `0`).
  - `powershell -File install.ps1`: đã cài xong bản mới nhất (`Agy Lite 0.1.0`) vào `~/.gemini/config/plugins/agy-lite`.
- **19 file đang có thay đổi cục bộ (CHƯA commit/push):**
  - *Popover Usage quota mới:* `renderer/features/composer-bar.js`, `tests/composer-bar.test.mjs`.
  - *Cơ chế phát hiện & đồng bộ reset quota sớm:* `lib/account-history.mjs`, `lib/rpc.mjs`, `renderer/features/panel.js`, `tests/account-history.test.mjs`, `tests/rpc.test.mjs`, `tests/panel.test.mjs`.
  - *Giai đoạn 1 — Chuyển hội thoại local nguyên trạng (`move-conversation`):* `lib/move-conversation.mjs` *(mới)*, `lib/paths.mjs`, `lib/settings.mjs`, `sidecars/host/main.mjs`, `lib/rpc.mjs`, `renderer/features/move-conversation.js` *(mới)*, `renderer/features/index.js`, `renderer/settings-ui.js`, `scripts/verify.mjs`, `tests/move-conversation-backend.test.mjs` *(mới)*, `tests/move-conversation.test.mjs` *(mới)*, `tests/settings-ui.test.mjs`.
- **Lưu ý bảo mật quan trọng khi commit:**
  - File chưa theo dõi `docs/notes/Tiếp-Tục-Phiên-Làm-Việc-Claude-20261208-231305.md` là bản xuất lịch sử chat cũ có chứa email cá nhân — **TUYỆT ĐỐI KHÔNG stage hay commit file này** (luôn dùng `git add <file>` đích danh, không dùng `git add .`).

---

## 2. Những phần vừa hoàn thành (sau commit `ab4a9f7`)

1. **Thiết kế lại popover Usage quota** (`renderer/features/composer-bar.js`):
   - Chuyển sang chuẩn `agy-overlay` (`rounded-xl`, `p-1`, `gap-px`, `width: 280px`), thay các thanh ngang xanh bằng vòng tròn tiến độ `32×32 geometricPrecision` giống `model-quota-panel` (`Bvc`/`Dvc`/`xvc`) gốc Antigravity 2.39, nút **Refresh** có icon xoay, badge `Đang dùng / Active`, và dòng chân trang gộp gọn mở tab **Tài khoản**.
2. **Phát hiện & đồng bộ reset quota sớm** (`lib/account-history.mjs`, `lib/rpc.mjs`, `renderer/features/panel.js`):
   - `detectEarlyResets` (`EARLY_RESET_MARGIN_MS = 15 phút`): khi cùng một tài khoản đồng bộ quota mới mà nhóm hạn mức (vd: Gemini, Claude/GPT) hồi về 100% (hoặc tăng ≥ 15% kèm mốc reset mới đẩy xa hơn) sớm hơn dự kiến ≥ 15 phút, tự động ghi sự kiện `globalResets` trong `account-history.json` và lan truyền hồi 100% sang các tài khoản đã đăng xuất cùng nhóm (`weekly` hồi sớm sẽ hồi cả `weekly` lẫn `5h`).
   - Bỏ qua các trường hợp nhiễu gần đầy (`> 95%`), đổi tài khoản hoặc đổi gói cước (`Free → Pro`).
   - Thêm 2 RPC `accounts.resetQuota`, `accounts.undoReset` và mục **Đồng bộ reset quota chung** trong tab **Tài khoản** (nút `Reset Gemini 100%`, `Reset tất cả 100%` và `Hoàn tác / Undo`).
3. **Giai đoạn 1 — Chuyển hội thoại local nguyên trạng (`move-conversation`)**:
   - Đã bỏ hoàn toàn cơ chế gửi prompt chuyển giao (vốn gây lỗi và tạo tin nhắn mới).
   - Chuyển sang **cập nhật nguyên trạng lossless protobuf + SQLite cục bộ** (`lib/move-conversation.mjs`, RPC `conversations.move`, `renderer/features/move-conversation.js`):
     - Giữ nguyên 100% khung chat gốc (0 tin nhắn giả, 0 tốn quota, giữ nguyên toàn bộ bong bóng chat, diff, công cụ, artifact).
     - Chỉ áp dụng cho **hội thoại local** và **dự án local thật** (`folderUris` bắt đầu bằng `file://`, đọc trực tiếp từ `~/.gemini/config/projects/<id>.json` ở sidecar — không tin đường dẫn từ trang web; từ chối hội thoại đang chạy, subagent, Cloud/Remote).
     - Tự động sao lưu `conversations/<id>.db` vào `~/.gemini/antigravity/plugin_data/agy-lite/move-backups/` (giữ tối đa 10 bản) trước khi sửa.
     - Cập nhật đồng bộ: `conversations/<id>.db` (`trajectory_metadata_blob`), `conversation_summaries.db` (`workspace_uris`, `project_id`, `raw_summary`), `agyhub_summaries_proto.pb`, và `annotations/<id>.pbtxt`.
   - Đã khôi phục nguyên vẹn hội thoại gốc từng bị archive khi test bản đầu (`407c7d5d-dbd2-4c73-bb2c-3b6b73febf63`, 1.351 bước, `archived: false`).
   - **Trạng thái kiểm chứng trực tiếp:** Người dùng **chưa test bản chuyển nguyên trạng mới** (cần đóng và mở lại Antigravity để nạp sidecar có RPC `conversations.move`).

---

## 3. Các quyết định đã chốt cho Giai đoạn 2–4 (Import dự án & hội thoại)

Người dùng đã xác nhận rõ 3 quyết định sau:
1. **Nguồn import hỗ trợ (3 nguồn):**
   - **Claude Code** (`~/.claude/`)
   - **ChatGPT Web Export** (`conversations.json` và `.zip`)
   - **OpenAI Codex local** (`~/.codex/`)
2. **Cách nhập lịch sử hội thoại:**
   - **Chạy Spike offline Cách B trước** (theo `docs/superpowers/specs/f17-spike.md`): kiểm chứng ghi trực tiếp native `conversations/<uuid>.db` + `steps` protobuf để hiển thị nguyên từng bong bóng chat cũ như hội thoại gốc.
   - Chỉ lùi về **Cách A** (tạo hội thoại mới kèm lịch sử Markdown) nếu Antigravity 2.39 không chấp nhận hoặc khóa định dạng `.db` tự tạo.
3. **Thứ tự triển khai:**
   - Xác nhận Giai đoạn 1 (Chuyển hội thoại local) chạy ổn → tiến hành Spike Cách B và Giai đoạn 2–4 (Import).

---

## 4. Tri thức kỹ thuật đã khảo sát & xác minh (không cần dò lại)

### A. Cấu trúc lưu trữ Local của Antigravity 2.39
- **Dự án (`~/.gemini/config/projects/<uuid>.json`):**
  ```json
  {
    "id": "<uuid>",
    "name": "LSD",
    "projectResources": { "resources": [{ "folderUri": "file:///c%3A/M%C3%94N_H%E1%BB%8CC/LSD" }] },
    "permissionGrants": { "v2Migrated": true },
    "settings": {},
    "isWorkspaceOnly": false
  }
  ```
  - Service nội bộ trong renderer: `core.projectManagementService` (`createProject`, `updateProject`, `resolveFolder`, `workspaceProjectId`).
  - Redux: `sidebarProjects.projects` chứa `{ id, name, folderUris }`; mọi dự án Cloud/Plugin/ảo đều có `folderUris: []`, còn dự án local thật có `folderUris: ["file:///..."]`.
- **Hội thoại (`~/.gemini/antigravity/conversations/<uuid>.db`):**
  - Các bảng SQLite: `trajectory_meta`, `steps` (`idx, step_type, status, has_subtrajectory, metadata, error_details, permissions, task_details, render_info, step_payload, step_format`), `gen_metadata`, `executor_metadata`, `parent_references`, `trajectory_metadata_blob` (`id = 'main'`), `battle_mode_infos`.
  - **Protobuf wire fields đã xác minh:**
    - `CortexWorkspaceMetadata`: Field `1` = `workspace_folder_absolute_uri` (**lưu ý:** dùng `file:///c:/...` với dấu `:` không encode, giữ percent-encode UTF-8 phần sau!), Field `2` = `git_root_absolute_uri`, Field `3` = `repository` (rỗng), Field `4` = `branch_name`.
    - `CortexTrajectoryMetadata` (`trajectory_metadata_blob.data` và `raw_summary` Field `17`): Field `1` = repeated `CortexWorkspaceMetadata`, Field `7` = repeated `workspace_uris` (dùng `file:///c%3A/...`), Field `18` = `project_id`.
    - `CascadeTrajectorySummary` (`conversation_summaries.db -> raw_summary`): Field `9` = repeated `CortexWorkspaceMetadata`, Field `15` = `annotations`, Field `17` = `trajectory_metadata`.
    - `agyhub_summaries_proto.pb`: `map<string, CascadeTrajectorySummary>` (repeated Field `1` → sub `1` = `cascadeId`, sub `2` = `CascadeTrajectorySummary`).
- **Lưu ý proto3 khi gọi `updateConversationAnnotations`:**
  - `mergeAnnotations: true` bỏ qua các giá trị mặc định proto3 (như `archived: false`). Khi cần đặt một cờ boolean về `false`, phải truyền `mergeAnnotations: false` kèm toàn bộ object `annotations` hiện tại.

### B. Cấu trúc 3 nguồn dữ liệu thực tế trên máy
- **Claude Code (`~/.claude/`):**
  - 24 dự án trong `~/.claude/projects/<slug>/` (nhiều thư mục **trùng đường dẫn** với dự án đã có trong Antigravity như `C:\TOOL\anti-mode-frontend`, `C:\MAKEVIDEO`, `C:\MÔN_HỌC\LSD`, `C:\WEB`).
  - Mỗi dự án gồm `<session-uuid>.jsonl` (lọc bỏ bản ghi kỹ thuật như `queue-operation`, `data-flow-records`, `api-request-blob`, `atis-latch`, `cost-state`; giữ `user`, `assistant`, `system`, `custom-title`, `cwd`, `tools-used`), `<session-uuid>/custom-title.json`, và `memory/` (`MEMORY.md`, `*.md`).
  - Toàn cục: `~/.claude/CLAUDE.md`, `~/.claude.json` (`mcpServers`, `projects`), `~/.claude/skills/`, `commands/`, `agents/`.
- **OpenAI Codex (`~/.codex/`):**
  - `config.toml` (`[projects.'...']`, `[mcp_servers.*]`), `skills/` (có nhiều skill 2D/sprite chưa có bên Antigravity), và `sessions/2026/.../rollout-*.jsonl` (`session_meta.cwd`, `response_item`).
- **ChatGPT Web Export (`conversations.json` / `.zip`):**
  - Mảng hội thoại với đồ thị `mapping` + `current_node` (duyệt ngược `parent` từ `current_node` về root rồi đảo ngược để lấy nhánh hiển thị chính; gom theo `gizmo_id` / tiêu đề).

### C. Quy luật chuẩn cho MCP & xử lý xung đột (theo `migrate-agent-settings/SKILL.md`)
- **Trùng đường dẫn dự án:** Chuẩn hóa đường dẫn Windows (giải mã `%3A`/UTF-8, lowercase ổ đĩa, chuẩn hóa `\` ↔ `/`, `realpath`) → **KHÔNG tạo dự án trùng**, tự đánh dấu **Gộp vào dự án có sẵn**.
- **Chống nhập lặp:** Lưu `import-ledger.json` (`source`, `sourceSessionId`, `messageCount`, `targetCascadeId`).
- **Quy luật MCP:**
  1. Chỉ giữ các key hợp lệ của Antigravity: `command`, `args`, `env`, `cwd`, `url`, `headers`, `disabled`, `variables`.
  2. Gom MCP/Skills/Rules/Agents đã import vào **1 plugin riêng bật/tắt được** (`~/.gemini/config/plugins/imported-agent-setup/`), không sửa/xóa cấu hình gốc.
  3. Plugin `mcp_config.json` không tự mở rộng OS env var: bỏ entry truyền thẳng `"X": "${X}"` ở stdio `env`; biến nhúng trong `headers`/`args`/`url` (và `bearer_token_env_var`, `env_http_headers` của Codex) phải chuẩn hóa thành `${X}` + khai báo vào `variables`.
  4. Legacy SSE (`type: "sse"` hoặc `/sse`): cảnh báo và đề xuất bọc qua `npx -y mcp-remote <url>`.
  5. Trùng tên MCP: thêm tiền tố `claude-` / `codex-` hoặc bỏ qua nếu giống hệt.
- **Đề xuất mở rộng nên đi kèm:**
  - Claude `memory/*.md` → `.agents/rules/claude-memory-*.md` với `trigger: model_decision`.
  - `CLAUDE.md` → `AGENTS.md` hoặc `.agents/rules/from-claude.md` (không ghi đè nếu đã tồn tại, cảnh báo nếu > 24 KB).
  - Skills/Commands (`~/.claude/skills/`, `~/.codex/skills/`, `commands/`, `prompts/`) → tự thêm frontmatter `name`/`description` bắt buộc của Antigravity, bỏ qua skill đã có sẵn.
  - Claude Subagents (`~/.claude/agents/*.md`) → `agents/<name>.md` với ánh xạ tool sang tên gốc của Antigravity (`read_file`, `edit_file`, `write_file`, `run_command`, `manage_task`, `search_web`).

---

## 5. Lộ trình việc cần làm ngay ở phiên mới

1. **Bước 0 — Xác nhận Giai đoạn 1 & Commit (nếu người dùng muốn):**
   - Kiểm tra cùng người dùng sau khi mở lại Antigravity xem **Chuyển hội thoại local nguyên trạng** hoạt động đúng cả sidebar lẫn CWD/workspace chưa.
   - Hỏi xem có muốn commit & push 19 file thay đổi hiện tại lên `main` trước khi bắt đầu Giai đoạn 2 không (nhớ bỏ qua file chat log chứa email).
2. **Bước 1 — Chạy Spike offline Cách B (`docs/superpowers/specs/f17-spike.md`):**
   - Khảo sát schema protobuf của bảng `steps` (`step_type`, `step_payload`, `metadata`) trên 1 file `conversations/<id>.db` mẫu (read-only).
   - Khi người dùng đồng ý đóng Antigravity, thử nghiệm ghi 1 hội thoại tối thiểu (1 lượt user + 1 lượt assistant) vào `conversations/<new-uuid>.db` + `conversation_summaries.db`, mở lại Antigravity kiểm tra xem mở được, hiện đủ bong bóng chat và chat tiếp được không.
   - Chốt: **Cách B** nếu thành công sạch; ngược lại lùi về **Cách A** (tạo hội thoại mới kèm lịch sử Markdown).
3. **Bước 2 — Giai đoạn 2 (Parsers + MCP Normalizer + Conflict Planner — 100% Read-only):**
   - `lib/importers/paths.mjs`, `claude-code.mjs`, `chatgpt.mjs`, `codex.mjs`, `mcp-migrate.mjs`, `planner.mjs` + bộ unit test đầy đủ.
4. **Bước 3 — Giai đoạn 3 (Executor + RPC bảo mật):**
   - `lib/importers/executor.mjs`, `import-ledger.json`, RPC `import.scan`, `import.plan`, `import.apply`, `import.history` trong `lib/rpc.mjs` (qua `approval` broker trước khi ghi file/plugin).
5. **Bước 4 — Giai đoạn 4 (UI Wizard trong tab `Nhập dữ liệu` / `Import` của Agy Lite):**
   - Giao diện chuẩn Antigravity 2.39, song ngữ VI/EN: chọn nguồn → xem trước dự án & xung đột (trùng đường dẫn, mất thư mục, trùng skill/MCP, SSE, env vars) → xác nhận → báo cáo kết quả.

---

## 6. Quy tắc an toàn & Môi trường

- **Môi trường:** Windows 11, Windows PowerShell 5.1 (KHÔNG dùng `&&` hay `||`; dùng `;` và kiểm tra `$LASTEXITCODE`). Ghi file text **UTF-8 không BOM**, giữ nguyên dấu tiếng Việt.
- **An toàn:**
  - KHÔNG kill/restart `Antigravity.exe` khi chưa được người dùng cho phép.
  - KHÔNG `git commit`, `git push` hoặc xóa file khi chưa có yêu cầu.
  - KHÔNG bao giờ sửa/xóa file nguồn trong `~/.claude`, `~/.codex`, hay file export ChatGPT.
  - KHÔNG ghi email cá nhân thật, API key, token hay nội dung `.env` vào code, test hoặc tài liệu.

---

## 7. Mẫu prompt bắt đầu phiên mới

```text
Đọc file bàn giao docs/notes/handoff-import-and-move-2026-12-09.md để nắm toàn bộ trạng thái hiện tại của Agy Lite.
Sau đó:
1. Kiểm tra nhanh trạng thái git và hỏi tôi kết quả test tính năng Chuyển hội thoại local (và tôi có muốn commit đợt thay đổi hiện tại không).
2. Tiếp tục triển khai Giai đoạn 2–4: bắt đầu bằng Spike Cách B (khảo sát schema bảng steps trong conversations/<id>.db) rồi xây bộ Import dự án, hội thoại, Memory, Skills và MCP từ Claude Code, ChatGPT Export và Codex local.
```

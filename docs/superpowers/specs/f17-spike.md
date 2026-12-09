# F17 Spike — Kiểm chứng ghi hội thoại Native (Cách B) trên Antigravity 2.39

> Đặc tả kỹ thuật cho bước Spike kiểm chứng khả năng ghi trực tiếp hội thoại lịch sử từ nguồn ngoài (Claude Code, ChatGPT Web Export, OpenAI Codex) thành định dạng SQLite + Protobuf gốc của Antigravity 2.39 (**Cách B**), thay vì gửi prompt Markdown tổng hợp (**Cách A**).

---

## 1. Mục tiêu Spike

Xác minh trên bản cài Antigravity 2.39 thật xem một hội thoại tạo tổng hợp bằng `lib/importers/native-writer.mjs` (gồm tối thiểu 1 lượt `user` + 1 lượt `assistant`) có đạt đủ 4 điều kiện sau không:

1. Xuất hiện đúng dưới dự án local đích trên thanh sidebar sau khi mở lại Antigravity.
2. Mở được khung hội thoại, hiển thị nguyên vẹn từng bong bóng chat cũ (`USER_INPUT` và `PLANNER_RESPONSE`, kèm `thinking` nếu có).
3. Cho phép người dùng gửi tin nhắn tiếp theo bình thường (Language Server tải được trajectory từ đĩa, sinh lượt trả lời mới và lưu tiếp `idx = 2, 3, ...`).
4. Không làm lỗi `conversation_summaries.db`, `agyhub_summaries_proto.pb` hay các hội thoại hiện có, và có thể dọn sạch 100% bằng `removeNativeConversation`.

---

## 2. Schema lưu trữ đã xác minh trên Antigravity 2.39

Khảo sát read-only trên hội thoại 2 bước gốc `c72b5297-cca5-49fd-964b-4d1dc3d7e9b8.db` (dự án `LSD`):

### A. `conversations/<cascadeId>.db` (SQLite, `page_size = 32768`, `journal_mode = WAL`, `user_version = 1`)

> **Lưu ý đã xác minh trên 242/242 file `.db` gốc:** Mọi file hội thoại của Antigravity 2.39 đều có `PRAGMA page_size = 32768;` (chạy trước khi tạo bảng), `PRAGMA journal_mode = WAL;` và `PRAGMA user_version = 1;`. Khi thiếu `user_version = 1`, tiến trình đối soát khởi động (`reconcile_summaries.go`) sẽ bỏ qua (`skipped 1, restored 0`) thay vì khôi phục vào `agyhub_summaries_proto.pb`.

Các bảng và chỉ mục gốc:

- `trajectory_meta (trajectory_id text PRIMARY KEY, cascade_id text, trajectory_type integer, source integer)`
  - Giá trị chuẩn: `trajectory_type = 4`, `source = 1`.
- `steps (idx integer PRIMARY KEY, step_type integer NOT NULL DEFAULT 0, status integer NOT NULL DEFAULT 0, has_subtrajectory numeric NOT NULL DEFAULT false, metadata blob, error_details blob, permissions blob, task_details blob, render_info blob, step_payload blob, step_format integer NOT NULL DEFAULT 0)`
  - Index: `idx_steps_status ON steps(status)`, `idx_steps_step_type ON steps(step_type)`.
- `gen_metadata (idx integer PRIMARY KEY, data blob, size integer NOT NULL DEFAULT 0)`
- `executor_metadata (idx integer PRIMARY KEY, data blob)`
- `parent_references (idx integer PRIMARY KEY, data blob)`
- `trajectory_metadata_blob (id text DEFAULT "main" PRIMARY KEY, data blob)`
- `battle_mode_infos (idx integer PRIMARY KEY, data blob)`

### B. Wire Protobuf của `steps`

Mỗi dòng `steps` có cột `metadata` (bytes) và `step_payload` (`CortexTrajectoryStep` chứa lại `metadata` ở Field `5`):

- **Timestamp (`google.protobuf.Timestamp`):**
  - Field `1` (varint): `seconds`
  - Field `2` (varint): `nanos`
- **TrajectoryRef (`metadata` Field `20`):**
  - Field `1` (string): `trajectory_id`
  - Field `2` (varint, bỏ qua khi `0`): `step_index`
  - Field `4` (string): `cascade_id`
- **Bước User (`step_type = 14`, `status = 3` DONE):**
  - `metadata`: `f1` = `created_at`, `f3` = `4` (`USER_EXPLICIT`), `f12` = `turn_id` (UUID), `f20` = `TrajectoryRef`, `f26` = `status_transitions { f1 { f1: 3, f2: created_at } }`, `f35` = `step_id` (32 hex).
  - `step_payload`: `f1 = 14`, `f4 = 3`, `f5 = metadata`, `f19 = CortexStepUserInput`:
    - `f2` (string): `user_response` (nội dung tin nhắn người dùng)
    - `f3` (bytes): `TextOrScopeItem { f1: text }`
    - `f4` (bytes): rỗng
    - `f19` (string): `client_message_id` (UUID)
- **Bước Assistant (`step_type = 15`, `status = 3` DONE):**
  - `metadata`: `f1` = `created_at`, `f3` = `2` (`MODEL`), `f6`/`f7`/`f8`/`f32` = timestamps, `f12` = `turn_id` (trùng lượt user liền trước), `f20` = `TrajectoryRef`, `f26` = `status_transitions`, `f35` = `message_id`.
  - `step_payload`: `f1 = 15`, `f4 = 3`, `f5 = metadata`, `f20 = CortexStepPlannerResponse`:
    - `f1` (string): `response` (Markdown trả lời)
    - `f3` (string, tùy chọn): `thinking`
    - `f6` (string): `message_id`
    - `f8` (string): `modified_response` (giống `f1`)
    - `f12` (varint): `2` (`STOP`)
    - `f15` (string): `message_id`

### C. `trajectory_metadata_blob`, `conversation_summaries.db`, `agyhub_summaries_proto.pb`, `annotations`, `transcript.jsonl`

- `trajectory_metadata_blob` (`id = 'main'`): `f1` = repeated `CortexWorkspaceMetadata` (`file:///c:/...` chữ ổ đĩa viết thường), `f2` = `created_at`, `f3` = `init_state_id`, `f6` = `cascade_id`, `f7` = repeated `workspace_uris` (`file:///c%3A/...`), `f18` = `project_id` (bỏ qua nếu `outside-of-project`), `f25` = `1`.
- `conversation_summaries.db`:
  - Bảng `conversation_summaries`: chèn đủ 21 cột với `status = 'CASCADE_RUN_STATUS_IDLE'`, `last_modified_time` / `last_user_input_time` dạng `'YYYY-MM-DD HH:MM:SS.SSS+00:00'`, `last_user_input_step_index = -1`, `app_data_dir = 'antigravity'`, `raw_summary` = `CascadeTrajectorySummary`.
  - Bảng `conversations_fts` (nếu tồn tại): chèn dòng metadata (`chunk_index = -1`) và dòng nội dung (`chunk_index = 0`).
- `agyhub_summaries_proto.pb`: chèn thêm map entry `f1 { f1: cascadeId, f2: raw_summary }` (không đụng byte nào của các hội thoại khác).
- `annotations/<cascadeId>.pbtxt`: `title:"..." last_user_view_time:{seconds:... nanos:...}`.
- `brain/<cascadeId>/.system_generated/logs/transcript.jsonl`: 1 dòng JSON mỗi bước để các tính năng tìm kiếm / xuất Markdown của Agy Lite đọc được đồng bộ.

---

## 3. Quy trình chạy thử & dọn dẹp (Rollback)

1. **Chạy thử offline (an toàn 100%, không chạm `~/.gemini/antigravity`):**
   ```powershell
   node scripts/spike-native-import.mjs --dry-run
   ```
2. **Chạy thử trực tiếp (chỉ khi người dùng đồng ý đóng & mở lại Antigravity):**
   ```powershell
   node scripts/spike-native-import.mjs --write --project <targetProjectId>
   ```
   - Mở lại Antigravity → kiểm tra đủ 4 tiêu chí ở Mục 1.
3. **Dọn sạch hội thoại thử nghiệm sau khi kiểm chứng:**
   ```powershell
   node scripts/spike-native-import.mjs --cleanup <cascadeId>
   ```

---

## 4. Tiêu chí chốt Go / No-Go

- **Chốt Cách B (Native SQLite + Protobuf):** Đạt đủ 4/4 tiêu chí ở Mục 1.
- **Lùi về Cách A (Tạo hội thoại mới kèm lịch sử Markdown):** Nếu Antigravity 2.39 từ chối mở `.db` tự tạo, không render được bong bóng chat, hoặc không cho chat tiếp do thiếu chữ ký nội bộ không thể tạo offline.

---

## 5. Kết quả kiểm chứng thực tế (2026-12-09) — CHỐT GO CÁCH B

- **Hội thoại thử nghiệm v2:** `aecafc68-aceb-443e-9ffc-ff2b92f187de` (`[Spike v2] Test Native Import (Cách B)` trong dự án `LSD`, `PRAGMA user_version = 1`, `PRAGMA page_size = 32768`).
- **Kết quả đạt 4/4 tiêu chí:**
  1. `language_server.log`: `reconcile_summaries.go` tự phát hiện và khôi phục sạch (`checked 243 conversations, restored 1, cached 242, skipped 0, dropped 0 in 28ms`), `store_client.go` đồng bộ đủ `530 records` vào `agyhub_summaries_proto.pb` và `conversation_summaries.db`.
  2. Hiển thị đúng dưới dự án `LSD` trên sidebar, mở ra đủ 2 bong bóng chat gốc (`step_type = 14`, `step_type = 15`).
  3. Gửi tiếp tin nhắn `"chào"` → `gemini-4-neon-xhigh` nhận đầy đủ ngữ cảnh 2 bước đã nhập, tăng sạch `stepCount: 2 → 5`, `gen_metadata: 1`, `executor_metadata: 1`, `PRAGMA integrity_check = ok`, `transcript.jsonl` nối tiếp đủ 5 dòng.
  4. Đã dọn sạch bằng `node scripts/spike-native-import.mjs --cleanup aecafc68-aceb-443e-9ffc-ff2b92f187de`.
- **Quyết định:** Chốt dùng **Cách B (Native SQLite + Protobuf qua `lib/importers/native-writer.mjs`)** cho Giai đoạn 3–4.

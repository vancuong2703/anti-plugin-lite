# Agy Lite

Plugin gọn nhẹ, tối ưu RAM cho **Antigravity 2.0** trên Windows — giữ lại các tính năng thực dụng nhất, không phụ thuộc runtime nặng, hỗ trợ song ngữ **Tiếng Việt / English**, gắn **API key ngoài đa nhà cung cấp**, và theo dõi **lịch sử tài khoản & dự đoán hồi quota**.

Lấy cảm hứng và chuyển thể chọn lọc từ `agy-powertools` (giấy phép MIT, xem [NOTICE](NOTICE)).

---

## Yêu cầu hệ thống

- **Hệ điều hành**: Windows 10 / Windows 11 (PowerShell)
- **Node.js**: `>= 22.13` (dùng sẵn `node:sqlite`, không cần cài thêm native module)
- **Antigravity**: 2.0 (đã kiểm chứng trên 2.38.0)

---

## Tính năng nổi bật

### 1. Giao diện & Ngôn ngữ
- **Chuyển ngôn ngữ Tiếng Việt ↔ English**: đổi ngôn ngữ ngay trong **Agy Lite → Chung / Giao diện → Ngôn ngữ**, đồng bộ cả giao diện Agy Lite lẫn bản dịch tiếng Việt cho giao diện gốc của Antigravity.
- **Thanh chỉ báo khung nhập (`composer-bar`)**: hiển thị vòng tròn quota 5 giờ, quota tuần, cửa sổ ngữ cảnh (context) và tốc độ token ngay cạnh nút chọn model; tùy chỉnh màu cho từng vòng tròn và chu kỳ tự cập nhật (`10s` – `5 phút`); bấm vào để mở popover chi tiết + nút **Làm mới**.
- **Luôn hiện mục lục hội thoại (`outline`)**, **Bố cục thu gọn (`compact`)**, **Thời lượng mỗi lượt & bấm mở/đóng công cụ (`turn-timing`)**, **Huy hiệu chưa đọc (`unread-badge`)**.

### 2. Dữ liệu & Tài khoản
- **Lịch sử tài khoản & dự đoán hồi 100% quota (`account-tracker`)**:
  - Tự động ghi nhận tài khoản đang đăng nhập (`email`, tên, gói) cùng snapshot quota `5 giờ` và `Tuần`.
  - Khi đăng xuất hoặc chuyển tài khoản, tài khoản cũ tự chuyển sang trạng thái **`Đã đăng xuất`** nhưng vẫn giữ mốc quota & thời gian reset cuối cùng.
  - Tự tính dự đoán thời gian hồi đầy 100% khi không sử dụng (`Đang hồi` kèm đếm ngược + giờ hồi đầy) và tự gắn nhãn **`Sẵn sàng`** ngay khi qua mốc reset.
- **Thống kê token & Popover ngữ cảnh (`context-popover`, `panel`)**: phân rã context window theo từng nhóm, thống kê token theo khoảng thời gian (`Hôm nay`, `7 ngày`, `Tất cả`) với top 10 hội thoại tốn nhiều token nhất và thông tin subagent.
- **Tìm kiếm toàn văn (`search-enhancer`)**: tìm trong nội dung tin nhắn, code và lệnh ngay từ ô tìm kiếm hội thoại.
- **Xuất Markdown (`export-menu`)**: thêm mục **Xuất Markdown** vào menu hội thoại.

### 3. Agent & API Key ngoài (Đa nhà cung cấp)
- **Gắn API key ngoài (`Nhà cung cấp API` / `external-model`)**:
  - Hỗ trợ 4 giao thức chuẩn: `OpenAI Chat`, `OpenAI Responses`, `Anthropic (Claude)`, `Google Gemini`.
  - 10 preset chọn nhanh: `OpenAI`, `OpenAI Responses`, `Anthropic`, `Google Gemini`, `OpenRouter`, `DeepSeek`, `Groq`, `Ollama (Local)`, `LM Studio (Local)`, `Tùy chỉnh`.
  - Tích hợp sẵn **Kiểm tra kết nối** và **Tải danh sách model (`/models`)**.
  - **Kiểu 1 — Trực tiếp bằng API key (0 tốn quota Antigravity)**: chuyển chế độ `Trực tiếp` ngay cạnh nút chọn model; tin nhắn được gửi thẳng tới API key ngoài qua ngăn **Chat API trực tiếp** với đầy đủ công cụ workspace (`list_dir`, `glob_files`, `search_files`, `read_file`, `edit_file`, `write_file`, `run_command` theo mức quyền đã chọn).
  - **Kiểu 2 — Orchestrator / Subagent ngoài qua MCP**: Antigravity đóng vai điều phối và giao việc sang model API ngoài qua MCP server `scripts/external-agent-mcp.mjs` (`external_list_workers`, `external_ask`, `external_worker_run`), cho phép đổi model subagent ngay trên thanh chat.
- **Dot Git · Nguồn đặc biệt**: giao việc rà PR cho Dot qua MCP và hộp thư GitHub riêng, không cần API key. Mặc định tắt; xem [cách cài và dùng](docs/dot-git-subagent.md).
- **Cấu hình Agent (`request-config`)**: cập nhật theo giai đoạn (`stageUpdates`), tìm kiếm & đọc song song (`efficientIO`), giới hạn context tự nén (`256K / 500K / 1M`).

### 4. Hội thoại & File
- **Phân nhánh hội thoại (`branching`)**: phân nhánh từ menu hội thoại hoặc từ từng câu trả lời (có fallback side-question khi hội thoại có subagent).
- **Sửa tin nhắn tại chỗ (`message-edit`)**: sửa tin nhắn inline và hoàn tác an toàn (`conversationOnly: true`), giữ bản nháp nếu gửi lại lỗi.
- **Menu chuột phải cho file (`file-menu`)**: chuột phải vào liên kết `file://` trong chat hoặc cây Files để **Đính kèm vào chat**, **Mở bằng** (tự dò editor/terminal trên Windows), **Mở thư mục chứa file**, hoặc **Sao chép đường dẫn**.
- **Nhóm hội thoại đang chạy (`running-group`)**: ghim hội thoại đang chạy, subagent (gộp về hội thoại gốc) và mục **Chờ duyệt** lên đầu thanh bên, tự ẩn khi rỗng.
- **Đã xong, chưa xem**: xuất hiện dưới **Đang chạy** khi hội thoại vừa kết thúc mà bạn chưa mở xem. Mở hội thoại để bỏ khỏi nhóm. Bật/tắt riêng tại **Agy Lite → Hội thoại → Đã xong, chưa xem**.

> **Lộ trình còn lại**: Nhập hội thoại từ Claude Code & ChatGPT (Phase 4).

---

## Cài đặt

```powershell
git clone https://github.com/vancuong2703/anti-plugin-lite.git
cd anti-plugin-lite
npm install
.\install.ps1
```

Script `.\install.ps1` sẽ tự động:
1. Build bundle `dist/renderer.js`.
2. Cài plugin, sidecar host, MCP server và skill vào `%USERPROFILE%\.gemini\antigravity\plugins\agy-lite`.
3. Tắt `agy-powertools` nếu đang bật (tránh chạy song song xung đột) và cấu hình shortcut mở Antigravity.

Sau khi cài xong, **đóng và mở lại Antigravity** để nạp plugin.

### Kiểm tra trạng thái sau khi mở Antigravity

```powershell
node scripts/verify.mjs
```

### Gỡ cài đặt

```powershell
.\uninstall.ps1
```

---

## Phát triển & Kiểm thử

```powershell
npm test        # Chạy toàn bộ unit test bằng node --test
npm run build   # Build renderer bundle -> dist/renderer.js
```

### Cấu trúc thư mục

```text
lib/                # Logic backend (CDP host, RPC, SQLite stats, AI providers, runner, account history)
renderer/           # Frontend UI & 17 tính năng gắn vào Antigravity renderer
sidecars/host/      # Sidecar host chạy nền giao tiếp với Antigravity qua CDP
scripts/            # Script build, install, uninstall, verify và MCP server (external-agent-mcp.mjs)
skills/             # Skill external-subagent đi kèm MCP server
tests/              # Unit tests (node:test)
```

---

## Bảo mật & Dữ liệu cục bộ

Mọi dữ liệu được lưu cục bộ tại `%USERPROFILE%\.gemini\antigravity\plugin_data\agy-lite\`:
- `settings.json`: tùy chọn người dùng.
- `ai-providers.json`: danh sách nhà cung cấp API (ghi nguyên tử với quyền `0600`, che key khi hiển thị ra UI, lọc `[REDACTED]` khỏi thông báo lỗi).
- `account-history.json`: chỉ lưu metadata tài khoản (`email`, tên, gói, mốc quota & thời gian reset) — **không lưu mật khẩu hay token đăng nhập**.

---

## Giấy phép

Phát hành theo giấy phép **MIT** — xem [LICENSE](LICENSE) và [NOTICE](NOTICE).

# Dot Git MCP trong Agy Lite

Dot Git là nguồn **subagent đặc biệt**, không phải OpenAI-compatible provider hoặc model dùng trong chat Direct. Không nhập API key hay Base URL. MCP dùng GitHub CLI để trao đổi việc qua [PR nháp hộp thư riêng #1](https://github.com/vancuong2703/dot-gpt-mailbox/pull/1). Agy Lite đăng ký MCP `dot-git-mcp` khi cài plugin; nguồn này mặc định tắt.

## Cài trên Windows

Cần Git, Node 22.13+ và GitHub CLI (`gh` trong PATH). Kiểm tra `gh auth status --hostname github.com` chạy dưới tài khoản `vancuong2703`. Nếu chưa đăng nhập, chạy `gh auth login --hostname github.com` trên máy bạn. Không dán token vào chat hoặc vào giao diện Agy Lite.

Đóng Antigravity. Cài từ thư mục checkout riêng (không dùng lại thư mục đang có thay đổi):

```powershell
git clone --branch feat/dot-git-subagent https://github.com/vancuong2703/anti-plugin-lite.git C:\TOOL\agy-lite-dot-git
Set-Location C:\TOOL\agy-lite-dot-git
npm ci
.\install.ps1 --skip-shortcuts
```

Mở lại Antigravity, vào **Agy Lite → Nhà cung cấp API → Dot Git · Nguồn đặc biệt** và bật công tắc. Không thêm provider OpenAI hoặc cấu hình một MCP trùng tên thủ công.

## Dùng trong Antigravity

Nhắn: “Gọi Dot Git kiểm tra kết nối bằng `dot_git_status`, rồi gửi một việc thử bằng `dot_git_subagent_run` với mode `summary`.”

| Công cụ | Tham số | Tác dụng |
| --- | --- | --- |
| `dot_git_status` | `{}` | Kiểm tra trạng thái bật, GitHub CLI và PR hộp thư. |
| `dot_git_subagent_run` | `{"mode":"summary"}` | Ping, trả mã việc và SHA hộp thư. |
| `dot_git_subagent_run` | `{"mode":"ui","sourcePr":1,"sourceHeadSha":"<40 ký tự SHA>"}` | Rà tĩnh UI của PR do chủ repo mở trong `vancuong2703/anti-plugin-lite`. Dùng `tests` để rà phần kiểm thử. |
| `dot_git_subagent_result` | `{"jobId":"<từ lần gọi trước>","headSha":"<từ lần gọi trước>"}` | Đọc kết quả theo đúng mã việc và SHA. Nếu `pending`, thử lại sau, không gửi job mới. |

Việc rà chỉ đọc diff của đúng PR/commit, không chạy test, không sửa/push/merge. Payload chỉ có mã việc, preset và tham chiếu PR/SHA; không có mã nguồn, chat hay token. JSON kết quả chỉ ánh xạ thành thao tác hiển thị hoặc đề xuất đã giới hạn, không được biến thành lệnh shell. PR hộp thư phải giữ **Private**, mở và ở trạng thái nháp. Tắt nguồn trong Agy Lite để ngừng gọi; tạm dừng tác vụ Dot riêng nếu muốn ngừng nhận comment từ mọi nguồn.

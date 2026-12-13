# Dot Git MCP trong Agy Lite

Dot Git là nguồn **subagent đặc biệt**, không phải provider API chat hay model Direct. Không nhập API key hoặc Base URL. MCP dùng GitHub CLI để trao đổi metadata trên [PR nháp #1 của hộp thư riêng](https://github.com/vancuong2703/dot-gpt-mailbox/pull/1). Chỉ dùng PR hộp thư này khi vẫn Private, mở và ở trạng thái nháp.

## Cài trên Windows

Cần Git, Node.js 22.13+ và GitHub CLI (`gh` trong PATH). Kiểm tra `gh auth status --hostname github.com` dùng tài khoản chủ hộp thư. Nếu chưa đăng nhập, chạy `gh auth login --hostname github.com` trên máy bạn. Không dán token vào chat hoặc giao diện Agy Lite.

Sau khi PR được merge vào `main`, đóng Antigravity, **sao lưu thư mục plugin đang cài và cấu hình Antigravity**, rồi chạy từ checkout sạch:

```powershell
git clone --branch main https://github.com/vancuong2703/anti-plugin-lite.git C:\TOOL\agy-lite-dot-git
Set-Location C:\TOOL\agy-lite-dot-git
npm ci
.\install.ps1 --skip-shortcuts
```

Checkout riêng không tạo bản cài song song: installer vẫn thay plugin đang cài và cập nhật cấu hình. `--skip-shortcuts` chỉ bỏ qua việc chỉnh shortcut. Sau khi mở lại Antigravity, vào **Agy Lite → Nhà cung cấp API → Dot Git · Nguồn đặc biệt**, bật công tắc và bấm **Kiểm tra kết nối**. Kết nối thành công xác nhận GitHub CLI + PR hộp thư, không xác nhận webhook đã chạy; dùng ping để kiểm tra cả luồng.

## Dùng như subagent

| Công cụ | Ví dụ | Tác dụng |
| --- | --- | --- |
| `dot_git_status` | `{}` | Kiểm tra GitHub CLI và PR hộp thư. |
| `dot_git_subagent_run` | `{"mode":"summary"}` | Ping qua hộp thư. |
| `dot_git_subagent_run` | `{"mode":"ui","sourcePr":1}` | Rà tĩnh UI của PR đang mở, cùng repo và do chủ repo tạo trong `vancuong2703/anti-plugin-lite`. Đổi mode thành `tests` để rà phần kiểm thử. |
| `dot_git_subagent_result` | `{"jobId":"…","headSha":"…"}` | Đọc kết quả theo mã việc và SHA **hộp thư** trả về, không phải SHA nguồn. |
| `dot_git_list_jobs` | `{}` | Xem lại lịch sử gần đây và lấy mã để theo dõi tiếp sau khi mở lại app. |

Mặc định `dot_git_subagent_run` chạy nền và chờ kết quả với các khoảng nghỉ tăng dần. Dùng `wait:false` để chỉ lấy mã việc ngay hoặc `timeoutMs` để giới hạn thời gian chờ, tối đa 300.000 ms. Nếu hết thời gian và còn `pending`, dùng công cụ đọc kết quả sau; **không gửi lại job mới**. PR nguồn được kiểm tra và lấy SHA hiện tại nếu bạn chỉ cung cấp số PR; nếu truyền `sourceHeadSha`, SHA phải khớp tuyệt đối.

Lịch sử Dot Git xuất hiện riêng trong sidebar Subagents, không gắn với một chat cụ thể và không đổi model Direct. Tối đa 50 bản ghi cục bộ trong `plugin_data/agy-lite/dot-git-jobs.json`; không lưu prompt hay token. Tắt công tắc để dừng gọi GitHub từ Agy Lite, kể cả khi chờ. Lượt đã gửi không bị hủy ở phía Dot. Kết quả và `actions` chỉ là dữ liệu hiển thị, không chạy lệnh, không push hay merge. Protocol hộp thư vẫn là v1/v2 hiện tại.

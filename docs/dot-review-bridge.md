# Thử tích hợp Antigravity → Dot → Antigravity

Bridge MCP cục bộ dùng `gh` để gửi một yêu cầu rà soát lên PR thử nghiệm và đọc kết quả. Không cần OpenAI API key, listener HTTP hay tunnel. Đây không phải API trực tiếp đến phiên ChatGPT, và không cho chạy lệnh từ phản hồi.

## Cài thử có chủ ý

1. Clone nhánh `feat/dot-review-bridge` ở repo `vancuong2703/anti-plugin-lite`. Cài Node >= 22.13, GitHub CLI, chạy `gh auth login --hostname github.com` và kiểm tra `gh auth status`. Bridge sẽ chỉ gửi được từ tài khoản `vancuong2703`.
2. Dùng PR nháp đã được chủ repo chấp thuận làm hộp thư. PR có tiêu đề bắt đầu bằng `[dot-review] `, mở trong đúng repo (không dùng fork). Ghi số PR và xác minh GitHub login thực tế của tài khoản/app đăng kết quả. Repo này công khai: không đưa dữ liệu riêng, token hay nội dung khác vào PR.
3. Thêm mục dưới đây vào `mcpServers` của cấu hình MCP trong Antigravity. Chỉ thêm sau khi đã cấu hình automation trên đúng PR. Bridge không được đăng ký mặc định.

```json
{
  "dot-review": {
    "command": "node",
    "args": ["C:/path/to/anti-plugin-lite/scripts/dot-review-mcp.mjs"],
    "env": {
      "AGY_DOT_REVIEW_PR": "<số PR đã chọn>",
      "AGY_DOT_RESULT_ACTOR": "<GitHub login đã xác minh>"
    }
  }
}
```

## Giao việc và lấy kết quả

- `dot_submit({pr, mode:"summary"})` đăng một comment có ID công việc ngẫu nhiên và SHA của HEAD. Preset khác: `ui`, `tests`. Đây là rà soát diff hoặc đọc test hiện có, không chạy mã từ PR. Lưu `jobId` và `headSha` của kết quả trong phiên Antigravity. Nếu thao tác báo không xác minh được, kiểm tra comment trước khi gửi lại.
- `dot_result({pr, jobId, headSha})` chỉ đọc PR đó. `pending` là chưa có kết quả hợp lệ, `stale` là PR đã đổi commit. Không gọi liên tục; gọi lại khi cần hoặc theo dõi sự kiện GitHub ở ứng dụng của bạn.
- Kết quả phải là comment đúng marker, đúng người gửi, đúng job và đúng SHA. Bridge ánh xạ `show_summary` thành thao tác hiển thị và `offer_test` với preset `bridge-unit` thành đề xuất có xác nhận. Không chạy shell, gọi URL bên ngoài hay thực hiện tool tùy ý. Bản thử chưa có nút tự chạy test trong giao diện Agy Lite.
- Tắt tác vụ GitHub và xóa mục cấu hình MCP để ngừng dùng. Giữ file cấu hình có thể xem lại; không đặt token vào PR hoặc lên Git.

Kiểm thử: `node --test tests/dot-review-mcp.test.mjs`.

## Hộp thư riêng không chứa mã dự án

Checkout nhánh `feat/dot-mailbox` trước khi cài chế độ này.

Tạo repo private `vancuong2703/dot-mailbox` với README rỗng hoặc một dòng mô tả. Tạo một nhánh có thay đổi placeholder và mở PR nháp `[dot-review] Mailbox`; giữ PR mở, không merge. Cấp ChatGPT Codex Connector quyền riêng cho repo này.

Thêm `"AGY_DOT_REVIEW_REPO": "vancuong2703/dot-mailbox"` vào `env` ở ví dụ trên, đặt số PR đúng và thiết lập trigger GitHub riêng chỉ cho PR hộp thư. Đừng bật trigger với cả repo hoặc tùy ý theo input. Bản thử repo hộp thư chỉ nhận `mode: "summary"` như ping: comment dùng ID, SHA của placeholder và preset. Không có nội dung dự án. Khi cần Dot rà mã nguồn thật, phải chọn riêng repo/commit được phép đọc, không upload dữ liệu qua PR hộp thư.

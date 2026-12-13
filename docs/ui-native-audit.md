# Rà độ đồng bộ UI với Antigravity

Phạm vi: GPT‑6.3 Astra rà tĩnh 48 file renderer, 24 feature đã đăng ký và thẻ xác nhận native của sidecar, dựa trên main `404a1c5`. Ba ảnh do người dùng gửi được dùng để đối chiếu khu vực Overview, External Subagents và inspector. Đây không phải kiểm thử toàn bộ giao diện Antigravity chạy thật trên Windows.

## Đã xử lý trong nhánh này

| Phát hiện | Điều chỉnh |
|---|---|
| Viền của Dot Git và External Subagents nằm sâu khoảng 4 px; tiêu đề của khối bổ sung không thẳng hàng với Subagents gốc. | Ưu tiên lắp ngay cạnh các section Overview gốc. Cả hai dùng cùng lề, chiều cao, kiểu tiêu đề, badge số và chevron. |
| Font, weight, kích thước và nhịp chữ riêng khiến tiêu đề/hàng trông lệch. | Đọc computed style của heading/hàng gốc khi nhận diện được, có fallback theo theme và ảnh. Bind chung kiểu hàng cho hai section. |
| Dấu chấm xanh riêng khó phân biệt trạng thái; số liệu thay đổi làm dựng lại hàng và khởi động lại hiệu ứng. | Dùng biểu tượng trạng thái outline và bốn chấm chạy, hỗ trợ reduced motion. Thay đổi nội dung streaming không dựng lại hàng. Chưa đối chiếu animation với worker native đang chạy trên Windows; ảnh gửi chỉ thấy worker native đã hoàn tất. |
| Hàng hai dòng thông số, nút Stop lồng trong nút giả và bộ đếm lấy từ tối đa sáu mục. | Một dòng như native, thông số vào inspector, nút Stop độc lập và truy cập bằng bàn phím, bộ đếm toàn bộ và Xem tất cả có thể thu gọn. |
| Inspector có bốn ô xám đậm, output thô và bấm Escape không trả focus ổn định. | Thông số thành dải gọn, output hỗ trợ đoạn/list/code giới hạn bằng text node, không render link/HTML; mở/đóng và cập nhật giữ focus khi có thể. |

Ngoài Overview, nhánh này đồng bộ font khung nhập, giảm việc chỉ số lấn nút gửi, cho mở chi tiết context bằng bàn phím và trả focus khi đóng. Quota chỉ báo sao chép thành công sau khi clipboard xác nhận; spinner quota cũng tôn trọng giảm chuyển động. Các thay đổi này được kiểm tra qua fixture Chromium ở 360, 420, 540 và 820 px, không phải Antigravity Windows thật.

## Ưu tiên tiếp theo sau rà tĩnh

1. **P1 · Bàn phím ở Settings và tìm kiếm:** kiểm tra lại tất cả trường hợp phím lên/xuống, focus vào/thoát hộp thoại, và khả năng điều hướng kết quả tìm kiếm. Điểm vào: `renderer/core/select.js`, modal `panel.js`, `search-enhancer.js`.
2. **P1 · Khả năng vừa khung nhập:** chuẩn hóa chiều rộng của composer/context/quota ở cửa sổ hẹp hoặc zoom cao; không để chỉ số plugin chen vào nút model hoặc nút gửi.
3. **P1 · Việt/Anh nhất quán:** dịch theo lựa chọn của người dùng ở tìm kiếm, xuất Markdown, menu file, phân nhánh và sửa tin nhắn; không dịch nội dung người dùng.
4. **P2 · Bố cục khi thu hẹp:** kiểm tra nav Settings, Import, Quota Meter và Outline khi thiếu chiều ngang; bớt phụ thuộc kích thước cứng của app host.
5. **P2 · Hệ icon và motion:** thay các ký tự Unicode dùng làm biểu tượng bằng icon host/SVG đồng nét (lượt chat, menu context và chỉ báo). Giữ nguyên việc cô lập kiểu của thẻ xác nhận bảo mật sidecar; không override CSS toàn app.

Kiểm tra ưu tiên khi có Windows: so Overview sáng/tối, trạng thái chạy đồng thời, theme/zoom, thao tác bằng bàn phím, và sidebar khi Antigravity đổi chat.

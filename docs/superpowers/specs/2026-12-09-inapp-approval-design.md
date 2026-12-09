# Hỏi quyền ngay trong app (kiểu opencode) — thiết kế

Ngày: 2026-12-09. Người dùng đã duyệt hướng này trong chat.

## Vì sao
Hộp thoại Windows (`lib/confirm.mjs`) an toàn nhưng lạc lõng: nó bật ra ngoài app, trông không giống Antigravity, và hỏi theo kiểu "nâng cả cấp quyền" thay vì hỏi từng việc. Người dùng muốn trải nghiệm giống opencode hay DeepSeek harness: thẻ hỏi nằm ngay trong app, hỏi theo từng hành động với ba nút **Một lần / Luôn cho workspace này / Từ chối**.

Ràng buộc bảo mật không đổi: mọi script chạy trong trang (mã app, iframe plugin, nội dung model hiển thị ra) đều phải coi là không tin cậy. Script trong trang không được phép tự trả lời thay người dùng.

## Mục tiêu
- Thẻ hỏi quyền nằm trong cửa sổ Antigravity, trông như hộp thoại native của app, và script trong trang không bấm hộ được.
- Model ngoài hỏi trước mỗi lần ghi file hoặc chạy lệnh, hiện rõ file nào hay lệnh gì.
- Nhà cung cấp có sẵn, đúng địa chỉ chính thức, thì lưu luôn mà không hỏi.
- Hộp thoại Windows chỉ còn là phương án dự phòng.

Ngoài phạm vi: thay đổi cấp "chỉ đọc", danh sách chặn đường dẫn (`lib/path-guard.mjs`, `PATH_PROTECTED`), chặn SSRF. Tất cả giữ nguyên.

## Thiết kế

### 1. Vùng riêng (isolated world) và binding riêng (sidecar, `lib/cdp.mjs`)
- Mỗi lần attach và mỗi lần top frame điều hướng, sidecar gọi `Page.createIsolatedWorld({ frameId: topFrameId, worldName: 'agy-lite-approval' })`, rồi `Runtime.addBinding({ name: '__agyLiteApproval', executionContextName: 'agy-lite-approval' })`.
- Sidecar chỉ nhận lời gọi binding khi `executionContextId` thuộc đúng isolated world đó, trong top frame, origin loopback. Binding RPC của main world giữ nguyên, và main world không gọi được binding này.
- Mã thẻ được nạp vào isolated world bằng `Runtime.evaluate({ contextId })`. Script trong trang không đọc được biến của isolated world.

### 2. Thẻ hỏi quyền (mã chạy trong isolated world)
- Host element gắn vào `document.documentElement`, nội dung nằm trong **closed shadow root**, hiện ở top layer (`popover="manual"` + `showPopover()`, hoặc `<dialog>.showModal()`).
- Giao diện giống hộp thoại native của Antigravity. Lấy màu từ các biến CSS của trang (biến CSS kế thừa được vào shadow DOM). Bo góc, viền, font như dialog Settings native. Nhãn tiếng Việt, theo cài đặt ngôn ngữ nếu có.
- Nội dung: tiêu đề, mô tả, khối chi tiết dạng monospace (đường dẫn, lệnh, origin), các nút. Văn bản chỉ được đặt qua `textContent`, không bao giờ qua `innerHTML`.
- Chỉ nhận cú bấm khi:
  - `event.isTrusted === true`;
  - đã quá 500 ms kể từ lúc thẻ hiện;
  - `document.visibilityState === 'visible'`;
  - `elementFromPoint(clientX, clientY)` trả về đúng host.
- Escape tính là Từ chối. Enter không làm gì.
- Nếu trang gỡ host hoặc ẩn host đi, gắn lại một lần. Lần thứ hai thì trả Từ chối.
- Mỗi lúc chỉ một thẻ. Yêu cầu sau phải xếp hàng hoặc bị từ chối theo bộ giới hạn hiện có: chờ 60 s theo từng loại, tối đa 5 thẻ trong 10 phút.

### 3. Bộ điều phối hỏi quyền (`lib/approval.mjs`)
- `createApprovalBroker({ showInApp, nativeConfirm, now })` cung cấp `request({ kind, title, message, detail, choices }) -> Promise<'once'|'always'|'deny'>`.
  - `choices` là `['once','always','deny']` hoặc `['once','deny']`.
  - `showInApp` do `lib/cdp.mjs` cung cấp. Nó ném `NO_INAPP` khi không có isolated world dùng được, kể cả khi chưa tạo xong trong 2 s.
  - Khi đó broker chuyển sang `nativeConfirm`: Yes thành `'once'`, mọi trường hợp khác thành `'deny'`.
- Giữ lại logic chống spam của `serializeConfirm` (một thẻ mỗi lúc, chờ 60 s theo loại sau khi Từ chối, tối đa 5 thẻ/10 phút) và áp dụng cho cả hai đường.
- Các chỗ đang gọi `confirm` trong `lib/rpc.mjs` chuyển sang broker:
  - nâng quyền: `['once','deny']`;
  - nhà cung cấp mới hoặc đổi địa chỉ: `['once','deny']`;
  - file ngoài workspace: `['once','deny']`;
  - cwd ngoài workspace: `['once','deny']`.

### 4. Nhà cung cấp tin cậy
- Danh sách origin chính thức nằm ở phía sidecar, lấy từ các preset đang có trong `renderer/features/panel.js` và `lib/ai-provider.mjs`, ví dụ `https://api.deepseek.com`, `https://api.openai.com`.
- Tạo nhà cung cấp mới có origin nằm trong danh sách: không hỏi. Origin khác hoặc http loopback: hỏi như cũ.
- Đổi địa chỉ sang một origin tin cậy cũng không cần hỏi.

### 5. Hỏi theo từng hành động cho model ngoài (`lib/external-runner.mjs`)
- `externalPermission` có thêm giá trị `'ask'`, và đây là giá trị mặc định mới.
  - `'read-only'` giữ nguyên.
  - `'ask'`: model được thấy công cụ ghi file và chạy lệnh, nhưng mỗi lần gọi đều phải qua `approve()`.
  - `'workspace-write'` và `'workspace-exec'` giữ nguyên nghĩa "tự cho phép", và nâng lên hai cấp này vẫn phải hỏi.
- Chuyển sang `'ask'` không cần hỏi, vì từng hành động sẽ được hỏi.
- Mỗi lần `write_file`, `edit_file` hoặc `run_command` ở cấp `'ask'`:
  - Gọi `approve({ action: 'write'|'exec', workspaceRoot, detail })`. `detail` gồm đường dẫn tương đối kèm số dòng hoặc byte thay đổi, hoặc nội dung lệnh kèm cwd; cắt ngắn và làm sạch.
  - `'deny'` trả lỗi cho model: "Người dùng từ chối".
  - `'always'` lưu quyền vào `approvals.json` trong dataDir.
- Quyền đã cấp có dạng `{ workspaceRoot, action, grantedAt }` và chỉ do sidecar ghi. RPC chỉ cho xem và thu hồi (`approvals.list`, `approvals.revoke`), không cho thêm.
- Đường dẫn được bảo vệ (`PATH_PROTECTED`) vẫn bị chặn tuyệt đối và không bao giờ hiện thẻ hỏi.
- Tiến trình MCP (`scripts/external-agent-mcp.mjs`) không hiện được thẻ trong app, nên dùng `nativeConfirm` qua broker, đọc chung `approvals.json`, và giữ bộ chống spam.

### 6. Giao diện cài đặt (`renderer/features/panel.js`)
- Thêm lựa chọn "Hỏi mỗi lần" cho quyền model ngoài và đặt làm mặc định.
- Thêm danh sách quyền đã cấp "Luôn cho workspace này", mỗi dòng có nút Thu hồi, giao diện giống native.

## Chi phí nếu sai
- Thẻ trong app hỏng sau khi Antigravity cập nhật: broker tự chuyển sang hộp thoại Windows. Chức năng vẫn còn, chỉ xấu hơn.
- Bị lừa bấm nhầm (clickjacking): đã có độ trễ 500 ms, top layer và kiểm tra `elementFromPoint`. Rủi ro còn lại cần chính người dùng bấm.

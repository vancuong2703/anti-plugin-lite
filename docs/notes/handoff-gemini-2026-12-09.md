# Bàn giao cho Gemini: Agy Lite, ngày 2026-12-09

Repo `C:\TOOL\anti-mode-frontend`. Agy Lite là plugin nhẹ cho Antigravity trên Windows, gồm hai phần chạy song song:
- sidecar Node, ở `sidecars/host/main.mjs` và `lib/*.mjs`;
- renderer được bơm vào app qua CDP, nằm trong `renderer/` và build ra `dist/renderer.js`.

Người dùng muốn trả lời bằng **tiếng Việt**.

## 1. Trạng thái các nhánh

| Nhánh | Nội dung | Trạng thái |
|---|---|---|
| `main` (`d0e67ba`) | Đã gộp `fix/anti-review`. Gồm sửa bảo mật (2 vòng review), 6 lỗi chức năng, giao diện, email trong test, hỗ trợ 2.39 cho service/quota (`core.cloudCodeService`). 338 test đạt. | Xong, **chưa push** |
| `feat/inapp-approval` | Hỏi quyền ngay trong app kiểu opencode. Phần T1 đã xong và đã qua một vòng sửa. 409 test đạt. | **Đang làm** |
| `claude/intelligent-ptolemy-e04557` (worktree `.claude/worktrees/intelligent-ptolemy-e04557`) | Commit `8e4828c`: khôi phục `request-config` và `message-edit` trên Antigravity 2.39 bằng cách đi vào closure scope của `main.js`. 355 test đạt. | Chưa cài và chưa thử trên app, đang chờ người dùng cho phép khởi động lại |

Hai nhánh làm dở có thể **cùng sửa `lib/cdp.mjs`**. Khi gộp phải xử lý xung đột và chạy lại toàn bộ test.

## 2. Việc đang dở trên `feat/inapp-approval`

Thiết kế ở `docs/superpowers/specs/2026-12-09-inapp-approval-design.md`, đọc kỹ trước khi làm. Sổ theo dõi và các báo cáo nằm ở `.superpowers/approval/` (thư mục bị gitignore nhưng có sẵn trên máy):
- `progress.md`: sổ theo dõi và các phán quyết R1, R2;
- `t1-report.md`: báo cáo của người làm T1 và vòng sửa 1;
- `t1-review.md`: review T1;
- `t1-r1-rereview.md`: review lại vòng sửa 1, có thể đang được viết. Hãy đọc file này trước khi làm tiếp.

### T1, mục 1–4 của thiết kế: đã xong
- `lib/approval.mjs`: broker `request({kind,title,message,detail,choices}) -> 'once'|'always'|'deny'`. Ưu tiên thẻ trong app, dự phòng bằng hộp thoại Windows. Có chống spam: hàng đợi FIFO tối đa 3; thời gian chờ 60 s chỉ áp cho `permission`, `provider:*`, `path`, `cwd`; loại `action:*` có giới hạn riêng 30 lần / 10 phút.
- `lib/approval-card.mjs`: thẻ hỏi quyền.
  - Dùng closed shadow root trên một `div`, đặt ở top layer, CSS không có `var()` hay `inherit`, màu theme được kiểm tra trước khi dùng.
  - Chỉ nhận cú bấm khi `isTrusted`, sau 500 ms, khi `elementFromPoint` trúng nút, và khi IntersectionObserver v2 báo `isVisible`.
  - Có thay đổi lạ bên trong thẻ thì tính là từ chối.
- `lib/cdp.mjs`: isolated world `agy-lite-approval` và binding `__agyLiteApproval` (chỉ nhận lời gọi từ world đó, trong top frame, origin loopback). Cung cấp `showInApp()`.
- `lib/provider-presets.mjs`: danh sách origin chính thức. **Phán quyết R1:** chỉ bỏ qua câu hỏi khi origin tin cậy **và** không đặt hay đổi API key.
- Renderer: các RPC có thể phải chờ người dùng xác nhận dùng timeout 130 s.
- **Đã thử trên app 2.39:** isolated world có origin `https://127.0.0.1:<port>`, biến toàn cục tách khỏi trang, IntersectionObserver v2 có hỗ trợ và báo nút ở top layer là `isVisible=true`.

### Việc tiếp theo
1. Đọc `.superpowers/approval/t1-r1-rereview.md`. Bản review lại đã xong: C1, C2, C3, I2 và I3 đã sửa; I1 mới sửa một phần. Việc còn phải làm, có test kèm:
   - **N1 (Important):** việc kiểm tra lớp phủ và IntersectionObserver v2 hiện chỉ chạy lúc `click`. Một lớp phủ gỡ đi đúng lúc `pointerdown` sẽ lọt qua. Phải kiểm tra cả ở `pointerdown` và chỉ nhận `click` khi `pointerdown` trước đó cũng hợp lệ và trúng cùng một nút.
   - **N2 (chưa kiểm chứng):** cây pseudo của view-transition có thể được vẽ đè lên thẻ. Cần thử trên app thật. Nếu đúng, hãy từ chối cú bấm khi `document.activeViewTransition` (hoặc tương đương) đang chạy.
   - Thời gian chờ trong hàng đợi có thể vượt timeout 130 s của renderer. Cần giới hạn thời gian chờ, hoặc tính cả nó vào timeout.
   - Trang có thể dùng `zoom` hoặc `inert` để thẻ không bấm được (DoS). Mức nhẹ: chỉ cần thẻ tự từ chối và không treo.
2. **T2: mục 5–6 của thiết kế.**
   - `externalPermission` có thêm giá trị `'ask'`, làm mặc định. Chuyển sang `ask` không cần hỏi. Nâng lên `workspace-write` hoặc `workspace-exec` vẫn phải hỏi.
   - Trong `lib/external-runner.mjs`, ở mức `ask`, mỗi lần gọi `write_file`, `edit_file`, `run_command` phải gọi broker với `kind: 'action:<workspaceRoot>:<write|exec>'` và `choices ['once','always','deny']`. `detail` là đường dẫn tương đối kèm kích thước thay đổi, hoặc lệnh kèm cwd, đã cắt ngắn và làm sạch.
   - Nếu chọn `deny`, trả lỗi "Người dùng từ chối" cho model.
   - Nếu chọn `always`, ghi vào `approvals.json` trong dataDir dạng `{workspaceRoot, action, grantedAt}`. Chỉ sidecar được ghi file này. RPC chỉ có `approvals.list` và `approvals.revoke`.
   - `PATH_PROTECTED` vẫn chặn tuyệt đối và không bao giờ hỏi.
   - `scripts/external-agent-mcp.mjs` là tiến trình riêng, không vẽ được thẻ trong app. Nó dùng broker ở chế độ dự phòng (hộp thoại Windows) và đọc chung `approvals.json`.
   - Trong `renderer/features/panel.js`: thêm lựa chọn "Hỏi mỗi lần" làm mặc định, và danh sách "Luôn cho workspace này" với nút Thu hồi. Giao diện phải **giống native Antigravity 100%**, chỉ khác chữ.
   - Nhớ cập nhật bước migration trong `lib/settings.mjs`: hiện quyền chưa có marker xác nhận sẽ bị hạ về `read-only`; quyết định `ask` có cần marker không (gợi ý: không cần).
3. Review T2 (spec cùng bảo mật), rồi sửa.
4. Gộp với nhánh 2.39 nếu người dùng đồng ý. Build, cài, khởi động lại (phải hỏi người dùng trước), rồi thử trên app:
   - thẻ hiện ra và bấm được;
   - Từ chối, Một lần, Luôn;
   - nhà cung cấp mới có key thì hỏi, sửa tên thì không hỏi;
   - file ngoài workspace;
   - chế độ Trực tiếp với `ask`.
5. Chỉ gộp vào `main` khi người dùng bảo.

## 3. Quy tắc bắt buộc
- **Không bao giờ** ghi vào `~/.gemini/antigravity/conversations` hay `brain`. Database chỉ đọc.
- Sao lưu `~/.gemini/config/config.json` trước khi sửa. Trình cài đặt cũng tự sao lưu.
- **Hỏi người dùng trước khi tắt hoặc khởi động lại Antigravity.** Mở lại bằng `Antigravity.exe --remote-debugging-port=0`.
- Test không được đụng `~/.gemini` thật, hãy dùng thư mục tạm và dọn sau khi chạy. Không gọi nhà cung cấp hay mạng thật trong test.
- Không đưa email hay tên người dùng vào code, test hay request ra ngoài. Dùng `user@example.com`.
- Không commit hay push nếu người dùng chưa bảo. Không force-push.
- Kiểm tra: `npm test`, `npm run build`. Cài bằng `powershell -File install.ps1`. Kiểm tra trên app bằng `node scripts/verify.mjs`.
- RAM tăng thêm phải dưới 100 MB, đo bằng `tools/measure-ram.ps1`.

## 4. Đã biết, chưa sửa
- Trên 2.39, `request-config` và `message-edit` chỉ chạy khi nhánh 2.39 ở trên được gộp vào.
- Mỗi lần chạy, test của external-runner vẫn để lại khoảng 3 thư mục tạm, do file được ghi bất đồng bộ sau khi test đã kết thúc.
- Khoảng 2000 thư mục `agy-*` cũ trong `%TEMP%`, do test tạo ra từ trước. Chưa xoá vì cần người dùng đồng ý.
- Email thật của người dùng vẫn còn trong lịch sử git đã push từ trước. Muốn xoá phải viết lại lịch sử, việc này người dùng tự quyết.
- Các Minor bị bỏ qua có ghi lý do trong `.superpowers/fix-anti/security-report.md` và `.superpowers/approval/t1-report.md`.

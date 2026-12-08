# RAM Agy Lite 0.1.0, giai đoạn 1 (2026-12-08)

Đo bằng `tools/measure-ram.ps1` trên Antigravity 2.38.0, Windows 11. Mỗi lần đo: đóng app, đổi `plugins.agy-lite.enabled` trong `config.json`, mở lại bằng `--remote-debugging-port=0`, chờ 90 giây rồi đo 3 lần, cách nhau 15 giây. App tự mở lại cùng hội thoại cuối nên hai trạng thái giống nhau.

| Trạng thái | Số tiến trình | Private (MB) | Working set (MB) |
|---|---|---|---|
| Tắt Agy Lite | 16 | 763–768 | 1779–1783 |
| Bật Agy Lite | 17 | 831–837 | 1896–1901 |
| **Chênh lệch** | **+1** | **≈ +69** | **≈ +118** |

Chia theo loại tiến trình (Private, lần đo cuối):
- Sidecar `node:main.mjs`: 84 → 158 MB. Agy Lite thêm 1 sidecar khoảng 70 MB; sidecar trống của plugin khác khoảng 37–42 MB.
- Renderer (7 tiến trình): 285 → 290 MB, khoảng +5 MB cho bundle, từ điển tiếng Việt và các observer.
- GPU, utility, browser: chênh lệch không đáng kể (±1 MB).

**Kết luận:** tổng tăng thêm khoảng 69 MB Private, đạt yêu cầu dưới 100 MB của người dùng. Mục tiêu riêng cho sidecar là 50 MB thì vẫn vượt (khoảng 70 MB). Có thể giảm sau bằng cách thu nhỏ bộ nhớ đệm LRU của database, đặt `PRAGMA cache_size` và giải phóng cache khi không dùng.

`scripts/verify.mjs` sau khi bật cho kết quả: mounted `panel, compact, outline, i18n-vi, composer-bar, unread-badge, turn-timing`, unavailable rỗng. Người dùng đã thử tay các tính năng và xác nhận ổn.

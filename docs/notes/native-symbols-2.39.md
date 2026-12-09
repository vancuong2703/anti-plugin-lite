# Symbol nội bộ trên Antigravity 2.39 (2026-12-09)

## Vấn đề

Trên 2.39.0, `main.js` (~14 MB, Closure-compiled) được bọc trong `(function(){'use strict'; ... }).call(this)`. Các hàm cấp cao như `IM`, `hid`, `Dc`, `hd` hay object schema `M`/`I`/`ag` giờ là biến trong closure của IIFE, không còn là thuộc tính của `globalThis`. `renderer/core/native-symbols.js` chỉ quét `globalThis` nên mọi symbol đều ra null. Hệ quả: thiếu `cascadeSchema` thì `request-config` không mount, thiếu `lexical` thì `message-edit` không mount. Chuỗi mã nguồn vẫn còn nguyên trong `main.js`.

## Đã đo live (chỉ đọc, 2.39.0, Electron 44)

| Cách | Thời gian | RAM | Ghi chú |
|---|---|---|---|
| `Runtime.queryObjects(Function.prototype)` rồi quét source trong trang | 2,1 s + 0,2 s quét | Mảng tạm khoảng 206k hàm, heap trở về mức cũ sau khi release | Ép full GC, trang bị khựng khoảng 2 s. Chỉ trả về hàm, không trả về được object schema (`M`), trừ khi gọi `queryObjects(Object.prototype)`, mà cách đó gom toàn bộ heap nên quá nặng. |
| `[[Scopes]]` của một component React | dưới 10 ms cho CDP, khoảng 100–190 ms cho `resolveNativeSymbols` trên 17.688 biến | Thêm khoảng 1–2 MB trong renderer cho object scope được giữ lại | Lấy cả hàm lẫn object. Không cần reload, không cần Debugger. |
| Chặn `main.js` bằng `Fetch` rồi chèn export | Mỗi lần tải phải đọc và ghi lại 14 MB dạng base64 (khoảng 19 MB) | Mỗi lần nạp sidecar tốn tạm khoảng 60–80 MB | Phải reload trang. Có race nếu sidecar attach sau khi `main.js` đã tải. Phải sửa mã của app. |

Chi tiết cách `[[Scopes]]`:
1. Lấy một hàm component từ fiber của `[data-testid="settings-button"]`. Mọi hàm trong `main.js` đều dùng chung context của IIFE.
2. Gọi `Runtime.getProperties(fn)`. Trong `internalProperties` có `[[Scopes]]`, gồm các entry `Closure` và `Global`. Entry `Closure` cuối cùng là scope của IIFE.
3. Gọi `Runtime.callFunctionOn` trên entry đó. Trong hàm, `this.object` là một object thật (prototype null) chứa toàn bộ biến context, ví dụ `M` (796 schema), `I`, `ag`, `Dc`, `hd`, `IM`, `Wu`, `rz`.
4. Chạy chính `resolveNativeSymbols` hiện có trên object đó thì resolve đủ cả 14 symbol: `HU=IM`, `resolve=hid`, `segment=xsd`, `I=M`, `YF=ag`, `tc=hd`, `Wb=Dc`, `IJ=Wu`, `LN=rz`, `MUa=N2a`, `Shd=J2d`, `Gy=oz`. Không phải đổi predicate nào.

## Chọn cách: `[[Scopes]]` qua sidecar, renderer gọi khi cần

- Renderer thấy thiếu `cascadeSchema` hoặc `lexical` thì gọi RPC `native.exposeScope`. Mỗi lần lỗi phải chờ 30 s mới gọi lại.
- Host trong `lib/cdp.mjs` tự xử lý method này, không qua `dispatch`, vì cần `client` CDP và `executionContextId` của đúng context main world đã gọi. Kết quả được cache theo context và bị xóa khi context bị hủy hoặc trang reload.
- `lib/native-bridge.mjs` tìm hàm neo từ fiber, lấy `[[Scopes]]` rồi gắn object scope vào `globalThis.__agyLiteNativeScope` (non-enumerable, read-only). Sau đó release object group.
- `getNativeSymbols` resolve trên `globalThis` trước, đúng như 2.38. Symbol nào còn thiếu thì lấy từ snapshot closure. Kết quả quét snapshot được nhớ theo object, nên chỉ tốn khoảng 150 ms một lần.

Trên 2.38, các hàm đã là global nên không cần gọi RPC. Nếu có gọi thì kết quả chỉ lấp vào chỗ còn null, không ghi đè.

RAM: phía sidecar gần như không đổi vì chỉ trao đổi vài message CDP nhỏ. Renderer thêm khoảng 1–2 MB cho object scope. Tổng vẫn dưới mức 100 MB, xem `ram.md`, hiện khoảng +69 MB.

## Chỗ hook cho request-config

Wrapper ghi vào global **không còn tác dụng** trên 2.39:
- Gán `globalThis.hid = wrapper` không đổi được gì, vì code của app gọi `hid(...)` qua binding closure.
- Ghi vào object scope đã materialize cũng không có tác dụng, vì đó là bản sao: V8 tạo object mới và copy giá trị các slot sang.
- Vì vậy với symbol lấy từ closure, `resolveName` và `segmentName` luôn là `null`, và request-config bỏ qua bước 1 (resolver `hid`) và bước 3 (segment `xsd`).

Chỗ hook còn hiệu lực là method `sendUserCascadeMessage` của service lấy từ React context. Đó là own property, writable, configurable, và object có 220 key:
- Đường gửi chính của 2.39 gọi `d.sendUserCascadeMessage({cascadeId, items, media, cascadeConfig, customAgentSpec, signal})`, trong đó `cascadeConfig` lấy từ `eid({resolveConfig, ...})`. `eid` gọi `hid` qua hook `iid` rồi gọi `hd(M.CascadeConfigSchema, ...)`.
- Vì gọi qua property của object nên patch có hiệu lực. `configureRequest` nhận đúng `cascadeConfig` đã resolve, rồi dùng `Dc`/`hd` với các schema trong `M`: `CheckpointConfig` (vẫn còn `maxTokenLimit` và `tokenThreshold`), `CascadePlannerConfig` (`noToolExplanation`, `noToolSummary`, `promptSectionCustomizationConfig`) và `PromptSection`.
- `startCascade` không mang `cascadeConfig`, nên không cần hook.

Phần mất trên 2.39 là `transformStageSegment`. Hàm này hiện stage update inline khi đang chạy, và chỉ ảnh hưởng hiển thị. `xsd` được gọi trong `useMemo` của component `ysd` qua closure, nên không thay được nếu không sửa source. Prompt section vẫn được chèn và model vẫn viết update. UI chỉ hiển thị theo kiểu gom nhóm mặc định của app.

## message-edit

`message-edit` dùng `HU=IM`, `IJ=Wu` (nhận string hoặc object, `JSON.parse` khi cần), `LN=rz` (trả về `JSON.stringify({root})`, mặc định `singleParagraph`) và `I.CortexStepStatus.CLEARED=5` (lấy từ `M`). Đều là hàm thuần nên gọi trực tiếp được, không cần patch.

## Phương án dự phòng chưa làm

- Nếu sau này fiber không còn trỏ tới hàm của `main.js` (ví dụ React tách sang chunk khác), có thể dùng `queryObjects(Function.prototype)` một lần để lấy hàm neo. Cách này tốn khoảng 2 s và một lần full GC.
- Nếu cần lại tính năng stage-update inline, cách khả thi duy nhất là sửa `main.js` qua `Fetch`. Cách này cần reload, nên để làm sau nếu người dùng muốn.

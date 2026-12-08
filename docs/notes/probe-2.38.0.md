# Probe Antigravity 2.38.0 (2026-12-08)

Chạy `node scripts/probe.mjs` trên máy người dùng, khi app đang mở một hội thoại có 2 lượt đã xong. Probe chỉ đọc.

## Hub target
- URL: `https://127.0.0.1:<port>/c/<conversationId>`.
- Title: `<tiêu đề hội thoại> - <tên project> - Antigravity`. Có thể có tiền tố `(N) ` từ huy hiệu chưa đọc. Ví dụ: `(4) Chỉnh sửa … - gemini-offer - Antigravity`.
  - **Hệ quả cho F2:** `stripBadge` / `badgeTitle` phải xử lý được tiêu đề có nội dung bất kỳ, không chỉ đúng chữ `Antigravity`.

## Selector (số phần tử khớp)
| Selector | Số | Ghi chú |
|---|---|---|
| `[data-testid="model-selector-trigger"]` | 1 | |
| `.surface-composer-card` | 1 | |
| `.surface-composer-card [data-testid="model-selector-trigger"]` | 1 | điểm gắn F1 |
| `[data-testid="conversation-navigator"]` | 1 | F3 |
| `[data-testid="worked-for-collapsible"]` | 4 | F6. Lớn hơn số lượt (2), vì một lượt có thể có nhiều khối; ghép theo thứ tự như ref |
| `[role="navigation"][aria-label="Sidebar"]` | 1 | điểm gắn mục Agy Lite |
| `[data-testid="agent-response"]` | 3 | |
| `[data-testid="user-input-step"]` | 2 | |
| `input[placeholder="Search for conversations..."]` | 0 | chỉ có khi mở ô tìm (fast-pick), dùng cho kế hoạch 2 |

## Tìm service và store (từ fiber của `model-selector-trigger`)
- Fiber key là `Object.keys(el).find(k => k.startsWith('__reactFiber$'))`. Đi theo `.return` và gom các provider `tag === 10`, giá trị nằm ở `fiber.memoizedProps.value`. Có khoảng 98 provider.
- **service:** là provider value đầu tiên có hàm `retrieveUserQuotaSummary`. Cùng object đó cũng có `forkConversation`, `deleteCascadeTrajectory`, `convertTrajectoryToMarkdown` và nhiều hàm khác.
- **store:** là provider value `v` mà `v.store` có `getState`, `dispatch` và `subscribe` (kiểu Redux). Lấy qua `v.store`, không phải `v`.
- `getState()` có các key `conversation`, `sideBar`, `trajectorySummaries`, `modelQuotaApi`, `runningItemsApi`, `turnsApi`, `inputDrafts`, …

## trajectorySummaries
- Có các key `summaries` (object theo conversationId), `externalSummaries`, `indexes`, `hasLoadedInitialSummaries`, `snapshotInFlight`, `pendingAnnotations`.
- Mỗi entry gồm:
  - `summary` (chuỗi tiêu đề), `stepCount`, `trajectoryId`.
  - **`status`** (tại thời điểm probe, cả 422 entry đều là `1`, tức idle), `notFullyIdle`, `latestExecutorTerminationReason`, `hasActiveChildren`, `hasRunningSubagents`, `interrupted`, `waitingSteps[]`.
  - `trajectoryType`, `forkParentConversationId`.
  - `lastModifiedTime`, `createdTime`, `lastUserInputTime` (Timestamp `{seconds, nanos}`), `lastUserInputStepIndex`.
  - `annotations{title, lastUserViewTime, tags, …}`.
  - `trajectoryMetadata{parentConversationId, rootConversationId, projectId, …}`.
- Quy tắc "đang chạy" theo ref (`native-client.js` runningConversationIds): `status` là 2 hoặc 4, hoặc `status === 1 && notFullyIdle` và chưa có terminal reason. Chưa xác nhận được giá trị khi đang chạy, vì lúc probe không có hội thoại nào chạy.

## Quota (`service.retrieveUserQuotaSummary({forceRefresh:false})`)
- Fixture đã redact: `tests/fixtures/quota-summary.json`.
- Cấu trúc: `response.groups[]`, mỗi group gồm `{displayName, description: "Models within this group: Gemini 4 Neon, …", buckets[]}`. Mỗi bucket gồm `{bucketId: 'gemini-5h'|'gemini-weekly'|'3p-5h'|'3p-weekly', window: '5h'|'weekly', remaining: {case:'remainingFraction', value: 0..1}, resetTime?: {seconds: "<string>", nanos}}`.
- Chọn group bằng cách kiểm tra `description` có chứa tên model đang chọn hay không (nhãn của `model-selector-trigger`, ví dụ "Gemini 4 Neon"). Nếu không khớp group nào thì lấy group đầu tiên.
- `resetTime` có thể vắng mặt khi quota còn 100%.

# Design Specification: Quota Bar USD Value Meter (`Đo giá trị quota`)

- **Date:** 2026-12-10
- **Workspace:** `c:\TOOL\anti-mode-frontend` (Agy Lite `0.1.0`)
- **Status:** Approved (Phương án A)

---

## 1. Intent & Goals

Users want to measure how many USD of public-API tokens a full quota bar (`5h` or `weekly`) yields on each Antigravity account, separated per account (`email`), per quota group (`Gemini Models` vs `Claude and GPT models`), and per window (`5h` vs `weekly`), with persistent run history and average calculations.

### Goals
- **Fully automatic measurement:** No manual start/stop required; runs silently whenever Agy Lite is active.
- **No need to hit 0%:** Partial quota drops (e.g., 100% → 72%) are recorded and extrapolated to 100% (`costUsd / quotaUsed`).
- **Auto-finalize on all lifecycle boundaries:**
  1. Exhaustion (`remaining <= 0.5%`),
  2. Cycle reset (`resetAtIso` advances > 10 min, `remaining` jumps up > 1.5%, or clock crosses previous `resetAtIso`) — **even if quota was still remaining before reset**,
  3. Account switch or sign-out,
  4. Optional manual finalize button (`Chốt lượt`) to bank a test run immediately.
- **Zero drift on account switch (Checkpoint alignment):** Pending tokens are folded into confirmed totals only when `remaining` actually decreases on a quota poll, preventing un-polled trailing requests from inflating `USD / 100% bar`.
- **Dynamic public pricing recalculation:** Every run stores exact per-model token counts (`input`, `output`, `cacheRead`, `requests`). Updating public API rates recalculates all historical runs and averages immediately.
- **Native Antigravity UI (matching Data Importer):** Compact launcher page in `Agy Lite → Công cụ → Đo giá trị quota` + dedicated fixed-size `880×620px` 2-pane Settings-style detail modal.

---

## 2. Approaches Considered

1. **Phương án A — Sidecar real-time incremental meter + Quota–Token Checkpoint (Selected):**
   - Hooks into existing 30s quota updates (`agy-lite:quota-updated` + auth store changes), scans only 1–2 recently modified `conversations/*.db` files per tick (< 5 ms), persists state in `plugin_data/agy-lite/quota-meter.json`, and aligns quota drops with tokens via confirmed checkpoints.
   - Accurate across account switches, resets, and app restarts; instant UI load; preserves history even if conversations are later deleted.
2. **Phương án B — Log quota timestamps only, reconstruct from `conversations/*.db` on UI open (Rejected):**
   - Slow modal open, loses data if conversations are deleted/moved, and struggles to cleanly attribute requests near account-switch boundaries.
3. **Phương án C — Capture tokens from Renderer DOM/React (Rejected):**
   - Misses subagents, closed tabs, and exact provider `cacheRead` token counts.

---

## 3. Data Model & Architecture

### Pricing (`lib/pricing.mjs`)
- Preserves existing baseline rates (`gemini-4-carbon`, `gemini-4-argon`, `gemini-4-neon`, `gemini-4-hydrogen`, `claude-opus-5-5`, `claude-sonnet-5-5`).
- Adds `Orchestrator (Neon/Carbon/Argon/Hydrogen)` key normalization & aliases, plus public standard rates for `gemini-3.8-flash`, `gemini-3.7-flash`, `gemini-3.6-flash`, `gemini-3.5-flash-lite`, `gemini-3.5-flash`, `gemini-3.1-pro`, `claude-opus-4-6`, `claude-sonnet-4-6`, and `gpt-oss-120b`.
- Supports validated user overrides (`pricingOverrides`) with `rateFor(model, date, overrides)` and `estimateCostUsd(usage, date, overrides)`.

### Measurement Engine (`lib/quota-meter.mjs`)
- Persistence: `<dataDir>/quota-meter.json` (atomic temp-file + rename, mode `0o600`, corrupt backup).
- Tracks `activeBars` keyed by `${email}::${groupKey}::${window}` and finalized `runs` (newest first, max 500).
- Minimum delta to finalize a run: `quotaUsed >= 0.001` (0.1%) and `requests > 0`.
- Weighted average primary metric: `Σ costUsd / Σ quotaUsed` (plus simple mean and Min–Max).
- WAL grace window (`5s`) allows generations flushed immediately after a quota drop poll to fold cleanly into confirmed tokens.

### RPC Contract (`lib/rpc.mjs`)
- `quotaMeter.tick`: ingest live auth + quota snapshot, scan changed DBs, auto-finalize on boundary events.
- `quotaMeter.summary`: per-account summary, live bars, averages, pricing table.
- `quotaMeter.accountDetail`: full detail for one account (live bars, bucket summaries, run list with per-model breakdown, pricing).
- `quotaMeter.finalizeNow`: manually bank active bar(s) and continue fresh tracking from current remaining.
- `quotaMeter.deleteRun`: delete a single noisy/test run.
- `quotaMeter.clearAccount`: clear history & active bars for one account.
- `quotaMeter.setPricing`: save or reset public API pricing overrides.

### Settings & UI
- Setting key `quotaMeter: true` in `lib/settings.mjs` and `renderer/settings-ui.js` (group `Dữ liệu`).
- Runtime feature `renderer/features/quota-meter.js` (`id: 'quota-meter'`, `settingKey: 'quotaMeter'`, `requires: ['store']`).
- UI module `renderer/features/quota-meter-ui.js` wired into `renderer/features/panel.js` under `Công cụ → Đo giá trị quota` + quick `Đo $` shortcut on each account card in `Tài khoản`.
- Detail modal: fixed `880×620px`, `bg-sidebar` 200px left nav (`Tổng quan & Trung bình`, `Lịch sử lượt đo`, `Bảng giá công khai`), account switcher in header, Escape closes only the detail modal.

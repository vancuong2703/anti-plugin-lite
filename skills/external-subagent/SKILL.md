---
name: external-subagent
description: Delegate local-codebase coding, exploration, debugging, or second-opinion review to the user's configured external API provider model via Agy Lite's external MCP server.
---

# Agy Lite External Subagent

Use the `external` MCP server tools (`external_list_workers`, `external_ask`, `external_worker_run`) when the user enables external subagents or Orchestrator mode with an external API key model.

## Tools

1. `external_list_workers`: Inspect enabled status, default target (`<providerId>::<model>`), permission ceiling, configured providers, and compact active/recent worker summaries.
2. `external_ask`: Fast single-turn question or second-opinion review (`prompt`, optional `filePaths`, `target`, `systemPrompt`, `thinkingLevel`, `timeoutMs`).
   - **Zero-copy `filePaths`:** Pass absolute file paths (supports `#Lstart-Lend`, e.g. `C:/proj/src/app.ts#L1-L120`) directly in `filePaths` instead of reading large files into the primary model and copy-pasting them into `prompt`.
3. `external_worker_run`: Autonomous workspace subagent with composite tools (`batch_search`, `read_files`, `outline_file`, `apply_edits`, `run_checks`, `read_spill`).
   - **Non-blocking background execution (`background: "always"`):** `external_worker_run` automatically runs as a native Antigravity background task. Launch it once (omit `waitMs`) and **end your turn immediately** (or continue unrelated work) so the user can keep chatting freely with the primary model; Antigravity automatically wakes you up with the compact final report when the worker finishes.
   - **Do NOT** block the conversation in `waitOnly: true` polling loops (use `waitOnly: true` only for an instant status peek if explicitly needed).
   - Pass `filePaths` for zero-copy context handoff, set `thinkingLevel: "low"` for quick exploration/review tasks, and instruct the worker to return a concise report (≤400 words: outcome, key `file:line`, touched files, verification result).
   - Pass `sessionId` with a new `prompt` after completion to resume the same conversation with prompt cache reuse.

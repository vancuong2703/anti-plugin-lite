---
name: external-subagent
description: Delegate local-codebase coding, exploration, debugging, or second-opinion review to the user's configured external API provider model via Agy Lite's external MCP server.
---

# Agy Lite External Subagent

Use the `external` MCP server tools (`external_list_workers`, `external_ask`, `external_worker_run`) when the user enables external subagents or Orchestrator mode with an external API key model.

## Tools

1. `external_list_workers`: Inspect enabled status, default target (`<providerId>::<model>`), permission ceiling, configured providers, and active/recent worker sessions.
2. `external_ask`: Fast single-turn question or second-opinion review (`prompt`, optional `target`, `systemPrompt`, `timeoutMs`).
3. `external_worker_run`: Autonomous workspace subagent (`prompt`, `cwd`, optional `target`, `sessionId`, `role`, `permission`, `maxSteps`, `waitMs`, `waitOnly`).
   - For parallel tasks, launch each worker with `waitMs: 0`, then collect results with `external_worker_run({ sessionId, waitOnly: true })`.
   - When a call returns `stillRunning: true`, call `external_worker_run({ sessionId, waitOnly: true })` to continue waiting without restarting.
   - Pass `sessionId` with a new `prompt` after completion to continue the same conversation.

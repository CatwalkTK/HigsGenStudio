# ADR-0003: Durable Generation and Phase 6 Orchestration

**Status:** Accepted
**Date:** 2026-08-13
**Deciders:** HIGSGEN Studio Enterprise maintainers

## Context

Cinema Production cannot safely rely on one long-lived Claude process. A restart must not lose which shots were quoted, generated, charged, or written to the ledger. Planning estimates also cannot authorize paid generation, and every shot must be locally available before final assembly.

## Decision

Persist a cinema execution and its tasks in Production Graph state version 3.

`quoting → needs-approval | queued → generating → rendering → succeeded`

`failed` and `cancelled` are terminal states. Only one active execution is allowed per production.

- Creation requires human approval of brief, story, characters, and storyboard.
- Every generation task starts as `awaiting-quote` and carries `getCost: true`, `useUnlim: false`.
- Only live per-task quotes are accepted. No generation task is queueable until all quotes exist.
- A quote total above the production credit limit enters `needs-approval`. Only a production manager can explicitly authorize it.
- Workers atomically claim one queued task. On server restart, interrupted running tasks return to the queue.
- Generation completion requires a provider `jobId`, `ledgerRecorded: true`, and, on success, a verified local path for Phase 6.
- Once all generation tasks succeed, the service creates one ordered `render-final` task.
- The local FFmpeg worker normalizes video canvas, 24 fps, stereo 48 kHz audio (including silence for mute sources), concatenates the clips, verifies a non-empty MP4, and then completes the execution.
- Render input and output paths must stay inside the HIGSGEN workspace.

The UI exposes the current execution, quote and generation progress, exact prompts, historical runs, credit overage approval, cancellation, and the final file. The legacy direct video-run endpoint is blocked so UI generation always passes through this state machine.

## Worker API

- `POST /api/platform/productions/:id/cinema-executions`
- `GET /api/platform/cinema-executions/:id`
- `POST /api/platform/cinema-executions/:id/quotes`
- `POST /api/platform/cinema-executions/:id/authorize`
- `POST /api/platform/cinema-executions/:id/cancel`
- `POST /api/platform/execution-tasks/claim`
- `PATCH /api/platform/execution-tasks/:id`

Project-scoped bridge routes under `/api/projects/:slug/cinema-executions` start the Claude/Higgsfield worker and expose explicit overage authorization and cancellation to the Studio UI.

## Consequences

- Paid work cannot begin from a planning estimate or incomplete approval state.
- Generation can resume after process or server interruption without losing task state.
- A successful execution always has ledger evidence and a local, renderable source for every generation task.
- Higgsfield MCP remains in the Claude worker process; the UI server performs control-plane orchestration and local Phase 6 rendering only.
- Retry policy remains conservative: a failed execution is terminal, and the user starts a new execution after correcting the cause.

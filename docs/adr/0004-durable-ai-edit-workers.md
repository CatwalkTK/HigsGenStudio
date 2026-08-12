# ADR-0004: Durable AI Edit Workers

**Status:** Accepted
**Date:** 2026-08-13
**Deciders:** HIGSGEN Studio Enterprise maintainers

## Context

The editor could persist AI edit requests, but it only copied a prompt for manual execution. Requests had no automatic worker lifecycle, restart recovery, live quote enforcement, or verified handoff back into the timeline.

## Decision

P3 adds a project-scoped durable AI edit state machine:

`queued → running → needs-approval | completed | failed | cancelled`

- Creating a request automatically starts a Claude Code worker when the project worker slot is available.
- One AI worker runs per project. Additional requests remain queued and start in creation order.
- Studio restart converts interrupted requests back to `queued` and resumes them.
- Video generation and dialogue generation require all four human approvals, a live Higgsfield `get_cost` quote, `use_unlim:false`, and explicit approval when the quote exceeds the project limit.
- Generation completion requires a provider job ID, ledger evidence, and a non-empty result file inside the target project.
- Continuity reports and separated audio stems require non-empty local result files but do not authorize paid generation.
- The worker never edits `timeline.json` directly. The server validates result evidence and then atomically attaches the video, audio, or stems to the target scene.
- The UI exposes queued/running/approval/completed/failed states, exact credit values, cancellation, approval, and result links.

## Consequences

- AI edit buttons are executable operations instead of clipboard handoffs.
- Paid edits cannot bypass the existing approval and credit gates.
- A worker that exits without reporting a terminal result is marked failed.
- Provider-specific editing quality still depends on the tools available to the Claude worker; this ADR governs orchestration and evidence, not a proprietary editing model.

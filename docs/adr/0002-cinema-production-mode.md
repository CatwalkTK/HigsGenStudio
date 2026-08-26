# ADR-0002: Cinema Production Mode

**Status:** Accepted
**Date:** 2026-08-13
**Deciders:** HIGSGEN Studio Enterprise maintainers

## Context

Single-generation mode is useful for fast 15 or 30 second delivery, but it cannot express a longer edit, per-shot model choice, reusable cast and locations, or repeatable camera language. The enterprise editor needs these controls without weakening the existing human approvals, credit guard, or portable project files.

## Decision

Add an optional `cinema-production` mode alongside the existing `single-generation` mode.

- `cinema.json` is the portable production contract. It stores a 15–60 second target, 1080p/4K delivery canvas, Montage Pacing, default model adapter, camera defaults, and continuity locks.
- Scene-level `timeline.json` metadata may override the model adapter, lens, shot size, aperture, movement, motion intensity, screen direction, cast, and location.
- `cinema-plan.json` is a derived execution plan. It resolves automatic model routing, splits shots that exceed a model's maximum duration, compiles camera directives, reports continuity warnings, and provides a planning estimate.
- Planning estimates never authorize generation. Phase 5 must still obtain live `get_cost: true` quotes for every shot/segment and apply the project credit limit before any paid call.
- Cast Profiles and Cinematic Locations live at workspace scope so multiple productions can reuse canonical descriptions and reference assets. Existing project characters and backgrounds are imported idempotently.
- The four approval gates remain unchanged. Cinema Production Mode cannot generate video until brief, story, characters, and storyboard are approved.
- Final delivery resolution is a composition canvas. A 4K delivery can contain source generated below 4K and normalized during Phase 6; the UI must not label that source as native 4K.

## Consequences

- Existing projects and Single Generation continue to work.
- Longer productions can mix Seedance 2, Seedance 2.5, and MiniMax H3 shot by shot.
- Costs can be materially higher because long shots may require multiple model generations. The UI exposes the estimate and marks it as requiring a live quote.
- Production Graph state moved to version 2 for `castProfiles` / `locations`, then version 3 for durable cinema executions and tasks.
- Phase 6 becomes responsible for ordered assembly, output normalization, and final duration QA in Cinema Production Mode.

## Action Items

1. [x] Add the Cinema production contract and execution-plan compiler.
2. [x] Add workspace Cast/Location libraries and legacy import.
3. [x] Add platform APIs and RBAC checks.
4. [x] Add Cinema controls to the editor and per-scene model badges.
5. [x] Update the HIGSGEN workflow contract and automated tests.
6. [x] Add native asynchronous per-shot generation workers and Phase 6 render orchestration (ADR-0003).

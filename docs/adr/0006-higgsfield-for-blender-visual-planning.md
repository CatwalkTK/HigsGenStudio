# ADR-0006: Higgsfield for Blender as a Visual-Planning Mode

**Status:** Accepted

**Date:** 2026-09-02

**Deciders:** HIGSGEN Studio maintainers

## Context

The existing production flow is brief → story → characters → storyboard → shot prompts → Higgsfield video → edit.
Phase 3 provides a human approval artifact and structured shot data. A raster storyboard is useful when composition,
character appearance, typography, facial performance, or an exact opening frame must be reviewed. It is less effective
for spatial staging, real-world scale, occlusion, camera paths, and repeated camera changes inside one set.

Higgsfield's official 2026 Blender integration is named
[Higgsfield for Blender](https://higgsfield.ai/plugins/blender). The official
[installation and feature guide](https://higgsfield.ai/blog/higgsfield-blender-plugin) describes Scene Builder,
3D Model, Character Animation, Image, Video, Camera, and Asset Library inside Blender. Agent control is exposed by
Higgsfield Bridge at `https://bridge.higgsfield.ai/mcp`, not by the standard Higgsfield MCP endpoint used for video jobs.

The integration must preserve existing approvals, portable project files, durable execution, credit safeguards, and
the current Production Graph importer.

## Decision

Phase 3 becomes **visual planning** with three requested modes:

| Requested mode | Resolution |
|----------------|------------|
| `auto` | Deterministically choose Storyboard or Higgsfield for Blender from project signals |
| `storyboard` | Always use the existing text/image storyboard path |
| `higgsfield-blender` | Use Higgsfield Bridge and require a valid Blender previs |

The resolved values are `storyboard` and `higgsfield-blender`. The official product name is shown to users while the
stable persisted identifier remains lowercase and hyphenated.

### Auto policy

Auto uses explainable weighted signals rather than an opaque model call.

- Prefer Blender for an explicit Blender request, 3D/previs/blockout work, spatial staging, set geometry, camera paths,
  3D style, and Cinema Production.
- Prefer Storyboard for 2D illustration, typography/motion graphics, detailed facial performance, lip sync, or dance.
- Hard-fallback to Storyboard for singing music videos and Marketing productions that require an approved start frame.
- If the score is below the Blender threshold, use Storyboard.

The decision stores its score, matched signals, reason, fallback flag, and evaluation time. Missing mode data is not
treated as Auto: it resolves to Storyboard so opening an old project never changes its workflow.

### Blender artifact contract

The Blender worker uses Higgsfield Bridge with an installed, open Blender instance. Phase 3 builds a local editable
blockout; it does not invoke paid 3D, image, or video generation.

Required artifacts:

- `assets/blender-previs/<slug>.blend`
- a viewport image or playblast for every scene under `assets/blender-previs/`
- `blender-plan.json`

`blender-plan.json` records feature and bridge identity, title, target duration, aspect ratio, FPS, blend path, and
ordered scenes. Each scene records duration, set geometry, subject blocking, lighting, dialogue, cast, props, scale,
camera body/shot/focal length/aperture/movement/intensity, position/rotation/rotation unit/target/keyframes, a video prompt, and its
approval-preview paths.

Positions and targets are expressed in meters. Rotations are XYZ Euler values with an explicit `degrees` or `radians`
unit (defaulting to degrees during normalization), so the generated Camera Directive never relies on implicit units.

The plan is rejected unless:

- every path remains inside `assets/blender-previs/` with an allowed extension;
- the `.blend` and referenced preview files exist and are non-empty;
- at least one scene exists and every scene has an approval preview;
- every scene has set and blocking instructions; and
- the total scene duration matches the target within 0.25 seconds.

### Downstream compatibility

After validation, Studio derives two compatibility artifacts:

- `storyboard.md`, explicitly marked as a generated compatibility shot table;
- `timeline.json v2`, with the complete Blender scene retained at `scenes[].blender`.

The importer copies Blender scene metadata into Production Graph shot metadata. Cinema-plan compilation converts
scene scale, blocking, set geometry, lighting, camera transforms, and keyframes into a deterministic Camera Directive.
The same structured Blender object is retained in the durable generation-task payload for traceability.

The approval scope remains `storyboard`. This is intentionally a compatibility name: existing hooks, clearance files,
database approvals, and older clients continue to block video until the chosen visual-planning artifact is approved.

### Runtime fallback

If Auto selected Blender but Higgsfield Bridge is unavailable or Blender is not running, the worker may record a
`runtimeFallback` in `_ui/visual-planning.json` and continue through Storyboard. Explicit `higgsfield-blender` requests
must fail visibly instead of silently changing modes.

### UI and audit

The new-project form and Cinema panel expose Auto, Storyboard, and Higgsfield for Blender. The Phase 3 approval screen
renders `.blend` access, viewport/playblast previews, blocking, focal length, and camera position/rotation. Missing
artifacts prevent approval and display validation errors.

Append-only `_ui/audit.jsonl` records mode resolution, user mode changes, Blender-preview readiness, and approval
updates with actor, timestamp, and details. `_ui/visual-planning.json`, `blender-plan.json`, compatibility artifacts,
and audit entries remain portable with the project directory. Production metadata mirrors the decision and Blender plan.

## Options considered

### Replace every storyboard with Blender

Rejected. Blender is weaker as an approval artifact for exact illustration, typography, facial performance, lip sync,
and Marketing start frames. It also introduces a local application and bridge availability requirement.

### Keep Blender as an unrelated export tool

Rejected. This would duplicate shot planning, lose transforms before generation, and bypass the existing approval gate.

### Add a separate approval scope and pipeline phase

Rejected. A new approval scope would break older project files, hooks, clients, and database records without adding a
meaningfully different human decision. The approval is still “visual planning accepted.”

## Consequences

- Spatial and camera-intensive productions can replace raster storyboards with editable 3D previs.
- Screen-specific productions retain the existing storyboard workflow.
- Existing projects remain behaviorally unchanged until a user explicitly selects a new mode.
- Standard Higgsfield MCP and Higgsfield Bridge must both be configured for a full Blender-to-video workflow.
- Auto decisions and user approvals are explainable and auditable.
- Blender availability is an operational dependency only for the Blender path; Storyboard remains the safe fallback.

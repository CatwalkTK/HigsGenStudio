# 🎬 HIGSGEN Studio

[日本語](README.md) · **English** · [Français](README.fr.md)

A local-first AI Marketing Studio that turns product images or creative notes into **vertical ads,
story videos, and singing music videos**, from planning and storyboards through video generation,
editing, and export. Claude Code directs production, Codex CLI + gpt-image-2 creates still images,
Higgsfield generates video, and ffmpeg performs the final edit.

> [!IMPORTANT]
> **When creating a new Higgsfield account or subscription, always sign up through
> [this dedicated link](https://higgsfield.ai?fpr=takafumi44).**

> [!NOTE]
> This repository contains **HIGSGEN Studio Standard**. For the **Enterprise edition**, including
> organization-wide rollout, dedicated environments, custom development, and operational support,
> contact [BranBit System LLC](https://dowgaa.com/).

## About this system

HIGSGEN is not a one-shot AI prompt screen. It persistently manages production stages, approvals,
assets, and execution state. Products, performers, stories, and storyboards stay attached to the
same production. While AI is working, the UI shows its active state and elapsed time; failures keep
their reason and retry point.

| Workspace | Purpose |
|-----------|---------|
| **Marketing** | Build ad concepts and productions from a product image, claim, channel, duration, and registered avatar |
| **Growth** | Analyse TikTok / YouTube Shorts CSV exports and propose winning patterns, improvements, and the next seven videos |
| **Editor** | Run approvals, Higgsfield generation, timeline editing, AI edits, and export |

```text
Register product and cast → Choose an ad concept → Brief → Story → Characters → Storyboard
                                            → Generation setup → Higgsfield video → Edit and export
```

---

## Highlights

- **Marketing Studio**: arrange multiple cuts within a configurable 4–30 second runtime and generate one video
- **Product consistency**: send the first individual storyboard frame as `start_image` and the original product image separately in `image_references`
- **Registered avatars**: reuse an existing Cast or register a portrait, then create a consistent three-panel character sheet
- **Approval workflow**: review the brief, story, characters, and storyboard in order; unapproved video generation is blocked
- **Visible execution state**: show AI active state, start time, elapsed time, and job ID with automatic refresh
- **Durable execution and credit protection**: persist jobs, live estimates, limits, resumes, cancellations, and ledger evidence
- **Growth analysis**: turn TikTok / YouTube Shorts performance into seven briefs, hooks, runtimes, and test plans
- **Singing music videos**: lip-sync continuous segments of up to 30 seconds and mux the master audio exactly once

---

## Who does what

| Role | Owner | Responsibilities |
|------|-------|------------------|
| Director, writer, prompts | **Claude Code** | Brief, story, production decisions, review, and workflow control |
| Characters and storyboards | **Codex CLI + gpt-image-2** | Local raster stills that prioritise the registered source image |
| 3D previs | **Higgsfield Bridge + Blender** | Editable sets, spatial blocking, camera transforms, and keyframes |
| Video generation | **Higgsfield MCP** | Video generation only, using start, product, Cast, Location, and audio references |
| Editing and audio | **ffmpeg / local workers** | Clip assembly, audio replacement, transforms, and export |

---

## Video engines

A video is produced as **one generation covering the full runtime** (single-generation approach).
The engine fixes the runtime; the AI decides how to distribute seconds across cuts.

| Engine | Higgsfield model | Runtime | Resolution | Audio | Approx. cost |
|--------|------------------|---------|------------|-------|--------------|
| **Seedance 2.0** | `seedance_2_0` | 15 s | up to 4K | Native generation | ~67.5 cr |
| **Seedance 2.5** | `seedance_2_5` | 30 s | up to 720p | Native generation | ~195 cr |
| **MiniMax H3** | `minimax_h3` | 15 s | 2K | Recorded separately | ~60 cr |
| **Auto** | resolved automatically | 15 s | — | Dialogue → Seedance 2.0 / none → MiniMax H3 | 60–67.5 cr |

**Auto mode** picks the engine from whether the piece has dialogue: with dialogue it uses
Seedance 2.0 (native audio), without dialogue it uses MiniMax H3 (2K, cheapest). If the story
turns out to need dialogue after all, Claude re-resolves the engine with the same rule.

---

## Higgsfield for Blender visual planning

As of 2026-09-02, the official feature name is **[Higgsfield for Blender](https://higgsfield.ai/plugins/blender)**.
Its agent connection uses **Higgsfield Bridge** (`https://bridge.higgsfield.ai/mcp`), separately from the
standard Higgsfield MCP used for paid video generation. See the
[official setup guide](https://higgsfield.ai/blog/higgsfield-blender-plugin) for supported Blender versions and installation.

New productions expose **Auto / Storyboard / Higgsfield for Blender**. Auto selects Blender when editable 3D
space, set scale, subject blocking, or camera paths add review value. It falls back to Storyboard for singing
music videos, Marketing start-frame requirements, 2D/typographic work, and detailed facial or lip-sync review.
Existing productions without a mode remain on Storyboard.

The Blender path stores an editable `.blend`, per-scene viewport images or playblasts, and `blender-plan.json`.
Approval verifies those files, scene duration, set geometry, and blocking. Camera position, rotation, target,
focal length, and keyframes are compiled into generation directives. Mode decisions, changes, preview readiness,
and approvals are appended to `_ui/audit.jsonl`.

---

## The UI — HIGSGEN Studio

```bash
node ui/server.mjs   # → http://localhost:4649
```

A Final Cut-style non-linear editing layout.

```
┌──────────────┬─────────────────────┬──────────────────┐
│ Library      │ Preview             │ AI activity      │
│              │                     │                  │
│ Final videos │  ▶ selected asset,  │ · current state  │
│ Clips        │    document or      │ · workflow graph │
│ Char sheets  │    history entry    │   (animated)     │
│ Frames/audio │                     │ · approval gates │
│ Documents    │                     │ · run pipeline   │
│              │                     │ · AI history     │
├──────────────┴─────────────────────┴──────────────────┤
│ Timeline (built automatically from the storyboard)     │
│ [Cut 1·4s][Cut 2·5s][Cut 3·5s][Cut 4·5s][Cut 5·6s]... │
│ V1 video / A1 dialogue / audio bed                     │
└────────────────────────────────────────────────────────┘
```

### Marketing

Enter a product image, product name, claim, channel, ad format, runtime, and performer to create
multiple ad concepts. Selecting a registered avatar carries the same Cast into production.
"New" clears the current form and media without deleting saved campaigns; unwanted campaigns can
be deleted from their cards.

A Marketing production keeps all cuts inside the configured runtime instead of generating a
separate video every four seconds. During video generation, `assets/frames/cut-01.png` is the
starting frame and the original product image is a separate product reference. If either is missing,
the job stops before a live estimate or paid generation.

### Growth

Import a TikTok or YouTube Shorts CSV to normalise views, completion rate, engagement, follower
growth, and effective runtime. The analysis produces the next seven video concepts and their test metrics.

### Director workspace

Review and approve the brief, story, characters, and storyboard in order. Approving a stage creates
only the next artifact, then stops for review. Up to eight characters can be configured and each must
be approved before the storyboard or video can proceed.

For image storyboards, Codex saves each cut to `assets/frames/cut-NN.png` and also creates
`storyboard-sheet.png` for review. Marketing cannot approve the storyboard until the individual
frames, including the `cut-01.png` used by video generation, exist.

While an AI worker is running, the header and active stage show "AI active", start time, elapsed
time, and job ID. State refreshes every 3.5 seconds, so retry is unnecessary while work is active.

### Singing music videos

Register the master audio, singer image, wardrobe, location, and visual direction. Long tracks are
split into contiguous segments of up to 30 seconds for dedicated vocal-stem lip sync. Segment audio
is discarded, then the unchanged master is muxed once from time zero.

### Editor workspace

- **Left**: media, scenes, characters and generation history with full prompts
- **Centre**: viewer with safe zones, grid, transport and timecode
- **Right**: `Inspector / AI Director / Review`
- **Bottom**: scene-native Magnetic Timeline (V1 / A1 / A2) plus a natural-language AI command bar

The storyboard is migrated into non-destructive `timeline.json v2` scene objects. Legacy `edits.json`
settings are imported on first load.

| Feature | Description |
|---------|-------------|
| **Scene duration** | Edge drag or numeric edit, ripple/roll, total-length lock, automatic interpolation/AI extension/regeneration strategy |
| **Edit tools** | Select, Ripple, Roll, Blade, Slip, snapping, markers and Undo/Redo |
| **Transform** | Position, scale, rotation, opacity and four-edge crop |
| **Audio** | Waveforms, volume, pan, fades, mute, detach and AI stem-separation requests |
| **Asset library** | Assign imported backgrounds, props, and existing video to individual scenes |
| **AI editing** | Durable extend/regenerate, continuity, stem separation, reframe, and dialogue regeneration jobs |
| **Cinema control** | Up to 60 seconds / 4K, montage pacing, camera and lens controls, continuity locks, shared Cast/Location, and per-shot models |
| **Generation console** | Approval state, live estimates, generation/render progress, prompts, run history, overage approval, and cancellation |
| **Export** | Apply transform, crop, retime and audio settings with ffmpeg to `out/<slug>_edit.mp4` |

AI jobs are stored in `_ui/ai-requests.json` and the Production Graph. Durable workers execute them
under the approval and credit guards and apply only outputs with verified artifact and ledger evidence.

---

## Pipeline

```
User request
   │
Phase 0  Brief (Claude / UI)         → brief.md       engine (= runtime), style, aspect ratio
Phase 1  Story (Claude)              → story.md       logline, synopsis, scene list
Phase 2  Characters (Codex/Image2)   → characters.md  design doc + local character sheet ⟹ 【APPROVAL】
Phase 3  Storyboard (Codex/Image2)   → storyboard.md + local PNG sheet ⟹ 【APPROVAL】
Phase 4  Shot prompts (Claude)       → shotlist.md    one multi-shot master prompt
Phase 5  Generation (Higgsfield MCP) → assets/clips/  single generation with sheet as reference
Phase 6  Edit (timeline UI / ffmpeg) → out/           audio mix, cut adjustments, QA
```

### Safety mechanisms

| Mechanism | Description |
|-----------|-------------|
| **Approval gate** | Until every character and the storyboard are approved, a PreToolUse hook blocks `generate_video` with exit 2; estimates still pass |
| **Still-image guard** | Higgsfield `generate_image` is always blocked; Codex CLI + `gpt-image-2` creates stills locally |
| **Credit guard** | Every generation receives a live estimate before submission; exceeding the project cap requires explicit approval |
| **Generation ledger** | Every job is recorded in `ledger.md` (human-readable) and `ledger.json` (for the UI, with full prompts) |
| **Character consistency** | The canonical description block is reused verbatim in every prompt and the sheet is passed via `image_references` |
| **Product consistency** | The approved opening storyboard frame is fixed as the start image and the original product image as a separate reference |
| **Verification first** | Results are checked by opening the URL or file before anything is reported as done |
| **Durable execution** | Jobs survive restart; completion is rejected without a job ID, ledger evidence, and a local video |

---

## Setup

### Requirements

- **Node.js 18+** — UI server and official Higgsfield CLI/MCP client
- **Claude Code** — production orchestration
- **Higgsfield account** — connect through the Studio OAuth login; credits are required
- **Codex CLI** (`codex`) — required for character and storyboard image generation
- **ffmpeg / ffprobe** — timeline editing, export, and audio processing

### Getting started

```bash
git clone https://github.com/CatwalkTK/HigsGenSutudio.git
cd HigsGenSutudio
npm install
npm start                 # → http://localhost:4649
```

On macOS, double-click [start-higsgen.command](start-higsgen.command) to start and
[stop-higsgen.command](stop-higsgen.command) to stop safely. On first launch, use "Log in to
Higgsfield" in the generation console to complete OAuth and select a billing workspace if needed.

### Production control plane and deployment

The control plane persists Organization → Workspace → Production → Sequence → Scene → Shot → Take,
plus assets, approvals, and durable jobs. Local development uses atomic JSON state. Set `DATABASE_URL` to use
PostgreSQL with transactional state and normalized `higsgen_analytics_*` projections.

Development defaults to `HIGSGEN_AUTH_MODE=local`. Production defaults to OIDC and fails closed when configuration
is missing. Use one of the following modes:

| Mode | Required configuration |
|------|------------------------|
| `oidc` | `HIGSGEN_OIDC_ISSUER`, `HIGSGEN_OIDC_AUDIENCE`; optional JWKS URI and user-claim override |
| `trusted-proxy` | `HIGSGEN_PROXY_SHARED_SECRET`; the proxy must strip incoming `x-higsgen-*` headers before adding verified identity headers. Writes also require `X-HIGSGEN-CSRF: 1` |
| worker | `HIGSGEN_SERVICE_TOKEN`; the service user must have the required RBAC membership |

S3-compatible signed uploads are enabled with `HIGSGEN_S3_ENDPOINT`, `HIGSGEN_S3_REGION`,
`HIGSGEN_S3_BUCKET`, `HIGSGEN_S3_ACCESS_KEY_ID`, and `HIGSGEN_S3_SECRET_ACCESS_KEY`.
An uploaded object is not marked ready until the completion API verifies its existence and declared size.

Useful checks are `npm run check`, `npm test`, and `npm run test:e2e`. CI additionally runs PostgreSQL,
FFmpeg and Chromium integration tests. Organization analytics are available from
`GET /api/platform/organizations/:id/analytics`.

---

## Usage

### Option 1 — from the UI (recommended)

1. Run `npm start`, open http://localhost:4649, and log in to Higgsfield
2. In Marketing, select "New", configure the product, claim, runtime, and performer, then turn an ad concept into a production
3. In Director, review and approve the brief, story, characters, and storyboard in order
4. In the generation console, review the live estimate and credit cap, then start Higgsfield generation
5. Edit on the timeline and export the finished video

### Option 2 — ask Claude Code directly

Start Claude Code in this folder and describe the video:

```
Make an anime with Seedance 2.5 about a cat astronaut opening a ramen shop on the moon
```

The `/higsgen` skill takes over and runs brief → story → characters → storyboard → generation → edit.

To scaffold a project only:

```bash
scripts/new-project.sh <slug>
```

---

## Repository layout

```
HigsGenSutudio/
├── README.md / README.en.md / README.fr.md
├── CLAUDE.md                        # project rules for Claude Code
├── AGENTS.md                        # project rules for Codex CLI
├── .claude/
│   ├── skills/higsgen/              # the pipeline itself (a skill)
│   │   ├── SKILL.md                 # phases and hard rules
│   │   ├── references/              # phase detail, Codex delegation, MCP handoff
│   │   └── templates/               # artifact templates, Codex prompts
│   ├── hooks/gate-video.sh          # approval gate (blocks video generation)
│   ├── settings.json                # hook configuration
│   └── launch.json                  # UI launch configuration
├── .agents/ .codex/                 # mirror of the skill and hooks for Codex CLI
├── scripts/
│   ├── new-project.sh               # scaffold a project
│   ├── create-mv-plan.mjs           # create contiguous singing-MV segments
│   └── gate-phase5.sh               # verify approvals → issue clearance
├── platform/                       # persistence, workers, Higgsfield, Marketing/Growth/MV
├── ui/
│   ├── server.mjs                   # UI / API server (Node 18+)
│   └── public/                      # SPA (library / preview / AI panel / timeline)
└── projects/<slug>/                 # one folder per video (not tracked by git)
    ├── brief.md story.md characters.md storyboard.md shotlist.md
    ├── ledger.md / ledger.json      # generation ledger (job id, credits, full prompts)
    ├── approvals.json               # approval state (characters, storyboard)
    ├── timeline.json                # Studio 2 non-destructive scene timeline
    ├── edits.json                   # legacy EDL, migrated on first load
    ├── meta.json                    # metadata for the UI
    ├── assets/{characters,frames,clips,audio}/
    └── out/                         # finished videos
```

---

## Licence

MIT

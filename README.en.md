# 🎬 HIGSGEN Studio Enterprise

[日本語](README.md) · **English** · [Français](README.fr.md)

A multi-agent pipeline — Claude Code + Codex CLI + Higgsfield MCP — that turns a one-line request
into a **story video with a consistent character** (anime, live-action, or 3D).
It ships with a Final Cut-style video editor UI and a panel that visualizes what the AI is doing.

```
"Make a video about a woman in her twenties travelling alone in Okinawa, with dialogue"
        ↓
Brief → Story → Character design → Storyboard → Prompts → Generation → Edit
        ↓
A 30-second short film (same face and outfit in every shot, with spoken dialogue)
```

---

## Highlights

- **Multi-agent division of labour**: Claude directs and writes, Codex CLI + gpt-image-2 creates
  character stills and storyboards locally, and Higgsfield generates video only
- **Character consistency**: an English canonical description block plus a character-sheet image
  passed as a reference keeps the same face and wardrobe across every shot
- **Human approval gates**: video generation is **physically blocked by a hook** until the user
  approves both the characters and the storyboard
- **Credit guard**: every generation is priced first; exceeding the project cap requires explicit
  user confirmation
- **Full audit trail**: job id, model, **complete prompt** and credits spent are recorded for every job
- **Anime and live-action**: pick anime / photorealistic / 3D-stylized in the brief

---

## Who does what

| Role | Owner | Responsibilities |
|------|-------|------------------|
| Director, screenwriter, animation lead | **Claude Code** | Brief, story, generation prompts, orchestration and verification |
| Character designer, storyboard artist | **Codex CLI + gpt-image-2** | Character documents, local character sheets and raster storyboards |
| Video generation engine | **Higgsfield MCP** | Video clips using uploaded still-image references only |

The workflow is modelled on the multi-agent production flow of the AI anime service **OiiOii**.
OiiOii focuses on anime; HIGSGEN also covers live-action and 3D.

| OiiOii agent | HIGSGEN owner |
|--------------|---------------|
| 🎨 Art director | Claude (Phase 0 — brief and style) |
| 📝 Screenwriter | Claude (Phase 1 — story) |
| 🧑‍🎨 Character designer | Codex design → local gpt-image-2 sheet (Phase 2) |
| 🎬 Scene builder (storyboard) | Codex + local gpt-image-2 (Phase 3) |
| 🎥 Animator | Claude prompts → Higgsfield generation (Phase 4-5) |
| 🎵 Sound engineer | User-provided/local audio + ffmpeg (Phase 5-6) |
| ✂️ Editor | Claude + ffmpeg / timeline UI (Phase 6) |
| Character asset management | Canonical description block + character-sheet reference |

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

### Director workspace
A review-first workspace that guides the brief, story, characters, storyboard, generation and delivery
as large stage cards. Characters and storyboards are reviewed and approved in context.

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
| **AI editing** | Extend/regenerate a scene, continuity review, reframe and dialogue regeneration jobs |
| **Export** | Apply transform, crop, retime and audio settings with ffmpeg to `out/<slug>_edit.mp4` |

AI jobs are stored in `_ui/ai-requests.json` for an MCP-enabled HIGSGEN agent to execute under
the credit and approval guards.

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
| **Approval gate** | Until every character and the storyboard are approved, a PreToolUse hook blocks `generate_video` with exit 2 (only `get_cost` estimates pass) |
| **Credit guard** | Every generation is priced with `get_cost` first; exceeding the project cap requires user confirmation |
| **Generation ledger** | Every job is recorded in `ledger.md` (human-readable) and `ledger.json` (for the UI, with full prompts) |
| **Character consistency** | The canonical description block is reused verbatim in every prompt and the sheet is passed via `image_references` |
| **Verification first** | Results are checked by opening the URL or file before anything is reported as done |

---

## Setup

### Requirements

- **Node.js 18+** — the UI server (no external dependencies)
- **Claude Code** — runs the pipeline
- **Higgsfield MCP** — connected to Claude Code (credits required)
- **Codex CLI** (`codex`) — optional; the pipeline falls back to Claude if it is unavailable
- **ffmpeg / ffprobe** — timeline editing, export and audio detach

### Getting started

```bash
git clone https://github.com/CatwalkTK/HigsGenSutudio.git
cd HigsGenSutudio
node ui/server.mjs        # → http://localhost:4649
```

### Enterprise control plane and production deployment

The Enterprise control plane persists Organization → Workspace → Production → Sequence → Scene → Shot → Take,
plus assets, approvals and durable jobs. Local development uses atomic JSON state. Set `DATABASE_URL` to use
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

1. Run `node ui/server.mjs` and open http://localhost:4649
2. Click "＋New" and fill in the request, engine, style and whether there is dialogue
3. Copy the generated instruction into Claude Code — the pipeline starts at Phase 1
4. When characters and the storyboard appear, **approve** them in the UI (or send them back with notes)
5. Once everything is approved: generate the video, edit on the timeline, export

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
HigsGenStudioEnterprise/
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
│   └── gate-phase5.sh               # verify approvals → issue clearance
├── ui/
│   ├── server.mjs                   # UI server (no dependencies, Node 18+)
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

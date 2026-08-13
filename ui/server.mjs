// HIGSGEN UI サーバー（依存パッケージなし / Node 18+）
// 起動: node ui/server.mjs  → http://localhost:4649
import { createServer } from 'node:http';
import { readFile, writeFile, mkdir, readdir, stat, copyFile, rm } from 'node:fs/promises';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPlatform } from '../platform/index.mjs';
import { assertTrustedProxyCsrf } from '../platform/auth.mjs';
import {
  AI_EDIT_ACTIVE_STATUSES,
  aiEditQuoteAuthorized,
  aiEditRule,
  assertAiEditTransition,
  buildAiEditWorkerPrompt,
  normalizeAiEditInput,
  normalizeLiveQuote,
  validateAiEditResultShape,
} from '../platform/ai-edit.mjs';
import { cinemaCapabilities, normalizeCinemaConfig, normalizeSceneCinema } from '../platform/cinema.mjs';
import { renderExecutionTask } from '../platform/render-executor.mjs';
import { normalizeRequestedCharacters } from './project-input.mjs';

const UI_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(UI_DIR, '..');
const PROJECTS_DIR = path.join(ROOT, 'projects');
const TEMPLATES_DIR = path.join(ROOT, '.claude', 'skills', 'higsgen', 'templates');
const PUBLIC_DIR = path.join(UI_DIR, 'public');
const BALANCE_FILE = path.join(ROOT, 'state', 'balance.json');
const PORT = Number(process.env.PORT ?? 4649);
const API_VERSION = 10;

// エンジン定義（Higgsfield MCP の実モデル仕様に基づく。1 生成 = 1 本の動画）
const ENGINES = {
  'seedance-2': {
    model: 'seedance_2_0',
    duration: 15,
    estCost: 67.5,
    suggestedLimit: 100,
    nativeAudio: true,
    label: 'Seedance 2.0 — 15秒 / 最大4K / 参照・ネイティブ音声対応 / 約67.5cr',
  },
  'seedance-2.5': {
    model: 'seedance_2_5',
    duration: 30,
    estCost: 195,
    suggestedLimit: 250,
    nativeAudio: true,
    label: 'Seedance 2.5 — 30秒 / 720p / omni-reference・ネイティブ音声対応 / 約195cr',
  },
  'minimax-h3': {
    model: 'minimax_h3',
    duration: 15,
    estCost: 60,
    suggestedLimit: 100,
    nativeAudio: false,
    label: 'MiniMax H3 — 15秒 / 2K高精細 / 参照対応・音声は別撮り合成 / 約60cr',
  },
  // 仮想エンジン: POST 時にセリフの有無で実エンジンに解決される
  auto: {
    virtual: true,
    model: '(自動選択)',
    duration: 15,
    estCost: null,
    suggestedLimit: 100,
    nativeAudio: null,
    label: 'おまかせ — 15秒 / セリフあり→Seedance 2.0（67.5cr・ネイティブ音声）・セリフなし→MiniMax H3（60cr・2K）を自動選択',
  },
};

const platform = await createPlatform({ root: ROOT, projectsDir: PROJECTS_DIR, engines: ENGINES });

const authenticate = async (req) => {
  if (!req.higsgenIdentity) req.higsgenIdentity = await platform.authenticateRequest(req);
  return req.higsgenIdentity;
};

const authorizeProjectSlug = async (slug, userId, permission = 'production.view') => {
  const production = await platform.service.findProductionByLegacySlug(slug);
  if (!production) {
    const error = new Error('Production Graphへの移行が必要です');
    error.statusCode = 409;
    throw error;
  }
  const state = await platform.store.read();
  const organizationId = platform.service.organizationForProduction(state, production.id);
  platform.service.authorize(state, userId, organizationId, permission);
  return production;
};

const resolveAutoEngine = (dialogue) => (dialogue ? 'seedance-2' : 'minimax-h3');

const STYLE_KEYWORDS = {
  anime: 'anime style, cel shading, clean line art, vibrant colors, cinematic lighting, high detail',
  live: 'photorealistic, cinematic film still, shot on 35mm, natural skin texture, shallow depth of field',
  '3d': '3D stylized render, soft global illumination, subsurface scattering, cinematic composition',
};

const STYLE_LABELS = { anime: 'アニメ', live: '実写（フォトリアル）', '3d': '3Dスタイライズド' };

const PHASES = [
  { key: 'brief', file: 'brief.md', label: 'Phase 0 企画' },
  { key: 'story', file: 'story.md', label: 'Phase 1 ストーリー' },
  { key: 'characters', file: 'characters.md', label: 'Phase 2 キャラクター' },
  { key: 'storyboard', file: 'storyboard.md', label: 'Phase 3 絵コンテ' },
  { key: 'shotlist', file: 'shotlist.md', label: 'Phase 4 ショットプロンプト' },
];

const STORYBOARD_MODES = new Set(['text', 'image', 'both']);
const STORYBOARD_MODE_LABELS = { text: '文字のみ', image: '画像のみ', both: '文字＋画像' };
const STORYBOARD_IMAGE_FILES = [
  'assets/frames/storyboard-sheet.png',
  'assets/frames/storyboard-sheet.webp',
  'assets/frames/storyboard-sheet.jpg',
  'assets/frames/storyboard-sheet.jpeg',
  'assets/frames/storyboard-sheet.svg',
];

const storyboardModeOf = (meta) => STORYBOARD_MODES.has(meta?.storyboardMode) ? meta.storyboardMode : 'text';
const storyboardImageOf = (projectDir) => STORYBOARD_IMAGE_FILES.find((relative) => existsSync(path.join(projectDir, relative))) ?? null;
const storyboardImageReady = async (projectDir) => {
  const relative = storyboardImageOf(projectDir);
  if (!relative) return false;
  try {
    const info = await stat(path.join(projectDir, relative));
    return info.isFile() && info.size >= 512;
  } catch {
    return false;
  }
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml; charset=utf-8',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
};

const UPLOAD_KINDS = {
  background: { dir: 'backgrounds', extensions: ['.png', '.jpg', '.jpeg', '.webp'], maxBytes: 50 * 1024 * 1024 },
  prop: { dir: 'props', extensions: ['.png', '.jpg', '.jpeg', '.webp'], maxBytes: 50 * 1024 * 1024 },
  video: { dir: 'videos', extensions: ['.mp4', '.mov', '.m4v', '.webm'], maxBytes: 2 * 1024 * 1024 * 1024 },
};

// 実行中の headless ジョブ（slug → { proc, startedAt }）
const runningJobs = new Map();
// 実行中のP3 AI編集worker（slug → { proc, requestId, startedAt }）
const runningAiEdits = new Map();
// 実行中の書き出しジョブ（slug → { startedAt }）
const runningRenders = new Map();

const SECURITY_HEADERS = {
  'Content-Security-Policy': "default-src 'self'; img-src 'self' data: blob:; media-src 'self' blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
};

const json = (res, code, obj) => {
  res.writeHead(code, { ...SECURITY_HEADERS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(obj));
};

const readBody = (req) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}'));
      } catch (e) {
        reject(e);
      }
    });
    req.on('error', reject);
  });

const isValidSlug = (slug) => /^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug);

const safeProjectPath = (slug, ...rest) => {
  if (!isValidSlug(slug)) return null;
  const projectRoot = path.join(PROJECTS_DIR, slug);
  const p = path.join(PROJECTS_DIR, slug, ...rest);
  return p === projectRoot || p.startsWith(`${projectRoot}${path.sep}`) ? p : null;
};

const readTextIfExists = async (p) => {
  try {
    return await readFile(p, 'utf-8');
  } catch {
    return null;
  }
};

const readJsonIfExists = async (p) => {
  const text = await readTextIfExists(p);
  if (text === null) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
};

const writeJson = (p, value) => writeFile(p, `${JSON.stringify(value, null, 2)}\n`, 'utf-8');

const round3 = (value) => Math.round(Number(value) * 1000) / 1000;

const parseStoryboardScenes = (text = '') => {
  const blocks = text.split(/(?=^##\s+Cut\s*\d+)/gim).filter((block) => /^##\s+Cut\s*\d+/im.test(block));
  let cursor = 0;
  return blocks.map((block, index) => {
    const number = Number(block.match(/^##\s+Cut\s*0*(\d+)/im)?.[1] ?? index + 1);
    const duration = Number(block.match(/\|\s*秒数\s*\|\s*\*\*?\s*([\d.]+)/)?.[1] ?? block.match(/\|\s*秒数\s*\|\s*([\d.]+)/)?.[1] ?? 5);
    const cell = (label) => (block.match(new RegExp(`\\|\\s*${label}[^|]*\\|\\s*([^|\\n]+)`, 'i'))?.[1] ?? '').trim();
    const scene = {
      id: `scene-${String(number).padStart(2, '0')}`,
      order: index,
      number,
      name: cell('シーン\\s*/?\\s*場所') || `Scene ${number}`,
      camera: cell('カメラ'),
      action: cell('芝居\\s*・?\\s*アクション'),
      dialogue: cell('セリフ\\s*/?\\s*SE'),
      notes: cell('画面メモ'),
      transition: { type: (cell('トランジション').split(/[（(]/)[0].trim() || 'cut').toLowerCase(), duration: 0.35 },
      source: { asset: 'assets/clips/main.mp4', in: round3(cursor), out: round3(cursor + duration) },
      duration: round3(duration),
      sourceDuration: round3(duration),
      lengthStrategy: 'auto',
      transform: { x: 0, y: 0, scale: 1, rotation: 0, opacity: 1 },
      crop: { l: 0, r: 0, t: 0, b: 0 },
      video: { enabled: true, stabilized: false, blendMode: 'normal' },
      audio: { enabled: true, detached: false, muted: false, volume: 1, pan: 0, fadeIn: 0, fadeOut: 0 },
      speed: 1,
      prompt: '',
      references: { background: null, props: [], propAction: '' },
      takeId: null,
      approval: 'approved',
    };
    cursor += duration;
    return scene;
  });
};

const timelineDuration = (timeline) => round3((timeline?.scenes ?? []).reduce((sum, scene) => sum + Number(scene.duration || 0), 0));

const migrateLegacyEdits = (scenes, edits) => scenes.map((scene) => {
  const legacy = edits?.clips?.[String(scene.number)];
  if (!legacy) return scene;
  const sourceIn = scene.source.in + Number(legacy.trimIn || 0);
  const sourceOut = scene.source.out - Number(legacy.trimOut || 0);
  const speed = Number(legacy.speed || 1);
  return {
    ...scene,
    source: { ...scene.source, in: round3(sourceIn), out: round3(sourceOut) },
    sourceDuration: round3(sourceOut - sourceIn),
    duration: round3((sourceOut - sourceIn) / speed),
    speed,
    crop: { ...scene.crop, ...(legacy.crop ?? {}) },
    audio: { ...scene.audio, muted: Boolean(legacy.mute) },
  };
});

const createTimeline = async (dir, slug, meta) => {
  const storyboard = await readTextIfExists(path.join(dir, 'storyboard.md'));
  const legacyEdits = await readJsonIfExists(path.join(dir, 'edits.json'));
  const scenes = storyboard?.includes('{{') ? [] : migrateLegacyEdits(parseStoryboardScenes(storyboard ?? ''), legacyEdits);
  return {
    version: 2,
    revision: 1,
    project: slug,
    fps: 24,
    canvas: { width: 1920, height: 1080, aspect: meta?.aspect ?? '16:9', background: '#000000' },
    settings: { magnetic: true, snapping: true, totalLock: false, zoom: 48 },
    scenes,
    markers: [],
    tracks: [
      { id: 'v1', type: 'video', name: 'Primary Storyline', locked: false, hidden: false },
      { id: 'a1', type: 'audio', name: 'Dialogue + Location', locked: false, muted: false, solo: false },
      { id: 'a2', type: 'audio', name: 'Music + SFX', locked: false, muted: false, solo: false },
    ],
    duration: round3(scenes.reduce((sum, scene) => sum + scene.duration, 0)),
    updatedAt: new Date().toISOString(),
  };
};

const ensureTimeline = async (dir, slug, meta) => {
  const timelinePath = path.join(dir, 'timeline.json');
  const current = await readJsonIfExists(timelinePath);
  const createdFromTemplate = current?.scenes?.some((scene) => scene.camera?.includes('サイズ（LS/MS/CU'));
  if (current?.version === 2 && Array.isArray(current.scenes) && current.scenes.length > 0 && !createdFromTemplate) return current;
  const timeline = await createTimeline(dir, slug, meta);
  if (timeline.scenes.length > 0) await writeJson(timelinePath, timeline);
  return timeline;
};

const cinemaConfigFor = async (dir, meta, timeline) => normalizeCinemaConfig(
  (await readJsonIfExists(path.join(dir, 'cinema.json'))) ?? {},
  {
    targetDuration: meta?.duration || timeline?.duration || 30,
    defaultModelAdapter: meta?.engine || 'auto',
  },
);

const validateTimeline = (timeline) => {
  if (!timeline || timeline.version !== 2 || !Array.isArray(timeline.scenes) || timeline.scenes.length > 128) return false;
  return timeline.scenes.every((scene) =>
    typeof scene.id === 'string' && Number.isFinite(scene.duration) && scene.duration >= 0.2 && scene.duration <= 120 &&
    Number.isFinite(scene.source?.in) && Number.isFinite(scene.source?.out) && scene.source.out > scene.source.in &&
    Number.isFinite(scene.transform?.scale ?? 1) && (scene.transform?.scale ?? 1) >= 0.1 && (scene.transform?.scale ?? 1) <= 5,
  );
};

const listFiles = async (dir, exts) => {
  try {
    const entries = await readdir(dir);
    return entries
      .filter((f) => !f.startsWith('.') && exts.includes(path.extname(f).toLowerCase()))
      .sort();
  } catch {
    return [];
  }
};

// フェーズ状態: missing（未着手）/ template（雛形のまま）/ done（記入済み）
const phaseStatus = async (projectDir) => {
  const statuses = await Promise.all(
    PHASES.map(async (ph) => {
      const text = await readTextIfExists(path.join(projectDir, ph.file));
      if (text === null) return { ...ph, status: 'missing' };
      return { ...ph, status: text.includes('{{') ? 'template' : 'done' };
    }),
  );
  return statuses;
};

const projectSummary = async (slug) => {
  const dir = path.join(PROJECTS_DIR, slug);
  const meta = await readJsonIfExists(path.join(dir, 'meta.json'));
  const phases = await phaseStatus(dir);
  const clips = await listFiles(path.join(dir, 'assets', 'clips'), ['.mp4']);
  const finals = await listFiles(path.join(dir, 'out'), ['.mp4']);
  const generation = finals.length > 0 ? 'done' : clips.length > 0 ? 'partial' : 'missing';
  const production = await platform.service.findProductionByLegacySlug(slug);
  return {
    slug,
    productionId: production?.id ?? null,
    meta,
    phases,
    generation,
    running: runningJobs.has(slug) || runningAiEdits.has(slug),
    runningTarget: runningJobs.get(slug)?.target ?? (runningAiEdits.has(slug) ? 'ai-edit' : null),
    runningJobId: runningJobs.get(slug)?.jobId ?? runningAiEdits.get(slug)?.jobId ?? null,
  };
};

const listProjects = async (userId) => {
  try {
    const allowed = new Set((await platform.service.listProductions(platform.service.defaultWorkspaceId, userId))
      .map((production) => production.legacyProjectSlug)
      .filter(Boolean));
    const entries = await readdir(PROJECTS_DIR, { withFileTypes: true });
    const slugs = entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !e.name.startsWith('_') && allowed.has(e.name))
      .map((e) => e.name)
      .sort();
    return Promise.all(slugs.map(projectSummary));
  } catch {
    return [];
  }
};

const projectDetail = async (slug, userId) => {
  const dir = path.join(PROJECTS_DIR, slug);
  const summary = await projectSummary(slug);
  const artifactNames = ['brief', 'story', 'characters', 'storyboard', 'shotlist', 'ledger'];
  const artifactEntries = await Promise.all(
    artifactNames.map(async (name) => [name, await readTextIfExists(path.join(dir, `${name}.md`))]),
  );
  const assets = {
    characters: await listFiles(path.join(dir, 'assets', 'characters'), ['.png', '.jpg', '.jpeg', '.webp']),
    frames: await listFiles(path.join(dir, 'assets', 'frames'), ['.png', '.jpg', '.jpeg', '.webp', '.svg']),
    clips: await listFiles(path.join(dir, 'assets', 'clips'), ['.mp4']),
    backgrounds: await listFiles(path.join(dir, 'assets', 'backgrounds'), UPLOAD_KINDS.background.extensions),
    props: await listFiles(path.join(dir, 'assets', 'props'), UPLOAD_KINDS.prop.extensions),
    videos: await listFiles(path.join(dir, 'assets', 'videos'), UPLOAD_KINDS.video.extensions),
    audio: await listFiles(path.join(dir, 'assets', 'audio'), ['.mp3', '.wav']),
    out: await listFiles(path.join(dir, 'out'), ['.mp4']),
    library: (await readJsonIfExists(path.join(dir, '_ui', 'assets.json'))) ?? [],
  };
  const runLog = await readTextIfExists(path.join(dir, '_ui', 'run.log'));
  const renderLog = await readTextIfExists(path.join(dir, '_ui', 'render.log'));
  const ledger = (await readJsonIfExists(path.join(dir, 'ledger.json'))) ?? [];
  const approvals = (await readJsonIfExists(path.join(dir, 'approvals.json'))) ?? { characters: {} };
  const edits = (await readJsonIfExists(path.join(dir, 'edits.json'))) ?? { clips: {} };
  const timeline = await ensureTimeline(dir, slug, summary.meta);
  const cinemaConfig = await cinemaConfigFor(dir, summary.meta, timeline);
  const production = summary.productionId ? await platform.service.productionGraph(summary.productionId, userId) : null;
  const cinemaLibrary = production ? await platform.service.workspaceLibrary(production.workspace.id, userId) : { cast: [], locations: [] };
  const cinemaPlan = summary.productionId ? await platform.service.cinemaPlan(summary.productionId, userId) : null;
  const cinemaExecutions = summary.productionId ? await platform.service.listCinemaExecutions(summary.productionId, userId) : [];
  const aiRequests = (await readJsonIfExists(path.join(dir, '_ui', 'ai-requests.json'))) ?? [];
  return {
    ...summary,
    artifacts: Object.fromEntries(artifactEntries),
    assets,
    runLog,
    renderLog,
    ledger,
    approvals,
    edits,
    timeline,
    cinema: { config: cinemaConfig, plan: cinemaPlan, library: cinemaLibrary, executions: cinemaExecutions },
    storyboard: {
      mode: storyboardModeOf(summary.meta),
      image: storyboardImageOf(dir),
      imageReady: await storyboardImageReady(dir),
    },
    aiRequests,
    rendering: runningRenders.has(slug),
  };
};

const markdownCell = (value) => String(value ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');

const buildBrief = (p) => {
  const engine = ENGINES[p.engine];
  const cinema = normalizeCinemaConfig({
    mode: p.productionMode,
    targetDuration: p.targetDuration,
    resolution: p.resolution,
    pacing: p.pacing,
    defaultModelAdapter: p.engine,
  }, { targetDuration: engine.duration });
  const cinemaMode = cinema.mode === 'cinema-production';
  const cuts = cinemaMode ? cinema.pacingPlan.recommendedShots : Math.round(engine.duration / 5);
  const requestedCharacters = p.characters ?? [];
  const characterNames = requestedCharacters.length ? requestedCharacters.map((item) => item.name).join('、') : 'ストーリーからAIが提案';
  const characterTable = requestedCharacters.length
    ? `| 名前 | 役割 | 人物像・外見・関係性 |\n|------|------|----------------------|\n${requestedCharacters.map((item) => `| ${markdownCell(item.name)} | ${markdownCell(item.role || '未指定')} | ${markdownCell(item.description || 'ストーリーに合わせて具体化')} |`).join('\n')}`
    : 'キャラクター指定なし。依頼内容とストーリーから必要な登場人物をAIが提案する。';
  return `# 企画ブリーフ — ${p.title}

- **作成日**: ${new Date().toISOString().slice(0, 10)}
- **ステータス**: pending-review（監督モードでユーザー確認待ち）

## 依頼内容（原文）

> ${p.request.replace(/\n/g, '\n> ')}

## 確定事項

| 項目 | 値 | 確定/提案 |
|------|-----|----------|
| エンジン | ${engine.label}（model: \`${engine.model}\`） | 確定 |
${p.engineMode === 'auto' ? `| エンジン選択モード | **おまかせ**（セリフ${p.dialogue ? 'あり → Seedance 2.0' : 'なし → MiniMax H3'} と判定。Phase 1 でストーリー上セリフの有無が変わったら Claude がルールに従い再解決し brief/meta を更新する） | 確定 |\n` : ''}| 生成方式 | ${cinemaMode ? 'Cinema Production（ショット別生成・Phase 6統合）' : 'Single Generation（1回の生成で完成尺を1本）'} | 確定 |
| セリフ | ${p.dialogue ? 'あり（キャラクターが話す）' : 'なし'} | 確定 |
| 尺 | ${cinema.targetDuration} 秒${cinemaMode ? '（制作目標）' : '（エンジンにより固定）'} | 確定 |
| 納品解像度 | ${cinema.resolution === '4k' ? '4K（3840×2160）' : 'Full HD（1920×1080）'}${cinemaMode ? '' : ' ※生成モデルの上限を優先'} | 確定 |
| Montage Pacing | ${cinema.pacingPlan.label} — ${cinema.pacingPlan.description} | 確定 |
| スタイル | ${STYLE_LABELS[p.style] ?? p.style} | 確定 |
| ルック | ${p.look || '（Phase 1 で Claude が具体化）'} | ${p.look ? '確定' : '提案'} |
| 登場キャラクター | ${markdownCell(characterNames)}（${requestedCharacters.length || 'AI提案'}） | ${requestedCharacters.length ? '確定' : '提案'} |
| アスペクト比 | ${p.aspect} | 確定 |
| 絵コンテ形式 | ${STORYBOARD_MODE_LABELS[p.storyboardMode]}（後工程用の構造化カットデータは全形式で保持） | 確定 |
| 想定カット数 | ${cuts} 前後（**各カットの尺配分は AI に一任**） | 提案 |
| 音声 | ${engine.nativeAudio ? `ネイティブ音声（generate_audio: ${p.nativeAudio ? 'true' : 'false'}）` : '⚠ このエンジンはネイティブ音声非対応 → セリフ/BGM は別撮りして Phase 6 で合成'}・ナレーション: ${p.narration ? 'あり' : 'なし'} | 確定 |
| 言語 | ${p.language} | 確定 |
| クレジット上限 | ${p.creditLimit} | 確定 |

## 登場キャラクター設定

${characterTable}

ユーザー指定キャラクターは Phase 1〜5 で名前・役割・人物像を維持し、Phase 2 で全員分の
設計書とキャラクターシートを作成する。追加キャラクターが必要な場合は、役割を明記して提案すること。

## スタイルキーワード（全画像・動画プロンプト末尾に付ける英語キーワード列）

\`\`\`
${STYLE_KEYWORDS[p.style] ?? ''}
\`\`\`

（初期値。Phase 1 で Claude がルックに合わせて磨き込むこと）

## 概算クレジット見積り

Phase 5 実行前に get_cost で実測見積りを取り、ここに記入する。

| 内訳 | 数量 | 概算 |
|------|------|------|
| キャラシート | キャラ数分 | |
| 動画（${engine.model}） | ${cinemaMode ? `${cuts}ショット前後（cinema-planで確定）` : '1 本'} | |
| **合計** | | |
`;
};

const scaffoldProject = async (slug, briefText, meta) => {
  const dir = path.join(PROJECTS_DIR, slug);
  await mkdir(path.join(dir, 'assets', 'characters'), { recursive: true });
  await mkdir(path.join(dir, 'assets', 'frames'), { recursive: true });
  await mkdir(path.join(dir, 'assets', 'clips'), { recursive: true });
  await mkdir(path.join(dir, 'assets', 'backgrounds'), { recursive: true });
  await mkdir(path.join(dir, 'assets', 'props'), { recursive: true });
  await mkdir(path.join(dir, 'assets', 'videos'), { recursive: true });
  await mkdir(path.join(dir, 'assets', 'audio'), { recursive: true });
  await mkdir(path.join(dir, 'out'), { recursive: true });
  await mkdir(path.join(dir, '_codex'), { recursive: true });
  await mkdir(path.join(dir, '_ui'), { recursive: true });
  const templateCopies = ['story', 'characters', 'storyboard', 'shotlist', 'ledger'];
  await Promise.all(
    templateCopies.map((name) =>
      copyFile(path.join(TEMPLATES_DIR, `${name}.md`), path.join(dir, `${name}.md`)),
    ),
  );
  await writeFile(path.join(dir, 'brief.md'), briefText, 'utf-8');
  await writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta, null, 2), 'utf-8');
  await writeJson(path.join(dir, 'approvals.json'), {
    stages: {
      brief: { status: 'pending', feedback: '', updatedAt: new Date().toISOString() },
      story: { status: 'blocked', feedback: '', updatedAt: null },
      characters: { status: 'blocked', feedback: '', updatedAt: null },
      storyboard: { status: 'blocked', feedback: '', updatedAt: null },
    },
    characters: {},
  });
  await writeJson(path.join(dir, 'cinema.json'), normalizeCinemaConfig({
    mode: meta.productionMode,
    targetDuration: meta.targetDuration,
    resolution: meta.resolution,
    pacing: meta.pacing,
    defaultModelAdapter: meta.engine,
  }, { targetDuration: meta.duration }));
};

// ---- タイムライン編集（ffmpeg） ----
const mediaBinary = (name) => {
  const candidates = [name, `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`];
  return candidates.find((candidate) => candidate.includes('/') && existsSync(candidate)) ?? candidates[0];
};
const FFMPEG = mediaBinary('ffmpeg');
const FFPROBE = mediaBinary('ffprobe');

const uploadFileName = (originalName, extension) => {
  const base = path.basename(originalName, path.extname(originalName))
    .normalize('NFKC')
    .replace(/[^\p{L}\p{N}._-]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80) || 'asset';
  return `${base}-${Date.now().toString(36)}${extension}`;
};

const receiveUpload = (req, destination, maxBytes) => new Promise((resolve, reject) => {
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > maxBytes) return reject(new Error(`ファイルが大きすぎます（上限 ${Math.round(maxBytes / 1024 / 1024)}MB）`));
  const output = createWriteStream(destination, { flags: 'wx' });
  let bytes = 0;
  let settled = false;
  const fail = (error) => {
    if (settled) return;
    settled = true;
    req.unpipe(output);
    output.destroy();
    req.resume();
    reject(error);
  };
  req.on('data', (chunk) => {
    bytes += chunk.length;
    if (bytes > maxBytes) fail(new Error(`ファイルが大きすぎます（上限 ${Math.round(maxBytes / 1024 / 1024)}MB）`));
  });
  req.on('aborted', () => fail(new Error('アップロードが中断されました')));
  req.on('error', fail);
  output.on('error', fail);
  output.on('finish', () => {
    if (settled) return;
    settled = true;
    resolve(bytes);
  });
  req.pipe(output);
});

const runFfmpeg = (args, logStream) =>
  new Promise((resolve, reject) => {
    const proc = spawn(FFMPEG, args);
    proc.stderr.on('data', (d) => logStream?.write(d));
    proc.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`ffmpeg exit ${code}`))));
    proc.on('error', reject);
  });

const ffprobeMedia = (src) =>
  new Promise((resolve, reject) => {
    const proc = spawn(FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_type,width,height:format=duration', '-of', 'json', src]);
    const chunks = [];
    proc.stdout.on('data', (d) => chunks.push(d));
    proc.on('close', (code) => {
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString());
        const video = data.streams?.find((stream) => stream.codec_type === 'video');
        if (code === 0 && video) resolve({
          w: Number(video.width),
          h: Number(video.height),
          duration: Number(data.format?.duration) || null,
          hasAudio: data.streams.some((stream) => stream.codec_type === 'audio'),
        });
        else reject(new Error('ffprobe に失敗しました'));
      } catch {
        reject(new Error('ffprobe の結果を解析できません'));
      }
    });
    proc.on('error', reject);
  });

const ffprobeAudio = (src) =>
  new Promise((resolve, reject) => {
    const proc = spawn(FFPROBE, ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', src]);
    const chunks = [];
    proc.stdout.on('data', (chunk) => chunks.push(chunk));
    proc.on('close', (code) => {
      try {
        const data = JSON.parse(Buffer.concat(chunks).toString());
        if (code !== 0 || !data.streams?.some((stream) => stream.codec_type === 'audio')) throw new Error('audio stream not found');
        resolve({ duration: Number(data.format?.duration) || null });
      } catch (error) {
        reject(new Error(`音声ファイルを検証できません: ${error.message}`));
      }
    });
    proc.on('error', reject);
  });

const sourceVideoOf = (dir, relative = 'assets/clips/main.mp4') => {
  if (typeof relative !== 'string') return null;
  const resolved = path.resolve(dir, relative);
  const rootPrefix = `${path.resolve(dir)}${path.sep}`;
  if (!resolved.startsWith(rootPrefix) || !UPLOAD_KINDS.video.extensions.includes(path.extname(resolved).toLowerCase())) return null;
  return existsSync(resolved) ? resolved : null;
};

const AUDIO_EXTENSIONS = new Set(['.mp3', '.wav', '.m4a', '.aac', '.flac']);
const sourceAudioOf = (dir, relative) => {
  if (typeof relative !== 'string' || !relative) return null;
  const resolved = path.resolve(dir, relative);
  const rootPrefix = `${path.resolve(dir)}${path.sep}`;
  if (!resolved.startsWith(rootPrefix) || !AUDIO_EXTENSIONS.has(path.extname(resolved).toLowerCase())) return null;
  return existsSync(resolved) ? resolved : null;
};

// EDL セグメント列を ffmpeg で適用して out/<slug>_edit.mp4 に書き出す（非同期ジョブ）
const startRender = async (slug, segments, canvas = {}) => {
  if (runningRenders.has(slug)) return { ok: false, error: '書き出しが既に実行中です' };
  const dir = path.join(PROJECTS_DIR, slug);
  const targetW = Math.max(320, Math.min(3840, Math.floor(Number(canvas.width || 1920) / 2) * 2));
  const targetH = Math.max(240, Math.min(2160, Math.floor(Number(canvas.height || 1080) / 2) * 2));
  const missing = segments.find((segment) => !sourceVideoOf(dir, segment.asset));
  if (missing) return { ok: false, error: `動画素材が見つかりません: ${missing.asset || 'assets/clips/main.mp4'}` };
  const tmp = path.join(dir, '_ui', 'render-tmp');
  await rm(tmp, { recursive: true, force: true });
  await mkdir(tmp, { recursive: true });
  const log = createWriteStream(path.join(dir, '_ui', 'render.log'));
  log.write(`=== 書き出し開始 ${new Date().toISOString()} / ${segments.length} セグメント ===\n`);
  runningRenders.set(slug, { startedAt: Date.now() });

  (async () => {
    try {
      const files = [];
      const probeCache = new Map();
      for (const [i, s] of segments.entries()) {
        const src = sourceVideoOf(dir, s.asset);
        if (!src) throw new Error(`動画素材が見つかりません: ${s.asset}`);
        if (!probeCache.has(src)) probeCache.set(src, await ffprobeMedia(src));
        const { hasAudio } = probeCache.get(src);
        const vf = [];
        const af = [];
        const c = s.crop ?? { l: 0, r: 0, t: 0, b: 0 };
        if (c.l + c.r + c.t + c.b > 0) {
          vf.push(`crop=iw*${(1 - c.l - c.r).toFixed(4)}:ih*${(1 - c.t - c.b).toFixed(4)}:iw*${c.l.toFixed(4)}:ih*${c.t.toFixed(4)}`);
        }
        const speed = s.speed ?? 1;
        if (speed !== 1) {
          vf.push(`setpts=(PTS-STARTPTS)/${speed}`);
          if (hasAudio) af.push(`atempo=${speed}`);
        }
        const transform = s.transform ?? {};
        const scale = Number(transform.scale ?? 1);
        const rotation = Number(transform.rotation ?? 0);
        const x = Number(transform.x ?? 0);
        const y = Number(transform.y ?? 0);
        const opacity = Number(transform.opacity ?? 1);
        if (scale !== 1) vf.push(`scale=iw*${scale}:ih*${scale}`);
        if (rotation !== 0) vf.push(`rotate=${rotation}*PI/180:ow=rotw(iw):oh=roth(ih):c=black`);
        if (scale !== 1 || rotation !== 0 || x !== 0 || y !== 0) {
          vf.push(
            `pad=max(iw\\,${targetW}):max(ih\\,${targetH}):(ow-iw)/2+${x}*${targetW}/100:(oh-ih)/2+${y}*${targetH}/100:black`,
            `crop=${targetW}:${targetH}:max(0\\,min(iw-${targetW}\\,(iw-${targetW})/2-${x}*${targetW}/100)):max(0\\,min(ih-${targetH}\\,(ih-${targetH})/2-${y}*${targetH}/100))`,
          );
        }
        if (opacity < 1) vf.push(`colorchannelmixer=rr=${opacity}:gg=${opacity}:bb=${opacity}`);
        const transition = s.transition ?? { type: 'cut', duration: 0 };
        const segmentDuration = (s.end - s.start) / speed;
        if (transition.type && transition.type !== 'cut' && Number(transition.duration) > 0) {
          const fade = Math.min(Number(transition.duration), segmentDuration / 2);
          vf.push(`fade=t=in:st=0:d=${fade}`, `fade=t=out:st=${Math.max(0, segmentDuration - fade)}:d=${fade}`);
        }
        const audio = s.audio ?? {};
        const replacementAudio = [audio.asset, ...Object.values(audio.stems ?? {})]
          .map((asset) => sourceAudioOf(dir, asset))
          .filter(Boolean);
        if (hasAudio || replacementAudio.length > 0) {
          af.push(`volume=${audio.muted || s.mute ? 0 : Number(audio.volume ?? 1)}`);
          if (Number(audio.pan ?? 0) !== 0) af.push(`stereotools=balance_in=${Number(audio.pan)}`);
          if (Number(audio.fadeIn ?? 0) > 0) af.push(`afade=t=in:st=0:d=${Number(audio.fadeIn)}`);
          if (Number(audio.fadeOut ?? 0) > 0) {
            const fadeOut = Math.min(Number(audio.fadeOut), segmentDuration);
            af.push(`afade=t=out:st=${Math.max(0, segmentDuration - fadeOut)}:d=${fadeOut}`);
          }
        }
        vf.push(`scale=${targetW}:${targetH}:force_original_aspect_ratio=decrease`, `pad=${targetW}:${targetH}:(ow-iw)/2:(oh-ih)/2:black`, 'setsar=1', 'format=yuv420p');
        const seg = path.join(tmp, `seg-${String(i).padStart(2, '0')}.mp4`);
        const args = ['-y', '-ss', String(s.start), '-to', String(s.end), '-i', src];
        for (const audioSource of replacementAudio) args.push('-i', audioSource);
        if (!hasAudio && replacementAudio.length === 0) args.push('-f', 'lavfi', '-t', String(segmentDuration), '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
        args.push('-vf', vf.join(','));
        let audioMap = hasAudio ? '0:a:0?' : '1:a:0';
        if (replacementAudio.length > 0) {
          const inputs = replacementAudio.map((_, index) => `[${index + 1}:a:0]`).join('');
          const mix = replacementAudio.length > 1
            ? `${inputs}amix=inputs=${replacementAudio.length}:duration=longest:normalize=0${af.length ? `,${af.join(',')}` : ''}`
            : `${inputs}${af.length ? af.join(',') : 'anull'}`;
          args.push('-filter_complex', `${mix}[aout]`);
          audioMap = '[aout]';
        } else if (hasAudio && af.length > 0) args.push('-af', af.join(','));
        args.push('-map', '0:v:0', '-map', audioMap, '-t', String(segmentDuration));
        args.push('-r', '24', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2', seg);
        log.write(`\n--- seg ${i + 1}/${segments.length}: ${JSON.stringify(s)} ---\n`);
        await runFfmpeg(args, log);
        files.push(seg);
      }
      const listPath = path.join(tmp, 'list.txt');
      await writeFile(listPath, files.map((file) => `file '${file}'`).join('\n'), 'utf-8');
      const outPath = path.join(dir, 'out', `${slug}_edit.mp4`);
      await runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', listPath, '-c', 'copy', outPath], log);
      log.write(`\n=== 書き出し完了: out/${slug}_edit.mp4 ===\n`);
    } catch (err) {
      log.write(`\n=== 書き出し失敗: ${err.message} ===\n`);
    } finally {
      log.end();
      await rm(tmp, { recursive: true, force: true }).catch(() => {});
      runningRenders.delete(slug);
    }
  })();
  return { ok: true };
};

const isValidSegments = (segments) =>
  Array.isArray(segments) &&
  segments.length > 0 &&
  segments.length <= 32 &&
  segments.every(
    (s) =>
      Number.isFinite(s.start) && Number.isFinite(s.end) && s.end > s.start &&
      (s.asset === undefined || typeof s.asset === 'string') &&
      (s.speed === undefined || (s.speed >= 0.5 && s.speed <= 2)) &&
      (s.crop === undefined || ['l', 'r', 't', 'b'].every((k) => (s.crop[k] ?? 0) >= 0 && (s.crop[k] ?? 0) <= 0.45)),
  );

const WORKFLOW_STAGES = ['brief', 'story', 'characters', 'storyboard'];
const STAGE_FILES = { brief: 'brief.md', story: 'story.md', characters: 'characters.md', storyboard: 'storyboard.md' };

const workflowPrompt = (slug, target = 'story', feedback = '', executionId = '') => {
  const revision = feedback ? `\nユーザーの差し戻し内容: ${feedback}\nこの内容を必ず反映してください。` : '';
  const prompts = {
    brief: `Phase 0（企画）のみを実行し、brief.md と必要なら meta.json を更新してください。動画生成や後続フェーズには進まないでください。`,
    story: `承認済み brief.md を読み、Phase 1（ストーリー）のみを実行して story.md を完成させてください。キャラクター制作には進まないでください。`,
    characters: `承認済み brief.md、story.md、meta.json を読み、Phase 2（キャラクター設計・シート生成）のみを実行してください。meta.json の characters に指定がある場合は全員を名前・役割・人物像どおりに設計し、1人ずつシートを生成してください。approvals.json の各キャラクターを個別に pending にし、全員の承認前は絵コンテに進まないでください。`,
    storyboard: `承認済み brief.md、story.md、characters.md、cinema.json とキャラクター承認を読み、Phase 3（絵コンテ）のみを実行してください。cinema-production では targetDuration と pacingPlan を厳守してください。meta.json の storyboardMode（text / image / both）を厳守し、Codex CLI に設計を委譲してください。image または both では、全シーンを1枚にまとめた実際の画付き絵コンテ画像 assets/frames/storyboard-sheet.svg（または同名の png/webp/jpg）もCodexに作成させてください。storyboard.md は後工程用の構造化カットデータとして全モードで作成します。approvals.json の storyboard を pending にし、ショットプロンプトや動画生成には進まないでください。`,
    video: `耐久実行 ${executionId || '（最新）'} の生成workerとして動作してください。HIGSGEN APIの基点は http://localhost:${PORT} です。HIGSGEN_SERVICE_TOKEN が設定されている場合は全API呼び出しに Authorization: Bearer $HIGSGEN_SERVICE_TOKEN を付けてください。まず GET /api/platform/cinema-executions/${executionId || '<execution-id>'} でタスクを読み、awaiting-quoteの全生成タスクを各payloadの creditGuard に従ってHiggsfield MCPの get_cost:true / use_unlim:false で実測し、POST /quotesへ記録してください。上限超過でneeds-approvalになったら生成せず終了してください。queuedになったタスクだけをPOST /api/platform/execution-tasks/claimで1件ずつclaimし、payloadのmodel・duration・prompt・Cast・Location参照を使って生成してください。結果をoutputDirectoryへダウンロードして実在確認し、成功・失敗ともledger.mdへ記録した後、PATCH /api/platform/execution-tasks/:idへ jobId と ledgerRecorded:true（成功時はlocalPathとcreditsも）を返してください。render-finalはローカルPhase 6 workerが処理するためclaimしないでください。`,
    auto: `既存成果物と approvals.json を読み、次に必要なフェーズを1つだけ実行してユーザー承認待ちで停止してください。`,
  };
  return `/higsgen projects/${slug} を続行してください。${prompts[target] ?? prompts.auto}${revision}`;
};

const runPrompt = (slug) => workflowPrompt(slug, 'auto');

const updateWorkflowStage = async (dir, stage, status, feedback = '') => {
  if (!WORKFLOW_STAGES.includes(stage)) return;
  const approvalsPath = path.join(dir, 'approvals.json');
  const approvals = (await readJsonIfExists(approvalsPath)) ?? { characters: {} };
  approvals.stages ??= {};
  approvals.stages[stage] = { ...(approvals.stages[stage] ?? {}), status, feedback, updatedAt: new Date().toISOString() };
  if (status === 'pending' && stage === 'characters') {
    approvals.characters = Object.fromEntries(Object.entries(approvals.characters ?? {}).map(([name, character]) => [name, { ...character, status: 'pending', feedback: '' }]));
  }
  if (status === 'pending' && stage === 'storyboard') {
    approvals.storyboard = { ...(approvals.storyboard ?? {}), status: 'pending', feedback: '', updatedAt: new Date().toISOString() };
  }
  await writeJson(approvalsPath, approvals);
};

const workflowStageReady = async (dir, stage) => {
  const text = await readTextIfExists(path.join(dir, STAGE_FILES[stage]));
  if (!text || text.includes('{{')) return false;
  if (stage === 'characters') {
    const approvals = await readJsonIfExists(path.join(dir, 'approvals.json'));
    const characters = Object.values(approvals?.characters ?? {});
    const projectPrefix = `${path.resolve(dir)}${path.sep}`;
    return characters.length > 0 && characters.every((character) => {
      const image = character.image ? path.resolve(dir, character.image) : '';
      return image.startsWith(projectPrefix) && existsSync(image);
    });
  }
  if (stage === 'storyboard') {
    const meta = await readJsonIfExists(path.join(dir, 'meta.json'));
    const cinema = normalizeCinemaConfig((await readJsonIfExists(path.join(dir, 'cinema.json'))) ?? {}, { targetDuration: meta?.duration ?? 30 });
    const duration = parseStoryboardScenes(text).reduce((sum, scene) => sum + scene.duration, 0);
    const expectedDuration = cinema.mode === 'cinema-production' ? cinema.targetDuration : Number(meta?.duration ?? duration);
    const durationReady = duration > 0 && Math.abs(duration - expectedDuration) < 0.01;
    const imageReady = storyboardModeOf(meta) === 'text' || await storyboardImageReady(dir);
    return durationReady && imageReady;
  }
  return true;
};

const aiRequestsPath = (slug) => path.join(PROJECTS_DIR, slug, '_ui', 'ai-requests.json');
const readAiRequests = async (slug) => (await readJsonIfExists(aiRequestsPath(slug))) ?? [];
const writeAiRequests = async (slug, requests) => {
  await mkdir(path.dirname(aiRequestsPath(slug)), { recursive: true });
  await writeJson(aiRequestsPath(slug), requests.slice(0, 200));
};

const aiEditApprovalsReady = (approvals) => {
  if (approvals?.stages) return WORKFLOW_STAGES.every((stage) => approvals.stages[stage]?.status === 'approved');
  const characters = Object.values(approvals?.characters ?? {});
  return characters.length > 0 && characters.every((character) => character.status === 'approved') && approvals?.storyboard?.status === 'approved';
};

const aiEditFile = async (slug, candidate, label) => {
  const raw = String(candidate ?? '').trim();
  if (!raw) {
    const error = new Error(`${label}が必要です`);
    error.statusCode = 422;
    throw error;
  }
  const projectDir = path.resolve(PROJECTS_DIR, slug);
  const resolved = path.resolve(path.isAbsolute(raw) ? raw : raw.startsWith('projects/') ? path.join(ROOT, raw) : path.join(projectDir, raw));
  if (resolved !== projectDir && !resolved.startsWith(`${projectDir}${path.sep}`)) {
    const error = new Error(`${label}は対象プロジェクト内のファイルに限定されます`);
    error.statusCode = 422;
    throw error;
  }
  const info = await stat(resolved).catch(() => null);
  if (!info?.isFile() || info.size === 0) {
    const error = new Error(`${label}が実在しないか空です`);
    error.statusCode = 422;
    throw error;
  }
  return {
    absolute: resolved,
    workspacePath: path.relative(ROOT, resolved).split(path.sep).join('/'),
    projectPath: path.relative(projectDir, resolved).split(path.sep).join('/'),
  };
};

const validateAiEditCompletion = async (slug, request, result) => {
  validateAiEditResultShape(request, result);
  if (request.requiresLiveQuote) {
    const quote = normalizeLiveQuote(request.quote);
    if (!aiEditQuoteAuthorized(request, quote)) {
      const error = new Error('クレジット上限超過の明示承認が必要です');
      error.statusCode = 409;
      throw error;
    }
  }
  const normalized = structuredClone(result);
  if (['video', 'audio'].includes(request.resultKind)) {
    const file = await aiEditFile(slug, result.localPath, request.resultKind === 'video' ? '生成動画' : '生成音声');
    if (request.resultKind === 'audio') await ffprobeAudio(file.absolute);
    normalized.localPath = file.workspacePath;
    normalized.projectPath = file.projectPath;
  } else if (request.resultKind === 'report') {
    const file = await aiEditFile(slug, result.reportPath, '連続性レポート');
    normalized.reportPath = file.workspacePath;
    normalized.projectPath = file.projectPath;
  } else if (request.resultKind === 'stems') {
    normalized.outputs = {};
    for (const [name, output] of Object.entries(result.outputs ?? {})) {
      if (!output) continue;
      const file = await aiEditFile(slug, output, `${name}ステム`);
      await ffprobeAudio(file.absolute);
      normalized.outputs[name] = file.workspacePath;
    }
  }
  return normalized;
};

const applyAiEditResult = async (slug, request) => {
  if (!request.sceneId || request.resultKind === 'report') return;
  const timelinePath = path.join(PROJECTS_DIR, slug, 'timeline.json');
  const timeline = await readJsonIfExists(timelinePath);
  const scene = timeline?.scenes?.find((item) => item.id === request.sceneId);
  if (!scene) {
    const error = new Error(`タイムラインにシーン ${request.sceneId} がありません`);
    error.statusCode = 409;
    throw error;
  }
  if (request.resultKind === 'video') {
    const source = await aiEditFile(slug, request.result.localPath, '生成動画');
    const probe = await ffprobeMedia(source.absolute);
    const mediaDuration = Math.max(0.2, Number(probe.duration || request.targetDuration || scene.duration));
    const duration = round3(Math.min(mediaDuration, Number(request.targetDuration || mediaDuration)));
    scene.source = { asset: source.projectPath, in: 0, out: duration };
    scene.sourceDuration = duration;
    scene.duration = duration;
    scene.lengthStrategy = 'auto';
    scene.takeId = request.result.jobId ?? scene.takeId;
  } else if (request.resultKind === 'audio') {
    const source = await aiEditFile(slug, request.result.localPath, '生成音声');
    scene.audio = { ...scene.audio, enabled: true, detached: true, muted: false, asset: source.projectPath, stems: {} };
    if (request.result.dialogue) scene.dialogue = String(request.result.dialogue);
  } else if (request.resultKind === 'stems') {
    scene.audio = {
      ...scene.audio,
      detached: true,
      asset: null,
      stems: Object.fromEntries(Object.entries(request.result.outputs ?? {}).map(([name, output]) => [name, path.relative(path.join(PROJECTS_DIR, slug), path.join(ROOT, output)).split(path.sep).join('/')])),
    };
  }
  scene.aiEditHistory ??= [];
  scene.aiEditHistory.push({ requestId: request.id, type: request.type, completedAt: request.updatedAt });
  timeline.updatedAt = new Date().toISOString();
  await writeJson(timelinePath, timeline);
};

const syncAiEditJob = async (request, status, patch = {}, actorUserId = platform.service.localUserId) => {
  if (!request.platformJobId) return;
  const durableStatus = { queued: 'queued', running: 'running', 'needs-approval': 'needs-approval', completed: 'succeeded', cancelled: 'cancelled', failed: 'failed' }[status];
  await platform.service.updateJob(request.platformJobId, {
    status: durableStatus,
    progress: status === 'completed' ? 1 : status === 'running' ? 0.1 : 0,
    result: status === 'completed' ? request.result : patch.result,
    error: patch.error ?? (status === 'running' ? '' : undefined),
    attempts: request.attempts,
    startedAt: status === 'running' ? request.startedAt : undefined,
    finishedAt: ['completed', 'cancelled', 'failed'].includes(status) ? request.updatedAt : undefined,
  }, actorUserId);
};

const startNextAiEditWorker = async (slug) => {
  if (runningJobs.has(slug) || runningAiEdits.has(slug)) return { ok: false, deferred: true };
  const requests = await readAiRequests(slug);
  const next = [...requests].reverse().find((request) => ['queued', 'pending'].includes(request.status));
  return next ? startAiEditWorker(slug, next.id) : { ok: false, empty: true };
};

const startAiEditWorker = async (slug, requestId) => {
  if (runningJobs.has(slug) || runningAiEdits.has(slug)) return { ok: false, deferred: true };
  const requests = await readAiRequests(slug);
  const index = requests.findIndex((request) => request.id === requestId);
  if (index < 0) return { ok: false, error: 'not-found' };
  const request = requests[index];
  if (!['queued', 'pending'].includes(request.status)) return { ok: false, error: `not-queued:${request.status}` };
  assertAiEditTransition(request.status, 'running');
  request.status = 'running';
  request.attempts = Number(request.attempts ?? 0) + 1;
  request.startedAt = new Date().toISOString();
  request.updatedAt = request.startedAt;
  request.error = null;
  request.logPath = `_ui/ai-edit-${request.id}.log`;
  requests[index] = request;
  await writeAiRequests(slug, requests);
  await syncAiEditJob(request, 'running');
  const logPath = path.join(PROJECTS_DIR, slug, request.logPath);
  await writeFile(logPath, `=== P3 AI edit ${request.startedAt} / ${request.type} ===\n`, 'utf-8');
  const proc = spawn(process.env.HIGSGEN_CLAUDE_BIN || 'claude', ['-p', buildAiEditWorkerPrompt({ slug, request, port: PORT }), '--permission-mode', 'acceptEdits'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const append = (chunk) => writeFile(logPath, chunk, { flag: 'a' }).catch(() => {});
  proc.stdout.on('data', append);
  proc.stderr.on('data', append);
  let finished = false;
  const finish = async (code, launchError = null) => {
    if (finished) return;
    finished = true;
    append(`\n=== 終了 (${launchError ? launchError.message : `exit ${code}`}) ===\n`);
    try {
      const current = await readAiRequests(slug);
      const currentIndex = current.findIndex((item) => item.id === request.id);
      if (currentIndex >= 0 && current[currentIndex].status === 'running') {
        current[currentIndex] = {
          ...current[currentIndex],
          status: 'failed',
          error: launchError?.message ?? `AI編集workerが完了結果を返さず終了しました (exit ${code})`,
          updatedAt: new Date().toISOString(),
        };
        await writeAiRequests(slug, current);
        await syncAiEditJob(current[currentIndex], 'failed', { error: current[currentIndex].error });
      }
    } catch (error) {
      append(`\n=== 状態同期失敗: ${error.message} ===\n`);
    } finally {
      runningAiEdits.delete(slug);
      setTimeout(() => startNextAiEditWorker(slug).catch((error) => console.error(`AI edit queue failed: ${error.message}`)), 0);
    }
  };
  proc.on('close', (code) => finish(code));
  proc.on('error', (error) => finish(null, error));
  runningAiEdits.set(slug, { proc, requestId: request.id, jobId: request.platformJobId, startedAt: Date.now() });
  return { ok: true, jobId: request.platformJobId, requestId: request.id };
};

const startHeadlessRun = async (slug, target = 'auto', feedback = '', executionId = '') => {
  if (runningJobs.has(slug) || runningAiEdits.has(slug)) return { ok: false, error: 'already-running' };
  if (![...WORKFLOW_STAGES, 'video', 'auto'].includes(target)) return { ok: false, error: 'unknown-target' };
  const dir = path.join(PROJECTS_DIR, slug);
  let production = await platform.service.findProductionByLegacySlug(slug);
  if (!production) {
    const imported = await platform.importLegacyProject(slug);
    production = await platform.service.findProductionByLegacySlug(imported.slug);
  }
  const durableJob = await platform.service.createJob({
    productionId: production?.id,
    type: 'pipeline',
    target,
    status: 'queued',
    payload: { slug, feedback, executionId: executionId || null },
  });
  if (WORKFLOW_STAGES.includes(target)) await updateWorkflowStage(dir, target, 'running', feedback);
  const logPath = path.join(dir, '_ui', 'run.log');
  await mkdir(path.dirname(logPath), { recursive: true });
  const header = `=== HIGSGEN headless run ${new Date().toISOString()} / ${target} ===\n`;
  await writeFile(logPath, header, 'utf-8');
  const proc = spawn(process.env.HIGSGEN_CLAUDE_BIN || 'claude', ['-p', workflowPrompt(slug, target, feedback, executionId), '--permission-mode', 'acceptEdits'], {
    cwd: ROOT,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await platform.service.updateJob(durableJob.id, {
    status: 'running',
    attempts: 1,
    startedAt: new Date().toISOString(),
  });
  const append = (chunk) => writeFile(logPath, chunk, { flag: 'a' }).catch(() => {});
  proc.stdout.on('data', append);
  proc.stderr.on('data', append);
  let finished = false;
  proc.on('close', async (code) => {
    if (finished) return;
    finished = true;
    append(`\n=== 終了 (exit ${code}) ===\n`);
    try {
      if (WORKFLOW_STAGES.includes(target)) {
        const ready = code === 0 && await workflowStageReady(dir, target);
        if (ready && target === 'storyboard') await rm(path.join(dir, 'timeline.json'), { force: true });
        await updateWorkflowStage(dir, target, ready ? 'pending' : 'failed', feedback);
        await platform.importLegacyProject(slug);
        await platform.service.updateJob(durableJob.id, {
          status: ready ? 'succeeded' : 'failed',
          progress: ready ? 1 : 0,
          result: ready ? { target, approvalStatus: 'pending' } : null,
          error: ready ? null : `Phase ${target} did not produce a valid artifact (exit ${code})`,
          finishedAt: new Date().toISOString(),
        });
      } else {
        await platform.importLegacyProject(slug);
        let execution = executionId ? await platform.service.getCinemaExecution(executionId, platform.service.localUserId) : null;
        const incomplete = execution && ['quoting', 'queued', 'generating'].includes(execution.status);
        if (execution && (code !== 0 || incomplete)) {
          execution = await platform.service.failCinemaExecution(
            executionId,
            code === 0 ? 'Claude generation worker exited before all tasks completed' : `Claude generation worker exited with ${code}`,
            platform.service.localUserId,
          );
        }
        const jobStatus = execution?.status === 'needs-approval' ? 'needs-approval'
          : code === 0 && (!execution || ['rendering', 'succeeded'].includes(execution.status)) ? 'succeeded' : 'failed';
        await platform.service.updateJob(durableJob.id, {
          status: jobStatus,
          progress: jobStatus === 'succeeded' ? 1 : 0,
          result: jobStatus === 'succeeded' ? { target, executionId } : null,
          error: jobStatus === 'failed' ? `Claude CLI exited with ${code}` : null,
          finishedAt: new Date().toISOString(),
        });
      }
    } catch (error) {
      append(`\n=== ジョブ状態の同期失敗: ${error.message} ===\n`);
      await platform.service.updateJob(durableJob.id, {
        status: 'failed',
        error: `Control-plane sync failed: ${error.message}`,
        finishedAt: new Date().toISOString(),
      }).catch(() => {});
    } finally {
      runningJobs.delete(slug);
      setTimeout(() => startNextAiEditWorker(slug).catch((error) => console.error(`AI edit queue failed: ${error.message}`)), 0);
    }
  });
  proc.on('error', async (err) => {
    if (finished) return;
    finished = true;
    append(`\n=== 起動失敗: ${err.message}（claude CLI が見つからないか実行不可）===\n`);
    try {
      if (WORKFLOW_STAGES.includes(target)) await updateWorkflowStage(dir, target, 'failed', feedback);
      if (target === 'video' && executionId) {
        await platform.service.failCinemaExecution(executionId, `Claude generation worker failed to start: ${err.message}`, platform.service.localUserId);
      }
      await platform.service.updateJob(durableJob.id, {
        status: 'failed',
        error: err.message,
        finishedAt: new Date().toISOString(),
      });
    } catch (syncError) {
      append(`\n=== ジョブ状態の同期失敗: ${syncError.message} ===\n`);
    } finally {
      runningJobs.delete(slug);
      setTimeout(() => startNextAiEditWorker(slug).catch((error) => console.error(`AI edit queue failed: ${error.message}`)), 0);
    }
  });
  runningJobs.set(slug, { proc, target, jobId: durableJob.id, startedAt: Date.now() });
  return { ok: true, jobId: durableJob.id };
};

const serveFile = async (res, filePath, rangeHeader) => {
  try {
    const st = await stat(filePath);
    if (!st.isFile()) throw new Error('not a file');
    const contentType = MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
    // 動画・音声のシークに必要な HTTP Range 対応
    const range = rangeHeader?.match(/^bytes=(\d*)-(\d*)$/);
    if (range && (range[1] !== '' || range[2] !== '')) {
      const start = range[1] === '' ? Math.max(0, st.size - Number(range[2])) : Number(range[1]);
      const end = range[1] !== '' && range[2] !== '' ? Math.min(Number(range[2]), st.size - 1) : st.size - 1;
      if (start > end || start >= st.size) {
        res.writeHead(416, { 'Content-Range': `bytes */${st.size}` });
        return res.end();
      }
      res.writeHead(206, {
        ...SECURITY_HEADERS,
        'Content-Type': contentType,
        'Content-Length': end - start + 1,
        'Content-Range': `bytes ${start}-${end}/${st.size}`,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
      });
      return createReadStream(filePath, { start, end }).pipe(res);
    }
    res.writeHead(200, {
      ...SECURITY_HEADERS,
      'Content-Type': contentType,
      'Content-Length': st.size,
      'Accept-Ranges': 'bytes',
      'Cache-Control': 'no-store',
    });
    createReadStream(filePath).pipe(res);
  } catch {
    res.writeHead(404);
    res.end('not found');
  }
};

const handleApi = async (req, res, url, userId) => {
  const parts = url.pathname.split('/').filter(Boolean); // ['api', ...]

  if (req.method === 'GET' && url.pathname === '/api/health') {
    return json(res, 200, { ok: true, apiVersion: API_VERSION });
  }
  if (req.method === 'GET' && url.pathname === '/api/engines') {
    return json(res, 200, { engines: ENGINES, styles: STYLE_LABELS, cinema: cinemaCapabilities() });
  }
  if (req.method === 'GET' && url.pathname === '/api/balance') {
    // Claude が生成のたびに state/balance.json を更新する（UI サーバーは表示のみ）
    const balance = await readJsonIfExists(BALANCE_FILE);
    return json(res, 200, balance ?? { credits: null, updatedAt: null });
  }
  if (req.method === 'GET' && url.pathname === '/api/projects') {
    return json(res, 200, { projects: await listProjects(userId) });
  }
  if (req.method === 'POST' && url.pathname === '/api/projects') {
    const state = await platform.store.read();
    platform.service.authorize(state, userId, platform.service.defaultOrganizationId, 'production.create');
    const body = await readBody(req);
    const required = ['title', 'request', 'style', 'engine', 'aspect'];
    const missing = required.filter((k) => !body[k]);
    if (missing.length > 0) return json(res, 422, { error: `必須項目が不足: ${missing.join(', ')}` });
    if (!ENGINES[body.engine]) return json(res, 422, { error: `不明なエンジン: ${body.engine}` });
    const slug = body.slug && isValidSlug(body.slug) ? body.slug : `prj-${Date.now().toString(36)}`;
    if (existsSync(path.join(PROJECTS_DIR, slug))) {
      return json(res, 409, { error: `プロジェクト ${slug} は既に存在します` });
    }
    // おまかせモード: セリフあり → Seedance 2.0（ネイティブ音声）/ なし → MiniMax H3（2K）
    const dialogue = body.dialogue === true;
    const engineMode = body.engine === 'auto' ? 'auto' : 'manual';
    const resolvedEngine = body.engine === 'auto' ? resolveAutoEngine(dialogue) : String(body.engine);
    let characters;
    try {
      characters = normalizeRequestedCharacters(body.characters);
    } catch (error) {
      return json(res, 422, { error: error.message });
    }
    const params = {
      title: String(body.title),
      request: String(body.request),
      style: String(body.style),
      look: String(body.look ?? ''),
      engine: resolvedEngine,
      engineMode,
      dialogue,
      aspect: String(body.aspect),
      storyboardMode: STORYBOARD_MODES.has(body.storyboardMode) ? String(body.storyboardMode) : 'both',
      nativeAudio: body.nativeAudio !== false,
      narration: body.narration === true,
      language: String(body.language ?? '日本語'),
      creditLimit: Number(body.creditLimit ?? 100),
      characters,
    };
    const requestedCinema = normalizeCinemaConfig({
      mode: body.productionMode,
      targetDuration: body.cinemaDuration,
      resolution: body.resolution,
      pacing: body.pacing,
      defaultModelAdapter: resolvedEngine,
    }, { targetDuration: ENGINES[params.engine].duration });
    params.productionMode = requestedCinema.mode;
    params.targetDuration = requestedCinema.mode === 'cinema-production' ? requestedCinema.targetDuration : ENGINES[params.engine].duration;
    params.resolution = requestedCinema.resolution;
    params.pacing = requestedCinema.pacing;
    const meta = { ...params, slug, createdAt: new Date().toISOString(), model: ENGINES[params.engine].model, duration: ENGINES[params.engine].duration };
    await scaffoldProject(slug, buildBrief(params), meta);
    const imported = await platform.importLegacyProject(slug);
    return json(res, 201, { slug, productionId: imported.productionId, runPrompt: runPrompt(slug) });
  }

  if (parts[0] === 'api' && parts[1] === 'projects' && parts[2]) {
    const slug = parts[2];
    if (!isValidSlug(slug) || !existsSync(path.join(PROJECTS_DIR, slug))) {
      return json(res, 404, { error: 'プロジェクトが見つかりません' });
    }
    const production = await platform.service.findProductionByLegacySlug(slug);
    if (!production) return json(res, 409, { error: 'Production Graphへの移行が必要です' });
    const state = await platform.store.read();
    const organizationId = platform.service.organizationForProduction(state, production.id);
    const action = parts[3] ?? '';
    const permission = req.method === 'GET' ? 'production.view'
      : action === 'approvals' ? 'approval.review'
        : ['assets', 'cinema-library'].includes(action) ? 'asset.write'
          : action === 'ai-requests' && parts[5] === 'authorize' ? 'production.manage'
            : action === 'ai-requests' && (parts[5] === 'cancel' || req.method === 'PATCH') ? 'job.manage'
              : ['run', 'cinema-executions', 'ai-requests'].includes(action) ? 'job.create'
            : 'graph.write';
    platform.service.authorize(state, userId, organizationId, permission);
    if (req.method === 'GET' && parts.length === 3) {
      return json(res, 200, { project: await projectDetail(slug, userId), runPrompt: runPrompt(slug) });
    }
    if (req.method === 'POST' && parts[3] === 'run') {
      const body = await readBody(req);
      const target = String(body.target ?? 'auto');
      const feedback = String(body.feedback ?? '');
      if (target === 'video') return json(res, 409, { error: '動画生成は承認・実測見積り付きの生成実行コンソールから開始してください' });
      const approvals = (await readJsonIfExists(path.join(PROJECTS_DIR, slug, 'approvals.json'))) ?? { characters: {} };
      const requiredPrior = { story: 'brief', characters: 'story', storyboard: 'characters', video: 'storyboard' }[target];
      if (approvals.stages && requiredPrior && approvals.stages[requiredPrior]?.status !== 'approved') {
        return json(res, 409, { error: `${requiredPrior} のユーザー承認が必要です` });
      }
      const legacyVideoApproved = !approvals.stages && Object.keys(approvals.characters ?? {}).length > 0 &&
        Object.values(approvals.characters).every((character) => character.status === 'approved') && approvals.storyboard?.status === 'approved';
      if (target === 'video' && !(legacyVideoApproved || WORKFLOW_STAGES.every((stage) => approvals.stages?.[stage]?.status === 'approved'))) {
        return json(res, 409, { error: '企画・ストーリー・キャラクター・絵コンテの全承認が必要です' });
      }
      const result = await startHeadlessRun(slug, target, feedback);
      return json(res, result.ok ? 202 : 409, result);
    }
    if (req.method === 'POST' && parts[3] === 'assets') {
      const kind = String(url.searchParams.get('kind') ?? '');
      const config = UPLOAD_KINDS[kind];
      if (!config) return json(res, 422, { error: 'kind は background / prop / video のいずれかです' });
      let originalName;
      try {
        originalName = decodeURIComponent(String(req.headers['x-file-name'] ?? ''));
      } catch {
        return json(res, 422, { error: 'ファイル名を読み取れません' });
      }
      const extension = path.extname(originalName).toLowerCase();
      if (!originalName || !config.extensions.includes(extension)) {
        return json(res, 415, { error: `未対応のファイル形式です: ${extension || '拡張子なし'}` });
      }
      const assetDir = path.join(PROJECTS_DIR, slug, 'assets', config.dir);
      await mkdir(assetDir, { recursive: true });
      const file = uploadFileName(originalName, extension);
      const destination = path.join(assetDir, file);
      try {
        const size = await receiveUpload(req, destination, config.maxBytes);
        const relative = `assets/${config.dir}/${file}`;
        let media = {};
        if (kind === 'video') {
          const probe = await ffprobeMedia(destination);
          media = { duration: probe.duration, width: probe.w, height: probe.h, hasAudio: probe.hasAudio };
        }
        const manifestPath = path.join(PROJECTS_DIR, slug, '_ui', 'assets.json');
        const library = (await readJsonIfExists(manifestPath)) ?? [];
        const asset = {
          id: randomUUID(),
          kind,
          name: originalName,
          file,
          path: relative,
          mime: MIME[extension] ?? 'application/octet-stream',
          size,
          ...media,
          uploadedAt: new Date().toISOString(),
        };
        library.unshift(asset);
        await writeJson(manifestPath, library.slice(0, 500));
        await platform.importLegacyProject(slug);
        return json(res, 201, { ok: true, asset });
      } catch (error) {
        await rm(destination, { force: true }).catch(() => {});
        return json(res, 422, { error: `アップロードに失敗しました: ${error.message}` });
      }
    }
    // v2 非破壊タイムライン。全体を revision 付きで保存し、Undo/Redo はクライアント側スナップショットで扱う。
    if (req.method === 'POST' && parts[3] === 'timeline') {
      const body = await readBody(req);
      const incoming = body.timeline ?? body;
      if (!validateTimeline(incoming)) {
        return json(res, 422, { error: 'timeline が不正です（version=2、scene/source/duration/transform を確認してください）' });
      }
      const timelinePath = path.join(PROJECTS_DIR, slug, 'timeline.json');
      const previous = await readJsonIfExists(timelinePath);
      const timeline = {
        ...incoming,
        project: slug,
        revision: Number(previous?.revision ?? 0) + 1,
        duration: timelineDuration(incoming),
        updatedAt: new Date().toISOString(),
      };
      await writeJson(timelinePath, timeline);
      await platform.importLegacyProject(slug);
      return json(res, 200, { ok: true, timeline });
    }
    if (req.method === 'POST' && parts[3] === 'cinema') {
      const body = await readBody(req);
      const dir = path.join(PROJECTS_DIR, slug);
      const meta = (await readJsonIfExists(path.join(dir, 'meta.json'))) ?? {};
      const timeline = await ensureTimeline(dir, slug, meta);
      const config = normalizeCinemaConfig(body.config ?? body, {
        targetDuration: timeline.duration || meta.duration || 30,
        defaultModelAdapter: meta.engine || 'auto',
      });
      const sceneInputs = body.scenes && typeof body.scenes === 'object' ? body.scenes : {};
      const updatedTimeline = {
        ...timeline,
        revision: Number(timeline.revision ?? 0) + 1,
        scenes: timeline.scenes.map((scene) => ({
          ...scene,
          cinema: normalizeSceneCinema(sceneInputs[scene.id] ?? scene.cinema ?? {}, config),
        })),
        updatedAt: new Date().toISOString(),
      };
      await writeJson(path.join(dir, 'cinema.json'), config);
      await writeJson(path.join(dir, 'timeline.json'), updatedTimeline);
      await platform.importLegacyProject(slug);
      const production = await platform.service.findProductionByLegacySlug(slug);
      const plan = await platform.service.cinemaPlan(production.id, userId);
      await writeJson(path.join(dir, 'cinema-plan.json'), plan);
      const graph = await platform.service.productionGraph(production.id, userId);
      const library = await platform.service.workspaceLibrary(graph.workspace.id, userId);
      const executions = await platform.service.listCinemaExecutions(production.id, userId);
      return json(res, 200, { ok: true, timeline: updatedTimeline, cinema: { config, plan, library, executions } });
    }
    if (req.method === 'POST' && parts[3] === 'cinema-library') {
      const body = await readBody(req);
      const production = await platform.service.findProductionByLegacySlug(slug);
      if (!production) return json(res, 409, { error: 'Production Graphへの移行が必要です' });
      const graph = await platform.service.productionGraph(production.id, userId);
      const item = await platform.service.createSharedElement(String(body.kind ?? ''), graph.workspace.id, body, userId);
      const library = await platform.service.workspaceLibrary(graph.workspace.id, userId);
      return json(res, 201, { ok: true, item, library });
    }
    if (req.method === 'POST' && parts[3] === 'cinema-executions' && parts.length === 4) {
      try {
        const body = await readBody(req);
        if (runningJobs.has(slug) || runningAiEdits.has(slug)) return json(res, 409, { error: 'このプロジェクトではAI workerが既に実行中です' });
        await platform.importLegacyProject(slug);
        const production = await platform.service.findProductionByLegacySlug(slug);
        if (!production) return json(res, 409, { error: 'Production Graphへの移行が必要です' });
        const execution = await platform.service.createCinemaExecution(production.id, body, userId);
        const worker = await startHeadlessRun(slug, 'video', '', execution.id);
        return json(res, 201, { ok: true, execution, worker });
      } catch (error) {
        return json(res, Number(error.statusCode ?? 500), { error: error.message });
      }
    }
    if (req.method === 'POST' && parts[3] === 'cinema-executions' && parts[4] && parts[5] === 'authorize') {
      try {
        const body = await readBody(req);
        if (runningJobs.has(slug) || runningAiEdits.has(slug)) return json(res, 409, { error: 'AI workerの終了を待ってから超過承認を再実行してください' });
        const execution = await platform.service.authorizeCinemaExecution(parts[4], body, userId);
        const worker = await startHeadlessRun(slug, 'video', '', execution.id);
        return json(res, 200, { ok: true, execution, worker });
      } catch (error) {
        return json(res, Number(error.statusCode ?? 500), { error: error.message });
      }
    }
    if (req.method === 'POST' && parts[3] === 'cinema-executions' && parts[4] && parts[5] === 'cancel') {
      try {
        const execution = await platform.service.cancelCinemaExecution(parts[4], userId);
        const active = runningJobs.get(slug);
        if (active?.target === 'video') active.proc.kill('SIGTERM');
        return json(res, 200, { ok: true, execution });
      } catch (error) {
        return json(res, Number(error.statusCode ?? 500), { error: error.message });
      }
    }
    // P3 AIネイティブ編集。依頼を耐久化し、Claude workerを自動起動する。
    if (req.method === 'POST' && parts[3] === 'ai-requests' && parts.length === 4) {
      const body = await readBody(req);
      const meta = (await readJsonIfExists(path.join(PROJECTS_DIR, slug, 'meta.json'))) ?? {};
      let normalized;
      try {
        normalized = normalizeAiEditInput(body, { engine: meta.engine, creditLimit: meta.creditLimit });
      } catch (error) {
        return json(res, Number(error.statusCode ?? 422), { error: error.message });
      }
      const rule = aiEditRule(normalized.type);
      if (rule.resultKind !== 'report' && !normalized.sceneId) return json(res, 422, { error: 'このAI編集にはsceneIdが必要です' });
      const timeline = await readJsonIfExists(path.join(PROJECTS_DIR, slug, 'timeline.json'));
      if (normalized.sceneId && !timeline?.scenes?.some((scene) => scene.id === normalized.sceneId)) {
        return json(res, 422, { error: `タイムラインにシーン ${normalized.sceneId} がありません` });
      }
      if (rule.requiresApproval) {
        const approvals = await readJsonIfExists(path.join(PROJECTS_DIR, slug, 'approvals.json'));
        if (!aiEditApprovalsReady(approvals)) return json(res, 409, { error: '生成系AI編集には企画・ストーリー・全キャラクター・絵コンテの承認が必要です' });
      }
      await platform.importLegacyProject(slug);
      const production = await platform.service.findProductionByLegacySlug(slug);
      const now = new Date().toISOString();
      const request = {
        id: randomUUID(),
        ...normalized,
        status: 'queued',
        quote: null,
        overageApprovedBy: null,
        attempts: 0,
        result: null,
        error: null,
        createdBy: userId,
        createdAt: now,
        updatedAt: now,
      };
      const durableJob = await platform.service.createJob({
        productionId: production?.id,
        type: 'ai-edit',
        target: request.type,
        status: 'queued',
        payload: { requestId: request.id, sceneId: request.sceneId, instruction: request.instruction, resultKind: request.resultKind },
      }, userId);
      request.platformJobId = durableJob.id;
      const requests = await readAiRequests(slug);
      requests.unshift(request);
      await writeAiRequests(slug, requests);
      const worker = await startNextAiEditWorker(slug);
      const latest = (await readAiRequests(slug)).find((item) => item.id === request.id) ?? request;
      return json(res, 201, { ok: true, request: latest, jobId: durableJob.id, worker });
    }
    if (req.method === 'GET' && parts[3] === 'ai-requests' && parts[4] && parts.length === 5) {
      const request = (await readAiRequests(slug)).find((item) => item.id === parts[4]);
      return request ? json(res, 200, { request }) : json(res, 404, { error: 'AI編集依頼が見つかりません' });
    }
    if (req.method === 'POST' && parts[3] === 'ai-requests' && parts[4] && parts[5] === 'authorize' && parts.length === 6) {
      const body = await readBody(req);
      const requests = await readAiRequests(slug);
      const index = requests.findIndex((request) => request.id === parts[4]);
      if (index < 0) return json(res, 404, { error: 'AI編集依頼が見つかりません' });
      const current = requests[index];
      if (body.confirm !== true || current.status !== 'needs-approval' || !current.quote?.live || current.quote.credits <= current.creditLimit) {
        return json(res, 409, { error: '上限超過の明示承認が必要です' });
      }
      assertAiEditTransition(current.status, 'queued');
      requests[index] = {
        ...current,
        status: 'queued',
        overageApprovedBy: userId,
        overageApprovedAt: new Date().toISOString(),
        overageApprovedCredits: current.quote.credits,
        updatedAt: new Date().toISOString(),
      };
      await writeAiRequests(slug, requests);
      await syncAiEditJob(requests[index], 'queued', {}, userId);
      const worker = await startNextAiEditWorker(slug);
      return json(res, 200, { ok: true, request: requests[index], worker });
    }
    if (req.method === 'POST' && parts[3] === 'ai-requests' && parts[4] && parts[5] === 'cancel' && parts.length === 6) {
      const requests = await readAiRequests(slug);
      const index = requests.findIndex((request) => request.id === parts[4]);
      if (index < 0) return json(res, 404, { error: 'AI編集依頼が見つかりません' });
      if (!AI_EDIT_ACTIVE_STATUSES.includes(requests[index].status) && requests[index].status !== 'pending') {
        return json(res, 409, { error: `status=${requests[index].status} の依頼はキャンセルできません` });
      }
      assertAiEditTransition(requests[index].status, 'cancelled');
      requests[index] = { ...requests[index], status: 'cancelled', updatedAt: new Date().toISOString() };
      await writeAiRequests(slug, requests);
      await syncAiEditJob(requests[index], 'cancelled', {}, userId);
      const active = runningAiEdits.get(slug);
      if (active?.requestId === requests[index].id) active.proc.kill('SIGTERM');
      return json(res, 200, { ok: true, request: requests[index] });
    }
    if (req.method === 'PATCH' && parts[3] === 'ai-requests' && parts[4] && parts.length === 5) {
      const body = await readBody(req);
      const requests = await readAiRequests(slug);
      const index = requests.findIndex((request) => request.id === parts[4]);
      if (index < 0) return json(res, 404, { error: 'AI編集依頼が見つかりません' });
      const current = requests[index];
      let status;
      try {
        status = assertAiEditTransition(current.status, body.status);
      } catch (error) {
        return json(res, Number(error.statusCode ?? 422), { error: error.message });
      }
      if (current.status === 'needs-approval' && status === 'queued') return json(res, 409, { error: '専用のauthorize APIで明示承認してください' });
      let quote = current.quote;
      try {
        if (body.quote != null) quote = normalizeLiveQuote(body.quote);
        if (status === 'needs-approval') {
          if (!current.requiresLiveQuote) throw Object.assign(new Error('この編集にクレジット承認は不要です'), { statusCode: 409 });
          quote = normalizeLiveQuote(quote);
          if (quote.credits <= current.creditLimit) throw Object.assign(new Error('実測値が上限内のため承認待ちにできません'), { statusCode: 409 });
        }
        if (status === 'completed' && current.requiresLiveQuote) quote = normalizeLiveQuote(quote);
      } catch (error) {
        return json(res, Number(error.statusCode ?? 422), { error: error.message });
      }
      const updatedAt = new Date().toISOString();
      const candidate = {
        ...current,
        status,
        quote,
        overageApprovedBy: status === 'needs-approval' ? null : current.overageApprovedBy,
        overageApprovedAt: status === 'needs-approval' ? null : current.overageApprovedAt,
        overageApprovedCredits: status === 'needs-approval' ? null : current.overageApprovedCredits,
        error: status === 'failed' ? String(body.error ?? 'AI編集に失敗しました') : null,
        updatedAt,
      };
      if (status === 'completed') {
        try {
          if (candidate.requiresApproval) {
            const approvals = await readJsonIfExists(path.join(PROJECTS_DIR, slug, 'approvals.json'));
            if (!aiEditApprovalsReady(approvals)) throw Object.assign(new Error('完了反映前に制作承認が取り消されました'), { statusCode: 409 });
          }
          candidate.result = await validateAiEditCompletion(slug, candidate, body.result);
          candidate.actualCredits = Number.isFinite(Number(candidate.result.credits)) ? Number(candidate.result.credits) : candidate.quote?.credits ?? 0;
          await applyAiEditResult(slug, candidate);
          await platform.importLegacyProject(slug);
        } catch (error) {
          return json(res, Number(error.statusCode ?? 422), { error: error.message });
        }
      }
      requests[index] = candidate;
      await writeAiRequests(slug, requests);
      await syncAiEditJob(candidate, status, { error: candidate.error, result: candidate.result }, userId);
      return json(res, 200, { ok: true, request: candidate });
    }
    // 承認/差し戻し（type: stage | character | storyboard）。パイプラインは approvals.json を読んで再生成を判断する
    if (req.method === 'POST' && parts[3] === 'approvals') {
      const body = await readBody(req);
      const type = String(body.type ?? 'character');
      const status = String(body.status ?? '');
      if (!['approved', 'rejected', 'pending'].includes(status)) {
        return json(res, 422, { error: 'status は approved / rejected / pending のいずれか' });
      }
      const approvalsPath = path.join(PROJECTS_DIR, slug, 'approvals.json');
      const current = (await readJsonIfExists(approvalsPath)) ?? { characters: {} };
      const entry = { status, feedback: String(body.feedback ?? ''), updatedAt: new Date().toISOString() };
      if (type === 'stage') {
        const stage = String(body.stage ?? '');
        if (!WORKFLOW_STAGES.includes(stage)) return json(res, 422, { error: '不明な承認ステップです' });
        if (status === 'approved') {
          const ready = await workflowStageReady(path.join(PROJECTS_DIR, slug), stage);
          if (!ready) {
            const suffix = stage === 'storyboard' ? '（選択した形式の絵コンテ画像と規定尺のカットデータが必要です）' : '';
            return json(res, 409, { error: `${stage} の成果物がまだ完成していません${suffix}` });
          }
          if (stage === 'characters' && Object.keys(current.characters ?? {}).length === 0) {
            return json(res, 409, { error: '承認できるキャラクターがまだありません' });
          }
        }
        const next = structuredClone(current);
        next.stages ??= {};
        next.characters ??= {};
        next.stages[stage] = entry;
        if (stage === 'characters') {
          next.characters = Object.fromEntries(Object.entries(next.characters).map(([name, character]) => [name, { ...character, ...entry }]));
        }
        if (stage === 'storyboard') next.storyboard = { ...(next.storyboard ?? {}), ...entry };
        if (status === 'rejected') {
          const index = WORKFLOW_STAGES.indexOf(stage);
          for (const downstream of WORKFLOW_STAGES.slice(index + 1)) {
            next.stages[downstream] = { ...(next.stages[downstream] ?? {}), status: 'blocked', feedback: '', updatedAt: new Date().toISOString() };
          }
          if (index < 2) next.characters = Object.fromEntries(Object.entries(next.characters).map(([name, character]) => [name, { ...character, status: 'pending' }]));
          if (index < 3 && next.storyboard) next.storyboard = { ...next.storyboard, status: 'pending' };
        }
        await writeJson(approvalsPath, next);
        await rm(path.join(PROJECTS_DIR, slug, '_ui', 'phase5-clearance.json'), { force: true });
        await platform.importLegacyProject(slug);
        return json(res, 200, { ok: true, approvals: next });
      }
      const next = (() => {
        if (type === 'storyboard') {
          const updated = { ...current, storyboard: { ...(current.storyboard ?? {}), ...entry } };
          if (updated.stages) updated.stages.storyboard = { ...(updated.stages.storyboard ?? {}), ...entry };
          return updated;
        }
        const name = String(body.name ?? '');
        if (!name) return null;
        const updated = {
          ...current,
          characters: {
            ...current.characters,
            [name]: { ...(current.characters?.[name] ?? {}), ...entry },
          },
        };
        if (updated.stages && Object.values(updated.characters).length > 0 && Object.values(updated.characters).every((character) => character.status === 'approved')) {
          updated.stages.characters = { ...(updated.stages.characters ?? {}), status: 'approved', feedback: '', updatedAt: new Date().toISOString() };
        }
        return updated;
      })();
      if (type === 'storyboard' && status === 'approved' && !await workflowStageReady(path.join(PROJECTS_DIR, slug), 'storyboard')) {
        return json(res, 409, { error: '選択した形式の絵コンテ画像と規定尺のカットデータが揃うまで承認できません' });
      }
      if (!next) return json(res, 422, { error: 'type=character の場合は name が必要です' });
      // 承認状態が変わったら Phase 5 通行証を失効させる（再検証を強制）
      await writeFile(approvalsPath, JSON.stringify(next, null, 2), 'utf-8');
      await rm(path.join(PROJECTS_DIR, slug, '_ui', 'phase5-clearance.json'), { force: true });
      await platform.importLegacyProject(slug);
      return json(res, 200, { ok: true, approvals: next });
    }
    // タイムライン編集（EDL）の保存
    if (req.method === 'POST' && parts[3] === 'edits') {
      const body = await readBody(req);
      if (typeof body.clips !== 'object' || body.clips === null) {
        return json(res, 422, { error: 'clips オブジェクトが必要です' });
      }
      const editsPath = path.join(PROJECTS_DIR, slug, 'edits.json');
      const edits = { clips: body.clips, updatedAt: new Date().toISOString() };
      await writeFile(editsPath, JSON.stringify(edits, null, 2), 'utf-8');
      return json(res, 200, { ok: true, edits });
    }
    // 音声分離: 本編の音声トラックを assets/audio/ に抽出する
    if (req.method === 'POST' && parts[3] === 'detach-audio') {
      const dir = path.join(PROJECTS_DIR, slug);
      const src = sourceVideoOf(dir);
      if (!src) return json(res, 409, { error: '本編動画（assets/clips/main.mp4）がありません' });
      const outAudio = path.join(dir, 'assets', 'audio', 'main-audio.mp3');
      try {
        await runFfmpeg(['-y', '-i', src, '-vn', '-codec:a', 'libmp3lame', '-q:a', '2', outAudio], null);
        return json(res, 200, { ok: true, file: 'assets/audio/main-audio.mp3' });
      } catch (err) {
        return json(res, 500, { error: `音声分離に失敗: ${err.message}` });
      }
    }
    // タイムライン編集の書き出し（ffmpeg レンダリング）
    if (req.method === 'POST' && parts[3] === 'render') {
      const body = await readBody(req);
      if (!isValidSegments(body.segments)) {
        return json(res, 422, { error: 'segments が不正です（start/end 必須、speed 0.5〜2、crop 各 0〜0.45）' });
      }
      const result = await startRender(slug, body.segments, body.canvas);
      return json(res, result.ok ? 202 : 409, result);
    }
  }

  return json(res, 404, { error: 'unknown endpoint' });
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);

    if (req.method === 'GET' && url.pathname === '/api/health') return await handleApi(req, res, url, null);
    if (url.pathname.startsWith('/api/platform/')) {
      await authenticate(req);
      return await platform.handleApi(req, res, url);
    }
    if (url.pathname.startsWith('/api/')) {
      const identity = await authenticate(req);
      assertTrustedProxyCsrf(req, identity);
      return await handleApi(req, res, url, identity.userId);
    }

    // プロジェクト内ファイル配信: /files/<slug>/<relative path>
    if (url.pathname.startsWith('/files/')) {
      const identity = await authenticate(req);
      const [, , slug, ...rest] = url.pathname.split('/').map(decodeURIComponent);
      const p = rest.length > 0 ? safeProjectPath(slug, ...rest) : null;
      if (!p) {
        res.writeHead(400);
        return res.end('bad path');
      }
      await authorizeProjectSlug(slug, identity.userId, 'production.view');
      return await serveFile(res, p, req.headers.range);
    }

    // 静的ファイル
    const rel = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    const staticPath = path.join(PUBLIC_DIR, path.normalize(rel));
    if (staticPath !== PUBLIC_DIR && !staticPath.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
      res.writeHead(400);
      return res.end('bad path');
    }
    return await serveFile(res, staticPath, req.headers.range);
  } catch (err) {
    json(res, Number(err?.statusCode ?? 500), { error: String(err?.message ?? err) });
  }
});

server.listen(PORT, () => {
  console.log(`HIGSGEN UI: http://localhost:${PORT}`);
});

const resumeGenerationWorkers = async () => {
  const state = await platform.store.read();
  const resumable = state.cinemaExecutions.filter((execution) => ['quoting', 'queued', 'generating'].includes(execution.status));
  for (const execution of resumable) {
    const production = state.productions.find((item) => item.id === execution.productionId);
    if (!production?.legacyProjectSlug || runningJobs.has(production.legacyProjectSlug) || runningAiEdits.has(production.legacyProjectSlug)) continue;
    await startHeadlessRun(production.legacyProjectSlug, 'video', '', execution.id).catch((error) => {
      console.error(`Generation worker resume failed: ${error.message}`);
    });
  }
};

const resumeAiEditWorkers = async () => {
  const entries = await readdir(PROJECTS_DIR, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isDirectory() || !isValidSlug(entry.name)) continue;
    const slug = entry.name;
    const requests = await readAiRequests(slug);
    if (!requests.some((request) => ['pending', 'queued', 'running'].includes(request.status))) continue;
    const meta = (await readJsonIfExists(path.join(PROJECTS_DIR, slug, 'meta.json'))) ?? {};
    await platform.importLegacyProject(slug);
    const production = await platform.service.findProductionByLegacySlug(slug);
    let changed = false;
    for (let index = 0; index < requests.length; index += 1) {
      const request = requests[index];
      if (!['pending', 'queued', 'running'].includes(request.status)) continue;
      let normalized;
      try {
        normalized = normalizeAiEditInput(request, { engine: meta.engine, creditLimit: meta.creditLimit });
      } catch (error) {
        requests[index] = { ...request, status: 'failed', error: `再開できません: ${error.message}`, updatedAt: new Date().toISOString() };
        changed = true;
        continue;
      }
      requests[index] = {
        ...request,
        ...normalized,
        status: 'queued',
        attempts: Number(request.attempts ?? 0),
        error: request.status === 'running' ? 'Studio再起動のため再キューしました' : request.error ?? null,
        updatedAt: new Date().toISOString(),
      };
      if (!request.platformJobId && production) {
        const job = await platform.service.createJob({
          productionId: production.id,
          type: 'ai-edit',
          target: normalized.type,
          status: 'queued',
          payload: { requestId: request.id, sceneId: normalized.sceneId, instruction: normalized.instruction, resultKind: normalized.resultKind },
        }, platform.service.localUserId);
        requests[index].platformJobId = job.id;
      } else if (request.platformJobId) {
        await syncAiEditJob(requests[index], 'queued').catch(() => {});
      }
      changed = true;
    }
    if (changed) await writeAiRequests(slug, requests);
    await startNextAiEditWorker(slug).catch((error) => console.error(`AI edit worker resume failed: ${error.message}`));
  }
};

let localRenderWorkerBusy = false;
const runLocalRenderWorker = async () => {
  if (localRenderWorkerBusy) return;
  localRenderWorkerBusy = true;
  let claimed = null;
  try {
    claimed = await platform.service.claimExecutionTask({ type: 'render-final', workerId: 'local-ffmpeg-phase6' }, platform.service.localUserId);
    if (!claimed) return;
    const result = await renderExecutionTask({ root: ROOT, task: claimed.task });
    await platform.service.completeExecutionTask(claimed.task.id, { status: 'succeeded', result }, platform.service.localUserId);
  } catch (error) {
    console.error(`Phase 6 render failed: ${error.message}`);
    if (claimed?.task?.id) {
      await platform.service.completeExecutionTask(claimed.task.id, { status: 'failed', error: error.message }, platform.service.localUserId).catch(() => {});
    }
  } finally {
    localRenderWorkerBusy = false;
  }
};
const localRenderTimer = setInterval(runLocalRenderWorker, 2000);
localRenderTimer.unref();
runLocalRenderWorker();
const resumeWorkers = async () => {
  await resumeGenerationWorkers();
  await resumeAiEditWorkers();
};
resumeWorkers().catch((error) => console.error(`Worker resume failed: ${error.message}`));

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`HIGSGEN UI を起動できません: ポート ${PORT} は使用中です。既存サーバーを終了してから再実行してください。`);
    process.exitCode = 1;
    return;
  }
  console.error(`HIGSGEN UI を起動できません: ${error.message}`);
  process.exitCode = 1;
});

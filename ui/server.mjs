// HIGSGEN UI サーバー（依存パッケージなし / Node 18+）
// 起動: node ui/server.mjs  → http://localhost:4649
import { createServer } from 'node:http';
import { readFile, writeFile, appendFile, mkdir, readdir, stat, copyFile, rm } from 'node:fs/promises';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createPlatform } from '../platform/index.mjs';
import { HiggsfieldExecutionWorker } from '../platform/higgsfield-executor.mjs';
import { HiggsfieldMcpRuntime } from '../platform/higgsfield-mcp.mjs';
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
import { buildMusicVideoPlan, validateMusicVideoPlan } from '../platform/music-video.mjs';
import {
  assertCharacterSheetPng,
  assertStoryboardSheetPng,
  buildCharacterSheetPrompt,
  characterSheetCodexInvocation,
  createCharacterSheetJob,
  detectMarketingImageType,
  marketingImageTypesMatch,
  MARKETING_IMAGE_MAX_BYTES,
  normalizeMarketingImageUpload,
  storyboardSheetCodexInvocation,
} from '../platform/marketing-assets.mjs';
import { buildMarketingWorkflow, createMarketingCampaign, findMarketingProject, removeMarketingCampaign, startNewMarketingDraft } from '../platform/marketing-studio.mjs';
import { analyzeTikTokPosts, buildGrowthStrategy, DEMO_TIKTOK_POSTS, parseTikTokCsv } from '../platform/tiktok-growth.mjs';
import { defaultVoiceConsistency, normalizeVoiceConsistency } from '../platform/voice-consistency.mjs';
import {
  VISUAL_PLANNING_MODES,
  blenderPlanToStoryboardMarkdown,
  blenderPlanToTimeline,
  resolveVisualPlanning,
  validateBlenderPlan,
} from '../platform/visual-planning.mjs';
import { normalizeRequestedCharacters } from './project-input.mjs';

const UI_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(UI_DIR, '..');
const PROJECTS_DIR = path.join(ROOT, 'projects');
const TEMPLATES_DIR = path.join(ROOT, '.claude', 'skills', 'higsgen', 'templates');
const PUBLIC_DIR = path.join(UI_DIR, 'public');
const BALANCE_FILE = path.join(ROOT, 'state', 'balance.json');
const MARKETING_FILE = process.env.HIGSGEN_MARKETING_FILE
  ? path.resolve(process.env.HIGSGEN_MARKETING_FILE)
  : path.join(ROOT, 'state', 'tiktok-marketing.json');
const MARKETING_ASSETS_DIR = process.env.HIGSGEN_MARKETING_ASSETS_DIR
  ? path.resolve(process.env.HIGSGEN_MARKETING_ASSETS_DIR)
  : path.join(ROOT, 'state', 'marketing-assets');
const PORT = Number(process.env.PORT ?? 4649);
const API_VERSION = 23;
const AUDIO_PYTHON = path.join(ROOT, '.venv', 'bin', 'python');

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
    label: 'Seedance 2.5 — 30秒 / 最大1080p / omni参照・ネイティブ音声対応 / 約195cr',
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
const higgsfieldRuntime = new HiggsfieldMcpRuntime({ root: ROOT });
const higgsfieldWorker = new HiggsfieldExecutionWorker({ root: ROOT, runtime: higgsfieldRuntime, service: platform.service });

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

const resolveAutoEngine = (dialogue, targetDuration = 15) => Number(targetDuration) > 15
  ? 'seedance-2.5'
  : dialogue ? 'seedance-2' : 'minimax-h3';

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
const VISUAL_PLANNING_MODE_LABELS = {
  auto: 'Auto（案件内容から自動判定）',
  storyboard: 'Storyboard（従来の絵コンテ）',
  'higgsfield-blender': 'Higgsfield for Blender（3Dプレビズ）',
};
const STORYBOARD_IMAGE_FILES = [
  'assets/frames/storyboard-sheet.png',
  'assets/frames/storyboard-sheet.webp',
  'assets/frames/storyboard-sheet.jpg',
  'assets/frames/storyboard-sheet.jpeg',
  'assets/frames/storyboard-sheet.svg',
];
const STORYBOARD_START_IMAGE_FILES = [
  'assets/frames/cut-01.png',
  'assets/frames/cut-01.webp',
  'assets/frames/cut-01.jpg',
  'assets/frames/cut-01.jpeg',
];

const storyboardModeOf = (meta) => STORYBOARD_MODES.has(meta?.storyboardMode) ? meta.storyboardMode : 'text';
const storyboardImageOf = (projectDir) => STORYBOARD_IMAGE_FILES.find((relative) => existsSync(path.join(projectDir, relative))) ?? null;
const storyboardStartImageOf = (projectDir) => STORYBOARD_START_IMAGE_FILES.find((relative) => existsSync(path.join(projectDir, relative))) ?? null;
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
const storyboardStartImageReady = async (projectDir) => {
  const relative = storyboardStartImageOf(projectDir);
  if (!relative) return false;
  try {
    const info = await stat(path.join(projectDir, relative));
    return info.isFile() && info.size >= 512;
  } catch {
    return false;
  }
};
const storyboardArtifactsReady = async (projectDir, meta) => {
  if (storyboardModeOf(meta) === 'text') return true;
  if (!await storyboardImageReady(projectDir)) return false;
  return !meta?.marketingCampaignId || await storyboardStartImageReady(projectDir);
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
  '.blend': 'application/octet-stream',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
};

const UPLOAD_KINDS = {
  background: { dir: 'backgrounds', extensions: ['.png', '.jpg', '.jpeg', '.webp'], maxBytes: 50 * 1024 * 1024 },
  prop: { dir: 'props', extensions: ['.png', '.jpg', '.jpeg', '.webp'], maxBytes: 50 * 1024 * 1024 },
  video: { dir: 'videos', extensions: ['.mp4', '.mov', '.m4v', '.webm'], maxBytes: 2 * 1024 * 1024 * 1024 },
  audio: { dir: 'audio', extensions: ['.mp3', '.wav', '.m4a', '.aac', '.flac'], maxBytes: 500 * 1024 * 1024 },
  singer: { dir: 'singers', extensions: ['.png', '.jpg', '.jpeg', '.webp'], maxBytes: 50 * 1024 * 1024 },
  'character-reference': { dir: 'character-references', extensions: ['.png', '.jpg', '.jpeg', '.webp'], maxBytes: 50 * 1024 * 1024 },
  'voice-reference': { dir: 'voice-references', extensions: ['.mp3', '.wav', '.m4a', '.aac', '.flac'], maxBytes: 100 * 1024 * 1024 },
};

// 実行中の headless ジョブ（slug → { proc, startedAt }）
const runningJobs = new Map();
// 実行中のP3 AI編集worker（slug → { proc, requestId, startedAt }）
const runningAiEdits = new Map();
// 実行中の書き出しジョブ（slug → { startedAt }）
const runningRenders = new Map();
// ローカルのボーカル分離（Higgsfieldクレジット消費なし）
const runningVocalSeparations = new Map();
const runningMarketingCharacterSheets = new Map();
let higgsfieldLogin = null;

const startHiggsfieldLogin = () => {
  if (higgsfieldLogin) return { ok: true, running: true };
  const logPath = path.join(ROOT, '.higsgen-higgsfield-auth.log');
  const proc = spawn(higgsfieldRuntime.cliBin, ['auth', 'login'], { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] });
  const append = (chunk) => appendFile(logPath, chunk).catch(() => {});
  proc.stdout.on('data', append);
  proc.stderr.on('data', append);
  proc.on('close', () => { higgsfieldLogin = null; });
  proc.on('error', () => { higgsfieldLogin = null; });
  higgsfieldLogin = { proc, startedAt: new Date().toISOString() };
  return { ok: true, running: true };
};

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

const safeMarketingAssetPath = (...rest) => {
  const root = path.resolve(MARKETING_ASSETS_DIR);
  const candidate = path.resolve(root, ...rest);
  return candidate === root || candidate.startsWith(`${root}${path.sep}`) ? candidate : null;
};

const marketingAssetUrl = (relative) => `/marketing-assets/${String(relative).split('/').map(encodeURIComponent).join('/')}`;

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

const auditPath = (dir) => path.join(dir, '_ui', 'audit.jsonl');

const appendAudit = async (dir, event, actor = 'system', details = {}) => {
  await mkdir(path.join(dir, '_ui'), { recursive: true });
  const record = {
    version: 1,
    id: randomUUID(),
    at: new Date().toISOString(),
    actor: String(actor || 'system'),
    event: String(event),
    details,
  };
  await appendFile(auditPath(dir), `${JSON.stringify(record)}\n`, 'utf8');
  return record;
};

const readAudit = async (dir) => {
  const source = await readTextIfExists(auditPath(dir));
  if (!source) return [];
  return source.split(/\r?\n/).filter(Boolean).flatMap((line) => {
    try { return [JSON.parse(line)]; } catch { return []; }
  }).slice(-500).reverse();
};

const visualPlanningPath = (dir) => path.join(dir, '_ui', 'visual-planning.json');

const visualPlanningFor = async (dir, { persist = false, actor = 'system', preserveRuntimeFallback = true, invalidateArtifact = false } = {}) => {
  const meta = (await readJsonIfExists(path.join(dir, 'meta.json'))) ?? {};
  const story = await readTextIfExists(path.join(dir, 'story.md'));
  const current = await readJsonIfExists(visualPlanningPath(dir));
  if (preserveRuntimeFallback && current?.runtimeFallback?.active === true && current.requestedMode === meta.visualPlanningMode) {
    const decision = { ...current, resolvedMode: 'storyboard', feature: null, fallbackApplied: true };
    if (persist && !current.runtimeFallback.auditedAt) {
      const auditedAt = new Date().toISOString();
      decision.runtimeFallback = { ...current.runtimeFallback, auditedAt };
      await writeJson(visualPlanningPath(dir), decision);
      await appendAudit(dir, 'visual-planning.runtime-fallback', actor, {
        requestedMode: current.requestedMode,
        resolvedMode: 'storyboard',
        reason: current.runtimeFallback.reason ?? 'Higgsfield BridgeまたはBlenderへ接続できません',
      });
    }
    return decision;
  }
  const decision = {
    ...resolveVisualPlanning({ mode: meta.visualPlanningMode }, {
      request: meta.request,
      story: story?.includes('{{') ? '' : story,
      style: meta.style,
      productionMode: meta.productionMode,
      musicVideo: meta.musicVideo === true,
      marketingCampaignId: meta.marketingCampaignId,
      requiresStoryboardStartImage: Boolean(meta.marketingCampaignId) && ['image', 'both'].includes(storyboardModeOf(meta)),
    }),
    evaluatedAt: new Date().toISOString(),
  };
  const sameResolution = current?.requestedMode === decision.requestedMode && current?.resolvedMode === decision.resolvedMode;
  if (!invalidateArtifact && sameResolution && current?.artifact && current?.finalizedAt) {
    decision.artifact = current.artifact;
    decision.finalizedAt = current.finalizedAt;
  }
  if (persist) {
    await writeJson(visualPlanningPath(dir), decision);
    const changed = current?.requestedMode !== decision.requestedMode || current?.resolvedMode !== decision.resolvedMode || current?.reason !== decision.reason;
    if (changed) await appendAudit(dir, 'visual-planning.resolved', actor, {
      requestedMode: decision.requestedMode,
      resolvedMode: decision.resolvedMode,
      fallbackApplied: decision.fallbackApplied,
      reason: decision.reason,
      signals: decision.signals,
    });
  }
  return decision;
};

const projectArtifactExists = async (dir, relative) => {
  const candidate = path.resolve(dir, String(relative ?? ''));
  if (!candidate.startsWith(`${path.resolve(dir)}${path.sep}`)) return false;
  const info = await stat(candidate).catch(() => null);
  return Boolean(info?.isFile() && info.size > 0);
};

const blenderPlanFor = async (dir, meta = {}) => {
  const raw = await readJsonIfExists(path.join(dir, 'blender-plan.json'));
  if (!raw) return { ok: false, errors: ['blender-plan.jsonがありません'], plan: null, duration: 0 };
  const validation = validateBlenderPlan(raw, {
    title: meta.title,
    targetDuration: meta.targetDuration ?? meta.duration,
    aspectRatio: meta.aspect,
  });
  if (!validation.ok) return validation;
  const assetPaths = [validation.plan.blendFile, ...validation.plan.scenes.flatMap((scene) => [scene.preview.image, scene.preview.playblast])].filter(Boolean);
  const presence = await Promise.all(assetPaths.map((relative) => projectArtifactExists(dir, relative)));
  if (presence.every(Boolean)) return validation;
  return { ...validation, ok: false, errors: [...validation.errors, 'Blenderプレビズの保存ファイルまたは承認プレビューが見つかりません'] };
};

const finalizeBlenderPlanning = async (dir, slug, decision, actor = 'system') => {
  const meta = (await readJsonIfExists(path.join(dir, 'meta.json'))) ?? {};
  const validation = await blenderPlanFor(dir, meta);
  if (!validation.ok) throw new Error(validation.errors.join(' / '));
  const currentTimeline = await readJsonIfExists(path.join(dir, 'timeline.json'));
  const timeline = blenderPlanToTimeline(validation.plan, { slug, aspectRatio: meta.aspect });
  timeline.revision = Number(currentTimeline?.revision ?? 0) + 1;
  await writeJson(path.join(dir, 'blender-plan.json'), validation.plan);
  await writeFile(path.join(dir, 'storyboard.md'), blenderPlanToStoryboardMarkdown(validation.plan, {
    title: meta.title,
    targetDuration: meta.targetDuration ?? meta.duration,
    aspectRatio: meta.aspect,
  }), 'utf8');
  await writeJson(path.join(dir, 'timeline.json'), timeline);
  const nextDecision = {
    ...decision,
    artifact: {
      blendFile: validation.plan.blendFile,
      previewImages: validation.plan.scenes.map((scene) => scene.preview.image).filter(Boolean),
      playblasts: validation.plan.scenes.map((scene) => scene.preview.playblast).filter(Boolean),
      sceneCount: validation.plan.scenes.length,
      duration: validation.duration,
    },
    finalizedAt: new Date().toISOString(),
  };
  await writeJson(visualPlanningPath(dir), nextDecision);
  await appendAudit(dir, 'visual-planning.blender-preview-ready', actor, nextDecision.artifact);
  return nextDecision;
};

const storyboardPlanValidation = async (dir, meta = {}) => {
  const source = await readTextIfExists(path.join(dir, 'storyboard.md'));
  if (!source || source.includes('{{')) return { ok: false, duration: 0, expectedDuration: 0, imageReady: false };
  const cinemaSource = (await readJsonIfExists(path.join(dir, 'cinema.json'))) ?? {};
  const marketingSingle = Boolean(meta.marketingCampaignId);
  const cinema = normalizeCinemaConfig(marketingSingle ? { ...cinemaSource, mode: 'single-generation' } : cinemaSource, {
    targetDuration: meta.targetDuration ?? meta.duration ?? 30,
    minTargetDuration: meta.musicVideo === true ? 1 : marketingSingle ? 4 : 15,
    maxTargetDuration: meta.musicVideo === true ? 3600 : marketingSingle ? 30 : 60,
  });
  const duration = parseStoryboardScenes(source).reduce((sum, scene) => sum + scene.duration, 0);
  const imageReady = await storyboardArtifactsReady(dir, meta);
  return {
    ok: duration > 0 && Math.abs(duration - cinema.targetDuration) < 0.01 && imageReady,
    duration,
    expectedDuration: cinema.targetDuration,
    imageReady,
  };
};

const finalizeStoryboardPlanning = async (dir, decision, actor = 'system') => {
  const meta = (await readJsonIfExists(path.join(dir, 'meta.json'))) ?? {};
  const validation = await storyboardPlanValidation(dir, meta);
  if (!validation.ok) throw new Error('選択した形式の絵コンテ画像と規定尺のカットデータが揃っていません');
  const nextDecision = {
    ...decision,
    artifact: {
      storyboardFile: 'storyboard.md',
      storyboardImage: storyboardImageOf(dir),
      duration: validation.duration,
    },
    finalizedAt: new Date().toISOString(),
  };
  await writeJson(visualPlanningPath(dir), nextDecision);
  await appendAudit(dir, 'visual-planning.storyboard-ready', actor, nextDecision.artifact);
  return nextDecision;
};

const defaultAutomation = () => ({
  enabled: false,
  approvalRequired: true,
  cadence: 7,
  publishWindow: '19:00–22:00',
  lastRunAt: null,
  nextRunAt: null,
});

const marketingStateFromPosts = (posts, current = {}, { source = 'csv', sourceName = '', platform = 'tiktok', now = new Date() } = {}) => {
  const analytics = analyzeTikTokPosts(posts);
  const sourcePlatform = ['tiktok', 'youtube', 'both'].includes(platform) ? platform : 'tiktok';
  return {
    version: 1,
    source,
    sourceName,
    demo: source === 'demo',
    platform: sourcePlatform,
    importedAt: new Date(now).toISOString(),
    tiktok: { connected: false, handle: '', ...(current.tiktok ?? {}) },
    posts,
    analytics,
    strategy: buildGrowthStrategy(analytics, posts, { now, platform: sourcePlatform }),
    products: current.products ?? [],
    campaigns: current.campaigns ?? [],
    assets: {
      productImage: current.assets?.productImage ?? null,
      avatar: current.assets?.avatar ?? null,
      characterSheet: current.assets?.characterSheet ?? null,
    },
    brandKit: current.brandKit ?? { name: '', colors: ['#25f4ee', '#fe2c55'], tone: 'Clear, useful, human' },
    automation: { ...defaultAutomation(), ...(current.automation ?? {}) },
    pipeline: current.pipeline ?? { current: 'analyze', lastIdeaId: null },
  };
};

const readMarketingState = async () => {
  const saved = await readJsonIfExists(MARKETING_FILE);
  if (saved?.version === 1 && Array.isArray(saved.posts)) return {
    ...saved,
    assets: {
      productImage: saved.assets?.productImage ?? null,
      avatar: saved.assets?.avatar ?? null,
      characterSheet: saved.assets?.characterSheet ?? null,
    },
  };
  return marketingStateFromPosts(DEMO_TIKTOK_POSTS, {}, { source: 'demo', sourceName: 'HIGSGENデモデータ' });
};

const saveMarketingState = async (value) => {
  await mkdir(path.dirname(MARKETING_FILE), { recursive: true });
  await writeJson(MARKETING_FILE, value);
  return value;
};

const voiceConsistencyPath = (slug) => path.join(PROJECTS_DIR, slug, '_ui', 'voice-consistency.json');

const readVoiceConsistency = async (slug) => {
  const meta = (await readJsonIfExists(path.join(PROJECTS_DIR, slug, 'meta.json'))) ?? {};
  const current = await readJsonIfExists(voiceConsistencyPath(slug));
  return normalizeVoiceConsistency(current ?? defaultVoiceConsistency({ characters: meta.characters }), {
    characters: meta.characters ?? [],
  });
};

const writeVoiceConsistency = async (slug, input) => {
  const meta = (await readJsonIfExists(path.join(PROJECTS_DIR, slug, 'meta.json'))) ?? {};
  const normalized = normalizeVoiceConsistency(input, { characters: meta.characters ?? [] });
  for (const profile of normalized.profiles) {
    if (!profile.referenceAudioPath) continue;
    const local = safeProjectPath(slug, ...profile.referenceAudioPath.split('/'));
    const info = local ? await stat(local).catch(() => null) : null;
    if (!info?.isFile() || info.size <= 0) throw new Error(`${profile.characterName}の参照音声が見つかりません`);
  }
  const file = voiceConsistencyPath(slug);
  await mkdir(path.dirname(file), { recursive: true });
  await writeJson(file, normalized);
  await platform.importLegacyProject(slug);
  return normalized;
};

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

const cinemaConfigFor = async (dir, meta, timeline) => {
  const source = (await readJsonIfExists(path.join(dir, 'cinema.json'))) ?? {};
  const marketingSingle = Boolean(meta?.marketingCampaignId);
  return normalizeCinemaConfig(marketingSingle ? { ...source, mode: 'single-generation' } : source, {
    targetDuration: meta?.targetDuration || meta?.duration || timeline?.duration || 30,
    defaultModelAdapter: meta?.engine || 'auto',
    minTargetDuration: meta?.musicVideo === true ? 1 : marketingSingle ? 4 : 15,
    maxTargetDuration: meta?.musicVideo === true ? 3600 : marketingSingle ? 30 : 60,
  });
};

const validateTimeline = (timeline) => {
  if (!timeline || timeline.version !== 2 || !Array.isArray(timeline.scenes) || timeline.scenes.length > 128) return false;
  return timeline.scenes.every((scene) =>
    typeof scene.id === 'string' && Number.isFinite(scene.duration) && scene.duration >= 0.2 && scene.duration <= 120 &&
    Number.isFinite(scene.source?.in) && Number.isFinite(scene.source?.out) && scene.source.out > scene.source.in &&
    Number.isFinite(scene.transform?.scale ?? 1) && (scene.transform?.scale ?? 1) >= 0.1 && (scene.transform?.scale ?? 1) <= 5 &&
    ['l', 'r', 't', 'b'].every((key) => Number.isFinite(scene.crop?.[key] ?? 0) && (scene.crop?.[key] ?? 0) >= 0 && (scene.crop?.[key] ?? 0) <= 0.45),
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
  const headlessRun = runningJobs.get(slug);
  const aiEditRun = runningAiEdits.get(slug);
  const activeRun = headlessRun ?? aiEditRun;
  return {
    slug,
    productionId: production?.id ?? null,
    meta,
    phases,
    generation,
    running: Boolean(activeRun),
    runningTarget: headlessRun?.target ?? (aiEditRun ? 'ai-edit' : null),
    runningJobId: activeRun?.jobId ?? null,
    runningStartedAt: activeRun?.startedAt ? new Date(activeRun.startedAt).toISOString() : null,
    separatingVocals: runningVocalSeparations.has(slug),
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
  const meta = summary.meta ?? {};
  const artifactNames = ['brief', 'story', 'characters', 'storyboard', 'shotlist', 'ledger'];
  const artifactEntries = await Promise.all(
    artifactNames.map(async (name) => [name, await readTextIfExists(path.join(dir, `${name}.md`))]),
  );
  const assets = {
    characters: await listFiles(path.join(dir, 'assets', 'characters'), ['.png', '.jpg', '.jpeg', '.webp']),
    characterReferences: await listFiles(path.join(dir, 'assets', 'character-references'), UPLOAD_KINDS['character-reference'].extensions),
    frames: await listFiles(path.join(dir, 'assets', 'frames'), ['.png', '.jpg', '.jpeg', '.webp', '.svg']),
    blenderPrevis: await listFiles(path.join(dir, 'assets', 'blender-previs'), ['.blend', '.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.webm']),
    clips: await listFiles(path.join(dir, 'assets', 'clips'), ['.mp4']),
    backgrounds: await listFiles(path.join(dir, 'assets', 'backgrounds'), UPLOAD_KINDS.background.extensions),
    props: await listFiles(path.join(dir, 'assets', 'props'), UPLOAD_KINDS.prop.extensions),
    singers: await listFiles(path.join(dir, 'assets', 'singers'), UPLOAD_KINDS.singer.extensions),
    videos: await listFiles(path.join(dir, 'assets', 'videos'), UPLOAD_KINDS.video.extensions),
    audio: await listFiles(path.join(dir, 'assets', 'audio'), UPLOAD_KINDS.audio.extensions),
    voiceReferences: await listFiles(path.join(dir, 'assets', 'voice-references'), UPLOAD_KINDS['voice-reference'].extensions),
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
  const allCinemaExecutions = summary.productionId ? await platform.service.listCinemaExecutions(summary.productionId, userId) : [];
  const cinemaExecutions = meta?.musicVideo === true && meta?.configuredAt
    ? allCinemaExecutions.filter((execution) => String(execution.createdAt) >= String(meta.configuredAt))
    : allCinemaExecutions;
  const musicVideoPlan = await readJsonIfExists(path.join(dir, 'mv-plan.json'));
  const aiRequests = (await readJsonIfExists(path.join(dir, '_ui', 'ai-requests.json'))) ?? [];
  const voiceConsistency = await readVoiceConsistency(slug);
  const visualPlanning = await visualPlanningFor(dir, { persist: true, actor: userId });
  const blenderPlan = await readJsonIfExists(path.join(dir, 'blender-plan.json'));
  const blenderValidation = visualPlanning.resolvedMode === 'higgsfield-blender' ? await blenderPlanFor(dir, meta) : null;
  const blenderReady = visualPlanning.resolvedMode === 'higgsfield-blender' && Boolean(visualPlanning.artifact && visualPlanning.finalizedAt) && blenderValidation?.ok === true;
  const storyboardValidation = visualPlanning.resolvedMode === 'storyboard' ? await storyboardPlanValidation(dir, meta) : null;
  const storyboardReady = visualPlanning.resolvedMode === 'storyboard' && storyboardValidation?.ok === true
    && (!meta.visualPlanningMode || Boolean(visualPlanning.artifact && visualPlanning.finalizedAt));
  return {
    ...summary,
    artifacts: Object.fromEntries(artifactEntries),
    assets,
    runLog,
    renderLog,
    ledger,
    approvals,
    edits,
    musicVideoPlan,
    timeline,
    cinema: { config: cinemaConfig, plan: cinemaPlan, library: cinemaLibrary, executions: cinemaExecutions },
    storyboard: {
      mode: storyboardModeOf(summary.meta),
      image: storyboardImageOf(dir),
      imageReady: await storyboardArtifactsReady(dir, summary.meta),
      previewReady: visualPlanning.resolvedMode === 'higgsfield-blender' ? blenderReady : storyboardReady,
      visualPlanning,
      blenderPlan: visualPlanning.artifact ? blenderPlan : null,
      validationErrors: visualPlanning.resolvedMode === 'higgsfield-blender' && !visualPlanning.artifact
        ? ['現在のモードでBlenderプレビズを再生成してください']
        : blenderValidation?.errors ?? [],
    },
    visualPlanning,
    auditLog: await readAudit(dir),
    aiRequests,
    voiceConsistency,
    rendering: runningRenders.has(slug),
  };
};

const marketingApiPayload = async (marketing, userId) => {
  const projects = await listProjects(userId);
  const summary = marketing.draftActive ? null : findMarketingProject(marketing, projects);
  const project = summary ? await projectDetail(summary.slug, userId).catch(() => summary) : null;
  return { marketing, workflow: buildMarketingWorkflow({ marketing, project }) };
};

const markdownCell = (value) => String(value ?? '').replace(/\r?\n/g, ' ').replace(/\|/g, '\\|');

const buildBrief = (p) => {
  const engine = ENGINES[p.engine];
  const musicVideo = p.projectType === 'singing-mv' || p.musicVideo === true;
  const marketingSingle = Boolean(p.marketingCampaignId) && !musicVideo;
  const cinema = normalizeCinemaConfig({
    mode: marketingSingle ? 'single-generation' : p.productionMode,
    targetDuration: p.targetDuration,
    resolution: p.resolution,
    pacing: p.pacing,
    defaultModelAdapter: p.engine,
  }, {
    targetDuration: musicVideo ? Number(p.targetDuration || p.musicDuration || engine.duration) : marketingSingle ? Number(p.targetDuration || engine.duration) : engine.duration,
    minTargetDuration: musicVideo ? 1 : marketingSingle ? 4 : 15,
    maxTargetDuration: musicVideo ? 3600 : marketingSingle ? engine.duration : 60,
  });
  const cinemaMode = cinema.mode === 'cinema-production';
  const cuts = cinemaMode || marketingSingle ? cinema.pacingPlan.recommendedShots : Math.round(engine.duration / 5);
  const requestedCharacters = p.characters ?? [];
  const characterNames = requestedCharacters.length ? requestedCharacters.map((item) => item.name).join('、') : 'ストーリーからAIが提案';
  const characterTable = requestedCharacters.length
    ? `| 名前 | 役割 | 人物像・外見・関係性 | ベース画像 |\n|------|------|----------------------|------------|\n${requestedCharacters.map((item) => `| ${markdownCell(item.name)} | ${markdownCell(item.role || '未指定')} | ${markdownCell(item.description || 'ストーリーに合わせて具体化')} | ${markdownCell(item.referenceImagePath || 'なし・テキストから生成')} |`).join('\n')}`
    : 'キャラクター指定なし。依頼内容とストーリーから必要な登場人物をAIが提案する。';
  const musicVideoSection = musicVideo ? `
## 歌唱MV設定

| 項目 | 値 |
|------|-----|
| 作品タイプ | 歌唱MV |
| マスター音源 | ${markdownCell(p.masterAudioPath || p.masterAudioName || 'アップロード後に確定')} |
| 歌手写真 | ${markdownCell(p.singerImagePath || p.singerImageName || 'アップロード後に確定')} |
| 制作範囲 | ${p.mvScope === 'test' ? `テスト区間（${Number(p.mvTestStart || 0)}秒から最大${Number(p.mvTestDuration || 20)}秒）` : 'フル尺'} |
| 衣装 | ${markdownCell(p.mvCostume || '監督が提案')} |
| 舞台・ロケーション | ${markdownCell(p.mvStage || '監督が提案')} |
| 映像イメージ | ${markdownCell(p.mvDirection || p.request)} |

Seedanceの音声参照はリズム・歌唱演技だけに使用する。ボーカルをローカル分離し、30秒以下の
専用リップシンク区間へ分割する。区間音声を破棄して映像だけを連結し、元のマスター音源を
0秒から最後に1回だけ合成する。ボーカルステムができるまで課金生成へ進まない。
` : '';
  return `# 企画ブリーフ — ${p.title}

- **作成日**: ${new Date().toISOString().slice(0, 10)}
- **ステータス**: pending-review（監督モードでユーザー確認待ち）

## 依頼内容（原文）

> ${p.request.replace(/\n/g, '\n> ')}

## 確定事項

| 項目 | 値 | 確定/提案 |
|------|-----|----------|
| 作品タイプ | ${musicVideo ? '歌唱MV' : 'ストーリー動画'} | 確定 |
| エンジン | ${engine.label}（model: \`${engine.model}\`） | 確定 |
${p.engineMode === 'auto' ? `| エンジン選択モード | **おまかせ**（${cinema.targetDuration > 15 ? '15秒超 → Seedance 2.5' : `セリフ${p.dialogue ? 'あり → Seedance 2.0' : 'なし → MiniMax H3'}`} と判定。Phase 1 でストーリー上セリフの有無が変わったら Claude がルールに従い再解決し brief/meta を更新する） | 確定 |\n` : ''}| 生成方式 | ${cinemaMode ? 'Cinema Production（ショット別生成・Phase 6統合）' : marketingSingle ? 'Single Generation（設定尺内の全カットを1回で生成）' : 'Single Generation（1回の生成で完成尺を1本）'} | 確定 |
| セリフ | ${p.dialogue ? 'あり（キャラクターが話す）' : 'なし'} | 確定 |
| 尺 | ${cinema.targetDuration} 秒${cinemaMode ? '（制作目標）' : marketingSingle ? '（1本の動画内でカット切替）' : '（エンジンにより固定）'} | 確定 |
| 納品解像度 | ${cinema.resolution === '4k' ? '4K（3840×2160）' : 'Full HD（1920×1080）'}${cinemaMode ? '' : ' ※生成モデルの上限を優先'} | 確定 |
| Montage Pacing | ${cinema.pacingPlan.label} — ${cinema.pacingPlan.description} | 確定 |
| スタイル | ${STYLE_LABELS[p.style] ?? p.style} | 確定 |
| ルック | ${p.look || '（Phase 1 で Claude が具体化）'} | ${p.look ? '確定' : '提案'} |
| 登場キャラクター | ${markdownCell(characterNames)}（${requestedCharacters.length || 'AI提案'}） | ${requestedCharacters.length ? '確定' : '提案'} |
| アスペクト比 | ${p.aspect} | 確定 |
| ビジュアル設計モード | ${VISUAL_PLANNING_MODE_LABELS[p.visualPlanningMode] ?? VISUAL_PLANNING_MODE_LABELS.storyboard} | 確定 |
| 絵コンテ形式 | ${STORYBOARD_MODE_LABELS[p.storyboardMode]}（後工程用の構造化カットデータは全形式で保持） | 確定 |
| 想定カット数 | ${cuts} 前後（**各カットの尺配分は AI に一任**） | 提案 |
| 音声 | ${engine.nativeAudio ? `ネイティブ音声（generate_audio: ${p.nativeAudio ? 'true' : 'false'}）` : '⚠ このエンジンはネイティブ音声非対応 → セリフ/BGM は別撮りして Phase 6 で合成'}・ナレーション: ${p.narration ? 'あり' : 'なし'} | 確定 |
| 言語 | ${p.language} | 確定 |
| クレジット上限 | ${p.creditLimit} | 確定 |

## 登場キャラクター設定

${characterTable}

${musicVideoSection}

ユーザー指定キャラクターは Phase 1〜5 で名前・役割・人物像を維持し、Phase 2 で全員分の
設計書とキャラクターシートを作成する。追加キャラクターが必要な場合は、役割を明記して提案すること。

## スタイルキーワード（全画像・動画プロンプト末尾に付ける英語キーワード列）

\`\`\`
${STYLE_KEYWORDS[p.style] ?? ''}
\`\`\`

（初期値。Phase 1 で Claude がルックに合わせて磨き込むこと）

## 概算クレジット見積り

Phase 5 実行前に estimate_video_cost で実測見積りを取り、ここに記入する。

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
  await mkdir(path.join(dir, 'assets', 'character-references'), { recursive: true });
  await mkdir(path.join(dir, 'assets', 'frames'), { recursive: true });
  await mkdir(path.join(dir, 'assets', 'blender-previs'), { recursive: true });
  await mkdir(path.join(dir, 'assets', 'clips'), { recursive: true });
  await mkdir(path.join(dir, 'assets', 'backgrounds'), { recursive: true });
  await mkdir(path.join(dir, 'assets', 'props'), { recursive: true });
  await mkdir(path.join(dir, 'assets', 'singers'), { recursive: true });
  await mkdir(path.join(dir, 'assets', 'videos'), { recursive: true });
  await mkdir(path.join(dir, 'assets', 'audio'), { recursive: true });
  await mkdir(path.join(dir, 'assets', 'voice-references'), { recursive: true });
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
  }, {
    targetDuration: meta.targetDuration ?? meta.duration,
    minTargetDuration: meta.musicVideo === true ? 1 : meta.marketingCampaignId && meta.productionMode === 'single-generation' ? 4 : 15,
    maxTargetDuration: meta.musicVideo === true ? 3600 : meta.marketingCampaignId && meta.productionMode === 'single-generation' ? 30 : 60,
  }));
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

const updateMarketingCharacterSheet = async (jobId, patch) => {
  const marketing = await readMarketingState();
  if (marketing.assets?.characterSheet?.id !== jobId) return null;
  marketing.assets.characterSheet = {
    ...marketing.assets.characterSheet,
    ...patch,
    updatedAt: new Date().toISOString(),
  };
  return saveMarketingState(marketing);
};

const startMarketingCharacterSheet = async (job, avatarPath) => {
  if (runningMarketingCharacterSheets.size > 0) throw new Error('別のキャラクターシートを生成中です');
  const outputPath = safeMarketingAssetPath(...job.outputPath.split('/'));
  if (!outputPath) throw new Error('キャラクターシートの保存先が不正です');
  await mkdir(path.dirname(outputPath), { recursive: true });
  const logPath = safeMarketingAssetPath('character-sheets', `${job.id}.log`);
  await writeFile(logPath, `=== Marketing character sheet ${new Date().toISOString()} ===\n`, 'utf-8');
  await updateMarketingCharacterSheet(job.id, { status: 'running', error: null });
  const command = process.env.HIGSGEN_CODEX_BIN || 'codex';
  const invocation = characterSheetCodexInvocation({ root: ROOT, avatarPath, prompt: job.prompt });
  const proc = spawn(command, invocation.args, { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  const append = (chunk) => writeFile(logPath, chunk, { flag: 'a' }).catch(() => {});
  proc.stdin.on('error', (error) => append(`\n=== stdin error: ${error.message} ===\n`));
  proc.stdin.end(invocation.stdin);
  proc.stdout.on('data', append);
  proc.stderr.on('data', append);
  let finished = false;
  const finish = async (code, launchError = null) => {
    if (finished) return;
    finished = true;
    try {
      if (launchError) throw launchError;
      if (code !== 0) throw new Error(`Codex Image2 worker exited with ${code}`);
      const bytes = await readFile(outputPath);
      const dimensions = assertCharacterSheetPng(bytes);
      await updateMarketingCharacterSheet(job.id, {
        status: 'ready',
        outputUrl: marketingAssetUrl(job.outputPath),
        ...dimensions,
        error: null,
        completedAt: new Date().toISOString(),
      });
      append(`\n=== ready ${dimensions.width}x${dimensions.height} ===\n`);
    } catch (error) {
      await rm(outputPath, { force: true }).catch(() => {});
      await updateMarketingCharacterSheet(job.id, { status: 'failed', error: error.message });
      append(`\n=== failed: ${error.message} ===\n`);
    } finally {
      runningMarketingCharacterSheets.delete(job.id);
    }
  };
  proc.on('close', (code) => finish(code));
  proc.on('error', (error) => finish(null, error));
  runningMarketingCharacterSheets.set(job.id, { proc, startedAt: Date.now() });
  return { ok: true, jobId: job.id };
};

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

const sourceImageOf = (dir, relative) => {
  if (typeof relative !== 'string' || !relative) return null;
  const resolved = path.resolve(dir, relative);
  const rootPrefix = `${path.resolve(dir)}${path.sep}`;
  if (!resolved.startsWith(rootPrefix) || !['.png', '.jpg', '.jpeg', '.webp'].includes(path.extname(resolved).toLowerCase())) return null;
  return existsSync(resolved) ? resolved : null;
};

const localElementImageOf = (element, platformState) => {
  const assetKeys = (element.referenceAssetIds ?? [])
    .map((assetId) => platformState.assets.find((asset) => asset.id === assetId)?.storageKey)
    .filter(Boolean);
  const storageKeys = [...new Set([...(element.referenceStorageKeys ?? []), ...assetKeys].map(String))];
  for (const storageKey of storageKeys) {
    const match = storageKey.match(/^projects\/([a-z0-9]+(?:-[a-z0-9]+)*)\/(.+)$/);
    if (!match) continue;
    const source = sourceImageOf(path.join(PROJECTS_DIR, match[1]), match[2]);
    if (source) return source;
  }
  return null;
};

const remoteElementImageUrlOf = (element) => {
  const media = element?.metadata?.higgsfieldMedias?.find((item) => /^https:\/\//i.test(String(item?.url ?? '')));
  return media?.url ? String(media.url) : '';
};

const materializeCharacterElementReference = async (projectDir, element, platformState) => {
  const source = localElementImageOf(element, platformState);
  const safeId = String(element.id).replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 100) || 'registered';
  const remoteUrl = source ? '' : remoteElementImageUrlOf(element);
  if (!source && !remoteUrl) return '';
  const remoteCandidate = remoteUrl ? path.extname(new URL(remoteUrl).pathname).toLowerCase() : '';
  const remoteExtension = ['.png', '.jpg', '.jpeg', '.webp'].includes(remoteCandidate) ? remoteCandidate : '.png';
  const relative = `assets/character-references/element-${safeId}${source ? path.extname(source).toLowerCase() : remoteExtension}`;
  const destination = path.join(projectDir, relative);
  if (source) {
    if (path.resolve(source) !== path.resolve(destination)) await copyFile(source, destination);
  } else {
    const response = await fetch(remoteUrl, { redirect: 'follow' });
    const contentType = String(response.headers.get('content-type') ?? '').toLowerCase();
    const declaredSize = Number(response.headers.get('content-length') ?? 0);
    if (!response.ok || !contentType.startsWith('image/') || declaredSize > 20 * 1024 * 1024) {
      throw new Error(`${element.name}のHiggsfield Element画像を取得できません`);
    }
    const bytes = Buffer.from(await response.arrayBuffer());
    if (bytes.length === 0 || bytes.length > 20 * 1024 * 1024) throw new Error(`${element.name}のHiggsfield Element画像が不正です`);
    await writeFile(destination, bytes);
  }
  return relative;
};

const startVocalSeparation = async (slug) => {
  if (runningVocalSeparations.has(slug)) return { ok: false, error: 'already-running' };
  if (!existsSync(AUDIO_PYTHON)) return { ok: false, error: 'audio-runtime-missing' };
  const dir = path.join(PROJECTS_DIR, slug);
  const metaPath = path.join(dir, 'meta.json');
  const meta = (await readJsonIfExists(metaPath)) ?? {};
  if (meta.musicVideo !== true) return { ok: false, error: 'not-a-music-video' };
  const master = sourceAudioOf(dir, meta.masterAudioPath);
  if (!master) return { ok: false, error: 'master-audio-missing' };

  const outputRoot = path.join(dir, '_ui', 'vocal-separation-output');
  const logPath = path.join(dir, '_ui', 'vocal-separation.log');
  const jobId = `demucs-${Date.now().toString(36)}`;
  const recordLedger = async (result, destination) => {
    const safeResult = String(result).replaceAll('|', '/').replace(/\s+/g, ' ');
    const safeDestination = String(destination).replaceAll('|', '/').replace(/\s+/g, ' ');
    await appendFile(path.join(dir, 'ledger.md'), `\n| ${new Date().toISOString()} | MV-prep | audio-separation | demucs htdemucs | マスター音源から歌唱ボーカルをローカル分離 | ${jobId} | 0 | ${safeResult} | ${safeDestination} |\n`, 'utf8');
  };
  await rm(outputRoot, { recursive: true, force: true });
  await mkdir(outputRoot, { recursive: true });
  await writeFile(logPath, `=== Demucs vocal separation ${new Date().toISOString()} ===\n`, 'utf8');
  await writeJson(metaPath, { ...meta, musicVideoStatus: 'separating-vocals', vocalSeparationError: null });

  const proc = spawn(AUDIO_PYTHON, ['-m', 'demucs', '--two-stems', 'vocals', '-n', 'htdemucs', '--out', outputRoot, master], {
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
    try {
      const latest = (await readJsonIfExists(metaPath)) ?? meta;
      if (code !== 0 || launchError) throw new Error(launchError?.message ?? `Demucs exited with ${code}`);
      const sourceBase = path.basename(master, path.extname(master));
      const separated = path.join(outputRoot, 'htdemucs', sourceBase, 'vocals.wav');
      if (!existsSync(separated)) throw new Error('Demucs did not produce vocals.wav');
      const vocalsRelative = 'assets/audio/vocals.wav';
      const vocals = path.join(dir, vocalsRelative);
      await copyFile(separated, vocals);
      const [masterInfo, vocalInfo] = await Promise.all([ffprobeAudio(master), ffprobeAudio(vocals)]);
      if (Math.abs(Number(masterInfo.duration) - Number(vocalInfo.duration)) > 0.1) throw new Error('Separated vocal duration does not match the master');
      const plan = buildMusicVideoPlan({
        duration: Number(masterInfo.duration),
        masterAudioPath: latest.masterAudioPath,
        vocalStemPath: vocalsRelative,
      });
      const validation = validateMusicVideoPlan(plan);
      if (!validation.ok) throw new Error(validation.errors.join(' / '));
      await writeJson(path.join(dir, 'mv-plan.json'), plan);
      await writeJson(metaPath, {
        ...latest,
        vocalStemPath: vocalsRelative,
        musicVideoStatus: 'ready-for-story-development',
        vocalSeparatedAt: new Date().toISOString(),
        vocalSeparationError: null,
      });
      append(`\n=== completed: ${vocalsRelative} ===\n`);
      await recordLedger('成功', vocalsRelative);
      await platform.importLegacyProject(slug);
    } catch (error) {
      const latest = (await readJsonIfExists(metaPath)) ?? meta;
      await writeJson(metaPath, {
        ...latest,
        vocalStemPath: null,
        musicVideoStatus: 'vocal-separation-failed',
        vocalSeparationError: error.message,
      }).catch(() => {});
      append(`\n=== failed: ${error.message} ===\n`);
      await recordLedger(`失敗（${error.message}）`, '_ui/vocal-separation.log').catch(() => {});
      await platform.importLegacyProject(slug).catch(() => {});
    } finally {
      runningVocalSeparations.delete(slug);
      await rm(outputRoot, { recursive: true, force: true }).catch(() => {});
    }
  };
  proc.on('close', (code) => finish(code));
  proc.on('error', (error) => finish(null, error));
  runningVocalSeparations.set(slug, { proc, jobId, startedAt: Date.now(), logPath: '_ui/vocal-separation.log' });
  return { ok: true, jobId };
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
const ARTIFACT_STAGES = [...WORKFLOW_STAGES, 'shotlist'];
const STAGE_FILES = { brief: 'brief.md', story: 'story.md', characters: 'characters.md', storyboard: 'storyboard.md', shotlist: 'shotlist.md' };

const workflowPrompt = (slug, target = 'story', feedback = '', executionId = '') => {
  const revision = feedback ? `\nユーザーの差し戻し内容: ${feedback}\nこの内容を必ず反映してください。` : '';
  const prompts = {
    brief: `Phase 0（企画）のみを実行し、brief.md と必要なら meta.json を更新してください。動画生成や後続フェーズには進まないでください。`,
    story: `承認済み brief.md を読み、Phase 1（ストーリー）のみを実行して story.md を完成させてください。キャラクター制作には進まないでください。`,
    characters: `承認済み brief.md、story.md、meta.json を読み、Phase 2（キャラクター設計・シート生成）のみを実行してください。meta.json の characters に指定がある場合は全員を名前・役割・人物像どおりに設計してください。各characters[].referenceImagePathがある場合は、そのローカルパスをCodex Image2のreferenced_image_pathsへ渡し、該当キャラクター本人の最優先アイデンティティ参照としてeditし、別人の顔・髪・体格を新規発明しないでください。歌唱MVではmeta.jsonのsingerImagePathも歌手本人の必須アイデンティティ参照にし、mvCostumeの衣装を着せます。元写真をSVG化せず、Codex CLI の gpt-image-2 で1人ずつラスタシートをローカル生成してください。シートは必ず16:9横長の均等3パネルとし、左は頭部と顔を意図的に出さない首下〜靴底の正面衣装全身、中央は後頭部〜靴底の背面全身、右は顔・髪・顔周りの装飾を大きく見せる肩上3/4クローズアップの順で固定してください。シームレス中間グレー背景、均一なソフト照明、文字・罫線・ロゴ・追加ポーズなしとし、3パネルで同一人物・同一衣装を維持してください。Higgsfield generate_image は使用禁止です。Phase 5で使うシートだけをmedia_uploadで参照登録してください。approvals.json の各キャラクターを個別に pending にし、全員の承認前は絵コンテに進まないでください。`,
    storyboard: `承認済み brief.md、story.md、characters.md、cinema.json、_ui/visual-planning.json とキャラクター承認を読み、Phase 3だけを実行してください。visual-planning.json の resolvedMode が storyboard の場合は従来どおり、meta.json の storyboardMode（text / image / both）を厳守してCodex CLIへ委譲してください。image / bothではgpt-image-2でassets/frames/cut-NN.pngとassets/frames/storyboard-sheet.pngを作り、cut-01.pngはPhase 5のstart_imageに使うため削除禁止です。Higgsfield generate_imageは使用禁止です。resolvedMode が higgsfield-blender の場合は、通常MCPではなくHiggsfield Bridgeで開いているBlenderを操作し、Scene Builder相当の編集可能なプリミティブ、実寸スケール、人物ブロッキング、照明、カメラ位置・回転・焦点距離・キーフレームを構築してください。課金される3D/Image/Video生成は行わずローカルのブロックアウトだけを使います。assets/blender-previs/<slug>.blend、各シーンのviewport PNGまたはplayblast、blender-plan.jsonを保存してください。blender-plan.jsonはversion/title/targetDuration/aspectRatio/fps/blendFile/scenesを持ち、各sceneにid/name/duration/setPrompt/blockingPrompt/lighting/dialogue/transition/cast/props/sceneScaleMeters/camera（body/shotSize/focalLength/aperture/movement/motionIntensity/position/rotation/rotationUnit/target/keyframes）/videoPrompt/preview（image/playblast）を記録します。position/targetはメートル、rotationはXYZ EulerでrotationUnit（degreesまたはradians）を必ず明示してください。カット合計はtargetDurationに一致させてください。Auto選択でBridge未接続またはBlender未起動の場合だけ従来絵コンテへフォールバックし、その理由を_ui/visual-planning.jsonのruntimeFallbackに記録してください。Higgsfield for Blenderを明示指定した場合は黙って代替せず失敗理由を報告してください。どちらのモードでもapprovals.jsonのstoryboardをpendingにし、Phase 4以降へ進まないでください。`,
    shotlist: `承認済み storyboard.md、blender-plan.json（存在する場合）、characters.md、brief.md、cinema.json、timeline.json を読み、Phase 4（ショットプロンプト）のみを実行してください。shotlist.md を完成させ、cinema-production では cinema-plan.json も更新してください。Higgsfield for Blender案件ではblender-plan.jsonを正本とし、scene scale、ブロッキング、カメラtransformとkeyframesを各 scenes[].prompt に省略せず変換してください。それ以外は絵コンテのシーン、カメラ、芝居、背景・照明、セリフ・SE、スタイルを反映します。カット数・順序・秒数・登場人物・商品・CTAを変更せず、動画生成や見積りには進まないでください。`,
    video: `耐久実行 ${executionId || '（最新）'} の動画生成workerとして動作してください。Higgsfieldの生成物は動画だけとし、generate_imageや個別音声生成は使用禁止です。歌唱MVの場合、Seedanceのaudio_referencesはリズム・演技参照に限定し、リップシンク済みと判定してはいけません。ローカル分離したボーカルステムとmv-plan.jsonを使い、30秒以下の各区間を専用動画リップシンクで処理してください。区間動画の音声は全破棄し、render-finalのmasterAudioPathで元の完成音源を0秒から1回だけ合成します。mv-planまたはボーカルステムがなければ課金生成を開始しないでください。HIGSGEN APIの基点は http://localhost:${PORT} です。HIGSGEN_SERVICE_TOKEN が設定されている場合は全API呼び出しに Authorization: Bearer $HIGSGEN_SERVICE_TOKEN を付けてください。まず GET /api/platform/cinema-executions/${executionId || '<execution-id>'} でタスクを読み、awaiting-quoteの全生成タスクを各payloadの creditGuard に従ってHiggsfield MCPの estimate_video_cost に本番同一params（use_unlim:false）を渡して実測し、POST /quotesへ記録してください。上限超過でneeds-approvalになったら生成せず終了してください。queuedになったタスクだけをPOST /api/platform/execution-tasks/claimで1件ずつclaimし、payloadのmodel・duration・prompt・Cast・Location参照を使って動画生成してください。結果をoutputDirectoryへダウンロードして実在確認し、成功・失敗ともledger.mdへ記録した後、PATCH /api/platform/execution-tasks/:idへ jobId と ledgerRecorded:true（成功時はlocalPathとcreditsも）を返してください。render-finalはローカルPhase 6 workerが処理するためclaimしないでください。`,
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
    const visualPlanning = await visualPlanningFor(dir);
    if (visualPlanning.resolvedMode === 'higgsfield-blender') {
      return Boolean(visualPlanning.artifact && visualPlanning.finalizedAt) && (await blenderPlanFor(dir, meta ?? {})).ok;
    }
    const validation = await storyboardPlanValidation(dir, meta ?? {});
    return validation.ok && (!meta?.visualPlanningMode || Boolean(visualPlanning.artifact && visualPlanning.finalizedAt));
  }
  if (stage === 'shotlist') {
    const timeline = await readJsonIfExists(path.join(dir, 'timeline.json'));
    return Array.isArray(timeline?.scenes) && timeline.scenes.length > 0 &&
      timeline.scenes.every((scene) => String(scene.prompt ?? '').trim().length > 0);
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

const runProjectStoryboardSheet = async (dir, append) => {
  const meta = (await readJsonIfExists(path.join(dir, 'meta.json'))) ?? {};
  if (await storyboardArtifactsReady(dir, meta)) return null;
  const promptPath = path.join(dir, '_codex', 'storyboard-prompt.md');
  const prompt = await readTextIfExists(promptPath);
  if (!prompt || prompt.includes('{{')) throw new Error('絵コンテ画像用のCodexプロンプトがありません');
  const approvals = (await readJsonIfExists(path.join(dir, 'approvals.json'))) ?? {};
  const references = [
    ...Object.values(approvals.characters ?? {}).map((character) => character.image),
    meta.productImagePath,
    meta.singerImagePath,
  ].filter(Boolean).map((relative) => path.resolve(dir, relative)).filter((candidate) => {
    const prefix = `${path.resolve(dir)}${path.sep}`;
    return candidate.startsWith(prefix) && existsSync(candidate) && ['.png', '.jpg', '.jpeg', '.webp'].includes(path.extname(candidate).toLowerCase());
  });
  const invocation = storyboardSheetCodexInvocation({ root: ROOT, referenceImages: [...new Set(references)], prompt });
  const outputPath = path.join(dir, 'assets', 'frames', 'storyboard-sheet.png');
  await mkdir(path.dirname(outputPath), { recursive: true });
  append(`\n=== Codex Image2 storyboard worker ${new Date().toISOString()} ===\n`);
  const command = process.env.HIGSGEN_CODEX_BIN || 'codex';
  const proc = spawn(command, invocation.args, { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  proc.stdin.on('error', (error) => append(`\n=== storyboard stdin error: ${error.message} ===\n`));
  proc.stdin.end(invocation.stdin);
  proc.stdout.on('data', append);
  proc.stderr.on('data', append);
  await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error = null) => {
      if (settled) return;
      settled = true;
      error ? reject(error) : resolve();
    };
    proc.on('close', (code) => finish(code === 0 ? null : new Error(`Codex storyboard worker exited with ${code}`)));
    proc.on('error', finish);
  });
  const dimensions = assertStoryboardSheetPng(await readFile(outputPath));
  if (meta.marketingCampaignId && !await storyboardStartImageReady(dir)) {
    throw new Error('Marketing絵コンテの開始フレーム assets/frames/cut-01.png がありません');
  }
  append(`\n=== storyboard ready ${dimensions.width}x${dimensions.height} ===\n`);
  return dimensions;
};

const headlessClaudeArgs = (prompt, target) => {
  const args = ['-p', prompt, '--permission-mode', 'acceptEdits'];
  if (target === 'characters') {
    args.push('--allowedTools', 'Bash(codex *)');
  }
  if (target === 'storyboard') {
    args.push('--allowedTools', 'Bash(codex *)', 'mcp__HiggsfieldBridge__*');
  }
  return args;
};

const startHeadlessRun = async (slug, target = 'auto', feedback = '', executionId = '') => {
  if (runningJobs.has(slug) || runningAiEdits.has(slug)) return { ok: false, error: 'already-running' };
  if (![...ARTIFACT_STAGES, 'video', 'auto'].includes(target)) return { ok: false, error: 'unknown-target' };
  const dir = path.join(PROJECTS_DIR, slug);
  if (target === 'storyboard') await visualPlanningFor(dir, { persist: true, actor: platform.service.localUserId, invalidateArtifact: true });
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
  const proc = spawn(process.env.HIGSGEN_CLAUDE_BIN || 'claude', headlessClaudeArgs(workflowPrompt(slug, target, feedback, executionId), target), {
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
      if (ARTIFACT_STAGES.includes(target)) {
        let artifactError = null;
        let planningDecision = null;
        if (code === 0 && target === 'storyboard') {
          planningDecision = await visualPlanningFor(dir, { persist: true, actor: platform.service.localUserId });
          if (planningDecision.resolvedMode === 'higgsfield-blender') {
            try {
              planningDecision = await finalizeBlenderPlanning(dir, slug, planningDecision, platform.service.localUserId);
            } catch (error) {
              artifactError = error;
              append(`\n=== Higgsfield for Blenderプレビズ検証失敗: ${error.message} ===\n`);
            }
          }
        }
        if (code === 0 && !artifactError && target === 'storyboard' && planningDecision?.resolvedMode !== 'higgsfield-blender' && !await storyboardImageReady(dir)) {
          try {
            await runProjectStoryboardSheet(dir, append);
          } catch (error) {
            artifactError = error;
            append(`\n=== 絵コンテ画像生成失敗: ${error.message} ===\n`);
          }
        }
        if (code === 0 && !artifactError && target === 'storyboard' && planningDecision?.resolvedMode !== 'higgsfield-blender') {
          try {
            planningDecision = await finalizeStoryboardPlanning(dir, planningDecision, platform.service.localUserId);
          } catch (error) {
            artifactError = error;
            append(`\n=== 絵コンテ検証失敗: ${error.message} ===\n`);
          }
        }
        const ready = code === 0 && !artifactError && await workflowStageReady(dir, target);
        if (ready && target === 'storyboard' && planningDecision?.resolvedMode !== 'higgsfield-blender') await rm(path.join(dir, 'timeline.json'), { force: true });
        await updateWorkflowStage(dir, target, ready ? 'pending' : 'failed', feedback);
        await platform.importLegacyProject(slug);
        await platform.service.updateJob(durableJob.id, {
          status: ready ? 'succeeded' : 'failed',
          progress: ready ? 1 : 0,
          result: ready ? { target, approvalStatus: 'pending' } : null,
          error: ready ? null : artifactError?.message ?? `Phase ${target} did not produce a valid artifact (exit ${code})`,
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

const startHiggsfieldRun = async (slug, executionId) => {
  if (runningJobs.has(slug) || runningAiEdits.has(slug)) return { ok: false, error: 'already-running' };
  const status = await higgsfieldRuntime.status({ connect: true });
  if (!status.authenticated || !status.connected) {
    const error = new Error(status.error || 'Higgsfield MCPへ接続できません');
    error.statusCode = 503;
    throw error;
  }
  const production = await platform.service.findProductionByLegacySlug(slug);
  const durableJob = await platform.service.createJob({
    productionId: production?.id,
    type: 'pipeline',
    target: 'video',
    status: 'queued',
    payload: { slug, executionId, runtime: 'higgsfield-mcp' },
  });
  await platform.service.updateJob(durableJob.id, { status: 'running', attempts: 1, startedAt: new Date().toISOString() });
  const abortController = new AbortController();
  const logPath = path.join(PROJECTS_DIR, slug, '_ui', 'run.log');
  await mkdir(path.dirname(logPath), { recursive: true });
  await writeFile(logPath, `=== HIGSGEN Higgsfield MCP run ${new Date().toISOString()} / ${executionId} ===\n`, 'utf8');
  const append = (message) => appendFile(logPath, `${message}\n`, 'utf8').catch(() => {});
  runningJobs.set(slug, { target: 'video', jobId: durableJob.id, executionId, abortController, startedAt: Date.now() });
  higgsfieldWorker.run(executionId, { signal: abortController.signal }).then(async (execution) => {
    const jobStatus = execution.status === 'needs-approval' ? 'needs-approval'
      : ['rendering', 'succeeded'].includes(execution.status) ? 'succeeded'
        : execution.status === 'cancelled' ? 'cancelled' : execution.status === 'failed' ? 'failed' : 'interrupted';
    await append(`=== MCP worker finished: ${execution.status} ===`);
    await platform.service.updateJob(durableJob.id, {
      status: jobStatus,
      progress: jobStatus === 'succeeded' ? 1 : 0,
      result: ['succeeded', 'needs-approval'].includes(jobStatus) ? { target: 'video', executionId } : null,
      error: jobStatus === 'failed' ? 'Higgsfield generation failed' : null,
      finishedAt: new Date().toISOString(),
    });
  }).catch(async (error) => {
    await append(`=== MCP worker paused: ${error.message} ===`);
    await platform.service.updateJob(durableJob.id, {
      status: 'interrupted',
      error: error.message,
      finishedAt: new Date().toISOString(),
    }).catch(() => {});
  }).finally(() => {
    runningJobs.delete(slug);
    setTimeout(() => startNextAiEditWorker(slug).catch((error) => console.error(`AI edit queue failed: ${error.message}`)), 0);
  });
  return { ok: true, jobId: durableJob.id, runtime: 'higgsfield-mcp' };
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
  if (req.method === 'GET' && url.pathname === '/api/marketing') {
    return json(res, 200, await marketingApiPayload(await readMarketingState(), userId));
  }
  if (req.method === 'POST' && url.pathname === '/api/marketing/assets') {
    let originalName;
    try {
      originalName = decodeURIComponent(String(req.headers['x-file-name'] ?? ''));
    } catch {
      req.resume();
      return json(res, 422, { error: 'ファイル名を読み取れません' });
    }
    let upload;
    try {
      upload = normalizeMarketingImageUpload({
        kind: url.searchParams.get('kind'),
        fileName: originalName,
        contentType: req.headers['content-type'],
        size: Number(req.headers['content-length'] ?? 0),
      });
    } catch (error) {
      req.resume();
      return json(res, 422, { error: error.message });
    }
    const assetDir = safeMarketingAssetPath(upload.kind);
    await mkdir(assetDir, { recursive: true });
    const file = uploadFileName(upload.fileName, upload.extension);
    const destination = safeMarketingAssetPath(upload.kind, file);
    try {
      const size = await receiveUpload(req, destination, MARKETING_IMAGE_MAX_BYTES);
      const bytes = await readFile(destination);
      const detected = detectMarketingImageType(bytes);
      if (!marketingImageTypesMatch(upload.extension, detected)) throw new Error('画像の内容と拡張子が一致しません');
      const relative = `${upload.kind}/${file}`;
      const asset = {
        id: randomUUID(),
        kind: upload.kind,
        name: upload.fileName,
        file,
        path: relative,
        url: marketingAssetUrl(relative),
        mime: detected === '.png' ? 'image/png' : detected === '.webp' ? 'image/webp' : 'image/jpeg',
        size,
        uploadedAt: new Date().toISOString(),
      };
      const marketing = await readMarketingState();
      marketing.assets ??= { productImage: null, avatar: null, characterSheet: null };
      if (upload.kind === 'product') marketing.assets.productImage = asset;
      else {
        marketing.assets.avatar = asset;
        if (!['queued', 'running'].includes(marketing.assets.characterSheet?.status)) marketing.assets.characterSheet = null;
      }
      const saved = await saveMarketingState(marketing);
      return json(res, 201, { ...(await marketingApiPayload(saved, userId)), asset });
    } catch (error) {
      await rm(destination, { force: true }).catch(() => {});
      return json(res, 422, { error: `アップロードに失敗しました: ${error.message}` });
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/marketing/character-sheets') {
    if (runningMarketingCharacterSheets.size > 0) return json(res, 409, { error: '別のキャラクターシートを生成中です' });
    const body = await readBody(req);
    const marketing = await readMarketingState();
    const avatar = marketing.assets?.avatar;
    if (!avatar) return json(res, 422, { error: '先にアバター画像をアップロードしてください' });
    const avatarPath = safeMarketingAssetPath(...String(avatar.path).split('/'));
    const avatarInfo = avatarPath ? await stat(avatarPath).catch(() => null) : null;
    if (!avatarInfo?.isFile() || avatarInfo.size <= 0) return json(res, 422, { error: 'アップロード済みアバターが見つかりません' });
    let job;
    try {
      job = createCharacterSheetJob({
        avatar: { ...avatar, path: avatarPath },
        characterName: body.characterName,
        description: body.description,
        style: body.style,
      }, { id: `sheet-${randomUUID()}` });
      const outputPath = safeMarketingAssetPath(...job.outputPath.split('/'));
      job.prompt = buildCharacterSheetPrompt({
        avatarPath,
        outputPath,
        characterName: job.characterName,
        description: job.description,
        style: job.style,
      });
    } catch (error) {
      return json(res, 422, { error: error.message });
    }
    marketing.assets.characterSheet = job;
    await saveMarketingState(marketing);
    try {
      await startMarketingCharacterSheet(job, avatarPath);
    } catch (error) {
      await updateMarketingCharacterSheet(job.id, { status: 'failed', error: error.message });
      return json(res, 500, { error: `キャラクターシートを開始できません: ${error.message}` });
    }
    const current = await readMarketingState();
    return json(res, 202, { ...(await marketingApiPayload(current, userId)), characterSheet: current.assets.characterSheet });
  }
  if (req.method === 'POST' && url.pathname === '/api/marketing/import') {
    const body = await readBody(req);
    let posts;
    try {
      posts = parseTikTokCsv(body.csv);
    } catch (error) {
      return json(res, 422, { error: error.message });
    }
    if (!posts.length) return json(res, 422, { error: '分析できる投稿がありません' });
    const current = await readMarketingState();
    const platform = ['tiktok', 'youtube'].includes(body.platform) ? body.platform : 'tiktok';
    const marketing = marketingStateFromPosts(posts, current, { source: 'csv', sourceName: String(body.sourceName ?? 'Shorts Analytics CSV'), platform });
    return json(res, 200, { marketing: await saveMarketingState(marketing) });
  }
  if (req.method === 'POST' && url.pathname === '/api/marketing/strategy') {
    const marketing = await readMarketingState();
    marketing.analytics = analyzeTikTokPosts(marketing.posts);
    marketing.strategy = buildGrowthStrategy(marketing.analytics, marketing.posts, { platform: marketing.platform });
    marketing.pipeline = { ...marketing.pipeline, current: 'strategize' };
    return json(res, 200, { marketing: await saveMarketingState(marketing) });
  }
  if (req.method === 'POST' && url.pathname === '/api/marketing/automation') {
    const body = await readBody(req);
    const marketing = await readMarketingState();
    const cadence = [3, 5, 7, 14].includes(Number(body.cadence)) ? Number(body.cadence) : marketing.automation.cadence;
    marketing.automation = {
      ...marketing.automation,
      enabled: body.enabled === true,
      approvalRequired: body.approvalRequired !== false,
      cadence,
      publishWindow: ['07:00–09:00', '12:00–14:00', '19:00–22:00'].includes(body.publishWindow) ? body.publishWindow : marketing.automation.publishWindow,
      nextRunAt: body.enabled === true ? new Date(Date.now() + 60 * 60 * 1000).toISOString() : null,
    };
    return json(res, 200, { marketing: await saveMarketingState(marketing) });
  }
  if (req.method === 'POST' && url.pathname === '/api/marketing/automation/run') {
    const marketing = await readMarketingState();
    let idea = marketing.strategy?.plan?.find((item) => item.status === 'planned');
    if (!idea) {
      marketing.strategy = buildGrowthStrategy(marketing.analytics, marketing.posts, { platform: marketing.platform });
      idea = marketing.strategy.plan[0];
    }
    marketing.strategy.plan = marketing.strategy.plan.map((item) => item.id === idea.id ? { ...item, status: 'brief-ready' } : item);
    marketing.automation.lastRunAt = new Date().toISOString();
    marketing.automation.nextRunAt = marketing.automation.enabled ? new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString() : null;
    marketing.pipeline = { current: 'create', lastIdeaId: idea.id };
    await saveMarketingState(marketing);
    return json(res, 200, { marketing, idea: marketing.strategy.plan.find((item) => item.id === idea.id) });
  }
  if (req.method === 'POST' && url.pathname === '/api/marketing/new') {
    const marketing = startNewMarketingDraft(await readMarketingState());
    await saveMarketingState(marketing);
    return json(res, 200, await marketingApiPayload(marketing, userId));
  }
  if (req.method === 'DELETE' && url.pathname.startsWith('/api/marketing/campaigns/')) {
    let campaignId;
    try {
      campaignId = decodeURIComponent(url.pathname.slice('/api/marketing/campaigns/'.length));
    } catch {
      return json(res, 422, { error: 'キャンペーンIDを読み取れません' });
    }
    try {
      const marketing = removeMarketingCampaign(await readMarketingState(), campaignId);
      await saveMarketingState(marketing);
      return json(res, 200, await marketingApiPayload(marketing, userId));
    } catch (error) {
      return json(res, 404, { error: error.message });
    }
  }
  if (req.method === 'POST' && url.pathname === '/api/marketing/campaigns') {
    const body = await readBody(req);
    const marketing = await readMarketingState();
    let registeredAvatar = null;
    const registeredAvatarId = String(body.registeredAvatarId ?? '');
    if (registeredAvatarId) {
      const library = await platform.service.workspaceLibrary(platform.service.defaultWorkspaceId, userId);
      const element = library.cast.find((item) => item.id === registeredAvatarId);
      if (!element) return json(res, 422, { error: '選択した登録済みアバターが見つかりません' });
      registeredAvatar = {
        id: element.id,
        name: element.name,
        canonicalDescription: element.canonicalDescription,
        referenceStorageKeys: element.referenceStorageKeys ?? [],
        higgsfieldElementId: element.metadata?.higgsfieldElementId ?? null,
      };
    }
    const productImage = marketing.assets?.productImage;
    const avatar = registeredAvatar ? null : marketing.assets?.avatar;
    const characterSheet = marketing.assets?.characterSheet?.status === 'ready' && marketing.assets.characterSheet.avatarAssetId === avatar?.id
      ? marketing.assets.characterSheet
      : null;
    let campaign;
    try {
      campaign = createMarketingCampaign({
        ...body,
        registeredAvatar,
        productImagePath: productImage ? safeMarketingAssetPath(...productImage.path.split('/')) : '',
        avatarPath: avatar ? safeMarketingAssetPath(...avatar.path.split('/')) : '',
        characterSheetPath: characterSheet ? safeMarketingAssetPath(...characterSheet.outputPath.split('/')) : '',
        characterStyle: registeredAvatar ? body.characterStyle : avatar ? (characterSheet?.style || marketing.assets?.characterSheet?.style || body.characterStyle) : '',
      }, { analytics: marketing.analytics });
    } catch (error) {
      return json(res, 422, { error: error.message });
    }
    marketing.campaigns = [campaign, ...(marketing.campaigns ?? []).filter((item) => item.id !== campaign.id)].slice(0, 30);
    marketing.draftActive = false;
    marketing.activeCampaignId = campaign.id;
    const product = { name: campaign.productName, url: campaign.productUrl, promise: campaign.promise, updatedAt: campaign.createdAt };
    marketing.products = [product, ...(marketing.products ?? []).filter((item) => item.url !== product.url || item.name !== product.name)].slice(0, 20);
    await saveMarketingState(marketing);
    return json(res, 201, { ...(await marketingApiPayload(marketing, userId)), campaign });
  }
  if (req.method === 'GET' && url.pathname === '/api/higgsfield/status') {
    const status = await higgsfieldRuntime.status({ connect: true });
    return json(res, 200, {
      configured: status.configured,
      authenticated: status.authenticated,
      connected: status.connected,
      loginRunning: Boolean(higgsfieldLogin),
      account: status.authenticated ? {
        credits: status.account?.credits ?? null,
        subscriptionPlanType: status.account?.subscription_plan_type ?? status.account?.plan ?? null,
      } : null,
      workspaces: (status.workspaces ?? []).map((workspace) => ({
        id: workspace.id,
        name: workspace.name,
        type: workspace.type,
        planType: workspace.plan_type,
        credits: workspace.credits,
        isSelected: workspace.is_selected === true,
      })),
      selectedWorkspaceId: status.selectedWorkspace?.id ?? null,
      error: status.error ?? null,
    });
  }
  if (req.method === 'POST' && url.pathname === '/api/higgsfield/login') {
    return json(res, 202, startHiggsfieldLogin());
  }
  if (req.method === 'POST' && url.pathname === '/api/higgsfield/workspace') {
    const body = await readBody(req);
    const session = await higgsfieldRuntime.session();
    try {
      if (body.workspaceId) await session.selectWorkspace(body.workspaceId);
      else await session.clearWorkspace();
    } finally {
      await session.close();
    }
    return json(res, 200, { ok: true });
  }
  if (req.method === 'GET' && url.pathname === '/api/higgsfield/generations') {
    const session = await higgsfieldRuntime.session();
    try {
      const result = await session.generations({
        type: ['image', 'video', 'audio', '3d'].includes(url.searchParams.get('type')) ? url.searchParams.get('type') : 'video',
        size: url.searchParams.get('size') ?? 25,
        cursor: url.searchParams.get('cursor'),
      });
      return json(res, 200, { items: result?.items ?? [], nextCursor: result?.next_cursor ?? null });
    } finally {
      await session.close();
    }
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
    const projectType = body.projectType === 'singing-mv' ? 'singing-mv' : 'story-video';
    const musicVideo = projectType === 'singing-mv';
    const marketingProject = !musicVideo && Boolean(body.marketingCampaignId || body.marketingVariantId);
    const requestedTargetDuration = marketingProject
      ? Math.max(4, Math.min(30, Number(body.cinemaDuration) || 15))
      : Number(body.cinemaDuration);
    const dialogue = musicVideo || body.dialogue === true;
    const engineMode = body.engine === 'auto' ? 'auto' : 'manual';
    const resolvedEngine = body.engine === 'auto' ? resolveAutoEngine(dialogue, requestedTargetDuration) : String(body.engine);
    if (marketingProject && requestedTargetDuration > ENGINES[resolvedEngine].duration) {
      return json(res, 422, { error: `${requestedTargetDuration}秒の動画には最大${ENGINES[resolvedEngine].duration}秒の${ENGINES[resolvedEngine].model}を使用できません。おまかせ、またはSeedance 2.5を選択してください` });
    }
    let characters;
    try {
      characters = normalizeRequestedCharacters(body.characters);
    } catch (error) {
      return json(res, 422, { error: error.message });
    }
    if (characters.some((character) => character.referenceImagePath)) {
      return json(res, 422, { error: 'ベース画像はプロジェクト作成後にアップロードして紐づけてください' });
    }
    const visualPlanningMode = VISUAL_PLANNING_MODES.includes(String(body.visualPlanningMode))
      ? String(body.visualPlanningMode)
      : 'auto';
    const params = {
      title: String(body.title),
      request: String(body.request),
      style: String(body.style),
      look: String(body.look ?? ''),
      engine: resolvedEngine,
      engineMode,
      dialogue,
      projectType,
      musicVideo,
      masterAudioName: musicVideo ? String(body.masterAudioName ?? '') : '',
      singerImageName: musicVideo ? String(body.singerImageName ?? '') : '',
      mvScope: musicVideo && body.mvScope === 'test' ? 'test' : 'full',
      mvTestStart: Math.max(0, Number(body.mvTestStart ?? 0)),
      mvTestDuration: Math.max(1, Math.min(30, Number(body.mvTestDuration ?? 20))),
      mvCostume: musicVideo ? String(body.mvCostume ?? '') : '',
      mvStage: musicVideo ? String(body.mvStage ?? '') : '',
      mvDirection: musicVideo ? String(body.mvDirection ?? '') : '',
      aspect: String(body.aspect),
      visualPlanningMode,
      storyboardMode: STORYBOARD_MODES.has(body.storyboardMode) ? String(body.storyboardMode) : 'both',
      nativeAudio: musicVideo ? false : body.nativeAudio !== false,
      narration: body.narration === true,
      language: String(body.language ?? '日本語'),
      creditLimit: Number(body.creditLimit ?? 100),
      characters,
      marketingCampaignId: String(body.marketingCampaignId ?? '').slice(0, 160),
      marketingVariantId: String(body.marketingVariantId ?? '').slice(0, 160),
    };
    const requestedCinema = normalizeCinemaConfig({
      mode: musicVideo ? 'cinema-production' : marketingProject ? 'single-generation' : body.productionMode,
      targetDuration: requestedTargetDuration,
      resolution: body.resolution,
      pacing: body.pacing,
      defaultModelAdapter: resolvedEngine,
    }, {
      targetDuration: marketingProject ? requestedTargetDuration : ENGINES[params.engine].duration,
      minTargetDuration: musicVideo ? 1 : marketingProject ? 4 : 15,
      maxTargetDuration: musicVideo ? 3600 : marketingProject ? ENGINES[params.engine].duration : 60,
    });
    params.productionMode = musicVideo ? 'cinema-production' : marketingProject ? 'single-generation' : requestedCinema.mode;
    params.targetDuration = marketingProject || requestedCinema.mode === 'cinema-production' ? requestedCinema.targetDuration : ENGINES[params.engine].duration;
    params.resolution = requestedCinema.resolution;
    params.pacing = requestedCinema.pacing;
    const meta = { ...params, slug, createdAt: new Date().toISOString(), model: ENGINES[params.engine].model, duration: params.targetDuration };
    await scaffoldProject(slug, buildBrief(params), meta);
    await visualPlanningFor(path.join(PROJECTS_DIR, slug), { persist: true, actor: userId });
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
        : action === 'visual-planning' ? 'production.manage'
        : ['assets', 'cinema-library'].includes(action) ? 'asset.write'
          : action === 'ai-requests' && parts[5] === 'authorize' ? 'production.manage'
            : action === 'ai-requests' && (parts[5] === 'cancel' || req.method === 'PATCH') ? 'job.manage'
              : ['run', 'cinema-executions', 'ai-requests'].includes(action) ? 'job.create'
            : 'graph.write';
    platform.service.authorize(state, userId, organizationId, permission);
    if (req.method === 'GET' && parts.length === 3) {
      return json(res, 200, { project: await projectDetail(slug, userId), runPrompt: runPrompt(slug) });
    }
    if (req.method === 'GET' && parts[3] === 'voice-consistency' && parts.length === 4) {
      return json(res, 200, { voiceConsistency: await readVoiceConsistency(slug) });
    }
    if (req.method === 'POST' && parts[3] === 'voice-consistency' && parts.length === 4) {
      if (runningJobs.has(slug) || runningAiEdits.has(slug)) {
        return json(res, 409, { error: '動画生成またはAI編集の実行中は音声設定を変更できません' });
      }
      try {
        const voiceConsistency = await writeVoiceConsistency(slug, await readBody(req));
        return json(res, 200, { ok: true, voiceConsistency });
      } catch (error) {
        return json(res, Number(error.statusCode ?? 422), { error: error.message });
      }
    }
    if (req.method === 'POST' && parts[3] === 'visual-planning' && parts.length === 4) {
      if (runningJobs.has(slug) || runningAiEdits.has(slug)) {
        return json(res, 409, { error: 'AI処理中はビジュアル設計モードを変更できません' });
      }
      const body = await readBody(req);
      const mode = String(body.mode ?? '');
      if (!VISUAL_PLANNING_MODES.includes(mode)) return json(res, 422, { error: 'mode は auto / storyboard / higgsfield-blender のいずれかです' });
      const dir = path.join(PROJECTS_DIR, slug);
      const metaPath = path.join(dir, 'meta.json');
      const meta = (await readJsonIfExists(metaPath)) ?? {};
      if (meta.visualPlanningMode === mode) {
        return json(res, 200, { ok: true, visualPlanning: await visualPlanningFor(dir), approvals: (await readJsonIfExists(path.join(dir, 'approvals.json'))) ?? {} });
      }
      await writeJson(metaPath, { ...meta, visualPlanningMode: mode, visualPlanningUpdatedAt: new Date().toISOString() });
      const decision = await visualPlanningFor(dir, { persist: true, actor: userId, preserveRuntimeFallback: false });
      const approvalsPath = path.join(dir, 'approvals.json');
      const approvals = (await readJsonIfExists(approvalsPath)) ?? { stages: {}, characters: {} };
      const charactersApproved = approvals.stages?.characters?.status === 'approved'
        || Object.values(approvals.characters ?? {}).length > 0 && Object.values(approvals.characters ?? {}).every((item) => item.status === 'approved');
      approvals.stages ??= {};
      approvals.stages.storyboard = { status: charactersApproved ? 'pending' : 'blocked', feedback: '', updatedAt: new Date().toISOString() };
      approvals.storyboard = { ...(approvals.storyboard ?? {}), status: 'pending', feedback: '', updatedAt: new Date().toISOString() };
      await writeJson(approvalsPath, approvals);
      await rm(path.join(dir, '_ui', 'phase5-clearance.json'), { force: true });
      await appendAudit(dir, 'visual-planning.mode-changed', userId, { mode, resolvedMode: decision.resolvedMode, reason: decision.reason });
      await platform.importLegacyProject(slug);
      return json(res, 200, { ok: true, visualPlanning: decision, approvals });
    }
   if (req.method === 'POST' && parts[3] === 'run') {
      const body = await readBody(req);
      const target = String(body.target ?? 'auto');
      const feedback = String(body.feedback ?? '');
      if (target === 'video') return json(res, 409, { error: '動画生成は承認・実測見積り付きの生成実行コンソールから開始してください' });
      const approvals = (await readJsonIfExists(path.join(PROJECTS_DIR, slug, 'approvals.json'))) ?? { characters: {} };
      const requiredPrior = { story: 'brief', characters: 'story', storyboard: 'characters', shotlist: 'storyboard', video: 'storyboard' }[target];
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
      if (!config) return json(res, 422, { error: 'アップロード種別が不正です' });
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
        if (kind === 'audio' || kind === 'voice-reference') {
          const probe = await ffprobeAudio(destination);
          media = { duration: probe.duration, role: kind === 'voice-reference' ? 'voice-reference' : 'master-audio-candidate' };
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
    if (req.method === 'POST' && parts[3] === 'character-inputs' && parts.length === 4) {
      if (runningJobs.has(slug) || runningAiEdits.has(slug)) return json(res, 409, { error: 'AI処理中はキャラクター設定を変更できません' });
      const body = await readBody(req);
      let characters;
      try {
        characters = normalizeRequestedCharacters(body.characters);
      } catch (error) {
        return json(res, 422, { error: error.message });
      }
      const dir = path.join(PROJECTS_DIR, slug);
      const graph = await platform.service.productionGraph(production.id, userId);
      const library = await platform.service.workspaceLibrary(graph.workspace.id, userId);
      const elementsById = new Map(library.cast.map((element) => [element.id, element]));
      const platformState = await platform.store.read();
      for (const character of characters) {
        if (!character.elementId) continue;
        const element = elementsById.get(character.elementId);
        if (!element) return json(res, 422, { error: `${character.name}に指定された登録済みElementが見つかりません` });
        if (!element.canonicalDescription && !localElementImageOf(element, platformState) && !remoteElementImageUrlOf(element)) {
          return json(res, 422, { error: `${element.name}にはカノニカル記述または参照画像が必要です` });
        }
      }
      for (const character of characters) {
        if (!character.referenceImagePath) continue;
        if (!character.referenceImagePath.startsWith('assets/character-references/') || !sourceImageOf(dir, character.referenceImagePath)) {
          return json(res, 422, { error: `${character.name}のベース画像がプロジェクト内に見つかりません` });
        }
      }
      characters = await Promise.all(characters.map(async (character) => {
        if (!character.elementId) return character;
        const element = elementsById.get(character.elementId);
        return {
          ...character,
          description: character.description || element.canonicalDescription,
          referenceImagePath: character.referenceImagePath || await materializeCharacterElementReference(dir, element, platformState),
        };
      }));
      characters = normalizeRequestedCharacters(characters);
      const metaPath = path.join(dir, 'meta.json');
      const meta = (await readJsonIfExists(metaPath)) ?? {};
      const previous = normalizeRequestedCharacters(meta.characters);
      if (JSON.stringify(previous) === JSON.stringify(characters)) return json(res, 200, { ok: true, characters, changed: false });
      const updatedAt = new Date().toISOString();
      const nextMeta = { ...meta, characters, charactersConfiguredAt: updatedAt };
      await writeJson(metaPath, nextMeta);
      await writeFile(path.join(dir, 'brief.md'), buildBrief(nextMeta), 'utf8');
      const approvalsPath = path.join(dir, 'approvals.json');
      const approvals = (await readJsonIfExists(approvalsPath)) ?? { characters: {} };
      approvals.characters = {};
      if (approvals.stages) {
        const storyApproved = approvals.stages.story?.status === 'approved';
        approvals.stages.characters = { status: storyApproved ? 'pending' : 'blocked', feedback: '', updatedAt };
        approvals.stages.storyboard = { status: 'blocked', feedback: '', updatedAt };
      } else {
        approvals.storyboard = { ...(approvals.storyboard ?? {}), status: 'pending', feedback: '', updatedAt };
      }
      await writeJson(approvalsPath, approvals);
      await rm(path.join(dir, '_ui', 'phase5-clearance.json'), { force: true });
      await platform.importLegacyProject(slug);
      return json(res, 200, { ok: true, characters, changed: true });
    }
    if (req.method === 'POST' && parts[3] === 'music-video' && parts[4] === 'separate-vocals') {
      const result = await startVocalSeparation(slug);
      const status = result.ok ? 202 : result.error === 'already-running' ? 409 : result.error === 'audio-runtime-missing' ? 503 : 422;
      const messages = {
        'already-running': 'ボーカル分離はすでに実行中です',
        'audio-runtime-missing': 'ローカル音声分離ランタイムがありません。npm run audio:setup を実行してください',
        'not-a-music-video': '歌唱MVとして設定されていません',
        'master-audio-missing': 'マスター音源が見つかりません',
      };
      return json(res, status, result.ok ? { ok: true, jobId: result.jobId, status: 'separating-vocals' } : { error: messages[result.error] ?? result.error });
    }
    if (req.method === 'POST' && parts[3] === 'music-video' && parts.length === 4) {
      if (runningVocalSeparations.has(slug)) return json(res, 409, { error: 'ボーカル分離中はMV設定を変更できません' });
      const body = await readBody(req);
      const dir = path.join(PROJECTS_DIR, slug);
      const sourceMasterRelative = String(body.masterAudioPath ?? '');
      const sourceVocalRelative = String(body.vocalStemPath ?? '');
      const singerImageRelative = String(body.singerImagePath ?? '');
      const sourceMaster = sourceAudioOf(dir, sourceMasterRelative);
      const sourceVocal = sourceVocalRelative ? sourceAudioOf(dir, sourceVocalRelative) : null;
      const singerImage = sourceImageOf(dir, singerImageRelative);
      if (!sourceMaster) return json(res, 422, { error: 'プロジェクト内のマスター音源を指定してください' });
      if (sourceVocalRelative && !sourceVocal) return json(res, 422, { error: 'ボーカルステムが見つかりません' });
      if (!singerImage) return json(res, 422, { error: 'プロジェクト内の歌手写真を指定してください' });

      try {
        const sourceInfo = await ffprobeAudio(sourceMaster);
        if (sourceVocal) {
          const vocalInfo = await ffprobeAudio(sourceVocal);
          if (Math.abs(Number(vocalInfo.duration) - Number(sourceInfo.duration)) > 0.1) {
            return json(res, 422, { error: 'ボーカルステムとマスター音源の長さが一致しません' });
          }
        }
        const scope = body.scope === 'test' ? 'test' : 'full';
        let masterAudioPath = sourceMasterRelative;
        let vocalStemPath = sourceVocal ? sourceVocalRelative : null;
        let duration = Number(sourceInfo.duration);
        let testStart = 0;
        if (scope === 'test') {
          testStart = Math.max(0, Number(body.testStart ?? 0));
          if (testStart >= duration) return json(res, 422, { error: 'テスト開始位置が音源の終端以降です' });
          duration = Math.min(30, Math.max(1, Number(body.testDuration ?? 20)), duration - testStart);
          const testMasterRelative = 'assets/audio/mv-master-test.wav';
          const testMaster = path.join(dir, testMasterRelative);
          await runFfmpeg([
            '-y', '-ss', String(testStart), '-i', sourceMaster, '-t', String(duration), '-vn',
            '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', testMaster,
          ], null);
          const testInfo = await ffprobeAudio(testMaster);
          duration = Number(testInfo.duration);
          masterAudioPath = testMasterRelative;
          if (sourceVocal) {
            const testVocalRelative = 'assets/audio/mv-vocals-test.wav';
            const testVocal = path.join(dir, testVocalRelative);
            await runFfmpeg([
              '-y', '-ss', String(testStart), '-i', sourceVocal, '-t', String(duration), '-vn',
              '-c:a', 'pcm_s16le', '-ar', '48000', '-ac', '2', testVocal,
            ], null);
            vocalStemPath = testVocalRelative;
          }
        }

        const plan = buildMusicVideoPlan({ duration, masterAudioPath, vocalStemPath });
        const validation = validateMusicVideoPlan(plan);
        if (!validation.ok) return json(res, 422, { error: validation.errors.join(' / ') });

        const metaPath = path.join(dir, 'meta.json');
        const currentMeta = (await readJsonIfExists(metaPath)) ?? {};
        const nextMeta = {
          ...currentMeta,
          projectType: 'singing-mv',
          musicVideo: true,
          musicVideoStatus: vocalStemPath ? 'ready-for-story-development' : 'awaiting-vocal-separation',
          sourceMasterAudioPath: sourceMasterRelative,
          masterAudioPath,
          vocalStemPath,
          singerImagePath: singerImageRelative,
          musicDuration: duration,
          targetDuration: duration,
          mvScope: scope,
          mvTestStart: testStart,
          mvTestDuration: scope === 'test' ? duration : null,
          mvCostume: String(body.costume ?? currentMeta.mvCostume ?? ''),
          mvStage: String(body.stage ?? currentMeta.mvStage ?? ''),
          mvDirection: String(body.direction ?? currentMeta.mvDirection ?? ''),
          productionMode: 'cinema-production',
          nativeAudio: false,
          configuredAt: new Date().toISOString(),
        };
        const currentCinema = (await readJsonIfExists(path.join(dir, 'cinema.json'))) ?? {};
        const cinema = normalizeCinemaConfig({
          ...currentCinema,
          mode: 'cinema-production',
          targetDuration: duration,
          defaultModelAdapter: nextMeta.engine || 'auto',
        }, {
          targetDuration: duration,
          defaultModelAdapter: nextMeta.engine || 'auto',
          minTargetDuration: 1,
          maxTargetDuration: 3600,
        });
        await writeJson(metaPath, nextMeta);
        await writeJson(path.join(dir, 'mv-plan.json'), plan);
        await writeJson(path.join(dir, 'cinema.json'), cinema);
        await writeFile(path.join(dir, 'brief.md'), buildBrief(nextMeta), 'utf-8');
        const approvalsPath = path.join(dir, 'approvals.json');
        const approvals = (await readJsonIfExists(approvalsPath)) ?? { stages: {}, characters: {} };
        const approvalTimestamp = new Date().toISOString();
        approvals.stages ??= {};
        approvals.stages.brief = { status: 'pending', feedback: '', updatedAt: approvalTimestamp };
        for (const stage of ['story', 'characters', 'storyboard']) approvals.stages[stage] = { status: 'blocked', feedback: '', updatedAt: approvalTimestamp };
        approvals.characters = Object.fromEntries(Object.entries(approvals.characters ?? {}).map(([name, character]) => [name, { ...character, status: 'pending', feedback: '', updatedAt: approvalTimestamp }]));
        if (approvals.storyboard) approvals.storyboard = { ...approvals.storyboard, status: 'pending', feedback: '', updatedAt: approvalTimestamp };
        await writeJson(approvalsPath, approvals);
        await rm(path.join(dir, '_ui', 'phase5-clearance.json'), { force: true });
        await platform.importLegacyProject(slug);
        return json(res, 200, {
          ok: true,
          plan,
          meta: nextMeta,
          summary: {
            duration,
            segmentCount: plan.segments.length,
            maxLipSyncSeconds: plan.maxLipSyncSeconds,
            status: nextMeta.musicVideoStatus,
          },
        });
      } catch (error) {
        return json(res, 422, { error: `歌唱MV設定に失敗しました: ${error.message}` });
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
      const marketingProject = Boolean(meta.marketingCampaignId);
      const sourceConfig = body.config ?? body;
      const config = normalizeCinemaConfig(marketingProject ? { ...sourceConfig, mode: 'single-generation' } : sourceConfig, {
        targetDuration: timeline.duration || meta.targetDuration || meta.duration || 30,
        defaultModelAdapter: meta.engine || 'auto',
        minTargetDuration: meta.musicVideo === true ? 1 : marketingProject ? 4 : 15,
        maxTargetDuration: meta.musicVideo === true ? 3600 : marketingProject ? ENGINES[meta.engine]?.duration ?? 30 : 60,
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
    if (req.method === 'POST' && parts[3] === 'cinema-library' && parts[4] === 'higgsfield-sync') {
      const graph = await platform.service.productionGraph(production.id, userId);
      const session = await higgsfieldRuntime.session();
      try {
        const remote = await session.listReferenceElements();
        const synced = await platform.service.syncHiggsfieldElements(graph.workspace.id, remote, userId);
        const library = await platform.service.workspaceLibrary(graph.workspace.id, userId);
        return json(res, 200, { ok: true, synced: synced.length, library });
      } finally {
        await session.close();
      }
    }
    if (req.method === 'POST' && parts[3] === 'cinema-library' && parts.length === 4) {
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
        const meta = (await readJsonIfExists(path.join(PROJECTS_DIR, slug, 'meta.json'))) ?? {};
        if (meta.musicVideo === true && !sourceAudioOf(path.join(PROJECTS_DIR, slug), meta.vocalStemPath)) {
          return json(res, 409, { error: '歌唱MVの動画生成にはボーカルステムが必要です。MV設定で歌声だけの音源を登録するか、ローカル分離を完了してください' });
        }
        await platform.importLegacyProject(slug);
        const production = await platform.service.findProductionByLegacySlug(slug);
        if (!production) return json(res, 409, { error: 'Production Graphへの移行が必要です' });
        const execution = await platform.service.createCinemaExecution(production.id, body, userId);
        const worker = await startHiggsfieldRun(slug, execution.id);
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
        const worker = await startHiggsfieldRun(slug, execution.id);
        return json(res, 200, { ok: true, execution, worker });
      } catch (error) {
        return json(res, Number(error.statusCode ?? 500), { error: error.message });
      }
    }
    if (req.method === 'POST' && parts[3] === 'cinema-executions' && parts[4] && parts[5] === 'resume') {
      try {
        const execution = await platform.service.getCinemaExecution(parts[4], userId);
        if (!['quoting', 'queued', 'generating'].includes(execution.status)) return json(res, 409, { error: `実行 ${execution.status} は再開できません` });
        const worker = await startHiggsfieldRun(slug, execution.id);
        return json(res, 202, { ok: true, execution, worker });
      } catch (error) {
        return json(res, Number(error.statusCode ?? 500), { error: error.message });
      }
    }
    if (req.method === 'POST' && parts[3] === 'cinema-executions' && parts[4] && parts[5] === 'cancel') {
      try {
        const execution = await platform.service.cancelCinemaExecution(parts[4], userId);
        const active = runningJobs.get(slug);
        if (active?.target === 'video') {
          active.abortController?.abort();
          active.proc?.kill('SIGTERM');
        }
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
      const projectDir = path.join(PROJECTS_DIR, slug);
      const current = (await readJsonIfExists(approvalsPath)) ?? { characters: {} };
      const entry = { status, feedback: String(body.feedback ?? ''), updatedAt: new Date().toISOString() };
      if (type === 'stage') {
        const stage = String(body.stage ?? '');
        if (!WORKFLOW_STAGES.includes(stage)) return json(res, 422, { error: '不明な承認ステップです' });
        if (status === 'approved') {
          const ready = await workflowStageReady(path.join(PROJECTS_DIR, slug), stage);
          if (!ready) {
            const planning = stage === 'storyboard' ? await visualPlanningFor(projectDir) : null;
            const suffix = stage === 'storyboard'
              ? planning?.resolvedMode === 'higgsfield-blender'
                ? '（.blend、カメラ/ブロッキング計画、viewportまたはplayblastが必要です）'
                : '（選択した形式の絵コンテ画像と規定尺のカットデータが必要です）'
              : '';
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
        await appendAudit(projectDir, 'approval.updated', userId, {
          scope: stage,
          status,
          feedback: entry.feedback,
          visualPlanningMode: stage === 'storyboard' ? (await visualPlanningFor(projectDir)).resolvedMode : null,
        });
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
      await appendAudit(projectDir, 'approval.updated', userId, {
        scope: type === 'storyboard' ? 'storyboard' : `character:${String(body.name ?? '')}`,
        status,
        feedback: entry.feedback,
      });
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

    if (url.pathname.startsWith('/marketing-assets/')) {
      await authenticate(req);
      const rest = url.pathname.slice('/marketing-assets/'.length).split('/').filter(Boolean).map(decodeURIComponent);
      const assetPath = rest.length > 0 ? safeMarketingAssetPath(...rest) : null;
      if (!assetPath) {
        res.writeHead(400);
        return res.end('bad path');
      }
      return await serveFile(res, assetPath, req.headers.range);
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
    await startHiggsfieldRun(production.legacyProjectSlug, execution.id).catch((error) => {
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

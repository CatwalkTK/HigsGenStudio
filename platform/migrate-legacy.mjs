import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { entity, upsert } from './state.mjs';
import { normalizeCinemaConfig, normalizeSceneCinema } from './cinema.mjs';
import { normalizeVoiceConsistency } from './voice-consistency.mjs';
import { resolveVisualPlanning } from './visual-planning.mjs';

const legacyId = (kind, ...parts) => {
  const digest = createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 24);
  return `legacy_${kind}_${digest}`;
};

const readJson = async (file, fallback) => {
  try {
    return JSON.parse(await readFile(file, 'utf-8'));
  } catch {
    return fallback;
  }
};

const listMedia = async (dir, relativeDir, extensions) => {
  const absolute = path.join(dir, relativeDir);
  try {
    const entries = await readdir(absolute, { withFileTypes: true });
    return Promise.all(entries.filter((entry) => entry.isFile() && extensions.includes(path.extname(entry.name).toLowerCase())).map(async (entry) => {
      const relative = `${relativeDir}/${entry.name}`;
      const info = await stat(path.join(dir, relative));
      return { name: entry.name, path: relative, size: info.size };
    }));
  } catch {
    return [];
  }
};

const inferAssetKind = (relative = '') => {
  if (relative.includes('/character-references/')) return 'character-reference';
  if (relative.includes('/characters/')) return 'character';
  if (relative.includes('/frames/')) return 'storyboard';
  if (relative.includes('/blender-previs/')) return relative.endsWith('.blend') ? 'blender-scene' : 'blender-preview';
  if (relative.includes('/backgrounds/')) return 'background';
  if (relative.includes('/props/')) return 'prop';
  if (relative.includes('/singers/')) return 'singer';
  if (relative.includes('/voice-references/')) return 'voice-reference';
  if (relative.includes('/audio/')) return 'audio';
  if (relative.includes('/clips/') || relative.includes('/videos/') || relative.startsWith('out/')) return 'video';
  return 'file';
};

const projectStorageKey = (slug, relative) => {
  const source = String(relative ?? '').replaceAll('\\', '/').trim();
  if (!source || path.posix.isAbsolute(source)) return null;
  const normalized = path.posix.normalize(source).replace(/^\.\//, '');
  if (!normalized || normalized === '..' || normalized.startsWith('../')) return null;
  return `projects/${slug}/${normalized}`;
};

export class LegacyProjectImporter {
  constructor({ projectsDir, service }) {
    this.projectsDir = projectsDir;
    this.service = service;
  }

  async importAll() {
    let entries = [];
    try {
      entries = await readdir(this.projectsDir, { withFileTypes: true });
    } catch {
      return [];
    }
    const slugs = entries.filter((entry) => entry.isDirectory() && !entry.name.startsWith('.') && !entry.name.startsWith('_')).map((entry) => entry.name).sort();
    const results = [];
    for (const slug of slugs) results.push(await this.importOne(slug));
    return results;
  }

  async importOne(slug) {
    const dir = path.join(this.projectsDir, slug);
    const meta = await readJson(path.join(dir, 'meta.json'), {});
    const timeline = await readJson(path.join(dir, 'timeline.json'), { scenes: [] });
    const approvals = await readJson(path.join(dir, 'approvals.json'), {});
    const manifest = await readJson(path.join(dir, '_ui', 'assets.json'), []);
    const ledger = await readJson(path.join(dir, 'ledger.json'), []);
    const cinemaSource = await readJson(path.join(dir, 'cinema.json'), {});
    const voiceSource = await readJson(path.join(dir, '_ui', 'voice-consistency.json'), {});
    const visualPlanningSource = await readJson(path.join(dir, '_ui', 'visual-planning.json'), null);
    const blenderPlan = await readJson(path.join(dir, 'blender-plan.json'), null);
    const discovered = (await Promise.all([
      listMedia(dir, 'assets/characters', ['.png', '.jpg', '.jpeg', '.webp']),
      listMedia(dir, 'assets/character-references', ['.png', '.jpg', '.jpeg', '.webp']),
      listMedia(dir, 'assets/frames', ['.png', '.jpg', '.jpeg', '.webp', '.svg']),
      listMedia(dir, 'assets/blender-previs', ['.blend', '.png', '.jpg', '.jpeg', '.webp', '.mp4', '.mov', '.webm']),
      listMedia(dir, 'assets/clips', ['.mp4', '.mov', '.webm']),
      listMedia(dir, 'assets/backgrounds', ['.png', '.jpg', '.jpeg', '.webp']),
      listMedia(dir, 'assets/props', ['.png', '.jpg', '.jpeg', '.webp']),
      listMedia(dir, 'assets/singers', ['.png', '.jpg', '.jpeg', '.webp']),
      listMedia(dir, 'assets/videos', ['.mp4', '.mov', '.m4v', '.webm']),
      listMedia(dir, 'assets/audio', ['.mp3', '.wav', '.m4a', '.aac', '.flac']),
      listMedia(dir, 'assets/voice-references', ['.mp3', '.wav', '.m4a', '.aac', '.flac']),
      listMedia(dir, 'out', ['.mp4', '.mov', '.webm']),
    ])).flat();
    const storyboardStartImage = discovered
      .filter((item) => item.path.startsWith('assets/frames/') && !path.basename(item.path).startsWith('._') && !/^storyboard-sheet\./i.test(path.basename(item.path)))
      .sort((left, right) => left.path.localeCompare(right.path, 'en', { numeric: true }))[0] ?? null;
    const requiresStoryboardStartImage = Boolean(meta.marketingCampaignId) && ['image', 'both'].includes(meta.storyboardMode);
    const productionId = legacyId('production', slug);
    const sequenceId = legacyId('sequence', slug, 'primary');
    const managedBy = 'legacy-project-import';
    const marketingSingle = Boolean(meta.marketingCampaignId);
    const cinema = normalizeCinemaConfig(marketingSingle ? { ...cinemaSource, mode: 'single-generation' } : cinemaSource, {
      targetDuration: meta.targetDuration ?? meta.duration ?? timeline.duration ?? 30,
      defaultModelAdapter: meta.engine ?? 'auto',
      minTargetDuration: meta.musicVideo === true ? 1 : marketingSingle ? 4 : 15,
      maxTargetDuration: meta.musicVideo === true ? 3600 : marketingSingle ? 30 : 60,
    });
    const visualPlanning = visualPlanningSource ?? resolveVisualPlanning({ mode: meta.visualPlanningMode }, {
      request: meta.request,
      style: meta.style,
      productionMode: meta.productionMode,
      musicVideo: meta.musicVideo === true,
      marketingCampaignId: meta.marketingCampaignId,
    });

    return this.service.store.transaction((state) => {
      upsert(state, 'productions', entity(productionId, {
        workspaceId: this.service.defaultWorkspaceId,
        title: String(meta.title ?? slug),
        status: 'active',
        style: meta.style ?? null,
        targetDuration: cinema.targetDuration,
        legacyProjectSlug: slug,
        metadata: {
          engine: meta.engine ?? null,
          model: meta.model ?? null,
          aspect: meta.aspect ?? null,
          nativeAudio: meta.nativeAudio !== false,
          genre: meta.genre ?? 'auto',
          bitrateMode: meta.bitrateMode ?? 'standard',
          characters: Array.isArray(meta.characters) ? structuredClone(meta.characters) : [],
          voiceConsistency: normalizeVoiceConsistency(voiceSource, { characters: meta.characters ?? [] }),
          creditLimit: Number(meta.creditLimit ?? 100),
          sourcePath: `projects/${slug}`,
          cinema,
          visualPlanning,
          blenderPlan: blenderPlan ? structuredClone(blenderPlan) : null,
          marketingCampaignId: meta.marketingCampaignId ?? null,
          marketingVariantId: meta.marketingVariantId ?? null,
          productImagePath: projectStorageKey(slug, meta.productImagePath),
          storyboardStartImagePath: storyboardStartImage
            ? projectStorageKey(slug, storyboardStartImage.path)
            : requiresStoryboardStartImage ? projectStorageKey(slug, 'assets/frames/cut-01.png') : null,
          musicVideo: meta.musicVideo === true,
          masterAudioPath: meta.masterAudioPath ? `projects/${slug}/${meta.masterAudioPath}` : null,
          vocalStemPath: meta.vocalStemPath ? `projects/${slug}/${meta.vocalStemPath}` : null,
          singerImagePath: meta.singerImagePath ? `projects/${slug}/${meta.singerImagePath}` : null,
          mvCostume: meta.mvCostume ?? '',
          mvStage: meta.mvStage ?? '',
          mvDirection: meta.mvDirection ?? '',
        },
        managedBy,
      }));

      const oldSequenceIds = new Set(state.sequences.filter((item) => item.productionId === productionId && item.managedBy === managedBy).map((item) => item.id));
      const oldSceneIds = new Set(state.scenes.filter((item) => oldSequenceIds.has(item.sequenceId) && item.managedBy === managedBy).map((item) => item.id));
      const oldShotIds = new Set(state.shots.filter((item) => oldSceneIds.has(item.sceneId) && item.managedBy === managedBy).map((item) => item.id));
      state.sequences = state.sequences.filter((item) => !(item.productionId === productionId && item.managedBy === managedBy));
      state.scenes = state.scenes.filter((item) => !(oldSequenceIds.has(item.sequenceId) && item.managedBy === managedBy));
      state.shots = state.shots.filter((item) => !(oldSceneIds.has(item.sceneId) && item.managedBy === managedBy));
      state.takes = state.takes.filter((item) => !(oldShotIds.has(item.shotId) && item.managedBy === managedBy));
      state.assets = state.assets.filter((item) => !(item.productionId === productionId && item.managedBy === managedBy));
      state.approvals = state.approvals.filter((item) => !(item.productionId === productionId && item.managedBy === managedBy));

      state.sequences.push(entity(sequenceId, {
        productionId,
        name: 'Primary Storyline',
        order: 0,
        status: 'active',
        duration: Number(timeline.duration ?? meta.duration ?? 0),
        metadata: { fps: timeline.fps ?? 24 },
        managedBy,
      }));

      for (const [index, sourceScene] of (timeline.scenes ?? []).entries()) {
        const sceneKey = String(sourceScene.id ?? index + 1);
        const sceneId = legacyId('scene', slug, sceneKey);
        const shotId = legacyId('shot', slug, sceneKey, 'primary');
        const takeId = legacyId('take', slug, sceneKey, String(sourceScene.takeId ?? sourceScene.source?.asset ?? 'source'));
        state.scenes.push(entity(sceneId, {
          sequenceId,
          name: String(sourceScene.name ?? `Scene ${index + 1}`),
          order: Number(sourceScene.order ?? index),
          duration: Number(sourceScene.duration ?? 0),
          status: sourceScene.approval === 'approved' ? 'approved' : 'planned',
          metadata: { legacySceneId: sourceScene.id ?? null, transition: sourceScene.transition ?? null },
          managedBy,
        }));
        state.shots.push(entity(shotId, {
          sceneId,
          name: `Shot ${index + 1}`,
          order: 0,
          duration: Number(sourceScene.duration ?? 0),
          status: sourceScene.approval === 'approved' ? 'approved' : 'planned',
          metadata: {
            camera: sourceScene.camera ?? '',
            action: sourceScene.action ?? '',
            dialogue: sourceScene.dialogue ?? '',
            prompt: sourceScene.prompt ?? '',
            references: sourceScene.references ?? null,
            cinema: normalizeSceneCinema(sourceScene.cinema ?? {}, cinema),
            blender: sourceScene.blender ?? null,
          },
          managedBy,
        }));
        if (sourceScene.source?.asset) {
          state.takes.push(entity(takeId, {
            shotId,
            name: sourceScene.takeId ? String(sourceScene.takeId) : 'Current edit source',
            order: 0,
            duration: Number(sourceScene.sourceDuration ?? sourceScene.duration ?? 0),
            status: 'selected',
            metadata: { source: sourceScene.source, transform: sourceScene.transform ?? null, crop: sourceScene.crop ?? null, audio: sourceScene.audio ?? null },
            managedBy,
          }));
        }
      }

      const assetMap = new Map();
      for (const item of [...discovered, ...manifest]) {
        const storageKey = String(item.path ?? '');
        if (!storageKey) continue;
        assetMap.set(storageKey, { ...item, path: storageKey });
      }
      for (const [name, character] of Object.entries(approvals.characters ?? {})) {
        if (character.image) assetMap.set(character.image, { name, path: character.image, jobId: character.job_id ?? null });
      }
      for (const item of assetMap.values()) {
        state.assets.push(entity(legacyId('asset', slug, item.path), {
          productionId,
          kind: item.kind ?? inferAssetKind(item.path),
          name: String(item.name ?? path.basename(item.path)),
          storageProvider: 'local-project',
          storageKey: `projects/${slug}/${item.path}`,
          mime: item.mime ?? null,
          size: Number.isFinite(item.size) ? Number(item.size) : null,
          metadata: { width: item.width ?? null, height: item.height ?? null, duration: item.duration ?? null, jobId: item.jobId ?? item.job_id ?? null },
          managedBy,
        }));
      }

      for (const [name, character] of Object.entries(approvals.characters ?? {})) {
        upsert(state, 'castProfiles', entity(legacyId('cast', slug, name), {
          workspaceId: this.service.defaultWorkspaceId,
          name,
          canonicalDescription: String(character.canonicalDescription ?? ''),
          referenceAssetIds: character.image ? [legacyId('asset', slug, character.image)] : [],
          referenceStorageKeys: character.image ? [`projects/${slug}/${character.image}`] : [],
          metadata: { sourceProductionId: productionId, jobId: character.job_id ?? null, approvalStatus: character.status ?? 'pending' },
          managedBy,
        }));
      }
      for (const item of assetMap.values()) {
        if (inferAssetKind(item.path) !== 'background') continue;
        upsert(state, 'locations', entity(legacyId('location', slug, item.path), {
          workspaceId: this.service.defaultWorkspaceId,
          name: String(item.name ?? path.basename(item.path)),
          canonicalDescription: '',
          referenceAssetIds: [legacyId('asset', slug, item.path)],
          referenceStorageKeys: [`projects/${slug}/${item.path}`],
          metadata: { sourceProductionId: productionId },
          managedBy,
        }));
      }

      const stageEntries = approvals.stages
        ? Object.entries(approvals.stages)
        : [['characters', { status: Object.values(approvals.characters ?? {}).length > 0 && Object.values(approvals.characters ?? {}).every((item) => item.status === 'approved') ? 'approved' : 'pending' }], ['storyboard', approvals.storyboard ?? { status: 'pending' }]];
      for (const [stage, approval] of stageEntries) {
        state.approvals.push(entity(legacyId('approval', slug, stage), {
          productionId,
          scopeType: 'stage',
          scopeId: stage,
          status: String(approval.status ?? 'pending'),
          feedback: String(approval.feedback ?? ''),
          reviewedAt: approval.updatedAt ?? null,
          managedBy,
        }));
      }

      const production = state.productions.find((item) => item.id === productionId);
      production.metadata = { ...production.metadata, ledgerEntries: ledger.length, importedAt: new Date().toISOString() };
      return {
        slug,
        productionId,
        sequences: 1,
        scenes: (timeline.scenes ?? []).length,
        assets: assetMap.size,
        castProfiles: Object.keys(approvals.characters ?? {}).length,
        locations: [...assetMap.values()].filter((item) => inferAssetKind(item.path) === 'background').length,
        approvals: stageEntries.length,
      };
    });
  }
}

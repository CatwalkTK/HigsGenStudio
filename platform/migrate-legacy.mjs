import { createHash } from 'node:crypto';
import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { entity, upsert } from './state.mjs';
import { normalizeCinemaConfig, normalizeSceneCinema } from './cinema.mjs';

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
  if (relative.includes('/characters/')) return 'character';
  if (relative.includes('/frames/')) return 'storyboard';
  if (relative.includes('/backgrounds/')) return 'background';
  if (relative.includes('/props/')) return 'prop';
  if (relative.includes('/audio/')) return 'audio';
  if (relative.includes('/clips/') || relative.includes('/videos/') || relative.startsWith('out/')) return 'video';
  return 'file';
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
    const discovered = (await Promise.all([
      listMedia(dir, 'assets/characters', ['.png', '.jpg', '.jpeg', '.webp']),
      listMedia(dir, 'assets/frames', ['.png', '.jpg', '.jpeg', '.webp', '.svg']),
      listMedia(dir, 'assets/clips', ['.mp4', '.mov', '.webm']),
      listMedia(dir, 'assets/backgrounds', ['.png', '.jpg', '.jpeg', '.webp']),
      listMedia(dir, 'assets/props', ['.png', '.jpg', '.jpeg', '.webp']),
      listMedia(dir, 'assets/videos', ['.mp4', '.mov', '.m4v', '.webm']),
      listMedia(dir, 'assets/audio', ['.mp3', '.wav']),
      listMedia(dir, 'out', ['.mp4', '.mov', '.webm']),
    ])).flat();
    const productionId = legacyId('production', slug);
    const sequenceId = legacyId('sequence', slug, 'primary');
    const managedBy = 'legacy-project-import';
    const cinema = normalizeCinemaConfig(cinemaSource, {
      targetDuration: meta.duration ?? timeline.duration ?? 30,
      defaultModelAdapter: meta.engine ?? 'auto',
    });

    return this.service.store.transaction((state) => {
      upsert(state, 'productions', entity(productionId, {
        workspaceId: this.service.defaultWorkspaceId,
        title: String(meta.title ?? slug),
        status: 'active',
        style: meta.style ?? null,
        targetDuration: cinema.targetDuration,
        legacyProjectSlug: slug,
        metadata: { engine: meta.engine ?? null, model: meta.model ?? null, aspect: meta.aspect ?? null, creditLimit: Number(meta.creditLimit ?? 100), sourcePath: `projects/${slug}`, cinema },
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

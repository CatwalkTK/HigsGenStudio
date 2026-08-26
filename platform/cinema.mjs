export const CINEMA_RESOLUTIONS = {
  '1080p': { width: 1920, height: 1080, label: 'Full HD' },
  '4k': { width: 3840, height: 2160, label: '4K Delivery' },
};

export const PACING_PRESETS = {
  'single-shot': { label: 'Single Shot', secondsPerShot: 60, energy: 1, description: '切らずに芝居とカメラで見せる' },
  calm: { label: 'Calm', secondsPerShot: 8, energy: 2, description: '長めの呼吸と静かな画面遷移' },
  dynamic: { label: 'Dynamic', secondsPerShot: 4, energy: 3, description: '物語を明快に進める標準テンポ' },
  chaotic: { label: 'Chaotic', secondsPerShot: 2, energy: 4, description: '短いカットと強い運動量' },
};

export const CAMERA_BODIES = {
  'cinema-digital': 'Cinema Digital — clean latitude',
  'large-format': 'Large Format — shallow depth and scale',
  '35mm-film': '35mm Film — organic grain and highlight rolloff',
  '16mm-film': '16mm Film — tactile documentary texture',
};

export const FOCAL_LENGTHS = [18, 24, 28, 35, 50, 65, 85, 100, 135];
export const SHOT_SIZES = ['ECU', 'CU', 'MCU', 'MS', 'FS', 'WS', 'EWS'];
export const CAMERA_MOVEMENTS = ['locked', 'dolly-in', 'dolly-out', 'pan', 'tilt', 'tracking', 'orbit', 'crane', 'handheld', 'drone'];
export const SCREEN_DIRECTIONS = ['neutral', 'left-to-right', 'right-to-left'];
export const MODEL_ADAPTER_IDS = ['auto', 'seedance-2', 'seedance-2.5', 'minimax-h3'];

const choice = (value, allowed, fallback) => allowed.includes(value) ? value : fallback;
const finite = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
const stringList = (value, limit = 16) => Array.isArray(value) ? [...new Set(value.map(String).filter(Boolean))].slice(0, limit) : [];

export const pacingPlan = (pacing, targetDuration) => {
  const preset = PACING_PRESETS[pacing] ?? PACING_PRESETS.dynamic;
  const duration = Math.max(1, Math.min(60, finite(targetDuration, 30)));
  const recommendedShots = pacing === 'single-shot' ? 1 : Math.max(1, Math.round(duration / preset.secondsPerShot));
  const tolerance = pacing === 'chaotic' ? 0.75 : pacing === 'calm' ? 2 : 1;
  return {
    id: pacing in PACING_PRESETS ? pacing : 'dynamic',
    ...preset,
    targetDuration: duration,
    recommendedShots,
    shotDurationRange: [Math.max(0.8, preset.secondsPerShot - tolerance), Math.min(duration, preset.secondsPerShot + tolerance)],
  };
};

export const normalizeCamera = (input = {}, fallback = {}) => ({
  body: choice(String(input.body ?? fallback.body ?? ''), Object.keys(CAMERA_BODIES), 'cinema-digital'),
  shotSize: choice(String(input.shotSize ?? fallback.shotSize ?? ''), SHOT_SIZES, 'MS'),
  focalLength: choice(finite(input.focalLength, fallback.focalLength ?? 35), FOCAL_LENGTHS, 35),
  aperture: Math.max(1.2, Math.min(16, finite(input.aperture, fallback.aperture ?? 2.8))),
  movement: choice(String(input.movement ?? fallback.movement ?? ''), CAMERA_MOVEMENTS, 'locked'),
  motionIntensity: Math.max(0, Math.min(100, finite(input.motionIntensity, fallback.motionIntensity ?? 25))),
  screenDirection: choice(String(input.screenDirection ?? fallback.screenDirection ?? ''), SCREEN_DIRECTIONS, 'neutral'),
});

export const normalizeCinemaConfig = (input = {}, defaults = {}) => {
  const targetDuration = Math.max(15, Math.min(60, finite(input.targetDuration, defaults.targetDuration ?? 30)));
  const pacing = choice(String(input.pacing ?? defaults.pacing ?? ''), Object.keys(PACING_PRESETS), 'dynamic');
  return {
    version: 1,
    mode: choice(String(input.mode ?? defaults.mode ?? ''), ['single-generation', 'cinema-production'], 'single-generation'),
    resolution: choice(String(input.resolution ?? defaults.resolution ?? ''), Object.keys(CINEMA_RESOLUTIONS), '4k'),
    targetDuration,
    pacing,
    defaultModelAdapter: choice(String(input.defaultModelAdapter ?? defaults.defaultModelAdapter ?? ''), MODEL_ADAPTER_IDS, 'auto'),
    defaultCamera: normalizeCamera(input.defaultCamera, defaults.defaultCamera),
    continuity: {
      identityLock: input.continuity?.identityLock !== false,
      wardrobeLock: input.continuity?.wardrobeLock !== false,
      locationLock: input.continuity?.locationLock !== false,
      lightingLock: input.continuity?.lightingLock !== false,
      axis180Lock: input.continuity?.axis180Lock !== false,
    },
    pacingPlan: pacingPlan(pacing, targetDuration),
  };
};

export const normalizeSceneCinema = (input = {}, productionConfig = {}) => ({
  modelAdapter: choice(String(input.modelAdapter ?? ''), MODEL_ADAPTER_IDS, productionConfig.defaultModelAdapter ?? 'auto'),
  camera: normalizeCamera(input.camera, productionConfig.defaultCamera),
  castIds: stringList(input.castIds, 8),
  locationId: input.locationId ? String(input.locationId) : null,
  continuityNote: String(input.continuityNote ?? '').slice(0, 2000),
});

export const compileCameraDirective = (sceneCinema, productionConfig, context = {}) => {
  const camera = normalizeCamera(sceneCinema?.camera, productionConfig.defaultCamera);
  const continuity = productionConfig.continuity ?? {};
  const locks = [
    continuity.identityLock && 'identity',
    continuity.wardrobeLock && 'wardrobe',
    continuity.locationLock && 'location geometry',
    continuity.lightingLock && 'lighting direction',
    continuity.axis180Lock && '180-degree screen axis',
  ].filter(Boolean);
  const directive = [
    `${camera.shotSize} on ${CAMERA_BODIES[camera.body]}, ${camera.focalLength}mm at f/${camera.aperture}`,
    `${camera.movement} camera movement, motion intensity ${camera.motionIntensity}/100`,
    `screen direction ${camera.screenDirection}`,
    context.location?.canonicalDescription ? `location lock: ${context.location.canonicalDescription}` : '',
    context.cast?.length ? `cast lock: ${context.cast.map((item) => item.name).join(', ')}` : '',
    locks.length ? `continuity locks: ${locks.join(', ')}` : '',
    sceneCinema?.continuityNote ? `continuity note: ${sceneCinema.continuityNote}` : '',
  ].filter(Boolean).join('. ');

  const warnings = [];
  if (camera.focalLength >= 100 && ['handheld', 'orbit', 'drone'].includes(camera.movement) && camera.motionIntensity > 55) {
    warnings.push('長焦点と強いカメラ移動の組み合わせは画面崩れを起こしやすいため、運動量を下げてください');
  }
  if (camera.shotSize === 'ECU' && ['drone', 'crane'].includes(camera.movement)) {
    warnings.push('ECUと大規模カメラ移動が矛盾しています');
  }
  if (!sceneCinema?.locationId && continuity.locationLock) warnings.push('ロケーション固定が有効ですが、シーンにLocationが未指定です');
  if (!(sceneCinema?.castIds?.length) && context.hasDialogue && continuity.identityLock) warnings.push('セリフがあるショットにCastが未指定です');
  return { camera, directive, warnings };
};

export const createCinemaPlan = ({ production, sequences, config: inputConfig, models, castProfiles = [], locations = [] }) => {
  const config = normalizeCinemaConfig(inputConfig, { targetDuration: production.targetDuration });
  const castsById = new Map(castProfiles.map((item) => [item.id, item]));
  const locationsById = new Map(locations.map((item) => [item.id, item]));
  const shots = sequences.flatMap((sequence) => sequence.scenes.flatMap((scene) => scene.shots.map((shot) => ({ sequence, scene, shot }))));
  const productionHasDialogue = shots.some(({ shot }) => /dialogue|セリフ|「.+」/i.test(String(shot.metadata?.dialogue ?? '')));
  const masterEstimate = config.mode === 'single-generation'
    ? models.estimate(config.defaultModelAdapter, { dialogue: productionHasDialogue })
    : null;
  let totalEstimatedCredits = 0;
  const plannedShots = shots.map(({ sequence, scene, shot }, index) => {
    const sceneCinema = normalizeSceneCinema(shot.metadata?.cinema ?? {}, config);
    const hasDialogue = /dialogue|セリフ|「.+」/i.test(String(shot.metadata?.dialogue ?? ''));
    const requestedAdapterId = config.mode === 'single-generation' ? config.defaultModelAdapter : sceneCinema.modelAdapter;
    const routingDialogue = config.mode === 'single-generation' ? productionHasDialogue : hasDialogue;
    const estimate = models.estimate(requestedAdapterId, { dialogue: routingDialogue });
    const maxDuration = models.resolve(requestedAdapterId, { dialogue: routingDialogue }).describe().capabilities.maxDuration;
    const segmentCount = config.mode === 'single-generation' ? 1 : Math.max(1, Math.ceil(Number(shot.duration ?? 0) / maxDuration));
    const estimatedCredits = config.mode === 'single-generation' ? 0 : Number(estimate.estimatedCredits ?? 0) * segmentCount;
    totalEstimatedCredits += estimatedCredits;
    const cast = sceneCinema.castIds.map((id) => castsById.get(id)).filter(Boolean);
    const location = sceneCinema.locationId ? locationsById.get(sceneCinema.locationId) : null;
    const camera = compileCameraDirective(sceneCinema, config, { cast, location, hasDialogue });
    return {
      order: index,
      sequenceId: sequence.id,
      sceneId: scene.id,
      legacySceneId: scene.metadata?.legacySceneId ?? null,
      shotId: shot.id,
      name: shot.name,
      duration: Number(shot.duration ?? 0),
      requestedAdapterId,
      resolvedAdapterId: estimate.resolvedAdapterId,
      model: estimate.model,
      segmentCount,
      estimatedCredits,
      maxDuration,
      prompt: String(shot.metadata?.prompt ?? ''),
      dialogue: String(shot.metadata?.dialogue ?? ''),
      action: String(shot.metadata?.action ?? ''),
      castIds: sceneCinema.castIds,
      locationId: sceneCinema.locationId,
      camera: camera.camera,
      cameraDirective: camera.directive,
      warnings: camera.warnings,
    };
  });
  if (config.mode === 'single-generation') totalEstimatedCredits = Number(masterEstimate.estimatedCredits ?? 0);
  const actualDuration = sequences.reduce((total, sequence) => total + Number(sequence.duration ?? 0), 0);
  const warnings = plannedShots.flatMap((shot) => shot.warnings.map((warning) => `Shot ${shot.order + 1}: ${warning}`));
  if (Math.abs(actualDuration - config.targetDuration) > 0.25) warnings.unshift(`実尺 ${actualDuration.toFixed(1)}秒と目標尺 ${config.targetDuration.toFixed(1)}秒が一致していません`);
  if (plannedShots.length !== config.pacingPlan.recommendedShots) warnings.unshift(`${config.pacingPlan.label}推奨 ${config.pacingPlan.recommendedShots}ショットに対して現在 ${plannedShots.length}ショットです`);
  return {
    version: 1,
    productionId: production.id,
    mode: config.mode,
    generationCount: config.mode === 'single-generation' ? 1 : plannedShots.reduce((total, shot) => total + shot.segmentCount, 0),
    masterAdapter: masterEstimate ? {
      requestedAdapterId: masterEstimate.requestedAdapterId,
      resolvedAdapterId: masterEstimate.resolvedAdapterId,
      model: masterEstimate.model,
    } : null,
    resolution: CINEMA_RESOLUTIONS[config.resolution],
    resolutionId: config.resolution,
    targetDuration: config.targetDuration,
    actualDuration,
    pacing: config.pacingPlan,
    shotCount: plannedShots.length,
    totalEstimatedCredits: Math.round(totalEstimatedCredits * 1000) / 1000,
    requiresLiveQuote: plannedShots.length > 0,
    warnings,
    shots: plannedShots,
    masterPrompt: plannedShots.map((shot) => [
      `Shot ${shot.order + 1} / ${shot.duration}s`,
      shot.prompt,
      shot.action && `Action: ${shot.action}`,
      shot.dialogue && `Dialogue: ${shot.dialogue}`,
      shot.cameraDirective,
    ].filter(Boolean).join('\n')).join('\n\n'),
  };
};

export const cinemaCapabilities = () => ({
  resolutions: CINEMA_RESOLUTIONS,
  pacing: PACING_PRESETS,
  cameraBodies: CAMERA_BODIES,
  focalLengths: FOCAL_LENGTHS,
  shotSizes: SHOT_SIZES,
  movements: CAMERA_MOVEMENTS,
  screenDirections: SCREEN_DIRECTIONS,
  modelAdapters: MODEL_ADAPTER_IDS,
  maxProductionDuration: 60,
});

export const EXECUTION_ACTIVE_STATUSES = ['quoting', 'needs-approval', 'queued', 'generating', 'rendering'];
export const EXECUTION_TERMINAL_STATUSES = ['succeeded', 'failed', 'cancelled'];
export const TASK_STATUSES = ['awaiting-quote', 'quoted', 'queued', 'running', 'succeeded', 'failed', 'cancelled'];

const finite = (value, fallback = 0) => Number.isFinite(Number(value)) ? Number(value) : fallback;

export const approvalGate = (approvals = []) => {
  const statusByScope = new Map(approvals.map((item) => [item.scopeId, item.status]));
  const modern = statusByScope.has('brief') || statusByScope.has('story');
  const required = modern ? ['brief', 'story', 'characters', 'storyboard'] : ['characters', 'storyboard'];
  const missing = required.filter((scope) => statusByScope.get(scope) !== 'approved');
  return { ready: missing.length === 0, required, missing };
};

const taskPayload = (plan, shot, segmentIndex, duration) => {
  const audioStart = Number(shot?.timelineStart ?? 0) + segmentIndex * Number(shot?.maxDuration ?? duration);
  return ({
  planVersion: plan.version,
  mode: plan.mode,
  shotId: shot?.shotId ?? null,
  sceneId: shot?.sceneId ?? null,
  legacySceneId: shot?.legacySceneId ?? null,
  shotOrder: shot?.order ?? 0,
  segmentIndex,
  adapterId: shot?.resolvedAdapterId ?? plan.masterAdapter?.resolvedAdapterId,
  requestedAdapterId: shot?.requestedAdapterId ?? plan.masterAdapter?.requestedAdapterId,
  model: shot?.model ?? plan.masterAdapter?.model,
  duration,
  prompt: shot ? [shot.prompt, shot.cameraDirective].filter(Boolean).join('\n\n') : plan.masterPrompt,
  aspectRatio: plan.aspectRatio ?? 'auto',
  resolutionId: plan.resolutionId ?? '1080p',
  generateAudio: (shot?.model ?? plan.masterAdapter?.model) === 'minimax_h3' ? false : plan.generateAudio !== false,
  genre: plan.genre ?? 'auto',
  bitrateMode: plan.bitrateMode ?? 'standard',
  mode: (shot?.model ?? plan.masterAdapter?.model) === 'seedance_2_0' ? 'std' : null,
  referenceInputs: shot?.referenceInputs ?? plan.masterReferenceInputs ?? [],
  voiceProfileIds: shot?.voiceProfileIds ?? [...new Set(plan.shots.flatMap((item) => item.voiceProfileIds ?? []))],
  dialogue: shot?.dialogue ?? plan.shots.map((item) => item.dialogue).filter(Boolean).join('\n'),
  language: plan.language ?? '',
  action: shot?.action ?? plan.shots.map((item) => item.action).filter(Boolean).join('\n'),
  camera: shot?.camera ?? null,
  blenderPrevis: shot
    ? shot.blenderPrevis ?? null
    : plan.shots.some((item) => item.blenderPrevis)
      ? plan.shots.map((item) => item.blenderPrevis).filter(Boolean)
      : null,
  castIds: shot?.castIds ?? [...new Set(plan.shots.flatMap((item) => item.castIds ?? []))],
  locationId: shot?.locationId ?? null,
  locationIds: shot ? (shot.locationId ? [shot.locationId] : []) : [...new Set(plan.shots.map((item) => item.locationId).filter(Boolean))],
  musicVideo: plan.musicVideo === true,
  masterAudioPath: plan.masterAudioPath ?? null,
  vocalStemPath: plan.vocalStemPath ?? null,
  singerImagePath: plan.singerImagePath ?? null,
  mvCostume: plan.mvCostume ?? '',
  mvStage: plan.mvStage ?? '',
  mvDirection: plan.mvDirection ?? '',
  lipSyncPolicy: plan.musicVideo === true ? {
    dedicated: true,
    maxSegmentSeconds: 30,
    audioStart,
    audioEnd: audioStart + duration,
    vocalStemPath: plan.vocalStemPath ?? null,
    seedanceAudioReferencePurpose: 'rhythm-only',
    performanceGenerateAudio: false,
    generatedSegmentAudio: 'discard',
  } : null,
  creditGuard: { operation: 'estimate_video_cost', useUnlim: false },
  ledgerRequired: true,
  });
};

export const buildGenerationTasks = (plan) => {
  if (plan.mode === 'single-generation') {
    return [{
      type: 'generate-master',
      order: 0,
      estimatedCredits: finite(plan.totalEstimatedCredits),
      payload: taskPayload(plan, null, 0, plan.targetDuration),
    }];
  }
  let order = 0;
  return plan.shots.flatMap((shot) => {
    let remaining = finite(shot.duration);
    return Array.from({ length: shot.segmentCount }, (_, segmentIndex) => {
      const duration = Math.min(finite(shot.maxDuration, remaining), remaining);
      remaining = Math.max(0, remaining - duration);
      return {
        type: 'generate-shot',
        order: order++,
        estimatedCredits: finite(shot.estimatedCredits) / Math.max(1, shot.segmentCount),
        payload: taskPayload(plan, shot, segmentIndex, duration),
      };
    });
  });
};

export const summarizeExecution = (execution, tasks) => {
  const generationTasks = tasks.filter((task) => task.type.startsWith('generate-'));
  const renderTask = tasks.find((task) => task.type === 'render-final') ?? null;
  const quoted = generationTasks.filter((task) => task.quote?.live === true);
  const completed = generationTasks.filter((task) => task.status === 'succeeded');
  const quotedCredits = quoted.reduce((total, task) => total + finite(task.quote?.credits), 0);
  const actualCredits = completed.reduce((total, task) => total + finite(task.result?.credits), 0);
  return {
    ...execution,
    quoteProgress: { completed: quoted.length, total: generationTasks.length },
    generationProgress: { completed: completed.length, total: generationTasks.length },
    quotedCredits: Math.round(quotedCredits * 1000) / 1000,
    actualCredits: Math.round(actualCredits * 1000) / 1000,
    overLimit: quoted.length === generationTasks.length && quotedCredits > execution.creditLimit,
    renderTask,
    tasks,
  };
};

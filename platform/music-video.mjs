export const MAX_LIP_SYNC_SECONDS = 30;

const finitePositive = (value, label) => {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) throw new Error(`${label} must be a positive number`);
  return number;
};

const round6 = (value) => Math.round(Number(value) * 1_000_000) / 1_000_000;

export const buildMusicVideoPlan = ({
  duration,
  masterAudioPath,
  vocalStemPath = null,
  maxLipSyncSeconds = MAX_LIP_SYNC_SECONDS,
} = {}) => {
  const totalDuration = round6(finitePositive(duration, 'duration'));
  const segmentLimit = Math.min(MAX_LIP_SYNC_SECONDS, finitePositive(maxLipSyncSeconds, 'maxLipSyncSeconds'));
  if (!String(masterAudioPath ?? '').trim()) throw new Error('masterAudioPath is required');

  const segmentCount = Math.ceil(totalDuration / segmentLimit);
  const segments = Array.from({ length: segmentCount }, (_, index) => {
    const start = round6(index * segmentLimit);
    const end = index === segmentCount - 1 ? totalDuration : round6(Math.min(totalDuration, start + segmentLimit));
    return {
      index: index + 1,
      start,
      end,
      duration: round6(end - start),
      lipSyncAudio: {
        source: vocalStemPath || null,
        start,
        end,
        purpose: 'isolated-vocal-only',
      },
      generatedAudioPolicy: 'discard',
      boundaryVisual: index === 0 ? 'opening' : 'cutaway-or-match-cut',
    };
  });

  return {
    version: 1,
    kind: 'music-video-lipsync',
    duration: totalDuration,
    maxLipSyncSeconds: segmentLimit,
    masterAudio: {
      path: String(masterAudioPath),
      immutable: true,
      finalMuxCount: 1,
    },
    vocalStem: {
      path: vocalStemPath ? String(vocalStemPath) : null,
      requiredBeforeLipSync: true,
    },
    performanceGeneration: {
      audioReferencePurpose: 'rhythm-and-performance-only',
      countsAsLipSync: false,
      generateAudio: false,
    },
    lipSync: {
      mode: 'dedicated-video-lipsync',
      inputAudio: 'isolated-vocal-stem',
      maxSegmentSeconds: segmentLimit,
    },
    finalRender: {
      discardAllSegmentAudio: true,
      masterAudioPath: String(masterAudioPath),
      muxMasterAudioOnceAtZero: true,
      audioCrossfade: false,
    },
    segments,
  };
};

export const validateMusicVideoPlan = (plan) => {
  const errors = [];
  if (plan?.kind !== 'music-video-lipsync') errors.push('kind must be music-video-lipsync');
  if (!Array.isArray(plan?.segments) || plan.segments.length === 0) errors.push('segments are required');
  if (!plan?.masterAudio?.path) errors.push('master audio is required');
  if (plan?.masterAudio?.finalMuxCount !== 1) errors.push('master audio must be muxed exactly once');
  if (plan?.finalRender?.discardAllSegmentAudio !== true) errors.push('segment audio must be discarded');
  if (plan?.finalRender?.audioCrossfade !== false) errors.push('master audio must not be crossfaded');

  let cursor = 0;
  for (const [index, segment] of (plan?.segments ?? []).entries()) {
    if (Math.abs(Number(segment.start) - cursor) > 0.000001) errors.push(`segment ${index + 1} is not contiguous`);
    if (!(Number(segment.end) > Number(segment.start))) errors.push(`segment ${index + 1} has invalid bounds`);
    if (Number(segment.duration) > MAX_LIP_SYNC_SECONDS + 0.000001) errors.push(`segment ${index + 1} exceeds 30 seconds`);
    if (segment.generatedAudioPolicy !== 'discard') errors.push(`segment ${index + 1} audio must be discarded`);
    cursor = Number(segment.end);
  }
  if (Math.abs(cursor - Number(plan?.duration ?? 0)) > 0.000001) errors.push('segments do not cover the full master duration');
  return { ok: errors.length === 0, errors };
};

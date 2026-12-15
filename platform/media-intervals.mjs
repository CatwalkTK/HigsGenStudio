export const MEDIA_INPUT_OPTIONS = ['-protocol_whitelist', 'file,pipe', '-format_whitelist', 'mov,matroska,webm'];

const SETTINGS = {
  sceneChanges: { threshold: 10 },
  black: { minDuration: 0.2, pixelThreshold: 0.1, pictureRatio: 0.98 },
  silence: { noiseDb: -40, minDuration: 0.3 },
};
const number = '-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?';
const finite = (value) => value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value));
const empty = (kind, status = 'failed', error) => ({ status, items: [], settings: { ...SETTINGS[kind] }, ...(kind === 'silence' ? { audioStream: 0 } : {}), coverage: null, ...(error ? { error: String(error.message || error).slice(0, 1000) } : {}) });

// framehash records actual decoded packet PTS and duration, including the last
// frame/sample. Exit 0 alone cannot prove that a truncated stream reached its end.
const decodedCoverage = (stdout, { duration, expectedStart = 0, expectedEnd, expectedCount, tolerance }) => {
  const timebase = stdout.match(/^#tb 0:\s*(\d+)\/(\d+)\s*$/m);
  if (!timebase || !Number(timebase[1]) || !Number(timebase[2])) throw new Error('デコード時刻の time base が取得できません');
  const unit = Number(timebase[1]) / Number(timebase[2]);
  const packets = stdout.split('\n').filter((line) => /^\s*0\s*,/.test(line)).map((line) => {
    const parts = line.split(',').map((part) => part.trim());
    const pts = Number(parts[2]);
    const length = Number(parts[3]);
    if (!Number.isSafeInteger(pts) || !Number.isSafeInteger(length) || length <= 0) throw new Error('デコードしたフレームの時刻または尺が不正です');
    return { start: pts * unit, end: (pts + length) * unit };
  });
  if (!packets.length) throw new Error('区間解析でデコードされたフレームがありません');
  for (let index = 1; index < packets.length; index++) {
    if (Math.abs(packets[index].start - packets[index - 1].end) > Math.max(unit * 2, 0.002)) throw new Error('デコード時刻に欠落または重複があるため連続した走査を確認できません');
  }
  const start = packets[0].start;
  const end = packets.at(-1).end;
  if (Math.abs(start - expectedStart) > tolerance || (finite(expectedEnd) && Math.abs(end - expectedEnd) > tolerance)) throw new Error('デコード範囲がストリームの開始・終了時刻と一致しません。未完走または切り詰められた素材です');
  if (finite(expectedCount) && Number(expectedCount) > 0 && packets.length !== Number(expectedCount)) throw new Error('デコードしたフレーム数が素材のフレーム数と一致しません');
  if (!Number.isFinite(end) || start < -tolerance || end > duration + tolerance || end <= start) throw new Error('デコード範囲が動画の時間範囲外です');
  return { start: Math.max(0, start), end: Math.min(duration, end) };
};

const interval = (start, end, coverage, minDuration) => {
  const boundedStart = Math.max(coverage.start, start);
  const boundedEnd = Math.min(coverage.end, end);
  return boundedEnd - boundedStart + 1e-6 >= minDuration
    ? { start: boundedStart, end: boundedEnd, duration: boundedEnd - boundedStart } : null;
};
const blackIntervals = (stderr, coverage) => {
  const events = [...stderr.matchAll(new RegExp(`lavfi\\.black_(start|end)=(${number})`, 'g'))];
  const items = [];
  let start = null;
  for (const event of events) {
    if (event[1] === 'start') {
      if (start !== null) throw new Error('黒フレーム候補の開始イベントが重複しています');
      start = Number(event[2]);
    } else {
      if (start === null) throw new Error('黒フレーム候補の開始イベントがありません');
      const item = interval(start, Number(event[2]), coverage, SETTINGS.black.minDuration);
      if (item) items.push(item);
      start = null;
    }
  }
  // blackdetect's EOF summary ends at the *start* of the final black frame.
  // Its missing metadata end event is closed with the measured decoded end.
  if (start !== null) {
    const item = interval(start, coverage.end, coverage, SETTINGS.black.minDuration);
    if (item) items.push(item);
  }
  return items;
};
const silenceIntervals = (stderr, coverage) => {
  const events = [...stderr.matchAll(new RegExp(`silence_(start|end):\\s*(${number})`, 'g'))];
  const items = [];
  let start = null;
  for (const event of events) {
    if (event[1] === 'start') {
      if (start !== null) throw new Error('無音候補の開始イベントが重複しています');
      start = Number(event[2]);
    } else {
      if (start === null) throw new Error('無音候補の開始イベントがありません');
      const item = interval(start, Number(event[2]), coverage, SETTINGS.silence.minDuration);
      if (item) items.push(item);
      start = null;
    }
  }
  if (start !== null) {
    const item = interval(start, coverage.end, coverage, SETTINGS.silence.minDuration);
    if (item) items.push(item);
  }
  return items;
};

/** Uses the caller's bounded runner so probe, thumbnails and scans share one deadline. */
export async function analyzeMediaIntervals({ sourcePath, ffmpeg, run, videoStream, audioStream, media }) {
  const intervals = { sceneChanges: empty('sceneChanges'), black: empty('black'), silence: empty('silence', media.audio.present ? 'failed' : 'not-applicable') };
  const warnings = ['ショット境界・黒フレーム・無音は固定しきい値による候補です。意図的な暗転や間も含まれ、削除すべき箇所や編集品質の判定ではありません。'];
  const origin = finite(videoStream.start_time) ? Number(videoStream.start_time) : 0;
  const common = ['-hide_banner', '-nostats', '-loglevel', 'info', '-nostdin', '-max_alloc', '67108864', '-xerror', '-copyts', ...MEDIA_INPUT_OPTIONS, '-err_detect', 'explode', '-threads', '1', '-i', sourcePath];
  try {
    const { stdout, stderr } = await run(ffmpeg, [...common, '-map', `0:${videoStream.index}`, '-an', '-sn', '-dn', '-vf',
      `setpts=PTS-(${origin})/TB,scdet=threshold=10,blackdetect=d=0.2:pix_th=0.1:pic_th=0.98,metadata=mode=print:key=lavfi.black_start,metadata=mode=print:key=lavfi.black_end`,
      '-threads', '1', '-fps_mode', 'passthrough', '-c:v', 'wrapped_avframe', '-enc_time_base', 'demux', '-f', 'framehash', 'pipe:1'], '映像区間解析');
    const coverage = decodedCoverage(stdout, { duration: media.duration, expectedEnd: finite(videoStream.duration) ? Number(videoStream.duration) : undefined, expectedCount: videoStream.nb_frames, tolerance: Math.max(0.002, 0.1 / media.video.frameRate.value) });
    const items = [...stderr.matchAll(new RegExp(`lavfi\\.scd\\.score:\\s*(${number}),\\s*lavfi\\.scd\\.time:\\s*(${number})`, 'g'))]
      .map((match) => ({ time: Number(match[2]), score: Number(match[1]) }))
      .filter((item) => item.time >= coverage.start && item.time < coverage.end && item.score >= 10 && item.score <= 100);
    intervals.sceneChanges = { ...empty('sceneChanges', 'complete'), items, coverage };
    intervals.black = { ...empty('black', 'complete'), items: blackIntervals(stderr, coverage), coverage };
  } catch (error) {
    intervals.sceneChanges = empty('sceneChanges', 'failed', error);
    intervals.black = empty('black', 'failed', error);
  }
  if (media.audio.present) {
    if (media.audio.streams.length > 1) warnings.push('無音解析は最初の音声ストリーム（audioStream: 0）のみを対象にしています。他の音声ストリームは未解析です。');
    try {
      if (!audioStream || !finite(audioStream.start_time)) throw new Error('音声の開始 PTS が取得できず、動画との時刻対応を確認できません');
      const audioStart = Number(audioStream.start_time) - origin;
      const start = Math.max(0, audioStart);
      const knownEnd = finite(audioStream.duration) ? audioStart + Number(audioStream.duration) : undefined;
      const end = finite(knownEnd) ? Math.min(media.duration, knownEnd) : media.duration;
      if (start >= end) throw new Error('最初の音声ストリームが動画の時間範囲と重なりません');
      const { stdout, stderr } = await run(ffmpeg, [...common, '-map', '0:a:0', '-vn', '-sn', '-dn', '-af',
        `asetpts=PTS-(${origin})/TB,atrim=start=${start}:end=${end},silencedetect=noise=-40dB:d=0.3`,
        '-threads', '1', '-c:a', 'pcm_s16le', '-f', 'framehash', 'pipe:1'], '無音区間解析');
      const coverage = decodedCoverage(stdout, { duration: media.duration, expectedStart: start, expectedEnd: finite(knownEnd) ? end : undefined, tolerance: Math.max(0.002, 2 / media.audio.streams[0].sampleRate) });
      intervals.silence = { ...empty('silence', 'complete'), items: silenceIntervals(stderr, coverage), coverage };
    } catch (error) { intervals.silence = empty('silence', 'failed', error); }
  }
  for (const [kind, result] of Object.entries(intervals)) if (result.status === 'failed') warnings.push(`${kind} の区間解析は完了していません: ${result.error}`);
  return { intervals, warnings };
}

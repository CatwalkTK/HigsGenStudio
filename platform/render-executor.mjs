import { spawn } from 'node:child_process';
import { createWriteStream, existsSync } from 'node:fs';
import { mkdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';

const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.webm']);
const AUDIO_EXTENSIONS = new Set(['.wav', '.mp3', '.m4a', '.aac', '.flac']);
const RESOLUTIONS = {
  '1080p': { width: 1920, height: 1080 },
  '4k': { width: 3840, height: 2160 },
};

const mediaBinary = (name) => {
  const candidates = [name, `/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`];
  return candidates.find((candidate) => candidate.includes('/') && existsSync(candidate)) ?? candidates[0];
};

const resolveInside = (root, candidate, label) => {
  if (!candidate || typeof candidate !== 'string') throw new Error(`${label} is required`);
  const resolvedRoot = path.resolve(root);
  const resolved = path.resolve(resolvedRoot, candidate);
  if (resolved !== resolvedRoot && !resolved.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`${label} must stay inside the HIGSGEN workspace`);
  }
  return resolved;
};

const run = (binary, args, log) => new Promise((resolve, reject) => {
  const process = spawn(binary, args);
  process.stderr.on('data', (chunk) => log?.write(chunk));
  process.on('error', reject);
  process.on('close', (code) => code === 0 ? resolve() : reject(new Error(`${path.basename(binary)} exited with ${code}`)));
});

const probe = (binary, source) => new Promise((resolve, reject) => {
  const process = spawn(binary, ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', source]);
  const chunks = [];
  process.stdout.on('data', (chunk) => chunks.push(chunk));
  process.on('error', reject);
  process.on('close', (code) => {
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (code !== 0 || !value.streams?.some((stream) => stream.codec_type === 'video')) throw new Error('video stream not found');
      resolve({ hasAudio: value.streams.some((stream) => stream.codec_type === 'audio'), duration: Number(value.format?.duration) || 0 });
    } catch (error) {
      reject(new Error(`ffprobe failed for ${path.basename(source)}: ${error.message}`));
    }
  });
});

const probeAudio = (binary, source) => new Promise((resolve, reject) => {
  const process = spawn(binary, ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', source]);
  const chunks = [];
  process.stdout.on('data', (chunk) => chunks.push(chunk));
  process.on('error', reject);
  process.on('close', (code) => {
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (code !== 0 || !value.streams?.some((stream) => stream.codec_type === 'audio')) throw new Error('audio stream not found');
      resolve({ duration: Number(value.format?.duration) || 0 });
    } catch (error) {
      reject(new Error(`ffprobe failed for ${path.basename(source)}: ${error.message}`));
    }
  });
});

export const renderExecutionTask = async ({ root, task, ffmpeg = mediaBinary('ffmpeg'), ffprobe = mediaBinary('ffprobe') }) => {
  if (task?.type !== 'render-final') throw new Error('render-final task is required');
  const payload = task.payload ?? {};
  const sources = Array.isArray(payload.sources) ? payload.sources : [];
  if (sources.length === 0) throw new Error('render sources are required');
  const resolution = payload.resolution && typeof payload.resolution === 'object'
    ? { width: Math.max(320, Number(payload.resolution.width) || 1920), height: Math.max(240, Number(payload.resolution.height) || 1080) }
    : RESOLUTIONS[payload.resolution] ?? RESOLUTIONS['1080p'];
  const output = resolveInside(root, payload.outputPath, 'outputPath');
  if (path.extname(output).toLowerCase() !== '.mp4') throw new Error('outputPath must be an MP4 file');
  const masterAudio = payload.masterAudioPath ? resolveInside(root, payload.masterAudioPath, 'masterAudioPath') : null;
  if (masterAudio && !AUDIO_EXTENSIONS.has(path.extname(masterAudio).toLowerCase())) throw new Error('Unsupported master audio file');
  const taskToken = String(task.id ?? 'render').replace(/[^a-zA-Z0-9_-]/g, '-');
  const temporary = resolveInside(root, `state/render-tmp/${taskToken}`, 'temporary directory');
  const logPath = resolveInside(root, `state/render-logs/${taskToken}.log`, 'render log');
  await rm(temporary, { recursive: true, force: true });
  await mkdir(temporary, { recursive: true });
  await mkdir(path.dirname(logPath), { recursive: true });
  await mkdir(path.dirname(output), { recursive: true });
  const log = createWriteStream(logPath, { flags: 'a' });
  log.write(`\n=== Phase 6 render ${new Date().toISOString()} / ${sources.length} sources ===\n`);

  try {
    const normalized = [];
    for (const [index, item] of sources.entries()) {
      const source = resolveInside(root, item.localPath, `sources[${index}].localPath`);
      if (!VIDEO_EXTENSIONS.has(path.extname(source).toLowerCase())) throw new Error(`Unsupported source video: ${item.localPath}`);
      const info = await probe(ffprobe, source);
      const requested = Number(item.duration);
      const duration = Number.isFinite(requested) && requested > 0 ? requested : info.duration;
      if (!(duration > 0)) throw new Error(`Invalid source duration: ${item.localPath}`);
      const segment = path.join(temporary, `segment-${String(index).padStart(3, '0')}.mp4`);
      const videoFilter = [
        `scale=${resolution.width}:${resolution.height}:force_original_aspect_ratio=decrease`,
        `pad=${resolution.width}:${resolution.height}:(ow-iw)/2:(oh-ih)/2:black`,
        'setsar=1',
        'fps=24',
        `tpad=stop_mode=clone:stop_duration=${duration}`,
        `trim=duration=${duration}`,
        'setpts=PTS-STARTPTS',
        'format=yuv420p',
      ].join(',');
      const args = ['-y', '-i', source];
      if (masterAudio) {
        args.push('-vf', videoFilter, '-map', '0:v:0');
        args.push('-t', String(duration), '-r', '24', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-an', segment);
      } else {
        if (!info.hasAudio) args.push('-f', 'lavfi', '-t', String(duration), '-i', 'anullsrc=channel_layout=stereo:sample_rate=48000');
        args.push('-vf', videoFilter, '-map', '0:v:0', '-map', info.hasAudio ? '0:a:0?' : '1:a:0');
        args.push('-af', `apad=pad_dur=${duration},atrim=duration=${duration},asetpts=PTS-STARTPTS`);
        args.push('-t', String(duration), '-r', '24', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-c:a', 'aac', '-b:a', '160k', '-ar', '48000', '-ac', '2', segment);
      }
      log.write(`--- normalize ${index + 1}/${sources.length}: ${item.localPath} (${duration}s) ---\n`);
      await run(ffmpeg, args, log);
      normalized.push(segment);
    }
    const concatList = path.join(temporary, 'concat.txt');
    await writeFile(concatList, normalized.map((file) => `file '${file.replaceAll("'", "'\\''")}'`).join('\n'), 'utf8');
    const concatenated = masterAudio ? path.join(temporary, 'concatenated-silent.mp4') : output;
    await run(ffmpeg, ['-y', '-f', 'concat', '-safe', '0', '-i', concatList, '-c', 'copy', '-movflags', '+faststart', concatenated], log);
    if (masterAudio) {
      const expectedDuration = Number(payload.targetDuration) > 0
        ? Number(payload.targetDuration)
        : sources.reduce((total, item) => total + Number(item.duration || 0), 0);
      const audioInfo = await probeAudio(ffprobe, masterAudio);
      if (!(expectedDuration > 0) || Math.abs(audioInfo.duration - expectedDuration) > 0.05) {
        throw new Error(`Master audio duration ${audioInfo.duration}s does not match video duration ${expectedDuration}s`);
      }
      log.write(`--- final master audio mux: ${payload.masterAudioPath} (single pass, generated clip audio discarded) ---\n`);
      await run(ffmpeg, [
        '-y', '-i', concatenated, '-i', masterAudio,
        '-map', '0:v:0', '-map', '1:a:0', '-t', String(expectedDuration),
        '-c:v', 'copy', '-c:a', 'aac', '-b:a', '256k', '-ar', '48000', '-ac', '2',
        '-af', `atrim=duration=${expectedDuration},asetpts=PTS-STARTPTS`, '-movflags', '+faststart', output,
      ], log);
    }
    const outputStat = await stat(output);
    if (!outputStat.isFile() || outputStat.size === 0) throw new Error('Phase 6 output is empty');
    const outputInfo = await probe(ffprobe, output);
    if (masterAudio && !outputInfo.hasAudio) throw new Error('Final music video is missing the master audio stream');
    log.write(`=== completed: ${path.relative(root, output)} (${outputStat.size} bytes) ===\n`);
    return {
      localPath: path.relative(root, output).split(path.sep).join('/'),
      bytes: outputStat.size,
      sourceCount: sources.length,
      resolution: typeof payload.resolution === 'string' ? payload.resolution : `${resolution.width}x${resolution.height}`,
      masterAudioMuxedOnce: Boolean(masterAudio),
      logPath: path.relative(root, logPath).split(path.sep).join('/'),
      verified: true,
    };
  } finally {
    log.end();
    await rm(temporary, { recursive: true, force: true }).catch(() => {});
  }
};

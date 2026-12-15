import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { lstat, readFile, realpath, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { analyzeMediaIntervals, MEDIA_INPUT_OPTIONS } from './media-intervals.mjs';

export const MEDIA_ANALYSIS_VERSION = 2;

const execute = promisify(execFile);
const MAX_IMAGE_BYTES = 2 * 1024 * 1024;
const binary = (name) => process.env[`${name.toUpperCase()}_PATH`]
  || [`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`].find(existsSync) || name;
const positive = (value) => Number.isFinite(Number(value)) && Number(value) > 0;
const fraction = (text) => {
  const match = String(text ?? '').match(/^(\d+)\/(\d+)$/);
  if (!match) return null;
  const numerator = Number(match[1]);
  const denominator = Number(match[2]);
  if (![numerator, denominator].every((value) => Number.isSafeInteger(value) && value > 0)) return null;
  return { numerator, denominator, value: numerator / denominator };
};

/** Local measurements only. timeoutMs covers probing, thumbnails and interval scans together. */
export async function analyzeMedia({ sourcePath, outputDir, ffmpeg = binary('ffmpeg'), ffprobe = binary('ffprobe'), timeoutMs = 120000 } = {}) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647) throw new Error('timeoutMs は正の有限ミリ秒で指定してください');
  const deadline = Date.now() + timeoutMs;
  if (typeof sourcePath !== 'string' || !path.isAbsolute(sourcePath)) throw new Error('sourcePath はローカルファイルの絶対パスが必要です');
  if (typeof outputDir !== 'string' || !path.isAbsolute(outputDir)) throw new Error('outputDir は専用ディレクトリの絶対パスが必要です');
  const source = await realpath(sourcePath);
  const sourceInfo = await stat(source);
  if (!sourceInfo.isFile() || sourceInfo.size <= 0) throw new Error('動画素材が空または通常ファイルではありません');
  const output = await realpath(outputDir);
  if (!(await stat(output)).isDirectory()) throw new Error('画像の出力先は既存の専用ディレクトリが必要です');
  const run = async (executable, args, label) => {
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error('素材解析全体の制限時間を超えました');
    try {
      return await execute(executable, args, { timeout: Math.max(1, Math.ceil(remaining)), killSignal: 'SIGKILL', maxBuffer: 2 * 1024 * 1024, encoding: 'utf8', windowsHide: true });
    } catch (error) {
      const detail = error.code === 'ENOENT' ? '実行ファイルが見つかりません' : error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? '解析プロセスの出力が上限を超えました' : error.killed ? '素材解析全体の制限時間を超えました' : String(error.stderr || error.message).trim().slice(-700);
      throw Object.assign(new Error(`${label}: ${detail}`), { code: error.code, cause: error });
    }
  };
  // Container families only: playlists must not resolve additional local files.
  const inputOptions = MEDIA_INPUT_OPTIONS;
  const { stdout } = await run(ffprobe, [
    '-v', 'error', '-max_alloc', '67108864', ...inputOptions, '-show_entries',
    'format=duration:stream=index,codec_type,codec_name,width,height,avg_frame_rate,r_frame_rate,duration,start_time,nb_frames,channels,sample_rate:stream_disposition=attached_pic:stream_tags=rotate:stream_side_data=rotation',
    '-of', 'json', source,
  ], 'ffprobe');
  let measured;
  try { measured = JSON.parse(stdout); } catch { throw new Error('ffprobe が有効な JSON を返しませんでした'); }
  const streams = Array.isArray(measured?.streams) ? measured.streams : [];
  const video = streams.find((stream) => stream.codec_type === 'video' && !stream.disposition?.attached_pic);
  if (!video) throw new Error('素材に動画ストリームがありません');
  if (![video.width, video.height].every((value) => Number.isSafeInteger(value) && value > 0)) throw new Error('動画の解像度が不正です');
  const duration = Number(video.duration ?? measured.format?.duration);
  if (!positive(duration)) throw new Error('動画の尺が不正または 0 秒です');
  const warnings = ['代表画像は一部の時点を抽出したものです。人物・商品・演技の意味理解、ベストテイク判定は未実施です。', '字幕の認識・抽出、文字起こしは未対応です。'];
  const averageRate = fraction(video.avg_frame_rate);
  const frameRate = averageRate || fraction(video.r_frame_rate);
  if (!frameRate) throw new Error('動画のフレームレートの分数が不正です');
  if (!averageRate) warnings.push('平均 fps が測定できないため、動画ストリームの基準 fps を使用しています。');
  if (positive(measured.format?.duration) && Math.abs(Number(measured.format.duration) - duration) > 1 / frameRate.value) warnings.push('動画ストリーム尺とコンテナ全体尺が異なるため、動画ストリーム尺を使用しています。');
  const rotation = Number(video.side_data_list?.find((item) => item.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0);
  if (!Number.isFinite(rotation)) throw new Error('動画の回転情報が不正です');
  const audioStreams = streams.filter((stream) => stream.codec_type === 'audio').map((stream) => ({
    codec: String(stream.codec_name ?? 'unknown'), channels: Number(stream.channels ?? 0), sampleRate: Number(stream.sample_rate ?? 0),
  }));
  if (audioStreams.some((stream) => ![stream.channels, stream.sampleRate].every((value) => Number.isSafeInteger(value) && value > 0))) throw new Error('音声ストリームのチャンネル数またはサンプルレートが不正です');
  const media = { duration, video: { width: video.width, height: video.height, codec: String(video.codec_name ?? 'unknown'), frameRate, rotation }, audio: { present: audioStreams.length > 0, streams: audioStreams } };
  const count = Math.min(6, Math.max(1, Math.floor(duration * frameRate.value + 1e-6)));
  const lastTime = Math.max(0, duration - Math.min(duration / 2, Math.max(0.05, 2 / frameRate.value)));
  const frames = [];
  for (let index = 0; index < count; index++) {
    const time = count === 1 ? 0 : lastTime * (index / (count - 1));
    const file = `frame-${String(index + 1).padStart(2, '0')}.jpg`;
    const destination = path.join(output, file);
    if (await lstat(destination).catch((error) => { if (error.code === 'ENOENT') return null; throw error; })) throw new Error('画像の出力先に同名ファイルが存在します。空の専用ディレクトリを使用してください');
    try {
      await run(ffmpeg, [
        '-hide_banner', '-loglevel', 'error', '-nostdin', '-n', '-max_alloc', '67108864',
        ...inputOptions, '-ss', time.toFixed(6), '-threads', '1', '-i', source,
        '-map', `0:${video.index}`, '-frames:v', '1', '-an', '-sn', '-dn',
        '-vf', 'scale=640:360:force_original_aspect_ratio=decrease', '-threads', '1', '-q:v', '3',
        '-fs', String(MAX_IMAGE_BYTES), '-f', 'image2', '-update', '1', destination,
      ], 'ffmpeg');
      const info = await lstat(destination);
      if (!info.isFile() || info.size < 4 || info.size > MAX_IMAGE_BYTES) throw new Error('代表画像が空またはサイズ上限を超えています');
      const bytes = await readFile(destination);
      if (bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes.at(-2) !== 0xff || bytes.at(-1) !== 0xd9) throw new Error('代表画像が完全な JPEG ではありません');
      frames.push({ time, file });
    } catch (error) {
      await unlink(destination).catch(() => {});
      if (error.code === 'ENOENT' && error.cause?.code === 'ENOENT') throw error;
      warnings.push(`${time.toFixed(3)} 秒の代表画像を抽出できませんでした: ${error.message}`);
      if (Date.now() >= deadline) break;
    }
  }
  if (!frames.length) throw new Error(`代表画像を 1 枚も抽出できませんでした。${warnings.at(-1)}`);
  const scan = await analyzeMediaIntervals({ sourcePath: source, ffmpeg, run, videoStream: video, audioStream: streams.find((stream) => stream.codec_type === 'audio'), media });
  warnings.push(...scan.warnings);
  return { analysisVersion: MEDIA_ANALYSIS_VERSION, media, frames, warnings, intervals: scan.intervals, verification: { metadata: 'measured', frames: frames.length === count ? 'extracted' : 'partial', semantics: 'not-run', intervals: Object.values(scan.intervals).some((result) => result.status === 'failed') ? 'partial' : 'measured' } };
}

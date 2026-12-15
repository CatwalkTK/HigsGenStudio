import { randomUUID } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { analyzeMedia, MEDIA_ANALYSIS_VERSION } from '../platform/media-analysis.mjs';

const error = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const inside = (root, target) => target.startsWith(`${root}${path.sep}`);
const validAsset = (asset) => typeof asset === 'string' && asset.length > 0 && !path.isAbsolute(asset) &&
  !asset.includes('\\') && !asset.includes('\0') && asset.split('/').every((part) => part && part !== '.' && part !== '..' && !part.startsWith('._')) &&
  /\.(mp4|mov|m4v|webm)$/i.test(asset);
const sameSource = (a, b) => a?.size === b?.size && a?.mtimeMs === b?.mtimeMs;

// Only verified interval shapes can enter the measured cache. Failed scans carry
// no candidate data; their empty lists must never imply a clean source.
const validateIntervals = (result) => {
  const invalid = () => { throw error(422, '区間解析エンジンの結果が不正です'); };
  const duration = result.media?.duration;
  if (result.analysisVersion !== MEDIA_ANALYSIS_VERSION || !Number.isFinite(duration) || duration <= 0 ||
      typeof result.media?.audio?.present !== 'boolean' || !result.intervals) invalid();
  const settings = {
    sceneChanges: { threshold: 10 },
    black: { minDuration: 0.2, pixelThreshold: 0.1, pictureRatio: 0.98 },
    silence: { noiseDb: -40, minDuration: 0.3 },
  };
  let complete = true;
  for (const [kind, expected] of Object.entries(settings)) {
    const scan = result.intervals[kind];
    if (!scan || !Array.isArray(scan.items) || !['complete', 'failed', ...(kind === 'silence' ? ['not-applicable'] : [])].includes(scan.status) ||
        Object.entries(expected).some(([key, value]) => scan.settings?.[key] !== value) ||
        (scan.error !== undefined && typeof scan.error !== 'string')) invalid();
    if (kind === 'silence' && scan.audioStream !== 0) invalid();
    if (scan.status === 'failed') complete = false;
    if (scan.status !== 'complete') {
      if (scan.items.length || scan.coverage !== null ||
          (scan.status === 'not-applicable' && result.media.audio.present)) invalid();
      continue;
    }
    if (kind === 'silence' && !result.media.audio.present) invalid();
    const coverage = scan.coverage;
    if (!coverage || !Number.isFinite(coverage.start) || !Number.isFinite(coverage.end) ||
        coverage.start < 0 || coverage.end <= coverage.start || coverage.end > duration + 0.0001) invalid();
    let previous = coverage.start;
    for (const item of scan.items) {
      if (!item || typeof item !== 'object') invalid();
      if (kind === 'sceneChanges') {
        if (!Number.isFinite(item.time) || item.time < previous || item.time > coverage.end + 0.0001 ||
            !Number.isFinite(item.score) || item.score < 0 || item.score > 100) invalid();
        previous = item.time;
      } else {
        if (![item.start, item.end, item.duration].every(Number.isFinite) || item.start < 0 || item.start < previous - 0.0001 ||
            item.end <= item.start || item.end > coverage.end + 0.0001 || item.duration <= 0 ||
            Math.abs(item.end - item.start - item.duration) > 0.0001) invalid();
        previous = item.end;
      }
    }
  }
  if (result.verification?.intervals !== (complete ? 'measured' : 'partial')) invalid();
};

export const createMediaAnalysisService = ({ projectsDir, ffmpeg, ffprobe, timeoutMs, analyzer = analyzeMedia }) => {
  let active = null; // Reservation starts before the first await, across all projects.

  const projectRoot = async (slug) => {
    if (typeof slug !== 'string' || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) throw error(404, 'プロジェクトが見つかりません');
    const projects = await realpath(projectsDir);
    const target = path.join(projects, slug);
    let root;
    try { root = await realpath(target); }
    catch (err) { if (err.code === 'ENOENT') throw error(404, 'プロジェクトが見つかりません'); throw err; }
    if (root !== target || !(await stat(root)).isDirectory()) throw error(422, 'プロジェクトのパスが不正です');
    return root;
  };

  const source = async (root, asset) => {
    if (!validAsset(asset)) throw error(422, 'プロジェクト内の動画ファイルを指定してください');
    const file = path.join(root, asset);
    let resolved, info;
    try { resolved = await realpath(file); info = await stat(resolved); }
    catch (err) { if (err.code === 'ENOENT' || err.code === 'ENOTDIR') throw error(422, '素材が見つかりません'); throw err; }
    if (!inside(root, resolved)) throw error(422, '素材がプロジェクト外を参照しています');
    if (!info.isFile() || !info.size) throw error(422, '空でない通常の動画ファイルを指定してください');
    return { path: resolved, snapshot: { size: info.size, mtimeMs: info.mtimeMs } };
  };

  // Do not follow output symlinks, even when they point elsewhere inside this project.
  const directory = async (root, relative, create = false) => {
    if (!inside(root, path.resolve(root, relative))) throw error(422, '解析の出力パスが不正です');
    let current = root;
    for (const part of relative.split('/')) {
      current = path.join(current, part);
      if (create) await mkdir(current).catch((err) => { if (err.code !== 'EEXIST') throw err; });
      const info = await lstat(current);
      if (info.isSymbolicLink() || !info.isDirectory() || !inside(root, await realpath(current))) {
        throw error(422, '解析の出力先が不正です（symlink は使用できません）');
      }
    }
    return current;
  };

  const jobRelative = (id) => `_ui/media-analysis/${id}`;
  const save = async (root, analysis) => {
    const dir = await directory(root, jobRelative(analysis.id));
    const temporary = path.join(dir, `.analysis-${randomUUID()}.tmp`);
    await writeFile(temporary, `${JSON.stringify(analysis, null, 2)}\n`, { flag: 'wx' });
    await directory(root, jobRelative(analysis.id));
    await rename(temporary, path.join(dir, 'analysis.json'));
  };

  const frameFile = async (root, id, relative) => {
    const prefix = `${jobRelative(id)}/`;
    if (typeof relative !== 'string' || !relative.startsWith(prefix) || !/^frame-\d+\.jpg$/.test(relative.slice(prefix.length))) {
      throw error(422, '代表フレームのパスが不正です');
    }
    const dir = await directory(root, jobRelative(id));
    const target = path.join(root, relative);
    const info = await lstat(target);
    if (info.isSymbolicLink() || !info.isFile() || !info.size || !inside(dir, await realpath(target))) {
      throw error(422, '代表フレームが欠落・空・不正です');
    }
  };

  const list = async (slug) => {
    const root = await projectRoot(slug);
    let parent;
    try { parent = await directory(root, '_ui/media-analysis'); }
    catch (err) { if (err.code === 'ENOENT') return []; throw err; }
    const analyses = [];
    for (const entry of await readdir(parent, { withFileTypes: true })) {
      if (entry.name.startsWith('._') || !uuid.test(entry.name)) continue;
      const dir = await directory(root, jobRelative(entry.name));
      const target = path.join(dir, 'analysis.json');
      let analysis;
      try {
        const info = await lstat(target);
        if (!info.isFile() || info.isSymbolicLink()) throw error(422, '解析結果ファイルが不正です');
        analysis = JSON.parse(await readFile(target, 'utf8'));
      } catch (err) { if (err.code === 'ENOENT' || err instanceof SyntaxError) continue; throw err; }
      if (!analysis || analysis.id !== entry.name || !validAsset(analysis.asset) || typeof analysis.createdAt !== 'string' ||
          !['running', 'completed', 'partial', 'failed', 'interrupted'].includes(analysis.status)) continue;
      if (analysis.status === 'running' && active?.id !== analysis.id) {
        analysis.status = 'interrupted';
        analysis.finishedAt = new Date().toISOString();
        analysis.error = 'サーバー停止により解析が中断されました。再解析してください。';
        await save(root, analysis);
      }
      try {
        const current = await source(root, analysis.asset);
        if (!sameSource(current.snapshot, analysis.source)) {
          analysis.stale = true;
          analysis.staleReason = '素材が変更されています。再解析してください。';
        }
      } catch (err) { analysis.stale = true; analysis.staleReason = err.message; }
      if (!analysis.stale && ['completed', 'partial'].includes(analysis.status)) {
        try {
          if (!Array.isArray(analysis.frames) || !analysis.frames.length) throw error(422, '代表フレームがありません');
          await Promise.all(analysis.frames.map((frame) => frameFile(root, analysis.id, frame?.path)));
        } catch {
          analysis.stale = true;
          analysis.staleReason = '代表フレームが欠落または不正です。再解析してください。';
        }
      }
      if (analysis.analysisVersion !== MEDIA_ANALYSIS_VERSION) analysis.upgradeRequired = true;
      else if (['completed', 'partial'].includes(analysis.status)) {
        try { validateIntervals(analysis); }
        catch { analysis.upgradeRequired = true; }
      }
      analyses.push(analysis);
    }
    return analyses.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
  };

  const run = async (root, analysis, original) => {
    try {
      const outputDir = await directory(root, jobRelative(analysis.id));
      const result = await analyzer({ sourcePath: original.path, outputDir, ffmpeg, ffprobe, timeoutMs });
      const current = await source(root, analysis.asset);
      if (current.path !== original.path || !sameSource(current.snapshot, original.snapshot)) throw error(422, '解析中に素材が変更されました。再解析してください。');
      if (!result?.media || result.verification?.metadata !== 'measured' || !['extracted', 'partial'].includes(result.verification?.frames) || (!Array.isArray(result.frames) || !result.frames.length)) {
        throw error(422, '解析エンジンの結果が不正です');
      }
      validateIntervals(result);
      const frames = [];
      for (const frame of result.frames) {
        if (!Number.isFinite(frame.time) || frame.time < 0 || frame.time > result.media.duration + 0.0001 || !/^frame-\d+\.jpg$/.test(frame.file)) throw error(422, '代表フレームの結果が不正です');
        const relative = `${jobRelative(analysis.id)}/${frame.file}`;
        await frameFile(root, analysis.id, relative);
        frames.push({ time: frame.time, path: relative });
      }
      Object.assign(analysis, {
        status: result.verification.frames === 'extracted' && result.verification.intervals === 'measured' ? 'completed' : 'partial',
        analysisVersion: MEDIA_ANALYSIS_VERSION, intervals: result.intervals,
        media: result.media, frames, warnings: Array.isArray(result.warnings) ? result.warnings : [],
        verification: { metadata: 'measured', frames: result.verification.frames, intervals: result.verification.intervals, semantics: 'not-run' },
      });
    } catch (err) {
      analysis.status = 'failed';
      analysis.error = err.message;
    }
    analysis.finishedAt = new Date().toISOString();
    try { await save(root, analysis); }
    finally { if (active?.id === analysis.id) active = null; }
  };

  const start = (slug, asset) => {
    if (!validAsset(asset)) return Promise.reject(error(422, 'プロジェクト内の動画ファイルを指定してください'));
    if (active) {
      if (active.slug !== slug || active.asset !== asset) return Promise.reject(error(409, '別の素材を解析中です。完了後に実行してください'));
      return active.ready.then(({ analysis }) => ({ analysis: structuredClone(analysis), reused: true }));
    }
    const reservation = { slug, asset, id: null, ready: null };
    active = reservation;
    reservation.ready = (async () => {
      try {
        const root = await projectRoot(slug);
        const original = await source(root, asset);
        for (const cached of await list(slug)) {
          if (cached.asset !== asset || cached.stale || cached.status !== 'completed' || cached.analysisVersion !== MEDIA_ANALYSIS_VERSION || !sameSource(cached.source, original.snapshot)) continue;
          try {
            validateIntervals(cached);
            if (cached.verification?.frames !== 'extracted' || cached.verification?.intervals !== 'measured' || !cached.media || cached.verification?.metadata !== 'measured' || !Array.isArray(cached.frames) || !cached.frames.length) continue;
            await Promise.all(cached.frames.map((frame) => frameFile(root, cached.id, frame.path)));
            active = null;
            return { analysis: cached, reused: true };
          } catch { /* Missing/corrupt cached frames require a fresh analysis. */ }
        }
        const id = randomUUID();
        reservation.id = id;
        await directory(root, jobRelative(id), true);
        const analysis = { id, asset, status: 'running', createdAt: new Date().toISOString(), finishedAt: null,
          analysisVersion: MEDIA_ANALYSIS_VERSION, source: original.snapshot, media: null, frames: [], intervals: null, warnings: [],
          verification: { metadata: 'not-run', frames: 'not-run', intervals: 'not-run', semantics: 'not-run' }, error: null };
        await save(root, analysis);
        const response = { analysis: structuredClone(analysis), reused: false };
        // Keep a non-rejecting background task; a storage failure is surfaced on the
        // next list as interrupted, rather than an unhandled rejection in the server.
        void run(root, analysis, original).catch(() => {});
        return response;
      } catch (err) { if (active === reservation) active = null; throw err; }
    })();
    return reservation.ready;
  };

  return { start, list };
};

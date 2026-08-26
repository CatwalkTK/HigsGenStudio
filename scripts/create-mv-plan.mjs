import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildMusicVideoPlan, validateMusicVideoPlan } from '../platform/music-video.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PROJECTS = path.join(ROOT, 'projects');
const FFPROBE = ['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe'].find(existsSync) ?? 'ffprobe';

const [slug, masterArgument, vocalArgument] = process.argv.slice(2);
if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(String(slug ?? '')) || !masterArgument) {
  process.stderr.write('Usage: node scripts/create-mv-plan.mjs <project-slug> <master-audio-project-path> [vocal-stem-project-path]\n');
  process.exit(2);
}

const projectDir = path.join(PROJECTS, slug);
const resolveProjectFile = (candidate, label) => {
  const absolute = path.resolve(projectDir, candidate);
  if (!absolute.startsWith(`${projectDir}${path.sep}`) || !existsSync(absolute)) throw new Error(`${label} must exist inside the project`);
  return absolute;
};

const probeDuration = (file) => new Promise((resolve, reject) => {
  const child = spawn(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'json', file]);
  const output = [];
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.on('error', reject);
  child.on('close', (code) => {
    try {
      const value = JSON.parse(Buffer.concat(output).toString('utf8'));
      const duration = Number(value.format?.duration);
      if (code !== 0 || !(duration > 0)) throw new Error('duration was not returned');
      resolve(duration);
    } catch (error) {
      reject(new Error(`ffprobe failed: ${error.message}`));
    }
  });
});

const relative = (file) => path.relative(projectDir, file).split(path.sep).join('/');
const master = resolveProjectFile(masterArgument, 'master audio');
const vocal = vocalArgument ? resolveProjectFile(vocalArgument, 'vocal stem') : null;
const duration = await probeDuration(master);
const plan = buildMusicVideoPlan({
  duration,
  masterAudioPath: relative(master),
  vocalStemPath: vocal ? relative(vocal) : null,
});
const validation = validateMusicVideoPlan(plan);
if (!validation.ok) throw new Error(validation.errors.join('; '));

const output = path.join(projectDir, 'mv-plan.json');
await writeFile(output, `${JSON.stringify(plan, null, 2)}\n`, 'utf8');

const metaPath = path.join(projectDir, 'meta.json');
if (existsSync(metaPath)) {
  const meta = JSON.parse(await readFile(metaPath, 'utf8'));
  await writeFile(metaPath, `${JSON.stringify({
    ...meta,
    musicVideo: true,
    musicDuration: plan.duration,
    masterAudioPath: plan.masterAudio.path,
    vocalStemPath: plan.vocalStem.path,
  }, null, 2)}\n`, 'utf8');
}

process.stdout.write(`${path.relative(ROOT, output)}: ${plan.segments.length} segment(s), max ${plan.maxLipSyncSeconds}s, master audio mux once\n`);

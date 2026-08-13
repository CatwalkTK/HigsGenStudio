import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import test from 'node:test';
import { renderExecutionTask } from '../platform/render-executor.mjs';

const execute = promisify(execFile);
const executable = (environmentName, candidates) => process.env[environmentName] || candidates.find(existsSync) || null;
const FFMPEG = executable('FFMPEG_PATH', ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg']);
const FFPROBE = executable('FFPROBE_PATH', ['/opt/homebrew/bin/ffprobe', '/usr/local/bin/ffprobe', '/usr/bin/ffprobe']);

test('Phase 6 worker normalizes and concatenates verified local clips', { skip: !FFMPEG || !FFPROBE }, async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'higsgen-render-'));
  const clipDir = path.join(root, 'projects', 'demo', 'assets', 'clips', 'shots');
  await mkdir(clipDir, { recursive: true });
  try {
    await execute(FFMPEG, ['-y', '-f', 'lavfi', '-i', 'color=c=red:s=320x240:d=1', '-pix_fmt', 'yuv420p', path.join(clipDir, 'one.mp4')]);
    await execute(FFMPEG, ['-y', '-f', 'lavfi', '-i', 'color=c=blue:s=320x240:d=1', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1', '-shortest', '-pix_fmt', 'yuv420p', path.join(clipDir, 'two.mp4')]);
    const result = await renderExecutionTask({
      root,
      ffmpeg: FFMPEG,
      ffprobe: FFPROBE,
      task: {
        id: 'render-test',
        type: 'render-final',
        payload: {
          resolution: { width: 320, height: 240 },
          outputPath: 'projects/demo/out/demo-cinema.mp4',
          sources: [
            { localPath: 'projects/demo/assets/clips/shots/one.mp4', duration: 1 },
            { localPath: 'projects/demo/assets/clips/shots/two.mp4', duration: 1 },
          ],
        },
      },
    });
    const output = path.join(root, result.localPath);
    assert.equal(result.verified, true);
    assert.ok((await stat(output)).size > 0);
    const { stdout } = await execute(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', output]);
    assert.ok(Number(stdout.trim()) >= 1.9);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('Phase 6 worker rejects paths outside the workspace', async () => {
  await assert.rejects(
    renderExecutionTask({
      root: '/tmp/higsgen-root',
      task: { id: 'escape', type: 'render-final', payload: { outputPath: '../escape.mp4', sources: [{ localPath: '../source.mp4', duration: 1 }] } },
    }),
    /inside the HIGSGEN workspace/,
  );
});

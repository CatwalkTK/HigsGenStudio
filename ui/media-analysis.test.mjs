import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, symlink, readdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createMediaAnalysisService } from './media-analysis.mjs';

const result = (frames = [{ time: 0.5, file: 'frame-01.jpg' }]) => ({
  analysisVersion: 2,
  intervals: {
    sceneChanges: { status: 'complete', items: [{ time: 0.4, score: 42 }], settings: { threshold: 10 }, coverage: { start: 0, end: 1 } },
    black: { status: 'complete', items: [{ start: 0.2, end: 0.5, duration: 0.3 }], settings: { minDuration: 0.2, pixelThreshold: 0.1, pictureRatio: 0.98 }, coverage: { start: 0, end: 1 } },
    silence: { status: 'not-applicable', items: [], settings: { noiseDb: -40, minDuration: 0.3 }, audioStream: 0, coverage: null },
  },
  media: { duration: 1, video: { width: 320, height: 180, codec: 'h264', frameRate: { numerator: 24, denominator: 1, value: 24 }, rotation: 0 }, audio: { present: false, streams: [] } },
  frames, warnings: [], verification: { metadata: 'measured', frames: 'extracted', intervals: 'measured', semantics: 'not-run' },
});
const setup = async (t, analyzer) => {
  const temp = await mkdtemp(path.join(os.tmpdir(), 'higsgen-analysis-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const projectsDir = path.join(temp, 'projects');
  const root = path.join(projectsDir, 'demo');
  await mkdir(path.join(root, 'assets'), { recursive: true });
  await writeFile(path.join(root, 'assets', 'clip.mp4'), 'test video');
  const service = createMediaAnalysisService({ projectsDir, analyzer });
  return { temp, root, projectsDir, service };
};
const extracted = async ({ outputDir }) => { await writeFile(path.join(outputDir, 'frame-01.jpg'), 'jpeg data'); return result(); };
const finish = async (service) => {
  for (let i = 0; i < 100; i += 1) {
    const analyses = await service.list('demo');
    if (analyses[0]?.status !== 'running') return analyses;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  assert.fail('analysis did not finish');
};
const deferred = () => { let release; const promise = new Promise((resolve) => { release = resolve; }); return { promise, release }; };

test('analysis runs asynchronously, persists measured facts, and reuses matching cached outputs', async (t) => {
  let calls = 0;
  const { root, service } = await setup(t, async (options) => { calls++; return extracted(options); });
  assert.deepEqual(await service.list('demo'), []);
  const start = await service.start('demo', 'assets/clip.mp4');
  assert.equal(start.analysis.status, 'running');
  assert.equal(start.reused, false);
  const [done] = await finish(service);
  assert.equal(done.status, 'completed');
  assert.equal(done.verification.semantics, 'not-run');
  assert.equal(done.frames[0].path, `_ui/media-analysis/${done.id}/frame-01.jpg`);
  const stored = JSON.parse(await readFile(path.join(root, `_ui/media-analysis/${done.id}/analysis.json`)));
  assert.equal(stored.status, 'completed');
  const cached = await service.start('demo', 'assets/clip.mp4');
  assert.equal(cached.reused, true);
  assert.equal(cached.analysis.id, done.id);
  assert.equal(calls, 1);
  const files = await readdir(path.join(root, `_ui/media-analysis/${done.id}`));
  assert.equal(files.some((name) => name.endsWith('.tmp')), false);
});

test('concurrent starts reuse the same reservation and reject another active asset', async (t) => {
  const gate = deferred();
  const { root, service } = await setup(t, async (options) => { await gate.promise; return extracted(options); });
  await writeFile(path.join(root, 'assets/other.mp4'), 'other video');
  const first = service.start('demo', 'assets/clip.mp4');
  const duplicate = service.start('demo', 'assets/clip.mp4');
  await assert.rejects(service.start('demo', 'assets/other.mp4'), { statusCode: 409 });
  const [one, two] = await Promise.all([first, duplicate]);
  assert.equal(one.analysis.id, two.analysis.id);
  assert.equal(two.reused, true);
  assert.equal((await service.list('demo'))[0].status, 'running');
  gate.release();
  await finish(service);
});

test('source replacement marks old analysis stale and creates a new analysis', async (t) => {
  const { root, service } = await setup(t, extracted);
  const first = await service.start('demo', 'assets/clip.mp4');
  await finish(service);
  await writeFile(path.join(root, 'assets/clip.mp4'), 'replacement with different size');
  const [old] = await service.list('demo');
  assert.equal(old.status, 'completed');
  assert.equal(old.stale, true);
  const next = await service.start('demo', 'assets/clip.mp4');
  assert.equal(next.reused, false);
  assert.notEqual(next.analysis.id, first.analysis.id);
  await finish(service);
  await rm(path.join(root, 'assets/clip.mp4'));
  assert.equal((await service.list('demo')).every((analysis) => analysis.stale), true);
});

test('source changing while analyzer runs fails instead of publishing measured results', async (t) => {
  const gate = deferred();
  const { root, service } = await setup(t, async (options) => { await gate.promise; return extracted(options); });
  await service.start('demo', 'assets/clip.mp4');
  await writeFile(path.join(root, 'assets/clip.mp4'), 'changed during analysis');
  gate.release();
  const [done] = await finish(service);
  assert.equal(done.status, 'failed');
  assert.match(done.error, /解析中に素材が変更/);
  assert.equal(done.media, null);
  assert.equal(done.verification.metadata, 'not-run');
});

test('analyzer failure is persisted and releases execution slot for retry', async (t) => {
  let calls = 0;
  const { service } = await setup(t, async (options) => { if (++calls === 1) throw new Error('ffprobe unavailable'); return extracted(options); });
  await service.start('demo', 'assets/clip.mp4');
  const [failed] = await finish(service);
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /ffprobe unavailable/);
  assert.equal((await service.start('demo', 'assets/clip.mp4')).reused, false);
  assert.equal((await finish(service))[0].status, 'completed');
});

test('partial extraction remains partial and is retried instead of cached', async (t) => {
  const { service } = await setup(t, async (options) => {
    const output = await extracted(options);
    output.verification.frames = 'partial';
    output.warnings = ['One extraction failed'];
    return output;
  });
  await service.start('demo', 'assets/clip.mp4');
  const [partial] = await finish(service);
  assert.equal(partial.status, 'partial');
  const retry = await service.start('demo', 'assets/clip.mp4');
  assert.equal(retry.reused, false);
  assert.notEqual(retry.analysis.id, partial.id);
  await finish(service);
});

test('a restarted service marks abandoned running jobs interrupted and permits restart', async (t) => {
  const { root, projectsDir, service } = await setup(t, extracted);
  await service.start('demo', 'assets/clip.mp4');
  const [done] = await finish(service);
  done.status = 'running';
  done.finishedAt = null;
  await writeFile(path.join(root, `_ui/media-analysis/${done.id}/analysis.json`), JSON.stringify(done));
  await writeFile(path.join(root, '_ui/media-analysis/._ignored'), 'AppleDouble');
  const restarted = createMediaAnalysisService({ projectsDir, analyzer: extracted });
  const [interrupted] = await restarted.list('demo');
  assert.equal(interrupted.status, 'interrupted');
  assert.match(interrupted.error, /中断/);
  assert.equal(JSON.parse(await readFile(path.join(root, `_ui/media-analysis/${done.id}/analysis.json`))).status, 'interrupted');
  assert.equal((await restarted.start('demo', 'assets/clip.mp4')).reused, false);
  await finish(restarted);
});

test('invalid source paths, extensions, empty files, and outside symlinks are rejected before analyzer', async (t) => {
  let calls = 0;
  const { temp, root, service } = await setup(t, async () => { calls++; return result(); });
  await writeFile(path.join(root, 'assets/empty.mp4'), '');
  await writeFile(path.join(temp, 'outside.mp4'), 'outside');
  await symlink(path.join(temp, 'outside.mp4'), path.join(root, 'assets/escape.mp4'));
  await mkdir(path.join(root, 'assets/directory.mp4'));
  for (const asset of ['../outside.mp4', '/tmp/a.mp4', 'https://test/a.mp4', 'assets/x.jpg', 'assets/._clip.mp4',
    'assets/empty.mp4', 'assets/escape.mp4', 'assets/directory.mp4', 'assets/missing.mp4']) {
    await assert.rejects(service.start('demo', asset), { statusCode: 422 });
  }
  assert.equal(calls, 0);
});

test('project aliases and symlinked output directories cannot write outside project', async (t) => {
  const { temp, root, projectsDir, service } = await setup(t, extracted);
  const outside = path.join(temp, 'outside');
  await mkdir(outside);
  await symlink(outside, path.join(root, '_ui'));
  await assert.rejects(service.start('demo', 'assets/clip.mp4'), { statusCode: 422 });
  await assert.rejects(service.list('demo'), { statusCode: 422 });
  assert.deepEqual(await readdir(outside), []);
  await symlink(root, path.join(projectsDir, 'alias'));
  await assert.rejects(service.start('alias', 'assets/clip.mp4'), { statusCode: 422 });
});

test('unsafe extracted frame paths fail the analysis', async (t) => {
  const { service } = await setup(t, async () => result([{ time: 0, file: '../outside.jpg' }]));
  await service.start('demo', 'assets/clip.mp4');
  const [done] = await finish(service);
  assert.equal(done.status, 'failed');
  assert.match(done.error, /代表フレーム/);
});


test('symlinked frame output is rejected without reading an outside image', async (t) => {
  let outside;
  const { temp, service } = await setup(t, async ({ outputDir }) => {
    await symlink(outside, path.join(outputDir, 'frame-01.jpg'));
    return result();
  });
  outside = path.join(temp, 'outside.jpg');
  await writeFile(outside, 'outside image');
  await service.start('demo', 'assets/clip.mp4');
  const [done] = await finish(service);
  assert.equal(done.status, 'failed');
  assert.match(done.error, /代表フレーム/);
  assert.equal(await readFile(outside, 'utf8'), 'outside image');
});

test('empty frame results cannot be reported as completed or cached', async (t) => {
  const { service } = await setup(t, async () => result([]));
  await service.start('demo', 'assets/clip.mp4');
  const [done] = await finish(service);
  assert.equal(done.status, 'failed');
  assert.equal(done.frames.length, 0);
});


test('list marks missing, empty, or symlinked saved frames stale and start creates a fresh job', async (t) => {
  for (const status of ['completed', 'partial']) {
    for (const damage of ['missing', 'empty', 'symlink']) {
      await t.test(`${status}: ${damage}`, async (t) => {
        const { temp, root, service } = await setup(t, async (options) => {
          const output = await extracted(options);
          if (status === 'partial') output.verification.frames = 'partial';
          return output;
        });
        await service.start('demo', 'assets/clip.mp4');
        const [saved] = await finish(service);
        const frame = path.join(root, saved.frames[0].path);
        if (damage === 'empty') await writeFile(frame, '');
        else {
          await rm(frame);
          if (damage === 'symlink') {
            const outside = path.join(temp, 'outside-frame.jpg');
            await writeFile(outside, 'outside image');
            await symlink(outside, frame);
          }
        }
        const [stale] = await service.list('demo');
        assert.equal(stale.status, status);
        assert.equal(stale.stale, true);
        assert.match(stale.staleReason, /代表フレーム.*再解析/);
        const next = await service.start('demo', 'assets/clip.mp4');
        assert.equal(next.reused, false);
        assert.notEqual(next.analysis.id, saved.id);
        const analyses = await finish(service);
        assert.equal(analyses.find((analysis) => analysis.id === next.analysis.id).stale, undefined);
      });
    }
  }
});

test('legacy analyses remain readable, require upgrade, and are not reused', async (t) => {
  const { root, service } = await setup(t, extracted);
  await service.start('demo', 'assets/clip.mp4');
  const [current] = await finish(service);
  const savedPath = path.join(root, `_ui/media-analysis/${current.id}/analysis.json`);
  delete current.analysisVersion;
  delete current.intervals;
  delete current.verification.intervals;
  await writeFile(savedPath, JSON.stringify(current));
  const [legacy] = await service.list('demo');
  assert.equal(legacy.status, 'completed');
  assert.equal(legacy.upgradeRequired, true);
  assert.equal(legacy.stale, undefined);
  assert.equal(legacy.media.duration, 1);
  const retry = await service.start('demo', 'assets/clip.mp4');
  assert.equal(retry.reused, false);
  assert.notEqual(retry.analysis.id, current.id);
  assert.equal(retry.analysis.analysisVersion, 2);
  assert.equal(retry.analysis.intervals, null);
  assert.equal(retry.analysis.verification.intervals, 'not-run');
  await finish(service);
});

test('measured intervals and no-audio not-applicable state survive persistence and cache', async (t) => {
  const { root, service } = await setup(t, extracted);
  await service.start('demo', 'assets/clip.mp4');
  const [done] = await finish(service);
  assert.equal(done.analysisVersion, 2);
  assert.equal(done.verification.intervals, 'measured');
  assert.deepEqual(done.intervals, result().intervals);
  const persisted = JSON.parse(await readFile(path.join(root, `_ui/media-analysis/${done.id}/analysis.json`)));
  assert.deepEqual(persisted.intervals, result().intervals);
  assert.equal((await service.start('demo', 'assets/clip.mp4')).reused, true);
});

test('first-audio silence candidates preserve their own measured coverage', async (t) => {
  const { service } = await setup(t, async (options) => {
    const output = await extracted(options);
    output.media.audio = { present: true, streams: [{ codec: 'aac', channels: 2, sampleRate: 48000 }] };
    Object.assign(output.intervals.silence, { status: 'complete', coverage: { start: 0.1, end: 0.9 }, items: [{ start: 0.2, end: 0.7, duration: 0.5 }] });
    return output;
  });
  await service.start('demo', 'assets/clip.mp4');
  const [done] = await finish(service);
  assert.equal(done.status, 'completed');
  assert.deepEqual(done.intervals.silence.coverage, { start: 0.1, end: 0.9 });
  assert.equal(done.intervals.silence.audioStream, 0);
});

test('failed scans retain failure details as partial and are retried', async (t) => {
  for (const kind of ['sceneChanges', 'black', 'silence']) {
    await t.test(kind, async (t) => {
      const { service } = await setup(t, async (options) => {
        const output = await extracted(options);
        Object.assign(output.intervals[kind], { status: 'failed', items: [], coverage: null, error: 'scan timed out' });
        output.verification.intervals = 'partial';
        return output;
      });
      await service.start('demo', 'assets/clip.mp4');
      const [done] = await finish(service);
      assert.equal(done.status, 'partial');
      assert.equal(done.verification.intervals, 'partial');
      assert.equal(done.intervals[kind].error, 'scan timed out');
      assert.deepEqual(done.intervals[kind].items, []);
      const retry = await service.start('demo', 'assets/clip.mp4');
      assert.equal(retry.reused, false);
      assert.notEqual(retry.analysis.id, done.id);
      await finish(service);
    });
  }
});

test('malformed interval timestamps, coverage, states, and verification fail without measured claims', async (t) => {
  const cases = {
    'negative timestamp': (output) => { output.intervals.sceneChanges.items[0].time = -1; },
    'past coverage': (output) => { output.intervals.sceneChanges.items[0].time = 2; },
    'nonfinite score': (output) => { output.intervals.sceneChanges.items[0].score = NaN; },
    'duration mismatch': (output) => { output.intervals.black.items[0].duration = 0.8; },
    'backwards segment': (output) => { output.intervals.black.items[0].end = 0.1; },
    'null complete coverage': (output) => { output.intervals.black.coverage = null; },
    'coverage exceeds media': (output) => { output.intervals.black.coverage.end = 2; },
    'backwards coverage': (output) => { output.intervals.black.coverage = { start: 1, end: 0 }; },
    'invalid status': (output) => { output.intervals.black.status = 'unknown'; },
    'failed carries candidates': (output) => { output.intervals.black.status = 'failed'; output.verification.intervals = 'partial'; },
    'audio present not applicable': (output) => { output.media.audio.present = true; },
    'wrong audio stream': (output) => { output.intervals.silence.audioStream = 1; },
    'wrong settings': (output) => { output.intervals.silence.settings.noiseDb = -10; },
    'wrong verification': (output) => { output.verification.intervals = 'partial'; },
    'wrong version': (output) => { output.analysisVersion = 1; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    await t.test(name, async (t) => {
      const { service } = await setup(t, async (options) => { const output = await extracted(options); mutate(output); return output; });
      await service.start('demo', 'assets/clip.mp4');
      const [done] = await finish(service);
      assert.equal(done.status, 'failed');
      assert.equal(done.intervals, null);
      assert.equal(done.verification.intervals, 'not-run');
      assert.match(done.error, /区間解析/);
    });
  }
});

test('malformed current-version saved intervals cannot enter the reusable cache', async (t) => {
  const { root, service } = await setup(t, extracted);
  await service.start('demo', 'assets/clip.mp4');
  const [saved] = await finish(service);
  saved.intervals.sceneChanges.coverage = null;
  await writeFile(path.join(root, `_ui/media-analysis/${saved.id}/analysis.json`), JSON.stringify(saved));
  const [invalid] = await service.list('demo');
  assert.equal(invalid.upgradeRequired, true);
  assert.equal(invalid.stale, undefined);
  assert.equal(invalid.status, 'completed');
  const retry = await service.start('demo', 'assets/clip.mp4');
  assert.equal(retry.reused, false);
  assert.notEqual(retry.analysis.id, saved.id);
  await finish(service);
});

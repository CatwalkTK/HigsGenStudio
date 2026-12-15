import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';

// Exercise the render route without starting workers or loading the real projects.
const source = await readFile(new URL('./server.mjs', import.meta.url), 'utf8');
const functions = source.slice(source.indexOf('const startRender ='), source.indexOf('const WORKFLOW_STAGES ='));
const route = source.match(/^    if \(req.method === 'POST' && parts\[3\] === 'render'\) \{.*?^    \}/ms)[0];
const fields = source.match(/^    render(?:ing|Status): .+$/gm).join('\n');
const segment = { start: 0, end: 1 };

const fixture = async (t, failure) => {
  const root = await mkdtemp(path.join(tmpdir(), 'higsgen-render-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const output = path.join(root, 'demo/out/demo_edit.mp4');
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, 'previous');
  const calls = [];
  const finished = Promise.withResolvers();
  const { post, detail } = vm.runInNewContext(`
    ${functions}
    const slug = 'demo', parts = ['api', 'projects', slug, 'render'], res = {};
    ({ post: async (body) => { const req = { method: 'POST', body }; ${route} },
       detail: () => ({ ${fields} }) })
  `, {
    path, randomUUID, writeFile, mkdir, rename, createWriteStream,
    PROJECTS_DIR: root, runningRenders: new Map(),
    readBody: (req) => req.body, json: (_, code) => code,
    sourceVideoOf: () => 'input.mp4', sourceAudioOf: () => null,
    ffprobeMedia: async (src) => ({ hasAudio: true, duration: failure === 'empty' && src !== 'input.mp4' ? 0 : 1 }),
    runFfmpeg: async (args) => {
      calls.push({ args, status: structuredClone(detail().renderStatus) });
      if (!args.includes('concat')) return;
      await writeFile(args.at(-1), 'new');
      if (failure === 'concat') throw new Error('concat failed');
    },
    rm: async (...args) => {
      await rm(...args);
      if (calls.length) finished.resolve();
    },
  });
  return { post, detail: () => structuredClone(detail()), calls, finished: finished.promise, output };
};

test('render rejects invalid settings before launching a job', async (t) => {
  const { post, calls } = await fixture(t);
  for (const options of [
    { segments: [] }, { segments: [null] }, { segments: Array(129).fill(segment) },
    { quality: 'draft' }, { canvas: null }, { canvas: { fps: 29 } },
    { canvas: { width: 1921 } }, { canvas: { height: 0 } }, { canvas: { height: 3842 } },
    { canvas: { width: 3840, height: 2162 } },
  ]) assert.equal(await post({ segments: [segment], ...options }), 422);
  assert.equal(calls.length, 0);
});

test('portrait master reports segment progress, rejects concurrent jobs and publishes only on success', async (t) => {
  const { post, detail, calls, finished, output } = await fixture(t);
  const body = { segments: Array(128).fill(segment), quality: 'master', canvas: { width: 2160, height: 3840, fps: 60 } };
  assert.deepEqual(detail(), { rendering: false, renderStatus: null });
  assert.deepEqual(await Promise.all([post(body), post(body)]), [202, 409]);
  assert.equal(detail().rendering, true);
  await finished;
  const { args } = calls[0];
  assert.match(args[args.indexOf('-vf') + 1], /scale=2160:3840:/);
  assert.equal(args[args.indexOf('-r') + 1], '60');
  assert.equal(args[args.indexOf('-crf') + 1], '15');
  assert.equal(args[args.indexOf('-preset') + 1], 'medium');
  assert.deepEqual(calls[1].status, { state: 'running', completed: 1, total: 128 });
  assert.deepEqual(detail(), { rendering: false, renderStatus: { state: 'done', completed: 128, total: 128, file: 'out/demo_edit.mp4' } });
  assert.equal(await readFile(output, 'utf8'), 'new');
});

test('default render keeps the previous file if concat fails after writing', async (t) => {
  const { post, detail, calls, finished, output } = await fixture(t, 'concat');
  assert.equal(await post({ segments: [segment] }), 202);
  await finished;
  const { args } = calls[0];
  assert.equal(args[args.indexOf('-r') + 1], '24');
  assert.equal(args[args.indexOf('-crf') + 1], '18');
  assert.equal(args[args.indexOf('-preset') + 1], 'veryfast');
  assert.equal(await readFile(output, 'utf8'), 'previous');
  assert.deepEqual(detail(), { rendering: false, renderStatus: { state: 'failed', completed: 1, total: 1, error: 'concat failed' } });
});

test('standard honors explicit frame rates and never publishes an empty video', async (t) => {
  for (const fps of [24, 25, 30, 50, 60]) {
    const { post, detail, calls, finished, output } = await fixture(t, 'empty');
    assert.equal(await post({ segments: [segment], quality: 'standard', canvas: { width: 3840, height: 2160, fps } }), 202);
    await finished;
    const { args } = calls[0];
    assert.equal(args[args.indexOf('-r') + 1], String(fps));
    assert.equal(detail().renderStatus.state, 'failed');
    assert.equal(await readFile(output, 'utf8'), 'previous');
  }
});

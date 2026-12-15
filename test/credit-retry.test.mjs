import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { HiggsfieldExecutionWorker } from '../platform/higgsfield-executor.mjs';
import { PlatformService } from '../platform/service.mjs';
import { ModelAdapterRegistry } from '../platform/model-adapters.mjs';
import { JsonPlatformStore } from '../platform/store.mjs';
import { entity, makeId } from '../platform/state.mjs';

const fixture = async (t, creditLimit = 200) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'higsgen-credit-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = path.join(root, 'projects', 'film');
  await mkdir(dir, { recursive: true });
  const store = new JsonPlatformStore(path.join(root, 'state', 'platform.json'));
  const models = new ModelAdapterRegistry({ auto: { virtual: true }, 'minimax-h3': { model: 'seedance_2_5', duration: 30, estCost: 195, nativeAudio: true } });
  const service = new PlatformService({ store, models, root });
  await service.initialize();
  const user = service.localUserId;
  const production = await service.createProduction({
    workspaceId: service.defaultWorkspaceId, title: 'Film', legacyProjectSlug: 'film', targetDuration: 15,
    metadata: { creditLimit, cinema: { mode: 'cinema-production', targetDuration: 15, defaultModelAdapter: 'auto' } },
  }, user);
  const sequence = await service.createGraphNode('sequences', production.id, { name: 'Main' }, user);
  const scene = await service.createGraphNode('scenes', sequence.id, { name: 'Scene' }, user);
  for (const name of ['A', 'B']) await service.createGraphNode('shots', scene.id, { name, duration: 7, metadata: { prompt: name } }, user);
  await store.transaction((state) => {
    for (const scopeId of ['brief', 'story', 'characters', 'storyboard']) {
      state.approvals.push(entity(makeId('approval'), { productionId: production.id, scopeType: 'stage', scopeId, status: 'approved' }));
    }
  });
  const quotes = [], submissions = [], waits = [];
  const session = {
    credits: 500, failAt: null,
    model: async () => ({ parameters: [], aspect_ratios: ['auto'] }),
    estimateVideo: async (req) => { quotes.push(req.prompt); return { credits: 64 }; },
    balance: async () => ({ credits: session.credits }),
    generateVideo: async (req) => {
      submissions.push(req.prompt);
      if (session.failAt === submissions.length) throw new Error('Out of credits on plus (monthly) plan in Private workspace.');
      session.credits -= 64;
      return { jobId: `job-${submissions.length}` };
    },
    waitForVideo: async (id) => { waits.push(id); return { resultUrl: 'https://video.invalid/' + id }; },
    close: async () => {},
  };
  const worker = new HiggsfieldExecutionWorker({
    service, root, runtime: { session: async () => session },
    fetchImpl: async (url) => new Response(Buffer.from('mock-video-' + url)),
  });
  const create = () => service.createCinemaExecution(production.id, {}, user);
  const run = async () => worker.run((await create()).id);
  return { root, dir, service, store, user, production, session, worker, create, run, quotes, submissions, waits };
};

test('credit guard checks the entire remaining quote before any paid submission', async (t) => {
  const f = await fixture(t);
  f.session.credits = 80;
  const result = await f.run();
  assert.equal(f.quotes.length, 2);
  assert.equal(f.submissions.length, 0);
  assert.equal(result.status, 'needs-credits');
  assert.equal(result.quotedCredits, 128);
  assert.equal(result.actualCredits, 0);
  assert.equal(result.creditCheck.available, 80);
  assert.equal(result.creditCheck.required, 128);
});

test('recovery skips the verified shot even across an intervening failed attempt', async (t) => {
  const f = await fixture(t);
  f.session.failAt = 2;
  const first = await f.run();
  assert.equal(first.status, 'failed');
  const original = first.tasks[0];
  assert.equal(first.actualCredits, 64);
  f.session.credits = 4.82;
  const second = await f.run();
  assert.equal(second.status, 'needs-credits');
  assert.equal(second.reusedCount, 1);
  assert.equal(second.quotedCredits, 64);
  assert.equal(f.submissions.length, 2);
  f.session.credits = 64;
  const last = await f.run();
  assert.equal(last.status, 'rendering');
  assert.equal(last.tasks[0].result.reusedFromTaskId, original.id);
  assert.equal(last.tasks[0].result.credits, 0);
  assert.equal(last.actualCredits, 64);
  assert.equal(last.quotedCredits, 64);
  assert.deepEqual(last.quoteProgress, { completed: 1, total: 1 });
  assert.deepEqual(last.generationProgress, { completed: 2, total: 2 });
  assert.equal(last.renderTask.payload.sources[0].localPath, original.result.localPath);
  assert.deepEqual(last.renderTask.payload.sources.map((s) => s.jobId), ['job-1', 'job-3']);
  assert.equal(f.quotes.length, 4);
  assert.equal(f.submissions.length, 3);
  const ledger = JSON.parse(await readFile(path.join(f.dir, 'ledger.json'), 'utf8'));
  assert.equal(ledger.length, 3);
  assert.equal(ledger.reduce((sum, row) => sum + row.credits, 0), 128);
});

test('an unknown or unavailable balance fails closed and replaces stale cached credits', async (t) => {
  const f = await fixture(t);
  const cache = path.join(f.root, 'state', 'balance.json');
  await writeFile(cache, JSON.stringify({ credits: 3588 }));
  for (const value of [null, '', -1, false, 'unavailable']) {
    f.session.credits = value;
    const execution = await f.run();
    assert.equal(execution.status, 'needs-credits');
    assert.equal(execution.creditCheck.available, null);
  }
  f.session.balance = async () => { throw new Error('disconnected'); };
  const blocked = await f.run();
  assert.equal(blocked.status, 'needs-credits');
  assert.equal(blocked.creditCheck.available, null);
  assert.equal(JSON.parse(await readFile(cache, 'utf8')).credits, null);
  assert.equal(f.submissions.length, 0);
});

test('the selected workspace wins over an unrelated account balance, even after overage approval', async (t) => {
  const f = await fixture(t, 100);
  f.session.listWorkspaces = async () => [
    { credits: 3588 }, { is_selected: true, credits: '4.82', plan_type: 'plus' },
  ];
  const quoted = await f.run();
  assert.equal(quoted.status, 'needs-approval');
  assert.equal(f.submissions.length, 0);
  await f.service.authorizeCinemaExecution(quoted.id, { confirm: true }, f.user);
  const result = await f.worker.run(quoted.id);
  assert.equal(result.status, 'needs-credits');
  assert.equal(result.creditCheck.available, 4.82);
  assert.equal(result.creditCheck.required, 128);
  assert.equal(f.submissions.length, 0);
  assert.equal((await f.run()).status, 'needs-approval');
});

test('the balance is rechecked before each new submission', async (t) => {
  const f = await fixture(t);
  const balances = [128, 4.82];
  f.session.balance = async () => ({ credits: balances.shift() });
  const blocked = await f.run();
  assert.equal(blocked.status, 'needs-credits');
  assert.equal(blocked.actualCredits, 64);
  assert.equal(blocked.creditCheck.required, 64);
  assert.equal(blocked.creditCheck.available, 4.82);
  assert.equal(f.submissions.length, 1);
  assert.equal((await f.worker.run(blocked.id)).status, 'needs-credits');
  assert.equal(f.submissions.length, 1);
});

test('a paid checkpoint is collected without resubmitting when the balance is now empty', async (t) => {
  const f = await fixture(t);
  const collect = f.session.waitForVideo;
  f.session.waitForVideo = async () => { throw new Error('temporary disconnect'); };
  const first = await f.create();
  await assert.rejects(f.worker.run(first.id), /temporary disconnect/);
  assert.equal(f.submissions.length, 1);
  f.session.credits = 0;
  f.session.waitForVideo = collect;
  const blocked = await f.worker.run(first.id);
  assert.equal(blocked.status, 'needs-credits');
  assert.deepEqual(f.waits, ['job-1']);
  assert.equal(blocked.tasks[0].status, 'succeeded');
  assert.equal(blocked.creditCheck.required, 64);
  assert.equal(f.submissions.length, 1);
});

test('a changed clip cannot be silently replaced with a paid generation even below the budget', async (t) => {
  const f = await fixture(t);
  f.session.failAt = 2;
  const failed = await f.run();
  await writeFile(path.join(f.root, failed.tasks[0].result.localPath), 'another file');
  const retry = await f.service.createCinemaExecution(f.production.id, { expectedReuseCount: 1 }, f.user);
  const quoted = await f.worker.run(retry.id);
  assert.equal(quoted.reusedCount, 0);
  assert.equal(quoted.reuseChanged, true);
  assert.equal(quoted.status, 'needs-approval');
  assert.equal(quoted.quotedCredits, 128);
  assert.equal(quoted.overLimit, false);
  assert.equal(f.submissions.length, 2);
});

test('render-only recovery carries every successful clip forward; a finished movie starts a new take', async (t) => {
  const f = await fixture(t);
  const done = await f.run();
  assert.equal(done.status, 'rendering');
  const claimRender = () => f.service.claimExecutionTask({ productionId: f.production.id, type: 'render-final' }, f.user);
  const render = await claimRender();
  await f.service.completeExecutionTask(render.task.id, { status: 'failed', error: 'render interrupted' }, f.user);
  f.session.credits = 0;
  const retry = await f.run();
  assert.equal(retry.status, 'rendering');
  assert.equal(retry.reusedCount, 2);
  assert.equal(retry.actualCredits, 0);
  assert.equal(retry.renderTask.payload.sources.length, 2);
  assert.equal(f.quotes.length, 2);
  assert.equal(f.submissions.length, 2);
  const next = await claimRender();
  await f.service.completeExecutionTask(next.task.id, { status: 'succeeded', result: {} }, f.user);
  const fresh = await f.run();
  assert.equal(fresh.status, 'needs-credits');
  assert.equal(fresh.reusedCount, 0);
  assert.equal(f.quotes.length, 4);
  assert.equal(f.submissions.length, 2);
});

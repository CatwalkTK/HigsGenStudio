import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

// Exercise the actual browser handlers without booting the app. Only external
// effects (network, render, timers) are stubbed; no copy of the state logic lives here.
const source = await readFile(new URL('../ui/public/app.js', import.meta.url), 'utf8');
const declaration = (name) => {
  const start = source.indexOf(`const ${name} =`);
  assert.notEqual(start, -1, `Missing browser declaration: ${name}`);
  const next = /^const /gm;
  next.lastIndex = start + 1;
  return source.slice(start, next.exec(source)?.index ?? source.length);
};
const deferred = () => {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
};
const timeline = (revision, name = 'scene') => ({ version: 2, revision, scenes: [{ id: 'one', name, duration: 3 }], duration: 3 });
const response = (slug, revision, name = 'scene') => ({ project: { slug, timeline: timeline(revision, name), timelineDigest: `digest-${slug}-${revision}` } });

const harness = (api) => {
  const calls = { saveScheduled: 0, planShown: 0 };
  const modal = { hidden: true };
  const modalBody = { firstElementChild: { kind: 'original-content' } };
  const nodes = new Map([['#modal', modal], ['#modal-body', modalBody]]);
  const context = {
    api, localStorage: { getItem: () => 'editor' }, clone: structuredClone, window: {},
    WORKFLOW_KEYS: [], clearTimeout() {},
    $: (selector) => { if (!nodes.has(selector)) nodes.set(selector, {}); return nodes.get(selector); },
    $$: () => [],
    renderTopStatus() {}, renderRightDock() {}, renderStudio() {}, renderAiPanel() {}, schedulePoll() {}, toast() {},
    scheduleSave() { calls.saveScheduled++; },
    showEvidenceEditPlan() { calls.planShown++; modal.hidden = false; modalBody.firstElementChild = { kind: 'edit-plan' }; },
  };
  vm.createContext(context);
  for (const name of ['state', 'mediaAnalysisState', 'editPlanState', 'setTimelineBaseline', 'saveTimeline', 'loadProject', 'createEvidenceEditPlan']) {
    vm.runInContext(`${declaration(name)}\nglobalThis.${name} = ${name};`, context);
  }
  context.setDirty = (dirty) => { context.state.dirty = dirty; };
  context.scenes = () => context.state.timeline?.scenes ?? [];
  const select = (slug, revision) => {
    const result = response(slug, revision);
    context.state.project = result.project;
    context.state.timeline = structuredClone(result.project.timeline);
    context.state.dirty = false;
    context.state.rightTab = 'ai';
    context.mediaAnalysisState.slug = slug;
    context.setTimelineBaseline(result.project.timeline, result.project.timelineDigest);
  };
  select('a', 1);
  return { context, calls, modal, modalBody, select };
};

test('a project GET issued before edit-plan apply cannot restore the pre-apply timeline', async () => {
  const get = deferred();
  const { context } = harness(() => get.promise);
  const loading = context.loadProject('a', { preserve: true });
  // A server-confirmed edit-plan apply installs the newer timeline and baseline.
  const applied = response('a', 2, 'applied scene');
  context.state.timeline = structuredClone(applied.project.timeline);
  context.state.project.timeline = structuredClone(applied.project.timeline);
  context.setTimelineBaseline(applied.project.timeline, applied.project.timelineDigest);
  get.resolve(response('a', 1));
  await loading;
  assert.equal(context.state.timeline.revision, 2);
  assert.equal(context.state.timeline.scenes[0].name, 'applied scene');
  assert.equal(context.state.timelineBaseline.digest, 'digest-a-2');
  assert.equal(context.state.project.timeline.revision, 2);
});

test('failed save in project A reschedules dirty project B after B debounce was blocked', async () => {
  const save = deferred();
  const requests = [];
  const { context, calls, select } = harness((url) => { requests.push(url); return save.promise; });
  context.state.dirty = true;
  const pending = context.saveTimeline();
  select('b', 5);
  context.state.timeline.scenes[0].name = 'new B edit';
  context.state.dirty = true;
  await context.saveTimeline(); // B's debounce fires while A holds the save slot.
  assert.deepEqual(requests, ['/api/projects/a/timeline']);
  save.reject(new Error('A network request failed'));
  await pending;
  assert.equal(context.state.project.slug, 'b');
  assert.equal(context.state.timeline.scenes[0].name, 'new B edit');
  assert.equal(context.state.dirty, true);
  assert.equal(context.state.saving, false);
  assert.equal(calls.saveScheduled, 1);
});

test('the last requested project stays selected when an older project GET finishes later', async () => {
  const b = deferred(), c = deferred();
  const { context } = harness((url) => url.endsWith('/b') ? b.promise : c.promise);
  const loadingB = context.loadProject('b');
  const loadingC = context.loadProject('c');
  c.resolve(response('c', 7));
  await loadingC;
  b.resolve(response('b', 3));
  await loadingB;
  assert.equal(context.state.project.slug, 'c');
  assert.equal(context.state.timeline.revision, 7);
  assert.equal(context.state.timelineBaseline.digest, 'digest-c-7');
});

test('an approval response cannot start work in a different project', async () => {
  const result = deferred();
  const { context, select } = harness(() => result.promise);
  const started = [];
  context.$('#stage-feedback-brief').value = '';
  context.startWorkflowStep = (key) => started.push(key);
  vm.runInContext(declaration('reviewWorkflowStage') + '\nglobalThis.approve = reviewWorkflowStage;', context);
  const pending = context.approve('brief', 'approved');
  select('b', 2);
  result.resolve({ approvals: { stages: { brief: { status: 'approved' } } } });
  await pending;
  assert.equal(context.state.project.approvals, undefined);
  assert.deepEqual(started, []);
});

test('shotlist completion only advances the connected project still open for production', async (t) => {
  for (const target of ['editor', 'home', 'other-project', 'disconnected']) {
    await t.test(target, async () => {
      const get = deferred();
      const { context, select } = harness(() => get.promise);
      const started = [];
      context.state.mode = 'editor';
      context.state.higgsfield = { authenticated: true, connected: target !== 'disconnected' };
      Object.assign(context.state.project, { running: true, runningTarget: 'shotlist' });
      context.setTimeout = (callback) => { context.poll = callback; };
      context.createCinemaExecution = () => started.push(context.state.project.slug);
      context.EXECUTION_ACTIVE = new Set();
      context.latestExecution = () => null;
      vm.runInContext(declaration('schedulePoll') + '\nschedulePoll();', context);
      const pending = context.poll();
      if (target === 'home') context.state.mode = 'home';
      if (target === 'other-project') select('b', 1);
      const next = response('a', 2);
      next.project.phases = [{ key: 'shotlist', status: 'done' }];
      get.resolve(next);
      await pending;
      assert.deepEqual(started, target === 'editor' ? ['a'] : []);
      assert.equal(context.state.project.slug, target === 'other-project' ? 'b' : 'a');
    });
  }
});

test('a late edit-plan response preserves another modal and keeps its plan available', async (t) => {
  for (const stillOpen of [true, false]) {
    await t.test(stillOpen ? 'another form is open' : 'another form was opened and closed', async () => {
      const request = deferred();
      const { context, calls, modal, modalBody } = harness(() => request.promise);
      const pending = context.createEvidenceEditPlan();
      const form = { kind: 'new-project-form', unsavedTitle: 'Keep this draft' };
      modalBody.firstElementChild = form;
      modal.hidden = !stillOpen;
      request.resolve({ plan: { id: 'saved-plan', changes: [] } });
      await pending;
      assert.equal(calls.planShown, 0);
      assert.equal(modalBody.firstElementChild, form);
      assert.equal(modal.hidden, !stillOpen);
      assert.equal(context.editPlanState.plan.id, 'saved-plan');
      assert.equal(context.editPlanState.creating, false);
    });
  }
});

test('an unchanged editor context still automatically opens its completed edit plan', async () => {
  const request = deferred();
  const { context, calls } = harness(() => request.promise);
  const pending = context.createEvidenceEditPlan();
  request.resolve({ plan: { id: 'saved-plan', changes: [] } });
  await pending;
  assert.equal(calls.planShown, 1);
  assert.equal(context.editPlanState.plan.id, 'saved-plan');
});

test('editing again during autosave preserves the newer draft and saves it against the returned baseline', async () => {
  const first = deferred(), second = deferred();
  const requests = [];
  const { context, calls } = harness((url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    return requests.length === 1 ? first.promise : second.promise;
  });
  context.state.timeline.scenes[0].name = 'first edit';
  context.state.dirty = true;
  const savingFirst = context.saveTimeline();
  context.state.timeline.scenes[0].name = 'newer edit';
  first.resolve({ timeline: timeline(2, 'first edit'), timelineDigest: 'digest-a-2' });
  await savingFirst;
  assert.equal(context.state.timeline.scenes[0].name, 'newer edit');
  assert.equal(context.state.timelineBaseline.revision, 2);
  assert.equal(context.state.dirty, true);
  assert.equal(calls.saveScheduled, 1);
  const savingSecond = context.saveTimeline();
  assert.equal(requests[1].body.baseRevision, 2);
  assert.equal(requests[1].body.baseDigest, 'digest-a-2');
  assert.equal(requests[1].body.timeline.scenes[0].name, 'newer edit');
  second.resolve({ timeline: timeline(3, 'newer edit'), timelineDigest: 'digest-a-3' });
  await savingSecond;
  assert.equal(context.state.dirty, false);
  assert.equal(context.state.timeline.revision, 3);
  assert.equal(context.state.timeline.scenes[0].name, 'newer edit');
});

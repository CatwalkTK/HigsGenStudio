import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const source = await readFile(new URL('../ui/public/app.js', import.meta.url), 'utf8');
const declaration = (name) => {
  const start = source.indexOf(`const ${name} =`);
  assert.notEqual(start, -1, `Missing browser declaration: ${name}`);
  const next = /^(?:const|let) /gm;
  next.lastIndex = start + 1;
  return source.slice(start, next.exec(source)?.index ?? source.length);
};
const start = source.indexOf('const executionMessage =');
const end = source.indexOf('const generationNotice =', start);
assert.ok(start >= 0 && end > start);
const helpers = ['esc', 'EXECUTION_ACTIVE', 'EXECUTION_LABELS', 'executionProgress'].map(declaration).join('\n');
const render = (execution, running = false) => vm.runInNewContext(
  `${helpers}\n${source.slice(start, end)}\nrenderExecutionDetails(execution)`,
  { state: { project: { running } }, execution: { id: 'run-1', createdAt: '2026-01-01T00:00:00Z', ...execution } },
);
const shortage = 'Out of credits on plus (monthly) plan in Private workspace.';
const shot = { type: 'generate-shot', order: 1, status: 'failed', error: shortage, quote: { credits: 12 } };

test('a credit failure is explained once with the cut while activity keeps its times and other errors', () => {
  const at = '2026-01-01T00:00:05Z';
  const html = render({
    status: 'failed', tasks: [shot, { ...shot, order: 2, error: 'other <task>' }],
    events: [
      { status: 'generating', message: 'generate-shot claimed by worker' },
      { status: 'failed', message: 'other <event>' },
      { status: 'failed', message: shortage, at },
    ],
  });
  assert.equal(html.match(/残高不足/g)?.length, 1);
  assert.match(html, /停止理由.*カット2.*残高不足/);
  assert.doesNotMatch(html, /Out of credits|Private workspace/);
  assert.equal(html.match(/<time>/g).length, 3);
  assert.ok(html.includes(`<time>${new Date(at).toLocaleString('ja-JP')}</time>`));
  assert.match(html, /動画生成タスクを開始/);
  assert.match(html, /other &lt;event&gt;/);
  assert.match(html, /other &lt;task&gt;/);
});

test('an event-only failure and a repeated ordinary task error each keep one explanation', () => {
  const html = render({ status: 'failed', events: [{ status: 'failed', message: shortage }] });
  assert.equal(html.match(/残高不足/g)?.length, 1);
  assert.doesNotMatch(html, /Out of credits/);
  const error = 'worker <offline>';
  const ordinary = render({ status: 'failed', tasks: [{ ...shot, error }], events: [{ status: 'failed', message: error }] });
  assert.equal(ordinary.match(/worker &lt;offline&gt;/g)?.length, 1);
});

test('a wrapped provider error keeps the event context without repeating the shortage', () => {
  const html = render({
    status: 'failed', tasks: [shot],
    events: [{ status: 'failed', message: `task-2: ${shortage} Retry failed: timeout` }],
  });
  assert.equal(html.match(/残高不足/g)?.length, 1);
  assert.match(html, /task-2: .*Retry failed: timeout/);
  assert.doesNotMatch(html, /Out of credits/);
});

test('new estimates, overall progress and zero actual credits distinguish reused and newly generated cuts', () => {
  const html = render({
    status: 'rendering', quotedCredits: 12, actualCredits: 0, creditLimit: 50, reusedCount: 1,
    quoteProgress: { completed: 1, total: 1 }, generationProgress: { completed: 2, total: 2 },
    tasks: [
      { type: 'generate-shot', order: 0, status: 'succeeded', quote: null, result: { reusedFromTaskId: 'old', credits: 0 } },
      { type: 'generate-shot', order: 1, status: 'succeeded', quote: { credits: 12 }, result: { credits: 0 } },
    ],
  }).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
  assert.match(html, /見積り 12\.0 cr 実績 0\.0 cr 上限 50\.0 cr/);
  assert.match(html, /新規.*見積り 1\/1/);
  assert.match(html, /動画生成 2\/2.*再利用 1/);
  assert.match(html, /カット1 再利用 実績 0\.0 cr/);
  assert.match(html, /カット2 生成済み 実績 0\.0 cr/);
  assert.doesNotMatch(html, /実績 12\.0 cr/);
});

test('approval and resume retain their original action attributes and running guard', () => {
  const pending = render({ status: 'needs-approval', quotedCredits: 60, creditLimit: 50 });
  assert.match(pending, /上限を 10\.0 cr 超過/);
  assert.match(pending, /<button class="btn primary" data-exec-authorize="run-1">超過を承認して生成<\/button>/);
  assert.doesNotMatch(pending, /data-exec-resume/);
  for (const status of ['quoting', 'queued', 'generating']) {
    const html = render({ status });
    assert.match(html, /<button class="btn primary" data-exec-resume="run-1">MCP実行を再開<\/button>/);
    assert.doesNotMatch(html, /data-exec-authorize/);
    assert.doesNotMatch(render({ status }, true), /data-exec-resume/);
  }
});

test('an already duplicated provider string becomes one readable error', () => {
  const html = render({ status: 'failed', tasks: [{ ...shot, error: shortage + shortage }], events: [{ status: 'failed', message: shortage }] });
  assert.equal(html.match(/残高不足/g)?.length, 1);
  assert.doesNotMatch(html, /Out of credits/);
});

const renderConsole = (credits, status = 'failed') => {
  const browserHelpers = [
    'round3', 'latestExecution', 'creditPauseLabel', 'mvVocalReady', 'creditGate', 'generationNotice',
    'renderCreditPanel', 'renderExecutionConsole',
  ].map(declaration).join('\n');
  const project = {
    meta: { creditLimit: 400 }, cinema: {
      retry: { remainingCount: 14, reusedCount: 1, estimatedCredits: 944 },
      executions: [{ id: 'run', tasks: [shot], status, quotedCredits: 950, creditLimit: 400 }],
    },
  };
  return vm.runInNewContext(
    `${helpers}\n${source.slice(start, end)}\n${browserHelpers}\nrenderExecutionConsole(state.project, true)`,
    { state: { project, higgsfield: { authenticated: true, connected: true, account: { credits } } },
      approvalReady: () => true, renderReferenceInspector: () => '' },
  );
};

test('a retry shows the shortfall for unfinished shots, and re-enables only at sufficient balance', () => {
  const html = renderConsole(4.82);
  assert.match(html, /残り14カット · 1カット再利用予定/);
  assert.match(html, /前回見積り <b>944 cr/);
  assert.match(html, /現在の残高 <b>4\.82 cr/);
  assert.match(html, /あと <b>939\.18 cr/);
  assert.match(html, /data-higgsfield-refresh>残高を再確認/);
  assert.match(html, /data-exec-create disabled/);
  assert.match(renderConsole(null), /data-exec-create disabled/);
  const enough = renderConsole(944);
  assert.match(enough, /data-exec-create [^>]*>残り14カットを再見積り・生成/);
  assert.doesNotMatch(enough, /data-exec-create disabled|あと <b>/);
});

test('an overage uses the new quote and cannot be authorized when the current wallet is short', () => {
  assert.match(renderConsole(944, 'needs-approval'), /data-exec-authorize="run" disabled/);
  assert.match(renderConsole(950, 'needs-approval'), /data-exec-authorize="run">/);
});

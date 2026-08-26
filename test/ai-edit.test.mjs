import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aiEditQuoteAuthorized,
  assertAiEditTransition,
  buildAiEditWorkerPrompt,
  normalizeAiEditInput,
  normalizeLiveQuote,
  validateAiEditResultShape,
} from '../platform/ai-edit.mjs';

test('AI edit input assigns safety policy by edit type', () => {
  const request = normalizeAiEditInput({ type: 'regenerate', sceneId: 'scene-01' }, { engine: 'seedance-2', creditLimit: 100 });
  assert.equal(request.requiresApproval, true);
  assert.equal(request.requiresLiveQuote, true);
  assert.equal(request.resultKind, 'video');
  assert.equal(request.creditLimit, 100);
});

test('AI edit transitions require explicit overage authorization path', () => {
  assert.equal(assertAiEditTransition('queued', 'running'), 'running');
  assert.equal(assertAiEditTransition('running', 'needs-approval'), 'needs-approval');
  assert.equal(assertAiEditTransition('needs-approval', 'queued'), 'queued');
  assert.throws(() => assertAiEditTransition('needs-approval', 'completed'), /変更できません/);
});

test('AI edit live quotes and generation evidence are mandatory', () => {
  assert.throws(() => normalizeLiveQuote({ credits: 20 }), /実測estimate_video_cost/);
  const request = normalizeAiEditInput({ type: 'extend' }, { creditLimit: 100 });
  assert.throws(() => validateAiEditResultShape(request, { localPath: 'clip.mp4' }), /jobId/);
  assert.doesNotThrow(() => validateAiEditResultShape(request, {
    localPath: 'projects/demo/assets/clips/edit.mp4',
    jobId: 'provider-job',
    ledgerRecorded: true,
  }));
});

test('AI edit overage approval is capped at the explicitly approved quote', () => {
  const request = { creditLimit: 100, overageApprovedBy: 'producer', overageApprovedCredits: 120 };
  assert.equal(aiEditQuoteAuthorized(request, { credits: 120 }), true);
  assert.equal(aiEditQuoteAuthorized(request, { credits: 121 }), false);
  assert.equal(aiEditQuoteAuthorized({ creditLimit: 100 }, { credits: 99 }), true);
});

test('AI edit worker prompt preserves credit and timeline handoff rules', () => {
  const request = { id: 'edit-1', type: 'regenerate', instruction: 'redo', requiresLiveQuote: true, resultKind: 'video', creditLimit: 80 };
  const prompt = buildAiEditWorkerPrompt({ slug: 'demo', request, port: 4649 });
  assert.match(prompt, /estimate_video_cost/);
  assert.match(prompt, /status=needs-approval/);
  assert.match(prompt, /timeline\.jsonは直接書き換えず/);
});

test('dialogue rewrite keeps the language and exact wording supplied by the user', () => {
  const request = {
    id: 'edit-dialogue', type: 'dialogue-rewrite', instruction: '「今日は新商品を紹介します」',
    requiresLiveQuote: true, resultKind: 'audio', creditLimit: 80,
  };
  const prompt = buildAiEditWorkerPrompt({ slug: 'demo', request, port: 4649 });
  assert.match(prompt, /DIALOGUE LANGUAGE LOCK \(MANDATORY\)/);
  assert.match(prompt, /Do not translate, localize, paraphrase/);
});

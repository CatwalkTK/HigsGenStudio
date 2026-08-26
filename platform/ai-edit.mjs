import { dialogueLanguageLock } from './dialogue-language.mjs';

export const AI_EDIT_TYPE_RULES = {
  extend: { label: 'AI extension', requiresApproval: true, requiresLiveQuote: true, resultKind: 'video' },
  regenerate: { label: 'Video regeneration', requiresApproval: true, requiresLiveQuote: true, resultKind: 'video' },
  continuity: { label: 'Continuity analysis', requiresApproval: false, requiresLiveQuote: false, resultKind: 'report' },
  'stem-separate': { label: 'Audio stem separation', requiresApproval: false, requiresLiveQuote: false, resultKind: 'stems' },
  'dialogue-rewrite': { label: 'Dialogue rewrite', requiresApproval: true, requiresLiveQuote: true, resultKind: 'audio' },
  reframe: { label: 'AI reframe', requiresApproval: true, requiresLiveQuote: true, resultKind: 'video' },
  'object-remove': { label: 'Object removal', requiresApproval: true, requiresLiveQuote: true, resultKind: 'video' },
};

export const AI_EDIT_STATUSES = ['queued', 'running', 'needs-approval', 'completed', 'failed', 'cancelled'];
export const AI_EDIT_ACTIVE_STATUSES = ['queued', 'running', 'needs-approval'];

const fail = (message, statusCode = 422) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  throw error;
};

export const aiEditRule = (type) => AI_EDIT_TYPE_RULES[type] ?? null;

export const normalizeAiEditInput = (input = {}, context = {}) => {
  const type = String(input.type ?? '');
  const rule = aiEditRule(type);
  if (!rule) fail(`未対応のAI編集: ${type}`);
  const targetDuration = input.targetDuration == null ? null : Number(input.targetDuration);
  if (targetDuration != null && (!Number.isFinite(targetDuration) || targetDuration < 0.2 || targetDuration > 120)) {
    fail('targetDuration は0.2〜120秒で指定してください');
  }
  const creditLimit = Number(context.creditLimit ?? input.creditLimit ?? 100);
  if (!Number.isFinite(creditLimit) || creditLimit < 0) fail('creditLimit は0以上で指定してください');
  return {
    type,
    sceneId: input.sceneId ? String(input.sceneId) : null,
    instruction: String(input.instruction ?? '').trim().slice(0, 12000),
    targetDuration,
    engine: String(input.engine ?? context.engine ?? ''),
    estimatedCredits: input.estimatedCredits != null && Number.isFinite(Number(input.estimatedCredits)) ? Number(input.estimatedCredits) : null,
    creditLimit,
    references: input.references && typeof input.references === 'object' ? structuredClone(input.references) : null,
    requiresApproval: rule.requiresApproval,
    requiresLiveQuote: rule.requiresLiveQuote,
    resultKind: rule.resultKind,
  };
};

const transitions = {
  queued: new Set(['running', 'cancelled', 'failed']),
  running: new Set(['needs-approval', 'completed', 'failed', 'cancelled']),
  'needs-approval': new Set(['queued', 'cancelled']),
  completed: new Set(),
  failed: new Set(),
  cancelled: new Set(),
};

export const assertAiEditTransition = (from, to) => {
  const current = from === 'pending' ? 'queued' : String(from ?? 'queued');
  const next = String(to ?? '');
  if (!AI_EDIT_STATUSES.includes(next)) fail(`AI編集依頼のstatusが不正です: ${next}`);
  if (current === next) return next;
  if (!transitions[current]?.has(next)) fail(`AI編集依頼を ${current} から ${next} へ変更できません`, 409);
  return next;
};

export const normalizeLiveQuote = (value) => {
  if (!value || value.live !== true) fail('Higgsfield MCPの実測estimate_video_cost結果が必要です');
  const credits = Number(value.credits);
  if (!Number.isFinite(credits) || credits < 0) fail('実測クレジットが不正です');
  return {
    live: true,
    credits,
    provider: String(value.provider ?? 'higgsfield-mcp'),
    quotedAt: String(value.quotedAt ?? new Date().toISOString()),
  };
};

export const aiEditQuoteAuthorized = (request, quote) => (
  quote.credits <= request.creditLimit || (
    Boolean(request.overageApprovedBy) && quote.credits <= Number(request.overageApprovedCredits ?? -1)
  )
);

export const validateAiEditResultShape = (request, result) => {
  if (!result || typeof result !== 'object') fail('AI編集の完了結果が必要です');
  if (request.requiresLiveQuote && (!String(result.jobId ?? '').trim() || result.ledgerRecorded !== true)) {
    fail('生成系AI編集の完了にはjobIdとledgerRecorded=trueが必要です');
  }
  if (request.resultKind === 'video' && !String(result.localPath ?? '').trim()) fail('生成動画のlocalPathが必要です');
  if (request.resultKind === 'audio' && !String(result.localPath ?? '').trim()) fail('生成音声のlocalPathが必要です');
  if (request.resultKind === 'report' && !String(result.reportPath ?? '').trim()) fail('連続性レポートのreportPathが必要です');
  if (request.resultKind === 'stems') {
    const outputs = result.outputs && typeof result.outputs === 'object' ? Object.values(result.outputs).filter(Boolean) : [];
    if (outputs.length === 0) fail('分離済みステムのoutputsが必要です');
  }
  return result;
};

export const buildAiEditWorkerPrompt = ({ slug, request, port }) => {
  const endpoint = `http://localhost:${port}/api/projects/${slug}/ai-requests/${request.id}`;
  const quoteRule = request.requiresLiveQuote
    ? `実行前にHiggsfield MCPの estimate_video_cost へ本番と同一params（use_unlim:false）を渡して実測する。PATCH ${endpoint} にquoteを含める。quote.creditsがcreditLimit ${request.creditLimit}を超え、overageApprovedByが空、またはquote.creditsがoverageApprovedCreditsを超える場合は、status=needs-approvalとして生成せず終了する。`
    : '外部の有料生成は行わない。ローカル処理または分析だけを実行する。';
  const resultRule = {
    video: '成功動画をprojects配下へ保存し、result={localPath,jobId,ledgerRecorded:true,credits}を返す。',
    audio: '成功音声をprojects配下へ保存し、result={localPath,jobId,ledgerRecorded:true,credits,dialogue}を返す。',
    report: '検査結果をprojects配下のMarkdownへ保存し、result={reportPath,summary}を返す。',
    stems: '分離音声をprojects配下へ保存し、result={outputs:{dialogue,bgm,ambience,sfx}}を返す。',
  }[request.resultKind];
  const languageRule = request.type === 'dialogue-rewrite'
    ? dialogueLanguageLock({ dialogue: request.instruction })
    : '';
  return `/higsgen projects/${slug} のP3 AI編集workerとして依頼 ${request.id} だけを処理してください。
HIGSGEN_SERVICE_TOKEN が設定されている場合は、全API呼び出しに Authorization: Bearer $HIGSGEN_SERVICE_TOKEN を付けてください。
最初に GET ${endpoint} で依頼の最新状態を読み、status=runningの場合だけ続行してください。
依頼タイプ: ${request.type}
指示: ${request.instruction || '依頼データに従う'}
${languageRule}
${quoteRule}
${resultRule}
生成を行う場合は既存のキャラクター承認・絵コンテ承認・scripts/gate-phase5.sh・参照素材・カノニカル記述を維持し、成功失敗ともledger.mdとledger.jsonへ記録してください。
timeline.jsonは直接書き換えず、成果物を保存してから PATCH ${endpoint} に status=completed と証跡を送ってください。サーバーが検証後にタイムラインへ反映します。
失敗時は PATCH ${endpoint} に status=failed と error を送ってください。依頼外のフェーズや別シーンは変更しないでください。`;
};

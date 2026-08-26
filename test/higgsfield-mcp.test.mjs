import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildHiggsfieldVideoParams, HiggsfieldExecutionWorker } from '../platform/higgsfield-executor.mjs';
import {
  HiggsfieldMcpSession,
  normalizeHiggsfieldCost,
  normalizeHiggsfieldGeneration,
  unwrapHiggsfieldToolResult,
} from '../platform/higgsfield-mcp.mjs';

test('Higgsfield tool results accept structured MCP output without relying on widgets', () => {
  assert.deepEqual(unwrapHiggsfieldToolResult({ structuredContent: { credits: 12 } }), { credits: 12 });
  assert.deepEqual(unwrapHiggsfieldToolResult({ content: [{ type: 'text', text: '{"credits":13}' }] }), { credits: 13 });
  assert.throws(() => unwrapHiggsfieldToolResult({ isError: true, content: [{ type: 'text', text: 'denied' }] }), /denied/);
});

test('Higgsfield cost and generation normalizers preserve exact paid-job evidence', () => {
  assert.deepEqual(normalizeHiggsfieldCost({ cost: { credits: 60, credits_exact: 59.5 }, adjustments: { duration: { used: 15 } } }), {
    credits: 60,
    creditsExact: 59.5,
    adjustments: { duration: { used: 15 } },
    raw: { cost: { credits: 60, credits_exact: 59.5 }, adjustments: { duration: { used: 15 } } },
  });
  const generation = normalizeHiggsfieldGeneration({ items: [{ id: 'job-1', status: 'completed', results: { rawUrl: 'https://example.com/out.mp4' } }] });
  assert.equal(generation.jobId, 'job-1');
  assert.equal(generation.status, 'completed');
  assert.equal(generation.resultUrl, 'https://example.com/out.mp4');
});

test('Higgsfield cost normalization rejects recovery responses instead of treating a missing cost as zero', () => {
  assert.throws(
    () => normalizeHiggsfieldCost({ recovery_tool: 'show_plans_and_credits', recovery_reason: 'Billing selection is required' }),
    /Billing selection is required/,
  );
});

test('current string recovery tools are called without discarding the original generation response', async () => {
  const calls = [];
  const session = new HiggsfieldMcpSession({
    client: {
      callTool: async (input) => {
        calls.push(input);
        if (input.name === 'generate_video') {
          return { structuredContent: { recovery_tool: 'show_plans_and_credits', recovery_tool_args: { intent: 'topup' }, recovery_reason: 'More credits are required' } };
        }
        return { structuredContent: { plans: [] } };
      },
      close: async () => {},
    },
    transport: { close: async () => {} },
    tools: ['generate_video', 'show_plans_and_credits'],
  });
  const result = await session.call('generate_video', { params: { model: 'seedance_2_0' } });
  assert.deepEqual(calls.map((call) => call.name), ['generate_video', 'show_plans_and_credits']);
  assert.equal(result.recovery_reason, 'More credits are required');
  assert.deepEqual(result.recovery_result, { plans: [] });
});

test('generation submission exposes the provider reason when no job was created', async () => {
  const session = new HiggsfieldMcpSession({
    client: {
      callTool: async () => ({ structuredContent: { assistant_response: 'Reference media must be refreshed' } }),
      close: async () => {},
    },
    transport: { close: async () => {} },
    tools: ['generate_video'],
  });
  await assert.rejects(() => session.generateVideo({ model: 'seedance_2_0' }), /Reference media must be refreshed/);
});

test('quote failures terminate the durable execution with the provider reason', async () => {
  const execution = {
    id: 'execution-1',
    productionId: 'production-1',
    status: 'quoting',
    tasks: [{
      id: 'task-1',
      status: 'awaiting-quote',
      payload: { projectSlug: 'film', model: 'seedance_2_0', prompt: 'A safe test shot', duration: 5, referenceInputs: [] },
    }],
  };
  let failure = null;
  const session = {
    model: async () => ({ aspect_ratios: ['auto'], parameters: [{ name: 'duration', min: 1, max: 15, default: 5 }] }),
    estimateVideo: async () => { throw new Error('Reference media must be refreshed'); },
    close: async () => {},
  };
  const service = {
    localUserId: 'local-user',
    getCinemaExecution: async () => structuredClone(execution),
    failCinemaExecution: async (executionId, message) => {
      failure = { executionId, message };
      return { ...execution, status: 'failed' };
    },
  };
  const worker = new HiggsfieldExecutionWorker({
    root: os.tmpdir(),
    runtime: { session: async () => session },
    service,
  });
  const result = await worker.run(execution.id);
  assert.equal(result.status, 'failed');
  assert.deepEqual(failure, { executionId: execution.id, message: 'Reference media must be refreshed' });
});

test('confirmed uploads recover an omitted public URL from the media library', async () => {
  const calls = [];
  const directory = await mkdtemp(path.join(os.tmpdir(), 'higsgen-media-'));
  const file = path.join(directory, 'source.png');
  await writeFile(file, Buffer.from('89504e470d0a1a0a', 'hex'));
  const session = new HiggsfieldMcpSession({
    client: {
      callTool: async (input) => {
        calls.push(input);
        if (input.name === 'media_upload') return { structuredContent: { uploads: [{ media_id: 'media-1', upload_url: 'https://upload.example.com/signed' }] } };
        if (input.name === 'media_confirm') return { structuredContent: { results: [{ media_id: 'media-1', status: 'uploaded' }] } };
        return { structuredContent: { items: [{ id: 'media-1', url: 'https://cdn.example.com/source.png' }] } };
      },
      close: async () => {},
    },
    transport: { close: async () => {} },
    tools: ['media_upload', 'media_confirm', 'show_medias'],
    fetchImpl: async () => ({ ok: true }),
  });
  try {
    const uploaded = await session.upload(file);
    assert.equal(uploaded.url, 'https://cdn.example.com/source.png');
    assert.equal(uploaded.status, 'uploaded');
    assert.deepEqual(calls.map((call) => call.name), ['media_upload', 'media_confirm', 'show_medias']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('video params include storyboard action, live model constraints, references, and delivery settings', () => {
  const params = buildHiggsfieldVideoParams({
    task: { payload: { model: 'seedance_2_5', duration: 30, prompt: 'A rooftop scene', action: 'RIO opens the door and looks at the camera', dialogue: '「ここから始めよう」', language: '日本語', aspectRatio: '16:9', resolutionId: '4k', generateAudio: true, bitrateMode: 'high' } },
    modelInfo: {
      aspect_ratios: ['auto', '16:9'],
      medias: [{ name: 'medias', roles: ['image_references', 'video_references', 'audio_references'] }],
      parameters: [
        { name: 'duration', min: 4, max: 30, default: 5 },
        { name: 'resolution', options: ['480p', '720p', '1080p'], default: '720p' },
        { name: 'mode', options: ['t2v', 'omni_reference'], default: 't2v' },
        { name: 'generate_audio', default: true },
        { name: 'bitrate_mode', options: ['standard', 'high'], default: 'standard' },
      ],
    },
    references: [{ label: 'MIO', canonicalDescription: 'MIO canonical block', mediaId: 'media-1', role: 'image' }],
  });
  assert.equal(params.duration, 30);
  assert.equal(params.resolution, '1080p');
  assert.equal(params.mode, 'omni_reference');
  assert.equal(params.bitrate_mode, 'high');
  assert.deepEqual(params.medias, [{ value: 'media-1', role: 'image_references' }]);
  assert.match(params.prompt, /MIO canonical block/);
  assert.match(params.prompt, /ACTION:\nRIO opens the door and looks at the camera/);
  assert.match(params.prompt, /Declared input language: 日本語/);
  assert.match(params.prompt, /Do not translate, localize, paraphrase/);
});

test('Seedance sends the storyboard opening as start_image and the exact product as an image reference', () => {
  const params = buildHiggsfieldVideoParams({
    task: { payload: { model: 'seedance_2_0', duration: 15, prompt: 'A four-shot product ad', aspectRatio: '9:16', mode: 'std' } },
    modelInfo: {
      aspect_ratios: ['auto', '9:16'],
      medias: [{ name: 'medias', roles: ['start_image', 'end_image', 'image_references', 'video_references', 'audio_references'] }],
      parameters: [{ name: 'duration', min: 4, max: 15, default: 5 }, { name: 'mode', options: ['std', 'fast'], default: 'std' }],
    },
    references: [
      { label: '@storyboard_start', canonicalDescription: 'Opening keyframe and visual style lock.', mediaId: 'storyboard-1', role: 'start_image' },
      { label: '@product', canonicalDescription: 'Exact product identity lock.', mediaId: 'product-1', role: 'image' },
    ],
  });
  assert.deepEqual(params.medias, [
    { value: 'storyboard-1', role: 'start_image' },
    { value: 'product-1', role: 'image_references' },
  ]);
  assert.match(params.prompt, /@storyboard_start/);
  assert.match(params.prompt, /@product/);
});

test('required product and storyboard references fail before a live quote when their files are missing', async () => {
  const execution = {
    id: 'execution-required-reference',
    productionId: 'production-required-reference',
    status: 'quoting',
    tasks: [{
      id: 'task-required-reference',
      status: 'awaiting-quote',
      payload: {
        projectSlug: 'film', model: 'seedance_2_0', prompt: 'A product ad', duration: 5,
        referenceInputs: [{
          id: 'product-reference', kind: 'product', label: '@product', role: 'image', required: true,
          storageKeys: ['projects/film/assets/character-references/missing-product.png'],
        }],
      },
    }],
  };
  let estimated = false;
  let failure = null;
  const session = {
    model: async () => ({ aspect_ratios: ['auto'], parameters: [{ name: 'duration', min: 4, max: 15, default: 5 }] }),
    estimateVideo: async () => { estimated = true; return { credits: 1 }; },
    close: async () => {},
  };
  const service = {
    localUserId: 'local-user',
    getCinemaExecution: async () => structuredClone(execution),
    failCinemaExecution: async (executionId, message) => {
      failure = { executionId, message };
      return { ...execution, status: 'failed' };
    },
  };
  const worker = new HiggsfieldExecutionWorker({
    root: os.tmpdir(),
    runtime: { session: async () => session },
    service,
  });
  const result = await worker.run(execution.id);
  assert.equal(result.status, 'failed');
  assert.equal(estimated, false);
  assert.match(failure.message, /@product.*必須参照/);
});

test('video params attach voice audio references and preserve the canonical voice lock', () => {
  const params = buildHiggsfieldVideoParams({
    task: { payload: { model: 'seedance_2_5', duration: 15, prompt: 'MIO speaks', aspectRatio: '16:9', generateAudio: true } },
    modelInfo: {
      aspect_ratios: ['auto', '16:9'],
      medias: [{ name: 'medias', roles: ['image_references', 'video_references', 'audio_references'] }],
      parameters: [
        { name: 'duration', min: 4, max: 30, default: 5 },
        { name: 'mode', options: ['t2v', 'omni_reference'], default: 't2v' },
        { name: 'generate_audio', default: true },
      ],
    },
    references: [
      { label: 'MIO', canonicalDescription: 'MIO appearance', mediaId: 'image-1', role: 'image' },
      { label: 'MIO', canonicalDescription: 'VOICE LOCK [MIO]; pitch high; pace natural', mediaId: 'audio-1', role: 'audio' },
    ],
  });
  assert.deepEqual(params.medias, [{ value: 'image-1', role: 'image_references' }, { value: 'audio-1', role: 'audio_references' }]);
  assert.match(params.prompt, /VOICE CONSISTENCY LOCKS/);
  assert.match(params.prompt, /VOICE LOCK \[MIO\]/);
  assert.equal(params.mode, 'omni_reference');
});

test('Seedance 2.0 omits an orphan audio reference but keeps the voice lock text', () => {
  const params = buildHiggsfieldVideoParams({
    task: { payload: { model: 'seedance_2_0', duration: 10, prompt: 'Dialogue', aspectRatio: 'auto', mode: 'std' } },
    modelInfo: { aspect_ratios: ['auto'], parameters: [{ name: 'duration', min: 1, max: 15, default: 5 }, { name: 'mode', options: ['std'], default: 'std' }] },
    references: [{ label: 'Speaker', canonicalDescription: 'VOICE LOCK [Speaker]', mediaId: 'audio-1', role: 'audio' }],
  });
  assert.equal('medias' in params, false);
  assert.match(params.prompt, /VOICE LOCK \[Speaker\]/);
});

test('current MCP preflight uses estimate_video_cost and never generate_video', async () => {
  const calls = [];
  const client = {
    callTool: async (input) => {
      calls.push(input);
      return { structuredContent: { cost: { credits: 42, credits_exact: 42 } } };
    },
    close: async () => {},
  };
  const session = new HiggsfieldMcpSession({
    client,
    transport: { close: async () => {} },
    tools: ['estimate_video_cost', 'generate_video'],
    fetchImpl: async () => { throw new Error('not used'); },
  });
  const quote = await session.estimateVideo({ model: 'seedance_2_0', prompt: 'safe quote' });
  assert.equal(quote.credits, 42);
  assert.equal(calls[0].name, 'estimate_video_cost');
  assert.equal(calls[0].arguments.params.use_unlim, false);
  assert.equal('get_cost' in calls[0].arguments.params, false);
});

test('official unified MCP preflight uses generate_video only with get_cost enabled', async () => {
  const calls = [];
  const session = new HiggsfieldMcpSession({
    client: {
      callTool: async (input) => {
        calls.push(input);
        return { structuredContent: { cost: { credits: 19.5 } } };
      },
      close: async () => {},
    },
    transport: { close: async () => {} },
    tools: ['generate_video'],
  });
  const quote = await session.estimateVideo({ model: 'seedance_2_0', prompt: 'unified quote' });
  assert.equal(quote.credits, 19.5);
  assert.equal(calls[0].name, 'generate_video');
  assert.equal(calls[0].arguments.params.get_cost, true);
  assert.equal(calls[0].arguments.params.use_unlim, false);
});

test('preset recommendations are declined once so preflight estimates the literal storyboard prompt', async () => {
  const calls = [];
  const session = new HiggsfieldMcpSession({
    client: {
      callTool: async (input) => {
        calls.push(input);
        if (calls.length === 1) {
          return { structuredContent: { notice: { type: 'preset_recommendation', message: 'Use IN THE DARK?', data: { retry_literal_with: { declined_preset_id: 'preset-dark' } } } } };
        }
        return { structuredContent: { cost: { credits: 18 } } };
      },
      close: async () => {},
    },
    transport: { close: async () => {} },
    tools: ['generate_video'],
  });
  const quote = await session.estimateVideo({ model: 'seedance_2_0', prompt: 'literal storyboard' });
  assert.equal(quote.credits, 18);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].arguments.params.declined_preset_id, 'preset-dark');
  assert.equal(calls[1].arguments.params.get_cost, true);
});

test('preset recommendations are declined once before submitting the literal generation job', async () => {
  const calls = [];
  const session = new HiggsfieldMcpSession({
    client: {
      callTool: async (input) => {
        calls.push(input);
        if (calls.length === 1) {
          return { structuredContent: { notice: { type: 'preset_recommendation', message: 'Use IN THE DARK?', data: { retry_literal_with: { declined_preset_id: 'preset-dark' } } } } };
        }
        return { structuredContent: { results: [{ id: 'job-literal', status: 'pending' }] } };
      },
      close: async () => {},
    },
    transport: { close: async () => {} },
    tools: ['generate_video'],
  });
  const generation = await session.generateVideo({ model: 'seedance_2_0', prompt: 'literal storyboard' });
  assert.equal(generation.jobId, 'job-literal');
  assert.equal(calls.length, 2);
  assert.equal(calls[1].arguments.params.declined_preset_id, 'preset-dark');
  assert.equal(calls[1].arguments.params.use_unlim, false);
});

test('workspace selection and remote history use the current read/write MCP tools', async () => {
  const calls = [];
  const client = {
    callTool: async (input) => {
      calls.push(input);
      if (input.name === 'list_workspaces') return { structuredContent: { workspaces: [{ id: 'ws-1', is_selected: true }] } };
      if (input.name === 'workspace_select') return { structuredContent: { workspace: { id: input.arguments.workspace_id, is_selected: true } } };
      if (input.name === 'show_generations') return { structuredContent: { items: [{ id: 'job-1', type: 'video' }], next_cursor: 10 } };
      return { structuredContent: { success: true } };
    },
    close: async () => {},
  };
  const session = new HiggsfieldMcpSession({
    client,
    transport: { close: async () => {} },
    tools: ['list_workspaces', 'workspace_select', 'workspace_clear_selection', 'show_generations'],
  });
  assert.deepEqual(await session.listWorkspaces(), [{ id: 'ws-1', is_selected: true }]);
  await session.selectWorkspace('ws-2');
  await session.clearWorkspace();
  assert.deepEqual((await session.generations({ type: 'video', size: 25 })).items, [{ id: 'job-1', type: 'video' }]);
  assert.deepEqual(calls.map((call) => call.name), ['list_workspaces', 'workspace_select', 'workspace_clear_selection', 'show_generations']);
});

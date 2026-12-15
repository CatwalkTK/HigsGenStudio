import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { appendFile, lstat, mkdir, open, readFile, realpath, rename, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { dialogueLanguageLock } from './dialogue-language.mjs';
import { creditAmount, readBilling, remainingCredits } from './credits.mjs';
import { isDeepStrictEqual } from 'node:util';
import { buildGenerationTasks, EXECUTION_TERMINAL_STATUSES } from './execution.mjs';

const ELEMENT_MODELS = new Set(['seedance_2_0', 'cinematic_studio_video_v2', 'cinematic_studio_3_0', 'kling3_0']);
const SAFE_ID = /[^a-zA-Z0-9_-]+/g;

const jsonRead = async (file, fallback) => {
  try {
    return JSON.parse(await readFile(file, 'utf8'));
  } catch {
    return fallback;
  }
};

const jsonWrite = async (file, value) => {
  await mkdir(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomUUID()}.tmp`;
  await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  await rename(temporary, file);
};

const workspacePath = (root, storageKey) => {
  const resolved = path.resolve(root, String(storageKey ?? ''));
  const prefix = `${path.resolve(root)}${path.sep}`;
  if (!resolved.startsWith(prefix)) return null;
  return resolved;
};

const storageKeyPath = (root, storageKey) => {
  if (!String(storageKey ?? '').startsWith('projects/')) return null;
  return workspacePath(root, storageKey);
};

const requestHash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

const modelParameters = (modelInfo) => new Map((modelInfo?.parameters ?? []).map((item) => [item.name, item]));

const modelMediaRoles = (modelInfo) => new Set(
  (modelInfo?.medias ?? []).flatMap((item) => item.roles ?? []),
);

const mediaRoleFor = (role, supportedRoles) => {
  const canonical = {
    image: 'image_references',
    video: 'video_references',
    audio: 'audio_references',
  }[role] ?? role;
  if (!supportedRoles.size || supportedRoles.has(canonical)) return canonical;
  return supportedRoles.has(role) ? role : canonical;
};

const chooseOption = (definition, preferred, fallback = null) => {
  const options = definition?.options ?? [];
  if (preferred != null && options.includes(preferred)) return preferred;
  if (definition?.default != null && (!options.length || options.includes(definition.default))) return definition.default;
  return fallback != null && (!options.length || options.includes(fallback)) ? fallback : options[0] ?? fallback;
};

const clampDuration = (definition, value) => {
  const duration = Math.round(Number(value));
  if (!Number.isFinite(duration)) return Number(definition?.default ?? 5);
  if (Array.isArray(definition?.options) && definition.options.length) {
    return definition.options.reduce((best, candidate) => Math.abs(candidate - duration) < Math.abs(best - duration) ? candidate : best, definition.options[0]);
  }
  return Math.max(Number(definition?.min ?? 1), Math.min(Number(definition?.max ?? duration), duration));
};

const resolutionFor = (model, deliveryResolution, definition) => {
  const requested = {
    seedance_2_0: deliveryResolution === '4k' ? '4k' : '1080p',
    seedance_2_5: '1080p',
    minimax_h3: '2K',
  }[model] ?? deliveryResolution;
  return chooseOption(definition, requested);
};

export const buildHiggsfieldVideoParams = ({ task, modelInfo, references = [] }) => {
  const payload = task.payload ?? task;
  const parameters = modelParameters(modelInfo);
  const supportedMediaRoles = modelMediaRoles(modelInfo);
  const visualReferences = references.filter((item) => item.role !== 'audio');
  const voiceReferences = references.filter((item) => item.role === 'audio');
  const supportsVoiceAudio = supportedMediaRoles.has('audio_references')
    || parameters.has('audio_references')
    || ['seedance_2_0', 'seedance_2_5'].includes(payload.model);
  const canAttachVoiceAudio = supportsVoiceAudio && (
    payload.model !== 'seedance_2_0' || visualReferences.some((item) => item.mediaId || item.elementPlaceholder)
  );
  const attachedVoiceReferences = canAttachVoiceAudio ? voiceReferences.slice(0, 3) : [];
  const concreteReferences = [...visualReferences, ...attachedVoiceReferences];
  const medias = concreteReferences
    .filter((item) => item.mediaId)
    .map((item) => ({ value: item.mediaId, role: mediaRoleFor(item.role ?? 'image', supportedMediaRoles) }));
  const identityLines = visualReferences.map((item) => {
    const subject = item.elementPlaceholder ? `<<<${item.elementPlaceholder}>>>` : item.label;
    return [subject, item.canonicalDescription].filter(Boolean).join(' — ');
  }).filter(Boolean);
  const voiceLines = voiceReferences.map((item) => [item.label, item.canonicalDescription].filter(Boolean).join(' — ')).filter(Boolean);
  const prompt = [
    identityLines.length ? `REFERENCE LOCKS:\n${identityLines.join('\n')}` : '',
    voiceLines.length ? `VOICE CONSISTENCY LOCKS:\n${voiceLines.join('\n')}` : '',
    payload.prompt,
    payload.action ? `ACTION:\n${payload.action}` : '',
    dialogueLanguageLock({ dialogue: payload.dialogue, language: payload.language }),
  ].filter(Boolean).join('\n\n');
  const params = {
    model: String(payload.model),
    prompt,
    duration: clampDuration(parameters.get('duration'), payload.duration),
    aspect_ratio: modelInfo?.aspect_ratios?.includes(payload.aspectRatio) ? payload.aspectRatio : 'auto',
    ...(medias.length ? { medias } : {}),
  };
  if (parameters.has('resolution')) params.resolution = resolutionFor(payload.model, payload.resolutionId, parameters.get('resolution'));
  if (parameters.has('generate_audio')) params.generate_audio = payload.generateAudio !== false;
  if (parameters.has('bitrate_mode')) params.bitrate_mode = chooseOption(parameters.get('bitrate_mode'), payload.bitrateMode, 'standard');
  if (parameters.has('genre')) params.genre = chooseOption(parameters.get('genre'), payload.genre, 'auto');
  if (parameters.has('mode')) {
    const requested = payload.model === 'seedance_2_5'
      ? (concreteReferences.some((item) => item.mediaId || item.elementPlaceholder) ? 'omni_reference' : 't2v')
      : payload.mode;
    params.mode = chooseOption(parameters.get('mode'), requested);
  }
  return Object.fromEntries(Object.entries(params).filter(([, value]) => value !== null && value !== undefined && value !== ''));
};

class MediaRegistry {
  constructor(file) {
    this.file = file;
    this.value = null;
  }

  async load() {
    if (!this.value) this.value = await jsonRead(this.file, { version: 1, entries: {} });
    return this.value;
  }

  async resolve(file, session) {
    const info = await stat(file);
    const key = path.resolve(file);
    const registry = await this.load();
    const current = registry.entries[key];
    if (current && current.size === info.size && current.mtimeMs === info.mtimeMs && current.mediaId) return current;
    const uploaded = await session.upload(file);
    const entry = { ...uploaded, size: info.size, mtimeMs: info.mtimeMs, confirmedAt: new Date().toISOString() };
    registry.entries[key] = entry;
    await jsonWrite(this.file, registry);
    return entry;
  }
}

const resolveTaskReferences = async ({ root, projectDir, task, session, registry }) => {
  const references = [];
  for (const input of task.payload?.referenceInputs ?? []) {
    const base = {
      label: String(input.label ?? input.name ?? input.id ?? 'reference'),
      canonicalDescription: String(input.canonicalDescription ?? ''),
      role: String(input.role ?? 'image'),
    };
    const remoteId = String(input.higgsfieldElementId ?? '');
    if (remoteId) {
      const element = await session.getReferenceElement(remoteId);
      if (element && String(element.status).toLowerCase() === 'completed') {
        if (ELEMENT_MODELS.has(String(task.payload?.model))) {
          references.push({ ...base, elementPlaceholder: remoteId });
          continue;
        }
        const media = element.medias?.[0];
        if (media?.id) {
          references.push({ ...base, mediaId: String(media.id) });
          continue;
        }
      }
    }
    let source = null;
    for (const storageKey of input.storageKeys ?? []) {
      const candidate = storageKeyPath(root, storageKey);
      if (!candidate) continue;
      try {
        const info = await stat(candidate);
        if (info.isFile() && info.size > 0) {
          source = candidate;
          break;
        }
      } catch {
        // Try the next registered source.
      }
    }
    if (!source && input.localPath) source = workspacePath(projectDir, input.localPath);
    if (!source) {
      if (input.required === true) throw new Error(`${base.label} の必須参照メディアが見つかりません。生成前に商品画像・絵コンテ画像を確認してください`);
      if (base.canonicalDescription) references.push(base);
      continue;
    }
    let uploaded;
    try {
      uploaded = await registry.resolve(source, session);
    } catch (error) {
      if (input.required === true) throw new Error(`${base.label} の必須参照メディアをHiggsfieldへ渡せません: ${error.message}`);
      throw error;
    }
    references.push({ ...base, mediaId: uploaded.mediaId });
  }
  return references;
};

const download = async (url, target, fetchImpl) => {
  const response = await fetchImpl(url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`生成動画のダウンロードに失敗しました (${response.status})`);
  await mkdir(path.dirname(target), { recursive: true });
  const temporary = `${target}.${process.pid}.part`;
  const hash = createHash('sha256');
  const stream = Readable.fromWeb(response.body);
  stream.on('data', (chunk) => hash.update(chunk));
  await pipeline(stream, createWriteStream(temporary));
  const info = await stat(temporary);
  if (!info.isFile() || info.size === 0) throw new Error('ダウンロードした生成動画が空です');
  await rename(temporary, target);
  return hash.digest('hex');
};

const outputPathFor = (root, task) => {
  const slug = String(task.payload?.projectSlug ?? '');
  if (!slug) throw new Error('生成タスクにprojectSlugがありません');
  if (task.type === 'generate-master') return `projects/${slug}/assets/clips/main.mp4`;
  const order = String(Number(task.order ?? 0) + 1).padStart(3, '0');
  const shot = String(task.payload?.shotId ?? 'shot').replace(SAFE_ID, '-').slice(0, 100);
  const segment = String(Number(task.payload?.segmentIndex ?? 0) + 1).padStart(2, '0');
  return `projects/${slug}/assets/clips/shots/${order}-${shot}-${segment}.mp4`;
};

// A completed production is a boundary: never reuse its clips for an intentional new take.
const intactClip = async (root, task, verifyHash) => {
  const { result, checkpoint, quote } = task;
  if (!result?.ledgerRecorded || !result.jobId || checkpoint?.jobId !== result.jobId ||
      !quote?.requestHash || checkpoint.requestHash !== quote.requestHash ||
      result.localPath !== outputPathFor(root, task)) return false;
  const file = workspacePath(root, result.localPath);
  if (!file) return false;
  try {
    const info = await lstat(file);
    if (!info.isFile() || !info.size || !(info.mtimeMs <= Date.parse(task.finishedAt) + 1000)) return false;
    if (await realpath(file) !== path.resolve(await realpath(root), result.localPath)) return false;
    if (result.sha256) {
      if (!verifyHash) return true;
      const hash = createHash('sha256');
      for await (const chunk of createReadStream(file)) hash.update(chunk);
      return hash.digest('hex') === result.sha256;
    }
    // Jobs predating content hashes must still have an unmodified MP4 on disk.
    const handle = await open(file, 'r');
    try {
      const header = Buffer.alloc(8);
      await handle.read(header, 0, header.length, 0);
      return header.toString('ascii', 4) === 'ftyp';
    } finally {
      await handle.close();
    }
  } catch {
    return false;
  }
};

export const cinemaRetry = async ({ root, slug, plan, executions, verifyHash = false }) => {
  const sources = new Map();
  const history = [];
  for (const execution of executions) {
    if (!['failed', 'cancelled', 'needs-credits'].includes(execution.status)) break;
    history.push(...execution.tasks.filter((task) => task.type.startsWith('generate-') && task.quote?.live));
  }
  if (!history.length || !plan) return { sources, summary: null };
  const definitions = buildGenerationTasks(plan);
  let estimatedCredits = 0;
  for (const definition of definitions) {
    const payload = JSON.parse(JSON.stringify(definition.payload));
    const matches = history.filter((task) => {
      if (task.order !== definition.order || task.type !== definition.type) return false;
      const { projectSlug, outputDirectory, ...previous } = task.payload;
      return projectSlug === slug && isDeepStrictEqual(payload, previous);
    });
    const source = matches.find((task) => task.status === 'succeeded');
    if (source && await intactClip(root, source, verifyHash)) {
      sources.set(definition.order, source);
      continue;
    }
    const cost = creditAmount(matches[0]?.quote.credits);
    estimatedCredits = estimatedCredits === null || cost === null ? null : estimatedCredits + cost;
  }
  const summary = {
    reusedCount: sources.size,
    remainingCount: definitions.length - sources.size,
    estimatedCredits: estimatedCredits === null ? null : Math.round(estimatedCredits * 1000) / 1000,
  };
  return { sources, summary };
};

const appendLedger = async ({ root, task, request, jobId, credits, status, url, localPath, refs, note }) => {
  const slug = String(task.payload?.projectSlug ?? '');
  const dir = path.join(root, 'projects', slug);
  const timestamp = new Date().toISOString();
  const entry = {
    ts: timestamp,
    phase: '5',
    kind: 'video',
    tool: 'higgsfield',
    model: request.model,
    label: task.type === 'generate-master' ? 'Main generation' : `Shot ${Number(task.order ?? 0) + 1}`,
    job_id: jobId,
    credits: Number(credits ?? 0),
    status: status === 'succeeded' ? 'done' : 'failed',
    url: url ?? '',
    local: localPath ?? '',
    refs: refs.filter((item) => item.mediaId || item.elementPlaceholder).map((item) => ({
      value: item.mediaId ?? item.elementPlaceholder,
      role: item.elementPlaceholder ? 'ref_element' : item.role,
      label: item.label,
    })),
    prompt: request.prompt,
    note: note ?? '',
  };
  const ledgerJson = path.join(dir, 'ledger.json');
  const entries = await jsonRead(ledgerJson, []);
  const next = Array.isArray(entries) ? [...entries, entry] : [entry];
  await jsonWrite(ledgerJson, next);
  const markdown = `\n## ${timestamp} — ${entry.label}\n\n- status: ${entry.status}\n- model: ${entry.model}\n- job_id: ${entry.job_id}\n- credits: ${entry.credits}\n- url: ${entry.url || '-'}\n- local: ${entry.local || '-'}\n- note: ${entry.note || '-'}\n`;
  await appendFile(path.join(dir, 'ledger.md'), markdown, 'utf8');
  return entry;
};

export const writeBalance = async (root, value) => {
  const credits = creditAmount(value?.credits);
  await jsonWrite(path.join(root, 'state', 'balance.json'), {
    credits,
    subscriptionPlanType: value?.subscription_plan_type ?? null,
    updatedAt: new Date().toISOString(),
  });
};

export class HiggsfieldExecutionWorker {
  constructor({ root, runtime, service, fetchImpl = fetch }) {
    this.root = root;
    this.runtime = runtime;
    this.service = service;
    this.fetch = fetchImpl;
  }

  async prepareTask(task, session, registry) {
    const modelInfo = await session.model(task.payload.model);
    const projectDir = path.join(this.root, 'projects', task.payload.projectSlug);
    const references = await resolveTaskReferences({ root: this.root, projectDir, task, session, registry });
    const request = buildHiggsfieldVideoParams({ task, modelInfo, references });
    return { request, references, modelInfo };
  }

  async run(executionId, { signal } = {}) {
    const userId = this.service.localUserId;
    let execution = await this.service.getCinemaExecution(executionId, userId);
    if (execution.status === 'needs-approval' || EXECUTION_TERMINAL_STATUSES.includes(execution.status)) return execution;
    const productionId = execution.productionId;
    const slug = execution.tasks.find((task) => task.payload?.projectSlug)?.payload.projectSlug;
    if (!slug) throw new Error('生成実行にprojectSlugがありません');
    const registry = new MediaRegistry(path.join(this.root, 'projects', slug, '_ui', 'higgsfield-media.json'));
    const session = await this.runtime.session();
    try {
      if (execution.status === 'quoting' && execution.planSnapshot) {
        const history = await this.service.listCinemaExecutions(productionId, userId);
        const { sources } = await cinemaRetry({
          root: this.root, slug, plan: execution.planSnapshot, verifyHash: true,
          executions: history.filter((item) => item.id !== executionId),
        });
        const matches = [];
        for (const task of execution.tasks.filter((item) => item.status === 'awaiting-quote')) {
          const source = sources.get(task.order);
          if (!source) continue;
          if (signal?.aborted) return this.service.cancelCinemaExecution(executionId, userId);
          try {
            const prepared = await this.prepareTask(task, session, registry);
            const hash = requestHash(prepared.request);
            if (hash === source.quote.requestHash) matches.push({ taskId: task.id, sourceId: source.id, requestHash: hash });
          } catch (error) {
            return this.service.failCinemaExecution(executionId, error.message, userId);
          }
        }
        if (matches.length) execution = await this.service.reuseExecutionTasks(executionId, matches, userId);
      }
      for (const task of execution.tasks.filter((item) => item.status === 'awaiting-quote')) {
        if (signal?.aborted) return this.service.cancelCinemaExecution(executionId, userId);
        try {
          const prepared = await this.prepareTask(task, session, registry);
          const quote = await session.estimateVideo(prepared.request);
          await this.service.recordExecutionQuotes(executionId, {
            quotes: [{
              taskId: task.id,
              credits: quote.credits,
              live: true,
              provider: 'higgsfield-mcp',
              requestHash: requestHash(prepared.request),
              adjustments: quote.adjustments,
            }],
          }, userId);
        } catch (error) {
          return this.service.failCinemaExecution(executionId, error.message, userId);
        }
      }
      execution = await this.service.getCinemaExecution(executionId, userId);
      if (execution.status === 'needs-approval') return execution;

      const taskType = execution.planSnapshot.mode === 'single-generation' ? 'generate-master' : 'generate-shot';
      for (;;) {
        if (signal?.aborted) return this.service.cancelCinemaExecution(executionId, userId);
        const next = execution.tasks.find((item) => item.status === 'queued' && item.type === taskType);
        if (!next) break;
        // An existing provider job must be collected even if its charge exhausted the balance.
        if (!next.checkpoint?.jobId) {
          const required = remainingCredits(execution);
          const { account } = await readBilling(session).catch(() => ({ account: null }));
          const available = account?.credits ?? null;
          await writeBalance(this.root, account);
          if (available === null || available < required) {
            const reason = available === null ? '残高を確認できないため生成を保留しました' : 'Higgsfieldの残高が不足しています';
            return this.service.failCinemaExecution(executionId, reason, userId, { available, required });
          }
        }
        const claimed = await this.service.claimExecutionTask({ productionId, executionId, type: taskType, workerId: 'higsgen-higgsfield-mcp' }, userId);
        if (!claimed) break;
        const task = claimed.task;
        let jobId = String(task.checkpoint?.jobId ?? '');
        let prepared;
        try {
          prepared = await this.prepareTask(task, session, registry);
          if (task.quote?.requestHash && task.quote.requestHash !== requestHash(prepared.request)) {
            throw new Error('見積り後に生成パラメータが変化したため、安全のため停止しました');
          }
          let submitted = null;
          if (!jobId) {
            submitted = await session.generateVideo(prepared.request);
            jobId = submitted.jobId;
            await this.service.checkpointExecutionTask(task.id, {
              jobId,
              provider: 'higgsfield-mcp',
              requestHash: requestHash(prepared.request),
              adjustments: submitted.adjustments,
            }, userId);
          }
          const completed = submitted?.status === 'completed' && submitted.resultUrl
            ? submitted
            : await session.waitForVideo(jobId, { signal });
          const localPath = outputPathFor(this.root, task);
          const sha256 = await download(completed.resultUrl, workspacePath(this.root, localPath), this.fetch);
          await appendLedger({
            root: this.root,
            task,
            request: prepared.request,
            jobId,
            credits: task.quote?.credits,
            status: 'succeeded',
            url: completed.resultUrl,
            localPath,
            refs: prepared.references,
            note: JSON.stringify(submitted?.adjustments ?? task.quote?.adjustments ?? {}),
          });
          execution = await this.service.completeExecutionTask(task.id, {
            status: 'succeeded',
            result: { jobId, ledgerRecorded: true, localPath, sha256, credits: Number(task.quote?.credits ?? 0), url: completed.resultUrl },
          }, userId);
        } catch (error) {
          if (jobId && !error.remoteTerminal && !signal?.aborted) {
            await this.service.releaseExecutionTask(task.id, error.message, userId);
            throw error;
          }
          const failureJobId = jobId || `submission-failed-${task.id}`;
          const failureRequest = prepared?.request ?? {
            model: String(task.payload?.model ?? 'unknown'),
            prompt: String(task.payload?.prompt ?? ''),
          };
          await appendLedger({
            root: this.root,
            task,
            request: failureRequest,
            jobId: failureJobId,
            credits: jobId ? task.quote?.credits : 0,
            status: 'failed',
            refs: prepared?.references ?? [],
            note: error.message,
          });
          execution = await this.service.completeExecutionTask(task.id, {
            status: 'failed',
            error: error.message,
            result: { jobId: failureJobId, ledgerRecorded: true, credits: jobId ? Number(task.quote?.credits ?? 0) : 0 },
          }, userId);
          return execution;
        }
      }
      const billing = await readBilling(session).catch(() => null);
      await writeBalance(this.root, billing?.account);
      return this.service.getCinemaExecution(executionId, userId);
    } finally {
      await session.close();
    }
  }
}

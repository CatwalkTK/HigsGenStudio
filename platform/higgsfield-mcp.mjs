import { execFile as execFileCallback } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const execFile = promisify(execFileCallback);
const DEFAULT_MCP_URL = 'https://mcp.higgsfield.ai/mcp';
const TERMINAL_STATUSES = new Set(['completed', 'failed', 'canceled', 'nsfw', 'ip_detected', 'lookup_failed']);

const errorWithStatus = (message, statusCode = 502) => {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
};

const parseJson = (value) => {
  const text = String(value ?? '').trim();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    for (let index = lines.length - 1; index >= 0; index -= 1) {
      try {
        return JSON.parse(lines[index]);
      } catch {
        // Continue until a machine-readable line is found.
      }
    }
    return null;
  }
};

const textContents = (result) => (result?.content ?? [])
  .filter((item) => item?.type === 'text' && typeof item.text === 'string')
  .map((item) => item.text);

export const unwrapHiggsfieldToolResult = (result) => {
  const structured = result?.structuredContent && typeof result.structuredContent === 'object'
    ? result.structuredContent
    : null;
  const texts = textContents(result);
  const parsedText = texts.map(parseJson).find((item) => item && typeof item === 'object') ?? null;
  const payload = structured ?? parsedText ?? (texts.length ? { message: texts.join('\n') } : {});
  if (result?.isError || payload?.error) {
    throw errorWithStatus(String(payload?.error ?? texts.join('\n') ?? 'Higgsfield MCP tool failed'));
  }
  return payload;
};

const nestedValue = (value, paths) => {
  for (const keys of paths) {
    let current = value;
    for (const key of keys) current = current?.[key];
    if (current !== undefined && current !== null) return current;
  }
  return null;
};

const responseReason = (value, fallback) => {
  const notice = typeof value?.notice === 'string' ? value.notice : value?.notice?.message;
  const reason = [
    value?.error,
    value?.assistant_response,
    value?.recovery_reason,
    value?.warning,
    notice,
    value?.unlim_choice?.message,
  ].find((item) => typeof item === 'string' && item.trim());
  const requestId = String(value?.request_id ?? '').trim();
  return `${reason?.trim() || fallback}${requestId ? ` (request_id: ${requestId})` : ''}`;
};

const declinedPresetId = (value) => String(
  value?.notice?.data?.retry_literal_with?.declined_preset_id
  ?? value?.preset_recommendation?.retry_literal_with?.declined_preset_id
  ?? value?.preset_recommendation?.preset_id
  ?? value?.preset_recommendation?.id
  ?? '',
).trim();

export const normalizeHiggsfieldCost = (value) => {
  const rawCredits = nestedValue(value, [
    ['cost', 'credits'],
    ['credits'],
    ['estimated_credits'],
    ['estimate', 'credits'],
  ]);
  if (rawCredits === null || rawCredits === '') {
    throw errorWithStatus(responseReason(value, 'Higgsfieldの実測見積りにcostがありません'));
  }
  const credits = Number(rawCredits);
  if (!Number.isFinite(credits) || credits < 0) throw errorWithStatus('Higgsfieldの実測見積りにcreditsがありません');
  return {
    credits,
    creditsExact: Number(nestedValue(value, [['cost', 'credits_exact']])) || credits,
    adjustments: value?.adjustments ?? null,
    raw: value,
  };
};

const generationCandidate = (value, jobId = '') => {
  const candidates = [
    ...(Array.isArray(value?.jobs) ? value.jobs : []),
    ...(Array.isArray(value?.results) ? value.results : []),
    ...(Array.isArray(value?.items) ? value.items : []),
    value?.result,
    value,
  ].filter((item) => item && typeof item === 'object');
  const expectedJobId = String(jobId ?? '').trim();
  if (expectedJobId) {
    return candidates.find((item) => String(item.job_id ?? item.id ?? '') === expectedJobId) ?? candidates[0] ?? {};
  }
  return candidates[0] ?? {};
};

export const normalizeHiggsfieldGeneration = (value, fallbackJobId = '') => {
  const item = generationCandidate(value, fallbackJobId);
  const jobId = String(item.job_id ?? item.id ?? fallbackJobId ?? '').trim();
  const resultUrl = nestedValue(item, [
    ['result_url'],
    ['results', 'rawUrl'],
    ['results', 'raw_url'],
    ['results', 'minUrl'],
    ['url'],
  ]) ?? nestedValue(value, [['result_url']]);
  return {
    jobId,
    status: String(item.status ?? value?.status ?? '').toLowerCase(),
    resultUrl: resultUrl ? String(resultUrl) : null,
    model: String(item.model ?? value?.model ?? ''),
    error: item.error ? String(item.error) : null,
    raw: value,
  };
};

const mimeTypeFor = (file) => ({
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
}[path.extname(file).toLowerCase()] ?? 'application/octet-stream');

const mediaTypeFor = (file) => {
  const mime = mimeTypeFor(file);
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'file';
};

const delay = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

export class HiggsfieldMcpSession {
  constructor({ client, transport, tools, fetchImpl = fetch }) {
    this.client = client;
    this.transport = transport;
    this.tools = new Set(tools);
    this.fetch = fetchImpl;
  }

  hasTool(name) {
    return this.tools.has(name);
  }

  async close() {
    await this.client.close().catch(() => this.transport.close().catch(() => {}));
  }

  async call(name, args = {}, allowRecovery = true) {
    if (!this.hasTool(name)) throw errorWithStatus(`Higgsfield MCP tool is unavailable: ${name}`, 503);
    const result = unwrapHiggsfieldToolResult(await this.client.callTool({ name, arguments: args }));
    const recoveryTool = typeof result?.recovery_tool === 'string'
      ? result.recovery_tool
      : result?.recovery_tool?.tool ?? result?.next_step?.tool;
    const recoveryArgs = result?.recovery_tool_args ?? result?.recovery_tool?.params ?? result?.next_step?.params ?? {};
    if (allowRecovery && recoveryTool && this.hasTool(String(recoveryTool))) {
      const recoveryResult = await this.call(String(recoveryTool), recoveryArgs, false);
      return { ...result, recovery_result: recoveryResult };
    }
    return result;
  }

  async model(modelId) {
    if (this.hasTool('models_get')) return this.call('models_get', { model_id: modelId });
    if (this.hasTool('models_explore')) return this.call('models_explore', { action: 'get', model_id: modelId });
    throw errorWithStatus('Higgsfieldのモデル仕様取得ツールがありません', 503);
  }

  async callVideoLiteral(name, params) {
    const result = await this.call(name, { params });
    const presetId = declinedPresetId(result);
    if (!presetId || params.declined_preset_id) return result;
    return this.call(name, { params: { ...params, declined_preset_id: presetId } });
  }

  async estimateVideo(params) {
    if (this.hasTool('estimate_video_cost')) {
      return normalizeHiggsfieldCost(await this.callVideoLiteral('estimate_video_cost', { ...params, use_unlim: false }));
    }
    if (this.hasTool('generate_video')) {
      return normalizeHiggsfieldCost(await this.callVideoLiteral('generate_video', { ...params, get_cost: true, use_unlim: false }));
    }
    throw errorWithStatus('Higgsfieldの動画見積りツールがありません', 503);
  }

  async upload(file) {
    const contentType = mimeTypeFor(file);
    const type = mediaTypeFor(file);
    const slot = await this.call('media_upload', { filename: path.basename(file), content_type: contentType });
    const upload = Array.isArray(slot?.uploads) ? slot.uploads[0] : slot;
    if (!upload?.media_id || !upload?.upload_url) throw errorWithStatus('Higgsfield media_uploadがアップロード先を返しませんでした');
    const response = await this.fetch(String(upload.upload_url), {
      method: 'PUT',
      headers: { 'Content-Type': contentType },
      body: await readFile(file),
    });
    if (!response.ok) throw errorWithStatus(`Higgsfieldメディア転送に失敗しました (${response.status})`);
    const confirmed = await this.call('media_confirm', { media_id: String(upload.media_id), type });
    const result = Array.isArray(confirmed?.results) ? confirmed.results[0] : confirmed;
    if (!result?.media_id || !['uploaded', 'completed', 'confirmed', 'ready', 'success'].includes(String(result.status ?? 'completed').toLowerCase())) {
      throw errorWithStatus('Higgsfieldメディアの確認に失敗しました');
    }
    let url = result.url ?? upload.url ?? null;
    if (!url && this.hasTool('show_medias')) {
      const listed = await this.call('show_medias', { type, size: 100 });
      url = listed?.items?.find((item) => String(item.id) === String(result.media_id))?.url ?? null;
    }
    return { mediaId: String(result.media_id), url, type, status: String(result.status ?? 'completed') };
  }

  async getReferenceElement(elementId) {
    if (!this.hasTool('show_reference_elements')) return null;
    const result = await this.call('show_reference_elements', { action: 'get', element_id: String(elementId) });
    return result?.element ?? result?.items?.[0] ?? null;
  }

  async listReferenceElements() {
    if (!this.hasTool('show_reference_elements')) return [];
    const items = [];
    let cursor;
    do {
      const result = await this.call('show_reference_elements', { action: 'list', size: 100, ...(cursor == null ? {} : { cursor }) });
      items.push(...(result?.items ?? []));
      cursor = result?.next_cursor ?? null;
    } while (cursor != null && items.length < 1000);
    return items;
  }

  async listWorkspaces() {
    if (!this.hasTool('list_workspaces')) return [];
    const result = await this.call('list_workspaces', {});
    return Array.isArray(result?.workspaces) ? result.workspaces : [];
  }

  async selectWorkspace(workspaceId) {
    if (this.hasTool('workspace_select')) return this.call('workspace_select', { workspace_id: String(workspaceId) });
    if (this.hasTool('select_workspace')) return this.call('select_workspace', { workspace_id: String(workspaceId) });
    throw errorWithStatus('Higgsfieldのワークスペース選択ツールがありません', 503);
  }

  async clearWorkspace() {
    if (this.hasTool('workspace_clear_selection')) return this.call('workspace_clear_selection', {});
    if (this.hasTool('select_workspace')) return this.call('select_workspace', { clear: true });
    throw errorWithStatus('Higgsfieldのワークスペース解除ツールがありません', 503);
  }

  async generations({ type = 'video', size = 25, cursor } = {}) {
    if (!this.hasTool('show_generations')) throw errorWithStatus('Higgsfield show_generationsがありません', 503);
    return this.call('show_generations', {
      type,
      size: Math.max(1, Math.min(100, Number(size) || 25)),
      ...(cursor == null || cursor === '' ? {} : { cursor }),
    });
  }

  async generateVideo(params) {
    const result = await this.callVideoLiteral('generate_video', { ...params, use_unlim: false });
    if (result?.unlim_choice) throw errorWithStatus('use_unlim:false指定時にHiggsfieldが支払方法の選択を要求しました');
    const generation = normalizeHiggsfieldGeneration(result);
    if (!generation.jobId) {
      if (result?.preset_recommendation) throw errorWithStatus(`Higgsfield preset確認が必要です: ${result.preset_recommendation.name ?? result.preset_recommendation.preset_id}`);
      throw errorWithStatus(responseReason(result, 'Higgsfield generate_videoがjob_idを返しませんでした'));
    }
    return { ...generation, adjustments: result?.adjustments ?? null };
  }

  async waitForVideo(jobId, { signal, maxPolls = 120 } = {}) {
    if (!this.hasTool('jobs_wait')) throw errorWithStatus('Higgsfield jobs_waitがありません', 503);
    let latest = { jobId: String(jobId), status: 'pending', resultUrl: null };
    for (let attempt = 0; attempt < maxPolls; attempt += 1) {
      if (signal?.aborted) throw errorWithStatus('Higgsfield生成待機を中止しました', 499);
      const result = await this.call('jobs_wait', { jobs: [{ index: 0, job_id: String(jobId) }], timeout_seconds: 15 });
      latest = normalizeHiggsfieldGeneration(result, jobId);
      if (TERMINAL_STATUSES.has(latest.status) || result?.all_terminal === true) break;
      await delay(Math.max(1, Number(result?.poll_after_seconds ?? 3)) * 1000);
    }
    if (latest.status === 'completed' && !latest.resultUrl && this.hasTool('show_generation_by_ids')) {
      const exact = await this.call('show_generation_by_ids', { jobs: [{ index: 0, job_id: String(jobId) }] });
      latest = normalizeHiggsfieldGeneration(exact, jobId);
    }
    if (latest.status !== 'completed' || !latest.resultUrl) {
      const error = errorWithStatus(latest.error ?? `Higgsfield job ${jobId} ended as ${latest.status || 'unknown'}`);
      if (TERMINAL_STATUSES.has(latest.status)) error.remoteTerminal = latest.status;
      throw error;
    }
    return latest;
  }

  async balance() {
    if (!this.hasTool('balance')) return null;
    return this.call('balance', {});
  }
}

export class HiggsfieldMcpRuntime {
  constructor({
    root,
    cliBin = process.env.HIGSGEN_HIGGSFIELD_BIN || path.join(root, 'node_modules', '.bin', 'higgsfield'),
    mcpUrl = process.env.HIGGSFIELD_MCP_URL || DEFAULT_MCP_URL,
    exec = execFile,
    fetchImpl = fetch,
    clientFactory = null,
  }) {
    this.root = root;
    this.cliBin = cliBin;
    this.mcpUrl = mcpUrl;
    this.exec = exec;
    this.fetch = fetchImpl;
    this.clientFactory = clientFactory;
  }

  async command(args, options = {}) {
    try {
      const result = await this.exec(this.cliBin, args, {
        cwd: this.root,
        env: process.env,
        timeout: options.timeout ?? 30000,
        maxBuffer: 8 * 1024 * 1024,
      });
      return { stdout: String(result.stdout ?? ''), stderr: String(result.stderr ?? '') };
    } catch (error) {
      const detail = String(error.stderr ?? error.stdout ?? error.message ?? '').trim();
      if (/not authenticated|auth login|unauthorized/i.test(detail)) throw errorWithStatus('Higgsfield認証が必要です。Studioの「Higgsfieldにログイン」を実行してください', 503);
      if (error.code === 'ENOENT') throw errorWithStatus('Higgsfield CLIがありません。npm installを実行してください', 503);
      throw errorWithStatus(`Higgsfield CLIの実行に失敗しました: ${detail || error.message}`, 503);
    }
  }

  async status({ connect = false } = {}) {
    try {
      await this.accessToken();
    } catch (error) {
      return { configured: !/CLIがありません/.test(error.message), authenticated: false, connected: false, error: error.message };
    }
    if (!connect) return { configured: true, authenticated: true, connected: null, account: null };
    try {
      const session = await this.session();
      try {
        const tools = [...session.tools];
        const [workspaces, account] = await Promise.all([session.listWorkspaces(), session.balance()]);
        return {
          configured: true,
          authenticated: true,
          connected: true,
          account,
          tools,
          workspaces,
          selectedWorkspace: workspaces.find((item) => item?.is_selected === true) ?? null,
        };
      } finally {
        await session.close();
      }
    } catch (error) {
      return { configured: true, authenticated: true, connected: false, error: error.message };
    }
  }

  async accessToken() {
    const result = await this.command(['auth', 'token', '--json']);
    const parsed = parseJson(result.stdout);
    const token = String(parsed?.access_token ?? parsed?.token ?? parsed?.accessToken ?? result.stdout).trim();
    if (!token || /not authenticated|auth login/i.test(token)) throw errorWithStatus('Higgsfield認証が必要です', 503);
    return token.replace(/^['"]|['"]$/g, '');
  }

  async session() {
    if (this.clientFactory) return this.clientFactory(await this.accessToken());
    const token = await this.accessToken();
    const client = new Client({ name: 'higsgen-studio', version: '1.0.0' }, { capabilities: {} });
    const transport = new StreamableHTTPClientTransport(new URL(this.mcpUrl), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: this.fetch,
    });
    await client.connect(transport);
    const listed = await client.listTools();
    return new HiggsfieldMcpSession({
      client,
      transport,
      tools: (listed?.tools ?? []).map((tool) => tool.name),
      fetchImpl: this.fetch,
    });
  }
}

export const HIGGSFIELD_MCP_URL = DEFAULT_MCP_URL;

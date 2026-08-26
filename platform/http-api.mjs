import { assertTrustedProxyCsrf } from './auth.mjs';

const sendJson = (res, status, value) => {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...(status === 401 ? { 'WWW-Authenticate': 'Bearer' } : {}),
  });
  res.end(JSON.stringify(value));
};

const readJsonBody = (req) => new Promise((resolve, reject) => {
  const chunks = [];
  let bytes = 0;
  req.on('data', (chunk) => {
    bytes += chunk.length;
    if (bytes > 1024 * 1024) {
      const error = new Error('Request body is too large');
      error.statusCode = 413;
      reject(error);
      req.destroy();
      return;
    }
    chunks.push(chunk);
  });
  req.on('end', () => {
    try {
      resolve(JSON.parse(Buffer.concat(chunks).toString('utf-8') || '{}'));
    } catch {
      const error = new Error('Invalid JSON body');
      error.statusCode = 400;
      reject(error);
    }
  });
  req.on('error', reject);
});

export const createPlatformApi = ({ service, importer, authenticateRequest }) => async (req, res, url) => {
  const parts = url.pathname.split('/').filter(Boolean).slice(2);
  try {
    const identity = req.higsgenIdentity ?? await authenticateRequest(req);
    const userId = identity.userId;
    req.higsgenIdentity = identity;
    assertTrustedProxyCsrf(req, identity);
    if (req.method === 'GET' && parts.length === 1 && parts[0] === 'status') {
      return sendJson(res, 200, await service.status(userId));
    }
    if (req.method === 'GET' && parts.length === 1 && parts[0] === 'organizations') {
      return sendJson(res, 200, { organizations: await service.listOrganizations(userId) });
    }
    if (req.method === 'POST' && parts.length === 1 && parts[0] === 'organizations') {
      return sendJson(res, 201, { organization: await service.createOrganization(await readJsonBody(req), userId) });
    }
    if (parts[0] === 'organizations' && parts[1] && parts[2] === 'members') {
      if (req.method === 'GET' && parts.length === 3) {
        return sendJson(res, 200, { members: await service.listMembers(parts[1], userId) });
      }
      if (req.method === 'POST' && parts.length === 3) {
        return sendJson(res, 201, { member: await service.addMember(parts[1], await readJsonBody(req), userId) });
      }
    }
    if (req.method === 'GET' && parts[0] === 'organizations' && parts[1] && parts[2] === 'analytics' && parts.length === 3) {
      return sendJson(res, 200, { analytics: await service.organizationAnalytics(parts[1], userId) });
    }
    if (req.method === 'GET' && parts.length === 1 && parts[0] === 'workspaces') {
      const organizationId = url.searchParams.get('organizationId') ?? service.defaultOrganizationId;
      return sendJson(res, 200, { workspaces: await service.listWorkspaces(organizationId, userId) });
    }
    if (req.method === 'POST' && parts.length === 1 && parts[0] === 'workspaces') {
      return sendJson(res, 201, { workspace: await service.createWorkspace(await readJsonBody(req), userId) });
    }
    if (parts[0] === 'workspaces' && parts[1] && ['cast', 'locations'].includes(parts[2]) && parts.length === 3) {
      if (req.method === 'GET') {
        const library = await service.workspaceLibrary(parts[1], userId);
        return sendJson(res, 200, { items: parts[2] === 'cast' ? library.cast : library.locations });
      }
      if (req.method === 'POST') {
        const kind = parts[2] === 'cast' ? 'cast' : 'location';
        return sendJson(res, 201, { item: await service.createSharedElement(kind, parts[1], await readJsonBody(req), userId) });
      }
    }
    if (req.method === 'GET' && parts.length === 1 && parts[0] === 'productions') {
      const workspaceId = url.searchParams.get('workspaceId') ?? service.defaultWorkspaceId;
      return sendJson(res, 200, { productions: await service.listProductions(workspaceId, userId) });
    }
    if (req.method === 'POST' && parts.length === 1 && parts[0] === 'productions') {
      return sendJson(res, 201, { production: await service.createProduction(await readJsonBody(req), userId) });
    }
    if (req.method === 'GET' && parts[0] === 'productions' && parts[1] && parts[2] === 'graph' && parts.length === 3) {
      return sendJson(res, 200, { graph: await service.productionGraph(parts[1], userId) });
    }
    if (req.method === 'POST' && parts[0] === 'productions' && parts[1] && parts[2] === 'assets' && parts[3] === 'uploads' && parts.length === 4) {
      return sendJson(res, 201, await service.createAssetUpload(parts[1], await readJsonBody(req), userId));
    }
    if (req.method === 'POST' && parts[0] === 'assets' && parts[1] && parts[2] === 'complete' && parts.length === 3) {
      return sendJson(res, 200, { asset: await service.completeAssetUpload(parts[1], userId) });
    }
    if (req.method === 'GET' && parts[0] === 'assets' && parts[1] && parts[2] === 'download-url' && parts.length === 3) {
      return sendJson(res, 200, await service.assetDownload(parts[1], userId));
    }
    if (req.method === 'PATCH' && parts[0] === 'productions' && parts[1] && parts[2] === 'cinema' && parts.length === 3) {
      return sendJson(res, 200, { cinema: await service.updateProductionCinema(parts[1], await readJsonBody(req), userId) });
    }
    if (req.method === 'GET' && parts[0] === 'productions' && parts[1] && parts[2] === 'cinema-plan' && parts.length === 3) {
      return sendJson(res, 200, { plan: await service.cinemaPlan(parts[1], userId) });
    }
    if (parts[0] === 'productions' && parts[1] && parts[2] === 'cinema-executions' && parts.length === 3) {
      if (req.method === 'GET') return sendJson(res, 200, { executions: await service.listCinemaExecutions(parts[1], userId) });
      if (req.method === 'POST') return sendJson(res, 201, { execution: await service.createCinemaExecution(parts[1], await readJsonBody(req), userId) });
    }
    if (parts[0] === 'cinema-executions' && parts[1] && parts.length === 2 && req.method === 'GET') {
      return sendJson(res, 200, { execution: await service.getCinemaExecution(parts[1], userId) });
    }
    if (parts[0] === 'cinema-executions' && parts[1] && parts[2] === 'quotes' && parts.length === 3 && req.method === 'POST') {
      return sendJson(res, 200, { execution: await service.recordExecutionQuotes(parts[1], await readJsonBody(req), userId) });
    }
    if (parts[0] === 'cinema-executions' && parts[1] && parts[2] === 'authorize' && parts.length === 3 && req.method === 'POST') {
      return sendJson(res, 200, { execution: await service.authorizeCinemaExecution(parts[1], await readJsonBody(req), userId) });
    }
    if (parts[0] === 'cinema-executions' && parts[1] && parts[2] === 'cancel' && parts.length === 3 && req.method === 'POST') {
      return sendJson(res, 200, { execution: await service.cancelCinemaExecution(parts[1], userId) });
    }
    if (parts[0] === 'execution-tasks' && parts[1] === 'claim' && parts.length === 2 && req.method === 'POST') {
      return sendJson(res, 200, { claimed: await service.claimExecutionTask(await readJsonBody(req), userId) });
    }
    if (parts[0] === 'execution-tasks' && parts[1] && parts.length === 2 && req.method === 'PATCH') {
      const body = await readJsonBody(req);
      if (body.status === 'running' && body.checkpoint) {
        return sendJson(res, 200, { task: await service.checkpointExecutionTask(parts[1], body.checkpoint, userId) });
      }
      if (body.status === 'queued' && body.release === true) {
        return sendJson(res, 200, { execution: await service.releaseExecutionTask(parts[1], body.error, userId) });
      }
      return sendJson(res, 200, { execution: await service.completeExecutionTask(parts[1], body, userId) });
    }
    if (req.method === 'POST' && parts[0] === 'productions' && parts[1] && parts[2] === 'sequences' && parts.length === 3) {
      return sendJson(res, 201, { sequence: await service.createGraphNode('sequences', parts[1], await readJsonBody(req), userId) });
    }
    if (req.method === 'POST' && parts[0] === 'sequences' && parts[1] && parts[2] === 'scenes' && parts.length === 3) {
      return sendJson(res, 201, { scene: await service.createGraphNode('scenes', parts[1], await readJsonBody(req), userId) });
    }
    if (req.method === 'POST' && parts[0] === 'scenes' && parts[1] && parts[2] === 'shots' && parts.length === 3) {
      return sendJson(res, 201, { shot: await service.createGraphNode('shots', parts[1], await readJsonBody(req), userId) });
    }
    if (req.method === 'POST' && parts[0] === 'shots' && parts[1] && parts[2] === 'takes' && parts.length === 3) {
      return sendJson(res, 201, { take: await service.createGraphNode('takes', parts[1], await readJsonBody(req), userId) });
    }
    if (req.method === 'GET' && parts.length === 1 && parts[0] === 'jobs') {
      return sendJson(res, 200, { jobs: await service.listJobs({
        productionId: url.searchParams.get('productionId'),
        status: url.searchParams.get('status'),
      }, userId) });
    }
    if (req.method === 'POST' && parts.length === 1 && parts[0] === 'jobs') {
      return sendJson(res, 201, { job: await service.createJob(await readJsonBody(req), userId) });
    }
    if (req.method === 'PATCH' && parts[0] === 'jobs' && parts[1] && parts.length === 2) {
      return sendJson(res, 200, { job: await service.updateJob(parts[1], await readJsonBody(req), userId) });
    }
    if (req.method === 'GET' && parts.length === 1 && parts[0] === 'model-adapters') {
      return sendJson(res, 200, { adapters: service.models.list() });
    }
    if (req.method === 'POST' && parts[0] === 'model-adapters' && parts[1] && ['estimate', 'handoff'].includes(parts[2]) && parts.length === 3) {
      const input = await readJsonBody(req);
      const result = parts[2] === 'estimate' ? service.models.estimate(parts[1], input) : service.models.buildHandoff(parts[1], input);
      return sendJson(res, 200, { result });
    }
    if (req.method === 'POST' && parts[0] === 'migrations' && parts[1] === 'legacy' && parts.length === 2) {
      const state = await service.store.read();
      service.authorize(state, userId, service.defaultOrganizationId, 'workspace.manage');
      const body = await readJsonBody(req);
      const results = body.slug ? [await importer.importOne(String(body.slug))] : await importer.importAll();
      return sendJson(res, 200, { results });
    }
    return sendJson(res, 404, { error: 'unknown platform endpoint' });
  } catch (error) {
    return sendJson(res, Number(error.statusCode ?? 500), { error: error.message });
  }
};

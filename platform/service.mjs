import { stat } from 'node:fs/promises';
import path from 'node:path';
import { analyticsSummary } from './analytics.mjs';
import { creditAmount } from './credits.mjs';
import { assertPermission, assertRole } from './rbac.mjs';
import { createCinemaPlan, normalizeCinemaConfig } from './cinema.mjs';
import { approvalGate, buildGenerationTasks, EXECUTION_ACTIVE_STATUSES, summarizeExecution } from './execution.mjs';
import { entity, makeId, now, upsert } from './state.mjs';

const byOrder = (a, b) => Number(a.order ?? 0) - Number(b.order ?? 0);

const notFound = (label) => {
  const error = new Error(`${label} not found`);
  error.statusCode = 404;
  return error;
};

export class PlatformService {
  constructor({ store, models, localUserId = 'local-user', root = null, objectStorage = null }) {
    this.store = store;
    this.models = models;
    this.localUserId = localUserId;
    this.root = root ? path.resolve(root) : null;
    this.objectStorage = objectStorage;
    this.defaultOrganizationId = 'org_local';
    this.defaultWorkspaceId = 'workspace_local';
  }

  async initialize() {
    await this.store.initialize();
    await this.bootstrap(this.localUserId);
    await this.recoverInterruptedJobs();
    await this.recoverInterruptedExecutionTasks();
  }

  async bootstrap(userId = this.localUserId) {
    return this.store.transaction((state) => {
      upsert(state, 'organizations', entity(this.defaultOrganizationId, {
        name: 'HIGSGEN Local Studio',
        slug: 'local-studio',
        plan: 'enterprise-development',
      }));
      upsert(state, 'memberships', entity(`membership_${this.defaultOrganizationId}_${userId}`, {
        organizationId: this.defaultOrganizationId,
        userId,
        role: 'owner',
      }));
      upsert(state, 'workspaces', entity(this.defaultWorkspaceId, {
        organizationId: this.defaultOrganizationId,
        name: 'Default Production Workspace',
        slug: 'default',
      }));
      return { organizationId: this.defaultOrganizationId, workspaceId: this.defaultWorkspaceId, userId };
    });
  }

  async status(userId = this.localUserId) {
    const state = await this.store.read();
    const organizationIds = new Set(state.memberships.filter((item) => item.userId === userId).map((item) => item.organizationId));
    const workspaceIds = new Set(state.workspaces.filter((item) => organizationIds.has(item.organizationId)).map((item) => item.id));
    const productionIds = new Set(state.productions.filter((item) => workspaceIds.has(item.workspaceId)).map((item) => item.id));
    const sequenceIds = new Set(state.sequences.filter((item) => productionIds.has(item.productionId)).map((item) => item.id));
    const sceneIds = new Set(state.scenes.filter((item) => sequenceIds.has(item.sequenceId)).map((item) => item.id));
    const shotIds = new Set(state.shots.filter((item) => sceneIds.has(item.sceneId)).map((item) => item.id));
    const executionIds = new Set(state.cinemaExecutions.filter((item) => productionIds.has(item.productionId)).map((item) => item.id));
    const visibleCounts = {
      organizations: organizationIds.size,
      workspaces: workspaceIds.size,
      productions: productionIds.size,
      sequences: sequenceIds.size,
      scenes: sceneIds.size,
      shots: shotIds.size,
      takes: state.takes.filter((item) => shotIds.has(item.shotId)).length,
      assets: state.assets.filter((item) => productionIds.has(item.productionId)).length,
      castProfiles: state.castProfiles.filter((item) => workspaceIds.has(item.workspaceId)).length,
      locations: state.locations.filter((item) => workspaceIds.has(item.workspaceId)).length,
      jobs: state.jobs.filter((item) => productionIds.has(item.productionId)).length,
      cinemaExecutions: executionIds.size,
      executionTasks: state.executionTasks.filter((item) => executionIds.has(item.executionId)).length,
    };
    return {
      ok: true,
      version: state.version,
      revision: state.revision,
      backend: this.store.backend,
      objectStorage: { provider: this.objectStorage?.provider ?? 'disabled', configured: this.objectStorage?.configured === true },
      userId,
      defaults: { organizationId: this.defaultOrganizationId, workspaceId: this.defaultWorkspaceId },
      counts: visibleCounts,
    };
  }

  membership(state, userId, organizationId) {
    return state.memberships.find((item) => item.userId === userId && item.organizationId === organizationId);
  }

  organizationForWorkspace(state, workspaceId) {
    const workspace = state.workspaces.find((item) => item.id === workspaceId);
    if (!workspace) throw notFound('Workspace');
    return workspace.organizationId;
  }

  organizationForProduction(state, productionId) {
    const production = state.productions.find((item) => item.id === productionId);
    if (!production) throw notFound('Production');
    return this.organizationForWorkspace(state, production.workspaceId);
  }

  productionForNode(state, collection, id) {
    const node = state[collection].find((item) => item.id === id);
    if (!node) throw notFound(collection.slice(0, -1));
    if (collection === 'sequences') return node.productionId;
    if (collection === 'scenes') {
      const sequence = state.sequences.find((item) => item.id === node.sequenceId);
      if (!sequence) throw notFound('Sequence');
      return sequence.productionId;
    }
    if (collection === 'shots') {
      const scene = state.scenes.find((item) => item.id === node.sceneId);
      if (!scene) throw notFound('Scene');
      return this.productionForNode(state, 'scenes', scene.id);
    }
    if (collection === 'takes') {
      const shot = state.shots.find((item) => item.id === node.shotId);
      if (!shot) throw notFound('Shot');
      return this.productionForNode(state, 'shots', shot.id);
    }
    throw new Error(`Unsupported graph collection: ${collection}`);
  }

  authorize(state, userId, organizationId, permission) {
    assertPermission(this.membership(state, userId, organizationId), permission);
  }

  async verifyGeneratedFile(localPath) {
    if (!this.root) return;
    const resolved = path.resolve(this.root, localPath);
    if (resolved !== this.root && !resolved.startsWith(`${this.root}${path.sep}`)) {
      const error = new Error('Generated localPath must stay inside the HIGSGEN workspace');
      error.statusCode = 422;
      throw error;
    }
    try {
      const info = await stat(resolved);
      if (!info.isFile() || info.size === 0) throw new Error('empty file');
    } catch {
      const error = new Error('Generated localPath must reference a non-empty local file');
      error.statusCode = 422;
      throw error;
    }
  }

  async listOrganizations(userId) {
    const state = await this.store.read();
    const allowed = new Set(state.memberships.filter((item) => item.userId === userId).map((item) => item.organizationId));
    return state.organizations.filter((item) => allowed.has(item.id));
  }

  async createOrganization(input, userId) {
    return this.store.transaction((state) => {
      const id = makeId('org');
      const organization = entity(id, {
        name: String(input.name ?? '').trim(),
        slug: String(input.slug ?? '').trim() || id,
        plan: String(input.plan ?? 'enterprise'),
      });
      if (!organization.name) {
        const error = new Error('name is required');
        error.statusCode = 422;
        throw error;
      }
      state.organizations.push(organization);
      state.memberships.push(entity(makeId('membership'), { organizationId: id, userId, role: 'owner' }));
      return organization;
    });
  }

  async listMembers(organizationId, userId) {
    const state = await this.store.read();
    this.authorize(state, userId, organizationId, 'organization.manage');
    return state.memberships.filter((item) => item.organizationId === organizationId);
  }

  async organizationAnalytics(organizationId, userId) {
    const state = await this.store.read();
    this.authorize(state, userId, organizationId, 'production.view');
    return analyticsSummary(state, organizationId);
  }

  async addMember(organizationId, input, userId) {
    return this.store.transaction((state) => {
      this.authorize(state, userId, organizationId, 'organization.manage');
      if (!state.organizations.some((item) => item.id === organizationId)) throw notFound('Organization');
      const memberUserId = String(input.userId ?? '').trim();
      const role = assertRole(String(input.role ?? 'viewer'));
      if (!memberUserId) {
        const error = new Error('userId is required');
        error.statusCode = 422;
        throw error;
      }
      const existing = state.memberships.find((item) => item.organizationId === organizationId && item.userId === memberUserId);
      const membership = entity(existing?.id ?? makeId('membership'), { organizationId, userId: memberUserId, role });
      return upsert(state, 'memberships', membership);
    });
  }

  async listWorkspaces(organizationId, userId) {
    const state = await this.store.read();
    if (!this.membership(state, userId, organizationId)) assertPermission(null, 'production.view');
    return state.workspaces.filter((item) => item.organizationId === organizationId);
  }

  async createWorkspace(input, userId) {
    return this.store.transaction((state) => {
      const organizationId = String(input.organizationId ?? '');
      this.authorize(state, userId, organizationId, 'workspace.manage');
      const workspace = entity(makeId('workspace'), {
        organizationId,
        name: String(input.name ?? '').trim(),
        slug: String(input.slug ?? '').trim() || undefined,
      });
      if (!workspace.name) {
        const error = new Error('name is required');
        error.statusCode = 422;
        throw error;
      }
      state.workspaces.push(workspace);
      return workspace;
    });
  }

  async listProductions(workspaceId, userId) {
    const state = await this.store.read();
    const organizationId = this.organizationForWorkspace(state, workspaceId);
    this.authorize(state, userId, organizationId, 'production.view');
    return state.productions.filter((item) => item.workspaceId === workspaceId);
  }

  async createProduction(input, userId) {
    return this.store.transaction((state) => {
      const workspaceId = String(input.workspaceId ?? '');
      const organizationId = this.organizationForWorkspace(state, workspaceId);
      this.authorize(state, userId, organizationId, 'production.create');
      const marketingSingle = Boolean(input.metadata?.marketingCampaignId);
      const production = entity(makeId('production'), {
        workspaceId,
        title: String(input.title ?? '').trim(),
        status: String(input.status ?? 'development'),
        style: input.style ? String(input.style) : null,
        targetDuration: Number.isFinite(input.targetDuration) ? Number(input.targetDuration) : null,
        legacyProjectSlug: input.legacyProjectSlug ? String(input.legacyProjectSlug) : null,
        metadata: {
          ...(input.metadata && typeof input.metadata === 'object' ? input.metadata : {}),
          cinema: normalizeCinemaConfig(marketingSingle ? { ...input.metadata?.cinema, mode: 'single-generation' } : input.metadata?.cinema ?? {}, {
            targetDuration: input.targetDuration ?? 30,
            minTargetDuration: marketingSingle ? 4 : 15,
            maxTargetDuration: marketingSingle ? 30 : 60,
          }),
        },
      });
      if (!production.title) {
        const error = new Error('title is required');
        error.statusCode = 422;
        throw error;
      }
      state.productions.push(production);
      return production;
    });
  }

  async findProductionByLegacySlug(slug) {
    const state = await this.store.read();
    return state.productions.find((item) => item.legacyProjectSlug === slug) ?? null;
  }

  async updateProductionCinema(productionId, input, userId) {
    return this.store.transaction((state) => {
      const production = state.productions.find((item) => item.id === productionId);
      if (!production) throw notFound('Production');
      const organizationId = this.organizationForProduction(state, productionId);
      this.authorize(state, userId, organizationId, 'production.manage');
      const marketingSingle = Boolean(production.metadata?.marketingCampaignId);
      const cinema = normalizeCinemaConfig(marketingSingle ? { ...input, mode: 'single-generation' } : input, {
        ...production.metadata?.cinema,
        targetDuration: production.targetDuration ?? 30,
        minTargetDuration: marketingSingle ? 4 : 15,
        maxTargetDuration: marketingSingle ? 30 : 60,
      });
      production.targetDuration = cinema.targetDuration;
      production.metadata = { ...(production.metadata ?? {}), cinema };
      production.updatedAt = now();
      return cinema;
    });
  }

  async workspaceLibrary(workspaceId, userId) {
    const state = await this.store.read();
    const organizationId = this.organizationForWorkspace(state, workspaceId);
    this.authorize(state, userId, organizationId, 'production.view');
    return {
      cast: state.castProfiles.filter((item) => item.workspaceId === workspaceId),
      locations: state.locations.filter((item) => item.workspaceId === workspaceId),
    };
  }

  async createSharedElement(kind, workspaceId, input, userId) {
    const definition = {
      cast: { collection: 'castProfiles', prefix: 'cast' },
      location: { collection: 'locations', prefix: 'location' },
    }[kind];
    if (!definition) {
      const error = new Error('kind must be cast or location');
      error.statusCode = 422;
      throw error;
    }
    return this.store.transaction((state) => {
      const organizationId = this.organizationForWorkspace(state, workspaceId);
      this.authorize(state, userId, organizationId, 'asset.write');
      const name = String(input.name ?? '').trim();
      if (!name) {
        const error = new Error('name is required');
        error.statusCode = 422;
        throw error;
      }
      const item = entity(makeId(definition.prefix), {
        workspaceId,
        name,
        canonicalDescription: String(input.canonicalDescription ?? '').trim(),
        referenceAssetIds: Array.isArray(input.referenceAssetIds) ? [...new Set(input.referenceAssetIds.map(String))].slice(0, 16) : [],
        referenceStorageKeys: Array.isArray(input.referenceStorageKeys) ? [...new Set(input.referenceStorageKeys.map(String))].slice(0, 16) : [],
        metadata: input.metadata && typeof input.metadata === 'object' ? input.metadata : {},
      });
      state[definition.collection].push(item);
      return item;
    });
  }

  async syncHiggsfieldElements(workspaceId, elements, userId) {
    return this.store.transaction((state) => {
      const organizationId = this.organizationForWorkspace(state, workspaceId);
      this.authorize(state, userId, organizationId, 'asset.write');
      const synced = [];
      for (const element of Array.isArray(elements) ? elements : []) {
        if (!element?.id || String(element.status).toLowerCase() !== 'completed') continue;
        const category = String(element.category ?? 'character');
        const collection = category.includes('environment') ? 'locations' : category.includes('character') ? 'castProfiles' : null;
        if (!collection) continue;
        const prefix = collection === 'locations' ? 'location' : 'cast';
        const id = `higgsfield_${prefix}_${String(element.id).replace(/[^a-zA-Z0-9_-]/g, '-')}`;
        const previous = state[collection].find((item) => item.id === id);
        const item = entity(id, {
          workspaceId,
          name: String(element.name ?? previous?.name ?? element.id),
          canonicalDescription: String(element.description ?? previous?.canonicalDescription ?? ''),
          referenceAssetIds: previous?.referenceAssetIds ?? [],
          referenceStorageKeys: previous?.referenceStorageKeys ?? [],
          metadata: {
            ...(previous?.metadata ?? {}),
            provider: 'higgsfield',
            higgsfieldElementId: String(element.id),
            higgsfieldElementStatus: String(element.status),
            higgsfieldCategory: category,
            higgsfieldMedias: Array.isArray(element.medias) ? structuredClone(element.medias) : [],
            syncedAt: now(),
          },
        });
        synced.push(upsert(state, collection, item));
      }
      return synced;
    });
  }

  async cinemaPlan(productionId, userId) {
    const state = await this.store.read();
    const organizationId = this.organizationForProduction(state, productionId);
    this.authorize(state, userId, organizationId, 'production.view');
    return this.cinemaPlanFromState(state, productionId);
  }

  cinemaPlanFromState(state, productionId) {
    const production = state.productions.find((item) => item.id === productionId);
    if (!production) throw notFound('Production');
    const sequences = state.sequences.filter((item) => item.productionId === productionId).sort(byOrder).map((sequence) => ({
      ...sequence,
      scenes: state.scenes.filter((item) => item.sequenceId === sequence.id).sort(byOrder).map((scene) => ({
        ...scene,
        shots: state.shots.filter((item) => item.sceneId === scene.id).sort(byOrder),
      })),
    }));
    return createCinemaPlan({
      production,
      sequences,
      config: production.metadata?.cinema,
      models: this.models,
      castProfiles: state.castProfiles.filter((item) => item.workspaceId === production.workspaceId),
      locations: state.locations.filter((item) => item.workspaceId === production.workspaceId),
    });
  }

  executionViewFromState(state, executionId) {
    const execution = state.cinemaExecutions.find((item) => item.id === executionId);
    if (!execution) throw notFound('Cinema execution');
    const tasks = state.executionTasks.filter((item) => item.executionId === executionId).sort(byOrder);
    return summarizeExecution(execution, tasks);
  }

  async createCinemaExecution(productionId, input, userId) {
    return this.store.transaction((state) => {
      const organizationId = this.organizationForProduction(state, productionId);
      this.authorize(state, userId, organizationId, 'job.create');
      const active = state.cinemaExecutions.find((item) => item.productionId === productionId && EXECUTION_ACTIVE_STATUSES.includes(item.status));
      if (active) {
        const error = new Error('An active cinema execution already exists');
        error.statusCode = 409;
        throw error;
      }
      const approvals = state.approvals.filter((item) => item.productionId === productionId);
      const gate = approvalGate(approvals);
      if (!gate.ready) {
        const error = new Error(`動画生成には承認が必要です: ${gate.missing.join(', ')}`);
        error.statusCode = 409;
        throw error;
      }
      const production = state.productions.find((item) => item.id === productionId);
      const plan = this.cinemaPlanFromState(state, productionId);
      if (plan.shotCount === 0) {
        const error = new Error('Cinema plan has no shots');
        error.statusCode = 409;
        throw error;
      }
      const creditLimit = Math.max(0, Number.isFinite(Number(input.creditLimit))
        ? Number(input.creditLimit)
        : Number(production.metadata?.creditLimit ?? 100));
      const timestamp = now();
      const execution = entity(makeId('execution'), {
        productionId,
        status: 'quoting',
        creditLimit,
        quotedCredits: null,
        actualCredits: 0,
        overageApprovedBy: null,
        overageApprovedAt: null,
        planSnapshot: plan,
        expectedReuseCount: Number.isSafeInteger(input.expectedReuseCount) && input.expectedReuseCount > 0 ? input.expectedReuseCount : 0,
        createdBy: userId,
        events: [{ status: 'quoting', at: timestamp, message: 'Live quotes are required before generation' }],
      });
      state.cinemaExecutions.push(execution);
      for (const definition of buildGenerationTasks(plan)) {
        state.executionTasks.push(entity(makeId('execution_task'), {
          executionId: execution.id,
          productionId,
          type: definition.type,
          order: definition.order,
          status: 'awaiting-quote',
          estimatedCredits: definition.estimatedCredits,
          quote: null,
          payload: {
            ...definition.payload,
            projectSlug: production.legacyProjectSlug,
            outputDirectory: production.legacyProjectSlug
              ? `projects/${production.legacyProjectSlug}/assets/clips/${definition.type === 'generate-master' ? '' : 'shots'}`.replace(/\/$/, '')
              : null,
          },
          checkpoint: null,
          result: null,
          error: null,
          attempts: 0,
        }));
      }
      return this.executionViewFromState(state, execution.id);
    });
  }

  async listCinemaExecutions(productionId, userId) {
    const state = await this.store.read();
    const organizationId = this.organizationForProduction(state, productionId);
    this.authorize(state, userId, organizationId, 'production.view');
    return state.cinemaExecutions
      .filter((item) => item.productionId === productionId)
      .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
      .map((item) => this.executionViewFromState(state, item.id));
  }

  async getCinemaExecution(executionId, userId) {
    const state = await this.store.read();
    const execution = state.cinemaExecutions.find((item) => item.id === executionId);
    if (!execution) throw notFound('Cinema execution');
    const organizationId = this.organizationForProduction(state, execution.productionId);
    this.authorize(state, userId, organizationId, 'production.view');
    return this.executionViewFromState(state, executionId);
  }

  async recordExecutionQuotes(executionId, input, userId) {
    return this.store.transaction((state) => {
      const execution = state.cinemaExecutions.find((item) => item.id === executionId);
      if (!execution) throw notFound('Cinema execution');
      const organizationId = this.organizationForProduction(state, execution.productionId);
      this.authorize(state, userId, organizationId, 'job.manage');
      if (!['quoting', 'needs-approval'].includes(execution.status)) {
        const error = new Error(`Cannot record quotes while execution is ${execution.status}`);
        error.statusCode = 409;
        throw error;
      }
      const quotes = Array.isArray(input.quotes) ? input.quotes : [];
      if (quotes.length === 0) {
        const error = new Error('quotes are required');
        error.statusCode = 422;
        throw error;
      }
      const timestamp = now();
      for (const quote of quotes) {
        const task = state.executionTasks.find((item) => item.id === quote.taskId && item.executionId === executionId && item.type.startsWith('generate-'));
        if (!task || !['awaiting-quote', 'quoted'].includes(task.status)) throw notFound('Execution task');
        const credits = creditAmount(quote.credits);
        if (quote.live !== true || credits == null) {
          const error = new Error('Each quote must be a non-negative live estimate_video_cost result');
          error.statusCode = 422;
          throw error;
        }
        task.quote = {
          live: true,
          credits,
          provider: String(quote.provider ?? 'higgsfield-mcp'),
          quotedAt: timestamp,
          requestHash: quote.requestHash ? String(quote.requestHash) : null,
          adjustments: quote.adjustments && typeof quote.adjustments === 'object' ? structuredClone(quote.adjustments) : null,
        };
        task.status = 'quoted';
        task.updatedAt = timestamp;
      }
      const view = this.executionViewFromState(state, executionId);
      execution.quotedCredits = view.quotedCredits;
      if (view.quoteProgress.completed === view.quoteProgress.total) {
        const overLimit = view.quotedCredits > execution.creditLimit;
        execution.reuseChanged = view.reusedCount < (execution.expectedReuseCount ?? 0);
        execution.status = overLimit || execution.reuseChanged ? 'needs-approval' : 'queued';
        const message = execution.reuseChanged ? '再利用できるカットが減ったため、再生成の確認が必要です'
          : overLimit ? 'Credit limit exceeded; explicit approval required' : 'All live quotes accepted';
        execution.events.push({ status: execution.status, at: timestamp, message });
        if (execution.status === 'queued') {
          for (const task of state.executionTasks.filter((item) => item.executionId === executionId && item.type.startsWith('generate-') && item.status === 'quoted')) task.status = 'queued';
        }
      }
      execution.updatedAt = timestamp;
      return this.executionViewFromState(state, executionId);
    });
  }

  async authorizeCinemaExecution(executionId, input, userId) {
    return this.store.transaction((state) => {
      const execution = state.cinemaExecutions.find((item) => item.id === executionId);
      if (!execution) throw notFound('Cinema execution');
      const organizationId = this.organizationForProduction(state, execution.productionId);
      this.authorize(state, userId, organizationId, 'production.manage');
      if (execution.status !== 'needs-approval' || input.confirm !== true) {
        const error = new Error('Explicit overage confirmation is required');
        error.statusCode = 409;
        throw error;
      }
      const timestamp = now();
      execution.status = 'queued';
      execution.overageApprovedBy = userId;
      execution.overageApprovedAt = timestamp;
      execution.updatedAt = timestamp;
      execution.events.push({ status: 'queued', at: timestamp, message: `Credit overage approved by ${userId}` });
      for (const task of state.executionTasks.filter((item) => item.executionId === executionId && item.type.startsWith('generate-') && item.status === 'quoted')) task.status = 'queued';
      return this.executionViewFromState(state, executionId);
    });
  }

  async claimExecutionTask(input, userId) {
    return this.store.transaction((state) => {
      const productionId = String(input.productionId ?? '').trim();
      if (productionId) {
        const organizationId = this.organizationForProduction(state, productionId);
        this.authorize(state, userId, organizationId, 'job.manage');
      }
      const allowedTypes = input.type ? new Set([String(input.type)]) : null;
      const task = state.executionTasks
        .filter((item) => (!productionId || item.productionId === productionId) && item.status === 'queued' && (!allowedTypes || allowedTypes.has(item.type)))
        .filter((item) => !input.executionId || item.executionId === input.executionId)
        .filter((item) => {
          try {
            const organizationId = this.organizationForProduction(state, item.productionId);
            this.authorize(state, userId, organizationId, 'job.manage');
            return true;
          } catch {
            return false;
          }
        })
        .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || byOrder(a, b))[0];
      if (!task) return null;
      const execution = state.cinemaExecutions.find((item) => item.id === task.executionId);
      const timestamp = now();
      task.status = 'running';
      task.attempts += 1;
      task.startedAt = timestamp;
      task.workerId = String(input.workerId ?? userId);
      task.updatedAt = timestamp;
      execution.status = task.type === 'render-final' ? 'rendering' : 'generating';
      execution.updatedAt = timestamp;
      execution.events.push({ status: execution.status, at: timestamp, message: `${task.type} claimed by ${task.workerId}` });
      return { execution: this.executionViewFromState(state, execution.id), task: structuredClone(task) };
    });
  }

  async checkpointExecutionTask(taskId, input, userId) {
    return this.store.transaction((state) => {
      const task = state.executionTasks.find((item) => item.id === taskId);
      if (!task) throw notFound('Execution task');
      const execution = state.cinemaExecutions.find((item) => item.id === task.executionId);
      const organizationId = this.organizationForProduction(state, execution.productionId);
      this.authorize(state, userId, organizationId, 'job.manage');
      if (task.status !== 'running' || !task.type.startsWith('generate-')) {
        const error = new Error('Only a running generation task can be checkpointed');
        error.statusCode = 409;
        throw error;
      }
      const jobId = String(input.jobId ?? '').trim();
      if (!jobId) {
        const error = new Error('checkpoint jobId is required');
        error.statusCode = 422;
        throw error;
      }
      if (task.quote?.requestHash && String(input.requestHash ?? '') !== task.quote.requestHash) {
        const error = new Error('Generation request does not match the live quote');
        error.statusCode = 409;
        throw error;
      }
      const timestamp = now();
      task.checkpoint = {
        jobId,
        provider: String(input.provider ?? 'higgsfield-mcp'),
        requestHash: input.requestHash ? String(input.requestHash) : null,
        adjustments: input.adjustments && typeof input.adjustments === 'object' ? structuredClone(input.adjustments) : null,
        submittedAt: task.checkpoint?.submittedAt ?? timestamp,
        updatedAt: timestamp,
      };
      task.updatedAt = timestamp;
      return structuredClone(task);
    });
  }

  async releaseExecutionTask(taskId, message, userId) {
    return this.store.transaction((state) => {
      const task = state.executionTasks.find((item) => item.id === taskId);
      if (!task) throw notFound('Execution task');
      const execution = state.cinemaExecutions.find((item) => item.id === task.executionId);
      const organizationId = this.organizationForProduction(state, execution.productionId);
      this.authorize(state, userId, organizationId, 'job.manage');
      if (task.status !== 'running' || !task.checkpoint?.jobId) {
        const error = new Error('Only a checkpointed running task can be released');
        error.statusCode = 409;
        throw error;
      }
      const timestamp = now();
      task.status = 'queued';
      task.error = String(message || 'Remote job is still resumable');
      task.updatedAt = timestamp;
      execution.status = 'queued';
      execution.updatedAt = timestamp;
      execution.events.push({ status: 'queued', at: timestamp, message: `Remote job ${task.checkpoint.jobId} will resume without resubmission` });
      return this.executionViewFromState(state, execution.id);
    });
  }

  queueFinalRenderIfReady(state, execution, timestamp) {
    const generationTasks = state.executionTasks.filter((item) => item.executionId === execution.id && item.type.startsWith('generate-'));
    if (generationTasks.every((item) => item.status === 'succeeded')) {
      const production = state.productions.find((item) => item.id === execution.productionId);
      const renderTask = entity(makeId('execution_task'), {
        executionId: execution.id,
        productionId: execution.productionId,
        type: 'render-final',
        order: generationTasks.length,
        status: 'queued',
        estimatedCredits: 0,
        quote: { live: true, credits: 0, provider: 'local-ffmpeg', quotedAt: timestamp },
        payload: {
          projectSlug: production.legacyProjectSlug,
          resolution: execution.planSnapshot.resolutionId ?? execution.planSnapshot.resolution,
          targetDuration: execution.planSnapshot.targetDuration,
          masterAudioPath: execution.planSnapshot.musicVideo ? execution.planSnapshot.masterAudioPath : null,
          sources: generationTasks.sort(byOrder).map((item) => ({ taskId: item.id, duration: item.payload.duration, ...item.result })),
          outputPath: production.legacyProjectSlug ? `projects/${production.legacyProjectSlug}/out/${production.legacyProjectSlug}_cinema.mp4` : null,
        },
        result: null,
        error: null,
        attempts: 0,
      });
      state.executionTasks.push(renderTask);
      execution.status = 'rendering';
      execution.events.push({ status: 'rendering', at: timestamp, message: 'All generation tasks completed; render queued' });
    }
    return generationTasks;
  }

  // Worker-only transition: retain the original job evidence without billing it again.
  async reuseExecutionTasks(executionId, matches, userId) {
    return this.store.transaction((state) => {
      const execution = state.cinemaExecutions.find((item) => item.id === executionId);
      if (!execution) throw notFound('Cinema execution');
      this.authorize(state, userId, this.organizationForProduction(state, execution.productionId), 'job.manage');
      if (execution.status !== 'quoting') throw new Error('Only a quoting execution can inherit shots');
      const timestamp = now();
      for (const { taskId, sourceId, requestHash } of matches) {
        const task = state.executionTasks.find((item) => item.id === taskId && item.executionId === executionId);
        const source = state.executionTasks.find((item) => item.id === sourceId && item.productionId === execution.productionId);
        if (task?.status !== 'awaiting-quote' || source?.status !== 'succeeded' || source.order !== task.order ||
            source.executionId === executionId || !source.quote?.live || source.checkpoint?.requestHash !== requestHash ||
            source.type !== task.type || !requestHash || source.quote?.requestHash !== requestHash || !source.result?.ledgerRecorded) {
          throw new Error('完成済みカットと今回の生成条件が一致しません');
        }
        task.status = 'succeeded';
        task.result = { ...source.result, credits: 0, reusedFromTaskId: source.id };
        task.finishedAt = task.updatedAt = timestamp;
      }
      execution.events.push({ status: 'quoting', at: timestamp, message: `完成済みの${matches.length}カットを再利用` });
      execution.updatedAt = timestamp;
      this.queueFinalRenderIfReady(state, execution, timestamp);
      return this.executionViewFromState(state, executionId);
    });
  }

  async completeExecutionTask(taskId, input, userId) {
    return this.store.transaction(async (state) => {
      const task = state.executionTasks.find((item) => item.id === taskId);
      if (!task) throw notFound('Execution task');
      const execution = state.cinemaExecutions.find((item) => item.id === task.executionId);
      const organizationId = this.organizationForProduction(state, execution.productionId);
      this.authorize(state, userId, organizationId, 'job.manage');
      if (task.status !== 'running' || !['succeeded', 'failed'].includes(input.status)) {
        const error = new Error('A running task can only complete as succeeded or failed');
        error.statusCode = 409;
        throw error;
      }
      const generationTask = task.type.startsWith('generate-');
      const evidence = input.result && typeof input.result === 'object' ? input.result : null;
      if (generationTask && (evidence?.ledgerRecorded !== true || !String(evidence?.jobId ?? '').trim())) {
        const error = new Error('Generation completion requires jobId and ledgerRecorded=true');
        error.statusCode = 422;
        throw error;
      }
      if (generationTask && input.status === 'succeeded' && !String(evidence?.localPath ?? '').trim()) {
        const error = new Error('Successful generation requires a verified localPath for Phase 6 rendering');
        error.statusCode = 422;
        throw error;
      }
      if (generationTask && input.status === 'succeeded') await this.verifyGeneratedFile(evidence.localPath);
      const timestamp = now();
      task.status = input.status;
      task.result = evidence;
      task.error = input.status === 'failed' ? String(input.error ?? 'Task failed') : null;
      task.finishedAt = timestamp;
      task.updatedAt = timestamp;
      if (task.status === 'failed') {
        execution.status = 'failed';
        execution.updatedAt = timestamp;
        execution.events.push({ status: 'failed', at: timestamp, message: task.error });
        for (const pending of state.executionTasks.filter((item) => item.executionId === execution.id && ['awaiting-quote', 'quoted', 'queued'].includes(item.status))) pending.status = 'cancelled';
        return this.executionViewFromState(state, execution.id);
      }
      if (task.type === 'render-final') {
        execution.status = 'succeeded';
        execution.actualCredits = summarizeExecution(execution, state.executionTasks.filter((item) => item.executionId === execution.id)).actualCredits;
        execution.updatedAt = timestamp;
        execution.finishedAt = timestamp;
        execution.events.push({ status: 'succeeded', at: timestamp, message: 'Final render completed' });
        return this.executionViewFromState(state, execution.id);
      }
      const generationTasks = this.queueFinalRenderIfReady(state, execution, timestamp);
      execution.actualCredits = summarizeExecution(execution, generationTasks).actualCredits;
      execution.updatedAt = timestamp;
      return this.executionViewFromState(state, execution.id);
    });
  }

  async cancelCinemaExecution(executionId, userId) {
    return this.store.transaction((state) => {
      const execution = state.cinemaExecutions.find((item) => item.id === executionId);
      if (!execution) throw notFound('Cinema execution');
      const organizationId = this.organizationForProduction(state, execution.productionId);
      this.authorize(state, userId, organizationId, 'job.manage');
      if (!EXECUTION_ACTIVE_STATUSES.includes(execution.status)) return this.executionViewFromState(state, executionId);
      const timestamp = now();
      execution.status = 'cancelled';
      execution.updatedAt = timestamp;
      execution.finishedAt = timestamp;
      execution.events.push({ status: 'cancelled', at: timestamp, message: `Cancelled by ${userId}` });
      for (const task of state.executionTasks.filter((item) => item.executionId === executionId && item.status !== 'succeeded')) task.status = 'cancelled';
      return this.executionViewFromState(state, executionId);
    });
  }

  async failCinemaExecution(executionId, message, userId, creditCheck = null) {
    return this.store.transaction((state) => {
      const execution = state.cinemaExecutions.find((item) => item.id === executionId);
      if (!execution) throw notFound('Cinema execution');
      const organizationId = this.organizationForProduction(state, execution.productionId);
      this.authorize(state, userId, organizationId, 'job.manage');
      if (!EXECUTION_ACTIVE_STATUSES.includes(execution.status)) return this.executionViewFromState(state, executionId);
      const timestamp = now();
      const errorMessage = String(message || 'Generation worker stopped before completing the execution');
      execution.status = creditCheck ? 'needs-credits' : 'failed';
      if (creditCheck) execution.creditCheck = { ...creditCheck, checkedAt: timestamp };
      execution.updatedAt = timestamp;
      execution.finishedAt = timestamp;
      execution.events.push({ status: execution.status, at: timestamp, message: errorMessage });
      for (const task of state.executionTasks.filter((item) => item.executionId === executionId && item.status !== 'succeeded')) {
        task.status = task.status === 'running' ? 'failed' : 'cancelled';
        if (!creditCheck) task.error = errorMessage;
        task.updatedAt = timestamp;
      }
      return this.executionViewFromState(state, executionId);
    });
  }

  async createGraphNode(collection, parentId, input, userId) {
    const definitions = {
      sequences: { parentCollection: 'productions', parentField: 'productionId', prefix: 'sequence' },
      scenes: { parentCollection: 'sequences', parentField: 'sequenceId', prefix: 'scene' },
      shots: { parentCollection: 'scenes', parentField: 'sceneId', prefix: 'shot' },
      takes: { parentCollection: 'shots', parentField: 'shotId', prefix: 'take' },
    };
    const definition = definitions[collection];
    if (!definition) throw new Error(`Unsupported graph collection: ${collection}`);
    return this.store.transaction((state) => {
      let productionId;
      if (definition.parentCollection === 'productions') {
        if (!state.productions.some((item) => item.id === parentId)) throw notFound('Production');
        productionId = parentId;
      } else {
        productionId = this.productionForNode(state, definition.parentCollection, parentId);
      }
      const organizationId = this.organizationForProduction(state, productionId);
      this.authorize(state, userId, organizationId, 'graph.write');
      const siblings = state[collection].filter((item) => item[definition.parentField] === parentId);
      const node = entity(makeId(definition.prefix), {
        [definition.parentField]: parentId,
        name: String(input.name ?? `${definition.prefix} ${siblings.length + 1}`),
        order: Number.isFinite(input.order) ? Number(input.order) : siblings.length,
        duration: Number.isFinite(input.duration) ? Number(input.duration) : null,
        status: String(input.status ?? 'planned'),
        metadata: input.metadata && typeof input.metadata === 'object' ? input.metadata : {},
      });
      state[collection].push(node);
      return node;
    });
  }

  async productionGraph(productionId, userId) {
    const state = await this.store.read();
    const production = state.productions.find((item) => item.id === productionId);
    if (!production) throw notFound('Production');
    const organizationId = this.organizationForProduction(state, productionId);
    this.authorize(state, userId, organizationId, 'production.view');
    const sequences = state.sequences.filter((item) => item.productionId === productionId).sort(byOrder).map((sequence) => ({
      ...sequence,
      scenes: state.scenes.filter((item) => item.sequenceId === sequence.id).sort(byOrder).map((scene) => ({
        ...scene,
        shots: state.shots.filter((item) => item.sceneId === scene.id).sort(byOrder).map((shot) => ({
          ...shot,
          takes: state.takes.filter((item) => item.shotId === shot.id).sort(byOrder),
        })),
      })),
    }));
    return {
      organization: state.organizations.find((item) => item.id === organizationId),
      workspace: state.workspaces.find((item) => item.id === production.workspaceId),
      production,
      sequences,
      assets: state.assets.filter((item) => item.productionId === productionId),
      approvals: state.approvals.filter((item) => item.productionId === productionId),
      jobs: state.jobs.filter((item) => item.productionId === productionId),
    };
  }

  async createAssetUpload(productionId, input, userId) {
    const state = await this.store.read();
    const organizationId = this.organizationForProduction(state, productionId);
    this.authorize(state, userId, organizationId, 'asset.write');
    const production = state.productions.find((item) => item.id === productionId);
    const uploadInput = input && typeof input === 'object' ? input : {};
    const originalName = path.basename(String(uploadInput.fileName ?? '').trim()).slice(0, 255);
    const contentType = String(uploadInput.contentType ?? 'application/octet-stream').trim().toLowerCase();
    const declaredSize = Number(uploadInput.size);
    if (!originalName || !/^[a-z0-9][a-z0-9.+-]*\/[a-z0-9][a-z0-9.+-]*$/i.test(contentType)) {
      const error = new Error('fileName and a valid contentType are required');
      error.statusCode = 422;
      throw error;
    }
    if (!Number.isSafeInteger(declaredSize) || declaredSize <= 0 || declaredSize > 2 * 1024 * 1024 * 1024) {
      const error = new Error('size must be an integer between 1 byte and 2 GiB');
      error.statusCode = 422;
      throw error;
    }
    const assetId = makeId('asset');
    const safeName = originalName.normalize('NFKC').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '').slice(-180) || 'upload.bin';
    const storageKey = `organizations/${organizationId}/workspaces/${production.workspaceId}/productions/${productionId}/${assetId}-${safeName}`;
    const upload = await this.objectStorage.presignUpload(storageKey, {
      contentType,
      expiresIn: Number(uploadInput.expiresIn ?? 900),
    });
    const asset = await this.store.transaction((next) => {
      this.authorize(next, userId, organizationId, 'asset.write');
      const created = entity(assetId, {
        productionId,
        kind: String(uploadInput.kind ?? 'upload'),
        name: originalName,
        storageProvider: this.objectStorage.provider,
        storageKey,
        mime: contentType,
        size: declaredSize,
        status: 'uploading',
        metadata: uploadInput.metadata && typeof uploadInput.metadata === 'object' ? uploadInput.metadata : {},
        createdBy: userId,
      });
      next.assets.push(created);
      return created;
    });
    return { asset, upload };
  }

  async completeAssetUpload(assetId, userId) {
    const state = await this.store.read();
    const asset = state.assets.find((item) => item.id === assetId);
    if (!asset) throw notFound('Asset');
    const organizationId = this.organizationForProduction(state, asset.productionId);
    this.authorize(state, userId, organizationId, 'asset.write');
    if (asset.storageProvider !== this.objectStorage?.provider) {
      const error = new Error('Asset storage provider is not active');
      error.statusCode = 409;
      throw error;
    }
    const evidence = await this.objectStorage.verifyObject(asset.storageKey, { expectedSize: asset.size });
    return this.store.transaction((next) => {
      this.authorize(next, userId, organizationId, 'asset.write');
      const current = next.assets.find((item) => item.id === assetId);
      if (!current) throw notFound('Asset');
      current.status = 'ready';
      current.size = evidence.size;
      current.metadata = { ...(current.metadata ?? {}), etag: evidence.etag, verifiedAt: now() };
      current.updatedAt = now();
      return structuredClone(current);
    });
  }

  async assetDownload(assetId, userId) {
    const state = await this.store.read();
    const asset = state.assets.find((item) => item.id === assetId);
    if (!asset) throw notFound('Asset');
    const organizationId = this.organizationForProduction(state, asset.productionId);
    this.authorize(state, userId, organizationId, 'production.view');
    if (asset.status !== 'ready' || asset.storageProvider !== this.objectStorage?.provider) {
      const error = new Error('Asset is not available from the active object storage provider');
      error.statusCode = 409;
      throw error;
    }
    return { asset, download: await this.objectStorage.presignDownload(asset.storageKey, { expiresIn: 300 }) };
  }

  async createJob(input, userId = null) {
    return this.store.transaction((state) => {
      const productionId = String(input.productionId ?? '');
      if (productionId) {
        const organizationId = this.organizationForProduction(state, productionId);
        if (userId) this.authorize(state, userId, organizationId, 'job.create');
      } else if (userId) {
        const error = new Error('productionId is required');
        error.statusCode = 422;
        throw error;
      }
      const timestamp = now();
      const job = entity(makeId('job'), {
        productionId: productionId || null,
        type: String(input.type ?? 'pipeline'),
        target: input.target ? String(input.target) : null,
        status: String(input.status ?? 'queued'),
        progress: Number.isFinite(input.progress) ? Number(input.progress) : 0,
        payload: input.payload && typeof input.payload === 'object' ? input.payload : {},
        result: null,
        error: null,
        attempts: 0,
        events: [{ status: String(input.status ?? 'queued'), at: timestamp }],
      });
      state.jobs.push(job);
      return job;
    });
  }

  async updateJob(jobId, patch, userId = null) {
    return this.store.transaction((state) => {
      const job = state.jobs.find((item) => item.id === jobId);
      if (!job) throw notFound('Job');
      if (userId && job.productionId) {
        const organizationId = this.organizationForProduction(state, job.productionId);
        this.authorize(state, userId, organizationId, 'job.manage');
      }
      const status = patch.status ? String(patch.status) : job.status;
      const allowed = ['queued', 'running', 'needs-approval', 'succeeded', 'failed', 'cancelled', 'interrupted'];
      if (!allowed.includes(status)) {
        const error = new Error(`Invalid job status: ${status}`);
        error.statusCode = 422;
        throw error;
      }
      const changed = status !== job.status;
      Object.assign(job, {
        status,
        progress: Number.isFinite(patch.progress) ? Number(patch.progress) : job.progress,
        result: patch.result ?? job.result,
        error: patch.error ?? job.error,
        updatedAt: now(),
      });
      if (patch.startedAt) job.startedAt = patch.startedAt;
      if (patch.finishedAt) job.finishedAt = patch.finishedAt;
      if (Number.isFinite(patch.attempts)) job.attempts = Number(patch.attempts);
      if (changed) job.events.push({ status, at: job.updatedAt, message: patch.message ? String(patch.message) : undefined });
      return structuredClone(job);
    });
  }

  async listJobs({ productionId = null, status = null } = {}, userId) {
    const state = await this.store.read();
    let jobs = state.jobs;
    if (productionId) {
      const organizationId = this.organizationForProduction(state, productionId);
      this.authorize(state, userId, organizationId, 'production.view');
      jobs = jobs.filter((item) => item.productionId === productionId);
    } else {
      const allowedOrganizations = new Set(state.memberships.filter((item) => item.userId === userId).map((item) => item.organizationId));
      const allowedWorkspaces = new Set(state.workspaces.filter((item) => allowedOrganizations.has(item.organizationId)).map((item) => item.id));
      const allowedProductions = new Set(state.productions.filter((item) => allowedWorkspaces.has(item.workspaceId)).map((item) => item.id));
      jobs = jobs.filter((item) => !item.productionId || allowedProductions.has(item.productionId));
    }
    if (status) jobs = jobs.filter((item) => item.status === status);
    return jobs.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }

  async recoverInterruptedJobs() {
    return this.store.transaction((state) => {
      const timestamp = now();
      let recovered = 0;
      for (const job of state.jobs) {
        if (!['queued', 'running'].includes(job.status)) continue;
        job.status = 'interrupted';
        job.error = 'Studio process restarted before the job completed';
        job.finishedAt = timestamp;
        job.updatedAt = timestamp;
        job.events.push({ status: 'interrupted', at: timestamp, message: job.error });
        recovered += 1;
      }
      return recovered;
    });
  }

  async recoverInterruptedExecutionTasks() {
    return this.store.transaction((state) => {
      const timestamp = now();
      let recovered = 0;
      for (const task of state.executionTasks) {
        if (task.status !== 'running') continue;
        task.status = 'queued';
        task.error = 'Worker lease was lost when Studio restarted; task re-queued';
        task.updatedAt = timestamp;
        const execution = state.cinemaExecutions.find((item) => item.id === task.executionId);
        if (execution && EXECUTION_ACTIVE_STATUSES.includes(execution.status)) {
          execution.status = task.type === 'render-final' ? 'rendering' : 'queued';
          execution.updatedAt = timestamp;
          execution.events.push({ status: execution.status, at: timestamp, message: task.error });
        }
        recovered += 1;
      }
      return recovered;
    });
  }
}

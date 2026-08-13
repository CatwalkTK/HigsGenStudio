const countBy = (items, key, value) => items.filter((item) => item[key] === value).length;

export const analyticsRows = (state) => {
  const workspaceOrganizations = new Map(state.workspaces.map((item) => [item.id, item.organizationId]));
  return {
    organizations: state.organizations.map((item) => ({
      id: item.id, name: item.name, slug: item.slug, plan: item.plan, createdAt: item.createdAt, updatedAt: item.updatedAt,
    })),
    workspaces: state.workspaces.map((item) => ({
      id: item.id, organizationId: item.organizationId, name: item.name, slug: item.slug, createdAt: item.createdAt, updatedAt: item.updatedAt,
    })),
    productions: state.productions.map((item) => {
      const sequenceIds = new Set(state.sequences.filter((entry) => entry.productionId === item.id).map((entry) => entry.id));
      const sceneIds = new Set(state.scenes.filter((entry) => sequenceIds.has(entry.sequenceId)).map((entry) => entry.id));
      return {
        id: item.id,
        workspaceId: item.workspaceId,
        organizationId: workspaceOrganizations.get(item.workspaceId) ?? null,
        title: item.title,
        status: item.status,
        targetDuration: item.targetDuration,
        sequenceCount: sequenceIds.size,
        sceneCount: sceneIds.size,
        shotCount: state.shots.filter((entry) => sceneIds.has(entry.sceneId)).length,
        assetCount: countBy(state.assets, 'productionId', item.id),
        jobCount: countBy(state.jobs, 'productionId', item.id),
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
      };
    }),
    assets: state.assets.map((item) => ({
      id: item.id,
      productionId: item.productionId,
      organizationId: workspaceOrganizations.get(state.productions.find((entry) => entry.id === item.productionId)?.workspaceId) ?? null,
      kind: item.kind,
      storageProvider: item.storageProvider,
      size: item.size,
      status: item.status ?? 'ready',
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    })),
    jobs: state.jobs.map((item) => ({
      id: item.id,
      productionId: item.productionId,
      organizationId: workspaceOrganizations.get(state.productions.find((entry) => entry.id === item.productionId)?.workspaceId) ?? null,
      type: item.type,
      status: item.status,
      progress: item.progress,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    })),
    executions: state.cinemaExecutions.map((item) => ({
      id: item.id,
      productionId: item.productionId,
      organizationId: workspaceOrganizations.get(state.productions.find((entry) => entry.id === item.productionId)?.workspaceId) ?? null,
      status: item.status,
      creditLimit: item.creditLimit,
      quotedCredits: item.quotedCredits,
      actualCredits: item.actualCredits,
      createdAt: item.createdAt,
      updatedAt: item.updatedAt,
    })),
  };
};

const groupedCounts = (items, property) => Object.fromEntries(
  [...items.reduce((counts, item) => counts.set(String(item[property] ?? 'unknown'), (counts.get(String(item[property] ?? 'unknown')) ?? 0) + 1), new Map())]
    .sort(([left], [right]) => left.localeCompare(right)),
);

export const analyticsSummary = (state, organizationId) => {
  const rows = analyticsRows(state);
  const productions = rows.productions.filter((item) => item.organizationId === organizationId);
  const productionIds = new Set(productions.map((item) => item.id));
  const assets = rows.assets.filter((item) => productionIds.has(item.productionId));
  const jobs = rows.jobs.filter((item) => productionIds.has(item.productionId));
  const executions = rows.executions.filter((item) => productionIds.has(item.productionId));
  return {
    organizationId,
    generatedAt: new Date().toISOString(),
    totals: {
      productions: productions.length,
      sequences: productions.reduce((sum, item) => sum + item.sequenceCount, 0),
      scenes: productions.reduce((sum, item) => sum + item.sceneCount, 0),
      shots: productions.reduce((sum, item) => sum + item.shotCount, 0),
      assets: assets.length,
      assetBytes: assets.reduce((sum, item) => sum + (Number(item.size) || 0), 0),
      jobs: jobs.length,
      executions: executions.length,
      quotedCredits: executions.reduce((sum, item) => sum + (Number(item.quotedCredits) || 0), 0),
      actualCredits: executions.reduce((sum, item) => sum + (Number(item.actualCredits) || 0), 0),
    },
    productionsByStatus: groupedCounts(productions, 'status'),
    jobsByStatus: groupedCounts(jobs, 'status'),
    assetsByKind: groupedCounts(assets, 'kind'),
  };
};

export const ANALYTICS_SCHEMA_SQL = `
  CREATE TABLE IF NOT EXISTS higsgen_analytics_organizations (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT, plan TEXT, created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
  );
  CREATE TABLE IF NOT EXISTS higsgen_analytics_workspaces (
    id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, name TEXT NOT NULL, slug TEXT, created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
  );
  CREATE INDEX IF NOT EXISTS higsgen_analytics_workspaces_organization_idx ON higsgen_analytics_workspaces (organization_id);
  CREATE TABLE IF NOT EXISTS higsgen_analytics_productions (
    id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, organization_id TEXT NOT NULL, title TEXT NOT NULL, status TEXT,
    target_duration DOUBLE PRECISION, sequence_count INTEGER NOT NULL, scene_count INTEGER NOT NULL, shot_count INTEGER NOT NULL,
    asset_count INTEGER NOT NULL, job_count INTEGER NOT NULL, created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
  );
  CREATE INDEX IF NOT EXISTS higsgen_analytics_productions_organization_idx ON higsgen_analytics_productions (organization_id, status);
  CREATE TABLE IF NOT EXISTS higsgen_analytics_assets (
    id TEXT PRIMARY KEY, production_id TEXT, organization_id TEXT, kind TEXT, storage_provider TEXT, size BIGINT, status TEXT,
    created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
  );
  CREATE INDEX IF NOT EXISTS higsgen_analytics_assets_production_idx ON higsgen_analytics_assets (production_id, kind);
  CREATE TABLE IF NOT EXISTS higsgen_analytics_jobs (
    id TEXT PRIMARY KEY, production_id TEXT, organization_id TEXT, type TEXT, status TEXT, progress DOUBLE PRECISION,
    created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
  );
  CREATE INDEX IF NOT EXISTS higsgen_analytics_jobs_production_idx ON higsgen_analytics_jobs (production_id, status);
  CREATE TABLE IF NOT EXISTS higsgen_analytics_executions (
    id TEXT PRIMARY KEY, production_id TEXT, organization_id TEXT, status TEXT, credit_limit DOUBLE PRECISION,
    quoted_credits DOUBLE PRECISION, actual_credits DOUBLE PRECISION, created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
  );
  CREATE INDEX IF NOT EXISTS higsgen_analytics_executions_production_idx ON higsgen_analytics_executions (production_id, status);
`;

const projectionDefinitions = {
  organizations: {
    table: 'higsgen_analytics_organizations',
    columns: ['id', 'name', 'slug', 'plan', 'created_at', 'updated_at'],
    values: (item) => [item.id, item.name, item.slug, item.plan, item.createdAt, item.updatedAt],
  },
  workspaces: {
    table: 'higsgen_analytics_workspaces',
    columns: ['id', 'organization_id', 'name', 'slug', 'created_at', 'updated_at'],
    values: (item) => [item.id, item.organizationId, item.name, item.slug, item.createdAt, item.updatedAt],
  },
  productions: {
    table: 'higsgen_analytics_productions',
    columns: ['id', 'workspace_id', 'organization_id', 'title', 'status', 'target_duration', 'sequence_count', 'scene_count', 'shot_count', 'asset_count', 'job_count', 'created_at', 'updated_at'],
    values: (item) => [item.id, item.workspaceId, item.organizationId, item.title, item.status, item.targetDuration, item.sequenceCount, item.sceneCount, item.shotCount, item.assetCount, item.jobCount, item.createdAt, item.updatedAt],
  },
  assets: {
    table: 'higsgen_analytics_assets',
    columns: ['id', 'production_id', 'organization_id', 'kind', 'storage_provider', 'size', 'status', 'created_at', 'updated_at'],
    values: (item) => [item.id, item.productionId, item.organizationId, item.kind, item.storageProvider, item.size, item.status, item.createdAt, item.updatedAt],
  },
  jobs: {
    table: 'higsgen_analytics_jobs',
    columns: ['id', 'production_id', 'organization_id', 'type', 'status', 'progress', 'created_at', 'updated_at'],
    values: (item) => [item.id, item.productionId, item.organizationId, item.type, item.status, item.progress, item.createdAt, item.updatedAt],
  },
  executions: {
    table: 'higsgen_analytics_executions',
    columns: ['id', 'production_id', 'organization_id', 'status', 'credit_limit', 'quoted_credits', 'actual_credits', 'created_at', 'updated_at'],
    values: (item) => [item.id, item.productionId, item.organizationId, item.status, item.creditLimit, item.quotedCredits, item.actualCredits, item.createdAt, item.updatedAt],
  },
};

export const syncAnalyticsProjections = async (client, state) => {
  const rows = analyticsRows(state);
  for (const [key, definition] of Object.entries(projectionDefinitions)) {
    const items = rows[key];
    for (let offset = 0; offset < items.length; offset += 500) {
      const chunk = items.slice(offset, offset + 500);
      const values = chunk.flatMap(definition.values);
      const width = definition.columns.length;
      const placeholders = chunk.map((_, rowIndex) => `(${definition.columns.map((__, columnIndex) => `$${rowIndex * width + columnIndex + 1}`).join(', ')})`).join(', ');
      const updates = definition.columns.filter((column) => column !== 'id').map((column) => `${column} = EXCLUDED.${column}`).join(', ');
      await client.query(
        `INSERT INTO ${definition.table} (${definition.columns.join(', ')}) VALUES ${placeholders} ON CONFLICT (id) DO UPDATE SET ${updates}`,
        values,
      );
    }
    await client.query(`DELETE FROM ${definition.table} WHERE NOT (id = ANY($1::text[]))`, [items.map((item) => item.id)]);
  }
};

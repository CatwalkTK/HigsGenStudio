BEGIN;

CREATE TABLE IF NOT EXISTS higsgen_analytics_organizations (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, slug TEXT, plan TEXT,
  created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS higsgen_analytics_workspaces (
  id TEXT PRIMARY KEY, organization_id TEXT NOT NULL, name TEXT NOT NULL, slug TEXT,
  created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS higsgen_analytics_workspaces_organization_idx
  ON higsgen_analytics_workspaces (organization_id);
CREATE TABLE IF NOT EXISTS higsgen_analytics_productions (
  id TEXT PRIMARY KEY, workspace_id TEXT NOT NULL, organization_id TEXT NOT NULL,
  title TEXT NOT NULL, status TEXT, target_duration DOUBLE PRECISION,
  sequence_count INTEGER NOT NULL, scene_count INTEGER NOT NULL, shot_count INTEGER NOT NULL,
  asset_count INTEGER NOT NULL, job_count INTEGER NOT NULL,
  created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS higsgen_analytics_productions_organization_idx
  ON higsgen_analytics_productions (organization_id, status);
CREATE TABLE IF NOT EXISTS higsgen_analytics_assets (
  id TEXT PRIMARY KEY, production_id TEXT, organization_id TEXT, kind TEXT,
  storage_provider TEXT, size BIGINT, status TEXT, created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS higsgen_analytics_assets_production_idx
  ON higsgen_analytics_assets (production_id, kind);
CREATE TABLE IF NOT EXISTS higsgen_analytics_jobs (
  id TEXT PRIMARY KEY, production_id TEXT, organization_id TEXT, type TEXT,
  status TEXT, progress DOUBLE PRECISION, created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS higsgen_analytics_jobs_production_idx
  ON higsgen_analytics_jobs (production_id, status);
CREATE TABLE IF NOT EXISTS higsgen_analytics_executions (
  id TEXT PRIMARY KEY, production_id TEXT, organization_id TEXT, status TEXT,
  credit_limit DOUBLE PRECISION, quoted_credits DOUBLE PRECISION, actual_credits DOUBLE PRECISION,
  created_at TIMESTAMPTZ, updated_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS higsgen_analytics_executions_production_idx
  ON higsgen_analytics_executions (production_id, status);

COMMIT;

BEGIN;

CREATE TABLE IF NOT EXISTS higsgen_platform_state (
  singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
  version INTEGER NOT NULL,
  revision BIGINT NOT NULL DEFAULT 0,
  document JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS higsgen_platform_state_document_gin
  ON higsgen_platform_state USING GIN (document jsonb_path_ops);

COMMIT;

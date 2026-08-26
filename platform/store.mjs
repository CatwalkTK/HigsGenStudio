import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { ANALYTICS_SCHEMA_SQL, syncAnalyticsProjections } from './analytics.mjs';
import { emptyState, normalizeState, now } from './state.mjs';

export class JsonPlatformStore {
  constructor(file) {
    this.file = file;
    this.backend = 'json';
    this.writeQueue = Promise.resolve();
  }

  async initialize() {
    await mkdir(path.dirname(this.file), { recursive: true });
    try {
      await readFile(this.file, 'utf-8');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      await this.#write(emptyState());
    }
  }

  async read() {
    const raw = await readFile(this.file, 'utf-8');
    return normalizeState(JSON.parse(raw));
  }

  async transaction(mutator) {
    const operation = this.writeQueue.then(async () => {
      const state = await this.read();
      const result = await mutator(state);
      state.revision += 1;
      state.updatedAt = now();
      await this.#write(state);
      return result;
    });
    this.writeQueue = operation.catch(() => {});
    return operation;
  }

  async #write(state) {
    const temporary = `${this.file}.tmp`;
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, 'utf-8');
    await rename(temporary, this.file);
  }

  async close() {}
}

export class PostgresPlatformStore {
  constructor(connectionString) {
    this.connectionString = connectionString;
    this.backend = 'postgres';
    this.pool = null;
  }

  async initialize() {
    let pg;
    try {
      pg = await import('pg');
    } catch {
      throw new Error('DATABASE_URL を使うには `npm install` で optional dependency `pg` を導入してください');
    }
    this.pool = new pg.Pool({ connectionString: this.connectionString });
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS higsgen_platform_state (
        singleton BOOLEAN PRIMARY KEY DEFAULT TRUE CHECK (singleton),
        version INTEGER NOT NULL,
        revision BIGINT NOT NULL DEFAULT 0,
        document JSONB NOT NULL,
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      )
    `);
    await this.pool.query(ANALYTICS_SCHEMA_SQL);
    const initial = emptyState();
    await this.pool.query(
      `INSERT INTO higsgen_platform_state (singleton, version, revision, document)
       VALUES (TRUE, $1, $2, $3::jsonb)
       ON CONFLICT (singleton) DO NOTHING`,
      [initial.version, initial.revision, JSON.stringify(initial)],
    );
  }

  async read() {
    const result = await this.pool.query('SELECT document FROM higsgen_platform_state WHERE singleton = TRUE');
    return normalizeState(result.rows[0]?.document);
  }

  async transaction(mutator) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await client.query('SELECT document FROM higsgen_platform_state WHERE singleton = TRUE FOR UPDATE');
      const state = normalizeState(result.rows[0]?.document);
      const value = await mutator(state);
      state.revision += 1;
      state.updatedAt = now();
      await client.query(
        `UPDATE higsgen_platform_state
         SET version = $1, revision = $2, document = $3::jsonb, updated_at = NOW()
         WHERE singleton = TRUE`,
        [state.version, state.revision, JSON.stringify(state)],
      );
      await syncAnalyticsProjections(client, state);
      await client.query('COMMIT');
      return value;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async close() {
    await this.pool?.end();
  }
}

export const createPlatformStore = ({ root, connectionString = process.env.DATABASE_URL }) =>
  connectionString
    ? new PostgresPlatformStore(connectionString)
    : new JsonPlatformStore(process.env.HIGSGEN_PLATFORM_FILE
      ? path.resolve(process.env.HIGSGEN_PLATFORM_FILE)
      : path.join(root, 'state', 'platform.json'));

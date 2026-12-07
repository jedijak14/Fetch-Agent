import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { Pool } from "pg";

const globalForDb = globalThis as typeof globalThis & {
  __arenaNextJsPostgresqlPool?: Pool;
  __arenaNextJsPostgresqlReady?: Promise<void>;
};

export function hasDatabaseUrl(): boolean {
  return Boolean(process.env.DATABASE_URL?.trim());
}

export function getPool(): Pool {
  const databaseUrl = process.env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("DATABASE_URL is not configured");
  }
  if (!globalForDb.__arenaNextJsPostgresqlPool) {
    globalForDb.__arenaNextJsPostgresqlPool = new Pool({
      connectionString: databaseUrl,
      max: 10,
      idleTimeoutMillis: 30_000,
    });
  }
  return globalForDb.__arenaNextJsPostgresqlPool;
}

export function getDb(): NodePgDatabase {
  return drizzle(getPool());
}

/**
 * Ensures `users`, `sessions`, `chats`, and `jobs` tables (plus any upgraded columns)
 * exist idempotently on fresh or existing PostgreSQL databases.
 */
export async function ensurePgSchema(): Promise<void> {
  if (!hasDatabaseUrl()) return;
  if (!globalForDb.__arenaNextJsPostgresqlReady) {
    globalForDb.__arenaNextJsPostgresqlReady = (async () => {
      const p = getPool();
      await p.query(`
        CREATE TABLE IF NOT EXISTS users (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          email text NOT NULL UNIQUE,
          display_name text NOT NULL,
          password_hash text NOT NULL,
          e2b_api_key_enc text,
          e2b_api_key_hint text,
          gdrive_token_enc text,
          has_gdrive_token boolean NOT NULL DEFAULT false,
          defaults_json text,
          created_at timestamp NOT NULL DEFAULT now(),
          updated_at timestamp NOT NULL DEFAULT now()
        );

        CREATE TABLE IF NOT EXISTS sessions (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          token_hash text NOT NULL UNIQUE,
          expires_at timestamp NOT NULL,
          created_at timestamp NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions (user_id);

        CREATE TABLE IF NOT EXISTS chats (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
          title text NOT NULL,
          preview text,
          active_job_id uuid,
          message_count integer NOT NULL DEFAULT 0,
          messages_json text NOT NULL DEFAULT '[]',
          created_at timestamp NOT NULL DEFAULT now(),
          updated_at timestamp NOT NULL DEFAULT now()
        );
        CREATE INDEX IF NOT EXISTS chats_user_updated_idx ON chats (user_id, updated_at DESC);

        CREATE TABLE IF NOT EXISTS jobs (
          id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
          user_id uuid,
          status text NOT NULL DEFAULT 'queued',
          source_type text NOT NULL,
          source_label text NOT NULL,
          page_url text,
          client text,
          sandbox_id text,
          result_path text,
          result_name text,
          result_size bigint,
          logs text NOT NULL DEFAULT '',
          error text,
          delivered_to text,
          expires_at timestamp,
          endless_mode boolean NOT NULL DEFAULT true,
          window_minutes integer NOT NULL DEFAULT 58,
          cycle_count integer NOT NULL DEFAULT 1,
          cycle_started_at timestamp,
          total_runtime_sec integer NOT NULL DEFAULT 0,
          paused_at timestamp,
          delivery_mode text NOT NULL DEFAULT 'sandbox',
          manifest_json text,
          progress_json text,
          created_at timestamp NOT NULL DEFAULT now(),
          updated_at timestamp NOT NULL DEFAULT now()
        );
      `);
      // Idempotent column upgrades for existing installations
      await p.query(`
        ALTER TABLE jobs ADD COLUMN IF NOT EXISTS user_id uuid;
        ALTER TABLE jobs ADD COLUMN IF NOT EXISTS endless_mode boolean NOT NULL DEFAULT true;
        ALTER TABLE jobs ADD COLUMN IF NOT EXISTS window_minutes integer NOT NULL DEFAULT 58;
        ALTER TABLE jobs ADD COLUMN IF NOT EXISTS cycle_count integer NOT NULL DEFAULT 1;
        ALTER TABLE jobs ADD COLUMN IF NOT EXISTS cycle_started_at timestamp;
        ALTER TABLE jobs ADD COLUMN IF NOT EXISTS total_runtime_sec integer NOT NULL DEFAULT 0;
        ALTER TABLE jobs ADD COLUMN IF NOT EXISTS paused_at timestamp;
        ALTER TABLE jobs ADD COLUMN IF NOT EXISTS delivery_mode text NOT NULL DEFAULT 'sandbox';
        ALTER TABLE jobs ADD COLUMN IF NOT EXISTS manifest_json text;
        ALTER TABLE jobs ADD COLUMN IF NOT EXISTS progress_json text;
        CREATE INDEX IF NOT EXISTS jobs_user_created_idx ON jobs (user_id, created_at DESC);
      `);
    })().catch((err) => {
      globalForDb.__arenaNextJsPostgresqlReady = undefined;
      throw err;
    });
  }
  return globalForDb.__arenaNextJsPostgresqlReady;
}

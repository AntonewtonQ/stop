import "server-only";

import { attachDatabasePool } from "@vercel/functions";
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

const DEFAULT_CONNECTION_TIMEOUT_MS = 30_000;
/**
 * Supavisor caps client connections for the whole project (200 on the
 * current plan) and every warm function instance holds its own pool. Small,
 * quickly released pools keep busy hours under that cap: one game request
 * needs a single connection, so three per instance leave room for overlap
 * (a request waiting on a busy room's lock still holds its slot).
 */
const POOL_MAX_CONNECTIONS = 3;
const POOL_IDLE_TIMEOUT_MS = 5_000;
const MAX_CONNECT_ATTEMPTS = 2;

const globalDatabase = globalThis as typeof globalThis & {
  stopPostgresPool?: Pool;
  stopPostgresSchema?: Promise<void>;
};

function positiveNumber(value: string | undefined, fallback: number) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function normalizePostgresConnectionString(connectionString: string) {
  const url = new URL(connectionString);
  if (
    url.searchParams.get("sslmode") === "require" &&
    !url.searchParams.has("uselibpqcompat")
  ) {
    url.searchParams.set("sslmode", "verify-full");
  }
  return url.toString();
}

/** SSL settings in the URL; `pg` lets them override the `ssl` option. */
const URL_SSL_PARAMS = [
  "sslmode",
  "sslrootcert",
  "sslcert",
  "sslkey",
  "uselibpqcompat",
];

/**
 * Pool connection settings. Providers signed by their own CA (Supabase) need
 * that CA to verify the server: with `DATABASE_CA_CERT` set, the URL's SSL
 * parameters are dropped and the certificate is verified against it, host
 * name included. Without it the URL decides, as before.
 */
export function buildPostgresConnectionConfig(
  connectionString: string,
  caCertificate = process.env.DATABASE_CA_CERT,
) {
  const ca = caCertificate?.replace(/\\n/g, "\n").trim();
  if (!ca) {
    return {
      connectionString: normalizePostgresConnectionString(connectionString),
    };
  }

  const url = new URL(connectionString);
  for (const param of URL_SSL_PARAMS) url.searchParams.delete(param);

  return {
    connectionString: url.toString(),
    ssl: { ca, rejectUnauthorized: true },
  };
}

export function isTransientPostgresError(error: unknown) {
  const candidate = error as { code?: string; message?: string };
  const code = candidate?.code ?? "";
  const message = candidate?.message?.toLowerCase() ?? "";

  return (
    code.startsWith("08") ||
    [
      "57P01",
      "57P02",
      "57P03",
      "EAI_AGAIN",
      "ECONNREFUSED",
      "ECONNRESET",
      "ENETUNREACH",
      "EPIPE",
      "ETIMEDOUT",
    ].includes(code) ||
    message.includes("timeout exceeded when trying to connect") ||
    // Supavisor refuses new clients while the project is at its cap; one
    // later attempt usually finds a slot another instance has released.
    message.includes("max client connections reached") ||
    message.includes("connection terminated") ||
    message.includes("timeout expired")
  );
}

function delay(milliseconds: number) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function withPostgresRetry<T>(
  operation: () => Promise<T>,
  attempts = MAX_CONNECT_ATTEMPTS,
) {
  let lastError: unknown;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await operation();
    } catch (error) {
      lastError = error;
      if (!isTransientPostgresError(error) || attempt === attempts) throw error;
      await delay(500 * attempt);
    }
  }

  throw lastError;
}

export function getPostgresPool() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("DATABASE_URL is required to use PostgreSQL.");
  }
  if (globalDatabase.stopPostgresPool) return globalDatabase.stopPostgresPool;

  const pool = new Pool({
    ...buildPostgresConnectionConfig(connectionString),
    max: POOL_MAX_CONNECTIONS,
    idleTimeoutMillis: POOL_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: positiveNumber(
      process.env.POSTGRES_CONNECTION_TIMEOUT_MS,
      DEFAULT_CONNECTION_TIMEOUT_MS,
    ),
    keepAlive: true,
    keepAliveInitialDelayMillis: 10_000,
    maxLifetimeSeconds: 300,
  });
  pool.on("error", (error) => {
    console.error("Unexpected idle PostgreSQL connection error.", error);
  });
  // Keeps a suspending instance alive just long enough to close its idle
  // connections, so they stop counting against the Supavisor cap.
  attachDatabasePool(pool);
  globalDatabase.stopPostgresPool = pool;
  return pool;
}

export function connectPostgres() {
  return withPostgresRetry<PoolClient>(() => getPostgresPool().connect());
}

export function queryPostgres<T extends QueryResultRow = QueryResultRow>(
  text: string,
  values?: unknown[],
) {
  return withPostgresRetry<QueryResult<T>>(() =>
    getPostgresPool().query<T>(text, values),
  );
}

/**
 * The newest schema objects. When all of them already exist the DDL below is
 * skipped: `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` takes an ACCESS
 * EXCLUSIVE lock even when the column is there, so running it on every cold
 * start deadlocked with live game traffic and kept the database busy.
 */
const SCHEMA_PROBE_SQL = `
  SELECT
    to_regclass('public.votes') IS NOT NULL
    AND to_regclass('public.rooms_public_idx') IS NOT NULL
    AND (
      SELECT count(*) FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'rooms'
        AND column_name IN ('visibility', 'auto_start_at', 'letter_deadline_at')
    ) = 3 AS ready
`;

async function isPostgresSchemaReady() {
  const result = await queryPostgres<{ ready: boolean }>(SCHEMA_PROBE_SQL);
  return result.rows[0]?.ready === true;
}

export function ensurePostgresSchema() {
  if (globalDatabase.stopPostgresSchema) return globalDatabase.stopPostgresSchema;

  globalDatabase.stopPostgresSchema = isPostgresSchemaReady()
    .then((ready) => (ready ? undefined : migratePostgresSchema()))
    .catch((error) => {
      globalDatabase.stopPostgresSchema = undefined;
      throw error;
    });

  return globalDatabase.stopPostgresSchema;
}

function migratePostgresSchema() {
  return queryPostgres(`
    CREATE TABLE IF NOT EXISTS rooms (
      code TEXT PRIMARY KEY,
      host_id TEXT NOT NULL,
      status TEXT NOT NULL,
      categories_json JSONB NOT NULL,
      round_duration INTEGER NOT NULL,
      rounds_to_play INTEGER NOT NULL,
      rounds_customized BOOLEAN NOT NULL DEFAULT FALSE,
      commander_order_json JSONB NOT NULL,
      current_round_number INTEGER,
      updated_at BIGINT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS players (
      id TEXT PRIMARY KEY,
      room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
      session_token TEXT NOT NULL,
      name TEXT NOT NULL,
      initials TEXT NOT NULL,
      color TEXT NOT NULL,
      avatar_id TEXT NOT NULL DEFAULT 'spark',
      is_host BOOLEAN NOT NULL,
      is_online BOOLEAN NOT NULL DEFAULT FALSE,
      last_seen_at BIGINT NOT NULL DEFAULT 0,
      joined_at BIGINT NOT NULL,
      position INTEGER NOT NULL,
      UNIQUE(room_code, position)
    );

    CREATE TABLE IF NOT EXISTS rounds (
      room_code TEXT NOT NULL REFERENCES rooms(code) ON DELETE CASCADE,
      number INTEGER NOT NULL,
      commander_id TEXT NOT NULL,
      letter TEXT NOT NULL,
      started_at BIGINT NOT NULL,
      duration INTEGER NOT NULL,
      stopped_at BIGINT,
      stopped_by TEXT,
      result_json JSONB,
      PRIMARY KEY(room_code, number)
    );

    CREATE TABLE IF NOT EXISTS answers (
      room_code TEXT NOT NULL,
      round_number INTEGER NOT NULL,
      player_id TEXT NOT NULL,
      category TEXT NOT NULL,
      answer TEXT NOT NULL,
      points INTEGER,
      score_status TEXT,
      validation_status TEXT,
      challenge_id TEXT,
      PRIMARY KEY(room_code, round_number, player_id, category),
      FOREIGN KEY(room_code, round_number)
        REFERENCES rounds(room_code, number) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS challenges (
      room_code TEXT NOT NULL,
      round_number INTEGER NOT NULL,
      id TEXT NOT NULL,
      category TEXT NOT NULL,
      answer TEXT NOT NULL,
      normalized_answer TEXT NOT NULL,
      status TEXT NOT NULL,
      player_ids_json JSONB NOT NULL,
      PRIMARY KEY(room_code, round_number, id),
      FOREIGN KEY(room_code, round_number)
        REFERENCES rounds(room_code, number) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS votes (
      room_code TEXT NOT NULL,
      round_number INTEGER NOT NULL,
      challenge_id TEXT NOT NULL,
      player_id TEXT NOT NULL,
      vote TEXT NOT NULL,
      PRIMARY KEY(room_code, round_number, challenge_id, player_id),
      FOREIGN KEY(room_code, round_number, challenge_id)
        REFERENCES challenges(room_code, round_number, id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS players_room_code_idx ON players(room_code);
    CREATE INDEX IF NOT EXISTS players_online_idx
      ON players(room_code, is_online, last_seen_at);
    CREATE INDEX IF NOT EXISTS rooms_cleanup_idx ON rooms(status, updated_at);
    CREATE INDEX IF NOT EXISTS rounds_room_code_idx ON rounds(room_code);
    CREATE INDEX IF NOT EXISTS answers_round_idx
      ON answers(room_code, round_number);
    CREATE INDEX IF NOT EXISTS votes_round_idx
      ON votes(room_code, round_number);

    ALTER TABLE rooms
      ADD COLUMN IF NOT EXISTS visibility TEXT NOT NULL DEFAULT 'private';
    ALTER TABLE rooms ADD COLUMN IF NOT EXISTS auto_start_at BIGINT;
    ALTER TABLE rooms ADD COLUMN IF NOT EXISTS letter_deadline_at BIGINT;
    CREATE INDEX IF NOT EXISTS rooms_public_idx ON rooms(visibility, status);
  `).then(() => undefined);
}

export async function checkPostgresHealth() {
  await ensurePostgresSchema();
  const result = await queryPostgres<{ healthy: number }>("SELECT 1 AS healthy");
  return result.rows[0]?.healthy === 1;
}

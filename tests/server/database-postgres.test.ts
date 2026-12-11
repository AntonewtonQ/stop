import { describe, expect, it } from "vitest";

import {
  buildPostgresConnectionConfig,
  isTransientPostgresError,
  normalizePostgresConnectionString,
} from "@/lib/server/database-postgres";
import { assertProductionDatabaseConfigured } from "@/lib/server/database";

describe("configuração PostgreSQL", () => {
  it("normaliza sslmode=require para verificação completa", () => {
    const connectionString = normalizePostgresConnectionString(
      "postgresql://user:password@example.neon.tech/neondb?sslmode=require",
    );

    expect(new URL(connectionString).searchParams.get("sslmode")).toBe(
      "verify-full",
    );
  });

  it("preserva configuração explícita compatível com libpq", () => {
    const connectionString = normalizePostgresConnectionString(
      "postgresql://user:password@example.neon.tech/neondb?sslmode=require&uselibpqcompat=true",
    );

    expect(new URL(connectionString).searchParams.get("sslmode")).toBe("require");
  });

  it("sem certificado próprio, mantém o SSL definido na URL", () => {
    const config = buildPostgresConnectionConfig(
      "postgresql://user:password@example.neon.tech/neondb?sslmode=require",
      undefined,
    );

    expect(config.ssl).toBeUndefined();
    expect(new URL(config.connectionString).searchParams.get("sslmode")).toBe(
      "verify-full",
    );
  });

  it("com certificado próprio (Supabase), verifica o servidor contra ele", () => {
    const config = buildPostgresConnectionConfig(
      "postgresql://user:password@aws-0-eu-central-1.pooler.supabase.com:6543/postgres?sslmode=require&uselibpqcompat=true",
      "-----BEGIN CERTIFICATE-----\\nABC\\n-----END CERTIFICATE-----",
    );
    const url = new URL(config.connectionString);

    expect(config.ssl).toEqual({
      ca: "-----BEGIN CERTIFICATE-----\nABC\n-----END CERTIFICATE-----",
      rejectUnauthorized: true,
    });
    expect(url.searchParams.has("sslmode")).toBe(false);
    expect(url.searchParams.has("uselibpqcompat")).toBe(false);
    expect(url.port).toBe("6543");
  });

  it("ignora um certificado vazio", () => {
    const config = buildPostgresConnectionConfig(
      "postgresql://user:password@example.neon.tech/neondb?sslmode=require",
      "   ",
    );

    expect(config.ssl).toBeUndefined();
  });

  it("identifica apenas falhas transitórias de ligação para repetição", () => {
    expect(
      isTransientPostgresError(
        new Error("timeout exceeded when trying to connect"),
      ),
    ).toBe(true);
    expect(isTransientPostgresError({ code: "ECONNRESET" })).toBe(true);
    expect(
      isTransientPostgresError({
        code: "XX000",
        message: "(EMAXCONN) max client connections reached, limit: 200",
      }),
    ).toBe(true);
    expect(isTransientPostgresError({ code: "23505" })).toBe(false);
  });

  it("exige uma base persistente quando a aplicação está na Vercel", () => {
    const previousVercel = process.env.VERCEL;
    const previousDatabaseUrl = process.env.DATABASE_URL;
    const previousTursoDatabaseUrl = process.env.TURSO_DATABASE_URL;
    process.env.VERCEL = "1";
    delete process.env.DATABASE_URL;
    delete process.env.TURSO_DATABASE_URL;

    expect(() => assertProductionDatabaseConfigured()).toThrow(
      "TURSO_DATABASE_URL or DATABASE_URL is required on Vercel",
    );

    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    if (previousTursoDatabaseUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = previousTursoDatabaseUrl;
  });

  it("aceita Turso como base persistente na Vercel", () => {
    const previousVercel = process.env.VERCEL;
    const previousDatabaseUrl = process.env.DATABASE_URL;
    const previousTursoDatabaseUrl = process.env.TURSO_DATABASE_URL;
    process.env.VERCEL = "1";
    process.env.TURSO_DATABASE_URL = "libsql://jogastop-example.turso.io";
    delete process.env.DATABASE_URL;

    expect(() => assertProductionDatabaseConfigured()).not.toThrow();

    if (previousVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = previousVercel;
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    if (previousTursoDatabaseUrl === undefined) delete process.env.TURSO_DATABASE_URL;
    else process.env.TURSO_DATABASE_URL = previousTursoDatabaseUrl;
  });
});

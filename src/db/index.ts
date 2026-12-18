import pg from "pg";
import { SCHEMA_SQL } from "./schema.js";

const { Pool } = pg;

export interface QueryResultRow {
  [column: string]: any;
}

export interface DbQueryResult<R extends QueryResultRow = any> {
  rows: R[];
  rowCount: number | null;
}

export interface DbAdapter {
  query<R extends QueryResultRow = any>(
    text: string,
    params?: any[]
  ): Promise<DbQueryResult<R>>;
  exec(sql: string): Promise<void>;
  close(): Promise<void>;
  mode: "postgres" | "pglite";
}

let dbInstance: DbAdapter | null = null;

function shouldUseSsl(connectionString: string): boolean {
  if (process.env.DATABASE_SSL === "false") return false;
  if (process.env.DATABASE_SSL === "true") return true;
  // Railway internal networking (.railway.internal) and localhost do not require SSL;
  // external managed Postgres hosts typically require SSL with rejectUnauthorized: false.
  try {
    const parsed = new URL(connectionString);
    const host = parsed.hostname.toLowerCase();
    if (
      host === "localhost" ||
      host === "127.0.0.1" ||
      host.endsWith(".railway.internal")
    ) {
      return false;
    }
    return (
      parsed.searchParams.get("sslmode") !== "disable" &&
      process.env.NODE_ENV === "production"
    );
  } catch {
    return process.env.NODE_ENV === "production";
  }
}

export async function initDb(customUrl?: string): Promise<DbAdapter> {
  if (dbInstance) return dbInstance;

  const rawUrl = (customUrl ?? process.env.DATABASE_URL ?? "").trim();

  if (!rawUrl) {
    throw new Error(
      "DATABASE_URL tanımlı değil. Lütfen .env dosyasında veya Railway ortam değişkenlerinde PostgreSQL bağlantı adresini (DATABASE_URL) belirtin."
    );
  }

  if (rawUrl.startsWith("pglite://")) {
    const dataDir = rawUrl.slice("pglite://".length) || undefined;
    const mod = await import("@electric-sql/pglite");
    const PGlite = mod.PGlite;
    const pglite = dataDir === "memory" ? new PGlite() : new PGlite(dataDir);
    await pglite.waitReady;

    dbInstance = {
      mode: "pglite",
      async query<R extends QueryResultRow = any>(
        text: string,
        params?: any[]
      ): Promise<DbQueryResult<R>> {
        const normalizedParams = params?.map((p) =>
          Buffer.isBuffer(p) ? new Uint8Array(p) : p
        );
        const res = await pglite.query<R>(text, normalizedParams);
        return {
          rows: res.rows,
          rowCount: res.affectedRows ?? res.rows.length,
        };
      },
      async exec(sql: string) {
        await pglite.exec(sql);
      },
      async close() {
        await pglite.close();
        dbInstance = null;
      },
    };
  } else {
    const useSsl = shouldUseSsl(rawUrl);
    const pool = new Pool({
      connectionString: rawUrl,
      ssl: useSsl ? { rejectUnauthorized: false } : undefined,
      max: Number(process.env.PG_POOL_MAX || 10),
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 15_000,
    });

    dbInstance = {
      mode: "postgres",
      async query<R extends QueryResultRow = any>(
        text: string,
        params?: any[]
      ): Promise<DbQueryResult<R>> {
        const res = await pool.query<R>(text, params);
        return {
          rows: res.rows,
          rowCount: res.rowCount,
        };
      },
      async exec(sql: string) {
        await pool.query(sql);
      },
      async close() {
        await pool.end();
        dbInstance = null;
      },
    };
  }

  await dbInstance.exec(SCHEMA_SQL);
  return dbInstance;
}

export function getDb(): DbAdapter {
  if (!dbInstance) {
    throw new Error("Veritabanı henüz başlatılmadı (initDb çağrılmalı).");
  }
  return dbInstance;
}

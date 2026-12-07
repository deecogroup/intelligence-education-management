// Raw database client. PLATFORM INTERNAL: application code must not import this module;
// use withTenant() from "@/db" so every query runs with tenant context (eslint enforces this).
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { env } from "@/lib/env";
import * as schema from "./schema";

export type Db = PostgresJsDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];

export function createDb(url: string, options: { max?: number } = {}): {
  db: Db;
  close: () => Promise<void>;
} {
  const client = postgres(url, { max: options.max ?? 10, onnotice: () => {} });
  return { db: drizzle(client, { schema }), close: () => client.end({ timeout: 5 }) };
}

const globalForDb = globalThis as unknown as { __iemDb?: Db };

/** Shared pool for the web app, connected as the app role (DATABASE_URL). */
export function getDb(): Db {
  if (!globalForDb.__iemDb) {
    const url = env().DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not set");
    globalForDb.__iemDb = createDb(url).db;
  }
  return globalForDb.__iemDb;
}

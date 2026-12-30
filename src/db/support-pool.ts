// The pool of the support login (iem_support, ADR 0027). PLATFORM INTERNAL: only src/db imports it
// (withTenant() for a platform context, and support.ts). The role may connect 5 times at most
// (scripts/db/bootstrap.sql): 2 per instance lets two instances overlap during a deploy, with one left for
// `pnpm admin:account check-databases`.
import { createDb, type Db } from "./client";
import { env } from "@/lib/env";

export const SUPPORT_STATEMENT_TIMEOUT_MS = 15_000;
const POOL_SIZE = 2;

const globalForDb = globalThis as unknown as { __iemSupportDb?: Db };

export function getSupportDb(): Db {
  if (!globalForDb.__iemSupportDb) {
    const url = env().DATABASE_SUPPORT_URL;
    if (!url) throw new Error("DATABASE_SUPPORT_URL is not set");
    globalForDb.__iemSupportDb = createDb(url, { max: POOL_SIZE }).db;
  }
  return globalForDb.__iemSupportDb;
}

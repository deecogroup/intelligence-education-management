import { readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "../../src/lib/env";

export const MIGRATIONS_DIR = path.resolve(import.meta.dirname, "../../drizzle");
export const MIGRATIONS_SCHEMA = "drizzle";
export const MIGRATIONS_TABLE = "__drizzle_migrations";

export function ownerUrl(): string {
  const url = parseEnv(process.env).DATABASE_OWNER_URL;
  if (!url) {
    throw new Error("DATABASE_OWNER_URL is not set (migration owner role, see .env.example)");
  }
  return url;
}

export type JournalEntry = { idx: number; when: number; tag: string };

export function readJournal(): JournalEntry[] {
  const raw = readFileSync(path.join(MIGRATIONS_DIR, "meta/_journal.json"), "utf8");
  return (JSON.parse(raw) as { entries: JournalEntry[] }).entries;
}

/** The seed value from `--seed=<value>` or the IEM_SEED environment variable. */
export function seedArg(): string | undefined {
  const flag = process.argv.find((a) => a.startsWith("--seed="));
  return flag ? flag.slice("--seed=".length) : process.env.IEM_SEED;
}

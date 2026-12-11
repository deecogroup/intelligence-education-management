import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { parseEnv } from "node:util";

/** Variables from .env.local (if present), overridden by the real environment (CI). */
export function dbTestEnv(): Record<string, string> {
  const file = path.resolve(process.cwd(), ".env.local");
  const fromFile = existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
  const merged: Record<string, string> = {};
  for (const [k, v] of Object.entries({ ...fromFile, ...process.env })) {
    if (typeof v === "string") merged[k] = v;
  }
  return merged;
}

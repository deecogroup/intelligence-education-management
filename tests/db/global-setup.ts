// Applies migrations, syncs the built-in message templates, installs pg-boss (#80) and (re)creates the deterministic seed tenants before the DB suite.
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb } from "../../src/db/client";
import { assertFakeSeedAllowed } from "../../scripts/db/seed-guard.mts";
import { syncMessageTemplateDefaults } from "../../scripts/db/message-templates.mts";
import { installPgBoss } from "../../scripts/db/pgboss.mts";
import { seedTenants } from "../../scripts/db/seed-lib.mts";
import { MIGRATIONS_DIR, MIGRATIONS_SCHEMA, MIGRATIONS_TABLE } from "../../scripts/db/shared.mts";
import { dbTestEnv } from "./load-env";

export default async function setup(): Promise<void> {
  const env = dbTestEnv();
  const url = env.DATABASE_OWNER_URL;
  if (!url || !env.DATABASE_URL) {
    throw new Error("pnpm test:db needs DATABASE_URL and DATABASE_OWNER_URL (see .env.example)");
  }
  // The suite seeds fake users with the public password: local databases only.
  assertFakeSeedAllowed(url, env);
  const { db, close } = createDb(url, { max: 1 });
  try {
    await migrate(db, {
      migrationsFolder: MIGRATIONS_DIR,
      migrationsSchema: MIGRATIONS_SCHEMA,
      migrationsTable: MIGRATIONS_TABLE,
    });
    await syncMessageTemplateDefaults(db);
    await seedTenants(db);
  } finally {
    await close();
  }
  await installPgBoss(url);
}

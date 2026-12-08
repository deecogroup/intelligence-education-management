// Apply pending migrations as the migration owner role, then sync the built-in message
// templates (issue #82; owner role, no tenant context), then install or upgrade the pg-boss
// schema and queues and grant the app role (issue #80, ADR 0011 §7). Usage: pnpm db:migrate
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb } from "../../src/db/client";
import { describeSync, syncMessageTemplateDefaults } from "./message-templates.mts";
import { installPgBoss } from "./pgboss.mts";
import { MIGRATIONS_DIR, MIGRATIONS_SCHEMA, MIGRATIONS_TABLE, ownerUrl } from "./shared.mts";

const { db, close } = createDb(ownerUrl(), { max: 1 });
try {
  await migrate(db, {
    migrationsFolder: MIGRATIONS_DIR,
    migrationsSchema: MIGRATIONS_SCHEMA,
    migrationsTable: MIGRATIONS_TABLE,
  });
  console.log("Migrations applied.");
  // The template sync runs AFTER the migrations have committed, in its own transaction: if it
  // fails (e.g. lock_timeout), the schema is already migrated and nothing of the sync is kept.
  // Fix the cause and re-run `pnpm db:sync-templates` (or `pnpm db:migrate`): both are idempotent.
  console.log(describeSync(await syncMessageTemplateDefaults(db)));
} finally {
  await close();
}
// pg-boss has its own schema and migrations (not drizzle's): the web app and the worker start it
// with its migration off, so this step is the only one that creates or upgrades it.
console.log(await installPgBoss(ownerUrl()));

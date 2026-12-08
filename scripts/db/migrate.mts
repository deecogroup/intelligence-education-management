// Apply pending migrations as the migration owner role, then sync the built-in message
// templates (issue #82; owner role, no tenant context). Usage: pnpm db:migrate
import { migrate } from "drizzle-orm/postgres-js/migrator";
import { createDb } from "../../src/db/client";
import { describeSync, syncMessageTemplateDefaults } from "./message-templates.mts";
import { MIGRATIONS_DIR, MIGRATIONS_SCHEMA, MIGRATIONS_TABLE, ownerUrl } from "./shared.mts";

const { db, close } = createDb(ownerUrl(), { max: 1 });
try {
  await migrate(db, {
    migrationsFolder: MIGRATIONS_DIR,
    migrationsSchema: MIGRATIONS_SCHEMA,
    migrationsTable: MIGRATIONS_TABLE,
  });
  console.log("Migrations applied.");
  console.log(describeSync(await syncMessageTemplateDefaults(db)));
} finally {
  await close();
}

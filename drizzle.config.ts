import { defineConfig } from "drizzle-kit";

// drizzle-kit is used only to GENERATE SQL from src/db/schema.ts. Migrations are applied by
// scripts/db/migrate.ts (pnpm db:migrate) as the migration owner role.
export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema.ts",
  out: "./drizzle",
  dbCredentials: { url: process.env.DATABASE_OWNER_URL ?? "" },
  strict: true,
  verbose: true,
});

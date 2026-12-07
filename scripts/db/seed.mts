// Deterministic seed: two obviously fake tenants, two branches each, one user per role.
// Runs as the migration owner role. Re-running replaces the seed tenants (and only them).
// Usage: pnpm db:seed
import { createDb } from "../../src/db/client";
import { SEED_TENANTS } from "./seed-data.mts";
import { seedTenants } from "./seed-lib.mts";
import { ownerUrl } from "./shared.mts";

const { db, close } = createDb(ownerUrl(), { max: 1 });
try {
  await seedTenants(db);
  for (const t of SEED_TENANTS) console.log(`Seeded ${t.name} (${t.subdomain})`);
} finally {
  await close();
}

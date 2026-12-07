// Deterministic seed: two obviously fake tenants, two branches each, one user per role.
// Runs as the migration owner role. Re-running replaces the seed tenants (and only them).
// Usage: pnpm seed [--seed=<number or text>]   (or SEED=<value> pnpm seed)
import { createDb } from "../../src/db/client";
import { DEFAULT_SEED } from "../../src/lib/fake/import-fixtures";
import { parseSeed } from "../../src/lib/fake/random";
import { buildSeedTenants } from "./seed-data.mts";
import { seedTenants } from "./seed-lib.mts";
import { ownerUrl, seedArg } from "./shared.mts";

const seed = parseSeed(seedArg(), DEFAULT_SEED);
const tenants = buildSeedTenants(seed);
const { db, close } = createDb(ownerUrl(), { max: 1 });
try {
  await seedTenants(db, tenants);
  for (const t of tenants) console.log(`Seeded ${t.name} (${t.subdomain}), seed ${seed}`);
} finally {
  await close();
}

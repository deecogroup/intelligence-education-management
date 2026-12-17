// Demo-only data for Settings → Data export (#181), in the throwaway demo database only. The shared seed has
// one failed export (the tests rely on it and on there being no ready one), so the clickable demo would show
// no "Sẵn sàng" row with its download button. This adds a ready export, written as the job writes it. The
// file does not exist in storage and downloads and requests do not work in the static demo by design.
//
//   pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-data-export.mts
//
// Refuses a database that is not on localhost. Generated seed data only; run it once after `pnpm db:seed`.
import { eq, sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withSystemActor, withTenant } from "../../src/db/tenant";
import { DATA_EXPORT_TTL_HOURS, dataExport } from "../../src/db/schema";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const dbUrl = process.env.DATABASE_URL ?? "";
let host = "";
try {
  host = new URL(dbUrl).hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]"].includes(host)) throw new Error("demo-data-export: DATABASE_URL must be a localhost database");

const { db, close } = createDb(dbUrl, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  const id = await withTenant(
    ctx,
    async (tx) => (await tx.insert(dataExport).values({ tenantId: tenant.id, requestedBy: owner.id }).returning({ id: dataExport.id }))[0].id,
    db,
  );
  await withSystemActor(
    tenant.id,
    async (tx) => {
      await tx.update(dataExport).set({ status: "running", startedAt: sql`now()` }).where(eq(dataExport.id, id));
      await tx
        .update(dataExport)
        .set({
          status: "ready",
          storageKey: `tenants/${tenant.id}/exports/${id}`,
          byteSize: 2_457_600,
          tableCount: 84,
          fileCount: 1,
          finishedAt: sql`now()`,
          expiresAt: sql`now() + interval '${sql.raw(String(DATA_EXPORT_TTL_HOURS))} hours'`,
        })
        .where(eq(dataExport.id, id));
    },
    db,
  );
  console.log("Data export demo data: one ready export added.");
} finally {
  await close();
}

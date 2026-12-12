// Demo-only setting for the renewal reminder preview (#128), in the throwaway demo database only.
// The shared seed sends renewal reminders automatically, so the button "Xem tin nhắn" of the renewal
// list (/staff/renewals) is hidden. This sets the reminder to "staff approval" for the demo center,
// the way Settings → message rules does (owner context, table message_setting), so the preview
// can be opened in the clickable demo. The shared seed and the tests are untouched.
//
//   pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-renewal-reminder.mts
//
// Safe to run again. Refuses a database that is not on localhost. Generated seed data only.
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withTenant } from "../../src/db/tenant";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const dbUrl = process.env.DATABASE_URL;
let host = "";
try {
  host = new URL(dbUrl ?? "").hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error("demo-renewal-reminder: DATABASE_URL must be a localhost database");

const { db, close } = createDb(dbUrl!, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  await withTenant(
    ctx,
    async (tx) => {
      await tx.execute(sql`delete from message_setting where tenant_id = ${tenant.id} and message_type = 'renewal_reminder'`);
      await tx.execute(
        sql`insert into message_setting (tenant_id, message_type, sending_mode, enabled, updated_by) values (${tenant.id}, 'renewal_reminder', 'staff_approval', true, ${owner.id})`,
      );
    },
    db,
  );
  console.log("demo-renewal-reminder: the renewal reminder now waits for staff approval");
} finally {
  await close();
}
process.exit(0);

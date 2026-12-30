// Demo-only data for the parents section of the owner's "Hiệu quả kinh doanh > Giảng dạy và phụ huynh" screen (#514), in the
// throwaway demo database only. The shared seed has one linked parent and no portal sign-in, so "Gia đình đã liên kết Zalo" would
// be near 0 % and the list behind the portal sign-ins empty. This gives the students of demo-owner-overview.mts (codes DM157-…,
// run it first) a parent each, links most of them to the center's Zalo account, gives some a portal login and writes their
// sign-ins for the last 13 months, as the sign-in code would have. Generated, obviously fake data only (phones in the 0100 range).
//
//   NODE_OPTIONS=--conditions=react-server pnpm exec tsx --env-file-if-exists=.env.local scripts/design/demo-zalo-portal.mts
//
// Needs DATABASE_URL (the app role: every row is written under row security). Safe to run again. Refuses a database that is not
// on localhost.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { createDb } from "../../src/db/client";
import { withSystemActor, withTenant } from "../../src/db/tenant";
import { SEED_TENANTS } from "../db/seed-data.mts";
import { CENTER } from "./lib.mts";

const appUrl = process.env.DATABASE_URL ?? "";
let host = "";
try {
  host = new URL(appUrl).hostname;
} catch {
  // Falls through to the refusal below.
}
if (!["localhost", "127.0.0.1", "[::1]", "::1"].includes(host)) throw new Error("demo-zalo-portal: DATABASE_URL must be a localhost database");

/** Obviously fake names, so the sign-in list reads like a list of people. */
const NAMES = ["An", "Bình", "Chi", "Dũng", "Giang", "Hà", "Khánh", "Lan", "Minh", "Nga", "Phúc", "Quân", "Thảo", "Trang", "Vy", "Yến"];
const PHONE_PREFIX = "01007";

const { db: app, close } = createDb(appUrl, { max: 1 });
try {
  const tenant = SEED_TENANTS.find((t) => t.subdomain === CENTER)!;
  const owner = tenant.users.find((u) => u.role === "owner")!;
  const ctx = { tenantId: tenant.id, userId: owner.id, role: "owner" as const, branchIds: tenant.branches.map((b) => b.id) };
  const now = new Date();

  const made = await withTenant(
    ctx,
    async (tx) => {
      const rows = async <T,>(q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
      const [already] = await rows<{ n: number }>(sql`select count(*)::int as n from guardian where tenant_id = ${tenant.id} and phone like ${`${PHONE_PREFIX}%`}`);
      if (already.n > 0) return null;
      // Students with a course running today and no parent yet, a stable order.
      const students = await rows<{ id: string }>(
        sql`select s.id from student s
             where s.tenant_id = ${tenant.id} and s.student_code like 'DM157-%' and s.status = 'enrolled'
               and not exists (select 1 from student_guardian g where g.tenant_id = s.tenant_id and g.student_id = s.id)
             order by s.student_code`,
      );
      const parents: { guardianId: string; accountId: string | null }[] = [];
      for (const [i, s] of students.entries()) {
        const guardianId = randomUUID();
        const phone = `${PHONE_PREFIX}${String(i).padStart(5, "0")}`;
        await tx.execute(sql`insert into guardian (id, tenant_id, full_name, phone) values (${guardianId}, ${tenant.id}, ${`Phụ huynh mẫu ${NAMES[i % NAMES.length]} ${i + 1}`}, ${phone})`);
        await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${tenant.id}, ${s.id}, ${guardianId}, ${i % 3 === 0 ? "father" : "mother"})`);
        let accountId: string | null = null;
        // Two parents in five sign in to the portal.
        if (i % 5 < 2) {
          accountId = randomUUID();
          await tx.execute(sql`insert into portal_account (id, tenant_id, kind, guardian_id, phone) values (${accountId}, ${tenant.id}, 'guardian', ${guardianId}, ${phone})`);
          await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${tenant.id}, ${accountId}, ${s.id})`);
        }
        parents.push({ guardianId, accountId });
      }
      let signIns = 0;
      for (const [i, p] of parents.entries()) {
        if (!p.accountId) continue;
        for (let back = 12; back >= 0; back--) {
          // More families use the portal as the months go by; some skip a month.
          if ((i + back) % 4 === 0 || (back > 6 && i % 2 === 1)) continue;
          for (let n = 0; n <= (i + back) % 3; n++) {
            const local = new Date(now.getTime() + 7 * 3_600_000);
            const day = 2 + ((i * 5 + n * 9) % 26);
            const when = new Date(Date.UTC(local.getUTCFullYear(), local.getUTCMonth() - back, day, 2 + ((i + n) % 10), (i * 7) % 60));
            // Never in the future: this month's later days move back into the days already passed.
            if (when.getTime() > now.getTime()) when.setUTCDate(1 + (day % local.getUTCDate()));
            if (when.getTime() > now.getTime()) when.setTime(now.getTime() - (i + 1) * 1000);
            const action = (i + n) % 3 === 0 ? "portal.link_sign_in" : "portal.sign_in";
            await tx.execute(sql`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, occurred_at) values (${tenant.id}, 'anonymous', ${action}, 'portal_account', ${p.accountId}, ${when.toISOString()}::timestamptz)`);
            signIns++;
          }
        }
      }
      return { parents, signIns };
    },
    app,
  );

  if (!made) console.log("demo-zalo-portal: already added, nothing to do");
  else {
    // Zalo links are written by the webhook and the simulator, never by staff: the system actor, as there. Seven parents in ten.
    const linked = made.parents.filter((_, i) => i % 10 < 7);
    await withSystemActor(
      tenant.id,
      async (tx) => {
        for (const p of linked) await tx.execute(sql`insert into guardian_channel_link (tenant_id, channel, external_user_id, guardian_id, source) values (${tenant.id}, 'zalo', ${`fake-zalo-demo-${p.guardianId}`}, ${p.guardianId}, 'simulator')`);
      },
      app,
    );
    console.log(`demo-zalo-portal: ${made.parents.length} fake parents, ${linked.length} linked to Zalo, ${made.signIns} portal sign-ins`);
  }
} finally {
  await close();
}
process.exit(0);

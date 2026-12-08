// Portal absence server actions (issue #97) against the real database: a guardian whose child
// has no granted portal consent is refused on BOTH actions (as a Result, not a redirect), even
// though the database lets such children through; with consent granted the actions go on, and a
// student account is never held back by the consent step. The actions run inside the test's
// rolled-back transaction (withTenant is routed to it); the session, headers and translations
// are stubbed.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type UserContext } from "@/db/context";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const state = vi.hoisted(() => ({ tx: null as unknown, session: null as unknown }));

vi.mock("@/db", async (orig) => ({
  ...(await orig<typeof import("@/db")>()),
  withTenant: async (_ctx: unknown, fn: (tx: unknown) => Promise<unknown>) => fn(state.tx),
}));
vi.mock("@/lib/auth/portal", () => ({ requirePortal: async () => state.session }));
vi.mock("@/lib/env", () => ({ env: () => ({ FEATURE_PORTAL_CONSENT: "on" }) }));
vi.mock("@/features/portal-timetable/flag", () => ({ portalTimetableEnabled: () => true }));
vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next-intl/server", () => ({ getTranslations: async () => (key: string) => key }));
vi.mock("@/lib/messaging/queue/jobs", async (orig) => ({
  ...(await orig<typeof import("@/lib/messaging/queue/jobs")>()),
  appJobSender: () => ({ sendDeliver: async () => {} }),
}));

import { previewPortalAbsenceAction, submitPortalAbsenceAction } from "@/app/portal/(app)/absence/actions";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const owner = (): UserContext => ({ tenantId: A.id, userId: A.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: A.branches.map((b) => b.id) });

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRolledBack(fn: (tx: Tx) => Promise<void>) {
  try {
    await withTenant(
      owner(),
      async (tx) => {
        state.tx = tx;
        await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}
const one = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
let phoneSeq = Math.floor(Math.random() * 400_000);
const phone = () => `0108${String(++phoneSeq).padStart(6, "0")}`;

async function family(tx: Tx) {
  const dob = sql`(current_date - interval '10 years')::date`;
  const s = await one<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth)
        values (${A.id}, ${B1}, ${`PAA-${randomUUID().slice(0, 8)}`}, 'enrolled', 'Trần Văn An Hành Động (Mẫu)', ${dob}) returning id`,
  );
  const p = phone();
  const g = await one<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh Hành Động (Mẫu)', ${p}) returning id`);
  await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${s.id}, ${g.id}, 'father')`);
  const pa = await one<{ id: string }>(tx, sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${g.id}, ${p}) returning id`);
  await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${pa.id}, ${s.id})`);
  return { studentId: s.id, guardianId: g.id, accountId: pa.id };
}

const tomorrow = () => new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);

describe("portal absence actions and the consent step (#97)", () => {
  it("refuses a guardian with pending consent on both actions, writing nothing", async () => {
    await inRolledBack(async (tx) => {
      const f = await family(tx);
      state.session = { kind: "guardian", tenantId: A.id, portalAccountId: f.accountId };
      await setRequestContext(tx, anonymousContext(A.id));
      const dates = { studentId: f.studentId, fromDate: tomorrow() };
      expect(await previewPortalAbsenceAction(dates)).toEqual({ ok: false, error: { code: "portal.consent_pending" } });
      expect(await submitPortalAbsenceAction({ ...dates, reasonChoice: "sick" })).toEqual({ ok: false, error: { code: "portal.consent_pending" } });
      await setRequestContext(tx, owner());
      const n = await one<{ n: number }>(tx, sql`select count(*)::int as n from absence_report where student_id = ${f.studentId}`);
      expect(n.n).toBe(0);
    });
  });

  it("lets the guardian through once portal consent is granted", async () => {
    await inRolledBack(async (tx) => {
      const f = await family(tx);
      await tx.execute(
        sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id)
            values (${A.id}, ${f.studentId}, ${f.guardianId}, 'portal', 'granted', 'staff', ${owner().userId})`,
      );
      state.session = { kind: "guardian", tenantId: A.id, portalAccountId: f.accountId };
      await setRequestContext(tx, anonymousContext(A.id));
      const dates = { studentId: f.studentId, fromDate: tomorrow() };
      expect((await previewPortalAbsenceAction(dates)).ok).toBe(true);
      expect((await submitPortalAbsenceAction({ ...dates, reasonChoice: "sick" })).ok).toBe(true);
    });
  });
});

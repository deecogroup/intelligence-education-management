// Registration form service (issue #88): getRegistrationForm + recordRegistrationFormPrint from
// src/modules/records against the seeded database as the APP role (iem_app). Every case rolls
// back, so no registration_form.printed entry is ever committed.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import type { StaffContext } from "@/lib/auth/session";
import { saveCenterRules } from "@/lib/settings/service";
import { getRegistrationForm, recordRegistrationFormPrint } from "@/modules/records";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): StaffContext => ({
  actorType: "user",
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : user(role).branchIds),
});
const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
const E1 = A.records.enrolments.find((e) => e.id === PAY1.enrolmentId)!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const printed = async (tx: Tx) =>
  (await tx.execute(
    sql`select entity_type, entity_id, branch_id, data from audit_log where action = 'registration_form.printed' and entity_id = ${E1.id}`,
  )) as unknown as { entity_type: string; entity_id: string; branch_id: string; data: Record<string, unknown> }[];

describe("getRegistrationForm", () => {
  it("maps the seeded enrolment: saved schedule, price, quantity, placeholder policy", async () => {
    const f = await inRollback(ctx("sales", [B1]), (tx) => getRegistrationForm(tx, E1.id));
    expect(f).not.toBeNull();
    expect(f).toMatchObject({
      enrolmentId: E1.id,
      branch: { id: B1 },
      student: { id: E1.studentId },
      blockedBy: null,
      policy: { text: "", isPlaceholder: true },
      schedule: { isDefault: false },
      quantity: { unit: expect.stringMatching(/^(sessions|months)$/) },
    });
    expect(f!.price!.agreedPriceVnd).toBe(E1.agreedPriceVnd);
    expect(f!.schedule.instalments).toEqual(PAY1.instalments);
    expect(f!.printedOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(f!.guardians[0]?.isPrimary).toBe(true);
  });

  it("returns null for a bad id, a missing enrolment, HR, a teacher and another branch", async () => {
    expect(await inRollback(ctx("owner"), (tx) => getRegistrationForm(tx, "nope"))).toBeNull();
    expect(await inRollback(ctx("owner"), (tx) => getRegistrationForm(tx, crypto.randomUUID()))).toBeNull();
    expect(await inRollback(ctx("hr", [B1, B2]), (tx) => getRegistrationForm(tx, E1.id))).toBeNull();
    expect(await inRollback(ctx("teacher", [B1, B2]), (tx) => getRegistrationForm(tx, E1.id))).toBeNull();
    expect(await inRollback(ctx("sales"), (tx) => getRegistrationForm(tx, E1.id))).toBeNull();
  });

  it("reads the policy text saved by the owner at the time it is opened", async () => {
    const f = await inRollback(ctx("owner"), async (tx) => {
      await saveCenterRules({ tx }, ctx("owner"), {
        changes: [{ key: "registration_form.policy_text", version: null, loadedValue: "", value: "Quy định mẫu." }],
      });
      return getRegistrationForm(tx, E1.id);
    });
    expect(f!.policy).toEqual({ text: "Quy định mẫu.", isPlaceholder: false });
  });

  it("an enrolment without a price is blocked; a price change that breaks the schedule is blocked", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.overdue_blocks_enrolment', 'false'::jsonb)`); // seeded student is overdue; the #120 block is not tested here
      const [noPrice] = (await tx.execute(
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
            values (${A.id}, ${B1}, ${E1.studentId}, ${E1.courseId}, ${E1.startDate}, ${E1.sessionsPurchased}) returning id`,
      )) as unknown as { id: string }[];
      const none = await getRegistrationForm(tx, noPrice.id);
      await tx.execute(
        sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
            values (${A.id}, ${B1}, ${E1.id}, 2, ${E1.agreedPriceVnd + 500_000}, ${E1.agreedPriceVnd - 100_000})`,
      );
      const mismatch = await getRegistrationForm(tx, E1.id);
      let refused: unknown = null;
      try {
        await recordRegistrationFormPrint(tx, none!);
      } catch (e) {
        refused = e;
      }
      return { none, mismatch, refused, entries: await printed(tx) };
    });
    expect(r.none).toMatchObject({ blockedBy: "registration_form.no_price", price: null });
    expect(r.mismatch).toMatchObject({ blockedBy: "registration_form.schedule_mismatch" });
    expect(r.mismatch!.price).toMatchObject({ revision: 2, discountVnd: 600_000 });
    expect(r.refused).toBeInstanceOf(Error);
    expect(r.entries).toEqual([]);
  });
});

describe("recordRegistrationFormPrint", () => {
  it("writes one registration_form.printed entry per call with ids and counts only", async () => {
    const r = await inRollback(ctx("sales", [B1]), async (tx) => {
      const f = (await getRegistrationForm(tx, E1.id))!;
      await recordRegistrationFormPrint(tx, f);
      await recordRegistrationFormPrint(tx, f);
      return printed(tx).catch(() => "unreadable");
    });
    // Restricted audit rows are readable by tuition roles (sales included); two prints, two rows.
    expect(Array.isArray(r) ? r.length : r).toBe(2);
    const [e] = r as Awaited<ReturnType<typeof printed>>;
    expect(e).toMatchObject({
      entity_type: "enrolment",
      branch_id: B1,
      data: {
        studentId: E1.studentId,
        priceRevision: 1,
        instalmentCount: PAY1.instalments.length,
        scheduleDefault: false,
        policyPlaceholder: true,
      },
    });
  });
});

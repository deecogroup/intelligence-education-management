// Registration form (issue #88, migration 0049), against the seeded database as the APP role
// (iem_app). Every case rolls back, so the seed stays intact and no registration_form.printed
// entry is ever committed (older rollback tests restore action lists without it).
// * AC1: app_registration_form_detail() returns the student, parents, course, start date,
//   quantity, the current agreed price with the list price, and the payment schedule.
// * AC3: the owner saves the policy text (registration_form.policy_text) through the Center rules
//   service; office roles read it with getTenantSetting; the audit entry leaves the text out.
// * AC4: registration_form.printed keeps ids, revision and counts only, restricted as tuition.
// * AC5: HR and teachers read nothing (function and the restricted tables), at any branch;
//   another branch, another tenant, a system context read nothing.
// * Migration 0049 down and up (owner, rolled back).
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { writeAudit } from "@/lib/audit";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { getTenantSetting } from "@/lib/settings/read";
import { saveCenterRules } from "@/lib/settings/service";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): StaffContext => ({
  actorType: "user",
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : user(role).branchIds),
});
// Seeded enrolments with a two-instalment schedule (one per branch), and one without a price.
const PAY1 = A.records.payments.find((p) => p.branchId === B1)!;
const PAY2 = A.records.payments.find((p) => p.branchId === B2)!;
const E1 = A.records.enrolments.find((e) => e.id === PAY1.enrolmentId)!;
const E2 = A.records.enrolments.find((e) => e.id === PAY2.enrolmentId)!;
const COURSE1 = A.records.courses.find((c) => c.id === E1.courseId)!;
const STUDENT1 = A.records.students.find((s) => s.id === E1.studentId)!;
const LINKS1 = A.records.studentGuardians.filter((l) => l.studentId === E1.studentId);
const BRANCH1 = A.branches.find((b) => b.id === B1)!;
const POLICY = "policy_text";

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
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

type Form = {
  enrolment_id: string;
  enrolment_status: string;
  start_date: string;
  end_date: string | null;
  sessions_purchased: number | null;
  enrolled_at: string;
  salesperson_name: string | null;
  tenant_name: string;
  tenant_logo_url: string | null;
  tenant_primary_color: string | null;
  time_zone: string;
  branch_id: string;
  branch_code: string;
  branch_name: string;
  branch_address: string | null;
  student_id: string;
  student_code: string;
  student_name: string;
  course_id: string;
  course_name: string;
  course_level: string | null;
  billing_unit: string;
  course_session_count: number | null;
  course_month_count: number | null;
  session_minutes: number;
  price_revision: number | null;
  list_price_vnd: string | number | null;
  agreed_price_vnd: string | number | null;
  price_set_at: string | null;
  scheduled_vnd: string | number;
  schedule_status: string;
  instalments: { sequence: number; dueDate: string; amountVnd: number }[];
  guardians: { guardianId: string; fullName: string; phone: string; relationship: string; isPrimary: boolean }[];
};
const form = async (tx: Tx, enrolmentId: string) =>
  rows<Form>(tx, sql`select * from app_registration_form_detail(${enrolmentId}::uuid)`);

describe("app_registration_form_detail (AC1)", () => {
  it("returns the center, branch, student, parents, course, quantity, price and schedule", async () => {
    const [f] = await inRollback(ctx("accountant"), (tx) => form(tx, E1.id));
    expect(f).toBeDefined();
    expect(f).toMatchObject({
      enrolment_id: E1.id,
      enrolment_status: "active",
      start_date: E1.startDate,
      end_date: null,
      sessions_purchased: E1.sessionsPurchased,
      salesperson_name: A.users.find((u) => u.id === E1.salespersonUserId)?.fullName ?? null,
      tenant_name: A.name,
      tenant_primary_color: A.primaryColor,
      time_zone: "Asia/Ho_Chi_Minh",
      branch_id: B1,
      branch_code: BRANCH1.code,
      branch_name: BRANCH1.name,
      student_id: STUDENT1.id,
      student_code: STUDENT1.studentCode,
      student_name: STUDENT1.fullName,
      course_id: COURSE1.id,
      course_name: COURSE1.name,
      billing_unit: COURSE1.billingUnit,
      price_revision: 1,
      schedule_status: "matches",
    });
    expect(Number.isNaN(new Date(f.enrolled_at).getTime())).toBe(false);
    expect(Number(f.agreed_price_vnd)).toBe(E1.agreedPriceVnd);
    expect(Number(f.list_price_vnd)).toBe(COURSE1.feeVnd);
    expect(Number(f.scheduled_vnd)).toBe(E1.agreedPriceVnd);
    expect(f.price_set_at).not.toBeNull();
    expect(f.instalments).toEqual(PAY1.instalments);
    expect(f.guardians).toHaveLength(LINKS1.length);
    expect(f.guardians[0]).toMatchObject({ isPrimary: true, guardianId: LINKS1.find((l) => l.isPrimary)!.guardianId });
    for (const g of f.guardians) {
      const seeded = A.records.guardians.find((x) => x.id === g.guardianId)!;
      expect(g).toEqual({
        guardianId: seeded.id,
        fullName: seeded.fullName,
        phone: seeded.phone,
        relationship: LINKS1.find((l) => l.guardianId === g.guardianId)!.relationship,
        isPrimary: LINKS1.find((l) => l.guardianId === g.guardianId)!.isPrimary,
      });
    }
  });

  it("follows the current price revision and flags a schedule that no longer matches it", async () => {
    const [f] = await inRollback(ctx("owner"), async (tx) => {
      await tx.execute(
        sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
            values (${A.id}, ${B1}, ${E1.id}, 2, ${COURSE1.feeVnd}, ${E1.agreedPriceVnd - 100_000})`,
      );
      return form(tx, E1.id);
    });
    expect(f.price_revision).toBe(2);
    expect(Number(f.agreed_price_vnd)).toBe(E1.agreedPriceVnd - 100_000);
    expect(f.schedule_status).toBe("mismatch");
    expect(Number(f.scheduled_vnd)).toBe(E1.agreedPriceVnd);
  });

  it("an enrolment without a schedule: status none and an empty list; without a price: no_price", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const [noSchedule] = await rows<{ id: string }>(
        tx,
        sql`select e.id from enrolment e where e.branch_id = ${B1} and e.source = 'manual'
              and not exists (select 1 from payment_schedule s where s.enrolment_id = e.id) limit 1`,
      );
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.overdue_blocks_enrolment', 'false'::jsonb)`); // seeded student is overdue; the #120 block is not tested here
      // An enrolment without a price (imported without one, #30 AC4); enrolment_price is
      // append-only, so one is made here.
      const [noPrice] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
            values (${A.id}, ${B1}, ${E1.studentId}, ${E1.courseId}, ${E1.startDate}, ${E1.sessionsPurchased})
            returning id`,
      );
      return { none: (await form(tx, noSchedule.id))[0], imported: (await form(tx, noPrice.id))[0] };
    });
    expect(r.none).toMatchObject({ schedule_status: "none", instalments: [], price_revision: 1 });
    expect(Number(r.none.scheduled_vnd)).toBe(0);
    // Imported without a price (#30 AC4): no price columns, never 0.
    expect(r.imported).toMatchObject({
      schedule_status: "no_price",
      price_revision: null,
      agreed_price_vnd: null,
      list_price_vnd: null,
      price_set_at: null,
      instalments: [],
    });
  });

  it("returns nothing for an id that does not exist", async () => {
    expect(await inRollback(ctx("owner"), (tx) => form(tx, crypto.randomUUID()))).toEqual([]);
  });
});

describe("who reads a registration form (AC5)", () => {
  const read = (c: RequestContext, enrolmentId: string) =>
    inRollback(c, async (tx) => ({
      form: (await form(tx, enrolmentId)).length,
      // The restricted tables directly, as the same caller.
      price: (await rows<{ n: number }>(tx, sql`select count(*)::int as n from enrolment_price where enrolment_id = ${enrolmentId}`))[0].n,
      schedule: (await rows<{ n: number }>(tx, sql`select count(*)::int as n from payment_schedule where enrolment_id = ${enrolmentId}`))[0].n,
    }));

  // Seed users: branch manager of branch 1, sales of branch 2, accountant of both.
  it.each(["owner", "branch_manager", "accountant"] as const)("%s of branch 1 reads a branch 1 form", async (role) => {
    expect(await read(ctx(role), E1.id)).toEqual({ form: 1, price: 1, schedule: 2 });
  });
  it.each(["owner", "accountant", "sales"] as const)("%s of branch 2 reads a branch 2 form", async (role) => {
    expect(await read(ctx(role), E2.id)).toEqual({ form: 1, price: 1, schedule: 2 });
  });
  it("sales and a branch manager do not read another branch's form", async () => {
    expect(await read(ctx("sales"), E1.id)).toEqual({ form: 0, price: 0, schedule: 0 });
    expect(await read(ctx("branch_manager"), E2.id)).toEqual({ form: 0, price: 0, schedule: 0 });
  });
  it.each(["hr", "teacher"] as const)("%s reads nothing, at any branch", async (role) => {
    expect(await read(ctx(role, [B1, B2]), E1.id)).toEqual({ form: 0, price: 0, schedule: 0 });
    expect(await read(ctx(role, [B1, B2]), E2.id)).toEqual({ form: 0, price: 0, schedule: 0 });
  });
  it("another tenant's owner reads nothing", async () => {
    const owner = B.users.find((u) => u.role === "owner")!;
    const other: RequestContext = { tenantId: B.id, userId: owner.id, role: "owner", branchIds: B.branches.map((b) => b.id) };
    expect(await read(other, E1.id)).toEqual({ form: 0, price: 0, schedule: 0 });
  });
  it("a context claiming another tenant's branch reads nothing", async () => {
    const owner = B.users.find((u) => u.role === "owner")!;
    const other: RequestContext = { tenantId: B.id, userId: owner.id, role: "owner", branchIds: [B1, B2] };
    expect((await read(other, E1.id)).form).toBe(0);
  });
  it("a system context reads nothing", async () => {
    const system: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
    expect((await read(system, E1.id)).form).toBe(0);
  });
  it("the app role may execute it; it runs as the caller", async () => {
    const [f] = await inRollback(ctx("owner"), (tx) =>
      rows<{ secdef: boolean; volatility: string; app: boolean; pinned: boolean }>(
        tx,
        sql`select prosecdef as secdef, provolatile as volatility,
                   has_function_privilege('iem_app', p.oid, 'EXECUTE') as app,
                   coalesce('search_path=pg_catalog, public, pg_temp' = any (proconfig), false) as pinned
              from pg_proc p where proname = 'app_registration_form_detail'`,
      ),
    );
    expect(f).toEqual({ secdef: false, volatility: "s", app: true, pinned: true });
  });
});

describe("policy text setting (AC3)", () => {
  it("the owner saves it, office roles read it, the audit entry leaves the text out", async () => {
    const text = "Điều 1. Học phí đã đóng không hoàn lại.\n\n- Bảo lưu tối đa một lần (mẫu).";
    const r = await inRollback(ctx("owner"), async (tx) => {
      const before = await getTenantSetting(tx, `registration_form.${POLICY}`);
      const saved = await saveCenterRules({ tx }, ctx("owner"), {
        changes: [{ key: `registration_form.${POLICY}`, version: null, loadedValue: "", value: `${text}  \r\n` }],
      });
      const asSales = async () => {
        await setRequestContext(tx, ctx("sales"));
        return getTenantSetting(tx, `registration_form.${POLICY}`);
      };
      const sales = await asSales();
      await setRequestContext(tx, ctx("owner"));
      const audit = await rows<{ data: Record<string, unknown> }>(
        tx,
        sql`select data from audit_log where action = 'setting.changed' and entity_id = ${`registration_form.${POLICY}`}`,
      );
      return { before, saved, sales, audit };
    });
    expect(r.before).toBe("");
    expect(r.saved).toMatchObject({ ok: true });
    expect(r.sales).toBe(text);
    expect(r.audit).toEqual([
      { data: { setting: `registration_form.${POLICY}`, valuesOmitted: true, wasDefault: true, isDefault: false } },
    ]);
  });

  it("a long text without spaces is left out of the audit entry too", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      await saveCenterRules({ tx }, ctx("owner"), {
        changes: [{ key: `registration_form.${POLICY}`, version: null, loadedValue: "", value: "x".repeat(41) }],
      });
      return rows<{ data: Record<string, unknown> }>(
        tx,
        sql`select data from audit_log where action = 'setting.changed' and entity_id = ${`registration_form.${POLICY}`}`,
      );
    });
    expect(r.map((x) => x.data.valuesOmitted)).toEqual([true]);
  });

  it("sales cannot save it", async () => {
    const r = await inRollback(ctx("sales"), (tx) =>
      saveCenterRules({ tx }, ctx("sales"), {
        changes: [{ key: `registration_form.${POLICY}`, version: null, loadedValue: "", value: "x" }],
      }).catch((e: unknown) => e),
    );
    expect(r).toBeInstanceOf(ForbiddenError);
  });
});

describe("registration_form.printed (AC4)", () => {
  type Entry = { action: string; entity_type: string; entity_id: string; branch_id: string; data: Record<string, unknown> };
  const entry = (tx: Tx) =>
    rows<Entry>(
      tx,
      sql`select action, entity_type, entity_id, branch_id, data from audit_log
           where action = 'registration_form.printed' and entity_id = ${E1.id}`,
    );

  it("keeps ids, the revision and counts only, readable by tuition roles only", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      await writeAudit(tx, {
        action: "registration_form.printed",
        entityType: "enrolment",
        entityId: E1.id,
        branchId: B1,
        metadata: {
          studentId: E1.studentId,
          priceRevision: 1,
          instalmentCount: 2,
          scheduleDefault: false,
          policyPlaceholder: true,
        },
      });
      // An amount or the policy text is not allowed for this action (refused outside production).
      const refused = await tx
        .transaction((sp) =>
          writeAudit(sp, {
            action: "registration_form.printed",
            entityType: "enrolment",
            entityId: E1.id,
            branchId: B1,
            metadata: { studentId: E1.studentId, agreedPriceVnd: E1.agreedPriceVnd, policyText: "Điều 1" } as never,
          }),
        )
        .then(
          () => null,
          (e: Error) => e.message,
        );
      const own = await entry(tx);
      const category = (await rows<{ c: string }>(tx, sql`select app_audit_action_category('registration_form.printed') as c`))[0].c;
      const asRole = async (role: StaffRole, branchIds?: string[]) => {
        await setRequestContext(tx, ctx(role, branchIds));
        return (await entry(tx)).length;
      };
      return {
        own,
        refused,
        category,
        manager: await asRole("branch_manager"),
        otherBranchSales: await asRole("sales"),
        hr: await asRole("hr", [B1, B2]),
        teacher: await asRole("teacher", [B1, B2]),
      };
    });
    expect(r.own).toEqual([
      {
        action: "registration_form.printed",
        entity_type: "enrolment",
        entity_id: E1.id,
        branch_id: B1,
        data: { studentId: E1.studentId, priceRevision: 1, instalmentCount: 2, scheduleDefault: false, policyPlaceholder: true },
      },
    ]);
    expect(r.refused).toMatch(/not allowed: agreedPriceVnd, policyText/);
    expect(r.category).toBe("tuition");
    expect(r.manager).toBe(1);
    expect(r.otherBranchSales).toBe(0);
    expect(r.hr).toBe(0);
    expect(r.teacher).toBe(0);
  });
});

describe("migration 0049 down and up (owner, rolled back)", () => {
  const DIR = path.join(process.cwd(), "drizzle");
  const upSql = readFileSync(path.join(DIR, "0049_registration_form.sql"), "utf8");
  const downSql = readFileSync(path.join(DIR, "down", "0049_registration_form.sql"), "utf8");
  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: T | Error = new Error("not run");
    try {
      await s.begin(async (tx) => {
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    return out;
  }
  const state = async (tx: postgres.TransactionSql) => ({
    fn: (await tx`select count(*)::int as n from pg_proc where proname = 'app_registration_form_detail'`)[0].n as number,
    category: (await tx`select app_audit_action_category('registration_form.printed') as c`)[0].c as string | null,
    ledgerCategory: (await tx`select app_audit_action_category('ledger.exported') as c`)[0].c as string | null,
    check: (await tx`select pg_get_constraintdef(oid) like '%registration_form.printed%' as b from pg_constraint
                      where conname = 'audit_log_action_check'`)[0].b as boolean,
    settingCheck: (await tx`select pg_get_constraintdef(oid) like '%setting.changed%' as b from pg_constraint
                      where conname = 'audit_log_action_check'`)[0].b as boolean,
  });

  it("runs down (0048 shape back) and up again", async () => {
    const r = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, downSql);
      const before = await state(tx);
      await tx.unsafe(downSql);
      const down = await state(tx);
      await tx.unsafe(upSql);
      return { before, down, up: await state(tx) };
    });
    if (r instanceof Error) throw r;
    expect(r.before).toEqual({ fn: 1, category: "tuition", ledgerCategory: "tuition", check: true, settingCheck: true });
    expect(r.down).toEqual({ fn: 0, category: null, ledgerCategory: "tuition", check: false, settingCheck: true });
    expect(r.up).toEqual(r.before);
  });

  it("refuses while a registration_form.printed entry exists", async () => {
    const r = await ownerRolledBack(async (tx) => {
      await tx`select set_config('app.tenant_id', ${A.id}, true)`;
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY`);
      await tx`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, branch_id, data)
               values (${A.id}, 'system', 'registration_form.printed', 'enrolment', ${E1.id}, ${B1}, '{}'::jsonb)`;
      await tx.unsafe(downSql);
      return "ran";
    });
    expect(r).toBeInstanceOf(Error);
    expect((r as Error).message).toMatch(/registration_form\.printed entries/);
  });
});

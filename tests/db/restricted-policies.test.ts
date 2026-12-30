// Restricted-data policies (issue #187 AC2). tenancy.test.ts already proves that every table with
// tenant_id has RLS enabled AND forced. This file proves the second half: every restricted
// table (tuition and payments, teacher pay, commission and sales, promotions, student records,
// portal identity, credentials) carries its restrictive role policy, and that the helper those
// policies call refuses the roles that roles.md denies.
//
// Tables are DISCOVERED (any table with a policy named restricted_*), then compared with the
// pinned map below, so a new restricted table fails here until it is listed with its helper. Tables
// with a money column (*_vnd) are discovered too, so one added without any role policy also fails.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { allowedBranchIds } from "@/lib/auth/session";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { tablesWithoutForcedRls } from "./catalog";

const [A] = SEED_TENANTS;

type Family = { helper: string; cmds: string[] };
/**
 * table -> restrictive policies it must have (policy name -> commands it must cover, ALL covers
 * every command) and the function that must appear in the policy expression.
 */
const RESTRICTED: Record<string, Record<string, Family>> = {
  // Tuition and payments
  course_fee: { restricted_tuition_select: f("app_can_read_tuition", "SELECT"), restricted_tuition_insert: f("app_can_write_tuition", "INSERT"), restricted_tuition_update: f("app_can_write_tuition", "UPDATE"), restricted_tuition_delete: f("app_can_write_tuition", "DELETE") },
  enrolment_discount: { restricted_tuition_select: f("app_can_read_tuition", "SELECT"), restricted_tuition_insert: f("app_can_write_tuition", "INSERT") },
  enrolment_gift: { restricted_tuition_select: f("app_can_read_tuition", "SELECT") },
  enrolment_overdue_state: { restricted_tuition_select: f("app_can_read_tuition", "SELECT") },
  enrolment_price: { restricted_tuition_select: f("app_can_read_tuition", "SELECT"), restricted_tuition_insert: f("app_can_write_tuition", "INSERT") },
  payment: { restricted_tuition_select: f("app_can_read_tuition", "SELECT"), restricted_tuition_insert: f("app_can_write_tuition", "INSERT"), restricted_tuition_update: f("app_can_write_tuition", "UPDATE") },
  payment_schedule: { restricted_tuition_select: f("app_can_read_tuition", "SELECT"), restricted_tuition_insert: f("app_can_write_tuition", "INSERT"), restricted_tuition_update: f("app_can_write_tuition", "UPDATE") },
  receipt: { restricted_tuition_select: f("app_can_read_tuition", "SELECT"), restricted_tuition_insert: f("app_can_write_tuition", "INSERT") },
  receipt_counter: { restricted_tuition_select: f("app_can_read_tuition", "SELECT"), restricted_tuition_insert: f("app_can_write_tuition", "INSERT"), restricted_tuition_update: f("app_can_write_tuition", "UPDATE") },
  refund: { restricted_tuition_select: f("app_can_read_tuition", "SELECT"), restricted_tuition_insert: f("app_can_write_tuition", "INSERT"), restricted_tuition_update: f("app_can_write_tuition", "UPDATE") },
  transfer_amount: { restricted_tuition_select: f("app_can_read_tuition", "SELECT"), restricted_tuition_insert: f("app_can_write_tuition", "INSERT") },
  // Teacher pay
  pay_rate: { restricted_pay_select: f("app_can_read_pay", "SELECT"), restricted_pay_insert: f("app_can_write_pay", "INSERT"), restricted_pay_update: f("app_can_write_pay", "UPDATE"), restricted_pay_delete: f("app_can_write_pay", "DELETE") },
  pay_statement: { restricted_pay_select: f("app_can_read_pay", "SELECT"), restricted_pay_insert: f("app_can_write_pay", "INSERT"), restricted_pay_update: f("app_can_write_pay", "UPDATE"), restricted_pay_delete: f("app_can_write_pay", "DELETE") },
  pay_statement_line: { restricted_pay_select: f("app_can_read_pay", "SELECT"), restricted_pay_insert: f("app_can_write_pay", "INSERT"), restricted_pay_delete: f("app_can_write_pay", "DELETE") },
  // Teacher contact details (#177)
  teacher_contact: { restricted_teacher_contact_select: f("app_can_read_teacher_contact", "SELECT"), restricted_teacher_contact_insert: f("app_can_write_teacher_contact", "INSERT"), restricted_teacher_contact_update: f("app_can_write_teacher_contact", "UPDATE") },
  // The center's own student fields (#172)
  custom_field_definition: { restricted_custom_field_select: f("app_can_read_custom_field", "SELECT"), restricted_custom_field_insert: f("app_current_role", "INSERT"), restricted_custom_field_update: f("app_current_role", "UPDATE") },
  // Commission and sales figures
  commission_line: { restricted_commission_select: f("app_can_read_commission", "SELECT"), restricted_commission_insert: f("app_can_write_commission", "INSERT"), restricted_commission_update: f("app_can_write_commission", "UPDATE") },
  commission_rule: { restricted_commission_select: f("app_can_read_commission_rule", "SELECT") },
  commission_statement: { restricted_commission_select: f("app_can_read_commission", "SELECT"), restricted_commission_insert: f("app_can_write_commission", "INSERT"), restricted_commission_update: f("app_can_write_commission", "UPDATE") },
  sales_target: { restricted_commission_select: f("app_can_read_commission", "SELECT") },
  // Promotions (restricted like list prices)
  promotion: { restricted_promotion_select: f("app_can_read_promotion", "SELECT"), restricted_promotion_insert: f("app_current_role", "INSERT"), restricted_promotion_update: f("app_can_manage_promotion", "UPDATE"), restricted_promotion_delete: f("app_can_manage_promotion", "DELETE") },
  promotion_branch: { restricted_promotion_select: f("app_current_role", "SELECT"), restricted_promotion_insert: f("app_can_manage_promotion", "INSERT"), restricted_promotion_delete: f("app_can_manage_promotion", "DELETE") },
  promotion_course: { restricted_promotion_select: f("promotion p", "SELECT") /* inherits the parent promotion's policies */, restricted_promotion_insert: f("app_can_manage_promotion", "INSERT"), restricted_promotion_delete: f("app_can_manage_promotion", "DELETE") },
  // Students, guardians and imports (minors' data)
  student: { restricted_student_records: f("app_can_see_student_records", "ALL") },
  guardian: { restricted_student_records: f("app_can_see_student_records", "ALL") },
  student_guardian: { restricted_student_records: f("app_can_see_student_records", "ALL") },
  consent_record: { restricted_student_records: f("app_can_see_student_records", "ALL") },
  import_job: { restricted_import_kind: f("app_can_use_import_kind", "ALL") },
  import_mapping: { restricted_import_kind: f("app_can_use_import_kind", "ALL") },
  import_row: { restricted_import_kind: f("app_can_use_import_kind", "ALL") },
  waiting_list_entry: { restricted_student_records: f("app_can_see_student_records", "SELECT") },
  enrolment: { restricted_student_records_insert: f("app_can_see_student_records", "INSERT"), restricted_student_records_update: f("app_can_see_student_records", "UPDATE"), restricted_student_records_delete: f("app_can_see_student_records", "DELETE") },
  // Identity
  portal_account: { restricted_portal_identity: f("app_current_actor_type", "ALL") },
  portal_account_student: { restricted_portal_identity: f("app_current_actor_type", "ALL") },
  user_credential: { restricted_credential: f("app_current_user_id", "ALL") },
};
function f(helper: string, ...cmds: string[]): Family {
  return { helper, cmds };
}

/** Restricted figures whose read policy does not follow the restricted_* naming: table -> [SELECT policy, helper]. */
const NAMED_OTHERWISE: Record<string, [policy: string, helper: string]> = {
  commission_accrual_job: ["commission_accrual_job_select", "app_can_read_tuition"],
  discount_request: ["discount_request_select", "app_can_read_discount_request"],
  payroll_period: ["payroll_period_select", "app_can_read_payroll_period"],
  referral: ["referral_select", "app_can_read_tuition"],
  voucher: ["voucher_select", "app_can_read_tuition"],
};

/** Tables with a money column (*_vnd) that is not a restricted figure, with the reason. */
const MONEY_NOT_RESTRICTED: Record<string, string> = {
  message: "cost of sending a message, not tuition, pay or commission",
  staff_message: "cost of sending a message, not tuition, pay or commission",
};

/** Commands the app role holds on a pinned table without a role policy, with the reason. */
const OPEN_COMMANDS: Record<string, string> = {
  "enrolment SELECT": "teachers and HR read rosters; prices live in enrolment_price (0006)",
};

/** Tables whose restrictive policy is named differently (audit log: entries carrying tuition, pay or commission figures). */
const OTHER_RESTRICTIVE = { audit_log: "audit_log_restricted_read" };

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

async function rows<R>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<R[]> {
  return (await db.execute(query)) as unknown as R[];
}

type Pol = { tablename: string; policyname: string; permissive: string; cmd: string; qual: string | null; with_check: string | null };
async function policies(): Promise<Pol[]> {
  return rows<Pol>(
    owner.db,
    sql`select tablename, policyname, permissive, cmd, qual, with_check from pg_policies
        where schemaname = 'public' order by tablename, policyname`,
  );
}

describe("restricted tables carry their restrictive role policy", () => {
  it("every table with a restricted_* policy is pinned here, and every pinned table still has one", async () => {
    const found = new Set((await policies()).filter((p) => p.policyname.startsWith("restricted_")).map((p) => p.tablename));
    expect([...found].sort()).toEqual(Object.keys(RESTRICTED).sort());
  });

  it("every restricted table has RLS enabled and forced", async () => {
    const bad = await tablesWithoutForcedRls(owner.db);
    const wanted = [RESTRICTED, NAMED_OTHERWISE, OTHER_RESTRICTIVE].flatMap((m) => Object.keys(m));
    expect(bad.filter((t) => wanted.includes(t))).toEqual([]);
  });

  it.each(Object.entries(RESTRICTED))("%s", async (table, expected) => {
    const mine = (await policies()).filter((p) => p.tablename === table);
    for (const [name, { helper, cmds }] of Object.entries(expected)) {
      const p = mine.find((x) => x.policyname === name);
      expect(p, `${table}.${name} is missing`).toBeDefined();
      // RESTRICTIVE: ANDed with the tenant and branch policies, so it can only narrow access.
      expect(p!.permissive, `${table}.${name} must be RESTRICTIVE`).toBe("RESTRICTIVE");
      expect(cmds.includes(p!.cmd), `${table}.${name} covers ${p!.cmd}, expected one of ${cmds}`).toBe(true);
      expect(`${p!.qual ?? ""} ${p!.with_check ?? ""}`, `${table}.${name} must call ${helper}`).toContain(helper);
    }
  });

  it.each(Object.entries(NAMED_OTHERWISE))("%s (own policy name)", async (table, [name, helper]) => {
    const p = (await policies()).find((x) => x.tablename === table && x.policyname === name);
    expect(p?.permissive).toBe("RESTRICTIVE");
    expect(p?.cmd).toBe("SELECT");
    expect(p?.qual).toContain(helper);
  });

  // Independent of policy names: a new table with amounts and no role policy at all fails here.
  it("every table with a money column is pinned as restricted or listed with a reason", async () => {
    const found = await rows<{ t: string }>(
      owner.db,
      sql`select distinct c.relname as t from pg_class c join pg_attribute a on a.attrelid = c.oid
          where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'p') and not a.attisdropped
            and a.attname like '%\\_vnd'`,
    );
    expect(found.length).toBeGreaterThan(15);
    const known = [RESTRICTED, NAMED_OTHERWISE, MONEY_NOT_RESTRICTED].flatMap((m) => Object.keys(m));
    expect(found.map((r) => r.t).filter((t) => !known.includes(t))).toEqual([]);
  });

  it("every command the app role holds on a restricted table has a restrictive policy", async () => {
    const tables = sql.join([...Object.keys(RESTRICTED), ...Object.keys(NAMED_OTHERWISE)].map((t) => sql`${t}`), sql`, `);
    const gaps = await rows<{ gap: string }>(
      owner.db,
      sql`select c.relname || ' ' || x.cmd as gap
          from pg_class c cross join (values ('SELECT'), ('INSERT'), ('UPDATE'), ('DELETE')) x(cmd)
          where c.relnamespace = 'public'::regnamespace and c.relname in (${tables})
            and (has_table_privilege('iem_app', c.oid, x.cmd)
                 or (x.cmd <> 'DELETE' and has_any_column_privilege('iem_app', c.oid, x.cmd)))
            and not exists (
              select 1 from pg_policies p
              where p.schemaname = 'public' and p.tablename = c.relname and p.permissive = 'RESTRICTIVE'
                and p.cmd in (x.cmd, 'ALL') and p.roles && array['public', 'iem_app']::name[])
          order by 1`,
    );
    expect(gaps.map((g) => g.gap)).toEqual(Object.keys(OPEN_COMMANDS));
  });

  it("audit_log keeps its restricted-read policy (figures of tuition, pay and commission)", async () => {
    const p = (await policies()).find((x) => x.tablename === "audit_log" && x.policyname === OTHER_RESTRICTIVE.audit_log);
    expect(p?.permissive).toBe("RESTRICTIVE");
    expect(p?.cmd).toBe("SELECT");
  });

  it("the app role is neither superuser nor BYPASSRLS, and owns no table", async () => {
    const [r] = await rows<{ rolsuper: boolean; rolbypassrls: boolean }>(
      owner.db,
      sql`select rolsuper, rolbypassrls from pg_roles where rolname = 'iem_app'`,
    );
    expect(r).toEqual({ rolsuper: false, rolbypassrls: false });
    const owned = await rows<{ tablename: string }>(owner.db, sql`select tablename from pg_tables where schemaname = 'public' and tableowner = 'iem_app'`);
    expect(owned).toEqual([]);
  });
});

describe("restricted helpers refuse the roles roles.md denies (branch 1 of the first seed center)", () => {
  const ROLES: StaffRole[] = ["owner", "branch_manager", "accountant", "sales", "hr", "teacher"];
  const userOf = (role: StaffRole) => A.users.find((u) => u.role === role)!;
  const branchOf = (role: StaffRole) => userOf(role).branchIds[0] ?? A.branches[0].id;

  async function ask(role: StaffRole, query: (branchId: string, userId: string) => ReturnType<typeof sql>): Promise<boolean> {
    const u = userOf(role);
    const pre: RequestContext = { tenantId: A.id, userId: u.id, role, branchIds: [] };
    const branchIds = await withTenant(pre, (tx) => allowedBranchIds(tx, u.id, role), app.db);
    const ctx: RequestContext = { tenantId: A.id, userId: u.id, role, branchIds };
    const [r] = await withTenant(ctx, (tx) => rows<{ ok: boolean }>(tx, query(branchOf(role), u.id)), app.db);
    return r.ok;
  }

  // Expected from docs/specs/roles.md (table at the top and the tuition, teacher pay and commission notes).
  const EXPECT: Record<string, { sql: (b: string, u: string) => ReturnType<typeof sql>; allowed: StaffRole[] }> = {
    "read tuition": { sql: (b) => sql`select app_can_read_tuition(${b}::uuid) as ok`, allowed: ["owner", "branch_manager", "accountant", "sales"] },
    "read teacher pay (no teacher row)": { sql: (b) => sql`select app_can_read_pay(${b}::uuid, null) as ok`, allowed: ["owner", "branch_manager", "accountant", "hr"] },
    "write teacher pay": { sql: (b) => sql`select app_can_write_pay(${b}::uuid) as ok`, allowed: ["owner", "accountant", "hr"] },
    "read commission of someone else": {
      sql: (b) => sql`select app_can_read_commission(${b}::uuid, gen_random_uuid()) as ok`,
      allowed: ["owner", "branch_manager", "accountant"],
    },
    // #177 (issue "Roles allowed / denied", defaults row 41).
    "import teachers": { sql: (b) => sql`select app_can_use_import_kind('teachers', ${b}::uuid) as ok`, allowed: ["owner", "branch_manager", "hr"] },
    "import rooms": { sql: (b) => sql`select app_can_use_import_kind('rooms', ${b}::uuid) as ok`, allowed: ["owner", "branch_manager"] },
    "import classes": { sql: (b) => sql`select app_can_use_import_kind('classes', ${b}::uuid) as ok`, allowed: ["owner", "branch_manager", "sales"] },
    "read own commission": { sql: (b, u) => sql`select app_can_read_commission(${b}::uuid, ${u}::uuid) as ok`, allowed: ["owner", "branch_manager", "accountant", "sales"] },
  };

  for (const [what, { sql: q, allowed }] of Object.entries(EXPECT)) {
    it.each(ROLES)(`${what}: %s`, async (role) => {
      expect(await ask(role, q)).toBe(allowed.includes(role));
    });
  }

  it("a branch the user does not hold is refused even for a role that may read", async () => {
    const bm = userOf("branch_manager");
    const other = A.branches.find((b) => !bm.branchIds.includes(b.id))!;
    const ok = await ask("branch_manager", () => sql`select app_can_read_tuition(${other.id}::uuid) as ok`);
    expect(ok).toBe(false);
  });
});

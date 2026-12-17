// Referrals (issue #149): the referral service against the seeded database as the APP role (iem_app). Every test
// runs in a transaction that is rolled back; guardians, students, enrolments and payments are made inside them
// (generated, obviously fake). FEATURE_REFERRALS is on (the env module is mocked).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { changeReferringGuardian, getLeadReferral, listReferrals, recordReferral, removeReferral, searchReferrers } from "@/features/referrals/service";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

vi.mock("@/lib/env", () => ({ env: () => ({ FEATURE_REFERRALS: "on" }) }));

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const userOf = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): RequestContext & { userId: string; role: StaffRole; branchIds: string[] } => ({
  tenantId: A.id,
  userId: userOf(role).id,
  role,
  branchIds: role === "owner" ? [B1, B2] : userOf(role).branchIds,
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const SALES = userOf("sales").id; // branch 2 only
const LEAD2 = A.records.growth.referrals.find((r) => r.branchId === B2)!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(role: StaffRole, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    ctx(role),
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
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const setting = (tx: Tx, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
const audits = (tx: Tx, action: string) => rows<{ entity_id: string | null; data: Record<string, unknown> }>(tx, sql`select entity_id, data from audit_log where action = ${action} order by id`);
const refused = async (p: Promise<unknown>) => expect(p).rejects.toBeInstanceOf(ForbiddenError);

async function newGuardian(tx: Tx, name = "Phụ huynh mẫu (FAKE)"): Promise<string> {
  const phone = "09" + String(Math.floor(Math.random() * 1e8)).padStart(8, "0");
  const [g] = await rows<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, ${name}, ${phone}) returning id`);
  return g.id;
}
async function newStudent(tx: Tx, branchId: string, guardianId: string): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, date_of_birth)
    values (${id}, ${A.id}, ${branchId}, ${"GT-" + id.slice(0, 8)}, 'enrolled', 'Học viên mẫu (FAKE)', (current_date - interval '9 years')::date)`);
  await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary) values (${A.id}, ${id}, ${guardianId}, 'mother', true)`);
  return id;
}
async function enrol(tx: Tx, studentId: string, branchId: string, salesperson: string | null): Promise<string> {
  const course = A.records.courses.find((c) => c.branchIds.includes(branchId))!;
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
        values (${A.id}, ${branchId}, ${studentId}, ${course.id}, '2027-03-01', ${course.sessionCount}, ${salesperson}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       select ${A.id}, ${branchId}, ${e.id}, 1, f.fee_vnd, f.fee_vnd
                         from enrolment x join course_fee f on f.tenant_id = x.tenant_id and f.course_id = x.course_id and f.branch_id = x.branch_id
                        where x.id = ${e.id}`);
  return e.id;
}
async function pay(tx: Tx, enrolmentId: string): Promise<void> {
  await tx.execute(sql`select * from app_record_payment(${enrolmentId}::uuid, 1000000::bigint, 'cash',
    ${new Date(Date.now() - 60_000).toISOString()}::timestamptz, null::text, true, ${randomUUID()}::uuid)`);
}
/** As the owner: the lead at branch 2 without its seed referral. */
const clearLead = (tx: Tx) => tx.execute(sql`delete from referral where student_id = ${LEAD2.studentId}`);
/** The lead's own guardians. */
const ownGuardians = (tx: Tx) => rows<{ guardian_id: string }>(tx, sql`select guardian_id from student_guardian where student_id = ${LEAD2.studentId}`);

describe("recordReferral (AC1)", () => {
  it("sales of the branch records the referrer; the audit entry holds ids only", async () => {
    await inRollback("owner", async (tx) => {
      await clearLead(tx);
      const guardianId = await newGuardian(tx);
      await as(tx, ctx("sales"));
      const r = await recordReferral({ tx }, ctx("sales"), { studentId: LEAD2.studentId, referringGuardianId: guardianId });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const [row] = await rows<Record<string, unknown>>(tx, sql`select branch_id, status, reward_kind, created_by from referral where id = ${r.data.id}`);
      expect(row).toMatchObject({ branch_id: B2, status: "recorded", reward_kind: null, created_by: SALES });
      const [a] = await audits(tx, "referral.recorded");
      expect(a.entity_id).toBe(r.data.id);
      expect(a.data).toEqual({ studentId: LEAD2.studentId, referringGuardianId: guardianId });
    });
  });

  it("answers referral.already_recorded for a second referrer, referral.own_guardian for the student's own parent", async () => {
    await inRollback("owner", async (tx) => {
      await clearLead(tx);
      const first = await newGuardian(tx);
      const second = await newGuardian(tx);
      const [own] = await ownGuardians(tx);
      expect(own).toBeTruthy();
      const bad = await recordReferral({ tx }, ctx("owner"), { studentId: LEAD2.studentId, referringGuardianId: own.guardian_id });
      expect(!bad.ok && bad.error.code).toBe("referral.own_guardian");
      expect((await recordReferral({ tx }, ctx("owner"), { studentId: LEAD2.studentId, referringGuardianId: first })).ok).toBe(true);
      const dup = await recordReferral({ tx }, ctx("owner"), { studentId: LEAD2.studentId, referringGuardianId: second });
      expect(!dup.ok && dup.error.code).toBe("referral.already_recorded");
    });
  });

  it("answers referral.already_paid once the student has paid, and not_found for an unknown student", async () => {
    await inRollback("owner", async (tx) => {
      await clearLead(tx);
      const guardianId = await newGuardian(tx);
      await pay(tx, await enrol(tx, LEAD2.studentId, B2, null));
      const r = await recordReferral({ tx }, ctx("owner"), { studentId: LEAD2.studentId, referringGuardianId: guardianId });
      expect(!r.ok && r.error.code).toBe("referral.already_paid");
      const none = await recordReferral({ tx }, ctx("owner"), { studentId: randomUUID(), referringGuardianId: guardianId });
      expect(!none.ok && none.error.code).toBe("not_found");
    });
  });

  it("HR and teachers get a ForbiddenError before anything is parsed; the accountant reads but cannot write; another branch's manager gets not_found", async () => {
    await inRollback("owner", async (tx) => {
      for (const role of ["hr", "teacher", "accountant"] as const) {
        await as(tx, ctx(role));
        await refused(recordReferral({ tx }, ctx(role), "not even an object"));
      }
      await as(tx, ctx("branch_manager")); // branch 1 only; the lead is at branch 2
      // Row security hides the lead of another branch: not_found, with no hint that it exists.
      const other = await recordReferral({ tx }, ctx("branch_manager"), { studentId: LEAD2.studentId, referringGuardianId: randomUUID() });
      expect(!other.ok && other.error.code).toBe("not_found");
    });
  });
});

describe("changeReferringGuardian and removeReferral", () => {
  it("changes the guardian with the version check, audits both guardians; a stale version is conflict.stale", async () => {
    await inRollback("owner", async (tx) => {
      await clearLead(tx);
      const [g1, g2] = [await newGuardian(tx), await newGuardian(tx)];
      const rec = await recordReferral({ tx }, ctx("owner"), { studentId: LEAD2.studentId, referringGuardianId: g1 });
      if (!rec.ok) throw new Error("not recorded");
      const [{ version }] = await rows<{ version: number }>(tx, sql`select version from referral where id = ${rec.data.id}`);
      const stale = await changeReferringGuardian({ tx }, ctx("owner"), { referralId: rec.data.id, referringGuardianId: g2, version: version + 5 });
      expect(!stale.ok && stale.error.code).toBe("conflict.stale");
      const [own] = await ownGuardians(tx);
      const mine = await changeReferringGuardian({ tx }, ctx("owner"), { referralId: rec.data.id, referringGuardianId: own.guardian_id, version });
      expect(!mine.ok && mine.error.code).toBe("referral.own_guardian");
      const ok = await changeReferringGuardian({ tx }, ctx("sales"), { referralId: rec.data.id, referringGuardianId: g2, version });
      expect(ok.ok && ok.data.version).toBe(version + 1);
      const [a] = await audits(tx, "referral.guardian_changed");
      expect(a.data).toEqual({ studentId: LEAD2.studentId, previousGuardianId: g1, referringGuardianId: g2, version: version + 1 });
    });
  });

  it("the owner or a branch manager removes a recorded referral; sales cannot (ForbiddenError); a rewarded one is final", async () => {
    await inRollback("owner", async (tx) => {
      await clearLead(tx);
      const g = await newGuardian(tx);
      const rec = await recordReferral({ tx }, ctx("owner"), { studentId: LEAD2.studentId, referringGuardianId: g });
      if (!rec.ok) throw new Error("not recorded");
      const [{ version }] = await rows<{ version: number }>(tx, sql`select version from referral where id = ${rec.data.id}`);
      await as(tx, ctx("sales"));
      await refused(removeReferral({ tx }, ctx("sales"), { referralId: rec.data.id, version }));
      await as(tx, ctx("owner"));
      const gone = await removeReferral({ tx }, ctx("owner"), { referralId: rec.data.id, version });
      expect(gone.ok).toBe(true);
      expect((await audits(tx, "referral.removed"))[0].entity_id).toBe(rec.data.id);
      expect((await rows(tx, sql`select 1 from referral where id = ${rec.data.id}`)).length).toBe(0);
    });
    await inRollback("owner", async (tx) => {
      await clearLead(tx);
      const g = await newGuardian(tx);
      const rec = await recordReferral({ tx }, ctx("owner"), { studentId: LEAD2.studentId, referringGuardianId: g });
      if (!rec.ok) throw new Error("not recorded");
      await pay(tx, await enrol(tx, LEAD2.studentId, B2, null));
      await as(tx, SYSTEM);
      await tx.execute(sql`select * from app_referral_reward_pending(100::integer)`);
      await as(tx, ctx("owner"));
      const [{ version }] = await rows<{ version: number }>(tx, sql`select version from referral where id = ${rec.data.id}`);
      const change = await changeReferringGuardian({ tx }, ctx("owner"), { referralId: rec.data.id, referringGuardianId: await newGuardian(tx), version });
      expect(!change.ok && change.error.code).toBe("referral.rewarded_final");
      const del = await removeReferral({ tx }, ctx("owner"), { referralId: rec.data.id, version });
      expect(!del.ok && del.error.code).toBe("referral.rewarded_final");
    });
  });
});

describe("listReferrals and getLeadReferral (AC3)", () => {
  it("a rewarded referral shows its reward, the voucher and the task assignee; the flags follow the role", async () => {
    await inRollback("owner", async (tx) => {
      await setting(tx, "referrals.reward_kind", "discount");
      await setting(tx, "referrals.reward_discount_vnd", 250_000);
      await clearLead(tx);
      const family = await newGuardian(tx, "Gia đình giới thiệu (FAKE)");
      await enrol(tx, await newStudent(tx, B2, family), B2, SALES);
      const rec = await recordReferral({ tx }, ctx("owner"), { studentId: LEAD2.studentId, referringGuardianId: family });
      if (!rec.ok) throw new Error("not recorded");
      const before = await listReferrals({ tx }, ctx("owner"), { status: "recorded" });
      expect(before.ok && before.data.items.find((i) => i.id === rec.data.id)).toMatchObject({ status: "recorded", reward: null, canChangeGuardian: true, canRemove: true });
      await pay(tx, await enrol(tx, LEAD2.studentId, B2, null));
      await as(tx, SYSTEM);
      await tx.execute(sql`select * from app_referral_reward_pending(100::integer)`);
      await as(tx, ctx("owner"));
      const owner = await listReferrals({ tx }, ctx("owner"), { branchId: B2, status: "rewarded" });
      if (!owner.ok) throw new Error(owner.error.code);
      const item = owner.data.items.find((i) => i.id === rec.data.id)!;
      expect(item).toMatchObject({ status: "rewarded", branchId: B2, canChangeGuardian: false, canRemove: false });
      expect(item.referrer).toEqual({ guardianId: family, fullName: "Gia đình giới thiệu (FAKE)" });
      expect(item.referredStudent.id).toBe(LEAD2.studentId);
      expect(item.reward).toMatchObject({ kind: "discount", valueVnd: 250_000, voucherUsed: false });
      expect(item.reward?.voucherCode).toMatch(/^GT-[0-9A-F]{10}$/);
      expect(item.reward?.voucherExpiresOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(item.taskId).toBeTruthy();
      expect(item.taskAssigneeName).toBeTruthy();
      expect(owner.data.pageSize).toBe(50);
      // The accountant reads (and changes nothing); sales read their own branch.
      await as(tx, ctx("accountant"));
      const acc = await listReferrals({ tx }, ctx("accountant"), {});
      expect(acc.ok && acc.data.items.every((i) => !i.canChangeGuardian && !i.canRemove)).toBe(true);
      await as(tx, ctx("sales"));
      const sales = await listReferrals({ tx }, ctx("sales"), {});
      expect(sales.ok && sales.data.items.every((i) => i.branchId === B2)).toBe(true);
      expect(sales.ok && sales.data.branches.map((b) => b.id)).toEqual([B2]);
      const view = await getLeadReferral({ tx }, ctx("sales"), LEAD2.studentId);
      expect(view.ok && view.data).toMatchObject({ canRecord: false, studentHasPaid: true });
    });
  });

  it("one audit entry per list view with counts and a filtered flag, never a name; HR and teachers are refused", async () => {
    await inRollback("owner", async (tx) => {
      const r = await listReferrals({ tx }, ctx("owner"), { status: "recorded" });
      expect(r.ok).toBe(true);
      const [a] = await audits(tx, "referral.list_viewed");
      expect(a.data).toEqual({ rows: r.ok ? r.data.items.length : -1, filtered: true });
      for (const role of ["hr", "teacher"] as const) {
        await as(tx, ctx(role));
        await refused(listReferrals({ tx }, ctx(role), { page: "x" }));
        await refused(getLeadReferral({ tx }, ctx(role), LEAD2.studentId));
        await refused(searchReferrers({ tx }, ctx(role), { studentId: LEAD2.studentId, query: "ab" }));
      }
    });
  });

  it("a lead without a referral can record one while unpaid; a page past the end is empty with the total", async () => {
    await inRollback("owner", async (tx) => {
      await clearLead(tx);
      await as(tx, ctx("sales"));
      const mine = await getLeadReferral({ tx }, ctx("sales"), LEAD2.studentId);
      expect(mine.ok && mine.data).toEqual({ referral: null, canRecord: true, studentHasPaid: false });
      await as(tx, ctx("owner"));
      const far = await listReferrals({ tx }, ctx("owner"), { page: 9999 });
      expect(far.ok && far.data.items).toEqual([]);
      expect(far.ok && far.data.total).toBeGreaterThan(0);
    });
  });
});

describe("searchReferrers", () => {
  it("finds a family by name (escaped wildcards) under row security and never the student's own parents", async () => {
    await inRollback("owner", async (tx) => {
      await clearLead(tx);
      const name = `Gia Đình Tìm Kiếm ${randomUUID().slice(0, 6)} (FAKE)`;
      const g = await newGuardian(tx, name);
      await newStudent(tx, B2, g);
      const found = await searchReferrers({ tx }, ctx("owner"), { studentId: LEAD2.studentId, query: name.slice(0, 22) });
      expect(found.ok && found.data.map((o) => o.guardianId)).toContain(g);
      expect(found.ok && found.data.find((o) => o.guardianId === g)?.children).toHaveLength(1);
      const wildcard = await searchReferrers({ tx }, ctx("owner"), { studentId: LEAD2.studentId, query: "%%" });
      expect(wildcard.ok && wildcard.data).toEqual([]);
      const [own] = await ownGuardians(tx);
      const [ownName] = await rows<{ full_name: string }>(tx, sql`select full_name from guardian where id = ${own.guardian_id}`);
      const mine = await searchReferrers({ tx }, ctx("owner"), { studentId: LEAD2.studentId, query: ownName.full_name });
      expect(mine.ok && mine.data.map((o) => o.guardianId)).not.toContain(own.guardian_id);
      const short = await searchReferrers({ tx }, ctx("owner"), { studentId: LEAD2.studentId, query: "a" });
      expect(!short.ok && short.error.code).toBe("validation.invalid");
    });
  });

  it("an exact phone finds the family at any branch (children's names only where visible) and audits the lookup without the phone", async () => {
    await inRollback("owner", async (tx) => {
      const g = await newGuardian(tx, "Gia đình cơ sở khác (FAKE)");
      await newStudent(tx, B1, g);
      const [{ phone }] = await rows<{ phone: string }>(tx, sql`select phone from guardian where id = ${g}`);
      await as(tx, ctx("sales")); // branch 2 only
      const found = await searchReferrers({ tx }, ctx("sales"), { studentId: LEAD2.studentId, query: phone });
      expect(found.ok && found.data).toHaveLength(1);
      if (!found.ok) return;
      expect(found.data[0]).toMatchObject({ guardianId: g, fullName: "Gia đình cơ sở khác (FAKE)" });
      expect(found.data[0].children).toHaveLength(1);
      expect(found.data[0].children[0].fullName).toBeNull(); // the child studies at branch 1
      const [a] = await audits(tx, "student.parent_looked_up");
      expect(JSON.stringify(a.data)).not.toContain(phone);
    });
  });
});

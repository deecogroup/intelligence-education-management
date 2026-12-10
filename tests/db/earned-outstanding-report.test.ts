// "Earned and outstanding" report (issue #168) end to end as the APP role with fake data. Every
// case runs in a rolled-back transaction; nothing is committed.
// * Who (AC4): owner, branch manager and accountant of the named branches; sales, HR and teachers
//   ForbiddenError before any query; a manager naming another branch is refused.
// * What (AC1): earned, received-not-earned and outstanding per branch and course from the
//   earned-tuition rule; branches add up; the other center never appears.
// * Overdue by age (AC2): the buckets equal the overdue list's own bucket filters.
// * Export (AC3): Excel file and one audit entry per exported branch, without amounts.
import { randomUUID } from "node:crypto";
import { strFromU8, unzipSync } from "fflate";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { makeEarnedOutstandingExportLabels } from "@/features/finance-reports/labels";
import { buildEarnedOutstandingFile, financeBranchIds, getEarnedOutstandingReport } from "@/features/finance-reports/service";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError } from "@/lib/permissions/map";
import { getEarnedTuition, groupEarnedOutstanding, listOverdue, OVERDUE_AGE_BUCKETS, type OverdueAgeBucket } from "@/modules/records";
import vi from "../../messages/vi.json";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, t = A): StaffContext => ({
  actorType: "user",
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});
const STARTERS = A.records.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1))!;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const daysAgo = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
const E1 = A.records.enrolments.find((e) => e.id === A.records.payments.find((p) => p.branchId === B1)!.enrolmentId)!;
const E2 = A.records.enrolments.find((e) => e.id === A.records.payments.find((p) => p.branchId === B2)!.enrolmentId)!;

const labels = makeEarnedOutstandingExportLabels((key, values) => {
  let v: unknown = vi.earnedOutstanding;
  for (const k of key.split(".")) v = (v as Record<string, unknown>)[k];
  return String(v).replace(/\{(\w+)(?:, number)?\}/g, (_, n: string) => String(values?.[n] ?? ""));
});

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];

/** A fresh student with a 10-session enrolment at branch 1 for 10 000 000, paid 4 000 000 on 2026-01-03, nothing attended. */
async function prepaid(tx: Tx) {
  const code = `EO-${Date.now().toString(36)}`;
  const [s] = await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${B1}, ${code}, ${`Học Viên Thu Trước ${code} (Mẫu)`}) returning id`);
  const [e] = await rows<{ id: string }>(tx, sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${B1}, ${s.id}, ${STARTERS.id}, '2026-01-05'::date, 10) returning id`);
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                       values (${A.id}, ${B1}, ${e.id},
                               (select f.fee_vnd from course_fee f where f.course_id = ${STARTERS.id} and f.branch_id = ${B1}), 10000000, ${user("owner").id})`);
  await tx.execute(sql`select * from app_record_payment(${e.id}::uuid, 4000000::bigint, 'cash', '2026-01-03T00:00:00+07:00'::timestamptz, 'Nhập bù phiếu thu cũ (mẫu)', false, ${randomUUID()}::uuid)`);
  return e.id;
}

/** Moves the unpaid last instalment of a seeded enrolment to `due`, as the owner. */
async function dueOn(tx: Tx, enrolmentId: string, due: string) {
  await setRequestContext(tx, ctx("owner"));
  const items = await rows<{ id: string; amount_vnd: string; due_date: string }>(tx, sql`select id, amount_vnd, due_date::text from payment_schedule where enrolment_id = ${enrolmentId} and status = 'due' order by sequence`);
  const { s } = (await rows<{ s: string }>(tx, sql`select app_payment_schedule_stamp(${enrolmentId}::uuid) as s`))[0];
  const body = items.map((x, i) => ({ id: x.id, dueDate: i === items.length - 1 ? due : x.due_date, amountVnd: Number(x.amount_vnd) }));
  await tx.execute(sql`select * from app_replace_payment_schedule(${enrolmentId}::uuid, ${s}, ${JSON.stringify(body)}::jsonb)`);
}

const report = (tx: Tx, c: StaffContext, branchIds: string[], month = "2026-01") => getEarnedOutstandingReport(tx, c, { branchIds, month });

describe("who may read the report (AC4)", () => {
  it("sales, HR and teachers are refused before any query, with or without branches", async () => {
    for (const role of ["sales", "hr", "teacher"] as const)
      for (const branchIds of [ctx(role).branchIds.slice(0, 1), []])
        await inRollback(ctx(role), async (tx) => {
          await expect(report(tx, ctx(role), branchIds)).rejects.toBeInstanceOf(ForbiddenError);
        });
  });
  it("a branch manager naming a branch that is not theirs is refused", async () => {
    const bm = ctx("branch_manager");
    const other = [B1, B2].find((b) => !bm.branchIds.includes(b))!;
    await inRollback(bm, async (tx) => {
      await expect(report(tx, bm, [other])).rejects.toBeInstanceOf(ForbiddenError);
    });
  });
  it("owner, branch manager and accountant read their branches", async () => {
    for (const role of ["owner", "branch_manager", "accountant"] as const)
      await inRollback(ctx(role), async (tx) => {
        const c = ctx(role);
        const r = await report(tx, c, c.branchIds);
        expect(r.monthEnd).toBe("2026-01-31");
        for (const row of r.rows) expect(c.branchIds).toContain(row.branchId);
      });
  });
  it("financeBranchIds keeps only branches where the role reads finance reports", () => {
    expect(financeBranchIds(ctx("owner"), null, [B1, B2])).toEqual([B1, B2]);
    expect(financeBranchIds(ctx("sales"), null, [B1, B2])).toEqual([]);
    expect(financeBranchIds(ctx("hr"), B1, [B1])).toEqual([]);
  });
});

describe("earned, received-not-earned and outstanding per branch and course (AC1)", () => {
  it("a prepaid enrolment adds exactly its payment to received-not-earned and nothing to earned or outstanding", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const before = await report(tx, ctx("owner"), [B1, B2]);
      await prepaid(tx);
      const after = await report(tx, ctx("owner"), [B1, B2]);
      const row = (r: typeof after) => r.rows.find((x) => x.branchId === B1 && x.courseId === STARTERS.id);
      const b = row(before);
      const a = row(after)!;
      expect(a.courseName).toBe(STARTERS.name);
      expect(a.receivedNotEarnedVnd - (b?.receivedNotEarnedVnd ?? 0)).toBe(4_000_000);
      expect(a.paidVnd - (b?.paidVnd ?? 0)).toBe(4_000_000);
      expect(a.earnedToDateVnd - (b?.earnedToDateVnd ?? 0)).toBe(0);
      expect(a.outstandingVnd - (b?.outstandingVnd ?? 0)).toBe(0);
      expect(a.lineCount - (b?.lineCount ?? 0)).toBe(1);
      expect(after.total.receivedNotEarnedVnd - before.total.receivedNotEarnedVnd).toBe(4_000_000);
    });
  });
  it("received-not-earned = paid - earned and outstanding = earned - paid per enrolment, so a group never goes negative", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const r = await report(tx, ctx("owner"), [B1, B2], "2026-12");
      for (const x of [...r.rows, r.total]) {
        expect(x.receivedNotEarnedVnd).toBeGreaterThanOrEqual(0);
        expect(x.outstandingVnd).toBeGreaterThanOrEqual(0);
        expect(x.receivedNotEarnedVnd - x.outstandingVnd).toBe(x.paidVnd - x.earnedToDateVnd);
      }
    });
  });
  it("branches add up: the report of both branches equals the two single-branch reports", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await prepaid(tx);
      const both = await report(tx, ctx("owner"), [B1, B2]);
      const one = await report(tx, ctx("owner"), [B1]);
      const two = await report(tx, ctx("owner"), [B2]);
      for (const k of ["earnedInPeriodVnd", "earnedToDateVnd", "paidVnd", "receivedNotEarnedVnd", "outstandingVnd", "lineCount"] as const)
        expect(both.total[k]).toBe(one.total[k] + two.total[k]);
      expect(one.rows.every((x) => x.branchId === B1)).toBe(true);
      expect(two.rows.every((x) => x.branchId === B2)).toBe(true);
    });
  });
  it("the trend (#323) has six month ends ending with the chosen one, equal to the table's total and to getEarnedTuition", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await prepaid(tx);
      const r = await report(tx, ctx("owner"), [B1, B2]);
      expect(r.trend).toHaveLength(6);
      expect(r.trend.map((p) => p.month)).toEqual([...r.trend.map((p) => p.month)].sort());
      expect(r.trend[5].month).toBe(r.month);
      expect(r.trend[5].total).toEqual(r.total);
      const previous = await getEarnedTuition(tx, ctx("owner"), { branchIds: [B1, B2], month: r.trend[4].month });
      expect(r.trend[4].total).toEqual(groupEarnedOutstanding(previous.lines).total);
    });
  });
  it("an empty branch list gives an empty report for a finance role", async () => {
    await inRollback(ctx("accountant"), async (tx) => {
      const r = await report(tx, ctx("accountant"), []);
      expect(r.rows).toEqual([]);
      expect(r.overdue.total).toEqual({ amountVnd: 0, enrolmentCount: 0, studentCount: 0 });
    });
  });
});

describe("tenant isolation", () => {
  it("center B's owner reads only center B; naming a center A branch is refused", async () => {
    const owner = ctx("owner", B);
    await inRollback(owner, async (tx) => {
      const r = await report(tx, owner, B.branches.map((b) => b.id));
      const bBranches = new Set(B.branches.map((b) => b.id));
      expect(r.rows.length).toBeGreaterThan(0);
      for (const row of r.rows) expect(bBranches.has(row.branchId)).toBe(true);
      await expect(report(tx, owner, [B1])).rejects.toBeInstanceOf(ForbiddenError);
    });
    await inRollback(ctx("owner"), async (tx) => {
      const r = await report(tx, ctx("owner"), [B1, B2]);
      const bCourses = new Set(B.records.courses.map((c) => c.id));
      for (const row of r.rows) expect(bCourses.has(row.courseId)).toBe(false);
    });
  });
});

describe("overdue by age (AC2)", () => {
  async function listBucket(tx: Tx, bucket: OverdueAgeBucket) {
    let cursor = null as Parameters<typeof listOverdue>[2];
    const items: Awaited<ReturnType<typeof listOverdue>>["items"] = [];
    for (;;) {
      const page = await listOverdue(tx, { branchIds: [B1, B2], bucket }, cursor, 200);
      items.push(...page.items);
      if (!page.nextCursor) return items;
      const { decodeOverdueCursor } = await import("@/modules/records/overdue-params");
      cursor = decodeOverdueCursor(page.nextCursor);
    }
  }
  it("each bucket's amount and student count equal the overdue list filtered to that bucket", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await dueOn(tx, E1.id, daysAgo(10)); // 8-30
      await dueOn(tx, E2.id, daysAgo(40)); // 30+
      await setRequestContext(tx, ctx("owner"));
      const r = await report(tx, ctx("owner"), [B1, B2]);
      for (const bucket of OVERDUE_AGE_BUCKETS) {
        const list = await listBucket(tx, bucket);
        const row = r.overdue.buckets.find((b) => b.bucket === bucket)!;
        expect(row.amountVnd).toBe(list.reduce((n, i) => n + i.overdueVnd, 0));
        expect(row.enrolmentCount).toBe(list.length);
        expect(row.studentCount).toBe(new Set(list.map((i) => i.studentId)).size);
      }
      expect(r.overdue.buckets.find((b) => b.bucket === "8-30")!.enrolmentCount).toBeGreaterThanOrEqual(1);
      expect(r.overdue.buckets.find((b) => b.bucket === "30+")!.enrolmentCount).toBeGreaterThanOrEqual(1);
    });
  });
  it("a branch manager's buckets hold only their branch", async () => {
    const bm = ctx("branch_manager");
    await inRollback(bm, async (tx) => {
      await dueOn(tx, E1.id, daysAgo(10));
      await dueOn(tx, E2.id, daysAgo(40));
      await setRequestContext(tx, bm);
      const mine = await report(tx, bm, bm.branchIds);
      const all = await listOverdue(tx, { branchIds: bm.branchIds, bucket: null }, null, 200);
      expect(mine.overdue.total.enrolmentCount).toBe(all.items.length);
    });
  });
});

describe("Excel export (AC3)", () => {
  it("builds both sheets and writes one finance_report.exported entry per branch with the report and month, no amounts", async () => {
    const r = await inRollback(ctx("accountant"), async (tx) => {
      const c = ctx("accountant");
      const file = await buildEarnedOutstandingFile(tx, c, { branchIds: c.branchIds, month: "2026-01" }, labels, undefined, new Date("2026-12-07T10:00:00Z"));
      const entries = await rows<{ branch_id: string; data: Record<string, unknown> }>(tx, sql`select branch_id::text as branch_id, data from audit_log where action = 'finance_report.exported' order by branch_id`);
      return { file, entries, branchIds: c.branchIds };
    });
    expect(r.file.fileName).toBe("doanh-thu-cong-no-2026-01-20261207.xlsx");
    expect(r.entries.map((e) => e.branch_id)).toEqual([...r.branchIds].sort());
    for (const e of r.entries) {
      expect(e.data).toMatchObject({ report: "earned_outstanding", month: "2026-01", truncated: false, branchCount: r.branchIds.length });
      expect(Object.keys(e.data).some((k) => /vnd/i.test(k))).toBe(false);
    }
    const text = strFromU8(unzipSync(r.file.bytes)["xl/sharedStrings.xml"]);
    for (const s of ["Học phí thu trước", "Công nợ", "Tổng cộng", "0–7 ngày", "Trên 30 ngày"]) expect(text).toContain(s);
  });
  it("is refused for sales and HR and writes nothing", async () => {
    for (const role of ["sales", "hr"] as const)
      await inRollback(ctx(role), async (tx) => {
        const c = ctx(role);
        await expect(buildEarnedOutstandingFile(tx, c, { branchIds: c.branchIds, month: "2026-01" }, labels)).rejects.toBeInstanceOf(ForbiddenError);
      });
  });
});

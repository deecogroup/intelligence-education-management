// Renewal list, renewal actions and renewal rules (issue #127), against the seeded database as the
// APP role. Every case runs in a transaction that is rolled back; nothing is committed. Tenant A:
// the branch manager works at branch 1, sales at branch 2, the accountant, HR and teacher at both.
// New students are fake and made in-transaction; the daily sync is called as the system actor.
// Tests that insert an enrolment run `SET CONSTRAINTS enrolment_renewal_match IMMEDIATE` before
// asserting the renewal (the trigger is deferred to commit).
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { deleteRenewalRule, getRenewalRules, saveRenewalRule } from "@/features/renewals/rules";
import {
  linkRenewal,
  listRenewalCourses,
  listRenewalSalespeople,
  listRenewals,
  markRenewalLost,
  recordRenewalContact,
  reopenRenewal,
  updateRenewal,
  type ListRenewalsParams,
} from "@/features/renewals/service";
import { auditRenewalSync, countRenewalSync, runRenewalSync, syncRenewalsNow } from "@/features/renewals/sync";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const userId = (role: StaffRole) => user(role).id;
type Ctx = RequestContext & { tenantId: string; userId: string; role: StaffRole; branchIds: string[] };
const ctxOf = (role: StaffRole): Ctx => ({
  actorType: "user",
  tenantId: A.id,
  userId: userId(role),
  role,
  branchIds: role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds,
});
const SYSTEM: RequestContext = { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] };
const STARTERS = rec.courses.find((c) => c.billingUnit === "sessions" && c.branchIds.includes(B1) && c.branchIds.includes(B2))!;
const OTHER_B1 = rec.courses.find((c) => c.id !== STARTERS.id && c.branchIds.includes(B1))!;
const MONTHS_B2 = rec.courses.find((c) => c.billingUnit === "months")!;
const IN_100_DAYS = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date(Date.now() + 100 * 86_400_000));
const NOT_AT_B1 = rec.courses.find((c) => !c.branchIds.includes(B1))!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    ctxOf("owner"),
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
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
/** Switches the database context to the role and returns the context to pass to the service. */
const act = async (tx: Tx, role: StaffRole): Promise<Ctx> => {
  const c = ctxOf(role);
  await as(tx, c);
  return c;
};
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const one = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await rows<T>(tx, q))[0];
const matchNow = (tx: Tx) => tx.execute(sql`set constraints enrolment_renewal_match immediate`);
const forbidden = async (p: Promise<unknown>) => {
  await expect(p).rejects.toBeInstanceOf(ForbiddenError);
};
const params = (over: Partial<ListRenewalsParams> = {}): ListRenewalsParams => ({ branchId: null, status: "all", courseId: null, dueFrom: null, dueTo: null, ...over });

let seq = 0;
/** A new fake student of `branchId` with an enrolment of `courseId` (price included), as the owner. */
async function enrol(tx: Tx, branchId: string, courseId = STARTERS.id, over: { sessions?: number | null; studentId?: string; endDate?: string; startOffset?: number; salesperson?: string } = {}) {
  seq++;
  let sid = over.studentId;
  if (!sid) {
    const c = `RS-${seq}-${Date.now().toString(36)}`;
    sid = (await one<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${c}, ${`Học Viên Mẫu ${c}`}) returning id`)).id;
  }
  const sessions = over.sessions === undefined ? 3 : over.sessions;
  const e = await one<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, sessions_purchased, salesperson_user_id)
        values (${A.id}, ${branchId}, ${sid}, ${courseId}, (current_date + ${over.startOffset ?? seq}::integer), ${over.endDate ?? null}::date, ${sessions}, ${over.salesperson ?? userId("owner")}) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, list_price_vnd, agreed_price_vnd, created_by)
                       values (${A.id}, ${branchId}, ${e.id}, (select f.fee_vnd from course_fee f where f.course_id = ${courseId} and f.branch_id = ${branchId}),
                               (select f.fee_vnd from course_fee f where f.course_id = ${courseId} and f.branch_id = ${branchId}), ${userId("owner")})`);
  return { enrolmentId: e.id, studentId: sid };
}
/** The rule for the course at the branch: 3 sessions left (or `days` before the end), next course `next`. */
const rule = (tx: Tx, branchId: string, courseId: string, o: { left?: number | null; days?: number | null; next?: string | null } = {}) =>
  tx.execute(sql`insert into renewal_rule (tenant_id, branch_id, course_id, sessions_left_threshold, days_before_end, next_course_id)
                 values (${A.id}, ${branchId}, ${courseId}, ${o.left === undefined ? 3 : o.left}, ${o.days ?? null}, ${o.next ?? null})
                 on conflict (tenant_id, course_id, branch_id) do update
                   set sessions_left_threshold = excluded.sessions_left_threshold, days_before_end = excluded.days_before_end,
                       next_course_id = excluded.next_course_id`);
/** Runs the daily sync as the system actor, then back to the owner. */
async function syncAsSystem(tx: Tx) {
  await as(tx, SYSTEM);
  const changes = await runRenewalSync(tx);
  await as(tx, ctxOf("owner"));
  return changes;
}
const renewalOf = (tx: Tx, enrolmentId: string) =>
  one<{ id: string; status: string; version: number; renewed_enrolment_id: string | null; unlinked_enrolment_id: string | null; lost_reason: string | null; last_contact_note: string | null; salesperson_user_id: string | null }>(
    tx,
    sql`select id, status, version, renewed_enrolment_id, unlinked_enrolment_id, lost_reason, last_contact_note, salesperson_user_id from renewal where enrolment_id = ${enrolmentId}::uuid`,
  );
const taskOf = (tx: Tx, renewalId: string) =>
  one<{ id: string; status: string; assigned_user_id: string | null; outcome: string | null }>(
    tx,
    sql`select id, status, assigned_user_id, outcome from follow_up_task where renewal_id = ${renewalId}::uuid order by created_at desc limit 1`,
  );
const auditOf = (tx: Tx, action: string, entityId: string) =>
  rows<{ data: Record<string, unknown> | null; branch_id: string | null; actor_type: string }>(
    tx,
    sql`select data, branch_id, actor_type from audit_log where action = ${action} and entity_id = ${entityId} order by occurred_at, id`,
  );

/** A due renewal at branch 1 (owner enrols, the system syncs). Context back to the owner. */
async function dueAtB1(tx: Tx, next: string | null = OTHER_B1.id) {
  await rule(tx, B1, STARTERS.id, { next });
  const s = await enrol(tx, B1);
  await syncAsSystem(tx);
  const r = await renewalOf(tx, s.enrolmentId);
  return { ...s, renewalId: r.id, version: r.version };
}

// ===== The list =====================================================================================
describe("listRenewals: who sees what, filters, paging (#127 AC3, AC5)", () => {
  it("shows the student, course, sessions left, next course, status, salesperson and last contact, and audits the load", async () => {
    await inRollback(async (tx) => {
      const s = await dueAtB1(tx);
      const owner = await act(tx, "owner");
      const list = await listRenewals(tx, owner, params({ branchId: B1, status: "open" }), { requestId: "t-list" });
      const row = list.items.find((i) => i.id === s.renewalId)!;
      expect(row).toMatchObject({
        studentId: s.studentId,
        courseId: STARTERS.id,
        courseName: STARTERS.name,
        billingUnit: "sessions",
        sessionsLeft: 3,
        sessionsPurchased: 3,
        endOn: null,
        status: "due",
        nextCourseId: OTHER_B1.id,
        nextCourseName: OTHER_B1.name,
        salespersonUserId: userId("owner"),
        lastContactAt: null,
        version: s.version,
      });
      expect(row.task).toMatchObject({ status: "open" });
      const log = await rows<{ data: Record<string, unknown>; entity_type: string; branch_id: string }>(tx, sql`select data, entity_type, branch_id from audit_log where action = 'renewal.list_viewed' order by occurred_at desc limit 1`);
      expect(log[0].data).toEqual({ rows: list.items.length, filtered: true });
      expect(log[0].entity_type).toBe("branch");
      expect(log[0].branch_id).toBe(B1);
    });
  });

  it("owner reads both branches, the branch manager branch 1, sales only branch 2, the accountant both (read only)", async () => {
    await inRollback(async (tx) => {
      const s1 = await dueAtB1(tx);
      await rule(tx, B2, STARTERS.id, { next: null });
      const s2 = await enrol(tx, B2, STARTERS.id, { salesperson: userId("sales") });
      await syncAsSystem(tx);
      const r2 = await renewalOf(tx, s2.enrolmentId);
      const seen: Record<string, string[]> = {};
      for (const role of ["owner", "branch_manager", "sales", "accountant"] as const) {
        const c = await act(tx, role);
        const ids = (await listRenewals(tx, c, params())).items.map((i) => i.id);
        seen[role] = [s1.renewalId, r2.id].filter((id) => ids.includes(id));
        // The same through the branch filter.
        const branchOf = (branch: string) => listRenewals(tx, c, params({ branchId: branch }));
        if (role === "sales") await forbidden(branchOf(B1));
      }
      expect(seen).toEqual({ owner: [s1.renewalId, r2.id], branch_manager: [s1.renewalId], sales: [r2.id], accountant: [s1.renewalId, r2.id] });
    });
  });

  it("HR and teachers are refused before anything is looked up", async () => {
    await inRollback(async (tx) => {
      for (const role of ["hr", "teacher"] as const) {
        const c = await act(tx, role);
        await forbidden(listRenewals(tx, c, params()));
        await forbidden(listRenewals(tx, c, params({ branchId: B1 })));
        await forbidden(listRenewalCourses(tx, c, [B1]));
        await forbidden(listRenewalSalespeople(tx, c, [B1]));
        await forbidden(getRenewalRules(tx, c, STARTERS.id));
      }
    });
  });

  it("the salesperson and course choices only cover branches the caller may read", async () => {
    await inRollback(async (tx) => {
      const sales = await act(tx, "sales");
      expect(await listRenewalSalespeople(tx, sales, [B1])).toEqual([]);
      expect(await listRenewalCourses(tx, sales, [B1])).toEqual([]);
      // A mix keeps only the caller's own branch.
      const people = await listRenewalSalespeople(tx, sales, [B1, B2]);
      expect(people.length).toBeGreaterThan(0);
      expect(people.every((p) => p.branchId === B2)).toBe(true);
      const courses = await listRenewalCourses(tx, sales, [B1, B2]);
      expect(courses.length).toBeGreaterThan(0);
      expect(courses.every((c) => c.branchIds.every((b) => b === B2))).toBe(true);
      const owner = await act(tx, "owner");
      expect((await listRenewalSalespeople(tx, owner, [B1])).length).toBeGreaterThan(0);
    });
  });

  it("filters by status, salesperson (me, none, an id), course and due range", async () => {
    await inRollback(async (tx) => {
      await rule(tx, B1, STARTERS.id, { next: null });
      const mine = await enrol(tx, B1, STARTERS.id, { salesperson: userId("branch_manager") });
      const other = await enrol(tx, B1, STARTERS.id, { salesperson: userId("owner") });
      await syncAsSystem(tx);
      const rMine = await renewalOf(tx, mine.enrolmentId);
      const rOther = await renewalOf(tx, other.enrolmentId);
      await tx.execute(sql`update renewal set salesperson_user_id = null where id = ${rOther.id}::uuid`);
      const bm = await act(tx, "branch_manager");
      const ids = async (p: Partial<ListRenewalsParams>) => (await listRenewals(tx, bm, params({ branchId: B1, ...p }))).items.map((i) => i.id);
      expect(await ids({ salesperson: "me" })).toContain(rMine.id);
      expect(await ids({ salesperson: "me" })).not.toContain(rOther.id);
      expect(await ids({ salesperson: "none" })).toContain(rOther.id);
      expect(await ids({ salesperson: "none" })).not.toContain(rMine.id);
      expect(await ids({ salesperson: userId("branch_manager") })).toContain(rMine.id);
      expect(await ids({ courseId: STARTERS.id })).toEqual(expect.arrayContaining([rMine.id, rOther.id]));
      expect(await ids({ courseId: NOT_AT_B1.id })).toEqual([]);
      expect(await ids({ status: "lost" })).not.toContain(rMine.id);
      const due = await one<{ d: string }>(tx, sql`select due_on::text as d from renewal where id = ${rMine.id}::uuid`);
      expect(await ids({ dueFrom: due.d, dueTo: due.d })).toContain(rMine.id);
      expect(await ids({ dueTo: "2000-01-01" })).toEqual([]);
      expect(await ids({ dueFrom: "2999-01-01" })).toEqual([]);
      // Open (the default of the screen) is due + reminded; lost ones leave it.
      await markRenewalLost({ tx }, bm, { renewalId: rMine.id, version: rMine.version, reason: "price" });
      expect(await ids({ status: "open" })).not.toContain(rMine.id);
      expect(await ids({ status: "lost" })).toContain(rMine.id);
    });
  });

  it("pages by (due_on, id) at 50 a page with no gap or repeat across the boundary", async () => {
    await inRollback(async (tx) => {
      await rule(tx, B1, STARTERS.id, { next: null });
      for (let i = 0; i < 52; i++) await enrol(tx, B1);
      await syncAsSystem(tx);
      const owner = await act(tx, "owner");
      const all: string[] = [];
      let after: string | null = null;
      let pages = 0;
      do {
        const page = await listRenewals(tx, owner, params({ branchId: B1, status: "open", after }));
        expect(page.items.length).toBeLessThanOrEqual(50);
        all.push(...page.items.map((i) => i.id));
        after = page.nextCursor;
        pages++;
      } while (after);
      expect(pages).toBeGreaterThanOrEqual(2);
      expect(new Set(all).size).toBe(all.length);
      const expected = await rows<{ id: string }>(tx, sql`select id from renewal where branch_id = ${B1}::uuid and status in ('due', 'reminded') order by due_on, id`);
      expect(all).toEqual(expected.map((r) => r.id));
    });
  });

  it("shows the end date of a month course with and without its own end date (the sync's rule)", async () => {
    await inRollback(async (tx) => {
      await rule(tx, B2, MONTHS_B2.id, { left: null, days: 365, next: null });
      const own = await enrol(tx, B2, MONTHS_B2.id, { sessions: null, endDate: IN_100_DAYS, salesperson: userId("sales") });
      const derived = await enrol(tx, B2, MONTHS_B2.id, { sessions: null, salesperson: userId("sales") });
      await syncAsSystem(tx);
      const rOwn = await renewalOf(tx, own.enrolmentId);
      const rDerived = await renewalOf(tx, derived.enrolmentId);
      const expectedDerived = await one<{ d: string }>(
        tx,
        sql`select ((e.start_date + make_interval(months => ${MONTHS_B2.monthCount}::integer))::date - 1)::text as d from enrolment e where e.id = ${derived.enrolmentId}::uuid`,
      );
      const owner = await act(tx, "owner");
      const list = (await listRenewals(tx, owner, params({ branchId: B2 }))).items;
      const a = list.find((i) => i.id === rOwn.id)!;
      const b = list.find((i) => i.id === rDerived.id)!;
      expect(a).toMatchObject({ billingUnit: "months", endOn: IN_100_DAYS, sessionsLeft: null, sessionsPurchased: null });
      expect(b.endOn).toBe(expectedDerived.d);

      // #653: the end after a pause, also for sales, who cannot read pauses.
      await act(tx, "owner");
      await tx.execute(sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
                           select tenant_id, branch_id, id, start_date + 1, start_date + 5, 'Việc gia đình (mẫu)' from enrolment where id = ${derived.enrolmentId}`);
      const shifted = await one<{ d: string }>(tx, sql`select (${expectedDerived.d}::date + 5)::text as d`);
      for (const role of ["owner", "sales"] as const) {
        const again = (await listRenewals(tx, await act(tx, role), params({ branchId: B2 }))).items;
        expect(again.find((i) => i.id === rDerived.id)!.endOn).toBe(shifted.d);
      }
    });
  });

  it("hides a task assigned to someone else from sales: the task is empty", async () => {
    await inRollback(async (tx) => {
      await rule(tx, B2, STARTERS.id, { next: null });
      const s = await enrol(tx, B2, STARTERS.id, { salesperson: userId("owner") });
      await syncAsSystem(tx);
      const r = await renewalOf(tx, s.enrolmentId);
      const t = await taskOf(tx, r.id);
      expect(t.assigned_user_id).not.toBe(userId("sales"));
      const sales = await act(tx, "sales");
      const row = (await listRenewals(tx, sales, params({ branchId: B2 }))).items.find((i) => i.id === r.id)!;
      expect(row.task).toBeNull();
      const bm = await act(tx, "owner");
      const seen = (await listRenewals(tx, bm, params({ branchId: B2 }))).items.find((i) => i.id === r.id)!;
      expect(seen.task).not.toBeNull();
    });
  });
});

// ===== Writes: contact, lost, link, reopen, update ===================================================
describe("recordRenewalContact", () => {
  it("sets the last contact and note, optionally marks the task done, audits without the note text", async () => {
    await inRollback(async (tx) => {
      const s = await dueAtB1(tx);
      const bm = await act(tx, "branch_manager");
      const r = await recordRenewalContact({ tx }, bm, { renewalId: s.renewalId, version: s.version, note: "Gọi điện, hẹn tuần sau (mẫu)" });
      expect(r).toEqual({ ok: true, data: { version: s.version + 1 } });
      const row = (await listRenewals(tx, bm, params({ branchId: B1 }))).items.find((i) => i.id === s.renewalId)!;
      expect(row.lastContactNote).toBe("Gọi điện, hẹn tuần sau (mẫu)");
      expect(row.lastContactByName).toBe(user("branch_manager").fullName);
      expect(row.lastContactAt).not.toBeNull();
      expect(row.task?.status).toBe("open");
      const [entry] = await auditOf(tx, "renewal.contacted", s.renewalId);
      expect(entry.data).toEqual({ enrolmentId: s.enrolmentId, memoSet: true, taskDone: false });
      expect(JSON.stringify(entry.data)).not.toContain("Gọi");
      expect(entry.branch_id).toBe(B1);
    });
  });

  it("with markTaskDone the open task is done with the note as its outcome; the sync gives no new one", async () => {
    await inRollback(async (tx) => {
      const s = await dueAtB1(tx);
      const owner = await act(tx, "owner");
      const r = await recordRenewalContact({ tx }, owner, { renewalId: s.renewalId, version: s.version, note: "Đã hẹn gia đình (mẫu)", markTaskDone: true });
      expect(r.ok).toBe(true);
      const t = await taskOf(tx, s.renewalId);
      expect(t).toMatchObject({ status: "done", outcome: "Đã hẹn gia đình (mẫu)" });
      const [entry] = await auditOf(tx, "renewal.contacted", s.renewalId);
      expect(entry.data).toMatchObject({ taskDone: true });
      const again = await syncAsSystem(tx);
      expect(again.filter((c) => c.renewalId === s.renewalId)).toEqual([]);
    });
  });

  it("is all or nothing: a refusal of the contact after the task update leaves the task open and no audit row", async () => {
    await inRollback(async (tx) => {
      const s = await dueAtB1(tx);
      const owner = await act(tx, "owner");
      // The app clock runs two hours ahead, so the service lets the time through and the DB guard refuses it.
      const ahead = new Date(Date.now() + 2 * 3600_000);
      const contactedAt = new Date(Date.now() + 3600_000).toISOString();
      const r = await recordRenewalContact({ tx, now: () => ahead }, owner, { renewalId: s.renewalId, version: s.version, contactedAt, note: "x (mẫu)", markTaskDone: true });
      expect(r).toMatchObject({ ok: false, error: { code: "renewals.contact_in_future" } });
      expect((await taskOf(tx, s.renewalId)).status).toBe("open");
      expect(await auditOf(tx, "renewal.contacted", s.renewalId)).toEqual([]);
      expect((await renewalOf(tx, s.enrolmentId)).version).toBe(s.version);
    });
  });

  it("refuses a time more than five minutes ahead, a stale version, a closed or lost renewal and a hidden one", async () => {
    await inRollback(async (tx) => {
      const s = await dueAtB1(tx);
      const bm = await act(tx, "branch_manager");
      const future = new Date(Date.now() + 3600_000).toISOString();
      expect(await recordRenewalContact({ tx }, bm, { renewalId: s.renewalId, version: s.version, contactedAt: future })).toMatchObject({ ok: false, error: { code: "renewals.contact_in_future" } });
      // A past time is allowed.
      const past = new Date(Date.now() - 86_400_000).toISOString();
      expect(await recordRenewalContact({ tx }, bm, { renewalId: s.renewalId, version: s.version, contactedAt: past })).toEqual({ ok: true, data: { version: s.version + 1 } });
      expect(await recordRenewalContact({ tx }, bm, { renewalId: s.renewalId, version: s.version, note: "x" })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      await markRenewalLost({ tx }, bm, { renewalId: s.renewalId, version: s.version + 1, reason: "moved" });
      expect(await recordRenewalContact({ tx }, bm, { renewalId: s.renewalId, version: s.version + 2 })).toMatchObject({ ok: false, error: { code: "renewals.not_open" } });
      // Sales of branch 2 cannot see a branch-1 renewal: not found.
      const sales = await act(tx, "sales");
      expect(await recordRenewalContact({ tx }, sales, { renewalId: s.renewalId, version: 1 })).toEqual({ ok: false, error: { code: "not_found" } });
    });
  });

  it("the accountant, HR and teachers are refused; the accountant reads but never writes", async () => {
    await inRollback(async (tx) => {
      const s = await dueAtB1(tx);
      for (const role of ["accountant", "hr", "teacher"] as const) {
        const c = await act(tx, role);
        await forbidden(recordRenewalContact({ tx }, c, { renewalId: s.renewalId, version: s.version }));
        await forbidden(markRenewalLost({ tx }, c, { renewalId: s.renewalId, version: s.version, reason: "price" }));
        await forbidden(linkRenewal({ tx }, c, { renewalId: s.renewalId, version: s.version, enrolmentId: s.enrolmentId }));
        await forbidden(reopenRenewal({ tx }, c, { renewalId: s.renewalId, version: s.version }));
        await forbidden(updateRenewal({ tx }, c, { renewalId: s.renewalId, version: s.version, nextCourseId: null }));
        await forbidden(syncRenewalsNow({ tx }, c));
        await forbidden(saveRenewalRule({ tx }, c, { courseId: STARTERS.id, branchIds: [B1], sessionsLeftThreshold: 2 }));
      }
      await act(tx, "owner");
      expect((await renewalOf(tx, s.enrolmentId)).version).toBe(s.version);
    });
  });
});

describe("markRenewalLost (#127 AC4)", () => {
  it("requires a leaving reason; `other` also needs a note; the open task closes; audit has codes only", async () => {
    await inRollback(async (tx) => {
      const s = await dueAtB1(tx);
      const owner = await act(tx, "owner");
      const base = { renewalId: s.renewalId, version: s.version };
      expect(await markRenewalLost({ tx }, owner, base)).toMatchObject({ ok: false, error: { code: "renewals.lost_reason_required" } });
      expect(await markRenewalLost({ tx }, owner, { ...base, reason: "" })).toMatchObject({ ok: false, error: { code: "renewals.lost_reason_required" } });
      expect(await markRenewalLost({ tx }, owner, { ...base, reason: "other" })).toMatchObject({ ok: false, error: { code: "renewals.lost_note_required", fields: { note: "renewals.lost_note_required" } } });
      expect(await markRenewalLost({ tx }, owner, { ...base, reason: "other", note: "   " })).toMatchObject({ ok: false, error: { code: "renewals.lost_note_required" } });
      expect((await renewalOf(tx, s.enrolmentId)).status).toBe("due");
      expect(await markRenewalLost({ tx }, owner, { ...base, reason: "other", note: "Gia đình ra nước ngoài (mẫu)" })).toEqual({ ok: true, data: { version: s.version + 1 } });
      expect(await renewalOf(tx, s.enrolmentId)).toMatchObject({ status: "lost", lost_reason: "other" });
      expect((await taskOf(tx, s.renewalId)).status).toBe("closed");
      const [entry] = await auditOf(tx, "renewal.marked_lost", s.renewalId);
      expect(entry.data).toEqual({ enrolmentId: s.enrolmentId, lostReason: "other", memoSet: true });
      // Not open any more.
      expect(await markRenewalLost({ tx }, owner, { renewalId: s.renewalId, version: s.version + 1, reason: "price" })).toMatchObject({ ok: false, error: { code: "renewals.not_open" } });
    });
  });

  it("sales mark lost in their own branch only", async () => {
    await inRollback(async (tx) => {
      await rule(tx, B2, STARTERS.id, { next: null });
      const s2 = await enrol(tx, B2, STARTERS.id, { salesperson: userId("sales") });
      const s1 = await dueAtB1(tx);
      await syncAsSystem(tx);
      const r2 = await renewalOf(tx, s2.enrolmentId);
      const sales = await act(tx, "sales");
      expect(await markRenewalLost({ tx }, sales, { renewalId: s1.renewalId, version: s1.version, reason: "price" })).toEqual({ ok: false, error: { code: "not_found" } });
      expect(await markRenewalLost({ tx }, sales, { renewalId: r2.id, version: r2.version, reason: "schedule" })).toEqual({ ok: true, data: { version: r2.version + 1 } });
    });
  });
});

describe("linkRenewal, reopenRenewal, updateRenewal", () => {
  it("links a later enrolment by hand and refuses an earlier one", async () => {
    await inRollback(async (tx) => {
      await rule(tx, B1, STARTERS.id, { next: OTHER_B1.id });
      // An earlier enrolment of the same student, in a course without a rule.
      const earlier = await enrol(tx, B1, OTHER_B1.id, { startOffset: -400 });
      const main = await enrol(tx, B1, STARTERS.id, { studentId: earlier.studentId, startOffset: 5 });
      await syncAsSystem(tx);
      const r = await renewalOf(tx, main.enrolmentId);
      // A later enrolment in the same course as the first: not the named next course, so no automatic match.
      const later = await enrol(tx, B1, STARTERS.id, { studentId: earlier.studentId, startOffset: 900 });
      await matchNow(tx);
      expect((await renewalOf(tx, main.enrolmentId)).status).toBe("due");
      const bm = await act(tx, "branch_manager");
      const list = (await listRenewals(tx, bm, params({ branchId: B1 }))).items.find((i) => i.id === r.id)!;
      expect(list.linkOptions.map((o) => o.enrolmentId)).toEqual([later.enrolmentId]);
      expect(await linkRenewal({ tx }, bm, { renewalId: r.id, version: r.version, enrolmentId: earlier.enrolmentId })).toMatchObject({ ok: false, error: { code: "renewals.renewing_enrolment_invalid" } });
      expect(await linkRenewal({ tx }, bm, { renewalId: r.id, version: r.version, enrolmentId: later.enrolmentId })).toEqual({ ok: true, data: { version: r.version + 1 } });
      expect(await renewalOf(tx, main.enrolmentId)).toMatchObject({ status: "renewed", renewed_enrolment_id: later.enrolmentId });
      const [entry] = await auditOf(tx, "renewal.renewed", r.id);
      expect(entry.data).toEqual({ enrolmentId: main.enrolmentId, renewedEnrolmentId: later.enrolmentId, automatic: false });
      expect((await taskOf(tx, r.id)).status).toBe("closed");
    });
  });

  it("saving an enrolment in the next course marks the renewal renewed (AC4, trigger) and closes its task", async () => {
    await inRollback(async (tx) => {
      const s = await dueAtB1(tx, OTHER_B1.id);
      const next = await enrol(tx, B1, OTHER_B1.id, { studentId: s.studentId, startOffset: 1000 });
      await matchNow(tx);
      expect(await renewalOf(tx, s.enrolmentId)).toMatchObject({ status: "renewed", renewed_enrolment_id: next.enrolmentId });
      expect((await taskOf(tx, s.renewalId)).status).toBe("closed");
    });
  });

  it("reopen is for owner and branch managers; reopening a renewed one remembers the enrolment so it is not linked again", async () => {
    await inRollback(async (tx) => {
      const s = await dueAtB1(tx, OTHER_B1.id);
      const next = await enrol(tx, B1, OTHER_B1.id, { studentId: s.studentId, startOffset: 1000 });
      await matchNow(tx);
      const r = await renewalOf(tx, s.enrolmentId);
      expect(r.status).toBe("renewed");
      // Sales (branch 2) cannot even see it; a role without the permission is refused outright.
      for (const role of ["sales", "accountant", "hr", "teacher"] as const) {
        const c = await act(tx, role);
        await forbidden(reopenRenewal({ tx }, c, { renewalId: s.renewalId, version: r.version }));
      }
      const bm = await act(tx, "branch_manager");
      expect(await reopenRenewal({ tx }, bm, { renewalId: s.renewalId, version: r.version })).toEqual({ ok: true, data: { version: r.version + 1 } });
      expect(await renewalOf(tx, s.enrolmentId)).toMatchObject({ status: "due", renewed_enrolment_id: null, unlinked_enrolment_id: next.enrolmentId });
      const [entry] = await auditOf(tx, "renewal.reopened", s.renewalId);
      expect(entry.data).toEqual({ enrolmentId: s.enrolmentId, fromStatus: "renewed", automatic: false, detachedEnrolmentId: next.enrolmentId });
      // The next sync does not link that enrolment again, and gives the renewal a new task.
      const changes = await syncAsSystem(tx);
      expect((await renewalOf(tx, s.enrolmentId)).status).toBe("due");
      expect(changes.some((c) => c.renewalId === s.renewalId && c.change === "task")).toBe(true);
      // Already open: someone reopened it first.
      expect(await reopenRenewal({ tx }, bm, { renewalId: s.renewalId, version: r.version + 1 })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
    });
  });

  it("reopening a lost renewal sets no detached enrolment", async () => {
    await inRollback(async (tx) => {
      const s = await dueAtB1(tx);
      const owner = await act(tx, "owner");
      await markRenewalLost({ tx }, owner, { renewalId: s.renewalId, version: s.version, reason: "unhappy" });
      expect(await reopenRenewal({ tx }, owner, { renewalId: s.renewalId, version: s.version + 1 })).toEqual({ ok: true, data: { version: s.version + 2 } });
      const [entry] = await auditOf(tx, "renewal.reopened", s.renewalId);
      expect(entry.data).toEqual({ enrolmentId: s.enrolmentId, fromStatus: "lost", automatic: false, detachedEnrolmentId: null });
    });
  });

  it("changes the next course (offered at the branch only) and, for managers, the credited salesperson", async () => {
    await inRollback(async (tx) => {
      const s = await dueAtB1(tx, null);
      const bm = await act(tx, "branch_manager");
      expect(await updateRenewal({ tx }, bm, { renewalId: s.renewalId, version: s.version, nextCourseId: NOT_AT_B1.id })).toMatchObject({
        ok: false,
        error: { code: "renewals.next_course_not_offered", fields: { nextCourseId: "renewals.next_course_not_offered" } },
      });
      expect(await updateRenewal({ tx }, bm, { renewalId: s.renewalId, version: s.version, nextCourseId: OTHER_B1.id })).toEqual({ ok: true, data: { version: s.version + 1 } });
      // The accountant is not eligible as the credited salesperson.
      expect(await updateRenewal({ tx }, bm, { renewalId: s.renewalId, version: s.version + 1, salespersonUserId: userId("accountant") })).toMatchObject({
        ok: false,
        error: { code: "renewals.salesperson_not_eligible" },
      });
      expect(await updateRenewal({ tx }, bm, { renewalId: s.renewalId, version: s.version + 1, salespersonUserId: userId("branch_manager") })).toEqual({ ok: true, data: { version: s.version + 2 } });
      const [entry] = await auditOf(tx, "renewal.updated", s.renewalId);
      expect(entry.data).toEqual({ enrolmentId: s.enrolmentId, fields: ["nextCourseId"], nextCourseId: OTHER_B1.id, salespersonUserId: userId("owner") });
      // Nothing to change: no new version.
      expect(await updateRenewal({ tx }, bm, { renewalId: s.renewalId, version: s.version + 2, nextCourseId: OTHER_B1.id })).toEqual({ ok: true, data: { version: s.version + 2 } });
      expect(await updateRenewal({ tx }, bm, { renewalId: s.renewalId, version: s.version + 2 })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    });
  });

  it("sales change the next course but not the credited salesperson", async () => {
    await inRollback(async (tx) => {
      await rule(tx, B2, STARTERS.id, { next: null });
      const s = await enrol(tx, B2, STARTERS.id, { salesperson: userId("sales") });
      await syncAsSystem(tx);
      const r = await renewalOf(tx, s.enrolmentId);
      const sales = await act(tx, "sales");
      await forbidden(updateRenewal({ tx }, sales, { renewalId: r.id, version: r.version, salespersonUserId: null }));
      const other = rec.courses.find((c) => c.id !== STARTERS.id && c.branchIds.includes(B2))!;
      expect(await updateRenewal({ tx }, sales, { renewalId: r.id, version: r.version, nextCourseId: other.id })).toEqual({ ok: true, data: { version: r.version + 1 } });
    });
  });
});

// ===== Rules ========================================================================================
describe("renewal rules (#127 AC1)", () => {
  it("lists one entry per branch of the course the caller reads, with canEdit by role", async () => {
    await inRollback(async (tx) => {
      const seen: Record<string, [string, boolean][]> = {};
      for (const role of ["owner", "branch_manager", "sales", "accountant"] as const) {
        const c = await act(tx, role);
        const v = await getRenewalRules(tx, c, STARTERS.id);
        seen[role] = v!.branches.map((b) => [b.branchId, b.canEdit]);
        expect(v!.billingUnit).toBe("sessions");
      }
      expect(seen).toEqual({
        owner: [[B1, true], [B2, true]].sort(),
        branch_manager: [[B1, true]],
        sales: [[B2, false]],
        accountant: [[B1, false], [B2, false]].sort(),
      });
      // A course offered only at branch 2 is not found for the branch manager of branch 1.
      const bm = await act(tx, "branch_manager");
      expect(await getRenewalRules(tx, bm, MONTHS_B2.id)).toBeNull();
    });
  });

  it("saves for two branches in one call: one row each and two audit entries; a second save updates with the versions", async () => {
    await inRollback(async (tx) => {
      const owner = await act(tx, "owner");
      await tx.execute(sql`delete from renewal_rule where course_id = ${STARTERS.id}::uuid`);
      const res = await saveRenewalRule({ tx }, owner, { courseId: STARTERS.id, branchIds: [B1, B2], sessionsLeftThreshold: 2, daysBeforeEnd: 10 });
      expect(res.ok).toBe(true);
      const saved = await rows<{ id: string; branch_id: string; sessions_left_threshold: number; days_before_end: number; version: number }>(
        tx,
        sql`select id, branch_id, sessions_left_threshold, days_before_end, version from renewal_rule where course_id = ${STARTERS.id}::uuid order by branch_id`,
      );
      expect(saved.map((r) => [r.branch_id, r.sessions_left_threshold, r.days_before_end]).sort()).toEqual([[B1, 2, 10], [B2, 2, 10]].sort());
      for (const r of saved) {
        const [e] = await auditOf(tx, "renewal_rule.saved", r.id);
        expect(e.data).toEqual({ courseId: STARTERS.id, daysBeforeEnd: 10, leftThreshold: 2, nextCourseId: null, created: true });
        expect(e.branch_id).toBe(r.branch_id);
      }
      const versions = Object.fromEntries(saved.map((r) => [r.branch_id, r.version]));
      // Without the versions the screen saw, the existing rows are stale.
      expect(await saveRenewalRule({ tx }, owner, { courseId: STARTERS.id, branchIds: [B1], sessionsLeftThreshold: 4 })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      expect(await saveRenewalRule({ tx }, owner, { courseId: STARTERS.id, branchIds: [B1, B2], sessionsLeftThreshold: 4, nextCourseId: OTHER_B1.id, versions })).toMatchObject({
        ok: false,
        // OTHER_B1 is not offered at branch 2 (nothing is written for either branch).
        error: { code: "renewals.next_course_not_offered", fields: { nextCourseId: "renewals.next_course_not_offered" } },
      });
      const unchanged = await rows<{ sessions_left_threshold: number }>(tx, sql`select sessions_left_threshold from renewal_rule where course_id = ${STARTERS.id}::uuid`);
      expect(unchanged.map((r) => r.sessions_left_threshold)).toEqual([2, 2]);
      expect(await saveRenewalRule({ tx }, owner, { courseId: STARTERS.id, branchIds: [B1, B2], sessionsLeftThreshold: 4, versions })).toMatchObject({ ok: true });
      const audits = await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'renewal_rule.saved' and data->>'created' = 'false'`);
      expect(audits[0].n).toBe(2);
    });
  });

  it("a branch manager naming a branch they do not hold is refused (403) and nothing is written", async () => {
    await inRollback(async (tx) => {
      const bm = await act(tx, "branch_manager");
      const before = await rows(tx, sql`select id, version from renewal_rule order by id`);
      await forbidden(saveRenewalRule({ tx }, bm, { courseId: STARTERS.id, branchIds: [B1, B2], sessionsLeftThreshold: 5 }));
      await forbidden(deleteRenewalRule({ tx }, bm, { courseId: STARTERS.id, branchId: B2, version: 1 }));
      expect(await rows(tx, sql`select id, version from renewal_rule order by id`)).toEqual(before);
    });
  });

  it("checks the trigger per billing unit before the database", async () => {
    await inRollback(async (tx) => {
      const owner = await act(tx, "owner");
      // A month course needs days and takes no sessions-left threshold.
      expect(await saveRenewalRule({ tx }, owner, { courseId: MONTHS_B2.id, branchIds: [B2], sessionsLeftThreshold: 2 })).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { sessionsLeftThreshold: "validation.invalid" } } });
      expect(await saveRenewalRule({ tx }, owner, { courseId: MONTHS_B2.id, branchIds: [B2] })).toMatchObject({ ok: false, error: { code: "renewals.rule_trigger_required" } });
      // A session course needs the threshold (days alone are not enough).
      expect(await saveRenewalRule({ tx }, owner, { courseId: STARTERS.id, branchIds: [B1], daysBeforeEnd: 5 })).toMatchObject({ ok: false, error: { code: "renewals.rule_trigger_required" } });
      expect(await saveRenewalRule({ tx }, owner, { courseId: MONTHS_B2.id, branchIds: [B2], daysBeforeEnd: 366 })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      // A course the branch does not offer.
      expect(await saveRenewalRule({ tx }, owner, { courseId: MONTHS_B2.id, branchIds: [B1], daysBeforeEnd: 7 })).toMatchObject({ ok: false, error: { code: "renewals.course_not_offered" } });
      expect(await saveRenewalRule({ tx }, owner, { courseId: MONTHS_B2.id, branchIds: [B2], daysBeforeEnd: 7 })).toMatchObject({ ok: true });
    });
  });

  it("deletes a rule with its version; existing renewals stay", async () => {
    await inRollback(async (tx) => {
      const s = await dueAtB1(tx);
      const bm = await act(tx, "branch_manager");
      const v = (await getRenewalRules(tx, bm, STARTERS.id))!.branches[0].rule!;
      expect(await deleteRenewalRule({ tx }, bm, { courseId: STARTERS.id, branchId: B1, version: v.version + 1 })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      expect(await deleteRenewalRule({ tx }, bm, { courseId: STARTERS.id, branchId: B1, version: v.version })).toEqual({ ok: true, data: { id: v.id } });
      const [e] = await auditOf(tx, "renewal_rule.deleted", v.id);
      expect(e.data).toMatchObject({ courseId: STARTERS.id });
      expect(await deleteRenewalRule({ tx }, bm, { courseId: STARTERS.id, branchId: B1, version: v.version })).toEqual({ ok: false, error: { code: "not_found" } });
      expect((await renewalOf(tx, s.enrolmentId)).status).toBe("due");
    });
  });
});

// ===== Sync =========================================================================================
describe("renewal sync audit (#127 AC2)", () => {
  it("writes one audit entry per change; a second run changes nothing; a manager syncs their branch now", async () => {
    await inRollback(async (tx) => {
      await rule(tx, B1, STARTERS.id, { next: OTHER_B1.id });
      const s = await enrol(tx, B1);
      await as(tx, SYSTEM);
      const changes = await runRenewalSync(tx);
      await auditRenewalSync(tx, changes, { actor: { type: "system" } });
      await as(tx, ctxOf("owner"));
      const r = await renewalOf(tx, s.enrolmentId);
      const created = await auditOf(tx, "renewal.created", r.id);
      expect(created).toHaveLength(1);
      expect(created[0].actor_type).toBe("system");
      expect(created[0].data).toMatchObject({ enrolmentId: s.enrolmentId, dueReason: "sessions_left", nextCourseId: OTHER_B1.id, salespersonUserId: userId("owner") });
      const t = await taskOf(tx, r.id);
      const taskEntry = await auditOf(tx, "follow_up_task.created", t.id);
      expect(taskEntry[0].data).toMatchObject({ kind: "renewal", enrolmentId: s.enrolmentId });
      expect(countRenewalSync(changes).created).toBeGreaterThanOrEqual(1);
      // Idempotent.
      await as(tx, SYSTEM);
      expect(await runRenewalSync(tx)).toEqual([]);
      // A manager's sync covers their branches and writes as the user.
      await as(tx, ctxOf("owner"));
      const s2 = await enrol(tx, B1);
      const bm = await act(tx, "branch_manager");
      const counts = await syncRenewalsNow({ tx }, bm);
      expect(counts.created).toBeGreaterThanOrEqual(1);
      const r2 = await renewalOf(tx, s2.enrolmentId);
      expect((await auditOf(tx, "renewal.created", r2.id))[0].actor_type).toBe("user");
    });
  });
});

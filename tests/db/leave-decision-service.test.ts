// Leave decisions service (issue #105): listLeaveInbox, getLeavePart, decideLeavePart,
// listNeedsSubstitute, the owner / HR withdrawal after the start (#353) and the notification columns,
// against the seeded database as the APP role. Every test runs in a transaction that is rolled back.
// Seed (scripts/db/seed-lib.mts): teacher 1 is the teacher login (home branch 1, branches 1 and 2),
// Monday and Wednesday 18:00-19:30 at branch 1 and Friday 17:30-19:00 at branch 2 in the week of
// 18 January 2027; branch 1 has a manager, branch 2 has none (the owner decides there). "Now" is fixed.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { decideLeavePart, getLeavePart, listLeaveInbox, listNeedsSubstitute } from "@/features/leave/decisions";
import { canWithdrawNow, getLeaveRequest, listMyLeaveRequests, submitLeaveRequest, withdrawLeaveRequest } from "@/features/leave/service";
import type { LeaveRange } from "@/features/leave/types";
import { countUnreadNotifications, listMyNotifications } from "@/features/notifications/service";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Ctx = PermissionContext & { branchIds: string[] };
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): Ctx => ({
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds),
});
const OWNER = ctx("owner");
const TEACHER = ctx("teacher");
const BM = ctx("branch_manager"); // branch 1
const BM_B2 = ctx("branch_manager", [B2]);
const HR = ctx("hr");
const HR_B2 = ctx("hr", [B2]);
const ACCOUNTANT = ctx("accountant");
const SALES = ctx("sales");
const [T1, T2] = A.records.schedule.teachers.map((t) => t.id);

const NOW = new Date("2026-12-08T03:00:00Z");
const AFTER_START = new Date("2027-01-21T03:00:00Z"); // Wed 20 - Fri 22 January has started
const deps = (tx: Tx, now: Date = NOW) => ({ tx, now: () => now });
const WEEK: LeaveRange = { startsOn: "2027-01-18", endsOn: "2027-01-22", startsTime: null, endsTime: null }; // Mon, Wed (B1), Fri (B2)
const WED_FRI: LeaveRange = { startsOn: "2027-01-20", endsOn: "2027-01-22", startsTime: null, endsTime: null };

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const as = (tx: Tx, c: Ctx) => setRequestContext(tx, c);
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function refused(fn: () => Promise<unknown>): Promise<unknown> {
  try {
    await fn();
  } catch (e) {
    return e;
  }
  return null;
}
const isForbidden = (e: unknown) => e instanceof ForbiddenError;
function okData<T>(r: { ok: boolean; data?: T; error?: unknown }): T {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as T;
}
const errCode = (r: { ok: boolean; error?: { code: string } }) => {
  expect(r.ok).toBe(false);
  return r.error!.code;
};
const countOf = async (tx: Tx, table: string, where = sql`true`) => (await rows<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.raw(table)} where ${where}`))[0].n;

/** The teacher submits (as the teacher login), then the context is left at the teacher. */
async function submitAs(tx: Tx, range: LeaveRange, teacher: Ctx = TEACHER) {
  await as(tx, teacher);
  const saved = okData(await submitLeaveRequest(deps(tx), teacher, { ...range, reason: "Việc riêng (mẫu)" }));
  const part = (b: string) => saved.parts.find((p) => p.branchId === b)!.id;
  return { requestId: saved.leaveRequestId, p1: saved.parts.find((p) => p.branchId === B1)?.id ?? "", p2: saved.parts.find((p) => p.branchId === B2)?.id ?? "", part };
}
const versionOf = async (tx: Tx, partId: string) => (await rows<{ version: number }>(tx, sql`select version from leave_request_part where id = ${partId}::uuid`))[0].version;
const decide = async (tx: Tx, c: Ctx, partId: string, decision: "approved" | "declined", note: string | null = null) => {
  await as(tx, c);
  return decideLeavePart({ tx }, c, { id: partId, version: await versionOf(tx, partId), decision, note });
};

describe("decideLeavePart (AC1, AC2, AC3, AC6)", () => {
  it("the branch-1 manager approves branch 1's part: busy slot, sessions flagged, on the list, one audit entry without the note, one notice to the teacher", async () => {
    const r = await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WEEK);
      await as(tx, BM);
      const before = await listNeedsSubstitute(tx, BM, { from: "2027-01-18T00:00:00Z", to: "2027-01-25T00:00:00Z" });
      const result = okData(await decide(tx, BM, s.p1, "approved", "  Nhớ bàn giao lớp (mẫu)  "));
      const audit = await rows<{ action: string; entity_type: string; branch_id: string; data: Record<string, unknown> }>(
        tx,
        sql`select action, entity_type, branch_id::text, data from audit_log where entity_id = ${s.p1}`,
      );
      const slots = await countOf(tx, "teacher_busy_slot", sql`teacher_id = ${T1}::uuid and branch_id = ${B1}::uuid and starts_at = '2027-01-18T11:00:00Z'`);
      const list = okData(await listNeedsSubstitute(tx, BM, { from: "2027-01-18T00:00:00Z", to: "2027-01-25T00:00:00Z" }));
      const detail = okData(await getLeavePart(tx, BM, { id: s.p1 }));
      const [partRow] = await rows<{ status: string; note: string | null; decided_by: string }>(tx, sql`select status, note, decided_by::text from leave_request_part where id = ${s.p1}::uuid`);
      await as(tx, TEACHER);
      const notices = okData(await listMyNotifications(tx, TEACHER)).items.filter((n) => n.kind === "leave.approved" && n.leave?.partId === s.p1);
      // The other branch's part is untouched.
      await as(tx, OWNER);
      const [p2] = await rows<{ status: string }>(tx, sql`select status from leave_request_part where id = ${s.p2}::uuid`);
      return { before, result, audit, slots, list, detail, partRow, notices, p2 };
    });
    expect(r.before.ok && r.before.data.items).toEqual([]);
    expect(r.result).toEqual({ version: 2, status: "approved", needsSubstituteCount: 2 });
    expect(r.audit).toHaveLength(1);
    expect(r.audit[0]).toMatchObject({ action: "leave.decided", entity_type: "leave_request_part", branch_id: B1 });
    expect(r.audit[0].data).toMatchObject({ teacherId: T1, decision: "approved", startsOn: "2027-01-18", endsOn: "2027-01-22", lessonCount: 2, explained: true });
    expect(JSON.stringify(r.audit[0].data)).not.toContain("bàn giao");
    expect(r.slots).toBeGreaterThan(0);
    expect(r.list.items).toHaveLength(2);
    expect(r.list.items.every((i) => i.branchId === B1 && i.teacherId === T1 && i.leaveRequestPartId === r.detail.partId)).toBe(true);
    expect(r.list.items.every((i) => i.classCode && i.className && i.teacherName)).toBe(true);
    expect(r.list.items.map((i) => i.startsAt)).toEqual([...r.list.items.map((i) => i.startsAt)].sort());
    expect(r.detail.status).toBe("approved");
    expect(r.detail.canDecide).toBe(false);
    expect(r.detail.note).toBe("Nhớ bàn giao lớp (mẫu)");
    expect(r.detail.decidedByName).toBeTruthy();
    expect(r.detail.sessions.map((s) => s.needsSubstitute)).toEqual([true, true]);
    expect(r.detail.overall).toBeNull(); // a manager sees no overall status
    expect(r.partRow).toMatchObject({ status: "approved", note: "Nhớ bàn giao lớp (mẫu)", decided_by: user("branch_manager").id });
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0].leave).toMatchObject({ branchId: B1, partStatus: "approved", note: "Nhớ bàn giao lớp (mẫu)" });
    expect(r.notices[0].leave?.branchName).toBeTruthy();
    expect(r.p2.status).toBe("pending");
  });

  it("the branch-1 manager gets an audited 403 on branch 2's part and nothing is written", async () => {
    const r = await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WEEK);
      await as(tx, BM);
      const audits = await countOf(tx, "audit_log", sql`action = 'leave.decided'`);
      const err = await refused(async () => decideLeavePart({ tx }, BM, { id: s.p2, version: 1, decision: "approved", note: null }));
      const read = await refused(async () => getLeavePart(tx, BM, { id: s.p2 }));
      await as(tx, OWNER);
      const [p2] = await rows<{ status: string }>(tx, sql`select status from leave_request_part where id = ${s.p2}::uuid`);
      return { err, read, p2, audits: (await countOf(tx, "audit_log", sql`action = 'leave.decided'`)) - audits };
    });
    expect(isForbidden(r.err)).toBe(true);
    expect((r.err as ForbiddenError).entity).toEqual({ type: "leave_request_part", id: expect.any(String) });
    expect((r.err as ForbiddenError).permission).toBe("leave_decisions.write");
    expect(isForbidden(r.read)).toBe(true);
    expect(r.p2.status).toBe("pending");
    expect(r.audits).toBe(0);
  });

  it("an unknown id looks the same as another branch's part (audited 403)", async () => {
    const e = await inRollback(BM, async (tx) => refused(async () => decideLeavePart({ tx }, BM, { id: "00000000-0000-4000-8000-00000000dead", version: 1, decision: "declined", note: null })));
    expect(isForbidden(e)).toBe(true);
    expect((e as ForbiddenError).entity.type).toBe("leave_request_part");
  });

  it("the owner declines branch 2's part with a note: the teacher reads it, the sessions stay unflagged, the list stays empty", async () => {
    const r = await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WEEK);
      const result = okData(await decide(tx, OWNER, s.p2, "declined", "Tuần đó có kiểm tra (mẫu)"));
      const list = okData(await listNeedsSubstitute(tx, OWNER, { from: "2027-01-18T00:00:00Z", to: "2027-01-25T00:00:00Z" }));
      const detail = okData(await getLeavePart(tx, OWNER, { id: s.p2 }));
      await as(tx, TEACHER);
      const mine = okData(await listMyLeaveRequests(tx, TEACHER, {}, () => NOW)).items[0];
      const notices = okData(await listMyNotifications(tx, TEACHER)).items.filter((n) => n.kind === "leave.declined" && n.leave?.partId === s.p2);
      const unread = okData(await countUnreadNotifications(tx, TEACHER));
      return { result, list, detail, mine, notices, unread };
    });
    expect(r.result).toEqual({ version: 2, status: "declined", needsSubstituteCount: 0 });
    expect(r.list.items).toEqual([]);
    expect(r.detail.sessions.map((s) => s.needsSubstitute)).toEqual([false]);
    expect(r.mine.parts.find((p) => p.branchId === B2)).toMatchObject({ status: "declined", note: "Tuần đó có kiểm tra (mẫu)" });
    expect(r.notices).toHaveLength(1);
    expect(r.notices[0].leave).toMatchObject({ partStatus: "declined", note: "Tuần đó có kiểm tra (mẫu)", branchId: B2 });
    expect(r.unread).toBeGreaterThanOrEqual(1);
  });

  it("an empty or blank note is stored as null, and a note over 500 characters is refused", async () => {
    const r = await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WEEK);
      await as(tx, BM);
      const long = await decideLeavePart({ tx }, BM, { id: s.p1, version: 1, decision: "approved", note: "x".repeat(501) });
      const okResult = await decideLeavePart({ tx }, BM, { id: s.p1, version: 1, decision: "approved", note: "   " });
      const [row] = await rows<{ note: string | null }>(tx, sql`select note from leave_request_part where id = ${s.p1}::uuid`);
      const [entry] = await rows<{ data: { explained: boolean } }>(tx, sql`select data from audit_log where entity_id = ${s.p1} and action = 'leave.decided'`);
      return { long, okResult, row, entry };
    });
    expect(errCode(r.long)).toBe("validation.invalid");
    expect(r.okResult.ok).toBe(true);
    expect(r.row.note).toBeNull();
    expect(r.entry.data.explained).toBe(false);
  });

  it("HR, sales, accountants and the teacher get 403 on a decision, before anything is read; nothing is written", async () => {
    await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WEEK);
      for (const c of [HR, HR_B2, SALES, ACCOUNTANT, TEACHER]) {
        await as(tx, c);
        const e = await refused(async () => decideLeavePart({ tx }, c, { id: s.p1, version: 1, decision: "approved", note: null }));
        expect(isForbidden(e), c.role).toBe(true);
        expect((e as ForbiddenError).permission).toBe("leave_decisions.write");
      }
      await as(tx, OWNER);
      expect(await countOf(tx, "leave_request_part", sql`id = ${s.p1}::uuid and status = 'pending'`)).toBe(1);
      expect(await countOf(tx, "audit_log", sql`action = 'leave.decided'`)).toBe(0);
    });
  });

  it("a second decision is leave.already_decided, an old version is leave.stale, a bad input is validation.invalid", async () => {
    await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WEEK);
      await as(tx, BM);
      expect(errCode(await decideLeavePart({ tx }, BM, { id: s.p1, version: 7, decision: "approved", note: null }))).toBe("leave.stale");
      expect(errCode(await decideLeavePart({ tx }, BM, { id: s.p1, version: 0, decision: "approved", note: null }))).toBe("validation.invalid");
      expect(errCode(await decideLeavePart({ tx }, BM, { id: "nonsense", version: 1, decision: "approved", note: null }))).toBe("validation.invalid");
      expect(errCode(await decideLeavePart({ tx }, BM, { id: s.p1, version: 1, decision: "pending" as never, note: null }))).toBe("validation.invalid");
      okData(await decideLeavePart({ tx }, BM, { id: s.p1, version: 1, decision: "approved", note: null }));
      // Final (row 249): neither the same nor the other decision, with the new or the old version.
      expect(errCode(await decideLeavePart({ tx }, BM, { id: s.p1, version: 2, decision: "declined", note: null }))).toBe("leave.already_decided");
      expect(errCode(await decideLeavePart({ tx }, BM, { id: s.p1, version: 1, decision: "approved", note: null }))).toBe("leave.already_decided");
      expect(await countOf(tx, "audit_log", sql`action = 'leave.decided' and entity_id = ${s.p1}`)).toBe(1);
    });
  });

  it("a decision after the request was withdrawn is leave.not_active and writes nothing", async () => {
    await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WEEK);
      okData(await withdrawLeaveRequest(deps(tx), TEACHER, { id: s.requestId, version: 1 }));
      await as(tx, BM);
      expect(errCode(await decideLeavePart({ tx }, BM, { id: s.p1, version: 1, decision: "approved", note: null }))).toBe("leave.not_active");
      expect(await countOf(tx, "audit_log", sql`action = 'leave.decided'`)).toBe(0);
    });
  });
});

describe("listLeaveInbox (AC1, AC4)", () => {
  it("lists a manager's pending parts of their branch, then the decided ones; HR reads the same with canDecide false", async () => {
    const r = await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WEEK);
      await as(tx, BM);
      const pending = okData(await listLeaveInbox(tx, BM, { filter: "pending" }));
      const decidedBefore = okData(await listLeaveInbox(tx, BM, { filter: "decided" }));
      okData(await decide(tx, BM, s.p1, "approved"));
      const pendingAfter = okData(await listLeaveInbox(tx, BM, { filter: "pending" }));
      const decidedAfter = okData(await listLeaveInbox(tx, BM, { filter: "decided" }));
      await as(tx, HR);
      const hr = okData(await listLeaveInbox(tx, HR, { filter: "decided" }));
      await as(tx, OWNER);
      const owner = okData(await listLeaveInbox(tx, OWNER, { filter: "pending" }));
      const ownerB2 = okData(await listLeaveInbox(tx, OWNER, { filter: "pending", branchId: B2 }));
      return { s, pending, decidedBefore, pendingAfter, decidedAfter, hr, owner, ownerB2 };
    });
    const mine = (items: { partId: string }[], id: string) => items.find((i) => i.partId === id);
    expect(mine(r.pending.items, r.s.p1)).toMatchObject({ branchId: B1, teacherId: T1, status: "pending", lessonCount: 2, needsSubstituteCount: 0, canDecide: true, version: 1 });
    expect(mine(r.pending.items, r.s.p2)).toBeUndefined(); // another branch's part is not visible
    expect(r.pending.items.every((i) => i.branchId === B1)).toBe(true);
    expect(mine(r.decidedBefore.items, r.s.p1)).toBeUndefined();
    expect(mine(r.pendingAfter.items, r.s.p1)).toBeUndefined();
    expect(mine(r.decidedAfter.items, r.s.p1)).toMatchObject({ status: "approved", needsSubstituteCount: 2, canDecide: false });
    expect(mine(r.hr.items, r.s.p1)).toMatchObject({ status: "approved", canDecide: false });
    expect(mine(r.owner.items, r.s.p2)).toMatchObject({ branchId: B2, canDecide: true, lessonCount: 1 });
    expect(r.owner.items.some((i) => i.partId === r.s.p1)).toBe(false);
    expect(r.ownerB2.items.every((i) => i.branchId === B2)).toBe(true);
  });

  it("pages the pending list by first day and the decided one newest first, and withdrawn requests count as decided", async () => {
    await inRollback(TEACHER, async (tx) => {
      const a = await submitAs(tx, { ...WEEK, startsOn: "2027-01-18", endsOn: "2027-01-18" });
      const b = await submitAs(tx, { ...WEEK, startsOn: "2027-01-20", endsOn: "2027-01-20" });
      await as(tx, BM);
      const seen: string[] = [];
      let before: string | undefined;
      for (let i = 0; i < 100; i++) {
        const got: { items: { partId: string }[]; nextBefore: string | null } = okData(await listLeaveInbox(tx, BM, { filter: "pending", limit: 1, before }));
        seen.push(...got.items.map((x) => x.partId));
        if (!got.nextBefore) break;
        before = got.nextBefore;
      }
      expect(seen.indexOf(a.p1)).toBeGreaterThanOrEqual(0);
      expect(seen.indexOf(a.p1)).toBeLessThan(seen.indexOf(b.p1));
      expect(new Set(seen).size).toBe(seen.length);
      okData(await decide(tx, BM, a.p1, "declined"));
      okData(await decide(tx, BM, b.p1, "approved"));
      const decided: string[] = [];
      before = undefined;
      for (let i = 0; i < 100; i++) {
        const got: { items: { partId: string }[]; nextBefore: string | null } = okData(await listLeaveInbox(tx, BM, { filter: "decided", limit: 1, before }));
        decided.push(...got.items.map((x) => x.partId));
        if (!got.nextBefore) break;
        before = got.nextBefore;
      }
      // Newest first (one transaction stamps both with the same now(), so the tie is by id, descending); no repeats.
      expect(decided.slice(0, 2).sort()).toEqual([a.p1, b.p1].sort());
      expect(decided.slice(0, 2)).toEqual([a.p1, b.p1].sort().reverse());
      expect(new Set(decided).size).toBe(decided.length);
      // A withdrawn request leaves the pending list and reads as withdrawn in the decided one.
      const c = await submitAs(tx, { ...WEEK, startsOn: "2027-01-18", endsOn: "2027-01-19" });
      await as(tx, TEACHER);
      okData(await withdrawLeaveRequest(deps(tx), TEACHER, { id: c.requestId, version: 1 }));
      await as(tx, BM);
      expect(okData(await listLeaveInbox(tx, BM, { filter: "pending" })).items.some((i) => i.partId === c.p1)).toBe(false);
      expect(okData(await listLeaveInbox(tx, BM, { filter: "decided" })).items.find((i) => i.partId === c.p1)).toMatchObject({ status: "withdrawn", canDecide: false });
      expect(errCode(await listLeaveInbox(tx, BM, { filter: "decided", before: "not-a-cursor" }))).toBe("validation.invalid");
    });
  });

  it("refuses sales, accountants and the teacher (403, audited by the entry point), and another branch's filter", async () => {
    await inRollback(TEACHER, async (tx) => {
      for (const c of [SALES, ACCOUNTANT, TEACHER]) {
        await as(tx, c);
        const e = await refused(async () => listLeaveInbox(tx, c, { filter: "pending" }));
        expect(isForbidden(e), c.role).toBe(true);
        expect((e as ForbiddenError).permission).toBe("leave_requests.read");
      }
      await as(tx, BM);
      expect(isForbidden(await refused(async () => listLeaveInbox(tx, BM, { filter: "pending", branchId: B2 })))).toBe(true);
    });
  });
});

describe("getLeavePart (AC1, AC4, AC5)", () => {
  it("shows the owner the overall status over every part, and a manager only their own part's status", async () => {
    const r = await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WEEK);
      await as(tx, OWNER);
      const pending = okData(await getLeavePart(tx, OWNER, { id: s.p2 }));
      okData(await decide(tx, BM, s.p1, "approved"));
      await as(tx, OWNER);
      const partly = okData(await getLeavePart(tx, OWNER, { id: s.p2 }));
      okData(await decide(tx, OWNER, s.p2, "declined", "Không thể (mẫu)"));
      await as(tx, OWNER);
      const mixed = okData(await getLeavePart(tx, OWNER, { id: s.p2 }));
      await as(tx, HR);
      const hr = okData(await getLeavePart(tx, HR, { id: s.p1 }));
      await as(tx, BM);
      const bm = okData(await getLeavePart(tx, BM, { id: s.p1 }));
      // The whole-request page: the manager reads only branch 1's (approved) part, so its overall is not shown.
      const bmRequest = okData(await getLeaveRequest(tx, BM, { id: s.requestId }, () => NOW));
      await as(tx, HR);
      const hrRequest = okData(await getLeaveRequest(tx, HR, { id: s.requestId }, () => NOW));
      await as(tx, OWNER);
      const ownerRequest = okData(await getLeaveRequest(tx, OWNER, { id: s.requestId }, () => NOW));
      return { pending, partly, mixed, hr, bm, bmRequest, hrRequest, ownerRequest };
    });
    expect(r.bmRequest).toMatchObject({ overallVisible: false });
    expect(r.bmRequest.parts.map((p) => p.branchId)).toEqual([B1]);
    expect(r.hrRequest).toMatchObject({ overallVisible: true, overall: "partly_approved" });
    expect(r.ownerRequest).toMatchObject({ overallVisible: true, overall: "partly_approved" });
    expect(r.pending.overall).toBe("pending");
    expect(r.partly.overall).toBe("pending"); // branch 2 still pending
    expect(r.mixed.overall).toBe("partly_approved");
    expect(r.hr.overall).toBe("partly_approved");
    expect(r.hr.canDecide).toBe(false);
    expect(r.bm.overall).toBeNull();
    expect(r.bm.status).toBe("approved");
  });

  it("an all-declined request is declined overall, an all-approved one approved (AC5)", async () => {
    const r = await inRollback(TEACHER, async (tx) => {
      const x = await submitAs(tx, WEEK);
      okData(await decide(tx, BM, x.p1, "declined"));
      okData(await decide(tx, OWNER, x.p2, "declined"));
      const declined = okData(await getLeavePart(tx, OWNER, { id: x.p1 })).overall;
      const y = await submitAs(tx, { ...WEEK, startsOn: "2027-01-19", endsOn: "2027-01-23" });
      okData(await decide(tx, BM, y.p1, "approved"));
      okData(await decide(tx, OWNER, y.p2, "approved"));
      const approved = okData(await getLeavePart(tx, OWNER, { id: y.p1 })).overall;
      return { declined, approved };
    });
    expect(r).toEqual({ declined: "declined", approved: "approved" });
  });

  it("lists the branch's sessions with the substitute once one is assigned (covered, not flagged) and flags it again when cleared", async () => {
    const r = await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WEEK);
      okData(await decide(tx, BM, s.p1, "approved"));
      const first = okData(await getLeavePart(tx, BM, { id: s.p1 })).sessions[0];
      await as(tx, OWNER);
      await tx.execute(sql`update class_session set substitute_teacher_id = ${T2}::uuid, version = version + 1 where id = ${first.classSessionId}::uuid`);
      const covered = okData(await getLeavePart(tx, OWNER, { id: s.p1 })).sessions;
      const list = okData(await listNeedsSubstitute(tx, OWNER, { from: "2027-01-18T00:00:00Z", to: "2027-01-25T00:00:00Z" })).items;
      await tx.execute(sql`update class_session set substitute_teacher_id = null, version = version + 1 where id = ${first.classSessionId}::uuid`);
      const again = okData(await listNeedsSubstitute(tx, OWNER, { from: "2027-01-18T00:00:00Z", to: "2027-01-25T00:00:00Z" })).items;
      return { first, covered, list, again };
    });
    expect(r.covered[0]).toMatchObject({ classSessionId: r.first.classSessionId, substituteTeacherId: T2, needsSubstitute: false });
    expect(r.covered[0].substituteName).toBeTruthy();
    expect(r.covered[1].needsSubstitute).toBe(true);
    expect(r.list.map((i) => i.classSessionId)).not.toContain(r.first.classSessionId);
    expect(r.list).toHaveLength(1);
    expect(r.again).toHaveLength(2);
  });

  it("refuses the teacher, sales and accountants, HR of another branch and an unknown id (audited 403)", async () => {
    await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WEEK);
      for (const c of [TEACHER, SALES, ACCOUNTANT]) {
        await as(tx, c);
        expect(isForbidden(await refused(async () => getLeavePart(tx, c, { id: s.p1 }))), c.role).toBe(true);
      }
      await as(tx, HR_B2);
      expect(isForbidden(await refused(async () => getLeavePart(tx, HR_B2, { id: s.p1 })))).toBe(true);
      expect(okData(await getLeavePart(tx, HR_B2, { id: s.p2 })).canDecide).toBe(false);
      await as(tx, BM_B2);
      expect(isForbidden(await refused(async () => getLeavePart(tx, BM_B2, { id: "00000000-0000-4000-8000-00000000dead" })))).toBe(true);
      expect(errCode(await getLeavePart(tx, BM, { id: "nope" }))).toBe("validation.invalid");
    });
  });
});

describe("listNeedsSubstitute (AC2)", () => {
  it("lists per branch and window: the manager sees their branch, the owner both, a window outside shows nothing", async () => {
    const r = await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WEEK);
      okData(await decide(tx, BM, s.p1, "approved"));
      okData(await decide(tx, OWNER, s.p2, "approved"));
      const win = { from: "2027-01-18T00:00:00Z", to: "2027-01-25T00:00:00Z" };
      await as(tx, BM);
      const bm = okData(await listNeedsSubstitute(tx, BM, win)).items;
      const narrow = okData(await listNeedsSubstitute(tx, BM, { from: "2027-01-19T00:00:00Z", to: "2027-01-21T00:00:00Z" })).items;
      const outside = okData(await listNeedsSubstitute(tx, BM, { from: "2027-02-01T00:00:00Z", to: "2027-02-08T00:00:00Z" })).items;
      const other = await refused(async () => listNeedsSubstitute(tx, BM, { ...win, branchId: B2 }));
      await as(tx, OWNER);
      const owner = okData(await listNeedsSubstitute(tx, OWNER, win)).items;
      const ownerB2 = okData(await listNeedsSubstitute(tx, OWNER, { ...win, branchId: B2 })).items;
      const wide = errCode(await listNeedsSubstitute(tx, OWNER, { from: "2027-01-01T00:00:00Z", to: "2027-06-01T00:00:00Z" }));
      const reversed = errCode(await listNeedsSubstitute(tx, OWNER, { from: "2027-01-10T00:00:00Z", to: "2027-01-01T00:00:00Z" }));
      const dflt = okData(await listNeedsSubstitute(tx, OWNER, {}, () => new Date("2027-01-18T00:00:00Z"))).items;
      return { bm, narrow, outside, other, owner, ownerB2, wide, reversed, dflt };
    });
    expect(r.bm.map((i) => i.branchId)).toEqual([B1, B1]);
    expect(r.narrow).toHaveLength(1); // Wednesday only
    expect(r.outside).toEqual([]);
    expect(isForbidden(r.other)).toBe(true);
    expect(r.owner).toHaveLength(3);
    expect(r.ownerB2.map((i) => i.branchId)).toEqual([B2]);
    expect(r.wide).toBe("validation.invalid");
    expect(r.reversed).toBe("validation.invalid");
    expect(r.dflt).toHaveLength(3); // from now, 28 days
  });

  it("HR, sales, accountants and teachers get 403; a pending, declined or withdrawn part adds nothing", async () => {
    await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WEEK);
      const win = { from: "2027-01-18T00:00:00Z", to: "2027-01-25T00:00:00Z" };
      okData(await decide(tx, BM, s.p1, "declined"));
      await as(tx, OWNER);
      expect(okData(await listNeedsSubstitute(tx, OWNER, win)).items).toEqual([]);
      const y = await submitAs(tx, { ...WEEK, startsOn: "2027-01-20", endsOn: "2027-01-20" });
      okData(await decide(tx, BM, y.p1, "approved"));
      await as(tx, TEACHER);
      okData(await withdrawLeaveRequest(deps(tx), TEACHER, { id: y.requestId, version: 1 }));
      await as(tx, OWNER);
      expect(okData(await listNeedsSubstitute(tx, OWNER, win)).items).toEqual([]);
      for (const c of [HR, SALES, ACCOUNTANT, TEACHER]) {
        await as(tx, c);
        const e = await refused(async () => listNeedsSubstitute(tx, c, win));
        expect(isForbidden(e), c.role).toBe(true);
        expect((e as ForbiddenError).permission).toBe("leave_decisions.read");
      }
    });
  });
});

describe("withdrawal by the owner or HR, also after the start (#353)", () => {
  it("the owner and HR of the home branch withdraw after the start; the teacher cannot; a manager and HR of another branch are refused", async () => {
    const r = await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WED_FRI);
      const asTeacher = await withdrawLeaveRequest(deps(tx, AFTER_START), TEACHER, { id: s.requestId, version: 1 });
      const view = (c: Ctx) => getLeaveRequest(tx, c, { id: s.requestId }, () => AFTER_START).then((v) => okData(v));
      await as(tx, OWNER);
      const ownerCan = (await view(OWNER)).canWithdraw;
      await as(tx, HR);
      const hrCan = (await view(HR)).canWithdraw;
      await as(tx, BM);
      const bmView = await view(BM);
      const bm = await refused(async () => withdrawLeaveRequest(deps(tx, AFTER_START), BM, { id: s.requestId, version: 1 }));
      await as(tx, HR_B2);
      const hrB2 = await refused(async () => withdrawLeaveRequest(deps(tx, AFTER_START), HR_B2, { id: s.requestId, version: 1 }));
      await as(tx, SALES);
      const sales = await refused(async () => withdrawLeaveRequest(deps(tx, AFTER_START), SALES, { id: s.requestId, version: 1 }));
      await as(tx, HR);
      const byHr = await withdrawLeaveRequest(deps(tx, AFTER_START), HR, { id: s.requestId, version: 1 });
      const again = await withdrawLeaveRequest(deps(tx, AFTER_START), HR, { id: s.requestId, version: 2 });
      const audit = await rows<{ action: string; branch_id: string }>(tx, sql`select action, branch_id::text from audit_log where entity_id = ${s.requestId} and action = 'leave.withdrawn'`);
      const s2 = await submitAs(tx, { ...WED_FRI, startsOn: "2027-01-21" });
      await as(tx, OWNER);
      const byOwner = await withdrawLeaveRequest(deps(tx, AFTER_START), OWNER, { id: s2.requestId, version: 1 });
      return { asTeacher, ownerCan, hrCan, bmView, bm, hrB2, sales, byHr, again, audit, byOwner };
    });
    expect(errCode(r.asTeacher)).toBe("leave.started");
    expect(r.ownerCan).toBe(true);
    expect(r.hrCan).toBe(true);
    expect(r.bmView.canWithdraw).toBe(false);
    expect(isForbidden(r.bm)).toBe(true);
    expect(isForbidden(r.hrB2)).toBe(true);
    expect(isForbidden(r.sales)).toBe(true);
    expect(okData(r.byHr)).toEqual({ version: 2 });
    expect(errCode(r.again)).toBe("leave.not_active");
    expect(r.audit).toHaveLength(1);
    expect(r.audit[0].branch_id).toBe(B1);
    expect(okData(r.byOwner)).toEqual({ version: 2 });
  });

  it("canWithdrawNow follows the same rule", () => {
    const row = { teacher_id: T1, status: "active" as const, home_branch_id: B1, starts_on: "2027-01-20", ends_on: "2027-01-22", starts_time: null, ends_time: null };
    const zone = "Asia/Ho_Chi_Minh";
    expect(canWithdrawNow(OWNER, null, row, AFTER_START, zone)).toBe(true);
    expect(canWithdrawNow(HR, null, row, AFTER_START, zone)).toBe(true);
    expect(canWithdrawNow(HR_B2, null, row, AFTER_START, zone)).toBe(false);
    expect(canWithdrawNow(BM, null, row, NOW, zone)).toBe(false);
    expect(canWithdrawNow(SALES, null, row, NOW, zone)).toBe(false);
    expect(canWithdrawNow(TEACHER, T1, row, NOW, zone)).toBe(true);
    expect(canWithdrawNow(TEACHER, T1, row, AFTER_START, zone)).toBe(false);
    expect(canWithdrawNow(TEACHER, T2, row, NOW, zone)).toBe(false);
    expect(canWithdrawNow(OWNER, null, { ...row, status: "withdrawn" }, NOW, zone)).toBe(false);
  });
});

describe("notifications (#105)", () => {
  it("a manager's 'requested' row shows the part's status once decided; the note is read only for the decision kinds", async () => {
    const r = await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WEEK);
      await as(tx, BM);
      const before = okData(await listMyNotifications(tx, BM)).items.find((n) => n.leave?.partId === s.p1)!;
      okData(await decide(tx, BM, s.p1, "declined", "Bận (mẫu)"));
      const after = okData(await listMyNotifications(tx, BM)).items.find((n) => n.leave?.partId === s.p1 && n.kind === "leave.requested")!;
      await as(tx, TEACHER);
      const own = okData(await listMyNotifications(tx, TEACHER)).items.find((n) => n.kind === "leave.declined" && n.leave?.partId === s.p1)!;
      return { before, after, own };
    });
    expect(r.before.leave).toMatchObject({ partStatus: "pending", note: null });
    expect(r.after.leave).toMatchObject({ partStatus: "declined", note: null });
    expect(r.own.leave).toMatchObject({ partStatus: "declined", note: "Bận (mẫu)" });
  });
});

describe("tenant isolation", () => {
  it("another center's owner reads and decides nothing of this center's parts", async () => {
    const OWNER_B: Ctx = { tenantId: B.id, userId: B.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: B.branches.map((b) => b.id) };
    await inRollback(TEACHER, async (tx) => {
      const s = await submitAs(tx, WEEK);
      await as(tx, OWNER_B);
      expect(isForbidden(await refused(async () => getLeavePart(tx, OWNER_B, { id: s.p1 })))).toBe(true);
      expect(isForbidden(await refused(async () => decideLeavePart({ tx }, OWNER_B, { id: s.p1, version: 1, decision: "approved", note: null })))).toBe(true);
      expect(okData(await listLeaveInbox(tx, OWNER_B, { filter: "pending" })).items.some((i) => i.partId === s.p1 || i.partId === s.p2 || i.teacherId === T1)).toBe(false);
    });
  });
});

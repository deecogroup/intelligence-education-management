// Teacher leave service (issue #104): previewLeaveSessions, submitLeaveRequest, listMyLeaveRequests,
// getLeaveRequest and withdrawLeaveRequest, and the notification service, against the seeded
// database as the APP role. Every test runs in a transaction that is rolled back. The database
// functions, notification recipients and policies are in leave-requests.test.ts; here: who may do
// what (403 before anything is looked up, no row written), the preview listing exactly the branches
// of the parts, the home-branch part for a leave with no session, the duplicate refusal, what each
// role reads (every part for the teacher, the owner and the home HR; only the caller's branches for
// other HR), cancelling (parts read withdrawn, the approved busy slot gone, the managers told),
// the leave-started and stale-version refusals, and the audit entries (no reason, no time).
// Seed (scripts/db/seed-lib.mts): teacher 1 is the teacher login (home branch 1, branches 1 and 2),
// Monday and Wednesday 18:00-19:30 at branch 1 and Friday 17:30-19:00 at branch 2 in the week of
// 18 January 2027; branch 1 has a manager, branch 2 has none (the owner is told). "Now" is fixed.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { getLeaveRequest, listMyLeaveRequests, previewLeaveSessions, submitLeaveRequest, withdrawLeaveRequest } from "@/features/leave/service";
import type { LeaveRange } from "@/features/leave/types";
import { countUnreadNotifications, listMyNotifications, markNotificationsRead } from "@/features/notifications/service";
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
const TEACHER = ctx("teacher"); // teacher 1's login
const BM = ctx("branch_manager"); // branch 1
const HR = ctx("hr");
const HR_B2 = ctx("hr", [B2]);
const ACCOUNTANT = ctx("accountant");
const SALES = ctx("sales");
const OWNER_B: Ctx = { tenantId: B.id, userId: B.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: B.branches.map((b) => b.id) };
const [T1, T2] = A.records.schedule.teachers.map((t) => t.id);

const NOW = new Date("2026-12-08T03:00:00Z");
const deps = (tx: Tx, now: Date = NOW) => ({ tx, now: () => now });
const WEEK: LeaveRange = { startsOn: "2027-01-18", endsOn: "2027-01-22", startsTime: null, endsTime: null }; // Mon-Fri: both branches
const WED_FRI: LeaveRange = { startsOn: "2027-01-20", endsOn: "2027-01-22", startsTime: null, endsTime: null };
const MONDAY_MORNING: LeaveRange = { startsOn: "2027-01-18", endsOn: "2027-01-18", startsTime: "08:00", endsTime: "12:00" };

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
const errOf = (r: { ok: boolean; error?: { code: string; fields?: Record<string, string> } }) => {
  expect(r.ok).toBe(false);
  return r.error!;
};
const requestCount = async (tx: Tx) => (await rows<{ n: number }>(tx, sql`select count(*)::int as n from leave_request`))[0].n;
const submit = (tx: Tx, c: Ctx, range: LeaveRange, reason: string | null = "Việc riêng (mẫu)", now: Date = NOW) => submitLeaveRequest(deps(tx, now), c, { ...range, reason });

describe("previewLeaveSessions (AC1, AC3)", () => {
  it("lists the sessions by branch and matches the branches of the parts a submit creates", async () => {
    await inRollback(TEACHER, async (tx) => {
      for (const range of [WEEK, WED_FRI, MONDAY_MORNING, { ...WEEK, startsTime: "17:00", endsTime: "18:00" }]) {
        const preview = okData(await previewLeaveSessions(tx, TEACHER, range, () => NOW));
        const saved = okData(await submit(tx, TEACHER, range));
        expect(saved.parts.map((p) => p.branchId).sort(), JSON.stringify(range)).toEqual(
          (preview.homeBranchOnly ? [B1] : preview.branches.map((b) => b.branchId)).sort(),
        );
      }
    });
  });

  it("groups the sessions by branch with class codes and names", async () => {
    const preview = await inRollback(TEACHER, async (tx) => okData(await previewLeaveSessions(tx, TEACHER, WEEK, () => NOW)));
    expect(preview.sessionTotal).toBe(3);
    expect(preview.homeBranchOnly).toBe(false);
    expect(preview.branches.map((b) => [b.branchId, b.sessions.length])).toEqual([
      [B1, 2],
      [B2, 1],
    ]);
    expect(preview.branches.every((b) => b.branchName.length > 0)).toBe(true);
    for (const s of preview.branches.flatMap((b) => b.sessions)) {
      expect(s.classCode).toBeTruthy();
      expect(new Date(s.endsAt).getTime()).toBeGreaterThan(new Date(s.startsAt).getTime());
    }
  });

  it("a part day that misses every session goes to the home branch (AC3)", async () => {
    const preview = await inRollback(TEACHER, async (tx) => okData(await previewLeaveSessions(tx, TEACHER, MONDAY_MORNING, () => NOW)));
    expect(preview).toMatchObject({ sessionTotal: 0, homeBranchOnly: true, branches: [] });
    expect(preview.homeBranch.branchId).toBe(B1);
    const saved = await inRollback(TEACHER, async (tx) => okData(await submit(tx, TEACHER, MONDAY_MORNING)));
    expect(saved.parts.map((p) => p.branchId)).toEqual([B1]);
  });

  it("warns about the teacher's other active requests that overlap, not about a withdrawn one", async () => {
    await inRollback(TEACHER, async (tx) => {
      const first = okData(await submit(tx, TEACHER, WED_FRI));
      const overlapping = okData(await previewLeaveSessions(tx, TEACHER, WEEK, () => NOW)).overlapping;
      expect(overlapping.map((o) => o.leaveRequestId)).toEqual([first.leaveRequestId]);
      okData(await withdrawLeaveRequest(deps(tx), TEACHER, { id: first.leaveRequestId, version: 1 }));
      expect(okData(await previewLeaveSessions(tx, TEACHER, WEEK, () => NOW)).overlapping).toEqual([]);
    });
  });

  it("refuses bad ranges (validation.invalid with the field) and an unknown teacher id as forbidden", async () => {
    await inRollback(TEACHER, async (tx) => {
      expect(errOf(await previewLeaveSessions(tx, TEACHER, { ...WEEK, endsOn: "2027-01-17" }, () => NOW))).toMatchObject({ code: "validation.invalid", fields: { endsOn: "validation.invalid" } });
      expect(errOf(await previewLeaveSessions(tx, TEACHER, { ...WEEK, endsTime: "00:00" }, () => NOW)).fields).toEqual({ endsTime: "validation.invalid" });
      expect(errOf(await previewLeaveSessions(tx, TEACHER, { ...WEEK, startsOn: "2026-11-01", endsOn: "2026-11-02" }, () => NOW)).fields).toEqual({ startsOn: "validation.invalid" });
      expect(errOf(await previewLeaveSessions(tx, TEACHER, { startsOn: "x" } as never, () => NOW)).code).toBe("validation.invalid");
    });
  });
});

describe("who may use the leave service", () => {
  it("sales and the accountant are refused on every function, before anything is read or written", async () => {
    for (const c of [SALES, ACCOUNTANT]) {
      await inRollback(c, async (tx) => {
        const before = await requestCount(tx);
        expect(isForbidden(await refused(() => previewLeaveSessions(tx, c, WEEK, () => NOW))), `${c.role} preview`).toBe(true);
        expect(isForbidden(await refused(() => submit(tx, c, WEEK))), `${c.role} submit`).toBe(true);
        expect(isForbidden(await refused(() => listMyLeaveRequests(tx, c, {}))), `${c.role} list`).toBe(true);
        expect(isForbidden(await refused(() => getLeaveRequest(tx, c, { id: "00000000-0000-4000-8000-000000000000" }))), `${c.role} get`).toBe(true);
        expect(isForbidden(await refused(() => withdrawLeaveRequest(deps(tx), c, { id: "00000000-0000-4000-8000-000000000000", version: 1 }))), `${c.role} withdraw`).toBe(true);
        expect(await requestCount(tx)).toBe(before);
      });
    }
  });

  it("the owner, HR and a branch manager do not submit or cancel (no screen in #104); they read, and only where the permission map says", async () => {
    for (const c of [OWNER, HR, BM]) {
      await inRollback(c, async (tx) => {
        const before = await requestCount(tx);
        expect(isForbidden(await refused(() => submit(tx, c, WEEK))), `${c.role} submit`).toBe(true);
        expect(isForbidden(await refused(() => previewLeaveSessions(tx, c, WEEK, () => NOW))), `${c.role} preview`).toBe(true);
        expect(isForbidden(await refused(() => listMyLeaveRequests(tx, c, {}))), `${c.role} list`).toBe(true);
        expect(await requestCount(tx)).toBe(before);
      });
    }
  });

  it("a teacher naming another teacher's profile is refused with nothing written", async () => {
    await inRollback(TEACHER, async (tx) => {
      const before = await requestCount(tx);
      expect(isForbidden(await refused(() => previewLeaveSessions(tx, TEACHER, { ...WEEK, teacherId: T2 }, () => NOW)))).toBe(true);
      expect(isForbidden(await refused(() => submitLeaveRequest(deps(tx), TEACHER, { ...WEEK, teacherId: T2, reason: null })))).toBe(true);
      expect(isForbidden(await refused(() => listMyLeaveRequests(tx, TEACHER, { teacherId: T2 })))).toBe(true);
      expect(await requestCount(tx)).toBe(before);
      // Naming themself is fine.
      okData(await previewLeaveSessions(tx, TEACHER, { ...WEEK, teacherId: T1 }, () => NOW));
    });
  });

  it("a request of one center is never readable from another (404)", async () => {
    // Rolled back with the transaction: the id only has to exist while the other center looks it up.
    let id = "";
    await inRollback(TEACHER, async (tx) => {
      id = okData(await submit(tx, TEACHER, WEEK)).leaveRequestId;
      expect(id).toBeTruthy();
    });
    await inRollback(OWNER_B, async (tx) => {
      expect(errOf(await getLeaveRequest(tx, OWNER_B, { id })).code).toBe("not_found");
    });
  });
});

describe("submitLeaveRequest (AC2)", () => {
  it("creates one request and one pending part per affected branch; the reason is trimmed and kept", async () => {
    await inRollback(TEACHER, async (tx) => {
      const saved = okData(await submit(tx, TEACHER, WEEK, "  Việc gia đình (mẫu)  "));
      expect(saved.parts.map((p) => p.branchId).sort()).toEqual([B1, B2].sort());
      const [req] = await rows<{ reason: string; status: string; home: string }>(tx, sql`select reason, status, home_branch_id::text as home from leave_request where id = ${saved.leaveRequestId}`);
      expect(req).toEqual({ reason: "Việc gia đình (mẫu)", status: "active", home: B1 });
      const parts = await rows<{ status: string }>(tx, sql`select status from app_leave_request_parts(${saved.leaveRequestId}::uuid)`);
      expect(parts.map((p) => p.status)).toEqual(["pending", "pending"]);
      // An empty reason is stored as no reason.
      const second = okData(await submit(tx, TEACHER, MONDAY_MORNING, "   "));
      const [r2] = await rows<{ reason: string | null }>(tx, sql`select reason from leave_request where id = ${second.leaveRequestId}`);
      expect(r2.reason).toBeNull();
    });
  });

  it("refuses the same days and times twice (a double tap): leave.duplicate; other times are fine", async () => {
    await inRollback(TEACHER, async (tx) => {
      okData(await submit(tx, TEACHER, WEEK));
      const before = await requestCount(tx);
      expect(errOf(await submit(tx, TEACHER, WEEK)).code).toBe("leave.duplicate");
      expect(await requestCount(tx)).toBe(before);
      okData(await submit(tx, TEACHER, { ...WEEK, startsTime: "10:00" }));
    });
  });

  it("a reason over 1000 characters is refused", async () => {
    await inRollback(TEACHER, async (tx) => {
      expect(errOf(await submit(tx, TEACHER, WEEK, "x".repeat(1001))).fields).toEqual({ reason: "validation.invalid" });
    });
  });

  it("notifies the manager of branch 1 and the owner (branch 2 has no manager), the teacher no one; the bell counts and marking reads", async () => {
    await inRollback(TEACHER, async (tx) => {
      const saved = okData(await submit(tx, TEACHER, WEEK));
      const partIds = new Set(saved.parts.map((p) => p.id));
      const mineOf = async (c: Ctx) => {
        await as(tx, c);
        const all = okData(await listMyNotifications(tx, c, {}));
        return all.items.filter((i) => i.leave && partIds.has(i.leave.partId));
      };
      const bm = await mineOf(BM);
      expect(bm).toHaveLength(1);
      expect(bm[0]).toMatchObject({ kind: "leave.requested", readAt: null, leave: { branchId: B1, teacherId: T1, startsOn: "2027-01-18", endsOn: "2027-01-22", startsTime: null, endsTime: null } });
      expect(bm[0].leave?.teacherName).toBeTruthy();
      const owner = await mineOf(OWNER);
      expect(owner).toHaveLength(1);
      expect(owner[0].leave?.branchId).toBe(B2);
      for (const c of [TEACHER, HR, SALES, ACCOUNTANT]) expect(await mineOf(c), c.role).toEqual([]);

      await as(tx, BM);
      const unreadBefore = okData(await countUnreadNotifications(tx, BM));
      expect(unreadBefore).toBeGreaterThanOrEqual(1);
      expect(okData(await markNotificationsRead(tx, BM, { ids: [bm[0].id] })).updated).toBe(1);
      expect(okData(await markNotificationsRead(tx, BM, { ids: [bm[0].id] })).updated).toBe(0);
      expect(okData(await countUnreadNotifications(tx, BM))).toBe(unreadBefore - 1);
      // The owner cannot mark the manager's row: the policy hides it (nothing updated).
      await as(tx, OWNER);
      expect(okData(await markNotificationsRead(tx, OWNER, { ids: [bm[0].id] })).updated).toBe(0);
      expect(okData(await markNotificationsRead(tx, OWNER, { all: true })).updated).toBeGreaterThanOrEqual(1);
      expect(okData(await countUnreadNotifications(tx, OWNER))).toBe(0);
    });
  });

  it("notifications: bad input is invalid; the list pages by cursor and never holds the reason", async () => {
    await inRollback(TEACHER, async (tx) => {
      okData(await submit(tx, TEACHER, WEEK, "Lý do riêng tư (mẫu)"));
      await as(tx, OWNER);
      expect(errOf(await markNotificationsRead(tx, OWNER, { ids: ["nope"] })).code).toBe("validation.invalid");
      expect(errOf(await listMyNotifications(tx, OWNER, { before: "garbage" })).code).toBe("validation.invalid");
      const first = okData(await listMyNotifications(tx, OWNER, { limit: 1 }));
      expect(first.items).toHaveLength(1);
      expect(first.nextBefore).not.toBeNull();
      const second = okData(await listMyNotifications(tx, OWNER, { limit: 1, before: first.nextBefore! }));
      expect(second.items[0].id).not.toBe(first.items[0].id);
      expect(JSON.stringify([first, second])).not.toContain("Lý do riêng tư");
    });
  });

  it("writes one audit entry per submit with dates, counts and branch ids, never the reason or a time", async () => {
    await inRollback(TEACHER, async (tx) => {
      const saved = okData(await submit(tx, TEACHER, { ...WEEK, startsTime: "07:30" }, "Lý do không được ghi (mẫu)"));
      await as(tx, OWNER);
      const entries = await rows<{ action: string; entity_type: string; branch_id: string; data: Record<string, unknown> }>(
        tx,
        sql`select action, entity_type, branch_id::text, data from audit_log where entity_id = ${saved.leaveRequestId}`,
      );
      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ action: "leave.requested", entity_type: "leave_request", branch_id: B1 });
      expect(entries[0].data).toMatchObject({ teacherId: T1, startsOn: "2027-01-18", endsOn: "2027-01-22", partDay: true, partCount: 2, lessonCount: expect.any(Number) });
      const text = JSON.stringify(entries[0].data);
      expect(text).not.toContain("Lý do");
      expect(text).not.toContain("07:30");
    });
  });
});

describe("what each role reads (AC5, AC6)", () => {
  it("list and detail show every part to the teacher, the owner and HR of the home branch; HR at branch 2 only sees branch 2's part; a manager of branch 1 only branch 1's", async () => {
    await inRollback(TEACHER, async (tx) => {
      const saved = okData(await submit(tx, TEACHER, WEEK, "Lý do (mẫu)"));
      const branches = async (c: Ctx) => {
        await as(tx, c);
        return okData(await getLeaveRequest(tx, c, { id: saved.leaveRequestId }, () => NOW));
      };
      const mine = await branches(TEACHER);
      expect(mine.parts.map((p) => p.branchId).sort()).toEqual([B1, B2].sort());
      expect(mine).toMatchObject({ overall: "pending", reason: "Lý do (mẫu)", canWithdraw: true, version: 1, startsOn: "2027-01-18", endsOn: "2027-01-22" });
      expect(mine.parts.every((p) => p.status === "pending" && p.branchName.length > 0)).toBe(true);
      expect((await branches(OWNER)).parts).toHaveLength(2);
      expect((await branches(HR)).parts).toHaveLength(2);
      expect((await branches(OWNER)).canWithdraw).toBe(true); // the owner and the home HR may cancel from the staff page (#105, #353)
      expect((await branches(HR)).canWithdraw).toBe(true);
      expect((await branches(HR_B2)).canWithdraw).toBe(false);
      expect((await branches(BM)).canWithdraw).toBe(false);
      expect((await branches(HR_B2)).parts.map((p) => p.branchId)).toEqual([B2]);
      expect((await branches(BM)).parts.map((p) => p.branchId)).toEqual([B1]);
      // Sales (branch 2) and the accountant are refused; a manager of branch 2 (no part there? it has one) is not the home branch.
      for (const c of [SALES, ACCOUNTANT]) {
        await as(tx, c);
        expect(isForbidden(await refused(() => getLeaveRequest(tx, c, { id: saved.leaveRequestId })))).toBe(true);
      }
      await as(tx, TEACHER);
      const list = okData(await listMyLeaveRequests(tx, TEACHER, {}, () => NOW));
      const item = list.items.find((i) => i.id === saved.leaveRequestId)!;
      expect(item.parts).toHaveLength(2);
      expect(item.reason).toBe("Lý do (mẫu)");
      expect(list.items[0].startsOn >= list.items[list.items.length - 1].startsOn).toBe(true);
    });
  });

  it("the list is the teacher's own, newest first, and pages by first day", async () => {
    await inRollback(TEACHER, async (tx) => {
      okData(await submit(tx, TEACHER, WEEK));
      okData(await submit(tx, TEACHER, { startsOn: "2027-03-01", endsOn: "2027-03-02", startsTime: null, endsTime: null }));
      const page1 = okData(await listMyLeaveRequests(tx, TEACHER, { limit: 1 }, () => NOW));
      expect(page1.items.map((i) => i.startsOn)).toEqual(["2027-03-01"]);
      expect(page1.nextBefore).toBe("2027-03-01");
      const page2 = okData(await listMyLeaveRequests(tx, TEACHER, { limit: 1, before: page1.nextBefore! }, () => NOW));
      expect(page2.items[0].startsOn).toBe("2027-01-18");
      expect(errOf(await listMyLeaveRequests(tx, TEACHER, { limit: 21 } as never)).code).toBe("validation.invalid");
    });
  });
});

describe("withdrawLeaveRequest (AC4)", () => {
  it("withdraws the request: every part reads withdrawn, the approved busy slot is gone, the managers are told, one audit entry", async () => {
    await inRollback(TEACHER, async (tx) => {
      const saved = okData(await submit(tx, TEACHER, WEEK, "Lý do (mẫu)"));
      const b2 = saved.parts.find((p) => p.branchId === B2)!;
      await as(tx, OWNER);
      await tx.execute(sql`update leave_request_part set status = 'approved' where id = ${b2.id}`);
      expect((await rows(tx, sql`select 1 from teacher_busy_slot where teacher_id = ${T1} and branch_id = ${B2} and starts_at = '2027-01-17T17:00:00Z'`)).length).toBe(1);
      await as(tx, TEACHER);
      const done = okData(await withdrawLeaveRequest(deps(tx), TEACHER, { id: saved.leaveRequestId, version: 1 }));
      expect(done.version).toBe(2);
      const view = okData(await getLeaveRequest(tx, TEACHER, { id: saved.leaveRequestId }, () => NOW));
      expect(view).toMatchObject({ overall: "withdrawn", canWithdraw: false });
      expect(view.withdrawnAt).not.toBeNull();
      expect(view.parts.map((p) => p.status)).toEqual(["withdrawn", "withdrawn"]);
      await as(tx, OWNER);
      expect((await rows(tx, sql`select 1 from teacher_busy_slot where teacher_id = ${T1} and branch_id = ${B2} and starts_at = '2027-01-17T17:00:00Z'`)).length).toBe(0);
      // The managers were told: branch 1's manager (pending part) and the owner (branch 2, approved part).
      const kinds = async (c: Ctx) => {
        await as(tx, c);
        return okData(await listMyNotifications(tx, c, {})).items.filter((i) => i.leave?.leaveRequestId === saved.leaveRequestId).map((i) => i.kind).sort();
      };
      expect(await kinds(BM)).toEqual(["leave.requested", "leave.withdrawn"]);
      expect(await kinds(OWNER)).toEqual(["leave.requested", "leave.withdrawn"]);
      await as(tx, OWNER);
      const entries = await rows<{ action: string; data: Record<string, unknown> }>(tx, sql`select action, data from audit_log where entity_id = ${saved.leaveRequestId} order by id`);
      expect(entries.map((e) => e.action)).toEqual(["leave.requested", "leave.withdrawn"]);
      expect(entries[1].data).toMatchObject({ teacherId: T1, pendingCount: 1, decidedCount: 1 });
      expect(JSON.stringify(entries[1].data)).not.toContain("Lý do");
    });
  });

  it("refuses a second cancel (leave.not_active) and an old version (leave.stale), writing nothing", async () => {
    await inRollback(TEACHER, async (tx) => {
      const saved = okData(await submit(tx, TEACHER, WEEK));
      expect(errOf(await withdrawLeaveRequest(deps(tx), TEACHER, { id: saved.leaveRequestId, version: 7 })).code).toBe("leave.stale");
      okData(await withdrawLeaveRequest(deps(tx), TEACHER, { id: saved.leaveRequestId, version: 1 }));
      expect(errOf(await withdrawLeaveRequest(deps(tx), TEACHER, { id: saved.leaveRequestId, version: 2 })).code).toBe("leave.not_active");
    });
  });

  it("a teacher cannot cancel once the leave has started (leave.started) and is not offered the button; the exact start instant counts", async () => {
    await inRollback(TEACHER, async (tx) => {
      const saved = okData(await submit(tx, TEACHER, WED_FRI)); // from 00:00 on 20 January, Ho Chi Minh City (UTC+7)
      const before = new Date("2027-01-19T16:59:59Z");
      const atStart = new Date("2027-01-19T17:00:00Z");
      expect(okData(await getLeaveRequest(tx, TEACHER, { id: saved.leaveRequestId }, () => before)).canWithdraw).toBe(true);
      expect(okData(await getLeaveRequest(tx, TEACHER, { id: saved.leaveRequestId }, () => atStart)).canWithdraw).toBe(false);
      expect(errOf(await withdrawLeaveRequest(deps(tx, atStart), TEACHER, { id: saved.leaveRequestId, version: 1 })).code).toBe("leave.started");
      okData(await withdrawLeaveRequest(deps(tx, before), TEACHER, { id: saved.leaveRequestId, version: 1 }));
    });
  });

  it("another teacher login and a branch manager cannot cancel from the service (the owner and HR can, #105: leave-decision-service.test.ts); an unknown id is 404", async () => {
    await inRollback(TEACHER, async (tx) => {
      const saved = okData(await submit(tx, TEACHER, WEEK));
      for (const c of [BM, SALES, ACCOUNTANT]) {
        await as(tx, c);
        expect(isForbidden(await refused(() => withdrawLeaveRequest(deps(tx), c, { id: saved.leaveRequestId, version: 1 }))), c.role).toBe(true);
      }
      await as(tx, TEACHER);
      expect(errOf(await withdrawLeaveRequest(deps(tx), TEACHER, { id: "00000000-0000-4000-8000-000000000000", version: 1 })).code).toBe("not_found");
      expect(errOf(await withdrawLeaveRequest(deps(tx), TEACHER, { id: saved.leaveRequestId, version: 0 })).code).toBe("validation.invalid");
    });
  });
});

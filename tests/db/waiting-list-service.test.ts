// Waiting list of a planned class and the class opening (issue #145) as the APP role under
// row-level security: who may (owner, branch manager, sales of the class's branch; HR, accountant and
// teacher 403 on every function; another branch or center 404), adding leads and enrolled students
// (one INSERT for a batch), the refusals (other branch, left student, duplicate, already on the
// roster, class not planned), withdraw (stale version), the offered mark and clearing it, confirming
// the opening (sessions with teacher and room, offered marks, audit, already scheduled, sales 403,
// clashes need an override), the alert at the minimum reaching the right bells, the roster add and
// the move placing the entry, and a fixed number of statements for the list. Fixtures are written as
// the owner inside rolled-back transactions; nothing is committed. Dates are relative to today in
// the tenant's zone.
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import * as schema from "@/db/schema";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { moveStudentToClass } from "@/features/classes/move";
import { addDays } from "@/features/classes/plan";
import { addStudentsToClass } from "@/features/classes/roster";
import { previewClassClashes } from "@/features/classes/service";
import { listMyNotifications } from "@/features/notifications/service";
import { addToWaitingList, confirmClassOpening, getWaitingList, searchWaitingCandidates, setWaitingOffer, withdrawFromWaitingList } from "@/features/waiting-list/service";
import type { StaffContext } from "@/lib/auth/session";
import { todayIn } from "@/lib/format/date";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const [starters] = A.records.courses; // offered at both branches
const [T1] = A.records.schedule.teachers; // teaches at both branches
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const d = (n: number) => addDays(TODAY, n);
/** A Sunday two weeks away: the seed's teachers have no lessons then, so the clashes of a case are its own. */
const START = (() => {
  const day = d(14);
  const weekday = new Date(`${day}T12:00:00Z`).getUTCDay() || 7;
  return addDays(day, (7 - weekday) % 7);
})();

function ctx(role: StaffRole, t = A, over: Partial<StaffContext> = {}): StaffContext {
  const u = t.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds, ...over };
}
const owner = () => ctx("owner");
const manager = () => ctx("branch_manager"); // branch 1
const sales = () => ctx("sales"); // branch 2

let app: { db: Db; close: () => Promise<void> };
let counting: { db: Db; reset: () => void; count: () => number; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  let n = 0;
  const client = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  counting = { db: drizzle(client, { schema, logger: { logQuery: () => void n++ } }), reset: () => void (n = 0), count: () => n, close: () => client.end({ timeout: 5 }) };
});
afterAll(async () => {
  await app?.close();
  await counting?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(first: StaffContext, fn: (tx: Tx) => Promise<T>, db: Db = app.db): Promise<T> {
  let out: T | undefined;
  await withTenant(
    first,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const as = (tx: Tx, c: StaffContext) => setRequestContext(tx, c);
async function refusal(p: Promise<unknown>): Promise<ForbiddenError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ForbiddenError) return e;
    throw e;
  }
  throw new Error("expected a ForbiddenError");
}
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const code = (r: { ok: boolean; error?: { code: string } }) => (r.ok ? "ok" : r.error!.code);
const okData = <T,>(r: { ok: boolean; data?: T; error?: { code: string; details?: unknown } }): T => {
  if (!r.ok) throw new Error(`expected ok, got ${r.error?.code} ${JSON.stringify(r.error?.details ?? "").slice(0, 600)}`);
  return r.data as T;
};

let seq = 0;
type World = { classId: string; roomId: string; branchId: string };
/** ISO weekday (1 = Monday) of a local date. */
const isoWeekday = (day: string) => new Date(`${day}T12:00:00Z`).getUTCDay() || 7;

/** As the owner: a planned class without sessions at `branchId`, with a pattern on the weekday of START. */
async function world(tx: Tx, o: { branchId?: string; min?: number | null; max?: number; status?: string; pattern?: boolean } = {}): Promise<World> {
  seq += 1;
  const branchId = o.branchId ?? B2;
  const [r] = await rows<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${branchId}, ${`Phòng KT145 ${Date.now().toString(36)}-${seq}`}, 12) returning id`);
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, min_students, status)
        values (${A.id}, ${branchId}, ${starters.id}, ${`KT145-${Date.now().toString(36)}-${seq}`.slice(0, 30)}, 'Lớp Kiểm Thử Danh Sách Chờ (Mẫu)', ${START},
                ${o.max ?? 10}, ${o.min === undefined ? 3 : o.min}, ${o.status ?? "planned"}) returning id`,
  );
  if (o.pattern !== false) {
    await tx.execute(sql`insert into class_pattern (tenant_id, branch_id, class_id, weekday, start_time, end_time, time_zone)
      values (${A.id}, ${branchId}, ${c.id}, ${isoWeekday(START)}, '18:00', '19:30', 'Asia/Ho_Chi_Minh')`);
  }
  return { classId: c.id, roomId: r.id, branchId };
}

/** A fake lead (a student with status lead) at `branchId`. */
async function lead(tx: Tx, branchId = B2, name = "Học Viên Chờ Lớp"): Promise<string> {
  seq += 1;
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${A.id}, ${branchId}, ${`KT145-${Date.now().toString(36)}-${seq}`}, ${`${name} ${seq} (Mẫu)`}) returning id`,
  );
  return s.id;
}
/** A student with an active enrolment in the course (status enrolled). */
async function enrolled(tx: Tx, branchId = B2) {
  const studentId = await lead(tx, branchId, "Học Viên Đang Học");
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${branchId}, ${studentId}, ${starters.id}, ${d(-30)}, 24) returning id`,
  );
  await tx.execute(sql`update student set status = 'enrolled' where id = ${studentId} and status = 'lead'`);
  return { studentId, enrolmentId: e.id };
}
async function leads(tx: Tx, n: number, branchId = B2) {
  const out: string[] = [];
  for (let i = 0; i < n; i++) out.push(await lead(tx, branchId));
  return out;
}
const add = (tx: Tx, c: StaffContext, classId: string, studentIds: string[], extra: Record<string, unknown> = {}) => addToWaitingList({ tx }, c, { classId, studentIds, ...extra });
const classVersion = async (tx: Tx, classId: string) => (await rows<{ version: number }>(tx, sql`select version from class where id = ${classId}`))[0].version;
type AuditRow = { action: string; entity_type: string; entity_id: string; branch_id: string; data: Record<string, unknown> };
const auditsOf = (tx: Tx, action: string, classId: string) =>
  rows<AuditRow>(tx, sql`select action, entity_type, entity_id::text, branch_id::text, data from audit_log where action = ${action} and data->>'classId' = ${classId} order by id`);
const entriesOf = (tx: Tx, classId: string) =>
  rows<{ id: string; student_id: string; status: string; offered_at: Date | null; offered_by: string | null; version: number; note: string | null }>(
    tx,
    sql`select id::text, student_id::text, status, offered_at, offered_by::text, version, note from waiting_list_entry where class_id = ${classId} order by added_at, id`,
  );

describe("adding (AC1)", () => {
  it("owner, branch manager and sales add leads and enrolled students at the end of the queue; audited; positions follow the order", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w1 = await world(tx, { branchId: B1 });
      const w2 = await world(tx, { branchId: B2 });
      const [l1, l2] = await leads(tx, 2, B1);
      const s1 = await enrolled(tx, B1);
      const [m1] = await leads(tx, 1, B2);
      const [m2] = await leads(tx, 1, B2);
      await as(tx, manager());
      const byManager = await add(tx, manager(), w1.classId, [l1, s1.studentId], { note: "  Học buổi tối  " });
      await as(tx, owner());
      const byOwner = await add(tx, owner(), w1.classId, [l2]);
      await as(tx, sales());
      const bySales = await add(tx, sales(), w2.classId, [m1]);
      await as(tx, owner());
      const list = okData(await getWaitingList(tx, owner(), { classId: w1.classId }));
      await as(tx, sales());
      const salesList = okData(await getWaitingList(tx, sales(), { classId: w2.classId }));
      await as(tx, owner());
      const added = await auditsOf(tx, "waiting_list.added", w1.classId);
      return { w1, byManager, byOwner, bySales, list, salesList, added, l1, l2, s1, m1, m2 };
    });
    expect(okData(r.byManager)).toEqual({ added: 2, waitingCount: 2, minimumReached: false });
    expect(okData(r.byOwner)).toEqual({ added: 1, waitingCount: 3, minimumReached: true });
    expect(okData(r.bySales)).toEqual({ added: 1, waitingCount: 1, minimumReached: false });
    // added_at is the clock at insert (0122), so the queue keeps the insertion order inside a batch
    // and inside one transaction: l1 and s1 in the order given, then l2.
    expect(r.list.waiting.map((e) => e.position)).toEqual([1, 2, 3]);
    expect(r.list.waiting.map((e) => e.studentId)).toEqual([r.l1, r.s1.studentId, r.l2]);
    const entry = (id: string) => r.list.waiting.find((e) => e.studentId === id)!;
    expect(entry(r.l1)).toMatchObject({ studentStatus: "lead", note: "Học buổi tối", status: "waiting", offeredAt: null, enrolmentId: null });
    expect(entry(r.l2)).toMatchObject({ studentStatus: "lead", note: null });
    expect(entry(r.s1.studentId)).toMatchObject({ enrolmentId: r.s1.enrolmentId, note: "Học buổi tối" });
    expect(["lead", "enrolled"]).toContain(entry(r.s1.studentId).studentStatus);
    expect(r.list).toMatchObject({ waitingCount: 3, minimumReached: true, rosterCount: 0, canEdit: true, canConfirm: true, class: { status: "planned", minStudents: 3, maxStudents: 10, unscheduled: true } });
    expect(r.salesList).toMatchObject({ canEdit: true, canWithdraw: true, canConfirm: false, waitingCount: 1, minimumReached: false });
    // One audit entry per entry, ids and counts only (never names or the note).
    expect(r.added).toHaveLength(3);
    expect(r.added.find((a) => a.data.studentId === r.l1)).toMatchObject({ entity_type: "waiting_list_entry", branch_id: B1, data: { classId: r.w1.classId, status: "lead", waitingCount: 2, minimumReached: false } });
    expect(JSON.stringify(r.added)).not.toContain("Học buổi tối");
  });

  it("the candidate search offers leads and enrolled students of the branch, not those waiting or on the roster, at most 50", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B1 });
      const [waiting, free] = await leads(tx, 2, B1);
      const other = await lead(tx, B2);
      const left = await lead(tx, B1);
      await tx.execute(sql`update student set status = 'left', leaving_reason = 'other' where id = ${left}`);
      const rostered = await enrolled(tx, B1);
      await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on) values (${A.id}, ${B1}, ${w.classId}, ${rostered.enrolmentId}, ${rostered.studentId}, ${START})`);
      okData(await add(tx, owner(), w.classId, [waiting]));
      const found = okData(await searchWaitingCandidates(tx, owner(), { classId: w.classId, q: "Chờ Lớp" }));
      const byCode = okData(await searchWaitingCandidates(tx, owner(), { classId: w.classId, q: (await rows<{ c: string }>(tx, sql`select student_code as c from student where id = ${free}`))[0].c.toLowerCase() }));
      const all = okData(await searchWaitingCandidates(tx, owner(), { classId: w.classId }));
      return { found, byCode, all, ids: { waiting, free, other, left, rostered: rostered.studentId } };
    });
    const ids = (c: { candidates: { studentId: string }[] }) => c.candidates.map((x) => x.studentId);
    expect(ids(r.found)).toContain(r.ids.free);
    expect(ids(r.found)).not.toContain(r.ids.waiting);
    expect(ids(r.byCode)).toEqual([r.ids.free]);
    for (const hidden of [r.ids.waiting, r.ids.other, r.ids.left, r.ids.rostered]) expect(ids(r.all)).not.toContain(hidden);
    expect(r.all.candidates.length).toBeLessThanOrEqual(50);
    expect(r.all.candidates.every((c) => c.status === "lead" || c.status === "enrolled")).toBe(true);
  });

  it("refuses: other branch 422, left student 422, duplicate 409, on the roster 409, class not planned 409, hidden or unknown student 404, bad input", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B1 });
      const [ok1, dup] = await leads(tx, 2, B1);
      const otherBranch = await lead(tx, B2);
      const left = await lead(tx, B1);
      await tx.execute(sql`update student set status = 'left', leaving_reason = 'other' where id = ${left}`);
      const rostered = await enrolled(tx, B1);
      await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on) values (${A.id}, ${B1}, ${w.classId}, ${rostered.enrolmentId}, ${rostered.studentId}, ${START})`);
      const open = await world(tx, { branchId: B1, status: "open" });
      okData(await add(tx, owner(), w.classId, [dup]));
      const out = {
        otherBranch: await add(tx, owner(), w.classId, [ok1, otherBranch]),
        left: await add(tx, owner(), w.classId, [left]),
        duplicate: await add(tx, owner(), w.classId, [dup]),
        roster: await add(tx, owner(), w.classId, [rostered.studentId]),
        notPlanned: await add(tx, owner(), open.classId, [ok1]),
        unknown: await add(tx, owner(), w.classId, [w.classId]),
        none: await add(tx, owner(), w.classId, []),
        tooMany: await add(tx, owner(), w.classId, Array.from({ length: 21 }, () => crypto.randomUUID())),
        twice: await add(tx, owner(), w.classId, [ok1, ok1]),
        longNote: await add(tx, owner(), w.classId, [ok1], { note: "x".repeat(501) }),
        extra: await addToWaitingList({ tx }, owner(), { classId: w.classId, studentIds: [ok1], status: "placed" }),
      };
      const after = await entriesOf(tx, w.classId);
      return { out, after, dup };
    });
    expect(Object.fromEntries(Object.entries(r.out).map(([k, v]) => [k, code(v)]))).toEqual({
      otherBranch: "waiting_list.student_other_branch",
      left: "waiting_list.student_left",
      duplicate: "waiting_list.already_waiting",
      roster: "waiting_list.already_in_class",
      notPlanned: "waiting_list.class_not_planned",
      unknown: "not_found",
      none: "validation.invalid",
      tooMany: "validation.invalid",
      twice: "validation.invalid",
      longNote: "validation.invalid",
      extra: "validation.invalid",
    });
    // All or none: only the earlier duplicate's entry exists.
    expect(r.after.map((e) => e.student_id)).toEqual([r.dup]);
  });

  it("a withdrawn student can be added again: a new entry at the end of the queue", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B1 });
      const [a, b] = await leads(tx, 2, B1);
      okData(await add(tx, owner(), w.classId, [a]));
      okData(await add(tx, owner(), w.classId, [b]));
      const first = (await entriesOf(tx, w.classId)).find((e) => e.student_id === a)!;
      okData(await withdrawFromWaitingList({ tx }, owner(), { classId: w.classId, entryId: first.id, version: first.version }));
      const again = await add(tx, owner(), w.classId, [a]);
      return { again, list: okData(await getWaitingList(tx, owner(), { classId: w.classId })), a, b };
    });
    expect(okData(r.again)).toMatchObject({ added: 1, waitingCount: 2 });
    expect(r.list.waiting.map((e) => e.studentId).sort()).toEqual([r.a, r.b].sort());
    expect(r.list.past.map((e) => [e.studentId, e.status])).toEqual([[r.a, "withdrawn"]]);
  });
});

describe("permissions (AC4)", () => {
  it("HR, accountant and teacher are refused (403) on every function before anything is read", async () => {
    await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B1 });
      const [l1] = await leads(tx, 1, B1);
      for (const role of ["hr", "accountant", "teacher"] as const) {
        const c = ctx(role);
        await as(tx, c);
        await refusal(getWaitingList(tx, c, { classId: w.classId }));
        await refusal(searchWaitingCandidates(tx, c, { classId: w.classId }));
        await refusal(add(tx, c, w.classId, [l1]));
        await refusal(withdrawFromWaitingList({ tx }, c, { classId: w.classId, entryId: crypto.randomUUID(), version: 1 }));
        await refusal(setWaitingOffer({ tx }, c, { classId: w.classId, entryIds: [crypto.randomUUID()], offered: true }));
        await refusal(confirmClassOpening({ tx }, c, { classId: w.classId, version: 1, startDate: START, teacherId: T1.id, roomId: w.roomId, offerEntryIds: [] }));
      }
    });
  });

  it("sales read and edit the list but are refused (403) on the opening; another branch's manager and sales, and another center, get not_found", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B2 });
      const [l1, l2] = await leads(tx, 2, B2);
      okData(await add(tx, owner(), w.classId, [l1]));
      const entry = (await entriesOf(tx, w.classId))[0];
      await as(tx, sales());
      const confirm = await refusal(confirmClassOpening({ tx }, sales(), { classId: w.classId, version: await classVersion(tx, w.classId), startDate: START, teacherId: T1.id, roomId: w.roomId, offerEntryIds: [] }));
      const salesAdd = await add(tx, sales(), w.classId, [l2]);
      await as(tx, manager());
      const otherManager = {
        get: await getWaitingList(tx, manager(), { classId: w.classId }),
        add: await add(tx, manager(), w.classId, [l2]),
        withdraw: await withdrawFromWaitingList({ tx }, manager(), { classId: w.classId, entryId: entry.id, version: entry.version }),
        offer: await setWaitingOffer({ tx }, manager(), { classId: w.classId, entryIds: [entry.id], offered: true }),
        search: await searchWaitingCandidates(tx, manager(), { classId: w.classId }),
        confirm: await confirmClassOpening({ tx }, manager(), { classId: w.classId, version: 1, startDate: START, teacherId: T1.id, roomId: w.roomId, offerEntryIds: [] }),
      };
      const b1 = await world(tx, { branchId: B1 });
      await as(tx, sales());
      const salesOtherBranch = await getWaitingList(tx, sales(), { classId: b1.classId });
      const other = ctx("owner", B);
      await as(tx, other);
      const otherTenant = {
        get: await getWaitingList(tx, other, { classId: w.classId }),
        add: await add(tx, other, w.classId, [l2]),
        confirm: await confirmClassOpening({ tx }, other, { classId: w.classId, version: 1, startDate: START, teacherId: T1.id, roomId: w.roomId, offerEntryIds: [] }),
      };
      return { confirm, salesAdd, otherManager, salesOtherBranch, otherTenant };
    });
    expect(r.confirm).toBeInstanceOf(ForbiddenError);
    expect(r.salesAdd.ok).toBe(true);
    for (const v of [...Object.values(r.otherManager), r.salesOtherBranch, ...Object.values(r.otherTenant)]) expect(code(v)).toBe("not_found");
  });
});

describe("withdraw and offer (AC3)", () => {
  it("withdraw: needs the current version (stale 409), only a waiting entry, audited; a placed entry cannot be withdrawn", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B1 });
      const [a, b] = await leads(tx, 2, B1);
      okData(await add(tx, owner(), w.classId, [a, b]));
      const [ea, eb] = await entriesOf(tx, w.classId);
      await as(tx, manager());
      const staleAsManager = await withdrawFromWaitingList({ tx }, manager(), { classId: w.classId, entryId: ea.id, version: ea.version + 1 });
      const done = await withdrawFromWaitingList({ tx }, manager(), { classId: w.classId, entryId: ea.id, version: ea.version });
      const again = await withdrawFromWaitingList({ tx }, manager(), { classId: w.classId, entryId: ea.id, version: ea.version });
      const againCurrent = await withdrawFromWaitingList({ tx }, manager(), { classId: w.classId, entryId: ea.id, version: ea.version + 1 });
      await as(tx, owner());
      await tx.execute(sql`update waiting_list_entry set status = 'placed' where id = ${eb.id}`);
      const placed = await withdrawFromWaitingList({ tx }, owner(), { classId: w.classId, entryId: eb.id, version: eb.version });
      const unknown = await withdrawFromWaitingList({ tx }, owner(), { classId: w.classId, entryId: crypto.randomUUID(), version: 1 });
      return { staleAsManager, done, again, againCurrent, placed, unknown, ea, entries: await entriesOf(tx, w.classId), audits: await auditsOf(tx, "waiting_list.withdrawn", w.classId), a };
    });
    expect(code(r.staleAsManager)).toBe("conflict.stale");
    expect(code(r.done)).toBe("ok");
    expect(code(r.again)).toBe("conflict.stale");
    expect(code(r.againCurrent)).toBe("waiting_list.entry_not_waiting");
    expect(code(r.placed)).toBe("waiting_list.entry_not_waiting");
    expect(code(r.unknown)).toBe("not_found");
    expect(r.entries.find((e) => e.id === r.ea.id)).toMatchObject({ status: "withdrawn", version: r.ea.version + 1 });
    expect(r.audits).toHaveLength(1);
    expect(r.audits[0]).toMatchObject({ entity_id: r.ea.id, branch_id: B1, data: { classId: expect.any(String), studentId: r.ea.student_id } });
  });

  it("withdraw works on a class that is no longer planned", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B1 });
      const [a] = await leads(tx, 1, B1);
      okData(await add(tx, owner(), w.classId, [a]));
      await tx.execute(sql`update class set status = 'open' where id = ${w.classId}`);
      const entry = (await entriesOf(tx, w.classId))[0];
      const list = okData(await getWaitingList(tx, owner(), { classId: w.classId }));
      return { list, done: await withdrawFromWaitingList({ tx }, owner(), { classId: w.classId, entryId: entry.id, version: entry.version }) };
    });
    expect(r.list).toMatchObject({ canEdit: false, canWithdraw: true, canConfirm: false });
    expect(code(r.done)).toBe("ok");
  });

  it("offer: marks (stamped with the time and the user), clears, is reversible, audited; refused on a class not planned or a non-waiting entry", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B2 });
      const [a, b, c] = await leads(tx, 3, B2);
      okData(await add(tx, owner(), w.classId, [a, b, c]));
      const [ea, eb, ec] = await entriesOf(tx, w.classId);
      await as(tx, sales());
      const set = await setWaitingOffer({ tx }, sales(), { classId: w.classId, entryIds: [ea.id, eb.id], offered: true });
      const marked = await entriesOf(tx, w.classId);
      const setAgain = await setWaitingOffer({ tx }, sales(), { classId: w.classId, entryIds: [ea.id], offered: true });
      const listed = okData(await getWaitingList(tx, sales(), { classId: w.classId }));
      const cleared = await setWaitingOffer({ tx }, sales(), { classId: w.classId, entryIds: [eb.id], offered: false });
      await as(tx, owner());
      await tx.execute(sql`update waiting_list_entry set status = 'withdrawn' where id = ${ec.id}`);
      const notWaiting = await setWaitingOffer({ tx }, owner(), { classId: w.classId, entryIds: [ea.id, ec.id], offered: true });
      const foreign = await setWaitingOffer({ tx }, owner(), { classId: w.classId, entryIds: [crypto.randomUUID()], offered: true });
      await tx.execute(sql`update class set status = 'open' where id = ${w.classId}`);
      const notPlanned = await setWaitingOffer({ tx }, owner(), { classId: w.classId, entryIds: [ea.id], offered: false });
      return { set, marked, setAgain, listed, cleared, notWaiting, foreign, notPlanned, ea, eb, offered: await auditsOf(tx, "waiting_list.offered", w.classId), clearedAudit: await auditsOf(tx, "waiting_list.offer_cleared", w.classId) };
    });
    expect(okData(r.set)).toEqual({ changed: 2 });
    expect(r.marked.filter((e) => e.offered_at !== null).map((e) => e.id).sort()).toEqual([r.ea.id, r.eb.id].sort());
    expect(r.marked.every((e) => (e.offered_at === null) === (e.offered_by === null))).toBe(true);
    expect(okData(r.setAgain)).toEqual({ changed: 0 }); // the first stamp stays
    expect(r.listed.waiting.filter((e) => e.offeredAt !== null)).toHaveLength(2);
    expect(r.listed.waiting.find((e) => e.id === r.ea.id)?.offeredByName).toEqual(expect.any(String));
    expect(okData(r.cleared)).toEqual({ changed: 1 });
    expect(code(r.notWaiting)).toBe("waiting_list.entry_not_waiting");
    expect(code(r.foreign)).toBe("not_found");
    expect(code(r.notPlanned)).toBe("waiting_list.class_not_planned");
    expect(r.offered.map((a) => a.data.via)).toEqual(["manual", "manual"]);
    expect(r.clearedAudit).toHaveLength(1);
    expect(r.offered[0]).toMatchObject({ entity_type: "waiting_list_entry", branch_id: B2 });
  });
});

describe("the alert at the minimum (AC2)", () => {
  it("sales reaching the minimum alert the owner (no branch manager at that branch); the item names the class; the adder gets none; a manager's branch alerts its manager", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w2 = await world(tx, { branchId: B2, min: 3 });
      const l2 = await leads(tx, 3, B2);
      await as(tx, sales());
      okData(await add(tx, sales(), w2.classId, l2.slice(0, 2)));
      await as(tx, owner());
      const before = okData(await listMyNotifications(tx, owner(), {}));
      await as(tx, sales());
      okData(await add(tx, sales(), w2.classId, l2.slice(2)));
      const salesBell = okData(await listMyNotifications(tx, sales(), {}));
      await as(tx, owner());
      const ownerBell = okData(await listMyNotifications(tx, owner(), {}));
      const w1 = await world(tx, { branchId: B1, min: 2 });
      const l1 = await leads(tx, 2, B1);
      okData(await add(tx, owner(), w1.classId, l1));
      await as(tx, manager());
      const managerBell = okData(await listMyNotifications(tx, manager(), {}));
      await as(tx, owner());
      const ownerAfterB1 = okData(await listMyNotifications(tx, owner(), {}));
      return { w1, w2, before, salesBell, ownerBell, managerBell, ownerAfterB1 };
    });
    const mine = (items: { kind: string; waitingList: { classId: string } | null }[], classId: string) => items.filter((n) => n.kind === "waiting_list.minimum_reached" && n.waitingList?.classId === classId);
    expect(mine(r.before.items, r.w2.classId)).toHaveLength(0);
    const alert = mine(r.ownerBell.items, r.w2.classId);
    expect(alert).toHaveLength(1);
    expect(alert[0]).toMatchObject({ readAt: null, leave: null, waitingList: { classId: r.w2.classId, classCode: expect.stringMatching(/^KT145-/), className: "Lớp Kiểm Thử Danh Sách Chờ (Mẫu)", branchName: A.branches[1].name, minStudents: 3 } });
    expect(mine(r.salesBell.items, r.w2.classId)).toHaveLength(0);
    // Branch 1 has a manager: the manager is alerted, the owner is not; the adder (owner) never.
    expect(mine(r.managerBell.items, r.w1.classId)).toHaveLength(1);
    expect(mine(r.ownerAfterB1.items, r.w1.classId)).toHaveLength(0);
  });

  it("the answer says when the add reached the minimum; a class without a minimum never alerts", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const none = await world(tx, { branchId: B1, min: null });
      const ls = await leads(tx, 3, B1);
      const noMin = await add(tx, owner(), none.classId, ls);
      await as(tx, manager());
      const bell = okData(await listMyNotifications(tx, manager(), {}));
      return { noMin, bell, none };
    });
    expect(okData(r.noMin)).toEqual({ added: 3, waitingCount: 3, minimumReached: false });
    expect(r.bell.items.filter((n) => n.waitingList?.classId === r.none.classId)).toHaveLength(0);
  });
});

describe("confirming the opening (AC3)", () => {
  const confirm = (tx: Tx, c: StaffContext, w: World, version: number, over: Record<string, unknown> = {}) =>
    confirmClassOpening({ tx }, c, { classId: w.classId, version, startDate: START, teacherId: T1.id, roomId: w.roomId, offerEntryIds: [], ...over });

  it("the manager confirms: sessions from the pattern with teacher and room, class stays planned, chosen entries offered, audited", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B1, min: 2 });
      const [a, b, c] = await leads(tx, 3, B1);
      okData(await add(tx, owner(), w.classId, [a, b, c]));
      const [ea, eb] = await entriesOf(tx, w.classId);
      await as(tx, manager());
      const version = await classVersion(tx, w.classId);
      const done = await confirm(tx, manager(), w, version, { offerEntryIds: [ea.id, eb.id] });
      const cls = (await rows<{ status: string; teacher_id: string; room_id: string; start_date: string; planned_end_date: string | null; version: number }>(tx, sql`select status, teacher_id::text, room_id::text, start_date::text, planned_end_date::text, version from class where id = ${w.classId}`))[0];
      const sessions = await rows<{ teacher_id: string; room_id: string; local_date: string; local_time: string }>(
        tx,
        sql`select teacher_id::text, room_id::text, (starts_at at time zone 'Asia/Ho_Chi_Minh')::date::text as local_date, to_char(starts_at at time zone 'Asia/Ho_Chi_Minh', 'HH24:MI') as local_time from class_session where class_id = ${w.classId} order by starts_at`,
      );
      const list = okData(await getWaitingList(tx, manager(), { classId: w.classId }));
      return {
        w, version, done, cls, sessions, list, ea, eb,
        entries: await entriesOf(tx, w.classId),
        opened: await auditsOf(tx, "class.opening_confirmed", w.classId).then(() => rows<AuditRow>(tx, sql`select action, entity_type, entity_id::text, branch_id::text, data from audit_log where action = 'class.opening_confirmed' and entity_id = ${w.classId}`)),
        offered: await auditsOf(tx, "waiting_list.offered", w.classId),
        generated: await rows<AuditRow>(tx, sql`select action, entity_type, entity_id::text, branch_id::text, data from audit_log where action = 'class.sessions_generated' and entity_id = ${w.classId}`),
      };
    });
    const done = okData(r.done);
    expect(done).toMatchObject({ classId: r.w.classId, offered: 2, clashWarnings: expect.any(Array), overRoomCapacity: false });
    expect(done.sessions).toBeGreaterThan(0);
    expect(r.sessions).toHaveLength(done.sessions);
    expect(r.sessions[0]).toMatchObject({ teacher_id: T1.id, room_id: r.w.roomId, local_date: START, local_time: "18:00" });
    expect(r.cls).toMatchObject({ status: "planned", teacher_id: T1.id, room_id: r.w.roomId, start_date: START, planned_end_date: done.plannedEndDate, version: r.version + 1 });
    expect(r.entries.filter((e) => e.offered_at !== null).map((e) => e.id).sort()).toEqual([r.ea.id, r.eb.id].sort());
    // Scheduled now: no confirmation button, and the offered marks show on the list.
    expect(r.list).toMatchObject({ canConfirm: false, class: { unscheduled: false, status: "planned" } });
    expect(r.opened).toHaveLength(1);
    expect(r.opened[0]).toMatchObject({ entity_type: "class", branch_id: B1, data: { teacherId: T1.id, roomId: r.w.roomId, startDate: START, created: done.sessions, plannedEndDate: done.plannedEndDate, offered: 2 } });
    expect(r.offered.map((a) => a.data.via)).toEqual(["opening", "opening"]);
    expect(r.generated).toHaveLength(1);
  });

  it("refusals: stale version, already scheduled, class not planned, inactive room, offered entry not waiting, unknown ids, bad input; nothing is written", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B1 });
      const [a, b] = await leads(tx, 2, B1);
      okData(await add(tx, owner(), w.classId, [a, b]));
      const [ea, eb] = await entriesOf(tx, w.classId);
      await tx.execute(sql`update waiting_list_entry set status = 'withdrawn' where id = ${eb.id}`);
      const version = await classVersion(tx, w.classId);
      const out = {
        stale: await confirm(tx, owner(), w, version + 1),
        notWaiting: await confirm(tx, owner(), w, version, { offerEntryIds: [ea.id, eb.id] }),
        unknownEntry: await confirm(tx, owner(), w, version, { offerEntryIds: [crypto.randomUUID()] }),
        unknownTeacher: await confirm(tx, owner(), w, version, { teacherId: crypto.randomUUID() }),
        badDate: await confirm(tx, owner(), w, version, { startDate: "2027-02-30" }),
        extra: await confirmClassOpening({ tx }, owner(), { classId: w.classId, version, startDate: START, teacherId: T1.id, roomId: w.roomId, offerEntryIds: [], status: "open" }),
      };
      const unwritten = await rows<{ sessions: number; teacher: string | null; offered: number }>(
        tx,
        sql`select (select count(*)::int from class_session where class_id = ${w.classId}) as sessions, (select teacher_id::text from class where id = ${w.classId}) as teacher,
                   (select count(*)::int from waiting_list_entry where class_id = ${w.classId} and offered_at is not null) as offered`,
      );
      await tx.execute(sql`update room set is_active = false where id = ${w.roomId}`);
      const inactive = await confirm(tx, owner(), w, version);
      await tx.execute(sql`update room set is_active = true where id = ${w.roomId}`);
      okData(await confirm(tx, owner(), w, version));
      const second = await confirm(tx, owner(), w, version + 1);
      const open = await world(tx, { branchId: B1, status: "open" });
      const notPlanned = await confirm(tx, owner(), open, 1);
      return { out, unwritten, inactive, second, notPlanned };
    });
    expect(Object.fromEntries(Object.entries(r.out).map(([k, v]) => [k, code(v)]))).toEqual({
      stale: "conflict.stale",
      notWaiting: "waiting_list.entry_not_waiting",
      unknownEntry: "not_found",
      unknownTeacher: "not_found",
      badDate: "validation.invalid",
      extra: "validation.invalid",
    });
    expect(r.unwritten).toEqual([{ sessions: 0, teacher: null, offered: 0 }]);
    expect(code(r.inactive)).toBe("classes.room_inactive");
    expect(code(r.second)).toBe("class_opening.already_scheduled");
    expect(code(r.notPlanned)).toBe("waiting_list.class_not_planned");
  });

  it("a teacher already teaching at that time is a clash that needs an override; with a reason the opening goes through and the override is audited", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B1 });
      // Another class of T1 teaches at the same local time on the first day.
      const other = await world(tx, { branchId: B1, status: "open", pattern: false });
      await tx.execute(sql`update class set teacher_id = ${T1.id}, room_id = ${other.roomId} where id = ${other.classId}`);
      await tx.execute(
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id)
            values (${A.id}, ${B1}, ${other.classId}, 1, (${START}::date + time '11:00') at time zone 'UTC', (${START}::date + time '12:30') at time zone 'UTC', ${other.roomId}, ${T1.id})`,
      );
      await as(tx, manager());
      const version = await classVersion(tx, w.classId);
      const without = await confirm(tx, manager(), w, version);
      const noSessions = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from class_session where class_id = ${w.classId}`))[0].n;
      const withOverride = await confirm(tx, manager(), w, version, { clashOverride: { reasonCode: "manager_decision" } });
      const overridden = await rows<AuditRow>(tx, sql`select action, entity_type, entity_id::text, branch_id::text, data from audit_log where action = 'class.clash_overridden' and entity_id = ${w.classId}`);
      return { without, noSessions, withOverride, overridden };
    });
    expect(r.without).toMatchObject({ ok: false, error: { code: "classes.clashes", details: { clashes: expect.arrayContaining([expect.objectContaining({ kind: "teacher" })]) } } });
    expect(r.noSessions).toBe(0);
    expect(r.withOverride.ok).toBe(true);
    expect(r.overridden).toHaveLength(1);
    expect(r.overridden[0].data).toMatchObject({ via: "opening_confirmed", reasonCode: "manager_decision", kinds: ["teacher"] });
  });

  /** The preview the opening dialog asks for. */
  const preview = (tx: Tx, c: StaffContext, w: World, over: Record<string, unknown> = {}) =>
    previewClassClashes(tx, c, {
      classId: w.classId,
      branchId: w.branchId,
      courseId: starters.id,
      startDate: START,
      slots: [{ weekday: isoWeekday(START), startTime: "18:00", endTime: "19:30" }],
      teacherId: T1.id,
      roomId: w.roomId,
      maxStudents: 10,
      ...over,
    });
  /** As the owner: another open class with one lesson at the time of the opening's first one, with a place for the student through a second enrolment. */
  async function busyElsewhere(tx: Tx, s: { studentId: string }, o: { leftOn?: string } = {}) {
    const other = await world(tx, { branchId: B1, status: "open", pattern: false });
    await tx.execute(sql`update class set start_date = ${d(-5)} where id = ${other.classId}`);
    await tx.execute(
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id)
          values (${A.id}, ${B1}, ${other.classId}, 1, (${START}::date + time '11:00') at time zone 'UTC', (${START}::date + time '12:30') at time zone 'UTC', ${other.roomId})`,
    );
    const [e] = await rows<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${A.id}, ${B1}, ${s.studentId}, ${starters.id}, ${d(-20)}, 24) returning id`,
    );
    await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on)
      values (${A.id}, ${B1}, ${other.classId}, ${e.id}, ${s.studentId}, ${d(-5)}, ${o.leftOn ?? null})`);
    return other;
  }

  it("a student placed before the opening whose other class is at the same time needs an override; the preview shows the same clash; the override is audited (#395)", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B1 });
      const s = await enrolled(tx, B1);
      const other = await busyElsewhere(tx, s);
      await as(tx, manager());
      okData(await addStudentsToClass({ tx }, manager(), { classId: w.classId, enrolmentIds: [s.enrolmentId], joinedOn: START }));
      const version = await classVersion(tx, w.classId);
      const previewed = okData(await preview(tx, manager(), w));
      const without = await confirm(tx, manager(), w, version);
      const noSessions = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from class_session where class_id = ${w.classId}`))[0].n;
      const withOverride = await confirm(tx, manager(), w, version, { clashOverride: { reasonCode: "manager_decision" } });
      const overridden = await rows<AuditRow>(tx, sql`select action, entity_type, entity_id::text, branch_id::text, data from audit_log where action = 'class.clash_overridden' and entity_id = ${w.classId}`);
      const afterOpening = await preview(tx, manager(), w);
      return { s, other, previewed, without, noSessions, withOverride, overridden, afterOpening };
    });
    const clash = { kind: "student", severity: "override", studentId: r.s.studentId, date: START, with: { classId: r.other.classId } };
    expect(r.previewed.needsOverride).toBe(true);
    expect(r.previewed.clashes.filter((c) => c.kind === "student")).toMatchObject([clash]);
    expect(code(r.without)).toBe("classes.clashes");
    const details = (r.without as unknown as { error: { details: { clashes: { kind: string }[] } } }).error.details;
    expect(details.clashes.filter((c) => c.kind === "student")).toMatchObject([clash]);
    expect(r.noSessions).toBe(0);
    expect(code(r.withOverride)).toBe("ok");
    expect(r.overridden).toHaveLength(1);
    expect(r.overridden[0].data).toMatchObject({ via: "opening_confirmed", kinds: ["student"], studentIds: [r.s.studentId] });
    expect(code(r.afterOpening)).toBe("class_opening.already_scheduled");
  });

  it("no student clash for a student only on the waiting list, or one who has left the other class by then (#395)", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B1 });
      const waiting = await enrolled(tx, B1);
      await busyElsewhere(tx, waiting);
      okData(await add(tx, owner(), w.classId, [waiting.studentId]));
      const gone = await enrolled(tx, B1);
      await busyElsewhere(tx, gone, { leftOn: d(1) });
      okData(await addStudentsToClass({ tx }, owner(), { classId: w.classId, enrolmentIds: [gone.enrolmentId], joinedOn: START }));
      return { previewed: okData(await preview(tx, owner(), w)), done: await confirm(tx, owner(), w, await classVersion(tx, w.classId)) };
    });
    expect(r.previewed.clashes.filter((c) => c.kind === "student")).toEqual([]);
    expect(code(r.done)).toBe("ok");
  });

  it("a roster larger than the chosen room is refused, with a reason too (#395; row 24)", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B1 });
      const [s1, s2] = [await enrolled(tx, B1), await enrolled(tx, B1)];
      okData(await addStudentsToClass({ tx }, owner(), { classId: w.classId, enrolmentIds: [s1.enrolmentId, s2.enrolmentId], joinedOn: START }));
      await tx.execute(sql`update room set capacity = 1 where id = ${w.roomId}`);
      return confirm(tx, owner(), w, await classVersion(tx, w.classId), { clashOverride: { reasonCode: "manager_decision" } });
    });
    expect(r).toMatchObject({ ok: false, error: { code: "classes.clashes", details: { clashes: expect.arrayContaining([expect.objectContaining({ kind: "capacity", severity: "block", count: 2 })]) } } });
  });

  it("the preview of an opening: another branch's or center's class is not_found, also with the caller's own branch; HR is refused (#395)", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B2 });
      const own = await world(tx, { branchId: B1 });
      const wrongBranch = await preview(tx, owner(), w, { branchId: B1, roomId: own.roomId });
      await as(tx, manager());
      const otherBranch = await preview(tx, manager(), own, { classId: w.classId });
      const mine = await preview(tx, manager(), own);
      const hr = ctx("hr");
      await as(tx, hr);
      const refused = await refusal(preview(tx, hr, own));
      const other = ctx("owner", B);
      await as(tx, other);
      const { courses, schedule } = B.records;
      const otherTenant = await preview(tx, other, own, { branchId: B.branches[0].id, courseId: courses[0].id, teacherId: schedule.teachers[0].id, roomId: schedule.rooms[0].id });
      return { wrongBranch, otherBranch, mine, refused, otherTenant };
    });
    expect([code(r.wrongBranch), code(r.otherBranch), code(r.otherTenant)]).toEqual(["not_found", "not_found", "not_found"]);
    expect(code(r.mine)).toBe("ok");
    expect(r.refused).toBeInstanceOf(ForbiddenError);
  });
});

describe("placing (the roster add and the move mark the entry)", () => {
  it("adding the student to the class through the roster marks the entry placed; audited; a student not waiting is unaffected", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const w = await world(tx, { branchId: B1 });
      const s = await enrolled(tx, B1);
      const other = await enrolled(tx, B1);
      okData(await add(tx, owner(), w.classId, [s.studentId]));
      await as(tx, manager());
      const placed = await addStudentsToClass({ tx }, manager(), { classId: w.classId, enrolmentIds: [s.enrolmentId, other.enrolmentId], joinedOn: START });
      const list = okData(await getWaitingList(tx, manager(), { classId: w.classId }));
      const place = (await rows<{ id: string }>(tx, sql`select id::text from class_enrolment where class_id = ${w.classId} and student_id = ${s.studentId}`))[0].id;
      return { placed, list, place, s, audits: await auditsOf(tx, "waiting_list.placed", w.classId), entries: await entriesOf(tx, w.classId) };
    });
    expect(r.placed.ok).toBe(true);
    expect(r.list.waiting).toHaveLength(0);
    expect(r.list.past.map((e) => [e.studentId, e.status])).toEqual([[r.s.studentId, "placed"]]);
    expect(r.list).toMatchObject({ rosterCount: 2, waitingCount: 0 });
    expect(r.audits).toHaveLength(1);
    expect(r.audits[0]).toMatchObject({ entity_type: "waiting_list_entry", branch_id: B1, data: { studentId: r.s.studentId, classEnrolmentId: r.place } });
    expect(r.entries).toHaveLength(1);
  });

  it("moving a student to the class marks the entry placed", async () => {
    const r = await rolledBack(owner(), async (tx) => {
      const from = await world(tx, { branchId: B1, status: "open" });
      const to = await world(tx, { branchId: B1 });
      const s = await enrolled(tx, B1);
      await tx.execute(sql`update class set start_date = ${d(-5)} where id = ${from.classId}`);
      const [place] = await rows<{ id: string }>(
        tx,
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on) values (${A.id}, ${B1}, ${from.classId}, ${s.enrolmentId}, ${s.studentId}, ${d(-5)}) returning id`,
      );
      okData(await add(tx, owner(), to.classId, [s.studentId]));
      await as(tx, manager());
      const moved = await moveStudentToClass({ tx }, manager(), { classId: from.classId, classEnrolmentId: place.id, toClassId: to.classId, movedOn: START, lessonGapConfirmed: true });
      return { moved, entries: await entriesOf(tx, to.classId), audits: await auditsOf(tx, "waiting_list.placed", to.classId) };
    });
    expect(code(r.moved)).toBe("ok");
    expect(r.entries.map((e) => e.status)).toEqual(["placed"]);
    expect(r.audits).toHaveLength(1);
  });
});

describe("reads", () => {
  it("one fixed number of statements for the list, whatever the number of entries", async () => {
    const small = await rolledBack(
      owner(),
      async (tx) => {
        const w = await world(tx, { branchId: B1 });
        okData(await add(tx, owner(), w.classId, await leads(tx, 1, B1)));
        counting.reset();
        okData(await getWaitingList(tx, owner(), { classId: w.classId }));
        return counting.count();
      },
      counting.db,
    );
    const large = await rolledBack(
      owner(),
      async (tx) => {
        const w = await world(tx, { branchId: B1 });
        okData(await add(tx, owner(), w.classId, await leads(tx, 12, B1)));
        counting.reset();
        okData(await getWaitingList(tx, owner(), { classId: w.classId }));
        return counting.count();
      },
      counting.db,
    );
    expect(small).toBeGreaterThan(0);
    expect(large).toBe(small);
  });

  it("a batch is one INSERT statement: the number of statements does not grow with the batch", async () => {
    const count = async (n: number) =>
      rolledBack(
        owner(),
        async (tx) => {
          const w = await world(tx, { branchId: B1 });
          const ids = await leads(tx, n, B1);
          counting.reset();
          okData(await add(tx, owner(), w.classId, ids));
          // The audit entries are one statement each; count the inserts into the list itself.
          return counting.count() - n;
        },
        counting.db,
      );
    expect(await count(8)).toBe(await count(2));
  });
});

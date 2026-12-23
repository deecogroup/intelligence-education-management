// Weekly calendar (issue #140): getWeeklyCalendar as the APP role under row-level security against the
// seeded fake center A. Seed: teacher 1 (branches 1 and 2) teaches TN1-A at branch 1 (Mon and Wed 18:00-19:30,
// room 101) and TN1-B at branch 2 (Fri 17:30-19:00); teacher 2 teaches GT-B1 at branch 1 (Tue and Thu). Rules
// checked: who may read (owner, branch manager, sales, accountant, HR; a teacher and another branch's manager
// not), what each view shows (class, local time, room, teacher, substitute, status), room bookings in the room
// view, another branch's time as "busy" with times only (defaults row 35), and a fixed number of statements
// however many sessions the week has. Every case rolls back.
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import * as schema from "@/db/schema";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addDays, mondayOf, toLocal } from "@/features/classes/plan";
import type { CalendarBusyItem, CalendarSessionItem, WeeklyCalendar } from "@/features/schedule/calendar-rules";
import { decideLeavePart } from "@/features/leave/decisions";
import { submitLeaveRequest } from "@/features/leave/service";
import { getWeeklyCalendar } from "@/features/schedule/calendar";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Ctx = PermissionContext & { branchIds: string[] };
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[], t = A): Ctx => ({
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds),
});
const OWNER = ctx("owner");
const sc = A.records.schedule;
const [T1, T2] = sc.teachers;
const [R101, R102] = sc.rooms;
const TNA = sc.classes.find((c) => c.code === "TN1-A")!;
const TNB = sc.classes.find((c) => c.code === "TN1-B")!;
const TZ = "Asia/Ho_Chi_Minh";

/** The Monday (local) of the seed's first TN1-A session after the start of its schedule, and a TN1-B one in the same week. */
const firstA = sc.sessions.filter((s) => s.classId === TNA.id && s.status !== "cancelled").sort((a, b) => a.startsAt.localeCompare(b.startsAt))[1];
const WEEK = mondayOf(toLocal(new Date(firstA.startsAt), TZ).date);
const fridayB = sc.sessions.find((s) => s.classId === TNB.id && mondayOf(toLocal(new Date(s.startsAt), TZ).date) === WEEK);

let app: { db: Db; close: () => Promise<void> };
let counting: { db: Db; reset: () => void; count: () => number; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  let n = 0;
  const client = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
  counting = { db: drizzle(client, { schema, logger: { logQuery: () => void n++ } }), reset: () => void (n = 0), count: () => n, close: () => client.end({ timeout: 5 }) };
});
afterAll(async () => {
  await app?.close();
  await counting?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(c: Ctx, fn: (tx: Tx) => Promise<T>, db: Db = app.db): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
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
/** Branch 1, or the seed sales user's own branch (2). */
const homeBranch = (c: Ctx) => (c.role === "sales" ? B2 : B1);
const view = async (tx: Tx, c: Ctx, over: Record<string, unknown> = {}): Promise<WeeklyCalendar> => {
  await setRequestContext(tx, c);
  const r = await getWeeklyCalendar(tx, c, { branchId: homeBranch(c), weekStart: WEEK, view: "room", ...over });
  if (!r.ok) throw new Error(`calendar failed: ${r.error.code}`);
  return r.data;
};
const sessionsOf = (cal: WeeklyCalendar) => cal.rows.flatMap((r) => r.items).filter((i): i is CalendarSessionItem => i.kind === "session");

describe("fixture", () => {
  it("has a TN1-A session and a TN1-B session in the same week", () => {
    expect(firstA).toBeDefined();
    expect(fridayB).toBeDefined();
  });
});

describe("who may read (#140 AC4)", () => {
  it.each(["owner", "branch_manager", "sales", "accountant", "hr"] as const)("%s reads a branch they hold", async (role) => {
    const cal = await rolledBack(ctx(role), (tx) => view(tx, ctx(role)));
    expect(sessionsOf(cal).length).toBeGreaterThan(0);
  });

  it("only owner, branch managers and sales can plan (open the editor)", async () => {
    const out: Record<string, boolean> = {};
    for (const role of ["owner", "branch_manager", "sales", "accountant", "hr"] as const) out[role] = (await rolledBack(ctx(role), (tx) => view(tx, ctx(role)))).canPlan;
    expect(out).toEqual({ owner: true, branch_manager: true, sales: true, accountant: false, hr: false });
  });

  it("only roles that read leave get the flag for the leave note", async () => {
    const out: Record<string, boolean> = {};
    for (const role of ["owner", "branch_manager", "sales", "accountant", "hr"] as const) out[role] = (await rolledBack(ctx(role), (tx) => view(tx, ctx(role)))).showsAbsence;
    expect(out).toEqual({ owner: true, branch_manager: true, sales: false, accountant: false, hr: true });
  });

  it("a teacher is refused (their own timetable is the teacher's screen)", async () => {
    const c = ctx("teacher");
    const err = await rolledBack(c, async (tx) => {
      await setRequestContext(tx, c);
      return getWeeklyCalendar(tx, c, { branchId: B1, weekStart: WEEK, view: "room" }).catch((e) => e);
    });
    expect(err).toBeInstanceOf(ForbiddenError);
  });

  it("a manager of branch 2 is refused branch 1; another center's branch is not found", async () => {
    const c = ctx("branch_manager", [B2]);
    const err = await rolledBack(c, async (tx) => {
      await setRequestContext(tx, c);
      return getWeeklyCalendar(tx, c, { branchId: B1, weekStart: WEEK, view: "room" }).catch((e) => e);
    });
    expect(err).toBeInstanceOf(ForbiddenError);
    // Another center's owner naming this center's branch: refused (not one of their branches).
    const ob = ctx("owner", undefined, B);
    const other = await rolledBack(ob, async (tx) => {
      await setRequestContext(tx, ob);
      return getWeeklyCalendar(tx, ob, { branchId: B1, weekStart: WEEK, view: "room" }).catch((e) => e);
    });
    expect(other instanceof ForbiddenError || (other as { ok?: boolean }).ok === false).toBe(true);
  });

  it("refuses a bad view or date and unknown keys", async () => {
    const r = await rolledBack(OWNER, async (tx) => {
      await setRequestContext(tx, OWNER);
      return [
        await getWeeklyCalendar(tx, OWNER, { branchId: B1, weekStart: WEEK, view: "month" }),
        await getWeeklyCalendar(tx, OWNER, { branchId: B1, weekStart: "01/02/2027", view: "room" }),
        await getWeeklyCalendar(tx, OWNER, { branchId: B1, weekStart: WEEK, view: "room", tenantId: A.id }),
      ];
    });
    for (const x of r) expect(x.ok).toBe(false);
  });
});

describe("the three views (#140 AC1)", () => {
  it("room view: rooms with their sessions (class, local time, room, teacher), the week's Monday", async () => {
    const cal = await rolledBack(OWNER, (tx) => view(tx, OWNER, { weekStart: addDays(WEEK, 3) })); // any date of the week
    expect(cal.weekStart).toBe(WEEK);
    const r101 = cal.rows.find((r) => r.id === R101.id)!;
    const s = r101.items.find((i) => i.kind === "session" && i.id === firstA.id) as CalendarSessionItem;
    expect(s).toMatchObject({ classCode: "TN1-A", roomName: R101.name, teacherId: T1.id, startTime: "18:00", endTime: "19:30", status: firstA.status, substituteId: null });
    expect(s.teacherName).toBe(T1.fullName);
    expect(s.date).toBe(toLocal(new Date(firstA.startsAt), TZ).date);
    // Only branch 1's sessions: no room of branch 2.
    expect(cal.rows.every((r) => r.id === "none" || sc.rooms.find((x) => x.id === r.id)?.branchId === B1)).toBe(true);
    expect(sessionsOf(cal).every((i) => sc.sessions.find((x) => x.id === i.id)?.branchId === B1)).toBe(true);
  });

  it("teacher view: teachers of the branch with their sessions; a substitute takes the session from the class teacher", async () => {
    const r = await rolledBack(OWNER, async (tx) => {
      const before = await view(tx, OWNER, { view: "teacher" });
      await tx.execute(sql`update class_session set substitute_teacher_id = ${T2.id} where id = ${firstA.id}`);
      const after = await view(tx, OWNER, { view: "teacher" });
      return { before, after };
    });
    const has = (cal: WeeklyCalendar, teacherId: string) => cal.rows.find((x) => x.id === teacherId)?.items.some((i) => i.kind === "session" && i.id === firstA.id);
    expect(r.before.rows.map((x) => x.id)).toEqual(expect.arrayContaining([T1.id, T2.id]));
    expect(has(r.before, T1.id)).toBe(true);
    expect(has(r.after, T1.id)).toBe(false);
    expect(has(r.after, T2.id)).toBe(true);
    const moved = r.after.rows.find((x) => x.id === T2.id)!.items.find((i) => i.id === firstA.id) as CalendarSessionItem;
    expect(moved).toMatchObject({ substituteId: T2.id, substituteName: T2.fullName, teacherId: T1.id });
    // The teacher view of branch 1 lists no teacher of branch 2 only.
    expect(r.before.rows.some((x) => x.id === sc.teachers[2].id)).toBe(false);
  });

  it("class view: only classes with a session in the week", async () => {
    const cal = await rolledBack(OWNER, (tx) => view(tx, OWNER, { view: "class" }));
    expect(cal.rows.map((x) => x.id)).toContain(TNA.id);
    expect(cal.rows.map((x) => x.id)).not.toContain(TNB.id); // a branch 2 class
    expect(cal.rows.every((x) => x.items.length > 0)).toBe(true);
  });

  it("a cancelled session stays on the calendar with its status", async () => {
    const cal = await rolledBack(OWNER, async (tx) => {
      await tx.execute(sql`update class_session set status = 'cancelled' where id = ${firstA.id}`);
      return view(tx, OWNER, { view: "class" });
    });
    expect(sessionsOf(cal).find((i) => i.id === firstA.id)?.status).toBe("cancelled");
  });
});

describe("room bookings in the room view (#107)", () => {
  it("shows a booked booking in its room, not a cancelled one, and a booking only in the room view of its own branch", async () => {
    const day = addDays(WEEK, 5); // Saturday
    const r = await rolledBack(OWNER, async (tx) => {
      const ins = (status: string, from: string) =>
        tx.execute(
          sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count, status, teacher_id)
              values (${A.id}, ${B1}, ${R102.id}, ${`${day}T${from}:00+07:00`}::timestamptz, ${`${day}T${from.replace(/^\d\d/, (h) => String(Number(h) + 1).padStart(2, "0"))}:00+07:00`}::timestamptz, 'meeting', 6, ${status}, ${T2.id})
              returning id::text`,
        );
      const booked = ((await ins("booked", "09:00")) as unknown as { id: string }[])[0].id;
      await ins("cancelled", "11:00");
      return { booked, room: await view(tx, OWNER), teacher: await view(tx, OWNER, { view: "teacher" }), klass: await view(tx, OWNER, { view: "class" }), b2: await view(tx, OWNER, { branchId: B2 }) };
    });
    const items = r.room.rows.find((x) => x.id === R102.id)!.items.filter((i) => i.kind === "booking");
    expect(items).toEqual([expect.objectContaining({ id: r.booked, purpose: "meeting", peopleCount: 6, date: day, startTime: "09:00", endTime: "10:00", teacherName: T2.fullName })]);
    // The teacher it names sees it on their line; the class view has none.
    expect(r.teacher.rows.find((x) => x.id === T2.id)!.items.some((i) => i.kind === "booking" && i.id === r.booked)).toBe(true);
    expect(r.klass.rows.flatMap((x) => x.items).some((i) => i.kind === "booking")).toBe(false);
    expect(r.b2.rows.flatMap((x) => x.items).some((i) => i.id === r.booked)).toBe(false);
  });
});

describe("other branches show as busy only (#140 AC2, defaults row 35)", () => {
  it("branch 1's teacher view shows teacher 1's branch 2 session as busy with times only", async () => {
    const cal = await rolledBack(OWNER, (tx) => view(tx, OWNER, { view: "teacher" }));
    const t1 = cal.rows.find((x) => x.id === T1.id)!;
    const busy = t1.items.filter((i): i is CalendarBusyItem => i.kind === "busy");
    const local = toLocal(new Date(fridayB!.startsAt), TZ);
    expect(busy).toContainEqual(expect.objectContaining({ date: local.date, startTime: "17:30", endTime: "19:00", teacherId: T1.id }));
    // Never the class, room, branch or reason of the other branch.
    const json = JSON.stringify(cal);
    for (const secret of [TNB.code, TNB.name, B2, sc.rooms.find((r) => r.id === fridayB!.roomId)!.name, sc.rooms.find((r) => r.id === fridayB!.roomId)!.id, TNB.id]) expect(json).not.toContain(secret);
    expect(sessionsOf(cal).some((i) => i.id === fridayB!.id)).toBe(false);
  });

  it("a teacher's approved leave at branch 2 is busy at branch 1, without the reason or the word leave", async () => {
    const TEACHER = ctx("teacher");
    const BM_B2 = ctx("branch_manager", [B2]);
    const cal = await rolledBack(TEACHER, async (tx) => {
      await setRequestContext(tx, TEACHER);
      const sent = await submitLeaveRequest({ tx, now: () => new Date("2026-12-10T03:00:00Z") }, TEACHER, { startsOn: "2027-01-18", endsOn: "2027-01-22", startsTime: null, endsTime: null, reason: "Việc riêng (mẫu)" });
      if (!sent.ok) throw new Error(`leave failed: ${sent.error.code}`);
      const part = sent.data.parts.find((p) => p.branchId === B2)!.id;
      await setRequestContext(tx, BM_B2);
      const [{ version }] = (await tx.execute(sql`select version from leave_request_part where id = ${part}::uuid`)) as unknown as { version: number }[];
      const decided = await decideLeavePart({ tx }, BM_B2, { id: part, version, decision: "approved", note: null });
      if (!decided.ok) throw new Error(`decision failed: ${decided.error.code}`);
      await setRequestContext(tx, OWNER);
      const r = await getWeeklyCalendar(tx, OWNER, { branchId: B1, weekStart: "2027-01-18", view: "teacher" });
      if (!r.ok) throw new Error(r.error.code);
      return r.data;
    });
    const busy = cal.rows.find((x) => x.id === T1.id)!.items.filter((i) => i.kind === "busy");
    expect(busy.some((i) => i.date === "2027-01-20")).toBe(true); // a day branch 2 has no session of teacher 1
    const json = JSON.stringify(cal);
    expect(json).not.toContain("Việc riêng");
    expect(json).not.toMatch(/leave/i);
  });

  it("a teacher's approved leave at this branch is a leave block for those who read leave (owner, branch manager, HR), never the reason; sales and the accountant see a neutral busy block with times only (#375, #553)", async () => {
    const TEACHER = ctx("teacher");
    const BM_B1 = ctx("branch_manager", [B1]);
    const out = await rolledBack(TEACHER, async (tx) => {
      await setRequestContext(tx, TEACHER);
      const sent = await submitLeaveRequest({ tx, now: () => new Date("2026-12-10T03:00:00Z") }, TEACHER, { startsOn: "2027-01-25", endsOn: "2027-01-26", startsTime: "13:00", endsTime: "17:30", reason: "Việc riêng (mẫu)" });
      if (!sent.ok) throw new Error(`leave failed: ${sent.error.code}`);
      const part = sent.data.parts.find((p) => p.branchId === B1)!.id;
      const read = async (c: Ctx) => {
        await setRequestContext(tx, c);
        const r = await getWeeklyCalendar(tx, c, { branchId: B1, weekStart: "2027-01-25", view: "teacher" });
        if (!r.ok) throw new Error(r.error.code);
        return r.data;
      };
      // Pending: not drawn.
      const pending = await read(BM_B1);
      await setRequestContext(tx, BM_B1);
      const [{ version }] = (await tx.execute(sql`select version from leave_request_part where id = ${part}::uuid`)) as unknown as { version: number }[];
      const decided = await decideLeavePart({ tx }, BM_B1, { id: part, version, decision: "approved", note: null });
      if (!decided.ok) throw new Error(`decision failed: ${decided.error.code}`);
      const byRole = { owner: await read(OWNER), manager: await read(BM_B1), hr: await read(ctx("hr")), sales: await read(ctx("sales", [B1])), accountant: await read(ctx("accountant")) };
      const roomView = await (async () => {
        await setRequestContext(tx, OWNER);
        const r = await getWeeklyCalendar(tx, OWNER, { branchId: B1, weekStart: "2027-01-25", view: "room" });
        if (!r.ok) throw new Error(r.error.code);
        return r.data;
      })();
      return { pending, byRole, roomView };
    });
    const leaveOf = (cal: WeeklyCalendar) => cal.rows.find((x) => x.id === T1.id)!.items.filter((i) => i.kind === "leave");
    expect(leaveOf(out.pending)).toEqual([]);
    for (const role of ["owner", "manager", "hr"] as const) {
      expect(leaveOf(out.byRole[role]).map((i) => [i.date, i.startTime, i.endTime]), role).toEqual([["2027-01-25", "13:00", "24:00"], ["2027-01-26", "00:00", "17:30"]]);
      expect(JSON.stringify(out.byRole[role])).not.toContain("Việc riêng");
    }
    // #553: no leave item, no type, no reason; the same hours as a neutral "busy" item (this branch's own slots).
    const busyOf = (cal: WeeklyCalendar) => cal.rows.find((x) => x.id === T1.id)!.items.filter((i) => i.kind === "busy" && i.date <= "2027-01-26").map((i) => [i.date, i.startTime, i.endTime]);
    for (const role of ["sales", "accountant"] as const) {
      expect(leaveOf(out.byRole[role]), role).toEqual([]);
      expect(busyOf(out.byRole[role]), role).toEqual([["2027-01-25", "13:00", "24:00"], ["2027-01-26", "00:00", "17:30"]]);
      expect(JSON.stringify(out.byRole[role])).not.toMatch(/Việc riêng|leave/);
    }
    for (const role of ["owner", "manager", "hr"] as const) expect(busyOf(out.byRole[role]), role).toEqual([]);
    expect(out.roomView.rows.flatMap((r) => r.items).some((i) => i.kind === "leave")).toBe(false);
  });

  it("a leave at both branches, both parts approved, is one neutral busy block per day for sales and the accountant, not two (#553)", async () => {
    const TEACHER = ctx("teacher");
    const BM_B1 = ctx("branch_manager", [B1]);
    const BM_B2 = ctx("branch_manager", [B2]);
    const out = await rolledBack(TEACHER, async (tx) => {
      await setRequestContext(tx, TEACHER);
      const sent = await submitLeaveRequest({ tx, now: () => new Date("2026-12-10T03:00:00Z") }, TEACHER, { startsOn: "2027-01-25", endsOn: "2027-01-29", startsTime: null, endsTime: null, reason: "Việc riêng (mẫu)" });
      if (!sent.ok) throw new Error(`leave failed: ${sent.error.code}`);
      for (const [bm, branch] of [[BM_B1, B1], [BM_B2, B2]] as const) {
        await setRequestContext(tx, bm);
        const part = sent.data.parts.find((p) => p.branchId === branch)!.id;
        const [{ version }] = (await tx.execute(sql`select version from leave_request_part where id = ${part}::uuid`)) as unknown as { version: number }[];
        const decided = await decideLeavePart({ tx }, bm, { id: part, version, decision: "approved", note: null });
        if (!decided.ok) throw new Error(`decision failed: ${decided.error.code}`);
      }
      const read = async (c: Ctx) => {
        await setRequestContext(tx, c);
        const r = await getWeeklyCalendar(tx, c, { branchId: B1, weekStart: "2027-01-25", view: "teacher" });
        if (!r.ok) throw new Error(r.error.code);
        return r.data;
      };
      return { sales: await read(ctx("sales", [B1])), accountant: await read(ctx("accountant")) };
    });
    for (const role of ["sales", "accountant"] as const) {
      const days = out[role].rows.find((x) => x.id === T1.id)!.items.filter((i) => i.kind === "busy" && i.date >= "2027-01-25" && i.date <= "2027-01-29" && i.startTime === "00:00" && i.endTime === "24:00").map((i) => i.date);
      expect(days, role).toEqual(["2027-01-25", "2027-01-26", "2027-01-27", "2027-01-28", "2027-01-29"]);
    }
  });

  it("branch 2's manager sees branch 1's teacher time as busy, with the class hidden, in the teacher view", async () => {
    const c = ctx("branch_manager", [B2]);
    const cal = await rolledBack(c, (tx) => view(tx, c, { branchId: B2, view: "teacher" }));
    const t1 = cal.rows.find((x) => x.id === T1.id)!;
    expect(t1.items.some((i) => i.kind === "busy")).toBe(true);
    expect(t1.items.filter((i) => i.kind === "session").every((i) => sc.sessions.find((x) => x.id === i.id)?.branchId === B2)).toBe(true);
    expect(JSON.stringify(cal)).not.toContain(TNA.code);
  });
});

describe("a fixed number of statements (no N+1)", () => {
  /** Statements the service runs for one view, with the transaction's own begin/commit and context excluded. */
  async function statements(viewName: string, week: string): Promise<number> {
    let used = 0;
    await rolledBack(
      OWNER,
      async (tx) => {
        await setRequestContext(tx, OWNER);
        counting.reset();
        const r = await getWeeklyCalendar(tx, OWNER, { branchId: B1, weekStart: week, view: viewName });
        expect(r.ok).toBe(true);
        used = counting.count();
      },
      counting.db,
    );
    return used;
  }

  it.each(["room", "teacher", "class"])("the %s view runs the same statements for an empty week and a busy one", async (v) => {
    const empty = await statements(v, "2030-03-04");
    const busy = await statements(v, WEEK);
    expect(busy).toBe(empty);
    expect(busy).toBeLessThanOrEqual(8);
  });

  it("stays the same with many more sessions", async () => {
    let few = 0;
    let many = 0;
    await rolledBack(
      OWNER,
      async (tx) => {
        await setRequestContext(tx, OWNER);
        const run = async () => {
          counting.reset();
          const r = await getWeeklyCalendar(tx, OWNER, { branchId: B1, weekStart: WEEK, view: "teacher" });
          expect(r.ok).toBe(true);
          return counting.count();
        };
        few = await run();
        for (let i = 0; i < 40; i++) {
          const d = addDays(WEEK, i % 7);
          const h = String(5 + Math.floor(i / 7)).padStart(2, "0"); // 05:00 to 10:00: nothing is planned then
          await tx.execute(
            sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, status)
                values (${A.id}, ${B1}, ${TNA.id}, ${300 + i}, ${`${d}T${h}:00:00+07:00`}::timestamptz, ${`${d}T${h}:50:00+07:00`}::timestamptz, ${R101.id}, ${T1.id}, 'scheduled')`,
          );
        }
        counting.reset();
        const r = await getWeeklyCalendar(tx, OWNER, { branchId: B1, weekStart: WEEK, view: "teacher" });
        expect(r.ok).toBe(true);
        many = counting.count();
      },
      counting.db,
    );
    expect(few).toBeGreaterThan(0);
    expect(many).toBe(few);
  });
});

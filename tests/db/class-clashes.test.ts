// Clash checks (issue #100) as the APP role under row-level security: every clash kind with its
// severity, the other branch shown only as "busy" (also to the owner: defaults row 35), the travel
// buffer, sessions that are not clashes (the class's own, replaced, cancelled), who may check and who
// may override (sales sees but cannot; HR, accountant and teacher are refused), the class service's
// answers and the `class.clash_overridden` audit entry, the preview (read only, same sessions as the
// save), tenant isolation, and the speed of 30 sessions. Every case rolls back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addDays, localToUtc, mondayOf } from "@/features/classes/plan";
import { createClass, previewClassClashes, updateClass } from "@/features/classes/service";
import { checkClashes, checkClashesMany } from "@/features/clashes/service";
import type { Clash, ClashDraft, ClashReport, ProposedSession } from "@/features/clashes/types";
import { createRoomBooking } from "@/features/room-bookings/service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const [starters] = A.records.courses;
const [T1, T2] = sc.teachers; // T1: the teacher login, branches 1 and 2; T2: branch 1
const [R101, R102, R201, R202] = sc.rooms; // 12, 16 (branch 1); 12, 10 (branch 2)
const cls = (code: string) => sc.classes.find((c) => c.code === code)!;
const TN1A = cls("TN1-A"); // branch 1, teacher 1, Phòng 101, Monday and Wednesday evenings
const GTB1 = cls("GT-B1"); // branch 1, teacher 2, Phòng 102, Tuesday and Thursday evenings
const TN1B = cls("TN1-B"); // branch 2, teacher 1, Phòng 202, Friday evenings
const TZ = "Asia/Ho_Chi_Minh";

function ctx(role: StaffRole, t = A, branchIds?: string[]): StaffContext {
  const u = t.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: t.id, userId: u.id, role, branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : u.branchIds) };
}
const owner = () => ctx("owner");
const bm = () => ctx("branch_manager"); // branch 1
const sales = () => ctx("sales"); // branch 2

// A Monday far ahead, where nothing is planned (the seed's sessions end in spring 2027).
const DAY = addDays(mondayOf("2028-03-01"), 7);
const at = (hhmm: string, day = DAY) => localToUtc(day, hhmm, TZ);
const iso = (d: Date) => d.toISOString();

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(c: StaffContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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

/** A session of a seeded class with its own teacher, room and status (a fixture of the test). */
async function addSession(
  tx: Tx,
  o: { classId: string; branchId: string; seq: number; from: string; to: string; roomId?: string | null; teacherId?: string | null; substituteId?: string | null; status?: string; day?: string },
) {
  await tx.execute(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, substitute_teacher_id, status)
    values (${A.id}, ${o.branchId}, ${o.classId}, ${o.seq}, ${iso(at(o.from, o.day))}::timestamptz, ${iso(at(o.to, o.day))}::timestamptz,
            ${o.roomId ?? null}, ${o.teacherId ?? null}, ${o.substituteId ?? null}, ${o.status ?? "scheduled"})`);
}
const proposed = (from: string, to: string, over: Partial<ProposedSession> = {}, day = DAY): ProposedSession => ({
  key: "s1",
  startsAt: at(from, day),
  endsAt: at(to, day),
  teacherId: null,
  roomId: null,
  ...over,
});
const draft = (sessions: ProposedSession[], over: Partial<ClashDraft> = {}): ClashDraft => ({ branchId: B1, sessions, ...over });
const of = <K extends Clash["kind"]>(r: ClashReport, kind: K) => r.clashes.filter((c): c is Extract<Clash, { kind: K }> => c.kind === kind);

describe("teacher clashes (defaults rows 12, 35)", () => {
  it("a session of the teacher at this branch is named; the class's own sessions, replaced and cancelled ones are not clashes", async () => {
    const c = bm();
    const seen = await rolledBack(c, async (tx) => {
      await addSession(tx, { classId: TN1A.id, branchId: B1, seq: 901, from: "10:00", to: "11:00", teacherId: T1.id, roomId: R101.id });
      const named = await checkClashes(tx, c, draft([proposed("10:30", "11:30", { teacherId: T1.id })]));
      // The same session for the class that owns it: its own session is not a clash.
      const own = await checkClashes(tx, c, draft([proposed("10:30", "11:30", { teacherId: T1.id })], { classId: TN1A.id }));
      // Handed to a substitute: not teacher 1's time any more; teacher 2 now has it.
      await tx.execute(sql`update class_session set substitute_teacher_id = ${T2.id} where class_id = ${TN1A.id} and sequence_no = 901`);
      const replaced = await checkClashes(tx, c, draft([proposed("10:30", "11:30", { teacherId: T1.id })]));
      const substitute = await checkClashes(tx, c, draft([proposed("10:30", "11:30", { teacherId: T2.id })]));
      await tx.execute(sql`update class_session set status = 'cancelled' where class_id = ${TN1A.id} and sequence_no = 901`);
      const cancelled = await checkClashes(tx, c, draft([proposed("10:30", "11:30", { teacherId: T1.id })]));
      const cancelledSub = await checkClashes(tx, c, draft([proposed("10:30", "11:30", { teacherId: T2.id })]));
      return { named, own, replaced, substitute, cancelled, cancelledSub };
    });
    expect(of(seen.named, "teacher")).toEqual([
      expect.objectContaining({
        kind: "teacher",
        severity: "override",
        teacherId: T1.id,
        otherBranch: false,
        travel: false,
        date: DAY,
        with: { kind: "session", classSessionId: expect.any(String), classId: TN1A.id, className: TN1A.name, classCode: "TN1-A", startsAt: iso(at("10:00")), endsAt: iso(at("11:00")), role: "teacher" },
      }),
    ]);
    expect(seen.named).toMatchObject({ blocked: false, needsOverride: true, canOverride: true, travelBufferMinutes: 30 });
    expect(of(seen.own, "teacher")).toEqual([]);
    expect(of(seen.replaced, "teacher")).toEqual([]);
    expect(of(seen.substitute, "teacher")).toEqual([expect.objectContaining({ with: expect.objectContaining({ kind: "session", role: "substitute" }) })]);
    expect(of(seen.cancelled, "teacher")).toEqual([]);
    expect(of(seen.cancelledSub, "teacher")).toEqual([]);
  });

  it("another branch is only 'busy', also for the owner who can read it: no class, room, branch, session or times", async () => {
    for (const c of [bm(), owner()]) {
      const seen = await rolledBack(owner(), async (tx) => {
        await addSession(tx, { classId: TN1B.id, branchId: B2, seq: 901, from: "10:00", to: "11:00", teacherId: T1.id, roomId: R202.id });
        await setRequestContext(tx, c);
        return checkClashes(tx, c, draft([proposed("10:30", "11:30", { teacherId: T1.id })]));
      });
      expect(of(seen, "teacher"), c.role).toEqual([
        expect.objectContaining({ otherBranch: true, travel: false, with: { kind: "busy" }, severity: "override" }),
      ]);
      const json = JSON.stringify(seen);
      for (const secret of [TN1B.name, "TN1-B", B2, R202.id, R202.name, TN1B.id, iso(at("10:00")), iso(at("11:00"))]) expect(json, `${c.role} leaks ${secret}`).not.toContain(secret);
    }
  });

  it("travel buffer: another branch 29 minutes apart clashes, exactly 30 is allowed; the same branch back to back is fine; the buffer is a setting", async () => {
    const c = bm();
    const seen = await rolledBack(owner(), async (tx) => {
      await addSession(tx, { classId: TN1B.id, branchId: B2, seq: 901, from: "09:00", to: "10:00", teacherId: T1.id, roomId: R202.id });
      await addSession(tx, { classId: TN1A.id, branchId: B1, seq: 902, from: "14:00", to: "15:00", teacherId: T1.id, roomId: R102.id });
      await setRequestContext(tx, c);
      const check = (from: string, to: string) => checkClashes(tx, c, draft([proposed(from, to, { teacherId: T1.id })]));
      const out = {
        after29: await check("10:29", "11:00"),
        after30: await check("10:30", "11:00"),
        before29: await check("07:31", "08:31"),
        before30: await check("07:30", "08:30"),
        sameBranchBackToBack: await check("15:00", "16:00"),
        sameBranchBefore: await check("13:00", "14:00"),
      };
      await setRequestContext(tx, owner());
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'schedule.travel_buffer_minutes', '45'::jsonb)
        on conflict (tenant_id, key) do update set value = excluded.value`);
      await setRequestContext(tx, c);
      return { ...out, buffer45: await check("10:30", "11:00") };
    });
    const teacher = (r: ClashReport) => of(r, "teacher");
    expect(teacher(seen.after29)).toEqual([expect.objectContaining({ otherBranch: true, travel: true, with: { kind: "busy" } })]);
    expect(teacher(seen.after30)).toEqual([]);
    expect(teacher(seen.before29)).toEqual([expect.objectContaining({ otherBranch: true, travel: true })]);
    expect(teacher(seen.before30)).toEqual([]);
    expect(teacher(seen.sameBranchBackToBack)).toEqual([]);
    expect(teacher(seen.sameBranchBefore)).toEqual([]);
    expect(teacher(seen.buffer45)).toEqual([expect.objectContaining({ travel: true })]);
    expect(seen.buffer45.travelBufferMinutes).toBe(45);
  });

  it("a booking of the teacher at this branch is named by its purpose", async () => {
    const c = bm();
    const seen = await rolledBack(owner(), async (tx) => {
      const made = await createRoomBooking({ tx }, owner(), {
        branchId: B1,
        roomId: R101.id,
        startsAt: iso(at("14:00")),
        endsAt: iso(at("15:00")),
        purpose: "trial",
        peopleCount: 3,
        teacherId: T1.id,
        note: null,
      });
      if (!made.ok) throw new Error(JSON.stringify(made));
      await setRequestContext(tx, c);
      return checkClashes(tx, c, draft([proposed("14:30", "15:30", { teacherId: T1.id })]));
    });
    expect(of(seen, "teacher")).toEqual([
      expect.objectContaining({ otherBranch: false, with: { kind: "booking", roomBookingId: expect.any(String), purpose: "trial", startsAt: iso(at("14:00")), endsAt: iso(at("15:00")) } }),
    ]);
  });

  it("approved leave is 'busy' (no reason, no source), at the other branch too", async () => {
    const teacherUser = ctx("teacher");
    const day = addDays(DAY, 1);
    const seen = await rolledBack(teacherUser, async (tx) => {
      const parts = await rows<{ leave_request_part_id: string }>(
        tx,
        sql`select leave_request_part_id::text from app_leave_request_submit(${T1.id}::uuid, ${day}::date, ${day}::date, null::time, null::time, 'Việc riêng (mẫu)')`,
      );
      await setRequestContext(tx, owner());
      for (const p of parts) await tx.execute(sql`update leave_request_part set status = 'approved' where id = ${p.leave_request_part_id}`);
      const c = bm();
      await setRequestContext(tx, c);
      return { parts: parts.length, report: await checkClashes(tx, c, draft([proposed("10:00", "11:00", { teacherId: T1.id }, day)])) };
    });
    expect(seen.parts).toBeGreaterThan(0);
    const teacher = of(seen.report, "teacher");
    expect(teacher.length).toBeGreaterThan(0);
    for (const t of teacher) expect(t.with).toEqual({ kind: "busy" });
    expect(JSON.stringify(seen.report)).not.toMatch(/Việc riêng|leave/i);
  });
});

describe("room clashes block (defaults row 24)", () => {
  it("a session or a booking in the room names the item; another room, the class's own session and a cancelled one are fine", async () => {
    const c = bm();
    const seen = await rolledBack(owner(), async (tx) => {
      await addSession(tx, { classId: GTB1.id, branchId: B1, seq: 901, from: "09:00", to: "10:00", roomId: R101.id, teacherId: T2.id });
      await addSession(tx, { classId: GTB1.id, branchId: B1, seq: 902, from: "13:00", to: "14:00", roomId: R101.id, teacherId: T2.id, status: "cancelled" });
      const made = await createRoomBooking({ tx }, owner(), { branchId: B1, roomId: R101.id, startsAt: iso(at("11:00")), endsAt: iso(at("12:00")), purpose: "meeting", peopleCount: 2, teacherId: null, note: null });
      if (!made.ok) throw new Error(JSON.stringify(made));
      await setRequestContext(tx, c);
      const room = (from: string, to: string, roomId: string | null, over: Partial<ClashDraft> = {}) => checkClashes(tx, c, draft([proposed(from, to, { roomId })], over));
      return {
        session: await room("09:30", "10:30", R101.id),
        booking: await room("11:30", "12:30", R101.id),
        otherRoom: await room("09:30", "10:30", R102.id),
        own: await room("09:30", "10:30", R101.id, { classId: GTB1.id }),
        cancelled: await room("13:00", "14:00", R101.id),
        backToBack: await room("10:00", "11:00", R101.id),
      };
    });
    expect(of(seen.session, "room")).toEqual([
      expect.objectContaining({
        severity: "block",
        roomId: R101.id,
        with: { kind: "session", id: expect.any(String), classId: GTB1.id, className: GTB1.name, classCode: "GT-B1", startsAt: iso(at("09:00")), endsAt: iso(at("10:00")) },
      }),
    ]);
    expect(seen.session.blocked).toBe(true);
    expect(of(seen.booking, "room")).toEqual([expect.objectContaining({ with: expect.objectContaining({ kind: "booking", purpose: "meeting" }) })]);
    for (const r of [seen.otherRoom, seen.own, seen.cancelled, seen.backToBack]) expect(of(r, "room")).toEqual([]);
  });
});

describe("student clashes (defaults row 224)", () => {
  it("editing a class checks the students on its roster against their other places; a new class never has student clashes", async () => {
    const c = bm();
    const seen = await rolledBack(owner(), async (tx) => {
      // A student on the roster of TN1-A that day, with a trial place in GT-B1 whose session overlaps.
      const [st] = await rows<{ student_id: string; student_code: string; full_name: string }>(
        tx,
        sql`select e.student_id::text, s.student_code, s.full_name from class_enrolment e join student s on s.id = e.student_id
            where e.class_id = ${TN1A.id} and e.left_on is null order by s.student_code limit 1`,
      );
      await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
        values (${A.id}, ${B1}, ${GTB1.id}, null, ${st.student_id}, ${DAY}, ${DAY}, 'trial')`);
      await addSession(tx, { classId: GTB1.id, branchId: B1, seq: 901, from: "17:00", to: "18:30", roomId: R102.id, teacherId: T2.id });
      await setRequestContext(tx, c);
      return {
        st,
        edit: await checkClashes(tx, c, draft([proposed("17:30", "19:00")], { classId: TN1A.id })),
        noOverlap: await checkClashes(tx, c, draft([proposed("18:30", "20:00")], { classId: TN1A.id })),
        newClass: await checkClashes(tx, c, draft([proposed("17:30", "19:00")])),
        added: await checkClashes(tx, c, draft([proposed("17:30", "19:00")], { studentIds: [st.student_id] })),
      };
    });
    expect(of(seen.edit, "student")).toEqual([
      expect.objectContaining({
        severity: "override",
        studentId: seen.st.student_id,
        studentCode: seen.st.student_code,
        fullName: seen.st.full_name,
        with: { classSessionId: expect.any(String), classId: GTB1.id, className: GTB1.name, classCode: "GT-B1", startsAt: iso(at("17:00")), endsAt: iso(at("18:30")) },
      }),
    ]);
    expect(seen.edit.needsOverride).toBe(true);
    expect(of(seen.noOverlap, "student")).toEqual([]);
    expect(of(seen.newClass, "student")).toEqual([]);
    expect(of(seen.added, "student")).toHaveLength(1);
  });
});

describe("checkClashesMany (#462)", () => {
  const sessionId = async (tx: Tx, classId: string, seq: number) => (await rows<{ id: string }>(tx, sql`select id::text from class_session where class_id = ${classId} and sequence_no = ${seq}`))[0].id;

  it("two drafts at different branches, one teacher: each sees its own branch's session by name and the other branch only as busy; equal to checking each alone", async () => {
    const c = owner(); // holds both branches
    const seen = await rolledBack(c, async (tx) => {
      await addSession(tx, { classId: TN1A.id, branchId: B1, seq: 901, from: "10:00", to: "11:00", teacherId: T1.id, roomId: R101.id });
      await addSession(tx, { classId: TN1B.id, branchId: B2, seq: 902, from: "10:00", to: "11:00", teacherId: T1.id, roomId: R202.id });
      const d1 = draft([proposed("10:30", "11:30", { teacherId: T1.id })], { branchId: B1, kinds: ["teacher"] });
      const d2 = draft([proposed("10:30", "11:30", { teacherId: T1.id })], { branchId: B2, kinds: ["teacher"] });
      return { many: await checkClashesMany(tx, c, [d1, d2]), one: [await checkClashes(tx, c, d1), await checkClashes(tx, c, d2)] };
    });
    expect(seen.many).toEqual(seen.one);
    const [r1, r2] = seen.many;
    for (const r of [r1, r2]) expect(of(r, "teacher").map((x) => x.otherBranch).sort()).toEqual([false, true]);
    // Same branch: named. Other branch: busy, with no class, id, room or time.
    const own = (r: ClashReport) => of(r, "teacher").find((x) => !x.otherBranch)!.with;
    expect(own(r1)).toEqual({ kind: "session", classSessionId: expect.any(String), classId: TN1A.id, className: TN1A.name, classCode: "TN1-A", startsAt: iso(at("10:00")), endsAt: iso(at("11:00")), role: "teacher" });
    expect(own(r2)).toMatchObject({ kind: "session", classId: TN1B.id, className: TN1B.name });
    const hidden = (r: ClashReport, secrets: string[]) => {
      const busy = of(r, "teacher").find((x) => x.otherBranch)!;
      expect(busy.with).toEqual({ kind: "busy" });
      for (const secret of secrets) expect(JSON.stringify(busy)).not.toContain(secret);
    };
    hidden(r1, [TN1B.name, "TN1-B", TN1B.id, R202.id, B2]);
    hidden(r2, [TN1A.name, "TN1-A", TN1A.id, R101.id, B1]);
  });

  it("hiddenFrom, room: a draft does not see the session of itself or a later draft, and sees an earlier draft's", async () => {
    const c = owner();
    const seen = await rolledBack(c, async (tx) => {
      await addSession(tx, { classId: GTB1.id, branchId: B1, seq: 901, from: "09:00", to: "10:00", roomId: R101.id, teacherId: T2.id });
      const id = await sessionId(tx, GTB1.id, 901);
      const d = () => draft([proposed("09:30", "10:30", { roomId: R101.id })], { kinds: ["room"] });
      const none = await checkClashesMany(tx, c, [d(), d()]);
      const hidden0 = await checkClashesMany(tx, c, [d(), d()], { hiddenFrom: new Map([[id, 0]]) });
      const hidden1 = await checkClashesMany(tx, c, [d(), d()], { hiddenFrom: new Map([[id, 1]]) });
      return { none, hidden0, hidden1 };
    });
    expect(seen.none.map((r) => of(r, "room").length)).toEqual([1, 1]);
    expect(seen.hidden0.map((r) => of(r, "room").length)).toEqual([0, 1]);
    expect(seen.hidden1.map((r) => of(r, "room").length)).toEqual([0, 0]);
  });

  it("hiddenFrom, students: same rule for the other place of a student", async () => {
    const c = owner();
    const seen = await rolledBack(c, async (tx) => {
      const [st] = await rows<{ student_id: string }>(
        tx,
        sql`select e.student_id::text from class_enrolment e join student s on s.id = e.student_id where e.class_id = ${TN1A.id} and e.left_on is null order by s.student_code limit 1`,
      );
      await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
        values (${A.id}, ${B1}, ${GTB1.id}, null, ${st.student_id}, ${DAY}, ${DAY}, 'trial')`);
      await addSession(tx, { classId: GTB1.id, branchId: B1, seq: 901, from: "17:00", to: "18:30", roomId: R102.id, teacherId: T2.id });
      const id = await sessionId(tx, GTB1.id, 901);
      const d = () => draft([proposed("17:30", "19:00")], { kinds: ["student"], studentIds: [st.student_id] });
      return {
        none: await checkClashesMany(tx, c, [d(), d()]),
        hidden0: await checkClashesMany(tx, c, [d(), d()], { hiddenFrom: new Map([[id, 0]]) }),
        hidden1: await checkClashesMany(tx, c, [d(), d()], { hiddenFrom: new Map([[id, 1]]) }),
      };
    });
    expect(seen.none.map((r) => of(r, "student").length)).toEqual([1, 1]);
    expect(seen.hidden0.map((r) => of(r, "student").length)).toEqual([0, 1]);
    expect(seen.hidden1.map((r) => of(r, "student").length)).toEqual([0, 0]);
  });
});

describe("closed days, capacity and availability", () => {
  it("a closure of the center or of this branch is a closed_day warning; another branch's closure is ignored", async () => {
    const c = bm();
    const seen = await rolledBack(owner(), async (tx) => {
      await tx.execute(sql`insert into holiday (tenant_id, branch_id, name, start_date, end_date) values (${A.id}, null, 'Nghỉ chung (mẫu)', ${DAY}, ${DAY})`);
      await tx.execute(sql`insert into holiday (tenant_id, branch_id, name, start_date, end_date) values (${A.id}, ${B2}, 'Nghỉ cơ sở 2 (mẫu)', ${addDays(DAY, 1)}, ${addDays(DAY, 1)})`);
      await tx.execute(sql`insert into holiday (tenant_id, branch_id, name, start_date, end_date) values (${A.id}, ${B1}, 'Nghỉ cơ sở 1 (mẫu)', ${addDays(DAY, 2)}, ${addDays(DAY, 2)})`);
      await setRequestContext(tx, c);
      return checkClashes(
        tx,
        c,
        draft([
          proposed("10:00", "11:00", { key: "a" }),
          proposed("10:00", "11:00", { key: "b" }, addDays(DAY, 1)),
          proposed("10:00", "11:00", { key: "c" }, addDays(DAY, 2)),
        ]),
      );
    });
    expect(of(seen, "closed_day")).toEqual([
      expect.objectContaining({ key: "a", severity: "warning", holidayName: "Nghỉ chung (mẫu)", scope: "center" }),
      expect.objectContaining({ key: "c", severity: "warning", holidayName: "Nghỉ cơ sở 1 (mẫu)", scope: "branch" }),
    ]);
    expect(seen).toMatchObject({ blocked: false, needsOverride: false });
  });

  it("capacity: more than the room holds blocks, more than the class maximum but within the room is a warning", async () => {
    const c = bm();
    const seen = await rolledBack(owner(), async (tx) => {
      const [{ n }] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from class_enrolment where class_id = ${TN1A.id} and left_on is null`);
      const extra = (
        await rows<{ id: string }>(
          tx,
          sql`select id::text from student where id not in (select student_id from class_enrolment where class_id = ${TN1A.id}) order by student_code limit 20`,
        )
      ).map((x) => x.id);
      await setRequestContext(tx, c);
      const run = (roomId: string, max: number | null, add: string[]) =>
        checkClashes(tx, c, draft([proposed("10:00", "11:00", { roomId })], { classId: TN1A.id, maxStudents: max, studentIds: add, kinds: ["capacity"] }));
      return {
        n,
        extraCount: extra.length,
        over: await run(R101.id, 20, extra.slice(0, R101.capacity - n + 1)),
        warn: await run(R102.id, n - 1, []),
        within: await run(R102.id, n, []),
        noMax: await run(R102.id, null, []),
        // A room smaller than the roster the class already has (as after an import), kept by an edit (#311 item 6): a warning, not a block.
        kept: await (async () => {
          // A second place (any enrolment of the class's course that is not in it yet), then a room that holds one fewer.
          await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
            select e.tenant_id, c.branch_id, c.id, e.id, e.student_id, c.start_date
              from class c join enrolment e on e.tenant_id = c.tenant_id and e.course_id = c.course_id and e.branch_id = c.branch_id
             where c.id = ${TN1A.id} and not exists (select 1 from class_enrolment x where x.class_id = c.id and x.student_id = e.student_id)
             order by e.id limit 1`);
          const [{ m }] = await rows<{ m: number }>(tx, sql`select count(*)::int as m from class_enrolment where class_id = ${TN1A.id} and left_on is null`);
          await tx.execute(sql`update room set capacity = ${Math.max(1, m - 1)} where id = ${R102.id}`);
          return checkClashes(tx, c, draft([proposed("10:00", "11:00", { roomId: R102.id })], { classId: TN1A.id, maxStudents: 20, roomUnchanged: true, kinds: ["capacity"] }));
        })(),
      };
    });
    expect(seen.n).toBeGreaterThanOrEqual(1);
    expect(seen.extraCount).toBeGreaterThanOrEqual(R101.capacity - seen.n + 1);
    expect(of(seen.over, "capacity")).toEqual([expect.objectContaining({ severity: "block", count: R101.capacity + 1, roomCapacity: R101.capacity, maxStudents: 20 })]);
    expect(seen.over.blocked).toBe(true);
    // The same roster over the same room, in an edit that keeps the room: the line stays, as a warning.
    expect(of(seen.kept, "capacity")).toEqual([expect.objectContaining({ severity: "warning", count: seen.n + 1, roomCapacity: seen.n })]);
    expect(seen.kept.blocked).toBe(false);
    expect(of(seen.warn, "capacity")).toEqual([expect.objectContaining({ severity: "warning", count: seen.n, maxStudents: seen.n - 1, roomCapacity: R102.capacity })]);
    expect(seen.warn.blocked).toBe(false);
    expect(of(seen.within, "capacity")).toEqual([]);
    expect(of(seen.noMax, "capacity")).toEqual([]);
  });

  it("teacher availability is a warning: a day off, or outside the hours; none recorded gives none", async () => {
    const c = bm();
    const seen = await rolledBack(owner(), async (tx) => {
      const weekday = 1; // DAY is a Monday
      // The seed gives every teacher Tuesday mornings: clear teacher 2's rows to start from "none recorded".
      await tx.execute(sql`delete from teacher_availability where teacher_id = ${T2.id}`);
      await setRequestContext(tx, c);
      const none = await checkClashes(tx, c, draft([proposed("10:00", "11:00", { teacherId: T2.id })]));
      await setRequestContext(tx, owner());
      await tx.execute(sql`insert into teacher_availability (tenant_id, teacher_id, branch_id, weekday, kind, start_time, end_time, valid_from)
        values (${A.id}, ${T2.id}, ${B1}, ${weekday}, 'available', '13:00', '17:00', '2028-01-01')`);
      await setRequestContext(tx, c);
      const inside = await checkClashes(tx, c, draft([proposed("14:00", "15:00", { teacherId: T2.id })]));
      const outside = await checkClashes(tx, c, draft([proposed("10:00", "11:00", { teacherId: T2.id })]));
      const otherDay = await checkClashes(tx, c, draft([proposed("14:00", "15:00", { teacherId: T2.id }, addDays(DAY, 1))]));
      await setRequestContext(tx, owner());
      await tx.execute(sql`insert into teacher_availability (tenant_id, teacher_id, branch_id, weekday, kind, valid_from)
        values (${A.id}, ${T2.id}, ${B1}, ${weekday}, 'day_off', '2028-01-01')`);
      await setRequestContext(tx, c);
      const dayOff = await checkClashes(tx, c, draft([proposed("14:00", "15:00", { teacherId: T2.id })]));
      return { none, inside, outside, otherDay, dayOff };
    });
    expect(of(seen.none, "teacher_unavailable")).toEqual([]);
    expect(of(seen.inside, "teacher_unavailable")).toEqual([]);
    expect(of(seen.outside, "teacher_unavailable")).toEqual([expect.objectContaining({ severity: "warning", teacherId: T2.id, reason: "outside_hours" })]);
    expect(of(seen.otherDay, "teacher_unavailable")).toEqual([expect.objectContaining({ reason: "outside_hours" })]);
    expect(of(seen.dayOff, "teacher_unavailable")).toEqual([expect.objectContaining({ reason: "day_off" })]);
    for (const r of [seen.outside, seen.dayOff]) expect(r).toMatchObject({ blocked: false, needsOverride: false });
  });
});

describe("who may check and who may override", () => {
  it("owner, branch manager and sales of the branch check; HR, accountant and teacher are refused; so is another branch", async () => {
    const own = await rolledBack(owner(), (tx) => checkClashes(tx, owner(), draft([proposed("10:00", "11:00")])));
    expect(own.canOverride).toBe(true);
    const manager = await rolledBack(bm(), (tx) => checkClashes(tx, bm(), draft([proposed("10:00", "11:00")])));
    expect(manager.canOverride).toBe(true);
    const seller = await rolledBack(sales(), (tx) => checkClashes(tx, sales(), draft([proposed("10:00", "11:00")], { branchId: B2 })));
    expect(seller.canOverride).toBe(false);
    await rolledBack(sales(), async (tx) => {
      expect(await refusal(checkClashes(tx, sales(), draft([proposed("10:00", "11:00")], { branchId: B1 })))).toMatchObject({ permission: "classes.write", reason: "branch" });
    });
    for (const role of ["hr", "accountant", "teacher"] as const) {
      const c = ctx(role);
      await rolledBack(c, async (tx) => {
        await refusal(checkClashes(tx, c, draft([proposed("10:00", "11:00")], { branchId: c.branchIds[0] })));
      });
    }
  });

  it("the override roles are a tenant setting: a center that keeps it to owners refuses a branch manager's override", async () => {
    const c = bm();
    const seen = await rolledBack(owner(), async (tx) => {
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'schedule.clash_override_roles', '["owner"]'::jsonb)
        on conflict (tenant_id, key) do update set value = excluded.value`);
      await setRequestContext(tx, c);
      return checkClashes(tx, c, draft([proposed("10:00", "11:00")]));
    });
    expect(seen.canOverride).toBe(false);
  });
});

describe("tenant isolation", () => {
  it("another center's teachers, rooms and sessions are never seen, and a branch of another center is refused", async () => {
    const otherOwner = ctx("owner", B);
    const [bB1] = B.branches.map((b) => b.id);
    const seen = await rolledBack(owner(), async (tx) => {
      await addSession(tx, { classId: TN1A.id, branchId: B1, seq: 901, from: "10:00", to: "11:00", teacherId: T1.id, roomId: R101.id });
      // Center B's owner asks about center A's teacher and room at the same time: nothing.
      await setRequestContext(tx, otherOwner);
      return checkClashes(tx, otherOwner, { branchId: bB1, sessions: [proposed("10:00", "11:00", { teacherId: T1.id, roomId: R101.id })] });
    });
    expect(seen.clashes).toEqual([]);
    await rolledBack(otherOwner, async (tx) => {
      await refusal(checkClashes(tx, otherOwner, draft([proposed("10:00", "11:00")], { branchId: B1 })));
    });
  });
});

describe("saving a class", () => {
  // A new class: Mondays 18:00 from START, teacher 1, Phòng 101.
  const START = DAY;
  const monday = [{ weekday: 1, startTime: "18:00", endTime: "19:30" }];
  const input = (over: Record<string, unknown> = {}) => ({
    branchId: B1,
    courseId: starters.id,
    code: "XX-01",
    name: "Lớp Kiểm Thử Trùng Lịch (mẫu)",
    startDate: START,
    slots: monday,
    teacherId: T1.id,
    roomId: R101.id,
    maxStudents: 10,
    minStudents: null,
    ...over,
  });
  /** Teacher 1 teaches TN1-A on the first Monday at the new class's time, in another room. */
  const teacherFixture = (tx: Tx) => addSession(tx, { classId: TN1A.id, branchId: B1, seq: 901, from: "18:00", to: "19:30", teacherId: T1.id, roomId: R102.id, day: START });
  type ClassAudit = { action: string; branch_id: string | null; data: Record<string, unknown> };
  const audits = (tx: Tx, id: string) =>
    rows<ClassAudit>(tx, sql`select action, branch_id::text, data from audit_log where entity_type = 'class' and entity_id = ${id} order by id`);
  const count = async (tx: Tx, code: string) => (await rows<{ n: number }>(tx, sql`select count(*)::int as n from class where code = ${code}`))[0].n;

  it("a teacher clash needs an override: refused (409) without one; a branch manager saves with a reason and one class.clash_overridden entry follows class.created", async () => {
    const c = bm();
    const seen = await rolledBack(owner(), async (tx) => {
      await teacherFixture(tx);
      await setRequestContext(tx, c);
      const without = await createClass({ tx }, c, input());
      const writtenWithout = await count(tx, "XX-01");
      const withReason = await createClass({ tx }, c, input({ clashOverride: { reasonCode: "teacher_agreed" } }));
      return { without, writtenWithout, withReason, audits: withReason.ok ? await audits(tx, withReason.data.id) : [] };
    });
    expect(seen.without).toMatchObject({
      ok: false,
      error: { code: "classes.clashes", details: { canOverride: true, clashes: expect.arrayContaining([expect.objectContaining({ kind: "teacher", severity: "override", with: expect.objectContaining({ classCode: "TN1-A" }) })]) } },
    });
    expect(seen.writtenWithout).toBe(0);
    expect(seen.withReason).toMatchObject({ ok: true });
    const actions = seen.audits.map((a) => a.action);
    expect(actions.indexOf("class.clash_overridden")).toBe(actions.indexOf("class.created") + 1);
    expect(actions.filter((a) => a === "class.clash_overridden")).toHaveLength(1);
    const entry = seen.audits.find((a) => a.action === "class.clash_overridden")!;
    expect(entry.branch_id).toBe(B1);
    expect(entry.data).toEqual({
      reasonCode: "teacher_agreed",
      via: "class_created",
      kinds: ["teacher"],
      clashCount: 1,
      teacherIds: [T1.id],
      studentIds: [],
      firstStartsAt: iso(at("18:00", START)),
      lastStartsAt: iso(at("18:00", START)),
    });
    // Ids, codes and instants only: never a class name.
    expect(JSON.stringify(entry.data)).not.toContain("TN1-A");
  });

  it("the owner overrides too; with no clash an override is ignored (no entry) and warnings come back on the save", async () => {
    const c = owner();
    const seen = await rolledBack(c, async (tx) => {
      const clean = await createClass({ tx }, c, input({ clashOverride: { reasonCode: "other" } }));
      await teacherFixture(tx);
      const clashing = await createClass({ tx }, c, input({ code: "XX-02", startDate: addDays(START, 1), slots: [{ weekday: 2, startTime: "18:00", endTime: "19:30" }], roomId: R102.id, clashOverride: { reasonCode: "manager_decision" } }));
      return {
        clean,
        cleanAudits: clean.ok ? await audits(tx, clean.data.id) : [],
        clashing,
        // Teacher 1 is not busy on Tuesdays: no clash for that class, so no entry either.
        clashAudits: clashing.ok ? await audits(tx, clashing.data.id) : [],
      };
    });
    expect(seen.clean).toMatchObject({ ok: true, data: { clashWarnings: expect.any(Array) } });
    expect(seen.cleanAudits.map((a) => a.action)).not.toContain("class.clash_overridden");
    expect(seen.clashing).toMatchObject({ ok: true });
    expect(seen.clashAudits.map((a) => a.action)).not.toContain("class.clash_overridden");

    // The owner's override works on a real clash.
    const real = await rolledBack(c, async (tx) => {
      await teacherFixture(tx);
      const r = await createClass({ tx }, c, input({ clashOverride: { reasonCode: "manager_decision" } }));
      return { r, entries: r.ok ? (await audits(tx, r.data.id)).filter((a) => a.action === "class.clash_overridden") : [] };
    });
    expect(real.r).toMatchObject({ ok: true });
    expect(real.entries).toHaveLength(1);
    expect(real.entries[0].data).toMatchObject({ reasonCode: "manager_decision", via: "class_created" });
  });

  it("sales sees every clash but cannot override: 409 with canOverride false, and an override given is 403 classes.clash_override_not_allowed", async () => {
    const c = sales(); // branch 2
    const seen = await rolledBack(owner(), async (tx) => {
      // Teacher 1 is busy at branch 1 on the first Monday: for branch 2 that is "busy" at another branch.
      await teacherFixture(tx);
      await setRequestContext(tx, c);
      const b2 = { branchId: B2, roomId: R201.id, teacherId: T1.id };
      return {
        without: await createClass({ tx }, c, input({ ...b2 })),
        withReason: await createClass({ tx }, c, input({ ...b2, clashOverride: { reasonCode: "manager_decision" } })),
        written: await count(tx, "XX-01"),
      };
    });
    expect(seen.without).toMatchObject({
      ok: false,
      error: { code: "classes.clashes", details: { canOverride: false, clashes: expect.arrayContaining([expect.objectContaining({ kind: "teacher", otherBranch: true, with: { kind: "busy" } })]) } },
    });
    expect(seen.withReason).toEqual({ ok: false, error: { code: "classes.clash_override_not_allowed", fields: { clashOverride: "classes.clash_override_not_allowed" } } });
    expect(seen.written).toBe(0);
    expect(JSON.stringify(seen.without)).not.toContain("TN1-A");
  });

  it("a room clash blocks whatever the override, and nothing is written", async () => {
    const c = owner();
    const seen = await rolledBack(c, async (tx) => {
      await addSession(tx, { classId: GTB1.id, branchId: B1, seq: 901, from: "18:00", to: "19:30", teacherId: T2.id, roomId: R101.id, day: START });
      const r = await createClass({ tx }, c, input({ clashOverride: { reasonCode: "manager_decision" } }));
      return { r, written: await count(tx, "XX-01"), entries: (await rows<{ n: number }>(tx, sql`select count(*)::int as n from audit_log where action = 'class.clash_overridden'`))[0].n };
    });
    expect(seen.r).toMatchObject({ ok: false, error: { code: "classes.clashes", details: { clashes: expect.arrayContaining([expect.objectContaining({ kind: "room", severity: "block" })]) } } });
    expect(seen.written).toBe(0);
    expect(seen.entries).toBe(0);
  });

  it("editing: a name change checks nothing; a new teacher whose time clashes needs an override and is audited as class_updated", async () => {
    const c = bm();
    const future = sc.sessions.find((s) => s.classId === GTB1.id && s.status === "scheduled")!;
    const now = () => new Date(new Date(future.startsAt).getTime() - 24 * 3_600_000);
    const seen = await rolledBack(owner(), async (tx) => {
      // Teacher 1 teaches TN1-A at the same time as a future session of GT-B1 (in another room).
      await tx.execute(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id)
        values (${A.id}, ${B1}, ${TN1A.id}, 905, ${future.startsAt}::timestamptz, ${future.endsAt}::timestamptz, ${R101.id}, ${T1.id})`);
      await setRequestContext(tx, c);
      const [row] = await rows<{ version: number; code: string; name: string; start_date: string; max_students: number; min_students: number | null; status: string }>(
        tx,
        sql`select version, code, name, start_date::text, max_students, min_students, status from class where id = ${GTB1.id}`,
      );
      const slots = (
        await rows<{ weekday: number; s: string; e: string }>(tx, sql`select weekday, to_char(start_time, 'HH24:MI') as s, to_char(end_time, 'HH24:MI') as e from class_pattern where class_id = ${GTB1.id}`)
      ).map((p) => ({ weekday: p.weekday, startTime: p.s, endTime: p.e }));
      const base = { id: GTB1.id, version: row.version, code: row.code, name: row.name, startDate: row.start_date, slots, teacherId: T2.id, roomId: GTB1.roomId, maxStudents: row.max_students, minStudents: row.min_students, status: row.status };
      const rename = await updateClass({ tx, now }, c, { ...base, name: `${row.name} (đổi tên)` });
      const swap = { ...base, version: row.version + 1, name: `${row.name} (đổi tên)`, teacherId: T1.id };
      const refused = await updateClass({ tx, now }, c, swap);
      const saved = await updateClass({ tx, now }, c, { ...swap, clashOverride: { reasonCode: "temporary_arrangement" } });
      return { rename, refused, saved, audits: await audits(tx, GTB1.id) };
    });
    expect(seen.rename).toMatchObject({ ok: true, data: { clashWarnings: [] } });
    expect(seen.refused).toMatchObject({ ok: false, error: { code: "classes.clashes", details: { clashes: expect.arrayContaining([expect.objectContaining({ kind: "teacher", severity: "override" })]) } } });
    expect(seen.saved).toMatchObject({ ok: true });
    const entries = seen.audits.filter((a) => a.action === "class.clash_overridden");
    expect(entries).toHaveLength(1);
    expect(entries[0].data).toMatchObject({ reasonCode: "temporary_arrangement", via: "class_updated", kinds: ["teacher"], clashCount: 1, teacherIds: [T1.id] });
  });
});

describe("preview (read only)", () => {
  const monday = [{ weekday: 1, startTime: "18:00", endTime: "19:30" }];
  const fields = (over: Record<string, unknown> = {}) => ({ branchId: B1, courseId: starters.id, startDate: DAY, slots: monday, teacherId: T1.id, roomId: R101.id, maxStudents: 10, ...over });
  const total = async (tx: Tx) =>
    (await rows<{ n: number }>(tx, sql`select ((select count(*) from class) + (select count(*) from class_session) + (select count(*) from audit_log))::int as n`))[0].n;

  it("shows the clashes the save would find, writes nothing, and plans the same sessions as the save", async () => {
    const c = bm();
    const seen = await rolledBack(owner(), async (tx) => {
      await addSession(tx, { classId: TN1A.id, branchId: B1, seq: 901, from: "18:00", to: "19:30", teacherId: T1.id, roomId: R102.id, day: DAY });
      await setRequestContext(tx, c);
      const before = await total(tx);
      const preview = await previewClassClashes(tx, c, fields());
      const after = await total(tx);
      const saved = await createClass({ tx }, c, { ...fields(), code: "PV-01", name: "Lớp Xem Trước (mẫu)", minStudents: null, clashOverride: { reasonCode: "other" } });
      const made = saved.ok ? (await rows<{ n: number }>(tx, sql`select count(*)::int as n from class_session where class_id = ${saved.data.id}`))[0].n : -1;
      const plannedEnd = saved.ok ? (await rows<{ d: string }>(tx, sql`select planned_end_date::text as d from class where id = ${saved.data.id}`))[0].d : "";
      return { before, after, preview, made, plannedEnd };
    });
    expect(seen.after).toBe(seen.before);
    expect(seen.preview).toMatchObject({ ok: true, data: { blocked: false, needsOverride: true, canOverride: true, sessionCount: starters.sessionCount, timeZone: TZ } });
    if (!seen.preview.ok) throw new Error("preview failed");
    expect(seen.preview.data.clashes.map((x) => x.kind)).toContain("teacher");
    expect(seen.preview.data.sessionCount).toBe(seen.made);
    expect(seen.preview.data.plannedEndDate).toBe(seen.plannedEnd);
  });

  it("is for planners only and validates like the save: HR, accountant and teacher are refused; a bad slot or another center's room is an error", async () => {
    for (const role of ["hr", "accountant", "teacher"] as const) {
      const c = ctx(role);
      await rolledBack(c, async (tx) => {
        await refusal(previewClassClashes(tx, c, fields({ branchId: c.branchIds[0] })));
      });
    }
    const c = bm();
    const seen = await rolledBack(c, async (tx) => ({
      backwards: await previewClassClashes(tx, c, fields({ slots: [{ weekday: 1, startTime: "19:30", endTime: "18:00" }] })),
      otherCenterRoom: await previewClassClashes(tx, c, fields({ roomId: B.records.schedule.rooms[0].id })),
      invalid: await previewClassClashes(tx, c, { branchId: "x" }),
      otherBranch: await refusal(previewClassClashes(tx, c, fields({ branchId: B2 }))),
    }));
    expect(seen.backwards).toMatchObject({ ok: false, error: { code: "classes.slot_end_before_start" } });
    expect(seen.otherCenterRoom).toEqual({ ok: false, error: { code: "not_found" } });
    expect(seen.invalid).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(seen.otherBranch).toMatchObject({ permission: "classes.write", reason: "branch" });
  });

  it("an edit preview: a new teacher is checked on the future sessions it would take; the same teacher has nothing to check", async () => {
    const c = bm();
    const future = sc.sessions.find((s) => s.classId === GTB1.id && s.status === "scheduled")!;
    const seen = await rolledBack(owner(), async (tx) => {
      await tx.execute(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id)
        values (${A.id}, ${B1}, ${TN1A.id}, 905, ${future.startsAt}::timestamptz, ${future.endsAt}::timestamptz, ${R101.id}, ${T1.id})`);
      await setRequestContext(tx, c);
      const slots = (
        await rows<{ weekday: number; s: string; e: string }>(tx, sql`select weekday, to_char(start_time, 'HH24:MI') as s, to_char(end_time, 'HH24:MI') as e from class_pattern where class_id = ${GTB1.id}`)
      ).map((p) => ({ weekday: p.weekday, startTime: p.s, endTime: p.e }));
      const [row] = await rows<{ start_date: string; max_students: number }>(tx, sql`select start_date::text, max_students from class where id = ${GTB1.id}`);
      const edit = { id: GTB1.id, startDate: row.start_date, slots, teacherId: T1.id, roomId: GTB1.roomId, maxStudents: row.max_students };
      const now = new Date(new Date(future.startsAt).getTime() - 24 * 3_600_000);
      return { swap: await previewClassClashes(tx, c, edit, now), same: await previewClassClashes(tx, c, { ...edit, teacherId: T2.id }, now) };
    });
    if (!seen.swap.ok) throw new Error(JSON.stringify(seen.swap));
    expect(seen.swap.data.clashes.filter((x) => x.kind === "teacher")).toEqual([expect.objectContaining({ severity: "override", with: expect.objectContaining({ classCode: "TN1-A" }) })]);
    expect(seen.same).toMatchObject({ ok: true, data: { clashes: [], sessionCount: 0 } });
  });
});

describe("speed (AC5)", () => {
  it("30 sessions of a class with a roster, teacher and room are checked in well under a second", async () => {
    const c = bm();
    const sessions: ProposedSession[] = Array.from({ length: 30 }, (_, i) => {
      const day = addDays(DAY, i * 7);
      return { key: String(i + 1), startsAt: at("18:00", day), endsAt: at("19:30", day), teacherId: T1.id, roomId: R101.id };
    });
    const timings = await rolledBack(c, async (tx) => {
      const run = async () => {
        const t0 = performance.now();
        const r = await checkClashes(tx, c, { branchId: B1, classId: TN1A.id, maxStudents: 12, sessions });
        return { ms: performance.now() - t0, r };
      };
      await run(); // warm up the plans
      return [await run(), await run(), await run()];
    });
    const best = Math.min(...timings.map((t) => t.ms));
    // Typically tens of milliseconds; a second is the acceptance budget, and the margin is wide for a slow CI machine.
    expect(best).toBeLessThan(1000);
    expect(timings[0].r.clashes.filter((x) => x.severity !== "warning")).toEqual([]);
  });
});

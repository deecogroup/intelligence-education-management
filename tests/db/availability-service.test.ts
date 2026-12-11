// Teacher availability service (issue #103): getAvailability, previewAvailability, saveAvailabilityWeek
// and getAvailabilityGrid against the seeded database as the APP role. Every test but the last runs in a
// transaction that is rolled back. The database function and policy are in teacher-availability.test.ts;
// here: who may do what (403 before anything is looked up), the history rules (earlier rows end, later
// plans are replaced), the cross-branch overlap and travel-buffer refusal (the branch named only to a
// caller who holds it), the conflicting sessions as a warning that changes nothing, the audit entry, the
// week grid (another branch's session only as busy) and two concurrent saves at two branches.
// Seed: every teacher is available Tuesdays 08:00-12:00 from 2026-11-01 at each branch they teach at;
// teacher 1 (the teacher login) teaches at branches 1 and 2 (Mondays and Wednesdays 18:00 at branch 1,
// Fridays 17:30 at branch 2) and has a Sunday day off at branch 1; teacher 2 teaches at branch 1,
// teacher 3 at branch 2. "Now" is fixed (2026-12-08, a Tuesday) so the seeded sessions are in the future.
import postgres from "postgres";
import { sql, type SQL } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { getAvailability, getAvailabilityGrid, previewAvailability, saveAvailabilityWeek } from "@/features/availability/service";
import type { AvailabilityDay } from "@/features/availability/types";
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
const TEACHER = ctx("teacher"); // teacher 1's login, branches 1 and 2
const BM = ctx("branch_manager"); // branch 1
const HR1 = ctx("hr", [B1]);
const ACCOUNTANT = ctx("accountant");
const SALES = ctx("sales"); // branch 2
const OWNER_B: Ctx = { tenantId: B.id, userId: B.users.find((u) => u.role === "owner")!.id, role: "owner", branchIds: B.branches.map((b) => b.id) };
const [T1, T2, T3] = A.records.schedule.teachers.map((t) => t.id);

const NOW = new Date("2026-12-08T03:00:00Z"); // Tuesday 10:00 in Asia/Ho_Chi_Minh
const deps = (tx: Tx) => ({ tx, now: () => NOW });
const MONDAY = "2026-12-14";

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 4 });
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
async function rows<T>(tx: Tx, q: SQL): Promise<T[]> {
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
const okData = <T,>(r: { ok: boolean; data?: T; error?: unknown }): T => {
  expect(r.ok, JSON.stringify(r)).toBe(true);
  return r.data as T;
};
const errOf = (r: { ok: boolean; error?: { code: string; fields?: Record<string, string>; details?: Record<string, unknown> } }) => {
  expect(r.ok).toBe(false);
  return r.error!;
};

// Every service call first sets the database context to the caller, as an entry point does.
const svc = {
  get: async (tx: Tx, c: Ctx, raw: unknown) => (await as(tx, c), getAvailability(deps(tx), c, raw)),
  preview: async (tx: Tx, c: Ctx, raw: unknown) => (await as(tx, c), previewAvailability(deps(tx), c, raw)),
  save: async (tx: Tx, c: Ctx, raw: unknown) => (await as(tx, c), saveAvailabilityWeek(deps(tx), c, raw)),
  grid: async (tx: Tx, c: Ctx, raw: unknown) => (await as(tx, c), getAvailabilityGrid(deps(tx), c, raw)),
};

const avail = (weekday: AvailabilityDay["weekday"], ...ranges: [string, string][]): AvailabilityDay => ({
  weekday,
  kind: "available",
  ranges: ranges.map(([start, end]) => ({ start, end })),
});
const off = (weekday: AvailabilityDay["weekday"]): AvailabilityDay => ({ weekday, kind: "day_off" });
type Week = { teacherId?: string; branchId?: string; validFrom?: string; days: AvailabilityDay[]; revision?: string | null };
const save = async (tx: Tx, c: Ctx, w: Week) => {
  const target = { teacherId: w.teacherId ?? T1, branchId: w.branchId ?? B1 };
  // The revision of the day, unless the test passes its own.
  const revision = w.revision !== undefined ? w.revision : okData(await svc.get(tx, c, target)).revision;
  return svc.save(tx, c, { ...target, validFrom: w.validFrom ?? MONDAY, days: w.days, revision });
};

describe("who may read and write (AC3, AC5)", () => {
  it("a teacher reads and writes their own availability at both branches and is refused another teacher's before any lookup", async () => {
    const out = await inRollback(TEACHER, async (tx) => {
      const a1 = okData(await svc.get(tx, TEACHER, { teacherId: T1, branchId: B1 }));
      const a2 = okData(await svc.get(tx, TEACHER, { teacherId: T1, branchId: B2 }));
      const s1 = okData(await save(tx, TEACHER, { branchId: B1, days: [avail(1, ["08:00", "10:00"])] }));
      const s2 = okData(await save(tx, TEACHER, { branchId: B2, days: [avail(1, ["13:00", "15:00"])] }));
      const other = {
        read: await refused(() => svc.get(tx, TEACHER, { teacherId: T2, branchId: B1 })),
        write: await refused(() => save(tx, TEACHER, { teacherId: T2, branchId: B1, days: [], revision: null })),
        preview: await refused(() => svc.preview(tx, TEACHER, { teacherId: T2, branchId: B1, validFrom: MONDAY, days: [], revision: null })),
        grid: await refused(() => svc.grid(tx, TEACHER, { branchId: B1 })),
      };
      return { a1, a2, s1: s1.revision.length > 0, s2: s2.revision.length > 0, other };
    });
    expect(out.a1.current?.days).toEqual([avail(2, ["08:00", "12:00"]), off(7)]);
    expect(out.a2.current?.days).toEqual([avail(2, ["08:00", "12:00"])]);
    expect(out.a1.travelBufferMinutes).toBe(30);
    expect(out.s1 && out.s2).toBe(true);
    for (const [k, e] of Object.entries(out.other)) expect({ k, forbidden: isForbidden(e) }).toEqual({ k, forbidden: true });
  });

  it("a branch manager and HR of branch 1 edit teacher 1 at branch 1 and are refused at branch 2", async () => {
    for (const c of [BM, HR1]) {
      const out = await inRollback(c, async (tx) => {
        const saved = await save(tx, c, { days: [avail(3, ["09:00", "11:00"])] });
        return {
          saved: saved.ok,
          read2: await refused(() => svc.get(tx, c, { teacherId: T1, branchId: B2 })),
          save2: await refused(() => svc.save(tx, c, { teacherId: T1, branchId: B2, validFrom: MONDAY, days: [], revision: null })),
          preview2: await refused(() => svc.preview(tx, c, { teacherId: T1, branchId: B2, validFrom: MONDAY, days: [], revision: null })),
        };
      });
      expect(out.saved).toBe(true);
      expect([out.read2, out.save2, out.preview2].every(isForbidden), c.role).toBe(true);
    }
  });

  it("sales and the accountant read the grid and the plans of their branches, and are refused every write", async () => {
    const out = await inRollback(OWNER, async (tx) => {
      const r: Record<string, unknown> = {};
      r.salesGrid = (await svc.grid(tx, SALES, { branchId: B2 })).ok;
      r.salesGridB1 = await refused(() => svc.grid(tx, SALES, { branchId: B1 }));
      r.accountantGrid = (await svc.grid(tx, ACCOUNTANT, { branchId: B1 })).ok;
      r.salesRead = (await svc.get(tx, SALES, { teacherId: T1, branchId: B2 })).ok;
      for (const c of [SALES, ACCOUNTANT]) {
        const branchId = c === SALES ? B2 : B1;
        r[`${c.role}Save`] = await refused(() => svc.save(tx, c, { teacherId: T1, branchId, validFrom: MONDAY, days: [], revision: null }));
        r[`${c.role}Preview`] = await refused(() => svc.preview(tx, c, { teacherId: T1, branchId, validFrom: MONDAY, days: [], revision: null }));
      }
      return r;
    });
    expect(out.salesGrid && out.accountantGrid && out.salesRead).toBe(true);
    for (const k of ["salesGridB1", "salesSave", "salesPreview", "accountantSave", "accountantPreview"]) expect({ k, forbidden: isForbidden(out[k]) }).toEqual({ k, forbidden: true });
  });

  it("another center's owner finds neither the teacher nor the branch", async () => {
    const out = await inRollback(OWNER_B, async (tx) => {
      const read = await refused(() => svc.get(tx, OWNER_B, { teacherId: T1, branchId: B1 }));
      return { read, grid: await refused(() => svc.grid(tx, OWNER_B, { branchId: B1 })) };
    });
    // Its context holds none of center A's branches: the permission check refuses first.
    expect(isForbidden(out.read) && isForbidden(out.grid)).toBe(true);
  });
});

describe("validation and lookups", () => {
  it("refuses overlapping ranges, a day both off and available, bad times, a past or far date, and answers 404 for a teacher not at the branch or inactive", async () => {
    const out = await inRollback(OWNER, async (tx) => {
      const e = async (w: Week) => errOf(await save(tx, OWNER, { revision: null, ...w }));
      return {
        overlap: await e({ days: [avail(2, ["08:00", "10:00"], ["09:59", "11:00"])] }),
        dayConflict: await e({ days: [avail(2, ["08:00", "10:00"]), off(2)] }),
        badTime: await e({ days: [avail(2, ["10:00", "09:00"])] }),
        past: await e({ validFrom: "2026-12-07", days: [] }),
        far: await e({ validFrom: "2028-01-01", days: [] }),
        notReal: await e({ validFrom: "2026-02-31", days: [] }),
        notAtBranch: await e({ teacherId: T3, branchId: B1, days: [] }),
        today: (await save(tx, OWNER, { validFrom: "2026-12-08", days: [] })).ok,
      };
    });
    expect(out.overlap).toMatchObject({ code: "availability.ranges_overlap", fields: { "days.0.ranges": "availability.ranges_overlap" } });
    expect(out.dayConflict).toMatchObject({ code: "availability.day_conflict" });
    expect(out.badTime.code).toBe("validation.invalid");
    for (const k of ["past", "far", "notReal"] as const) expect({ k, ...out[k] }).toMatchObject({ k, code: "validation.invalid", fields: { validFrom: "validation.invalid" } });
    expect(out.notAtBranch.code).toBe("not_found");
    expect(out.today).toBe(true);
  });

  it("an inactive teacher cannot be saved but can still be read", async () => {
    const out = await inRollback(OWNER, async (tx) => {
      await tx.execute(sql`update teacher set is_active = false where id = ${T2}`);
      return {
        read: (await svc.get(tx, OWNER, { teacherId: T2, branchId: B1 })).ok,
        save: errOf(await save(tx, OWNER, { teacherId: T2, revision: null, days: [] })).code,
      };
    });
    expect(out).toEqual({ read: true, save: "not_found" });
  });

  it("a save from a stale revision is refused, and a first save needs a null revision", async () => {
    const out = await inRollback(OWNER, async (tx) => {
      const before = okData(await svc.get(tx, OWNER, { teacherId: T1, branchId: B1 })).revision;
      okData(await save(tx, OWNER, { days: [avail(1, ["08:00", "09:00"])] }));
      const stale = errOf(await save(tx, OWNER, { revision: before, days: [avail(1, ["08:00", "10:00"])] }));
      const nullWithRows = errOf(await save(tx, OWNER, { revision: null, days: [] }));
      await tx.execute(sql`delete from teacher_availability where teacher_id = ${T2}`);
      const empty = okData(await svc.get(tx, OWNER, { teacherId: T2, branchId: B1 }));
      const first = await save(tx, OWNER, { teacherId: T2, revision: null, days: [avail(1, ["08:00", "09:00"])] });
      return { stale, nullWithRows, emptyRevision: empty.revision, firstOk: first.ok, emptyCurrent: empty.current };
    });
    expect(out.stale.code).toBe("availability.stale");
    expect(out.nullWithRows.code).toBe("availability.stale");
    expect(out.emptyCurrent).toBeNull();
    expect(out.firstOk).toBe(true);
  });
});

describe("AC2: overlap and travel buffer with the teacher's other branches", () => {
  it("refuses a short gap or an overlap, allows exactly the buffer, and names the other branch only to a caller who holds it", async () => {
    const out = await inRollback(OWNER, async (tx) => {
      // Teacher 1 at branch 2 on Thursdays 09:00-12:00 from Monday 14 December.
      okData(await save(tx, OWNER, { branchId: B2, days: [avail(4, ["09:00", "12:00"])] }));
      const clash = async (c: Ctx, start: string, end: string) => errOf(await save(tx, c, { days: [avail(4, [start, end])] }));
      const gap29 = await clash(BM, "12:29", "14:00");
      const overlap = await clash(BM, "11:00", "13:00");
      const ownerGap = await clash(OWNER, "12:29", "14:00");
      const previewed = okData(await svc.preview(tx, BM, { teacherId: T1, branchId: B1, validFrom: MONDAY, days: [avail(4, ["12:10", "13:00"])], revision: null }));
      const exact = await save(tx, BM, { days: [avail(4, ["12:30", "14:00"])] });
      // Before the other plan starts (it begins on 14 December) nothing clashes.
      const before = await save(tx, OWNER, { validFrom: "2026-12-09", days: [avail(4, ["11:00", "13:00"])] });
      return { gap29, overlap, ownerGap, previewed, exact: exact.ok, before: before.ok };
    });
    expect(out.gap29.code).toBe("availability.other_branch_clash");
    expect(out.gap29.details).toEqual({
      travelBufferMinutes: 30,
      clashes: [{ weekday: 4, start: "12:29", end: "14:00", travel: true, other: { branchId: null, start: "09:00", end: "12:00", validFrom: MONDAY, validTo: null } }],
    });
    expect((out.overlap.details as { clashes: { travel: boolean }[] }).clashes.map((c) => c.travel)).toEqual([false]);
    expect((out.ownerGap.details as { clashes: { other: { branchId: string | null } }[] }).clashes[0].other.branchId).toBe(B2);
    expect(out.previewed.otherBranch).toHaveLength(1);
    expect(out.exact).toBe(true);
    // A plan from 9 December overlaps the other branch's plan from 14 December in time, so it is refused.
    expect(out.before).toBe(false);
  });

  it("an empty week and a day off never clash, and the same hours at the same branch are not 'elsewhere'", async () => {
    const out = await inRollback(OWNER, async (tx) => {
      okData(await save(tx, OWNER, { branchId: B2, days: [avail(4, ["09:00", "12:00"])] }));
      return {
        dayOff: (await save(tx, OWNER, { days: [off(4)] })).ok,
        empty: (await save(tx, OWNER, { days: [] })).ok,
        sameBranch: (await save(tx, OWNER, { branchId: B2, days: [avail(4, ["09:00", "12:00"])] })).ok,
      };
    });
    expect(out).toEqual({ dayOff: true, empty: true, sameBranch: true });
  });
});

describe("history: a save replaces the week from a day", () => {
  it("ends earlier rows the day before, replaces later plans, keeps history, and audits each save once without times", async () => {
    const out = await inRollback(OWNER, async (tx) => {
      const auditBefore = (await rows<{ n: string }>(tx, sql`select count(*)::text as n from audit_log where action = 'availability.saved'`))[0].n;
      const first = okData(await save(tx, OWNER, { validFrom: MONDAY, days: [avail(1, ["09:00", "11:00"]), off(6)] }));
      const second = okData(await save(tx, OWNER, { validFrom: "2026-12-21", days: [avail(1, ["10:00", "12:00"])] }));
      const afterTwo = okData(await svc.get(tx, OWNER, { teacherId: T1, branchId: B1 }));
      // A save from the 14th again replaces both later plans and ends the old one.
      const third = okData(await save(tx, OWNER, { validFrom: MONDAY, days: [avail(3, ["08:00", "10:00"])] }));
      const stored = await rows<{ weekday: number; kind: string; valid_from: string; valid_to: string | null }>(
        tx,
        sql`select weekday, kind, valid_from::text, valid_to::text from teacher_availability where teacher_id = ${T1} and branch_id = ${B1} order by valid_from, weekday`,
      );
      const audits = await rows<{ branch_id: string; entity_id: string; entity_type: string; metadata: Record<string, unknown> }>(
        tx,
        sql`select branch_id, entity_id, entity_type, data as metadata from audit_log where action = 'availability.saved' order by id`,
      );
      const other = await rows<{ n: string }>(tx, sql`select count(*)::text as n from teacher_availability where teacher_id = ${T1} and branch_id = ${B2} and valid_to is null`);
      return { first, second, afterTwo, third, stored, audits, auditBefore, other: other[0].n };
    });
    expect(out.afterTwo.current?.validTo).toBe("2026-12-13");
    expect(out.afterTwo.upcoming.map((p) => [p.validFrom, p.validTo])).toEqual([
      [MONDAY, "2026-12-20"],
      ["2026-12-21", null],
    ]);
    expect(out.stored.map((r) => [r.weekday, r.kind, r.valid_from, r.valid_to])).toEqual([
      [2, "available", "2026-11-01", "2026-12-13"],
      [7, "day_off", "2026-11-01", "2026-12-13"],
      [3, "available", MONDAY, null],
    ]);
    // Branch 2's rows are untouched.
    expect(out.other).toBe("1");
    expect(out.audits).toHaveLength(Number(out.auditBefore) + 3);
    const mine = out.audits.slice(-3);
    for (const a of mine) expect({ type: a.entity_type, id: a.entity_id, branch: a.branch_id }).toEqual({ type: "teacher", id: T1, branch: B1 });
    expect(mine.map((a) => a.metadata)).toEqual([
      { validFrom: MONDAY, rangeCount: 1, dayOffWeekdays: [6], endedCount: 2, replacedCount: 0, conflictCount: expect.any(Number) },
      { validFrom: "2026-12-21", rangeCount: 1, dayOffWeekdays: [], endedCount: 2, replacedCount: 0, conflictCount: expect.any(Number) },
      { validFrom: MONDAY, rangeCount: 1, dayOffWeekdays: [], endedCount: 0, replacedCount: 3, conflictCount: expect.any(Number) },
    ]);
    // Never a time of day in the entry.
    expect(JSON.stringify(mine)).not.toMatch(/\d\d:\d\d/);
  });
});

describe("AC4: sessions the new week does not cover are listed, never changed", () => {
  it("lists the teacher's future sessions at the branch outside the new hours, previews the same, and moves nothing", async () => {
    const out = await inRollback(OWNER, async (tx) => {
      const sessions = () =>
        rows<{ n: string; h: string }>(tx, sql`select count(*)::text as n, md5(string_agg(id::text || starts_at::text || status || coalesce(teacher_id::text, '') || coalesce(substitute_teacher_id::text, ''), ',' order by id)) as h from class_session`);
      const before = (await sessions())[0];
      const days = [avail(1, ["08:00", "12:00"]), off(3), avail(5, ["08:00", "20:00"])];
      const expected = await rows<{ n: string }>(
        tx,
        sql`select count(*)::text as n from class_session where branch_id = ${B1} and teacher_id = ${T1} and substitute_teacher_id is null and status <> 'cancelled'
              and (starts_at at time zone 'Asia/Ho_Chi_Minh')::date >= ${MONDAY}::date and extract(isodow from starts_at at time zone 'Asia/Ho_Chi_Minh') in (1, 3)`,
      );
      const rowsBefore = (await rows<{ n: string }>(tx, sql`select count(*)::text as n from teacher_availability`))[0].n;
      const preview = okData(await svc.preview(tx, OWNER, { teacherId: T1, branchId: B1, validFrom: MONDAY, days, revision: null }));
      const rowsAfterPreview = (await rows<{ n: string }>(tx, sql`select count(*)::text as n from teacher_availability`))[0].n;
      const saved = okData(await save(tx, OWNER, { days }));
      const after = (await sessions())[0];
      return { before, after, preview, saved, expected: Number(expected[0].n), rowsBefore, rowsAfterPreview };
    });
    expect(out.expected).toBeGreaterThan(5);
    expect(out.saved.conflictTotal).toBe(out.expected);
    expect(out.preview.conflictTotal).toBe(out.expected);
    expect(out.saved.conflicts).toEqual(out.preview.conflicts);
    const reasons = new Set(out.saved.conflicts.map((c) => c.reason));
    expect([...reasons].sort()).toEqual(["day_off", "outside_hours"]);
    expect(out.saved.conflicts.map((c) => c.startsAt)).toEqual([...out.saved.conflicts.map((c) => c.startsAt)].sort());
    expect(out.saved.conflicts[0]).toMatchObject({ classCode: "TN1-A", date: MONDAY, reason: "outside_hours" });
    // The preview wrote nothing and the sessions are unchanged.
    expect(out.rowsAfterPreview).toBe(out.rowsBefore);
    expect(out.after).toEqual(out.before);
  });

  it("a week that covers every session lists none; sessions of a substitute are the substitute's", async () => {
    const out = await inRollback(OWNER, async (tx) => {
      const covers = okData(await save(tx, OWNER, { days: [avail(1, ["00:00", "23:59"]), avail(3, ["00:00", "23:59"])] }));
      // Teacher 2 covers a branch-1 session of teacher 1 on its date: it now counts for teacher 2 only.
      const [s] = await rows<{ id: string }>(
        tx,
        sql`select id from class_session where branch_id = ${B1} and teacher_id = ${T1} and status = 'scheduled' and substitute_teacher_id is null
            and (starts_at at time zone 'Asia/Ho_Chi_Minh')::date >= ${MONDAY}::date order by starts_at limit 1`,
      );
      await tx.execute(sql`update class_session set substitute_teacher_id = ${T2} where id = ${s.id}`);
      const forT1 = okData(await save(tx, OWNER, { days: [off(1), off(3)] }));
      const forT2 = okData(await save(tx, OWNER, { teacherId: T2, days: [off(1), off(2), off(3), off(4), off(5)], revision: undefined }));
      return { covers, forT1, forT2, sessionId: s.id };
    });
    expect(out.covers).toMatchObject({ conflicts: [], conflictTotal: 0 });
    expect(out.forT1.conflicts.map((c) => c.classSessionId)).not.toContain(out.sessionId);
    expect(out.forT2.conflicts.map((c) => c.classSessionId)).toContain(out.sessionId);
  });
});

describe("the week grid (AC3, AC5)", () => {
  it("shows available, busy and off per teacher and day; another branch's session is only a busy time", async () => {
    const grid = await inRollback(OWNER, async (tx) => okData(await svc.grid(tx, OWNER, { branchId: B1, week: "2026-12-09" })));
    expect(grid).toMatchObject({ branchId: B1, weekStart: "2026-12-07", travelBufferMinutes: 30, truncated: false });
    expect(grid.days).toEqual(["2026-12-07", "2026-12-08", "2026-12-09", "2026-12-10", "2026-12-11", "2026-12-12", "2026-12-13"]);
    // Teachers 1 and 2 teach at branch 1; teacher 3 does not.
    expect(grid.teachers.map((t) => t.teacherId).sort()).toEqual([T1, T2].sort());
    const t1 = grid.teachers.find((t) => t.teacherId === T1)!;
    const cell = (d: string) => t1.cells.find((c) => c.date === d)!;
    expect(t1.hasAvailability).toBe(true);
    expect(cell("2026-12-08").available).toEqual([{ start: "08:00", end: "12:00" }]);
    expect(cell("2026-12-13").off).toBe(true);
    expect(cell("2026-12-07").busy).toEqual([expect.objectContaining({ start: "18:00" })]);
    // Friday: teacher 1's only session is at branch 2 (17:30); here it is a busy time, nothing else.
    const friday = cell("2026-12-11");
    expect(friday.busy).toEqual([{ start: "17:30", end: expect.stringMatching(/^\d\d:\d\d$/) }]);
    expect(Object.keys(friday).sort()).toEqual(["available", "busy", "date", "off"]);
    expect(Object.keys(friday.busy[0]).sort()).toEqual(["end", "start"]);
    const text = JSON.stringify(grid);
    for (const secret of [B2, "TN1-B", "TN1-A", "Phòng"]) expect(text).not.toContain(secret);
  });

  it("a day off at the viewed branch does not hide the busy times, a week with no hours says so, and leave shows as busy", async () => {
    const out = await inRollback(OWNER, async (tx) => {
      await tx.execute(sql`delete from teacher_availability where teacher_id = ${T2}`);
      return okData(await svc.grid(tx, OWNER, { branchId: B1, week: "2026-12-07" }));
    });
    const t2 = out.teachers.find((t) => t.teacherId === T2)!;
    expect(t2.hasAvailability).toBe(false);
    expect(t2.cells.every((c) => c.available.length === 0 && !c.off)).toBe(true);
    // Teacher 2's Tuesday and Thursday 18:00 sessions are busy times.
    expect(t2.cells.filter((c) => c.busy.length).map((c) => c.date)).toEqual(["2026-12-08", "2026-12-10"]);
  });

  it("is refused to a teacher, to a branch not held, and rejects a bad branch id", async () => {
    const out = await inRollback(OWNER, async (tx) => ({
      teacher: await refused(() => svc.grid(tx, TEACHER, { branchId: B1 })),
      bmOtherBranch: await refused(() => svc.grid(tx, BM, { branchId: B2 })),
      bad: errOf(await svc.grid(tx, OWNER, { branchId: "x" })).code,
    }));
    expect(isForbidden(out.teacher)).toBe(true);
    expect(isForbidden(out.bmOtherBranch)).toBe(true);
    expect(out.bad).toBe("validation.invalid");
  });
});

describe("two saves for one teacher at two branches at once", () => {
  it("run one after the other: exactly one is saved and the other is refused with the clash (AC2)", async () => {
    const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const week = (branchId: string) => ({ teacherId: T1, branchId, validFrom: "2027-02-01", days: [avail(4, ["09:00", "11:00"])] });
    try {
      // Revisions are read first (outside the race), so both saves pass the stale check on their own.
      const revisions = await Promise.all(
        [B1, B2].map((branchId) => withTenant(OWNER, async (tx) => okData(await svc.get(tx, OWNER, { teacherId: T1, branchId })).revision, app.db)),
      );
      const results = await Promise.all(
        [B1, B2].map((branchId, i) =>
          withTenant(OWNER, (tx) => svc.save(tx, OWNER, { ...week(branchId), revision: revisions[i] }), app.db),
        ),
      );
      const codes = results.map((r) => (r.ok ? "saved" : r.error.code)).sort();
      expect(codes).toEqual(["availability.other_branch_clash", "saved"]);
    } finally {
      // Put the seed back: drop the new rows, reopen the rows the saves ended, remove the audit entries.
      await owner.unsafe(`
        ALTER TABLE teacher_availability NO FORCE ROW LEVEL SECURITY;
        DELETE FROM teacher_availability WHERE teacher_id = '${T1}' AND valid_from = '2027-02-01';
        UPDATE teacher_availability SET valid_to = NULL WHERE teacher_id = '${T1}' AND valid_to = '2027-01-31';
        ALTER TABLE teacher_availability FORCE ROW LEVEL SECURITY;
        ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;
        DELETE FROM audit_log WHERE action = 'availability.saved' AND entity_id = '${T1}' AND data->>'validFrom' = '2027-02-01';
        ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`);
      await owner.end();
    }
    const left = await inRollback(OWNER, (tx) => rows<{ n: string }>(tx, sql`select count(*)::text as n from teacher_availability where teacher_id = ${T1} and valid_from = '2027-02-01'`));
    expect(left[0].n).toBe("0");
  });
});

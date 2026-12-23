// The closure a cancelled session was cancelled for (issue #369 item 3, migration 0164; defaults
// rows 254, 411): schedule_change.holiday_id, its CHECK and guard, the rollback with the backfill
// from the audit log, and the service: a hand cancel (#101) with reason `center_closed` is linked to
// the closure that covers its day, and the restore offer (#102) lists linked cancels only. Runs as
// the APP role in rolled-back transactions; the rollback as the owner role.
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { createClass } from "@/features/classes/service";
import { cancelSession } from "@/features/classes/session-changes";
import { confirmClosureReplan, confirmClosureRestore, previewClosureReplan, previewClosureRestore } from "@/features/holidays/replan";
import type { ClosureReplanPreview, ClosureRestorePreview, ClosureRestoreResult } from "@/features/holidays/replan-types";
import { createHoliday, deleteHoliday } from "@/features/holidays/service";
import type { StaffContext } from "@/lib/auth/session";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0163, ROLLBACK_0163, UP_0163, DOWN_0163 } from "./rollback-0163";
import { DOWN_0164, REAPPLY_0164, ROLLBACK_0164, UP_0164 } from "./rollback-0164";
import { REAPPLY_0166, ROLLBACK_0166 } from "./rollback-0166";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const { rooms, teachers } = A.records.schedule;
const [starters] = A.records.courses;
const roomB1 = rooms.find((r) => r.branchId === B1 && r.capacity === 12)!;

const NOW = new Date("2030-02-01T00:00:00Z");
const deps = (tx: Tx) => ({ tx, now: () => NOW });

function ctx(role: StaffRole, tenant = A): StaffContext {
  const u = tenant.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: tenant.id, userId: u.id, role, branchIds: role === "owner" ? tenant.branches.map((b) => b.id) : u.branchIds };
}
const owner = ctx("owner");
const bm = ctx("branch_manager"); // branch 1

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
const rowsOf = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
type Answer = { ok: true; data: unknown } | { ok: false; error: { code: string } };
const okData = <T>(r: Answer): T => {
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.data as T;
};
/** The constraint a statement is refused by (its own savepoint). */
async function refusedBy(tx: Tx, q: ReturnType<typeof sql>): Promise<string> {
  try {
    await tx.transaction((sp) => sp.execute(q));
  } catch (e) {
    const cause = (e as { cause?: { constraint_name?: string; code?: string } }).cause;
    return cause?.constraint_name ?? cause?.code ?? (e as Error).message;
  }
  return "accepted";
}

type S = { id: string; class_id: string; status: string; starts_at: string; ends_at: string; version: number };
const sessionsOf = (tx: Tx, classId: string) =>
  rowsOf<S>(tx, sql`select id::text, class_id::text, status, starts_at::text, ends_at::text, version from class_session where class_id = ${classId} order by starts_at, sequence_no`);
/** Branch 1, Mondays and Wednesdays 18:00 from 4 March 2030 (a Monday); no teacher hours to clash with. */
async function makeClass(tx: Tx, c: StaffContext): Promise<string> {
  await tx.execute(sql`delete from teacher_availability`);
  const made = await createClass({ tx }, c, {
    branchId: B1,
    courseId: starters.id,
    code: `CL-${Math.random().toString(36).slice(2, 8)}`,
    name: "Lớp Nghỉ Lễ (mẫu)",
    startDate: "2030-03-04",
    slots: [1, 3].map((weekday) => ({ weekday, startTime: "18:00", endTime: "19:30" })),
    teacherId: teachers[0].id,
    roomId: roomB1.id,
    maxStudents: 10,
    minStudents: 4,
  });
  return okData<{ id: string }>(made).id;
}
async function makeClosure(tx: Tx, c: StaffContext, over: Record<string, unknown> = {}): Promise<string> {
  return okData<{ id: string }>(await createHoliday({ tx }, c, { name: "Nghỉ thử (mẫu)", startDate: "2030-03-04", endDate: "2030-03-06", branchId: B1, ...over })).id;
}
const range = { branchId: B1, startDate: "2030-03-04", endDate: "2030-03-06" };
const cancel = async (tx: Tx, c: StaffContext, s: S, reasonCode = "center_closed", addReplacement = true) =>
  okData<{ changeId: string }>(await cancelSession(deps(tx), c, { id: s.id, version: s.version, reasonCode, addReplacement })).changeId;
const linkOf = async (tx: Tx, changeId: string) => (await rowsOf<{ h: string | null }>(tx, sql`select holiday_id::text as h from schedule_change where id = ${changeId}`))[0].h;
const offered = async (tx: Tx, c: StaffContext, over: Record<string, unknown> = {}) =>
  okData<ClosureRestorePreview>(await previewClosureRestore(tx, c, { ...range, ...over }, NOW)).classes.flatMap((k) => k.sessions.map((s) => s.cancelledId));

describe("schedule_change.holiday_id: CHECK and guard", () => {
  /** The log row of `s`, already cancelled, naming `holidayId`. */
  const cancelRow = (s: S, holidayId: string, reason = "center_closed") =>
    sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, previous_starts_at, previous_ends_at, reason_code, holiday_id)
        values (${A.id}, ${B1}, ${s.class_id}, ${s.id}, 'cancelled', ${s.starts_at}::timestamptz, ${s.ends_at}::timestamptz, ${reason}, ${holidayId}::uuid)`;

  it("takes a closure of the branch or the whole center that covers the day; refuses another branch, day, center, reason, and an unknown id", async () => {
    const out = await rolledBack(owner, async (tx) => {
      const [monday] = await sessionsOf(tx, await makeClass(tx, owner));
      const own = await makeClosure(tx, owner);
      const center = await makeClosure(tx, owner, { branchId: null });
      const otherBranch = await makeClosure(tx, owner, { branchId: B2 });
      const nextDay = await makeClosure(tx, owner, { startDate: "2030-03-05" });
      await setRequestContext(tx, ctx("owner", B));
      const otherCenter = await makeClosure(tx, ctx("owner", B), { branchId: null });
      await setRequestContext(tx, owner);
      await tx.execute(sql`update class_session set status = 'cancelled' where id = ${monday.id}`);
      return {
        own: await refusedBy(tx, cancelRow(monday, own)),
        center: await refusedBy(tx, cancelRow(monday, center)),
        otherBranch: await refusedBy(tx, cancelRow(monday, otherBranch)),
        nextDay: await refusedBy(tx, cancelRow(monday, nextDay)),
        otherCenter: await refusedBy(tx, cancelRow(monday, otherCenter)),
        unknown: await refusedBy(tx, cancelRow(monday, crypto.randomUUID())),
        reason: await refusedBy(tx, cancelRow(monday, own, "other")),
      };
    });
    expect(out).toEqual({
      own: "accepted",
      center: "accepted",
      otherBranch: "schedule_change_holiday_guard",
      nextDay: "schedule_change_holiday_guard",
      otherCenter: "schedule_change_holiday_guard",
      unknown: "schedule_change_holiday_guard",
      reason: "schedule_change_holiday_check",
    });
  });

  it("reads the day in the center's time zone, not UTC", async () => {
    const out = await rolledBack(owner, async (tx) => {
      const [monday] = await sessionsOf(tx, await makeClass(tx, owner));
      // 01:00 on Tuesday 5 March in Vietnam is still Monday 4 March in UTC.
      await tx.execute(sql`update class_session set status = 'cancelled', starts_at = '2030-03-04T18:00:00Z', ends_at = '2030-03-04T19:00:00Z' where id = ${monday.id}`);
      const on4 = await makeClosure(tx, owner, { endDate: "2030-03-04" });
      const on5 = await makeClosure(tx, owner, { startDate: "2030-03-05", endDate: "2030-03-05" });
      return { on4: await refusedBy(tx, cancelRow(monday, on4)), on5: await refusedBy(tx, cancelRow(monday, on5)) };
    });
    expect(out).toEqual({ on4: "schedule_change_holiday_guard", on5: "accepted" });
  });

  it("outlives the closure, and the app cannot change it", async () => {
    const out = await rolledBack(bm, async (tx) => {
      const [monday] = await sessionsOf(tx, await makeClass(tx, bm));
      const closure = await makeClosure(tx, bm);
      const changeId = await cancel(tx, bm, monday);
      await deleteHoliday({ tx }, bm, { id: closure, version: 1 });
      return { closure, link: await linkOf(tx, changeId), edit: await refusedBy(tx, sql`update schedule_change set holiday_id = null where id = ${changeId}`) };
    });
    expect(out.link).toBe(out.closure);
    expect(out.edit).toBe("42501");
  });
});

describe("a hand cancel is linked to the closure of its day", () => {
  it("only with reason center_closed on a closed day, the branch's own closure first; the audit entry names it", async () => {
    const out = await rolledBack(owner, async (tx) => {
      const [mon, wed, nextMon] = await sessionsOf(tx, await makeClass(tx, owner));
      const center = await makeClosure(tx, owner, { branchId: null });
      const elsewhere = await makeClosure(tx, owner, { branchId: B2, startDate: "2030-03-11", endDate: "2030-03-11" });
      const own = await makeClosure(tx, owner, { endDate: "2030-03-04" });
      const changes = { mon: await cancel(tx, owner, mon), wed: await cancel(tx, owner, wed), nextMon: await cancel(tx, owner, nextMon) };
      const audits = await rowsOf<{ change: string; h: string | null }>(
        tx,
        sql`select data ->> 'changeId' as change, data ->> 'holidayId' as h from audit_log where action = 'class_session.cancelled' and entity_id in (${mon.id}, ${wed.id}, ${nextMon.id}) order by id`,
      );
      return { own, center, elsewhere, changes, links: [await linkOf(tx, changes.mon), await linkOf(tx, changes.wed), await linkOf(tx, changes.nextMon)], audits };
    });
    expect(out.links).toEqual([out.own, out.center, null]);
    expect(out.audits).toEqual([
      { change: out.changes.mon, h: out.own },
      { change: out.changes.wed, h: out.center },
      { change: out.changes.nextMon, h: null },
    ]);
  });

  it("another reason on a closed day is not linked", async () => {
    const link = await rolledBack(bm, async (tx) => {
      const [monday] = await sessionsOf(tx, await makeClass(tx, bm));
      await makeClosure(tx, bm);
      return linkOf(tx, await cancel(tx, bm, monday, "teacher_unavailable"));
    });
    expect(link).toBeNull();
  });
});

describe("the restore offer lists linked cancels only (#369)", () => {
  it("offers and restores a session cancelled by hand for the closure, next to the re-planned one", async () => {
    const out = await rolledBack(bm, async (tx) => {
      const classId = await makeClass(tx, bm);
      const [mon, wed] = await sessionsOf(tx, classId);
      const closure = await makeClosure(tx, bm);
      await cancel(tx, bm, mon, "center_closed", false); // by hand, no replacement
      const p = okData<ClosureReplanPreview>(await previewClosureReplan(tx, bm, { holidayId: closure }, NOW));
      okData(await confirmClosureReplan(deps(tx), bm, { holidayId: closure, version: p.holidayVersion, sessionIds: [wed.id] }));
      await deleteHoliday({ tx }, bm, { id: closure, version: 1 });
      const offer = await offered(tx, bm);
      const result = okData<ClosureRestoreResult>(await confirmClosureRestore(deps(tx), bm, { holidayId: closure, ...range, cancelledSessionIds: offer }));
      return { mon: mon.id, wed: wed.id, offer, result };
    });
    expect(out.offer).toEqual([out.mon, out.wed]);
    expect(out.result).toMatchObject({ added: 1, movedBack: 1, skipped: [] });
  });

  it("leaves out a session cancelled by hand before the closure existed; sent anyway, it is skipped", async () => {
    const out = await rolledBack(bm, async (tx) => {
      const [mon] = await sessionsOf(tx, await makeClass(tx, bm));
      const link = await linkOf(tx, await cancel(tx, bm, mon));
      const closure = await makeClosure(tx, bm);
      const inDialog = await offered(tx, bm, { ignoreHolidayId: closure });
      await deleteHoliday({ tx }, bm, { id: closure, version: 1 });
      const result = okData<ClosureRestoreResult>(await confirmClosureRestore(deps(tx), bm, { holidayId: closure, ...range, cancelledSessionIds: [mon.id] }));
      return { mon: mon.id, link, inDialog, after: await offered(tx, bm), result };
    });
    expect(out.link).toBeNull();
    expect(out.inDialog).toEqual([]);
    expect(out.after).toEqual([]);
    expect(out.result).toMatchObject({ added: 0, movedBack: 0, skipped: [{ id: out.mon, reason: "not_affected" }] });
  });

  it("with two closures on the day, offers it when the last of them goes, whichever it is linked to", async () => {
    const out = await rolledBack(bm, async (tx) => {
      const [mon] = await sessionsOf(tx, await makeClass(tx, bm));
      const first = await makeClosure(tx, bm);
      const link = await linkOf(tx, await cancel(tx, bm, mon));
      const second = await makeClosure(tx, bm, { name: "Nghỉ khác (mẫu)" });
      await deleteHoliday({ tx }, bm, { id: first, version: 1 });
      const stillClosed = await offered(tx, bm);
      await deleteHoliday({ tx }, bm, { id: second, version: 1 });
      return { linkedToFirst: link === first, mon: mon.id, stillClosed, open: await offered(tx, bm) };
    });
    expect(out.linkedToFirst).toBe(true);
    expect(out.stillClosed).toEqual([]);
    expect(out.open).toEqual([out.mon]);
  });
});

describe("cancel for a closure that goes away mid-save (#369)", () => {
  it("answers conflict.stale and writes nothing when the closure is deleted while the cancel is saved", async () => {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: { r: { ok: boolean; error?: { code: string } }; before: S; after: S; logged: number } | undefined;
    try {
      await drizzle(s)
        .transaction(async (raw) => {
          const tx = raw as unknown as Tx;
          await setRequestContext(tx, owner);
          const classId = await makeClass(tx, owner);
          const [mon] = await sessionsOf(tx, classId);
          await makeClosure(tx, owner);
          // Stands in for a colleague deleting the closure between the check and the insert of the change row.
          await tx.execute(sql.raw(`create function pg_temp.closure_goes() returns trigger language plpgsql as $$ begin delete from public.holiday where id = new.holiday_id; return new; end $$`));
          await tx.execute(sql.raw(`create trigger closure_goes before insert on schedule_change for each row when (new.holiday_id is not null) execute function pg_temp.closure_goes()`));
          const r = await cancelSession(deps(tx), owner, { id: mon.id, version: mon.version, reasonCode: "center_closed", addReplacement: true });
          const logged = await rowsOf(tx, sql`select 1 from schedule_change where class_session_id = ${mon.id} and kind = 'cancelled'`);
          out = { r: r as never, before: mon, after: (await sessionsOf(tx, classId))[0], logged: logged.length };
          throw new Rollback();
        })
        .catch((e) => {
          if (!(e instanceof Rollback)) throw e;
        });
    } finally {
      await s.end({ timeout: 5 });
    }
    expect(out!.r).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
    expect(out!.after.status).toBe("scheduled");
    expect(out!.after.version).toBe(out!.before.version);
    expect(out!.logged).toBe(0);
  });
});

describe("rollback of 0164 (drizzle/down/0164_cancel_closure_link.sql)", () => {
  it("drops the column and guard with links in place; the up file fills the links back in from the audit log, and only those", async () => {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const state = async (tx: Tx) =>
      (
        await rowsOf<{ col: boolean; check: boolean; fn: boolean; forced: boolean }>(
          tx,
          sql`select exists (select 1 from information_schema.columns where table_name = 'schedule_change' and column_name = 'holiday_id') as col,
                     exists (select 1 from pg_constraint where conname = 'schedule_change_holiday_check') as check,
                     exists (select 1 from pg_proc where proname = 'schedule_change_holiday_guard') as fn,
                     (select bool_and(relrowsecurity and relforcerowsecurity) from pg_class where relname in ('schedule_change', 'audit_log')) as forced`,
        )
      )[0];
    type Out = { closure: string; before: unknown; down: unknown; up: unknown; linked: string | null; unlinked: string | null };
    let out: Out | undefined;
    try {
      await drizzle(s)
        .transaction(async (raw) => {
          const tx = raw as unknown as Tx;
          await setRequestContext(tx, owner);
          const [mon, wed] = await sessionsOf(tx, await makeClass(tx, owner));
          const unlinked = await cancel(tx, owner, wed); // no closure yet
          const closure = await makeClosure(tx, owner);
          const linked = await cancel(tx, owner, mon);
          const before = await state(tx);
          await tx.execute(sql.raw(ROLLBACK_0164));
          const down = await state(tx);
          await tx.execute(sql.raw(REAPPLY_0164));
          out = { closure, before, down, up: await state(tx), linked: await linkOf(tx, linked), unlinked: await linkOf(tx, unlinked) };
          throw new Rollback();
        })
        .catch((e) => {
          if (!(e instanceof Rollback)) throw e;
        });
    } finally {
      await s.end({ timeout: 5 });
    }
    const on = { col: true, check: true, fn: true, forced: true };
    expect(out!.before).toEqual(on);
    expect(out!.down).toEqual({ col: false, check: false, fn: false, forced: true });
    expect(out!.up).toEqual(on);
    expect(out!.linked).toBe(out!.closure);
    expect(out!.unlinked).toBeNull();
  });

  it("is chained newest first", () => {
    expect(ROLLBACK_0164).toBe(`${ROLLBACK_0166}\n${DOWN_0164}`);
    expect(REAPPLY_0164).toBe(`${UP_0164}\n${REAPPLY_0166}`);
    expect(ROLLBACK_0163).toBe(`${ROLLBACK_0164}\n${DOWN_0163}`);
    expect(REAPPLY_0163).toBe(`${UP_0163}\n${REAPPLY_0164}`);
  });
});

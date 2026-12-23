// Make-up credit of an ended enrolment (issue #450 item 1, drizzle/0140_makeup_enrolment_ended_guard.sql;
// defaults row 334). Runs as the APP role against the seed (tenant A: the branch manager works at
// branch 1, the accountant at both); the rollback as the owner role. Every case rolls back. Covers:
// - makeup_credit_guard refuses to book a credit of a finished or cancelled enrolment into a separate
//   make-up (23514 makeup_credit_enrolment_ended) for every role that may write credits, and still
//   books one of an active enrolment;
// - a credit kept booked before the end day of an ended enrolment cannot be moved to another separate
//   make-up, but can still be unbooked or marked used;
// - ending the enrolment (a refund the accountant records, through app_enrolment_end) still releases
//   a separate make-up from the end day on;
// - the rollback of 0140 (0132's guard back verbatim) and its place in the chain.
// The service's mapping of the constraint (a refund in between the check and the booking) is in
// makeup-scheduling-service.test.ts.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { addDays } from "@/features/classes/plan";
import { todayIn } from "@/lib/format/date";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { REAPPLY_0132, ROLLBACK_0132 } from "./rollback-0132";
import { REAPPLY_0133, ROLLBACK_0133 } from "./rollback-0133";
import { REAPPLY_0137, ROLLBACK_0137 } from "./rollback-0137";
import { REAPPLY_0138, ROLLBACK_0138 } from "./rollback-0138";
import { CLEAR_0139, DOWN_0139, REAPPLY_0139, ROLLBACK_0139, UP_0139 } from "./rollback-0139";
import { DOWN_0140, REAPPLY_0140, ROLLBACK_0140, UP_0140 } from "./rollback-0140";
import { REAPPLY_0142, ROLLBACK_0142 } from "./rollback-0142";
import { SEED_TAUGHT_BEFORE } from "../../scripts/db/seed-data.mts";
import { endEnrolment as endEnrolmentSql } from "./end-enrolment";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const TEACHER_PROFILE = sc.teachers.find((x) => x.appUserId === A.users.find((u) => u.role === "teacher")!.id)!;

const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, branchIds?: string[]): RequestContext => ({
  actorType: "user",
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds: branchIds ?? (role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds),
});

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
const rows = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const one = async <T>(tx: Tx, q: ReturnType<typeof sql>) => (await rows<T>(tx, q))[0];
/**
 * Runs one statement in a savepoint that is always rolled back: "ok", or the refusal's SQLSTATE and
 * constraint name.
 */
async function attempt(tx: Tx, q: ReturnType<typeof sql>): Promise<string> {
  class Undo extends Error {}
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
      throw new Undo();
    });
    return "ok";
  } catch (e) {
    if (e instanceof Undo) return "ok";
    const c = (e as { cause?: { code?: string; constraint_name?: string } }).cause ?? (e as { code?: string; constraint_name?: string });
    return c.code === "23514" || c.code === "42501" ? `${c.code} ${c.constraint_name ?? ""}`.trim() : (c.code ?? "error");
  }
}

type Fixture = { creditId: string; enrolmentId: string; roomId: string };

/**
 * As the owner of tenant A: an excused mark on a recent session at branch 1, of an active enrolment
 * of a course sold by sessions, earns a credit (app_makeup_credit_sync_marks); a room of its own.
 */
async function fixture(tx: Tx): Promise<Fixture> {
  await as(tx, ctx("owner"));
  const m = await one<{ id: string; enrolment_id: string; student_id: string; class_session_id: string }>(
    tx,
    sql`select a.id, ce.enrolment_id, a.student_id, a.class_session_id
          from attendance a
          join class_enrolment ce on ce.tenant_id = a.tenant_id and ce.id = a.class_enrolment_id
          join enrolment e on e.tenant_id = ce.tenant_id and e.id = ce.enrolment_id
          join course c on c.tenant_id = e.tenant_id and c.id = e.course_id
          join class_session cs on cs.tenant_id = a.tenant_id and cs.id = a.class_session_id
         where a.branch_id = ${B1} and e.branch_id = ${B1} and a.status = 'present' and e.status = 'active'
           and c.billing_unit = 'sessions' and ce.tag = 'regular' and cs.status <> 'cancelled'
           and cs.starts_at > ${SEED_TAUGHT_BEFORE}::timestamptz - interval '25 days' and cs.starts_at < ${SEED_TAUGHT_BEFORE}::timestamptz - interval '1 day'
           and not exists (select 1 from makeup_credit x where x.missed_class_session_id = a.class_session_id and x.student_id = a.student_id)
           and not exists (select 1 from pause p where p.enrolment_id = e.id)
           and not exists (select 1 from refund r where r.enrolment_id = e.id)
         order by cs.starts_at desc limit 1`,
  );
  expect(m, "a recent present mark at branch 1 of a course sold by sessions").toBeTruthy();
  await tx.execute(sql`update attendance set status = 'excused' where id = ${m.id}`);
  const synced = await rows<{ credit_id: string; outcome: string }>(
    tx,
    sql`select credit_id::text, outcome from app_makeup_credit_sync_marks(${m.class_session_id}::uuid, array[${m.student_id}]::uuid[])`,
  );
  expect(synced.map((s) => s.outcome)).toEqual(["created"]);
  const room = await one<{ id: string }>(
    tx,
    sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng 0140 ${Math.random().toString(36).slice(2, 8)} (mẫu)`}, 10) returning id::text`,
  );
  return { creditId: synced[0].credit_id, enrolmentId: m.enrolment_id, roomId: room.id };
}

/** As the owner: a booked make-up room booking with a teacher on local day `day` at `time`, 60 minutes. */
const booking = (tx: Tx, f: Fixture, day: string, time: string) =>
  one<{ id: string }>(
    tx,
    sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, teacher_id, people_count)
        select ${A.id}, ${B1}, ${f.roomId}, x.s, x.s + interval '60 minutes', 'makeup', ${TEACHER_PROFILE.id}::uuid, 3
          from (select (${day}::date + ${time}::time) at time zone 'Asia/Ho_Chi_Minh' as s) x
        returning id::text`,
  );
/** As the owner: the enrolment ends (its places closed first, as app_enrolment_end does). */
async function endEnrolment(tx: Tx, f: Fixture, status: "finished" | "cancelled") {
  await as(tx, ctx("owner"));
  await tx.execute(sql`update class_enrolment set left_on = current_date - 1 where enrolment_id = ${f.enrolmentId} and (left_on is null or left_on >= current_date)`);
  await tx.execute(endEnrolmentSql(f.enrolmentId, status, sql`current_date - 1`));
}
const bookInto = (bookingId: string, creditId: string) =>
  sql`update makeup_credit set status = 'scheduled', scheduled_room_booking_id = ${bookingId}::uuid, version = version + 1 where id = ${creditId}`;
const credit = (tx: Tx, id: string) =>
  one<{ status: string; booking: string | null }>(tx, sql`select status, scheduled_room_booking_id::text as booking from makeup_credit where id = ${id}`);

describe("a credit of an ended enrolment is not booked into a separate make-up (0140)", () => {
  it("refused for the owner, a branch manager and sales of the branch when the enrolment is finished or cancelled; an active one is booked", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const b = await booking(tx, f, addDays(TODAY, 4), "10:00");
      const roles: [StaffRole, string[] | undefined][] = [["owner", undefined], ["branch_manager", undefined], ["sales", [B1]]];
      const active: Record<string, string> = {};
      for (const [role, branches] of roles) {
        await as(tx, ctx(role, branches));
        active[role] = await attempt(tx, bookInto(b.id, f.creditId));
      }
      const out: { active: Record<string, string>; finished: Record<string, string>; cancelled: Record<string, string> } = { active, finished: {}, cancelled: {} };
      for (const status of ["finished", "cancelled"] as const) {
        await tx.transaction(async (sp) => {
          await endEnrolment(sp as unknown as Tx, f, status);
          for (const [role, branches] of roles) {
            await as(sp as unknown as Tx, ctx(role, branches));
            out[status][role] = await attempt(sp as unknown as Tx, bookInto(b.id, f.creditId));
          }
          throw new Rollback();
        }).catch((e) => {
          if (!(e instanceof Rollback)) throw e;
        });
      }
      await as(tx, ctx("owner"));
      return { ...out, after: await credit(tx, f.creditId) };
    });
    const refused = "23514 makeup_credit_enrolment_ended";
    expect(r.active).toEqual({ owner: "ok", branch_manager: "ok", sales: "ok" });
    expect(r.finished).toEqual({ owner: refused, branch_manager: refused, sales: refused });
    expect(r.cancelled).toEqual({ owner: refused, branch_manager: refused, sales: refused });
    expect(r.after.status).toBe("available");
    expect(r.after.booking).toBeNull();
  });

  it("checked before the booking's own rules (the app's order): a cancelled booking of an ended enrolment answers enrolment_ended", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const b = await booking(tx, f, addDays(TODAY, 4), "10:00");
      await tx.execute(sql`update room_booking set status = 'cancelled', version = version + 1 where id = ${b.id}`);
      await as(tx, ctx("branch_manager"));
      const activeCancelled = await attempt(tx, bookInto(b.id, f.creditId));
      await endEnrolment(tx, f, "finished");
      await as(tx, ctx("branch_manager"));
      return { activeCancelled, endedCancelled: await attempt(tx, bookInto(b.id, f.creditId)) };
    });
    expect(r.activeCancelled).toBe("23514 makeup_credit_booking");
    expect(r.endedCancelled).toBe("23514 makeup_credit_enrolment_ended");
  });

  it("a make-up kept booked before the end day is not moved to another separate make-up, but is still unbooked or marked used", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const kept = await booking(tx, f, addDays(TODAY, 2), "10:00");
      const other = await booking(tx, f, addDays(TODAY, 3), "10:00");
      await tx.execute(bookInto(kept.id, f.creditId));
      // The accountant records a refund that ends the enrolment from day 5: the make-up on day 2 stays.
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'refunds.approval_required', 'false'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      await as(tx, ctx("accountant"));
      const refund = await one<{ status: string }>(
        tx,
        sql`select status from app_request_refund(${f.enrolmentId}::uuid, 0::bigint, 0::bigint, null::integer, true, ${addDays(TODAY, 5)}::date,
              'Gia đình chuyển nhà (mẫu)', 'cash', now(), gen_random_uuid())`,
      );
      await as(tx, ctx("owner"));
      const afterRefund = await credit(tx, f.creditId);
      const enrolment = await one<{ status: string }>(tx, sql`select status from enrolment where id = ${f.enrolmentId}`);
      await as(tx, ctx("branch_manager"));
      const moved = await attempt(tx, sql`update makeup_credit set scheduled_room_booking_id = ${other.id}::uuid, version = version + 1 where id = ${f.creditId}`);
      const unbooked = await tx.transaction(async (sp) => {
        await sp.execute(sql`update makeup_credit set status = 'available', version = version + 1 where id = ${f.creditId}`);
        const c = await credit(sp as unknown as Tx, f.creditId);
        throw Object.assign(new Rollback(), { c });
      }).catch((e: Rollback & { c?: { status: string; booking: string | null } }) => {
        if (!(e instanceof Rollback)) throw e;
        return e.c;
      });
      await tx.execute(sql`update makeup_credit set status = 'used', version = version + 1 where id = ${f.creditId}`);
      return { refund: refund.status, afterRefund, enrolment: enrolment.status, moved, unbooked, kept: kept.id, final: await credit(tx, f.creditId) };
    });
    expect(r.refund).toBe("approved");
    expect(r.enrolment).toBe("finished");
    expect(r.afterRefund).toEqual({ status: "scheduled", booking: r.kept });
    expect(r.moved).toBe("23514 makeup_credit_enrolment_ended");
    expect(r.unbooked).toEqual({ status: "available", booking: null });
    expect(r.final).toEqual({ status: "used", booking: r.kept });
  });

  it("ending the enrolment (a refund the accountant records) still releases a separate make-up from the end day on", async () => {
    const r = await inRollback(ctx("owner"), async (tx) => {
      const f = await fixture(tx);
      const b = await booking(tx, f, addDays(TODAY, 4), "10:00");
      await tx.execute(bookInto(b.id, f.creditId));
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'refunds.approval_required', 'false'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      await as(tx, ctx("accountant"));
      const refund = await one<{ status: string }>(
        tx,
        sql`select status from app_request_refund(${f.enrolmentId}::uuid, 0::bigint, 0::bigint, null::integer, true, ${addDays(TODAY, 2)}::date,
              'Gia đình chuyển nhà (mẫu)', 'cash', now(), gen_random_uuid())`,
      );
      await as(tx, ctx("owner"));
      return { refund: refund.status, credit: await credit(tx, f.creditId) };
    });
    expect(r.refund).toBe("approved");
    expect(r.credit).toEqual({ status: "available", booking: null });
  });
});

describe("rollback of 0140 (drizzle/down/0140_makeup_enrolment_ended_guard.sql)", () => {
  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: T | Error = new Error("not run");
    try {
      await s.begin(async (tx) => {
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    return out;
  }
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  /** The body between `AS $$` and `$$;` of `CREATE [OR REPLACE] FUNCTION name(` in a migration file. */
  const body = (file: string, name: string) => {
    const text = readFileSync(path.join(DIR, file), "utf8");
    const at = text.search(new RegExp(`CREATE (OR REPLACE )?FUNCTION ${name}\\(`));
    const start = text.indexOf("$$", at) + 2;
    return text.slice(start, text.indexOf("$$;", start));
  };
  /** The same for a function written as pg_get_functiondef prints it (`AS $function$ ... $function$;`). */
  const fnBody = (file: string, name: string) => {
    const text = readFileSync(path.join(DIR, file), "utf8");
    const at = text.indexOf(`CREATE OR REPLACE FUNCTION ${name}(`);
    const start = text.indexOf("$function$", at) + "$function$".length;
    return text.slice(start, text.indexOf("$function$;", start));
  };
  type State = { src: string; trigger: boolean; grant: boolean };
  const state = async (tx: postgres.TransactionSql): Promise<State> => {
    const [x] = await tx<State[]>`
      select p.prosrc as src,
             exists (select 1 from pg_trigger t where t.tgname = 'makeup_credit_guard' and t.tgfoid = p.oid and t.tgenabled = 'O') as trigger,
             has_function_privilege('iem_app', p.oid, 'EXECUTE') as grant
        from pg_proc p where p.proname = 'makeup_credit_guard' and p.pronamespace = 'public'::regnamespace`;
    return x;
  };

  it("restores 0132's guard verbatim (the trigger and grants unchanged), and the up file re-applies it", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await tx.unsafe(ROLLBACK_0140);
      const down = await state(tx);
      await tx.unsafe(REAPPLY_0140);
      return { before, down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    const previous = body("0132_makeup_scheduling.sql", "makeup_credit_guard");
    // 0153 (#171, newer) replaced the guard again: the live body is 0153's, which is 0140's plus the
    // lines marked `-- 0153` and their comment.
    expect(out.before).toEqual({ src: fnBody("0153_record_merge.sql", "public.makeup_credit_guard"), trigger: true, grant: false });
    // 0132's body plus the lines marked `-- 0140` (and `-- 0153`) and their comments, nothing else.
    const strip = (src: string) => src.replaceAll(/^.*-- 01(40|53)\n/gm, "").replaceAll(/^ *--.*\n/gm, "");
    expect(strip(previous)).toBe(previous);
    expect(strip(out.before.src)).toBe(previous);
    expect(out.down).toEqual({ src: previous, trigger: true, grant: false });
    expect(body("down/0140_makeup_enrolment_ended_guard.sql", "makeup_credit_guard")).toBe(previous);
    expect(out.up).toEqual(out.before);
  });

  it("is chained: 0142 rolled back first and re-applied last; ROLLBACK_0139 runs it first, REAPPLY_0139 re-applies it last, and older chains reach it once", async () => {
    // 0142 (#464, idx 110) is newer: ROLLBACK_0140 runs it first and REAPPLY_0140 re-applies it last.
    expect(ROLLBACK_0140).toBe(`${ROLLBACK_0142}\n${DOWN_0140}`);
    expect(REAPPLY_0140).toBe(`${UP_0140}\n${REAPPLY_0142}`);
    expect(ROLLBACK_0139).toBe(`${ROLLBACK_0140}\n${CLEAR_0139}\n${DOWN_0139}`);
    expect(REAPPLY_0139).toBe(`${UP_0139}\n${REAPPLY_0140}`);
    for (const chain of [ROLLBACK_0138, ROLLBACK_0137, ROLLBACK_0133, ROLLBACK_0132]) {
      expect(chain.split(DOWN_0140).length).toBe(2);
      expect(chain.indexOf(DOWN_0140)).toBeLessThan(chain.indexOf(DOWN_0139));
    }
    for (const chain of [REAPPLY_0138, REAPPLY_0137, REAPPLY_0133, REAPPLY_0132]) {
      expect(chain.split(UP_0140).length).toBe(2);
      expect(chain.indexOf(UP_0140)).toBeGreaterThan(chain.indexOf(UP_0139));
    }
    // Through 0132 (whose down restores 0082's guard) and back: the guard ends as 0153's (0140's plus the merge lines).
    const out = await ownerRolledBack(async (tx) => {
      // Older down scripts restore older audit action lists: rows other files committed go first.
      await dropAuditRowsOutside(tx, ROLLBACK_0132);
      await tx.unsafe(ROLLBACK_0132);
      const at0131 = await state(tx);
      await tx.unsafe(REAPPLY_0132);
      return { at0131, after: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.at0131.src).toBe(body("0082_makeup_credits.sql", "makeup_credit_guard"));
    expect(out.after.src).toBe(fnBody("0153_record_merge.sql", "public.makeup_credit_guard"));
  });
});

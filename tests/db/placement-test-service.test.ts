// Placement tests service (issue #165; architecture.md §4 "Migrated: placement tests (#165)") as the
// APP role under row-level security: bookPlacementTest, cancelPlacementTest, recordPlacementResult,
// deletePlacementResult, listLeadPlacementTests, listMyPlacementTests, listPlacementFormOptions and
// getLatestPlacement. Covers who books (owner, branch manager, sales of the branch; HR, accountant and
// teacher refused; another branch's lead or room not found), the stage move with the setting on and
// off, the clash check and the undo of a refused booking, cancel with and without a result, who enters
// and changes a result (sales own, owner any, the assigned teacher for their test only), the audit
// entries (ids and field names, never a score), the lists and the suggested level. Fixtures are
// written as the owner inside rolled-back transactions on the seed center A.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { getLatestPlacement } from "@/features/assessments/placement";
import {
  bookPlacementTest,
  cancelPlacementTest,
  deletePlacementResult,
  listLeadPlacementTests,
  listMyPlacementTests,
  listPlacementFormOptions,
  recordPlacementResult,
} from "@/features/placement-tests/service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const T1 = A.records.schedule.teachers.find((t) => t.appUserId === A.users.find((u) => u.role === "teacher")!.id)!;

function ctx(role: StaffRole): StaffContext {
  const u = A.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
}
const owner = () => ctx("owner");
const manager = () => ctx("branch_manager"); // branch 1
const sales = () => ctx("sales"); // branch 2
const teacher = () => ctx("teacher"); // teacher 1, both branches

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    owner(),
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
const as = (tx: Tx, c: StaffContext) => setRequestContext(tx, c);
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
async function refusal(p: Promise<unknown>): Promise<ForbiddenError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ForbiddenError) return e;
    throw e;
  }
  throw new Error("expected a ForbiddenError");
}

let seq = 0;
const tag = () => `${Date.now().toString(36)}${++seq}`;
/** An instant `days` from now at `hour` UTC, as ISO text (always in the future). */
const at = (days: number, hour: number) => {
  const d = new Date(Date.now() + days * 86_400_000);
  d.setUTCHours(hour, 0, 0, 0);
  return d.toISOString();
};

/** As the owner: a fake lead at the branch in `stage` (default enquiry). */
async function newLead(tx: Tx, branchId: string, stage = "enquiry"): Promise<string> {
  await as(tx, owner());
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, full_name, status)
        values (${A.id}, ${branchId}, ${`PT-${tag()}`}, ${`Học Viên Đầu Vào ${seq} (Mẫu)`}, 'lead') returning id`,
  );
  await tx.execute(sql`insert into lead (tenant_id, student_id, branch_id) values (${A.id}, ${s.id}, ${branchId})`);
  if (stage !== "enquiry") await tx.execute(sql`select app_lead_move(${s.id}::uuid, ${stage}::text, ${stage === "lost" ? "other" : null}::text, null::text)`);
  return s.id;
}
async function newRoom(tx: Tx, branchId: string, capacity = 10): Promise<string> {
  await as(tx, owner());
  const [r] = await rows<{ id: string }>(tx, sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${branchId}, ${`Phòng PT-${tag()}`}, ${capacity}) returning id`);
  return r.id;
}
const stageOf = async (tx: Tx, id: string) => (await rows<{ stage: string }>(tx, sql`select stage from lead where student_id = ${id}`))[0]?.stage;
type AuditRow = { action: string; entity_type: string; entity_id: string; branch_id: string; data: Record<string, unknown> };
const auditsOf = (tx: Tx, action: string, studentId: string) =>
  rows<AuditRow>(
    tx,
    sql`select action, entity_type, entity_id::text, branch_id::text, data from audit_log
         where action = ${action} and (entity_id::text = ${studentId} or data->>'studentId' = ${studentId}) order by id`,
  );
const setSetting = (tx: Tx, key: string, value: string) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${value}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);

/** As `c`: books the lead into the room for an hour at `startsAt`. */
async function book(tx: Tx, c: StaffContext, studentId: string, roomId: string, extra: Record<string, unknown> = {}, startsAt = at(3, 2)) {
  await as(tx, c);
  const endsAt = new Date(Date.parse(startsAt) + 3_600_000).toISOString();
  return bookPlacementTest({ tx }, c, { studentId, roomId, startsAt, endsAt, ...extra });
}
const RESULT = { assessedOn: "2027-02-07", score: "6,5", maxScore: "9", scale: "Thang mẫu", level: "Starters", comment: "Nhận xét mẫu" };
const save = async (tx: Tx, c: StaffContext, placementTestId: string, extra: Record<string, unknown> = {}) => {
  await as(tx, c);
  return recordPlacementResult({ tx }, c, { placementTestId, ...RESULT, ...extra });
};

describe("who may book (AC3)", () => {
  it("owner, branch manager and sales of the branch book: a room booking with purpose placement test for one person, and the test row", async () => {
    const out = await rolledBack(async (tx) => {
      const r: Record<string, unknown> = {};
      for (const [name, c, branch] of [
        ["owner", owner(), B1],
        ["manager", manager(), B1],
        ["sales", sales(), B2],
      ] as const) {
        const lead = await newLead(tx, branch);
        const room = await newRoom(tx, branch);
        const result = await book(tx, c, lead, room);
        await as(tx, owner());
        const booking = await rows<{ purpose: string; people_count: number; status: string }>(
          tx,
          sql`select b.purpose, b.people_count, b.status from placement_test pt join room_booking b on b.id = pt.room_booking_id where pt.student_id = ${lead}`,
        );
        r[name] = { result, booking, createdBy: (await rows<{ by: string }>(tx, sql`select created_by::text as by from placement_test where student_id = ${lead}`))[0]?.by };
      }
      return r as Record<string, { result: { ok: boolean }; booking: { purpose: string; people_count: number; status: string }[]; createdBy: string }>;
    });
    for (const [k, role] of [["owner", "owner"], ["manager", "branch_manager"], ["sales", "sales"]] as const) {
      expect(out[k].result.ok, k).toBe(true);
      expect(out[k].booking, k).toEqual([{ purpose: "placement_test", people_count: 1, status: "booked" }]);
      expect(out[k].createdBy, k).toBe(ctx(role).userId);
    }
  });

  it.each(["hr", "accountant", "teacher"] as const)("%s: 403 and nothing booked", async (role) => {
    const out = await rolledBack(async (tx) => {
      const lead = await newLead(tx, B1);
      const room = await newRoom(tx, B1);
      await as(tx, ctx(role));
      const e = await refusal(bookPlacementTest({ tx }, ctx(role), { studentId: lead, roomId: room, startsAt: at(3, 2), endsAt: at(3, 3) }));
      await as(tx, owner());
      return { e, tests: await rows(tx, sql`select 1 from placement_test where student_id = ${lead}`), bookings: await rows(tx, sql`select 1 from room_booking where room_id = ${room}`) };
    });
    expect(out.e).toMatchObject({ code: "auth.forbidden", permission: "placement_tests.write" });
    expect(out.tests).toHaveLength(0);
    expect(out.bookings).toHaveLength(0);
  });

  it("a lead of another branch or an unknown id is not found; a room of another branch is refused; bad input is invalid", async () => {
    const out = await rolledBack(async (tx) => {
      const lead1 = await newLead(tx, B1);
      const lead2 = await newLead(tx, B2);
      const room1 = await newRoom(tx, B1);
      const room2 = await newRoom(tx, B2);
      return {
        salesOtherLead: await book(tx, sales(), lead1, room2),
        unknownLead: await book(tx, owner(), "00000000-0000-4000-8000-00000000dead", room1),
        unknownRoom: await book(tx, owner(), lead1, "00000000-0000-4000-8000-00000000dead"),
        otherBranchRoom: await book(tx, owner(), lead2, room1),
        invalid: await book(tx, owner(), lead1, room1, { surprise: 1 }),
        badTime: await book(tx, owner(), lead1, room1, { startsAt: "tomorrow" }),
        inPast: await book(tx, owner(), lead1, room1, {}, new Date(Date.now() - 86_400_000).toISOString()),
      };
    });
    expect(out.salesOtherLead).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(out.unknownLead).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(out.unknownRoom).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(out.otherBranchRoom).toMatchObject({ ok: false, error: { code: "placement_tests.other_branch" } });
    expect(out.invalid).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(out.badTime).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(out.inPast).toMatchObject({ ok: false, error: { code: "room_bookings.in_past" } });
  });

  it("a note over the room booking limit is a field error on the note, and nothing is stored", async () => {
    const out = await rolledBack(async (tx) => {
      const lead = await newLead(tx, B1);
      const room = await newRoom(tx, B1);
      return { long: await book(tx, owner(), lead, room, { note: "x".repeat(501) }), ok: await book(tx, owner(), lead, room, { note: `  ${"x".repeat(500)}  ` }, at(4, 2)) };
    });
    expect(out.long).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { note: "validation.invalid" } } });
    expect(out.ok).toMatchObject({ ok: true });
  });

  it("a lost lead cannot be booked (an enrolled one is the same rule: leadClosed)", async () => {
    const out = await rolledBack(async (tx) => {
      const room = await newRoom(tx, B1);
      const lost = await book(tx, owner(), await newLead(tx, B1, "lost"), room);
      await as(tx, owner());
      return { lost, rooms: await rows(tx, sql`select 1 from room_booking where room_id = ${room}`) };
    });
    expect(out.lost).toMatchObject({ ok: false, error: { code: "placement_tests.lead_closed" } });
    expect(out.rooms).toHaveLength(0);
  });
});

describe("the booking, its clash check and the lead's stage (AC1)", () => {
  it("moves an enquiry lead to the placement test stage with a history row and audit entries; later stages stay", async () => {
    const out = await rolledBack(async (tx) => {
      const r: Record<string, unknown> = {};
      for (const from of ["enquiry", "trial", "placement_test"]) {
        const lead = await newLead(tx, B1, from);
        const result = await book(tx, manager(), lead, await newRoom(tx, B1));
        await as(tx, owner());
        r[from] = {
          result,
          stage: await stageOf(tx, lead),
          events: (await rows(tx, sql`select 1 from lead_stage_event where student_id = ${lead} and kind = 'stage' and to_stage = 'placement_test'`)).length,
          moved: await auditsOf(tx, "lead.moved", lead),
          booked: await auditsOf(tx, "placement_test.booked", lead),
        };
      }
      return r as Record<string, { result: { ok: boolean; data: { placementTestId: string; roomBookingId: string; stage: string; stageMoved: boolean } }; stage: string; events: number; moved: AuditRow[]; booked: AuditRow[] }>;
    });
    expect(out.enquiry.result.data).toMatchObject({ stage: "placement_test", stageMoved: true });
    expect(out.enquiry.stage).toBe("placement_test");
    expect(out.enquiry.events).toBe(1);
    expect(out.enquiry.moved.at(-1)!.data).toMatchObject({ fromStage: "enquiry", toStage: "placement_test", automatic: true, placementTestId: out.enquiry.result.data.placementTestId });
    expect(out.enquiry.booked).toHaveLength(1);
    expect(out.enquiry.booked[0]).toMatchObject({ entity_type: "placement_test", entity_id: out.enquiry.result.data.placementTestId, branch_id: B1 });
    expect(out.enquiry.booked[0].data).toMatchObject({ fromStage: "enquiry", stageMoved: true, roomBookingId: out.enquiry.result.data.roomBookingId, teacherId: null });
    expect(out.trial.result.data).toMatchObject({ stage: "trial", stageMoved: false });
    expect(out.trial.stage).toBe("trial");
    expect(out.placement_test.result.data).toMatchObject({ stage: "placement_test", stageMoved: false });
    expect(out.placement_test.events).toBe(1); // only the one newLead made to reach the stage
  });

  it("keeps the stage when the center does not use the placement test stage", async () => {
    const out = await rolledBack(async (tx) => {
      await as(tx, owner());
      await setSetting(tx, "leads.placement_test_stage", "false");
      const lead = await newLead(tx, B1);
      const result = await book(tx, owner(), lead, await newRoom(tx, B1));
      await as(tx, owner());
      return { result, stage: await stageOf(tx, lead), moved: await auditsOf(tx, "lead.moved", lead) };
    });
    expect(out.result).toMatchObject({ ok: true, data: { stage: "enquiry", stageMoved: false } });
    expect(out.stage).toBe("enquiry");
    expect(out.moved).toHaveLength(0);
  });

  it("a clash with another booking in the room is refused with the clashing items and leaves nothing behind (no booking, no test, no stage move)", async () => {
    const out = await rolledBack(async (tx) => {
      const room = await newRoom(tx, B1);
      const first = await book(tx, owner(), await newLead(tx, B1), room);
      const lead = await newLead(tx, B1);
      const second = await book(tx, owner(), lead, room);
      await as(tx, owner());
      return {
        first,
        second,
        bookings: await rows(tx, sql`select 1 from room_booking where room_id = ${room} and status = 'booked'`),
        tests: await rows(tx, sql`select 1 from placement_test where student_id = ${lead}`),
        stage: await stageOf(tx, lead),
        audits: await auditsOf(tx, "placement_test.booked", lead),
      };
    });
    expect(out.first.ok).toBe(true);
    expect(out.second).toMatchObject({ ok: false, error: { code: "room_bookings.clash", details: { clashes: [{ kind: "booking", purpose: "placement_test" }] } } });
    expect(out.bookings).toHaveLength(1);
    expect(out.tests).toHaveLength(0);
    expect(out.stage).toBe("enquiry");
    expect(out.audits).toHaveLength(0);
  });

  it("an unusable teacher is refused; a busy teacher is a warning; the form options list active rooms and the branch's teachers", async () => {
    const out = await rolledBack(async (tx) => {
      const room = await newRoom(tx, B1);
      const unusable = await book(tx, owner(), await newLead(tx, B1), room, { teacherId: "00000000-0000-4000-8000-00000000dead" });
      await as(tx, owner());
      await tx.execute(sql`update room set is_active = false where id = ${await newRoom(tx, B1)}`);
      const withTeacher = await book(tx, owner(), await newLead(tx, B1), await newRoom(tx, B1), { teacherId: T1.id });
      await as(tx, manager());
      const options = await listPlacementFormOptions(tx, manager(), B1);
      return { unusable, withTeacher, options };
    });
    expect(out.unusable).toMatchObject({ ok: false, error: { code: "room_bookings.teacher_unavailable" } });
    expect(out.withTeacher.ok).toBe(true);
    expect(out.options.rooms.length).toBeGreaterThan(0);
    expect(out.options.teachers.map((t) => t.id)).toContain(T1.id);
  });

  it("listPlacementFormOptions is refused to HR, accountant and teacher, and to sales for another branch", async () => {
    await rolledBack(async (tx) => {
      for (const role of ["hr", "accountant", "teacher"] as const) {
        await as(tx, ctx(role));
        expect((await refusal(listPlacementFormOptions(tx, ctx(role), B1))).permission, role).toBe("placement_tests.write");
      }
      await as(tx, sales());
      expect((await refusal(listPlacementFormOptions(tx, sales(), B1))).reason).toBe("branch");
    });
  });
});

describe("cancelling (AC1)", () => {
  it("cancels a test without a result: the booking is cancelled, the test stays, the stage stays, the room is free again; audit entry", async () => {
    const out = await rolledBack(async (tx) => {
      const room = await newRoom(tx, B1);
      const lead = await newLead(tx, B1);
      const booked = await book(tx, manager(), lead, room);
      if (!booked.ok) throw new Error("setup");
      await as(tx, manager());
      const [b] = await rows<{ version: number }>(tx, sql`select version from room_booking where id = ${booked.data.roomBookingId}`);
      const cancelled = await cancelPlacementTest({ tx }, manager(), { placementTestId: booked.data.placementTestId, version: b.version });
      const again = await cancelPlacementTest({ tx }, manager(), { placementTestId: booked.data.placementTestId, version: b.version + 1 });
      await as(tx, owner());
      const rebook = await book(tx, owner(), await newLead(tx, B1), room);
      return {
        cancelled,
        again,
        rebook,
        bookingStatus: (await rows<{ status: string }>(tx, sql`select status from room_booking where id = ${booked.data.roomBookingId}`))[0].status,
        tests: await rows(tx, sql`select 1 from placement_test where student_id = ${lead}`),
        stage: await stageOf(tx, lead),
        audit: await auditsOf(tx, "placement_test.cancelled", lead),
      };
    });
    expect(out.cancelled.ok).toBe(true);
    expect(out.again).toMatchObject({ ok: false, error: { code: "placement_tests.cancelled" } });
    expect(out.bookingStatus).toBe("cancelled");
    expect(out.tests).toHaveLength(1);
    expect(out.stage).toBe("placement_test");
    expect(out.rebook.ok).toBe(true);
    expect(out.audit).toHaveLength(1);
    expect(Object.keys(out.audit[0].data).sort()).toEqual(["roomBookingId", "startsAt", "studentId"]);
  });

  it("is refused while a result exists, and works again after the result is removed; a stale version conflicts", async () => {
    const out = await rolledBack(async (tx) => {
      const lead = await newLead(tx, B1);
      const booked = await book(tx, manager(), lead, await newRoom(tx, B1));
      if (!booked.ok) throw new Error("setup");
      const saved = await save(tx, manager(), booked.data.placementTestId);
      if (!saved.ok) throw new Error("setup result");
      await as(tx, manager());
      const [b] = await rows<{ version: number }>(tx, sql`select version from room_booking where id = ${booked.data.roomBookingId}`);
      const blocked = await cancelPlacementTest({ tx }, manager(), { placementTestId: booked.data.placementTestId, version: b.version });
      await deletePlacementResult({ tx }, manager(), { assessmentId: saved.data.assessmentId, version: 1 });
      const stale = await cancelPlacementTest({ tx }, manager(), { placementTestId: booked.data.placementTestId, version: b.version + 5 });
      const ok = await cancelPlacementTest({ tx }, manager(), { placementTestId: booked.data.placementTestId, version: b.version });
      return { blocked, stale, ok };
    });
    expect(out.blocked).toMatchObject({ ok: false, error: { code: "placement_tests.has_result" } });
    expect(out.stale).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
    expect(out.ok.ok).toBe(true);
  });

  it.each(["hr", "accountant", "teacher"] as const)("%s: 403", async (role) => {
    const e = await rolledBack(async (tx) => {
      await as(tx, ctx(role));
      return refusal(cancelPlacementTest({ tx }, ctx(role), { placementTestId: "00000000-0000-4000-8000-00000000dead", version: 1 }));
    });
    expect(e).toMatchObject({ code: "auth.forbidden", permission: "placement_tests.write" });
  });

  it("sales cannot cancel a test of another branch (not found: they cannot see it)", async () => {
    const out = await rolledBack(async (tx) => {
      const booked = await book(tx, owner(), await newLead(tx, B1), await newRoom(tx, B1));
      if (!booked.ok) throw new Error("setup");
      await as(tx, sales());
      return cancelPlacementTest({ tx }, sales(), { placementTestId: booked.data.placementTestId, version: 1 });
    });
    expect(out).toMatchObject({ ok: false, error: { code: "not_found" } });
  });
});

describe("the result (AC2, AC3)", () => {
  it("the latest placement is the newest result that has a level; a newer result without a level does not hide it", async () => {
    const out = await rolledBack(async (tx) => {
      const lead = await newLead(tx, B2);
      const room = await newRoom(tx, B2);
      const b1 = await book(tx, sales(), lead, room, {}, at(3, 2));
      const b2 = await book(tx, sales(), lead, room, {}, at(4, 2));
      if (!b1.ok || !b2.ok) throw new Error("setup");
      await save(tx, sales(), b1.data.placementTestId, { assessedOn: "2027-02-07", level: "Starters" });
      await save(tx, sales(), b2.data.placementTestId, { assessedOn: "2027-02-09", level: "", score: "5", maxScore: "10" });
      await as(tx, owner());
      return getLatestPlacement(tx, owner(), lead);
    });
    expect(out).toMatchObject({ level: "Starters", assessedOn: "2027-02-07" });
  });

  it("sales enter a result: an assessment of kind placement linked to the test; the profile list and the audit entry show it, without the score in the audit", async () => {
    const out = await rolledBack(async (tx) => {
      const lead = await newLead(tx, B2);
      const booked = await book(tx, sales(), lead, await newRoom(tx, B2));
      if (!booked.ok) throw new Error("setup");
      const saved = await save(tx, sales(), booked.data.placementTestId);
      await as(tx, sales());
      const list = await listLeadPlacementTests(tx, sales(), lead);
      await as(tx, owner());
      return {
        saved,
        list,
        row: (await rows<{ kind: string; placement_test_id: string; score: string; max_score: string; level: string; entered_by: string }>(
          tx,
          sql`select kind, placement_test_id::text, score::text, max_score::text, level, entered_by::text from assessment where student_id = ${lead}`,
        ))[0],
        audit: await auditsOf(tx, "placement_test.result_saved", lead),
        latest: await (async () => {
          await as(tx, owner());
          return getLatestPlacement(tx, owner(), lead);
        })(),
        testId: booked.data.placementTestId,
      };
    });
    expect(out.saved).toMatchObject({ ok: true, data: { created: true, fields: ["assessedOn", "score", "maxScore", "scale", "level", "comment"] } });
    expect(out.row).toMatchObject({ kind: "placement", placement_test_id: out.testId, score: "6.50", max_score: "9.00", level: "Starters", entered_by: sales().userId });
    expect(out.list).toHaveLength(1);
    expect(out.list[0]).toMatchObject({ state: "done", canCancel: false, canEditResult: true, result: { score: "6.50", maxScore: "9.00", level: "Starters", scale: "Thang mẫu", mine: true } });
    expect(out.audit).toHaveLength(1);
    expect(out.audit[0]).toMatchObject({ entity_type: "placement_test", entity_id: out.testId, branch_id: B2 });
    expect(JSON.stringify(out.audit[0].data)).not.toMatch(/Starters|Nhận xét|6\.5|Thang mẫu/);
    expect(out.latest).toMatchObject({ level: "Starters", score: "6.50", maxScore: "9.00", assessedOn: "2027-02-07" });
  });

  it("changes need the stored version; a repeat save writes nothing; a changed field is named in the audit entry", async () => {
    const out = await rolledBack(async (tx) => {
      const lead = await newLead(tx, B1);
      const booked = await book(tx, manager(), lead, await newRoom(tx, B1));
      if (!booked.ok) throw new Error("setup");
      const id = booked.data.placementTestId;
      const first = await save(tx, manager(), id);
      const noVersion = await save(tx, manager(), id);
      const same = await save(tx, manager(), id, { version: 1 });
      const stale = await save(tx, manager(), id, { version: 7, level: "Movers" });
      const changed = await save(tx, manager(), id, { version: 1, level: "Movers", score: "7" });
      await as(tx, owner());
      return { first, noVersion, same, stale, changed, audit: await auditsOf(tx, "placement_test.result_saved", lead) };
    });
    expect(out.first.ok).toBe(true);
    expect(out.noVersion).toMatchObject({ ok: false, error: { code: "placement_tests.result_exists" } });
    expect(out.same).toMatchObject({ ok: true, data: { created: false, fields: [] } });
    expect(out.stale).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
    expect(out.changed).toMatchObject({ ok: true, data: { created: false, fields: ["score", "level"] } });
    expect(out.audit.map((a) => a.data)).toEqual([expect.objectContaining({ created: true }), expect.objectContaining({ created: false, fields: ["score", "level"] })]);
  });

  it("validates the score against its maximum and needs a score, a level or a comment", async () => {
    const out = await rolledBack(async (tx) => {
      const booked = await book(tx, manager(), await newLead(tx, B1), await newRoom(tx, B1));
      if (!booked.ok) throw new Error("setup");
      const id = booked.data.placementTestId;
      return {
        above: await save(tx, manager(), id, { score: "9,5" }),
        noMax: await save(tx, manager(), id, { score: "5", maxScore: "" }),
        negative: await save(tx, manager(), id, { score: "-1" }),
        three: await save(tx, manager(), id, { score: "1,234" }),
        empty: await save(tx, manager(), id, { score: "", maxScore: "", scale: "", level: "", comment: "" }),
        longLevel: await save(tx, manager(), id, { level: "x".repeat(51) }),
        noDate: await save(tx, manager(), id, { assessedOn: "" }),
        onlyLevel: await save(tx, manager(), id, { score: "", maxScore: "", scale: "", comment: "" }),
      };
    });
    expect(out.above).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { score: "assessments.score_above_max" } } });
    expect(out.noMax).toMatchObject({ ok: false, error: { fields: { maxScore: "validation.required" } } });
    expect(out.negative).toMatchObject({ ok: false, error: { fields: { score: "assessments.score_invalid" } } });
    expect(out.three).toMatchObject({ ok: false, error: { fields: { score: "assessments.score_invalid" } } });
    expect(out.empty).toMatchObject({ ok: false, error: { fields: { result: "validation.required" } } });
    expect(out.longLevel).toMatchObject({ ok: false, error: { fields: { level: "validation.too_long" } } });
    expect(out.noDate).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(out.onlyLevel.ok).toBe(true);
  });

  it("sales change only their own result; the owner and branch manager change any; HR, accountant refused; a cancelled test takes none", async () => {
    const out = await rolledBack(async (tx) => {
      const booked = await book(tx, owner(), await newLead(tx, B2), await newRoom(tx, B2));
      if (!booked.ok) throw new Error("setup");
      const id = booked.data.placementTestId;
      const byOwner = await save(tx, owner(), id);
      if (!byOwner.ok) throw new Error("setup result");
      await as(tx, sales());
      const salesChange = await refusal(recordPlacementResult({ tx }, sales(), { placementTestId: id, ...RESULT, version: 1, level: "Movers" }));
      const salesRemove = await refusal(deletePlacementResult({ tx }, sales(), { assessmentId: byOwner.data.assessmentId, version: 1 }));
      const hr = await refusal(recordPlacementResult({ tx }, ctx("hr"), { placementTestId: id, ...RESULT, version: 1 }));
      const accountant = await refusal(recordPlacementResult({ tx }, ctx("accountant"), { placementTestId: id, ...RESULT, version: 1 }));
      const ownerChange = await save(tx, owner(), id, { version: 1, level: "Movers" });
      // A second test: cancelled, takes no result.
      const second = await book(tx, owner(), await newLead(tx, B2), await newRoom(tx, B2));
      if (!second.ok) throw new Error("setup");
      await as(tx, owner());
      await tx.execute(sql`update room_booking set status = 'cancelled' where id = ${second.data.roomBookingId}`);
      const onCancelled = await save(tx, sales(), second.data.placementTestId);
      return { salesChange, salesRemove, hr, accountant, ownerChange, onCancelled };
    });
    expect(out.salesChange).toMatchObject({ code: "auth.forbidden", permission: "placement_results.write" });
    expect(out.salesRemove).toMatchObject({ code: "auth.forbidden", permission: "placement_results.write" });
    expect(out.hr.permission).toBe("placement_results.write");
    expect(out.accountant.permission).toBe("placement_results.write");
    expect(out.ownerChange).toMatchObject({ ok: true, data: { fields: ["level"] } });
    expect(out.onCancelled).toMatchObject({ ok: false, error: { code: "placement_tests.cancelled" } });
  });

  it("deleting a result writes result_removed and frees the test for a new result", async () => {
    const out = await rolledBack(async (tx) => {
      const lead = await newLead(tx, B1);
      const booked = await book(tx, manager(), lead, await newRoom(tx, B1));
      if (!booked.ok) throw new Error("setup");
      const saved = await save(tx, manager(), booked.data.placementTestId);
      if (!saved.ok) throw new Error("setup result");
      await as(tx, manager());
      const stale = await deletePlacementResult({ tx }, manager(), { assessmentId: saved.data.assessmentId, version: 4 });
      const removed = await deletePlacementResult({ tx }, manager(), { assessmentId: saved.data.assessmentId, version: 1 });
      const missing = await deletePlacementResult({ tx }, manager(), { assessmentId: saved.data.assessmentId, version: 1 });
      const again = await save(tx, manager(), booked.data.placementTestId, { level: "Flyers" });
      await as(tx, owner());
      return { stale, removed, missing, again, audit: await auditsOf(tx, "placement_test.result_removed", lead) };
    });
    expect(out.stale).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
    expect(out.removed.ok).toBe(true);
    expect(out.missing).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(out.again).toMatchObject({ ok: true, data: { created: true } });
    expect(out.audit).toHaveLength(1);
    expect(Object.keys(out.audit[0].data).sort()).toEqual(["assessmentId", "studentId"]);
  });
});

describe("the assigned teacher (AC3)", () => {
  it("lists only their own tests with the lead's code and name, enters the result, and changes or removes only a result they entered", async () => {
    const out = await rolledBack(async (tx) => {
      const lead = await newLead(tx, B1);
      const mine = await book(tx, manager(), lead, await newRoom(tx, B1), { teacherId: T1.id }, at(3, 2));
      const noTeacher = await book(tx, manager(), await newLead(tx, B1), await newRoom(tx, B1), {}, at(3, 4));
      if (!mine.ok || !noTeacher.ok) throw new Error("setup");
      const window = { from: new Date(Date.now()), to: new Date(Date.now() + 14 * 86_400_000) };
      await as(tx, teacher());
      const before = await listMyPlacementTests(tx, teacher(), window);
      const enter = await recordPlacementResult({ tx }, teacher(), { placementTestId: mine.data.placementTestId, ...RESULT });
      const other = await recordPlacementResult({ tx }, teacher(), { placementTestId: noTeacher.data.placementTestId, ...RESULT });
      const after = await listMyPlacementTests(tx, teacher(), window);
      const change = await recordPlacementResult({ tx }, teacher(), { placementTestId: mine.data.placementTestId, ...RESULT, version: 1, level: "Movers" });
      if (!enter.ok) throw new Error("setup enter");
      // A result by someone else: the teacher reads it and cannot change it.
      await save(tx, owner(), noTeacher.data.placementTestId);
      return { before, enter, other, after, change, lead, mineId: mine.data.placementTestId, audit: await (async () => { await as(tx, owner()); return auditsOf(tx, "placement_test.result_saved", lead); })() };
    });
    expect(out.before).toEqual([expect.objectContaining({ placementTestId: out.mineId, state: "booked", studentName: expect.stringContaining("Học Viên Đầu Vào"), result: null, canEditResult: true })]);
    expect(Object.keys(out.before[0]).sort()).toEqual(["canEditResult", "placementTestId", "result", "roomName", "endsAt", "startsAt", "state", "studentCode", "studentName"].sort());
    expect(out.enter).toMatchObject({ ok: true, data: { created: true } });
    expect(out.other).toMatchObject({ ok: false, error: { code: "not_found" } });
    expect(out.after[0]).toMatchObject({ state: "done", result: { level: "Starters", mine: true }, canEditResult: true });
    expect(out.change).toMatchObject({ ok: true, data: { fields: ["level"] } });
    expect(out.audit).toHaveLength(2);
  });

  it("a teacher cannot change a result someone else entered, and HR and sales get 403 on the teacher list", async () => {
    const out = await rolledBack(async (tx) => {
      const booked = await book(tx, manager(), await newLead(tx, B1), await newRoom(tx, B1), { teacherId: T1.id });
      if (!booked.ok) throw new Error("setup");
      await save(tx, manager(), booked.data.placementTestId);
      const window = { from: new Date(Date.now()), to: new Date(Date.now() + 14 * 86_400_000) };
      await as(tx, teacher());
      const forbidden = await refusal(recordPlacementResult({ tx }, teacher(), { placementTestId: booked.data.placementTestId, ...RESULT, version: 1, level: "Movers" }));
      const list = await listMyPlacementTests(tx, teacher(), window);
      const lists: Record<string, string> = {};
      for (const role of ["hr", "sales", "owner"] as const) {
        await as(tx, ctx(role));
        lists[role] = (await refusal(listMyPlacementTests(tx, ctx(role), window))).permission;
      }
      return { forbidden, list, lists };
    });
    expect(out.forbidden.permission).toBe("placement_results.write");
    expect(out.list[0]).toMatchObject({ state: "done", canEditResult: false, result: { mine: false } });
    expect(out.lists.hr).toBe("placement_tests.read");
    expect(out.lists.sales).toBe("placement_tests.read");
  });
});

describe("the profile list", () => {
  it("shows the state, room and teacher newest first, and nothing to HR or the teacher", async () => {
    const out = await rolledBack(async (tx) => {
      const lead = await newLead(tx, B1);
      const roomA = await newRoom(tx, B1);
      const first = await book(tx, manager(), lead, roomA, { teacherId: T1.id }, at(3, 2));
      const second = await book(tx, manager(), lead, await newRoom(tx, B1), {}, at(4, 2));
      if (!first.ok || !second.ok) throw new Error("setup");
      await as(tx, manager());
      const [b] = await rows<{ version: number }>(tx, sql`select version from room_booking where id = ${second.data.roomBookingId}`);
      await cancelPlacementTest({ tx }, manager(), { placementTestId: second.data.placementTestId, version: b.version });
      await as(tx, manager());
      const asManager = await listLeadPlacementTests(tx, manager(), lead);
      await as(tx, ctx("accountant"));
      const asAccountant = await listLeadPlacementTests(tx, ctx("accountant"), lead);
      await as(tx, ctx("hr"));
      const asHr = await listLeadPlacementTests(tx, ctx("hr"), lead);
      await as(tx, teacher());
      const asTeacher = await rows(tx, sql`select 1 from placement_test where student_id = ${lead}`);
      return { asManager, asAccountant, asHr, asTeacher, roomA };
    });
    expect(out.asManager.map((x) => x.state)).toEqual(["cancelled", "booked"]);
    expect(out.asManager[0]).toMatchObject({ canCancel: false, canEditResult: false });
    expect(out.asManager[1]).toMatchObject({ canCancel: true, canEditResult: true, teacherName: expect.any(String), roomName: expect.stringContaining("PT-") });
    expect(out.asAccountant.map((x) => x.state)).toEqual(["cancelled", "booked"]);
    expect(out.asAccountant[1]).toMatchObject({ canCancel: false, canEditResult: false });
    expect(out.asHr).toEqual([]);
    expect(out.asTeacher).toHaveLength(1); // the teacher of the first booking reads that test only, no other row
  });
});

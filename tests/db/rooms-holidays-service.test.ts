// Rooms and holiday calendar services (issue #35) as the APP role under row-level security:
// who manages rooms (owner, branch manager of the branch) and closures (center-wide: owner;
// branch: owner or its branch manager, defaults row 20), read-only roles refused with 403, a
// room of another branch answering 404, a room used by a class deactivated but never deleted,
// suggested public holidays added once, and the audit entries. Every case rolls back.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { addSuggestedHolidays, createHoliday, deleteHoliday, listHolidays, updateHoliday } from "@/features/holidays/service";
import { PUBLIC_HOLIDAY_KEYS, type PublicHolidayKey } from "@/features/holidays/suggestions";
import { createRoom, deleteRoom, listRooms, updateRoom } from "@/features/rooms/service";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const { rooms: seedRooms, holidays: seedHolidays, classes: seedClasses } = A.records.schedule;
const roomB1 = seedRooms.find((r) => r.branchId === B1)!;
const roomB2 = seedRooms.find((r) => r.branchId === B2)!;
const centerClosure = seedHolidays.find((h) => h.branchId === null)!;
const b2Closure = seedHolidays.find((h) => h.branchId === B2)!;
const READ_ONLY = ["sales", "accountant", "hr", "teacher"] as const;
const NAMES = Object.fromEntries(PUBLIC_HOLIDAY_KEYS.map((k) => [k, `Ngày lễ mẫu ${k}`])) as Record<PublicHolidayKey, string>;

function ctx(role: StaffRole, t = A): StaffContext {
  const u = t.users.find((x) => x.role === role)!;
  return { actorType: "user", tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}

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
type Entry = { action: string; branch_id: string | null; data: Record<string, unknown> };
const audits = (tx: Tx, type: "room" | "holiday", id: string) =>
  tx.execute(sql`select action, branch_id, data from audit_log where entity_type = ${type} and entity_id = ${id} order by id`) as unknown as Promise<Entry[]>;

const newRoom = { name: "Phòng Kiểm Thử", capacity: "14", equipmentNote: "Loa" };

describe("rooms", () => {
  it("the owner adds, edits, deactivates and deletes an unused room; each step is audited with ids and numbers only", async () => {
    const owner = ctx("owner");
    const seen = await rolledBack(owner, async (tx) => {
      const created = await createRoom({ tx }, owner, { ...newRoom, branchId: B2 });
      if (!created.ok) throw new Error(JSON.stringify(created));
      const id = created.data.id;
      const listed = (await listRooms(tx, owner, [B2])).find((r) => r.id === id)!;
      const edited = await updateRoom({ tx }, owner, { id, version: listed.version, name: "Phòng Kiểm Thử 2", capacity: 20, equipmentNote: "", isActive: false });
      const after = (await listRooms(tx, owner, [B2])).find((r) => r.id === id)!;
      const deleted = await deleteRoom({ tx }, owner, { id, version: after.version });
      const left = (await listRooms(tx, owner, [B2])).find((r) => r.id === id);
      return { listed, edited, after, deleted, left, audits: await audits(tx, "room", id) };
    });
    expect(seen.listed).toMatchObject({ name: "Phòng Kiểm Thử", capacity: 14, equipmentNote: "Loa", isActive: true, inUse: false, canEdit: true });
    expect(seen.edited).toEqual({ ok: true, data: expect.any(Object) });
    expect(seen.after).toMatchObject({ name: "Phòng Kiểm Thử 2", capacity: 20, equipmentNote: null, isActive: false });
    expect(seen.deleted).toMatchObject({ ok: true });
    expect(seen.left).toBeUndefined();
    expect(seen.audits).toEqual([
      { action: "room.created", branch_id: B2, data: { capacity: 14, isActive: true } },
      { action: "room.updated", branch_id: B2, data: { fields: ["name", "capacity", "equipmentNote", "isActive"], capacity: 20, isActive: false } },
      { action: "room.deleted", branch_id: B2, data: null },
    ]);
  });

  it("a branch manager manages rooms of their branch only: another branch's room is not found (404), adding there is refused (403)", async () => {
    const bm = ctx("branch_manager"); // branch 1
    const seen = await rolledBack(bm, async (tx) => {
      const created = await createRoom({ tx }, bm, { ...newRoom, branchId: B1 });
      const otherBranch = await refusal(createRoom({ tx }, bm, { ...newRoom, branchId: B2 }));
      const editOther = await updateRoom({ tx }, bm, { id: roomB2.id, version: 1, name: "X", capacity: 5, isActive: true });
      const deleteOther = await deleteRoom({ tx }, bm, { id: roomB2.id, version: 1 });
      const listed = await listRooms(tx, bm, [B1, B2]);
      return { created, otherBranch, editOther, deleteOther, listed };
    });
    expect(seen.created).toMatchObject({ ok: true });
    expect(seen.otherBranch).toMatchObject({ permission: "rooms.write", reason: "branch", branchId: B2 });
    expect(seen.editOther).toEqual({ ok: false, error: { code: "not_found" } });
    expect(seen.deleteOther).toEqual({ ok: false, error: { code: "not_found" } });
    // Asking for branch 2 in the list shows nothing of it.
    expect(new Set(seen.listed.map((r) => r.branchId))).toEqual(new Set([B1]));
  });

  it.each(READ_ONLY)("%s reads the rooms of their branches but every write is refused with 403", async (role) => {
    const c = ctx(role);
    const mine = c.branchIds[0];
    const room = seedRooms.find((r) => r.branchId === mine)!;
    const seen = await rolledBack(c, async (tx) => ({
      listed: await listRooms(tx, c, c.branchIds),
      create: await refusal(createRoom({ tx }, c, { ...newRoom, branchId: mine })),
      update: await refusal(updateRoom({ tx }, c, { id: room.id, version: 1, name: "X", capacity: 5, isActive: true })),
      remove: await refusal(deleteRoom({ tx }, c, { id: room.id, version: 1 })),
      count: (await tx.execute(sql`select count(*)::int as n from room where name = 'X'`)) as unknown as { n: number }[],
    }));
    expect(seen.listed.map((r) => r.id)).toContain(room.id);
    expect(seen.listed.every((r) => c.branchIds.includes(r.branchId) && !r.canEdit)).toBe(true);
    for (const e of [seen.create, seen.update, seen.remove]) expect(e).toMatchObject({ permission: "rooms.write", reason: "role" });
    expect(seen.count[0].n).toBe(0);
  });

  it("sales of branch 2 do not see branch 1's rooms", async () => {
    const sales = ctx("sales");
    const listed = await withTenant(sales, (tx) => listRooms(tx, sales, [B1, B2]), app.db);
    expect(listed.map((r) => r.id)).not.toContain(roomB1.id);
    expect(listed.map((r) => r.id)).toContain(roomB2.id);
  });

  it("a room used by a class can be deactivated but not deleted (rooms.in_use; the foreign key backs it up)", async () => {
    const owner = ctx("owner");
    const used = seedRooms.find((r) => seedClasses.some((c) => c.roomId === r.id))!;
    const seen = await rolledBack(owner, async (tx) => {
      const before = (await listRooms(tx, owner, [used.branchId])).find((r) => r.id === used.id)!;
      const deactivated = await updateRoom({ tx }, owner, { id: used.id, version: before.version, name: before.name, capacity: before.capacity, equipmentNote: before.equipmentNote, isActive: false });
      const after = (await listRooms(tx, owner, [used.branchId])).find((r) => r.id === used.id)!;
      const deleted = await deleteRoom({ tx }, owner, { id: used.id, version: after.version });
      const stillThere = (await tx.execute(sql`select count(*)::int as n from room where id = ${used.id}`)) as unknown as { n: number }[];
      const classKeeps = (await tx.execute(sql`select count(*)::int as n from class where room_id = ${used.id}`)) as unknown as { n: number }[];
      // The backstop: a direct delete is refused by the foreign key from class / class_session.
      await tx.execute(sql`savepoint direct`);
      let fk = "";
      try {
        await tx.execute(sql`delete from room where id = ${used.id}`);
      } catch (e) {
        const err = e as { cause?: { code?: string }; code?: string };
        fk = err.cause?.code ?? err.code ?? "";
      }
      await tx.execute(sql`rollback to savepoint direct`);
      return { before, deactivated, after, deleted, stillThere, classKeeps, fk };
    });
    expect(seen.before.inUse).toBe(true);
    expect(seen.deactivated).toMatchObject({ ok: true });
    expect(seen.after).toMatchObject({ isActive: false, inUse: true });
    expect(seen.deleted).toEqual({ ok: false, error: { code: "rooms.in_use" } });
    expect(seen.stillThere[0].n).toBe(1);
    expect(seen.classKeeps[0].n).toBeGreaterThan(0);
    expect(seen.fk).toBe("23503");
  });

  it("checks names (unique per branch), capacity (whole number above 0) and stale versions", async () => {
    const owner = ctx("owner");
    const seen = await rolledBack(owner, async (tx) => ({
      dup: await createRoom({ tx }, owner, { ...newRoom, name: ` ${roomB1.name} `, branchId: B1 }),
      sameNameOtherBranch: await createRoom({ tx }, owner, { ...newRoom, name: roomB1.name, branchId: B2 }),
      zero: await createRoom({ tx }, owner, { ...newRoom, capacity: "0", branchId: B1 }),
      fraction: await createRoom({ tx }, owner, { ...newRoom, capacity: "12.5", branchId: B1 }),
      emptyName: await createRoom({ tx }, owner, { ...newRoom, name: "  ", branchId: B1 }),
      stale: await updateRoom({ tx }, owner, { id: roomB1.id, version: 999, name: roomB1.name, capacity: 3, isActive: true }),
    }));
    expect(seen.dup).toEqual({ ok: false, error: { code: "rooms.name_taken", fields: { name: "rooms.name_taken" } } });
    expect(seen.sameNameOtherBranch).toMatchObject({ ok: true });
    expect(seen.zero).toEqual({ ok: false, error: { code: "validation.invalid", fields: { capacity: "validation.invalid" } } });
    expect(seen.fraction).toEqual({ ok: false, error: { code: "validation.invalid", fields: { capacity: "validation.invalid" } } });
    expect(seen.emptyName).toEqual({ ok: false, error: { code: "validation.invalid", fields: { name: "validation.invalid" } } });
    expect(seen.stale).toEqual({ ok: false, error: { code: "conflict.stale" } });
  });

  it("another center's room is not found", async () => {
    const owner = ctx("owner");
    const foreign = B.records.schedule.rooms[0];
    const seen = await rolledBack(owner, async (tx) => ({
      update: await updateRoom({ tx }, owner, { id: foreign.id, version: 1, name: "X", capacity: 5, isActive: true }),
      remove: await deleteRoom({ tx }, owner, { id: foreign.id, version: 1 }),
    }));
    expect(seen.update).toEqual({ ok: false, error: { code: "not_found" } });
    expect(seen.remove).toEqual({ ok: false, error: { code: "not_found" } });
  });
});

const closure = { name: "Nghỉ Kiểm Thử", startDate: "2027-02-05", endDate: "2027-02-12" };

describe("holiday calendar", () => {
  it("the owner adds a center-wide and a branch closure, edits and removes them; audited with dates and scope, never the name", async () => {
    const owner = ctx("owner");
    const seen = await rolledBack(owner, async (tx) => {
      const center = await createHoliday({ tx }, owner, { ...closure, branchId: null });
      const branch = await createHoliday({ tx }, owner, { ...closure, name: "Bảo trì", branchId: B1 });
      if (!center.ok || !branch.ok) throw new Error("not created");
      const list = await listHolidays(tx, owner, { year: 2027, branchIds: [B1, B2] });
      const row = list.find((h) => h.id === center.data.id)!;
      const edited = await updateHoliday({ tx }, owner, { ...closure, endDate: "2027-02-14", branchId: B2, id: row.id, version: row.version });
      const after = (await listHolidays(tx, owner, { year: 2027, branchIds: [B1, B2] })).find((h) => h.id === row.id)!;
      const removed = await deleteHoliday({ tx }, owner, { id: row.id, version: after.version });
      return { list, edited, removed, a1: await audits(tx, "holiday", center.data.id), a2: await audits(tx, "holiday", branch.data.id) };
    });
    expect(seen.list.map((h) => [h.name, h.branchId, h.canEdit])).toEqual([
      ["Bảo trì", B1, true],
      ["Nghỉ Kiểm Thử", null, true],
    ]);
    expect(seen.edited).toMatchObject({ ok: true });
    expect(seen.removed).toMatchObject({ ok: true });
    expect(seen.a1).toEqual([
      { action: "holiday.created", branch_id: null, data: { startDate: "2027-02-05", endDate: "2027-02-12", scope: "center", fromSuggestions: false } },
      { action: "holiday.updated", branch_id: B2, data: { fields: ["endDate", "scope"], startDate: "2027-02-05", endDate: "2027-02-14", scope: "branch" } },
      { action: "holiday.deleted", branch_id: B2, data: { startDate: "2027-02-05", endDate: "2027-02-14", scope: "branch" } },
    ]);
    expect(seen.a2).toEqual([
      { action: "holiday.created", branch_id: B1, data: { startDate: "2027-02-05", endDate: "2027-02-12", scope: "branch", fromSuggestions: false } },
    ]);
  });

  it("a branch manager adds closures for their own branch only; center-wide closures and other branches are refused (403)", async () => {
    const bm = ctx("branch_manager"); // branch 1
    const seen = await rolledBack(bm, async (tx) => {
      const own = await createHoliday({ tx }, bm, { ...closure, branchId: B1 });
      if (!own.ok) throw new Error(JSON.stringify(own));
      const list = await listHolidays(tx, bm, { year: 2027, branchIds: bm.branchIds });
      const mine = list.find((h) => h.id === own.data.id)!;
      return {
        mine,
        center: await refusal(createHoliday({ tx }, bm, { ...closure, branchId: null })),
        other: await refusal(createHoliday({ tx }, bm, { ...closure, branchId: B2 })),
        editCenter: await refusal(updateHoliday({ tx }, bm, { ...centerClosure, branchId: null, id: centerClosure.id, version: 1 })),
        deleteCenter: await refusal(deleteHoliday({ tx }, bm, { id: centerClosure.id, version: 1 })),
        editOther: await refusal(updateHoliday({ tx }, bm, { ...b2Closure, id: b2Closure.id, version: 1 })),
        deleteOther: await refusal(deleteHoliday({ tx }, bm, { id: b2Closure.id, version: 1 })),
        // Moving their own closure to the whole center is a center-wide write.
        toCenter: await refusal(updateHoliday({ tx }, bm, { ...closure, branchId: null, id: mine.id, version: mine.version })),
        // Moving their own closure to a branch they do not manage is a write at that branch.
        toOtherBranch: await refusal(updateHoliday({ tx }, bm, { ...closure, branchId: B2, id: mine.id, version: mine.version })),
        suggest: await refusal(addSuggestedHolidays({ tx }, bm, { year: 2027, keys: ["new_year"] }, NAMES)),
      };
    });
    expect(seen.mine).toMatchObject({ branchId: B1, canEdit: true });
    for (const e of [seen.center, seen.editCenter, seen.deleteCenter, seen.toCenter, seen.suggest]) {
      expect(e).toMatchObject({ permission: "center_holidays.write", reason: "role" });
    }
    for (const e of [seen.other, seen.editOther, seen.deleteOther, seen.toOtherBranch]) expect(e).toMatchObject({ permission: "holidays.write", reason: "branch", branchId: B2 });
  });

  it.each(READ_ONLY)("%s reads the calendar but adding, editing and removing closures is refused with 403", async (role) => {
    const c = ctx(role);
    const seen = await rolledBack(c, async (tx) => ({
      list: await listHolidays(tx, c, { year: 2026, branchIds: c.branchIds }),
      create: await refusal(createHoliday({ tx }, c, { ...closure, branchId: c.branchIds[0] })),
      update: await refusal(updateHoliday({ tx }, c, { ...centerClosure, branchId: null, id: centerClosure.id, version: 1 })),
      remove: await refusal(deleteHoliday({ tx }, c, { id: b2Closure.id, version: 1 })),
    }));
    expect(seen.list.map((h) => h.id)).toContain(centerClosure.id);
    expect(seen.list.every((h) => !h.canEdit)).toBe(true);
    for (const e of [seen.create, seen.update, seen.remove]) expect(e).toMatchObject({ permission: "holidays.write", reason: "role" });
  });

  it("the list shows center-wide closures plus those of the branches in scope", async () => {
    const bm = ctx("branch_manager");
    const sales = ctx("sales");
    const owner = ctx("owner");
    const ids = async (c: StaffContext, branchIds: string[]) =>
      (await withTenant(c, (tx) => listHolidays(tx, c, { year: 2026, branchIds }), app.db)).map((h) => h.id);
    expect(await ids(bm, [B1])).toEqual([centerClosure.id]);
    // A branch outside the user's list is ignored even when asked for.
    expect(await ids(bm, [B1, B2])).toEqual([centerClosure.id]);
    expect(await ids(sales, [B2])).toEqual([centerClosure.id, b2Closure.id]);
    expect(await ids(owner, [B1])).toEqual([centerClosure.id]);
    expect(await ids(owner, [B1, B2])).toEqual([centerClosure.id, b2Closure.id]);
    expect(await ids(owner, [])).toEqual([centerClosure.id]);
    // Another year has none of them.
    expect(await withTenant(owner, (tx) => listHolidays(tx, owner, { year: 2030, branchIds: [B1, B2] }), app.db)).toEqual([]);
  });

  it("refuses an end before the start and a closure longer than a year", async () => {
    const owner = ctx("owner");
    const seen = await rolledBack(owner, async (tx) => ({
      reversed: await createHoliday({ tx }, owner, { ...closure, startDate: "2027-02-12", endDate: "2027-02-05", branchId: null }),
      long: await createHoliday({ tx }, owner, { ...closure, startDate: "2027-01-01", endDate: "2028-02-01", branchId: null }),
      badDate: await createHoliday({ tx }, owner, { ...closure, startDate: "2027-02-30", branchId: null }),
    }));
    expect(seen.reversed).toEqual({ ok: false, error: { code: "holidays.end_before_start", fields: { endDate: "holidays.end_before_start" } } });
    expect(seen.long).toEqual({ ok: false, error: { code: "holidays.too_long", fields: { endDate: "holidays.too_long" } } });
    expect(seen.badDate).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { startDate: "validation.invalid" } } });
  });

  it("the owner adds the ticked public holidays center-wide in one step; a repeat skips them", async () => {
    const owner = ctx("owner");
    const seen = await rolledBack(owner, async (tx) => {
      // A closure already covering 2/9 makes that suggestion a duplicate.
      await createHoliday({ tx }, owner, { name: "Nghỉ Quốc khánh", startDate: "2027-09-01", endDate: "2027-09-03", branchId: null });
      const first = await addSuggestedHolidays({ tx }, owner, { year: 2027, keys: ["new_year", "labour_day", "national_day"] }, NAMES);
      const again = await addSuggestedHolidays({ tx }, owner, { year: 2027, keys: ["new_year", "labour_day"] }, NAMES);
      const list = await listHolidays(tx, owner, { year: 2027, branchIds: [B1, B2] });
      const entries = (await tx.execute(sql`select data from audit_log where action = 'holiday.created' and (data->>'fromSuggestions')::boolean order by id`)) as unknown as { data: Record<string, unknown> }[];
      return { first, again, list, entries };
    });
    expect(seen.first).toEqual({ ok: true, data: { added: 2, skipped: 1 } });
    expect(seen.again).toEqual({ ok: true, data: { added: 0, skipped: 2 } });
    expect(seen.list.map((h) => [h.name, h.startDate, h.branchId])).toEqual([
      [NAMES.new_year, "2027-01-01", null],
      [NAMES.labour_day, "2027-05-01", null],
      ["Nghỉ Quốc khánh", "2027-09-01", null],
    ]);
    expect(seen.entries.map((e) => e.data)).toEqual([
      { startDate: "2027-01-01", endDate: "2027-01-01", scope: "center", fromSuggestions: true },
      { startDate: "2027-05-01", endDate: "2027-05-01", scope: "center", fromSuggestions: true },
    ]);
  });

  it("nothing is added without a choice, and unknown keys are refused", async () => {
    const owner = ctx("owner");
    const seen = await rolledBack(owner, async (tx) => ({
      none: await addSuggestedHolidays({ tx }, owner, { year: 2027, keys: [] }, NAMES),
      lunar: await addSuggestedHolidays({ tx }, owner, { year: 2027, keys: ["tet"] }, NAMES),
      count: (await tx.execute(sql`select count(*)::int as n from holiday where start_date >= '2027-01-01'`)) as unknown as { n: number }[],
    }));
    expect(seen.none).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(seen.lunar).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    expect(seen.count[0].n).toBe(0);
  });
});

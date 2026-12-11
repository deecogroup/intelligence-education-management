import { describe, expect, it } from "vitest";
import type { Tx } from "@/db";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { addSchema, addSession, cancelSchema, cancelSession, moveSchema, moveSession, previewSessionChange } from "./session-changes";

// One-off session changes (#101): who may call the service (AC6) and what its input accepts. The
// service refuses by role before it touches the database, so these cases need no connection; the
// rest (locks, refusals, clashes, log rows, audit) is in tests/db/session-changes-service.test.ts.
const ID = "00000000-0000-4000-8000-0000000f0001";
const CLASS = "00000000-0000-4000-8000-0000000c0001";
const BRANCH = "00000000-0000-4000-8000-0000000b0001";
const ctx = (role: PermissionContext["role"]): PermissionContext =>
  ({ actorType: "user", tenantId: "00000000-0000-4000-8000-000000000001", userId: "00000000-0000-4000-8000-0000000a0001", role, branchIds: [BRANCH] }) as PermissionContext;
const deps = { tx: {} as Tx };
const times = { startsAt: "2027-03-01T11:00:00Z", endsAt: "2027-03-01T12:30:00Z" };
const move = { id: ID, version: 1, ...times, roomId: null, teacherId: null };
const cancel = { id: ID, version: 1, reasonCode: "other" };
const add = { classId: CLASS, ...times };

describe("who may change a session (AC6)", () => {
  for (const role of ["hr", "accountant", "teacher"] as const) {
    it(`${role} is refused by every entry point (403)`, async () => {
      await expect(moveSession(deps, ctx(role), move)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(cancelSession(deps, ctx(role), cancel)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(addSession(deps, ctx(role), add)).rejects.toBeInstanceOf(ForbiddenError);
      await expect(previewSessionChange(deps.tx, ctx(role), { action: "add", ...add })).rejects.toBeInstanceOf(ForbiddenError);
    });
  }
});

describe("input", () => {
  it("accepts a move and keeps UTC instants as dates", () => {
    const parsed = moveSchema.parse(move);
    expect(parsed.startsAt.toISOString()).toBe("2027-03-01T11:00:00.000Z");
  });

  it("refuses an end that is not after the start, and a session longer than 24 hours", () => {
    expect(moveSchema.safeParse({ ...move, endsAt: move.startsAt }).success).toBe(false);
    expect(moveSchema.safeParse({ ...move, endsAt: "2027-03-01T10:00:00Z" }).success).toBe(false);
    expect(addSchema.safeParse({ ...add, endsAt: "2027-03-02T11:00:01Z" }).success).toBe(false);
    expect(addSchema.safeParse({ ...add, endsAt: "2027-03-02T11:00:00Z" }).success).toBe(true);
  });

  it("needs a version for a move and a cancel, and ignores nothing unknown", () => {
    expect(moveSchema.safeParse({ ...move, version: undefined }).success).toBe(false);
    expect(cancelSchema.safeParse({ ...cancel, version: undefined }).success).toBe(false);
    expect(cancelSchema.safeParse({ ...cancel, extra: 1 }).success).toBe(false);
  });

  it("needs a reason from the list for a cancel; it is optional for a move and an add", () => {
    expect(cancelSchema.safeParse({ id: ID, version: 1 }).success).toBe(false);
    expect(cancelSchema.safeParse({ ...cancel, reasonCode: "bored" }).success).toBe(false);
    expect(moveSchema.safeParse(move).success).toBe(true);
    expect(addSchema.safeParse(add).success).toBe(true);
    expect(addSchema.safeParse({ ...add, reasonCode: "bored" }).success).toBe(false);
  });

  it("adds a replacement unless the planner unticks it (AC2)", () => {
    expect(cancelSchema.parse(cancel).addReplacement).toBe(true);
    expect(cancelSchema.parse({ ...cancel, addReplacement: false }).addReplacement).toBe(false);
  });

  it("trims the note, turns an empty note into nothing and refuses more than 500 characters", () => {
    expect(cancelSchema.parse({ ...cancel, reasonNote: "  Giáo viên ốm  " }).reasonNote).toBe("Giáo viên ốm");
    expect(cancelSchema.parse({ ...cancel, reasonNote: "   " }).reasonNote).toBeNull();
    expect(cancelSchema.parse(cancel).reasonNote).toBeNull();
    expect(cancelSchema.safeParse({ ...cancel, reasonNote: "a".repeat(501) }).success).toBe(false);
    expect(cancelSchema.safeParse({ ...cancel, reasonNote: "a".repeat(500) }).success).toBe(true);
  });

  it("refuses an instant without a zone offset", () => {
    expect(moveSchema.safeParse({ ...move, startsAt: "2027-03-01T18:00:00" }).success).toBe(false);
    expect(moveSchema.safeParse({ ...move, startsAt: "2027-03-01T18:00:00+07:00", endsAt: "2027-03-01T19:30:00+07:00" }).success).toBe(true);
  });
});

describe("answers a bad request before reading anything", () => {
  it("validation.invalid with the field for a bad move", async () => {
    const r = await moveSession(deps, ctx("owner"), { ...move, endsAt: move.startsAt });
    expect(r).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { endsAt: "validation.invalid" } } });
  });
  it("validation.invalid for a cancel without a reason", async () => {
    const r = await cancelSession(deps, ctx("branch_manager"), { id: ID, version: 1 });
    expect(r).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { reasonCode: "validation.invalid" } } });
  });
  it("validation.invalid for a preview without an action", async () => {
    expect(await previewSessionChange(deps.tx, ctx("owner"), { id: ID })).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
  });
});

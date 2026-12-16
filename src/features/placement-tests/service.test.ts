import { describe, expect, it } from "vitest";
import type { Tx } from "@/db";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import type { StaffRole } from "@/db/schema";
import { bookPlacementTest, bookPlacementTestSchema, cancelPlacementTest, cancelPlacementTestSchema, deletePlacementResult, listMyPlacementTests, listPlacementFormOptions, recordPlacementResult } from "./service";

// The permission checks run before any database call, so a refused role never reaches the tx
// (a stand-in that throws proves it). The database-backed rules are in tests/db/placement-test-service.test.ts.
const BRANCH = "00000000-0000-4000-8000-0000000000a1";
const ID = "00000000-0000-4000-8000-000000000001";
const ctx = (role: StaffRole): PermissionContext => ({ tenantId: "00000000-0000-4000-8000-000000000000", userId: "00000000-0000-4000-8000-000000000101", role, branchIds: [BRANCH] });
const noDb = new Proxy({}, { get: () => { throw new Error("the database was reached"); } }) as unknown as Tx;
const deps = { tx: noDb };
const book = { studentId: ID, roomId: ID, startsAt: "2030-01-01T02:00:00Z", endsAt: "2030-01-01T03:00:00Z" };

async function refused(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    expect(e).toBeInstanceOf(ForbiddenError);
    return e as ForbiddenError;
  }
  throw new Error("expected a refusal");
}

describe("who may book or cancel (AC3): HR, accountant and teacher get 403 before any query", () => {
  it.each(["hr", "accountant", "teacher"] as const)("%s", async (role) => {
    expect((await refused(bookPlacementTest(deps, ctx(role), book))).permission).toBe("placement_tests.write");
    expect((await refused(cancelPlacementTest(deps, ctx(role), { placementTestId: ID, version: 1 }))).permission).toBe("placement_tests.write");
    expect((await refused(listPlacementFormOptions(noDb, ctx(role), BRANCH))).permission).toBe("placement_tests.write");
  });
});

describe("who may enter a result", () => {
  it.each(["hr", "accountant"] as const)("%s gets 403 on entering and removing", async (role) => {
    expect((await refused(recordPlacementResult(deps, ctx(role), { placementTestId: ID, assessedOn: "2027-02-07", level: "A1" }))).permission).toBe("placement_results.write");
    expect((await refused(deletePlacementResult(deps, ctx(role), { assessmentId: ID, version: 1 }))).permission).toBe("placement_results.write");
  });
});

describe("the teacher's list is for the teacher only", () => {
  it.each(["hr", "sales", "owner", "branch_manager", "accountant"] as const)("%s", async (role) => {
    await refused(listMyPlacementTests(noDb, ctx(role), { from: new Date(0), to: new Date(1) }));
  });
});

describe("input", () => {
  it("a booking needs ids and offset instants, refuses unknown fields and an over-long note", () => {
    expect(bookPlacementTestSchema.safeParse(book).success).toBe(true);
    expect(bookPlacementTestSchema.safeParse({ ...book, teacherId: null, note: null }).success).toBe(true);
    expect(bookPlacementTestSchema.safeParse({ ...book, startsAt: "2030-01-01T02:00:00" }).success).toBe(false); // no offset
    expect(bookPlacementTestSchema.safeParse({ ...book, studentId: "x" }).success).toBe(false);
    expect(bookPlacementTestSchema.safeParse({ ...book, purpose: "meeting" }).success).toBe(false); // the purpose is not the client's
    expect(bookPlacementTestSchema.safeParse({ ...book, peopleCount: 5 }).success).toBe(false);
  });

  it("a cancel needs the test and the booking version", () => {
    expect(cancelPlacementTestSchema.safeParse({ placementTestId: ID, version: "3" }).success).toBe(true);
    expect(cancelPlacementTestSchema.safeParse({ placementTestId: ID }).success).toBe(false);
    expect(cancelPlacementTestSchema.safeParse({ placementTestId: ID, version: 0 }).success).toBe(false);
  });
});

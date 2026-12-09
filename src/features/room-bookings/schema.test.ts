import { describe, expect, it } from "vitest";
import { MAX_BOOKING_MS, roomBookingCancelSchema, roomBookingInputSchema, roomBookingUpdateSchema, roomCalendarInputSchema } from "./schema";

const ID = "00000000-0000-4000-8000-000000000001";
const base = {
  branchId: ID,
  roomId: ID,
  startsAt: "2027-02-03T02:00:00.000Z",
  endsAt: "2027-02-03T03:00:00.000Z",
  purpose: "meeting",
  peopleCount: 5,
};
const bad = (over: Record<string, unknown>) => !roomBookingInputSchema.safeParse({ ...base, ...over }).success;

describe("room booking input (#107)", () => {
  it("accepts a booking; the teacher defaults to none; the note is trimmed and empty becomes null", () => {
    const r = roomBookingInputSchema.parse({ ...base, note: "  Ghi chú (mẫu)  " });
    expect(r).toMatchObject({ teacherId: null, note: "Ghi chú (mẫu)", peopleCount: 5 });
    expect(r.startsAt).toBeInstanceOf(Date);
    expect(roomBookingInputSchema.parse({ ...base, note: "   " }).note).toBeNull();
    expect(roomBookingInputSchema.parse({ ...base, note: null }).note).toBeNull();
  });

  it("reads the head count from a form string, whole numbers 1 to 500 only", () => {
    expect(roomBookingInputSchema.parse({ ...base, peopleCount: " 12 " }).peopleCount).toBe(12);
    expect(roomBookingInputSchema.parse({ ...base, peopleCount: 500 }).peopleCount).toBe(500);
    for (const n of [0, 501, 1.5, "12.5", "12,5", "abc", "", -1]) expect(bad({ peopleCount: n }), String(n)).toBe(true);
  });

  it("needs the end after the start and at most 24 hours; the error is on endsAt", () => {
    expect(bad({ startsAt: base.endsAt, endsAt: base.startsAt })).toBe(true);
    expect(bad({ endsAt: base.startsAt })).toBe(true);
    const start = Date.parse(base.startsAt);
    expect(bad({ endsAt: new Date(start + MAX_BOOKING_MS).toISOString() })).toBe(false);
    expect(bad({ endsAt: new Date(start + MAX_BOOKING_MS + 60_000).toISOString() })).toBe(true);
    const r = roomBookingInputSchema.safeParse({ ...base, endsAt: base.startsAt });
    expect(!r.success && r.error.issues[0].path).toEqual(["endsAt"]);
  });

  it("refuses a note over 500 characters, an unknown purpose, a time without a zone and unknown keys", () => {
    expect(bad({ note: "x".repeat(501) })).toBe(true);
    expect(bad({ note: "x".repeat(500) })).toBe(false);
    expect(bad({ purpose: "party" })).toBe(true);
    expect(bad({ startsAt: "2027-02-03T09:00" })).toBe(true);
    expect(bad({ tenantId: ID })).toBe(true);
    expect(bad({ createdBy: ID })).toBe(true);
  });

  it("an update has no branch (it never changes) and needs a version", () => {
    const rest: Record<string, unknown> = { ...base };
    delete rest.branchId;
    expect(roomBookingUpdateSchema.safeParse({ ...rest, id: ID, version: "2", teacherId: null, note: null }).success).toBe(true);
    expect(roomBookingUpdateSchema.safeParse({ ...base, id: ID, version: 1 }).success).toBe(false);
    expect(roomBookingUpdateSchema.safeParse({ ...rest, id: ID }).success).toBe(false);
  });

  it("cancel and calendar inputs are strict", () => {
    expect(roomBookingCancelSchema.safeParse({ id: ID, version: 1 }).success).toBe(true);
    expect(roomBookingCancelSchema.safeParse({ id: ID, version: 0 }).success).toBe(false);
    expect(roomCalendarInputSchema.safeParse({ branchId: ID, weekStart: "2027-02-01" }).success).toBe(true);
    expect(roomCalendarInputSchema.safeParse({ branchId: ID, weekStart: "01/02/2027" }).success).toBe(false);
    expect(roomCalendarInputSchema.safeParse({ branchId: ID, weekStart: "2027-02-01", tenantId: ID }).success).toBe(false);
  });
});

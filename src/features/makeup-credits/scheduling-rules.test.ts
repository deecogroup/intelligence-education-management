import { describe, expect, it } from "vitest";
import { clashDecision, endFromLength, makeupDoneKey, reminderSendAt, searchWindow, separateLengthOk } from "./scheduling-rules";
import { scheduleMakeupSchema } from "./scheduling-schema";

const at = (s: string) => new Date(s);

describe("make-up scheduling rules (#126)", () => {
  it("chooses the done message by confirmation and reminder (#422)", () => {
    expect(makeupDoneKey({ confirmation: "queued", reminderQueued: true })).toBe("done.queued");
    expect(makeupDoneKey({ confirmation: "queued", reminderQueued: false })).toBe("done.queuedNoReminder");
    expect(makeupDoneKey({ confirmation: "no_consent", reminderQueued: false })).toBe("done.no_consent");
    expect(makeupDoneKey({ confirmation: "not_sent", reminderQueued: false })).toBe("done.not_sent");
  });

  it("searches today for the setting's number of days", () => {
    expect(searchWindow("2027-03-01", 28)).toEqual({ from: "2027-03-01", to: "2027-03-28" });
    expect(searchWindow("2027-02-20", 14)).toEqual({ from: "2027-02-20", to: "2027-03-05" });
    expect(searchWindow("2027-03-01", 0)).toEqual({ from: "2027-03-01", to: "2027-03-01" });
  });

  it("sends the reminder 24 hours before, none when booked less than an hour before that", () => {
    const start = at("2027-03-10T10:00:00Z");
    expect(reminderSendAt(start, 24, at("2027-03-05T00:00:00Z"))?.toISOString()).toBe("2027-03-09T10:00:00.000Z");
    // 2 hours before the reminder moment: kept.
    expect(reminderSendAt(start, 24, at("2027-03-09T08:00:00Z"))?.toISOString()).toBe("2027-03-09T10:00:00.000Z");
    // Exactly one hour before it, or later: none.
    expect(reminderSendAt(start, 24, at("2027-03-09T09:00:00Z"))).toBeNull();
    expect(reminderSendAt(start, 24, at("2027-03-09T09:30:00Z"))).toBeNull();
    expect(reminderSendAt(start, 24, at("2027-03-10T08:00:00Z"))).toBeNull();
    // The hours come from the setting.
    expect(reminderSendAt(start, 2, at("2027-03-10T05:00:00Z"))?.toISOString()).toBe("2027-03-10T08:00:00.000Z");
  });

  it("allows a separate lesson of 15 minutes to 4 hours", () => {
    const start = at("2027-03-10T10:00:00Z");
    expect(separateLengthOk(start, endFromLength(start, 14))).toBe(false);
    expect(separateLengthOk(start, endFromLength(start, 15))).toBe(true);
    expect(separateLengthOk(start, endFromLength(start, 90))).toBe(true);
    expect(separateLengthOk(start, endFromLength(start, 240))).toBe(true);
    expect(separateLengthOk(start, endFromLength(start, 241))).toBe(false);
    expect(separateLengthOk(start, start)).toBe(false);
    expect(separateLengthOk(start, at("2027-03-10T09:00:00Z"))).toBe(false);
  });

  it("stops a clash without an override, and an override by a role that may not give one", () => {
    expect(clashDecision({ needsOverride: false, canOverride: false }, false)).toBe("ok");
    expect(clashDecision({ needsOverride: true, canOverride: true }, false)).toBe("needs_override");
    expect(clashDecision({ needsOverride: true, canOverride: false }, false)).toBe("needs_override");
    expect(clashDecision({ needsOverride: true, canOverride: true }, true)).toBe("ok");
    expect(clashDecision({ needsOverride: true, canOverride: false }, true)).toBe("not_allowed");
  });
});

describe("scheduleMakeupSchema (#126)", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const base = { creditId: id, version: 1 };

  it("takes a session target and defaults the confirmation to on", () => {
    const r = scheduleMakeupSchema.parse({ ...base, target: { kind: "session", classSessionId: id } });
    expect(r.sendConfirmation).toBe(true);
  });

  it("takes a separate target with times and refuses unknown fields", () => {
    const target = { kind: "separate", roomId: id, teacherId: id, startsAt: "2027-03-10T10:00:00Z", endsAt: "2027-03-10T11:00:00Z" };
    expect(scheduleMakeupSchema.safeParse({ ...base, target }).success).toBe(true);
    expect(scheduleMakeupSchema.safeParse({ ...base, target: { ...target, extra: 1 } }).success).toBe(false);
    expect(scheduleMakeupSchema.safeParse({ ...base, target: { kind: "separate", roomId: id } }).success).toBe(false);
    // Joining a separate lesson someone else booked (#422 item 4): only its id.
    expect(scheduleMakeupSchema.safeParse({ ...base, target: { kind: "shared", roomBookingId: id } }).success).toBe(true);
    expect(scheduleMakeupSchema.safeParse({ ...base, target: { kind: "shared" } }).success).toBe(false);
    expect(scheduleMakeupSchema.safeParse({ ...base, target: { kind: "shared", roomBookingId: id, roomId: id } }).success).toBe(false);
    expect(scheduleMakeupSchema.safeParse({ ...base, target: { kind: "session", classSessionId: id }, other: 1 }).success).toBe(false);
  });

  it("checks the version and the reason codes", () => {
    const target = { kind: "session", classSessionId: id };
    expect(scheduleMakeupSchema.safeParse({ creditId: id, version: 0, target }).success).toBe(false);
    expect(scheduleMakeupSchema.safeParse({ ...base, target: { ...target, reasonCode: "nope" } }).success).toBe(false);
    expect(scheduleMakeupSchema.safeParse({ ...base, target: { ...target, reasonCode: "manager_decision" } }).success).toBe(true);
    expect(scheduleMakeupSchema.safeParse({ ...base, target, clashOverride: { reasonCode: "other" } }).success).toBe(true);
    expect(scheduleMakeupSchema.safeParse({ ...base, target, clashOverride: { reasonCode: "nope" } }).success).toBe(false);
  });
});

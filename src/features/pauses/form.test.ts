import { describe, expect, it } from "vitest";
import { changePauseEndSchema, needsOwner, parsePauseDraft, pauseEffect, pauseEnrolmentSchema } from "./form";

const rules = { maxDays: 60, isOwner: false };
const draft = { startsOn: "01/02/2027", endsOn: "10/02/2027", reason: "Về quê" };

describe("parsePauseDraft", () => {
  it("parses a good draft and counts both days", () => {
    expect(parsePauseDraft(draft, rules)).toEqual({ ok: true, startsOn: "2027-02-01", endsOn: "2027-02-10", reason: "Về quê", days: 10 });
  });
  it("needs both dates and a reason", () => {
    const r = parsePauseDraft({ startsOn: "", endsOn: "", reason: "  " }, rules);
    expect(r).toMatchObject({ ok: false, fields: { startsOn: { code: "validation.required" }, endsOn: { code: "validation.required" }, reason: { code: "pause.reason_required" } } });
  });
  it("refuses an end before the start and an impossible date", () => {
    expect(parsePauseDraft({ ...draft, endsOn: "31/01/2027" }, rules)).toMatchObject({ ok: false, fields: { endsOn: { code: "pause.end_before_start" } } });
    expect(parsePauseDraft({ ...draft, startsOn: "31/02/2027" }, rules)).toMatchObject({ ok: false, fields: { startsOn: { code: "pause.invalid_date" } } });
  });
  it("a branch manager may pause up to the limit, not beyond; the owner may", () => {
    expect(parsePauseDraft({ ...draft, endsOn: "31/03/2027" }, rules)).toMatchObject({ ok: true, days: 59 });
    expect(parsePauseDraft({ ...draft, endsOn: "02/04/2027" }, rules)).toMatchObject({ ok: false, fields: { endsOn: { code: "pause.owner_required", meta: { maxDays: 60 } } } });
    expect(parsePauseDraft({ ...draft, endsOn: "02/04/2027" }, { ...rules, isOwner: true })).toMatchObject({ ok: true, days: 61 });
  });
  it("a reason over 500 characters is too long", () => {
    expect(parsePauseDraft({ ...draft, reason: "a".repeat(501) }, rules)).toMatchObject({ ok: false, fields: { reason: { code: "validation.too_long" } } });
  });
});

describe("needsOwner", () => {
  it("is true only past the limit and for a non-owner", () => {
    expect(needsOwner(60, 60, false)).toBe(false);
    expect(needsOwner(61, 60, false)).toBe(true);
    expect(needsOwner(400, 60, true)).toBe(false);
  });
});

describe("schemas", () => {
  const id = "11111111-1111-4111-8111-111111111111";
  it("reject unknown keys such as a tenant or a role", () => {
    expect(pauseEnrolmentSchema.safeParse({ enrolmentId: id, startsOn: "2027-02-01", endsOn: "2027-02-02", reason: "x", tenantId: id }).success).toBe(false);
    expect(changePauseEndSchema.safeParse({ pauseId: id, endsOn: "2027-02-02", version: 1, role: "owner" }).success).toBe(false);
  });
  it("accept a well-formed request", () => {
    expect(pauseEnrolmentSchema.safeParse({ enrolmentId: id, startsOn: "2027-02-01", endsOn: "2027-02-02", reason: "x" }).success).toBe(true);
    expect(changePauseEndSchema.safeParse({ pauseId: id, endsOn: "2027-02-30", version: 1 }).success).toBe(false);
  });
});

describe("pauseEffect", () => {
  const base = { billingUnit: "months" as const, extendMonthCourses: true, plannedEnd: "2027-03-31", days: 10, sessionsLeft: 12 };
  it("freezes the sessions of a course sold by sessions", () => {
    expect(pauseEffect({ ...base, billingUnit: "sessions" })).toEqual({ kind: "sessions", left: 12 });
  });
  it("moves the end of a month course by the length of the pause", () => {
    expect(pauseEffect(base)).toEqual({ kind: "months_moved", from: "2027-03-31", to: "2027-04-10", days: 10 });
  });
  it("keeps the end when the setting is off, and says so when there is no end", () => {
    expect(pauseEffect({ ...base, extendMonthCourses: false })).toEqual({ kind: "months_fixed", end: "2027-03-31" });
    expect(pauseEffect({ ...base, plannedEnd: null })).toEqual({ kind: "months_unknown" });
  });
});

import { describe, expect, it } from "vitest";
import { decideNextStep, type DecisionFacts } from "./decide";
import type { AbsenceCandidate, AbsenceDraft } from "./types";

// Every row of the table of ADR 0030 §4 that is decided before the database is asked (made-up data).
const now = new Date("2027-01-04T01:00:00Z");
const kid = (studentId: string, over: Partial<AbsenceCandidate> = {}): AbsenceCandidate => ({
  studentId,
  branchId: "b",
  fullName: `Học viên ${studentId} (Mẫu)`,
  messagesConsent: true,
  dataUseConsent: true,
  sessionStarts: [new Date("2027-01-03T03:00:00Z"), new Date("2027-01-04T03:00:00Z")],
  ...over,
});
const facts = (over: Partial<DecisionFacts> = {}): DecisionFacts => ({ candidates: [kid("a")], followUpsAsked: 0, maxFollowUps: 2, today: "2027-01-04", maxDaysAhead: 30, now, ...over });
const full: AbsenceDraft & { studentId: string } = { studentId: "a", fromDate: "2027-01-05", toDate: "2027-01-06", reason: "sick" };

describe("decideNextStep", () => {
  it("records when child, dates and reason are known, also without any consent", () => {
    expect(decideNextStep(full, facts({ candidates: [kid("a", { messagesConsent: false })], followUpsAsked: 2 }))).toEqual({
      kind: "record",
      studentId: "a",
      fromDate: "2027-01-05",
      toDate: "2027-01-06",
      reason: "sick",
    });
    expect(decideNextStep({ studentId: "a", fromDate: "2027-01-05", reason: "family" }, facts())).toMatchObject({ kind: "record", toDate: "2027-01-05" });
  });

  it("asks for everything that is missing at once, until the next class starts", () => {
    const two = facts({ candidates: [kid("a"), kid("c")] });
    expect(decideNextStep({}, two)).toEqual({ kind: "ask", fields: ["student", "dates", "reason"], reviewDueAt: new Date("2027-01-04T03:00:00Z") });
    expect(decideNextStep({ studentId: "a", reason: "sick" }, two)).toMatchObject({ fields: ["dates"] });
    expect(decideNextStep({ studentId: "somebody-else", fromDate: "2027-01-05", reason: "sick" }, two)).toMatchObject({ fields: ["student"] });
  });

  it("waits 24 hours when no class is sooner", () => {
    expect(decideNextStep({}, facts({ candidates: [kid("a", { sessionStarts: [] })] }))).toMatchObject({ reviewDueAt: new Date("2027-01-05T01:00:00Z") });
  });

  it("treats a range over 62 days as missing dates", () => {
    expect(decideNextStep({ studentId: "a", fromDate: "2027-01-05", toDate: "2027-03-08", reason: "sick" }, facts())).toMatchObject({ kind: "ask", fields: ["dates"] });
  });

  it.each([
    ["no question left", { studentId: "a" }, { followUpsAsked: 2 }, "follow_ups_used"],
    ["the center allows no question", {}, { maxFollowUps: 0 }, "follow_ups_used"],
    ["no child here", full, { candidates: [] }, "no_child"],
    ["no child with consent for messages", {}, { candidates: [kid("a", { messagesConsent: false })] }, "no_consent"],
    ["the known child without consent", { studentId: "a" }, { candidates: [kid("a", { messagesConsent: false }), kid("c")] }, "no_consent"],
    ["a past day", { ...full, fromDate: "2027-01-03" }, {}, "in_past"],
    ["a past day, incomplete", { fromDate: "2027-01-03" }, {}, "in_past"],
    ["further ahead than the center allows", { ...full, fromDate: "2027-02-04", toDate: "2027-02-04" }, {}, "too_far_ahead"],
  ] as const)("hands to staff: %s", (_name, draft, over, reason) => {
    expect(decideNextStep(draft, facts(over))).toEqual({ kind: "review", reason });
  });
});

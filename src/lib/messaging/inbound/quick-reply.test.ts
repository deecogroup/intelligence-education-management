import { describe, expect, it } from "vitest";
import { buildAbsenceQuickReply, parseQuickReply } from "./quick-reply";

const studentId = "00000000-0000-4000-8000-000000000001";

describe("quick replies", () => {
  it("round-trips every field", () => {
    const fields = { studentId, fromDate: "2027-01-04", toDate: "2027-01-05", reason: "sick" as const };
    const text = buildAbsenceQuickReply(fields);
    expect(text).toBe(`#iem/absence/1?student=${studentId}&from=2027-01-04&to=2027-01-05&reason=sick`);
    expect(parseQuickReply(text)).toEqual({ kind: "absence", payload: { kind: "absence", version: 1, ...fields } });
  });

  it("leaves absent fields out", () => {
    expect(parseQuickReply(buildAbsenceQuickReply({ studentId }))).toEqual({ kind: "absence", payload: { kind: "absence", version: 1, studentId } });
    expect(parseQuickReply("#iem/absence/1?reason=other")).toEqual({ kind: "absence", payload: { kind: "absence", version: 1, reason: "other" } });
  });

  it("is not a quick reply without the prefix", () => {
    for (const text of ["Con em nghỉ hôm nay", "iem/absence/1?reason=sick", "xem #iem/absence/1?reason=sick"]) {
      expect(parseQuickReply(text)).toEqual({ kind: "none" });
    }
  });

  it.each([
    "#iem/absence/1",
    "#iem/absence/1?",
    "#iem/absence/2?reason=sick",
    "#iem/leave/1?reason=sick",
    "#iem/absence/1?student=abc",
    "#iem/absence/1?from=2027-02-30",
    "#iem/absence/1?from=4/1/2027",
    "#iem/absence/1?to=2027-01-04",
    "#iem/absence/1?from=2027-01-05&to=2027-01-04",
    "#iem/absence/1?reason=om",
    "#iem/absence/1?reason=sick&reason=sick",
    "#iem/absence/1?reason=sick&note=x",
    "#iem/absence/1?reason=",
    "#iem/absence/1?constructor=1",
    "#iem/absence/1?reason=sick&",
  ])("does not parse %s", (text) => {
    expect(parseQuickReply(text)).toEqual({ kind: "invalid" });
  });
});

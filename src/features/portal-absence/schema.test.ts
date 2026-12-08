import { describe, expect, it } from "vitest";
import vi from "../../../messages/vi.json";
import { MAX_ABSENCE_DAYS } from "@/features/absences/schema";
import {
  composeReason,
  horizonError,
  readPortalMaxDaysAhead,
  isBlank,
  mapOutcome,
  previewAbsenceSchema,
  previewRefusal,
  rangeError,
  REASON_CHOICES,
  REASON_MAX,
  REASON_NOTE_MAX,
  RECORD_OUTCOMES,
  submitAbsenceSchema,
  type ReasonText,
} from "./schema";

const ID = "6f1c2a7e-0b5d-4c8e-9a1f-2b3c4d5e6f70";
const labels = vi.portalAbsence.reasons;
const text: ReasonText = {
  label: (c) => labels[c],
  withNote: (reason, note) => vi.portalAbsence.reasonWithNote.replace("{reason}", reason).replace("{note}", note),
};

describe("portal absence form (#97): input", () => {
  it("previews one day when the end date is empty", () => {
    expect(previewAbsenceSchema.parse({ studentId: ID, fromDate: "2026-12-10", toDate: "" })).toEqual({
      studentId: ID,
      fromDate: "2026-12-10",
      toDate: "2026-12-10",
    });
    expect(previewAbsenceSchema.parse({ studentId: ID, fromDate: "2026-12-10" }).toDate).toBe("2026-12-10");
  });

  it("refuses a missing or malformed date, a bad id and extra keys", () => {
    expect(previewAbsenceSchema.safeParse({ studentId: ID, fromDate: "" }).success).toBe(false);
    expect(previewAbsenceSchema.safeParse({ studentId: ID, fromDate: "2026-02-30" }).success).toBe(false);
    expect(previewAbsenceSchema.safeParse({ studentId: "x", fromDate: "2026-12-10" }).success).toBe(false);
    expect(previewAbsenceSchema.safeParse({ studentId: ID, fromDate: "2026-12-10", portalAccountId: ID }).success).toBe(false);
  });

  it("checks the range: end before start, longer than the cap", () => {
    expect(rangeError({ fromDate: "2026-12-10", toDate: "2026-12-09" })).toEqual({ toDate: "absences.invalid_range" });
    expect(rangeError({ fromDate: "2026-12-01", toDate: "2027-01-31" })).toBeNull(); // 62 days
    expect(MAX_ABSENCE_DAYS).toBe(62);
    expect(rangeError({ fromDate: "2026-12-01", toDate: "2027-02-01" })).toEqual({ toDate: "absences.range_too_long" });
  });

  it("needs a quick choice; the note is optional except for “other”", () => {
    const base = { studentId: ID, fromDate: "2026-12-10" };
    const noChoice = submitAbsenceSchema.safeParse({ ...base, reasonNote: "x" });
    expect(noChoice.success).toBe(false);
    expect(noChoice.error!.issues[0].path).toEqual(["reasonChoice"]);
    expect(noChoice.error!.issues[0].message).toBe("validation.required");
    expect(submitAbsenceSchema.safeParse({ ...base, reasonChoice: "holiday" }).success).toBe(false);
    for (const c of ["sick", "family", "travel"] as const) {
      expect(submitAbsenceSchema.parse({ ...base, reasonChoice: c })).toMatchObject({ reasonChoice: c, reasonNote: "", toDate: "2026-12-10" });
    }
    const other = submitAbsenceSchema.safeParse({ ...base, reasonChoice: "other", reasonNote: "  " });
    expect(other.success).toBe(false);
    expect(other.error!.issues[0]).toMatchObject({ path: ["reasonNote"], message: "validation.required" });
    expect(submitAbsenceSchema.parse({ ...base, reasonChoice: "other", reasonNote: "Đi khám răng (mẫu)" }).reasonNote).toBe("Đi khám răng (mẫu)");
  });

  it("normalises the note like staff reasons: NFC, trimmed, one space", () => {
    const decomposed = "Ố".normalize("NFD");
    const v = submitAbsenceSchema.parse({ studentId: ID, fromDate: "2026-12-10", reasonChoice: "sick", reasonNote: `  ${decomposed}m\n\n  nặng ` });
    expect(v.reasonNote).toBe("Ốm nặng");
  });

  it("treats invisible characters as no note", () => {
    expect(isBlank("​‎﻿  ")).toBe(true);
    expect(isBlank("a​")).toBe(false);
    const v = submitAbsenceSchema.safeParse({ studentId: ID, fromDate: "2026-12-10", reasonChoice: "other", reasonNote: "​⁠" });
    expect(v.success).toBe(false);
    expect(submitAbsenceSchema.parse({ studentId: ID, fromDate: "2026-12-10", reasonChoice: "sick", reasonNote: "​" }).reasonNote).toBe("");
  });

  it("caps the note", () => {
    const base = { studentId: ID, fromDate: "2026-12-10", reasonChoice: "sick" };
    expect(submitAbsenceSchema.safeParse({ ...base, reasonNote: "a".repeat(REASON_NOTE_MAX) }).success).toBe(true);
    const long = submitAbsenceSchema.safeParse({ ...base, reasonNote: "a".repeat(REASON_NOTE_MAX + 1) });
    expect(long.success).toBe(false);
    expect(long.error!.issues[0].message).toBe("validation.too_long");
  });
});

describe("portal absence form (#97): stored reason", () => {
  it("is the choice's Vietnamese label, with the note after it", () => {
    expect(REASON_CHOICES.map((c) => labels[c])).toEqual(["Ốm", "Việc gia đình", "Đi xa", "Lý do khác"]);
    expect(composeReason("sick", "", text)).toBe("Ốm");
    expect(composeReason("travel", "Về quê (mẫu)", text)).toBe("Đi xa: Về quê (mẫu)");
    expect(composeReason("other", "Đi khám (mẫu)", text)).toBe("Lý do khác: Đi khám (mẫu)");
  });

  it("always fits the database's 500 characters", () => {
    for (const c of REASON_CHOICES) expect(Array.from(composeReason(c, "ễ".repeat(REASON_NOTE_MAX), text)).length).toBeLessThanOrEqual(REASON_MAX);
  });
});

describe("portal absence form (#97): outcomes", () => {
  it("maps every outcome of app_portal_record_absence", () => {
    expect(RECORD_OUTCOMES.map(mapOutcome)).toEqual([
      { kind: "recorded" },
      { kind: "already_recorded" },
      { kind: "not_found" },
      { kind: "invalid_range" },
      { kind: "refused", refusal: "in_past" },
      { kind: "refused", refusal: "session_marked" },
      { kind: "refused", refusal: "session_started" },
    ]);
    expect(() => mapOutcome("merged")).toThrow(/unknown outcome/);
  });

  it("has a Vietnamese refusal for each refused outcome, suggesting the center", () => {
    for (const r of ["in_past", "session_marked", "session_started"] as const) expect(vi.portalAbsence.refusal[r]).toMatch(/liên hệ trung tâm/);
  });

  it("previews the refusal in the database's order", () => {
    const range = { fromDate: "2026-12-10", toDate: "2026-12-12" };
    const free = { attendanceTaken: false, started: false };
    expect(previewRefusal(range, "2026-12-10", [])).toBeNull();
    expect(previewRefusal(range, "2026-12-10", [free])).toBeNull();
    expect(previewRefusal(range, "2026-12-11", [free])).toBe("in_past");
    expect(previewRefusal(range, "2026-12-11", [{ attendanceTaken: true, started: true }])).toBe("in_past");
    expect(previewRefusal(range, "2026-12-10", [{ attendanceTaken: false, started: true }, { attendanceTaken: true, started: true }])).toBe("session_marked");
    expect(previewRefusal(range, "2026-12-10", [free, { attendanceTaken: false, started: true }])).toBe("session_started");
  });
});

describe("start-date horizon", () => {
  it("reads the setting as a whole number of days, else 365", () => {
    expect(readPortalMaxDaysAhead(30)).toBe(30);
    expect(readPortalMaxDaysAhead(0)).toBe(0);
    for (const bad of [undefined, null, "30", -1, 1.5, 99999]) expect(readPortalMaxDaysAhead(bad)).toBe(365);
  });
  it("refuses a start day beyond the limit as a field error", () => {
    expect(horizonError("2026-02-10", "2026-01-11", 30)).toBeNull();
    expect(horizonError("2026-02-11", "2026-01-11", 30)).toEqual({ fromDate: "absences.too_far_ahead" });
  });
  it("has Vietnamese text for the new codes", () => {
    expect(vi.errors.absences.too_far_ahead).toBeTruthy();
    expect(vi.errors.portal.consent_pending).toBeTruthy();
  });
});

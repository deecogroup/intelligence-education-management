import { describe, expect, it } from "vitest";
import {
  ageOn,
  consentInstant,
  createStudentSchema,
  fieldErrors,
  isMinor,
  optionalDate,
  recordConsentSchema,
  updateGuardianSchema,
} from "./schemas";

const BRANCH = "00000000-0000-4000-8000-000000000001";
const STUDENT = "00000000-0000-4000-8000-000000000002";
const GUARDIAN = "00000000-0000-4000-8000-000000000003";

const baseCreate = {
  fullName: "  Nguyễn   Văn  Mẫu  ",
  dateOfBirth: "",
  school: "",
  grade: "",
  level: "",
  learningGoal: "",
  leadSource: "",
  messageRecipient: "parent",
  phone: "",
  branchId: BRANCH,
  guardian: { fullName: "Trần Thị Mẫu", phone: "+84 100 900 001", relationship: "mother" },
};

describe("createStudentSchema", () => {
  it("tidies names, normalises phones and turns empty text into null", () => {
    const r = createStudentSchema.parse(baseCreate);
    expect(r.fullName).toBe("Nguyễn Văn Mẫu");
    expect(r.guardian.phone).toBe("0100900001");
    expect(r.school).toBeNull();
    expect(r.dateOfBirth).toBeNull();
    expect(r.phone).toBeNull();
    expect(r.overrideDuplicate).toBe(false);
  });

  it("returns field codes, with nested parent fields as guardian.<field>", () => {
    const r = createStudentSchema.safeParse({
      ...baseCreate,
      fullName: " ",
      dateOfBirth: "2020-02-30",
      phone: "12345",
      guardian: { ...baseCreate.guardian, phone: "" },
    });
    expect(r.success).toBe(false);
    expect(fieldErrors(r.error!)).toEqual({
      fullName: "validation.required",
      dateOfBirth: "students.invalid_date",
      phone: "students.invalid_phone",
      "guardian.phone": "validation.required",
    });
  });

  it("rejects unknown keys", () => {
    expect(createStudentSchema.safeParse({ ...baseCreate, tenantId: BRANCH }).success).toBe(false);
  });

  it("caps text lengths", () => {
    const r = createStudentSchema.safeParse({ ...baseCreate, learningGoal: "a".repeat(501) });
    expect(fieldErrors(r.error!)).toEqual({ learningGoal: "validation.too_long" });
  });
});

describe("optionalDate", () => {
  it("accepts real dates and empty", () => {
    expect(optionalDate.parse("2024-02-29")).toBe("2024-02-29");
    expect(optionalDate.parse(" ")).toBeNull();
  });
  it("rejects impossible or badly written dates", () => {
    for (const v of ["2023-02-29", "2024-13-01", "01/02/2024", "2024-1-1"]) expect(optionalDate.safeParse(v).success).toBe(false);
  });
});

describe("updateGuardianSchema", () => {
  it("lowercases email and allows none", () => {
    const base = { studentId: STUDENT, guardianId: GUARDIAN, version: "2", fullName: "Mẫu", phone: "0100900002" };
    expect(updateGuardianSchema.parse({ ...base, email: " A@Example.COM " }).email).toBe("a@example.com");
    expect(updateGuardianSchema.parse({ ...base, email: "" }).email).toBeNull();
    expect(fieldErrors(updateGuardianSchema.safeParse({ ...base, email: "nope" }).error!)).toEqual({ email: "students.invalid_email" });
  });
});

describe("recordConsentSchema", () => {
  const base = { studentId: STUDENT, guardianId: GUARDIAN, scopes: ["data_use"], decision: "granted", date: "2026-12-01" };
  it("requires a scope, a decision and a date", () => {
    const r = recordConsentSchema.safeParse({ ...base, scopes: [], decision: "", date: "" });
    expect(fieldErrors(r.error!)).toEqual({
      scopes: "students.consent_scope_required",
      decision: "validation.required",
      date: "validation.required",
    });
  });
  it("accepts an adult's own consent (no parent)", () => {
    expect(recordConsentSchema.parse({ ...base, guardianId: null }).guardianId).toBeNull();
  });
});

describe("ageOn and isMinor", () => {
  it("counts whole years, turning a year older on the birthday", () => {
    expect(ageOn("2008-12-08", "2026-12-07")).toBe(17);
    expect(ageOn("2008-12-07", "2026-12-07")).toBe(18);
  });
  it("treats 18 as adult and an unknown birth date as a minor", () => {
    expect(isMinor("2008-12-08", "2026-12-07")).toBe(true);
    expect(isMinor("2008-12-07", "2026-12-07")).toBe(false);
    expect(isMinor(null, "2026-12-07")).toBe(true);
  });
  it("handles a 29 February birthday in a non-leap year", () => {
    expect(ageOn("2008-02-29", "2026-02-28")).toBe(17);
    expect(ageOn("2008-02-29", "2026-03-01")).toBe(18);
  });
});

describe("consentInstant", () => {
  const now = new Date("2026-12-07T03:04:05Z");
  it("is now for today", () => {
    expect(consentInstant("2026-12-07", "2026-12-07", "Asia/Ho_Chi_Minh", now)).toBe(now);
  });
  it("is local noon of an earlier day in the tenant's zone", () => {
    expect(consentInstant("2026-11-30", "2026-12-07", "Asia/Ho_Chi_Minh", now).toISOString()).toBe("2026-11-30T05:00:00.000Z");
    expect(consentInstant("2026-11-30", "2026-12-07", "UTC", now).toISOString()).toBe("2026-11-30T12:00:00.000Z");
    expect(consentInstant("2026-07-01", "2026-12-07", "America/New_York", now).toISOString()).toBe("2026-07-01T16:00:00.000Z");
  });
});

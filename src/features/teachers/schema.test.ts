import { describe, expect, it } from "vitest";
import { MAX_TEACHER_BRANCHES, teacherInputSchema, teacherUpdateSchema } from "./service";

// Input rules of the teacher form (issue #36): trimmed NFC text, optional display name (at
// most 60 characters, the database limit), level tags deduplicated, employment type from
// EMPLOYMENT_TYPES, an optional linked login, no unknown keys (no pay fields, AC7).
const B = "00000000-0000-4000-8000-0000000000a1";
const U = "00000000-0000-4000-8000-0000000000c3";
const base = { fullName: "  Nguyễn   Văn Mẫu ", homeBranchId: B, branchIds: [B], levels: [], employmentType: "full_time" };

describe("teacher input", () => {
  it("normalises names, empties the display name and links no login by default", () => {
    const r = teacherInputSchema.parse({ ...base, displayName: "  " });
    expect(r).toMatchObject({ fullName: "Nguyễn Văn Mẫu", displayName: null, appUserId: null });
    expect(teacherInputSchema.parse({ ...base, appUserId: "" }).appUserId).toBeNull();
    expect(teacherInputSchema.parse({ ...base, appUserId: U.toUpperCase() }).appUserId).toBe(U);
  });

  it("keeps each level once, ignoring case and empty tags", () => {
    expect(teacherInputSchema.parse({ ...base, levels: ["B1", " b1 ", "", "Starters"] }).levels).toEqual(["B1", "Starters"]);
  });

  it("refuses an empty name, a display name over 60 characters, unknown employment types and extra keys", () => {
    expect(teacherInputSchema.safeParse({ ...base, fullName: " " }).success).toBe(false);
    expect(teacherInputSchema.safeParse({ ...base, displayName: "x".repeat(61) }).success).toBe(false);
    expect(teacherInputSchema.safeParse({ ...base, displayName: "x".repeat(60) }).success).toBe(true);
    expect(teacherInputSchema.safeParse({ ...base, employmentType: "contract" }).success).toBe(false);
    expect(teacherInputSchema.safeParse({ ...base, payRateVnd: 200000 }).success).toBe(false);
    expect(teacherInputSchema.safeParse({ ...base, branchIds: Array(MAX_TEACHER_BRANCHES + 1).fill(B) }).success).toBe(false);
  });

  it("an update needs the id, version and status", () => {
    expect(teacherUpdateSchema.safeParse(base).success).toBe(false);
    expect(teacherUpdateSchema.safeParse({ ...base, id: U, version: 1, isActive: false }).success).toBe(true);
  });
});

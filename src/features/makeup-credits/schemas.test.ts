import { describe, expect, it } from "vitest";
import { grantExceptionSchema, normalizeReason } from "./schemas";

describe("make-up credit schemas (#125)", () => {
  it("normalises the reason: trimmed, NFC, whitespace collapsed", () => {
    expect(normalizeReason("  Con   ốm \n nặng ")).toBe("Con ốm nặng");
    expect(normalizeReason("ê")).toBe("ê");
    expect(normalizeReason("   ")).toBe("");
  });
  it("is strict: an unknown key is refused", () => {
    const id = "00000000-0000-4000-8000-000000000001";
    expect(grantExceptionSchema.safeParse({ attendanceId: id, reason: "x" }).success).toBe(true);
    expect(grantExceptionSchema.safeParse({ attendanceId: id, reason: "x", kind: "excused" }).success).toBe(false);
    expect(grantExceptionSchema.safeParse({ attendanceId: "nope", reason: "x" }).success).toBe(false);
  });
});

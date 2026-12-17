import { describe, expect, it } from "vitest";
import { changeConsentSchema } from "./schema";

const studentId = "6f1c9d7e-3b1a-4c8e-9f55-0a7d2e4b8c11";

describe("changeConsentSchema", () => {
  it("accepts the two changeable scopes and both decisions", () => {
    for (const scope of ["messages", "portal"]) {
      for (const decision of ["granted", "withdrawn"]) {
        expect(changeConsentSchema.safeParse({ studentId, scope, decision }).success).toBe(true);
      }
    }
    expect(changeConsentSchema.safeParse({ studentId, scope: "portal", decision: "withdrawn", confirm: true }).success).toBe(true);
  });
  it("refuses data_use, unknown decisions, a bad id and extra keys (no tenant or account from the input)", () => {
    expect(changeConsentSchema.safeParse({ studentId, scope: "data_use", decision: "withdrawn" }).success).toBe(false);
    expect(changeConsentSchema.safeParse({ studentId, scope: "messages", decision: "maybe" }).success).toBe(false);
    expect(changeConsentSchema.safeParse({ studentId: "x", scope: "messages", decision: "granted" }).success).toBe(false);
    expect(changeConsentSchema.safeParse({ studentId, scope: "messages", decision: "granted", portalAccountId: studentId }).success).toBe(false);
  });
});

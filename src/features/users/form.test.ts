import { describe, expect, it } from "vitest";
import { branchesStillOnProfile, createUserSchema, roleHoldsAllBranches, updateUserSchema, userFieldErrors } from "./form";

const B1 = "11111111-1111-4111-8111-111111111111";

describe("staff user form (#77)", () => {
  it("trims and lower-cases the email and tidies the name", () => {
    const r = createUserSchema.parse({ fullName: "  Nguyễn   Văn  An ", email: "  An.Nguyen@Mau-A.Example ", role: "accountant", branchIds: [B1] });
    expect(r).toEqual({ fullName: "Nguyễn Văn An", email: "an.nguyen@mau-a.example", role: "accountant", branchIds: [B1] });
  });

  it("removes repeated branches", () => {
    const r = createUserSchema.parse({ fullName: "A", email: "a@b.example", role: "hr", branchIds: [B1, B1.toUpperCase()] });
    expect(r.branchIds).toEqual([B1]);
  });

  it("refuses a bad email, an empty name, an unknown role and extra keys, as field codes", () => {
    const bad = createUserSchema.safeParse({ fullName: " ", email: "not-an-email", role: "admin", branchIds: ["x"], extra: 1 });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      const fields = userFieldErrors(bad.error);
      expect(fields.fullName).toBe("validation.required");
      expect(fields.email).toBe("users.invalid_email");
      expect(fields.role).toBe("validation.invalid");
      expect(fields.branchIds).toBe("validation.invalid");
    }
  });

  it("an update names the login and the version it was read at", () => {
    expect(updateUserSchema.safeParse({ id: B1, version: "3", fullName: "A", email: "a@b.example", role: "owner", branchIds: [] }).success).toBe(true);
    expect(updateUserSchema.safeParse({ fullName: "A", email: "a@b.example", role: "owner", branchIds: [] }).success).toBe(false);
  });

  it("only the owner holds every branch", () => {
    expect(roleHoldsAllBranches("owner")).toBe(true);
    for (const r of ["branch_manager", "accountant", "hr", "sales", "teacher"] as const) expect(roleHoldsAllBranches(r)).toBe(false);
  });

  it("names the profile branches the login held at open and the selection drops (#370)", () => {
    expect(branchesStillOnProfile(["a", "b"], ["a", "b"], ["a", "b"])).toEqual([]);
    expect(branchesStillOnProfile(["b"], ["a", "b"], ["a", "b"])).toEqual(["a"]);
    expect(branchesStillOnProfile([], ["a", "b"], ["a", "b"])).toEqual(["a", "b"]);
    expect(branchesStillOnProfile(["c"], ["a"], ["a", "c"])).toEqual(["a"]);
    expect(branchesStillOnProfile(["a"], [], ["a"])).toEqual([]);
    // A profile branch the login never had (or a closed one) does not warn.
    expect(branchesStillOnProfile(["a"], ["a", "x"], ["a"])).toEqual([]);
    expect(branchesStillOnProfile([], ["a", "x"], ["a"])).toEqual(["a"]);
  });
});

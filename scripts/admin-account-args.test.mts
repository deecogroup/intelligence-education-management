import { describe, expect, it } from "vitest";
import { AdminAccountError, parseAdminArgs, setupLink } from "./admin-account-lib.mts";

describe("pnpm admin:account arguments (ADR 0027 §2)", () => {
  it("normalises the email to the form the sign-in compares", () => {
    expect(parseAdminArgs(["create", "--email", " Ho.Tro@Example.com "])).toEqual({ command: "create", email: "ho.tro@example.com", code: null });
    expect(parseAdminArgs(["create", "--email", "a@example.com", "--code", "HT-07"])).toMatchObject({ code: "HT-07" });
    for (const command of ["reset", "unlock", "disable"]) {
      expect(parseAdminArgs([command, "--email", "a@example.com"])).toEqual({ command, email: "a@example.com" });
    }
    expect(parseAdminArgs(["list"])).toEqual({ command: "list" });
    expect(parseAdminArgs(["check-databases"])).toEqual({ command: "check-databases" });
  });

  it("refuses anything else", () => {
    for (const argv of [
      [],
      ["delete", "--email", "a@example.com"],
      ["create"],
      ["create", "--email", "not-an-email"],
      ["create", "--email", "hỗ-trợ@example.com"],
      ["create", "--email", "a@example.com", "--code", "XX-1"],
      ["reset", "--email", "a@example.com", "--code", "HT-01"],
      ["list", "--email", "a@example.com"],
      ["disable", "a@example.com"],
    ]) {
      expect(() => parseAdminArgs(argv), argv.join(" ")).toThrow(AdminAccountError);
    }
  });

  it("builds the setup link on the admin host, plain http only for localhost", () => {
    expect(setupLink("example.com", "T")).toBe("https://admin.example.com/admin/setup/T");
    expect(setupLink("localhost:3000", "T")).toBe("http://admin.localhost:3000/admin/setup/T");
  });
});

import { describe, expect, it } from "vitest";
import { FORGOT_PASSWORD_PATH, PASSWORD_RESET_DONE_PATH, PASSWORD_RESET_ROUTE, passwordResetUrl } from "./contract";

describe("password reset contract (#179)", () => {
  it("builds the link on the center's own host", () => {
    expect(passwordResetUrl("https://mau-a.example.test", "abc")).toBe("https://mau-a.example.test/login/reset/abc");
    expect(PASSWORD_RESET_ROUTE).toBe("/login/reset/");
  });

  it("has fixed public paths", () => {
    expect(FORGOT_PASSWORD_PATH).toBe("/login/forgot");
    expect(PASSWORD_RESET_DONE_PATH).toBe("/login?reset=done");
  });
});

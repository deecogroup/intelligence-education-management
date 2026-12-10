import { describe, expect, it } from "vitest";
import { INVITATION_DONE_PATH, STAFF_INVITATION_ROUTE, staffInvitationUrl } from "./contract";

describe("staff invitation contract (#77)", () => {
  it("builds the link on the center's own host", () => {
    expect(staffInvitationUrl("https://mau-a.example.test", "abc")).toBe("https://mau-a.example.test/login/invite/abc");
    expect(STAFF_INVITATION_ROUTE).toBe("/login/invite/");
  });

  it("sends the person to the sign-in page with a flag, nothing personal", () => {
    expect(INVITATION_DONE_PATH).toBe("/login?invited=done");
  });
});

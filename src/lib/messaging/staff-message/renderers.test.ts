import { afterEach, describe, expect, it } from "vitest";
import { clearStaffEmailRenderers, registerStaffEmailRenderer, staffEmailRendererFor } from "./renderers";

describe("staff email renderers (#162)", () => {
  afterEach(clearStaffEmailRenderers);

  it("returns nothing for a type without a renderer, so the link minter is used", () => {
    expect(staffEmailRendererFor("owner_weekly_summary")).toBeUndefined();
    expect(staffEmailRendererFor("staff_invitation")).toBeUndefined();
  });

  it("registers one renderer per type and refuses a second", async () => {
    registerStaffEmailRenderer("owner_weekly_summary", async () => ({ subject: "s", text: "t" }));
    const r = staffEmailRendererFor("owner_weekly_summary");
    expect(await r!({ id: "1", tenantId: "t", centerName: "c", periodStart: "2026-12-14" }, {} as never)).toEqual({ subject: "s", text: "t" });
    expect(() => registerStaffEmailRenderer("owner_weekly_summary", async () => null)).toThrow(/already registered/);
  });
});

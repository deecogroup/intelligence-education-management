import { describe, expect, it } from "vitest";
import { MESSAGE_TYPES } from "@/db";
import { PORTAL_LINK_MESSAGE_TYPES, isPortalLinkTargetPath } from "@/lib/auth/portal/link-contract";
import { PORTAL_LINK_TARGET_PATHS, portalLinkTarget } from "./portal-link";

describe("portal link targets", () => {
  it("every link message type has a portal page the database accepts", () => {
    for (const type of PORTAL_LINK_MESSAGE_TYPES) {
      expect(PORTAL_LINK_TARGET_PATHS[type], type).toBeDefined();
      expect(isPortalLinkTargetPath(portalLinkTarget(type)), type).toBe(true);
    }
  });
  it("other types open the portal home", () => {
    for (const type of MESSAGE_TYPES.filter((t) => !(PORTAL_LINK_MESSAGE_TYPES as readonly string[]).includes(t))) {
      expect(portalLinkTarget(type)).toBe("/portal");
    }
  });
});

describe("lesson link targets", () => {
  const session = "11111111-2222-4333-8444-555555555555";
  const student = "66666666-7777-4888-9999-000000000000";
  it("lesson types with a session id open that lesson for the child", () => {
    for (const type of ["lesson_report_ready", "homework_reminder"] as const) {
      const path = portalLinkTarget(type, session, student);
      expect(path).toBe(`/portal/learning/${session}?child=${student}`);
      expect(isPortalLinkTargetPath(path)).toBe(true);
    }
  });
  it("without a session id they keep the lessons list; other types ignore the id", () => {
    expect(portalLinkTarget("lesson_report_ready", null, student)).toBe("/portal/learning");
    expect(portalLinkTarget("schedule_change", session, student)).toBe("/portal/schedule");
  });
});

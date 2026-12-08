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

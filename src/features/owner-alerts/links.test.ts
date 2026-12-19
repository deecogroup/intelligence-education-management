// Owner alerts (#161): every alert links to a page that every role who may see that alert may open, at the alert's
// branch (architect review of PR 508: the links need not depend on the role). If a link or a role's page access
// changes, this fails instead of a branch manager or an accountant landing on a 403.
import { describe, expect, it } from "vitest";
import { OWNER_ALERT_KINDS, type StaffRole } from "@/db/schema";
import { can, type PermissionContext } from "@/lib/permissions/map";
import { STAFF_SECTION_PERMISSIONS } from "@/lib/permissions/sections";
import { ownerAlertHref } from "./service";

const BRANCH = "00000000-0000-4000-8000-0000000000a1";
const ctx = (role: StaffRole): PermissionContext => ({
  tenantId: "00000000-0000-4000-8000-000000000000",
  userId: "00000000-0000-4000-8000-000000000101",
  role,
  branchIds: [BRANCH],
});

/** Who may see each kind (roles.md "Owner alerts", 0155's owner_alert_select; accountants once the owner allows it). */
const READERS: Record<(typeof OWNER_ALERT_KINDS)[number], StaffRole[]> = {
  behind_target: ["owner", "branch_manager", "accountant"],
  renewals_drop: ["owner", "branch_manager", "accountant"],
  overdue_high: ["owner", "branch_manager", "accountant"],
  class_under_minimum: ["owner", "branch_manager", "accountant"],
  leavers_spike: ["owner", "branch_manager", "accountant"],
  approvals_waiting: ["owner"],
};

describe("owner alert links (#161)", () => {
  it.each(OWNER_ALERT_KINDS)("%s links to a page every reader of the alert may open", (kind) => {
    const href = ownerAlertHref(kind);
    const section = href.replace(/^\/staff\//, "");
    const perm = STAFF_SECTION_PERMISSIONS[section];
    expect(perm, `no section permission for ${href}`).toBeDefined();
    for (const role of READERS[kind]) {
      expect(can(ctx(role), perm!.action, perm!.resource, kind === "approvals_waiting" ? undefined : BRANCH), `${role} on ${href}`).toBe(true);
    }
  });

  it("the bell item's page (the money overview) is open to every role an alert can notify", () => {
    const perm = STAFF_SECTION_PERMISSIONS["overview"]!;
    for (const role of ["owner", "branch_manager", "accountant"] as const) {
      expect(can(ctx(role), perm.action, perm.resource, BRANCH), role).toBe(true);
    }
  });
});

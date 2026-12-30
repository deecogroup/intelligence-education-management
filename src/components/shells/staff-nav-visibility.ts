import { staffSectionPermission } from "@/lib/permissions/sections";
import type { NavItem } from "./nav-config";

/**
 * Segments of the staff menu a role is not allowed to open (issue #658). An item shows only when the role holds the permission its page
 * checks: the item's own `requires`, otherwise the section's permission from STAFF_SECTION_PERMISSIONS (the same table the page uses),
 * so the two stay aligned for permissions held on an all-or-nothing basis. A permission a role holds only with an `own` scope passes can() here while
 * the page may still refuse it, so such items are excluded for that role in the staff layout (teacher: payroll, payroll/rates). A convenience only: the page and the API check again.
 * Items whose section maps to null (home, reports, the import entry, whose combined rule is in the layout) stay.
 */
export function permissionHiddenSegments(items: readonly NavItem[], can: (action: "read" | "write", resource: string) => boolean): string[] {
  return items
    .filter((i) => {
      const needed = i.requires ?? staffSectionPermission(i.segment);
      return needed !== null && !can(needed.action, needed.resource);
    })
    .map((i) => i.segment);
}

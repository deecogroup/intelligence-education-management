import { Suspense, type ReactNode } from "react";
import { BranchSwitcher } from "@/components/shells/branch-switcher";
import { SignedInUserMenu } from "@/components/shells/signed-in-user-menu";
import { notificationsEnabled } from "@/features/notifications/flag";
import { NotificationBell } from "@/components/notifications/notification-bell";
import { StaffShell } from "@/components/shells/staff-shell";
import { withTenant } from "@/db";
import { teacherAvailabilityEnabled } from "@/features/availability/flag";
import { leaveRequestsEnabled } from "@/features/leave/flag";
import { studentFieldsEnabled } from "@/features/student-fields/flag";
import { ownerAlertsEnabled } from "@/features/owner-alerts/flag";
import { weeklySummaryEnabled } from "@/features/weekly-summary/flag";
import { ownerApprovalsEnabled } from "@/features/owner-approvals/flag";
import { manualDiscountsEnabled } from "@/features/manual-discounts/flag";
import { promotionReportsEnabled } from "@/features/promotion-reports/flag";
import { salesMaySeeRules } from "@/features/commission-rules/access";
import { IMPORT_NAV_SEGMENTS, importNavPlacement } from "@/features/import/link";
import { importLinkKindsFor } from "@/features/import/runtime";
import { supportAccessEnabled } from "@/features/support-access/center/flag";
import { requireStaff } from "@/lib/auth";
import { absenceMessagesEnabled } from "@/lib/messaging/absence-messages-flag";
import { NAV } from "@/components/shells/nav-config";
import { permissionHiddenSegments } from "@/components/shells/staff-nav-visibility";
import type { PermissionResource } from "@/lib/permissions/map";
import { can, getBranchScope, listAllowedBranches } from "@/lib/permissions";
import { ClientMessages } from "@/i18n/client-messages";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";

// The shell shows the center's branding (from the request's host), the signed-in user and the
// branch switcher (from the session cookie), so it renders inside <Suspense> (cacheComponents).
// The whole shell waits for them, so there is no flash of the default colors and nothing
// renders for a visitor without a valid session (requireStaff() redirects to /login).
// This is not the access check: every page calls requireStaff() itself (0007; layouts do not
// re-render on client navigation), enforced by src/app/entry-points.test.ts.
export default function StaffLayout({ children }: LayoutProps<"/staff">) {
  return (
    <ClientMessages area="staff">
      <Suspense>
        <ThemedShell>{children}</ThemedShell>
      </Suspense>
    </ClientMessages>
  );
}

async function ThemedShell({ children }: { children: ReactNode }) {
  const [theme, session, scope] = await Promise.all([getTenantTheme(), requireStaff(), getBranchScope()]);
  // Users with one branch get no switcher (issue #6). Branch names are not restricted data.
  const branches = scope.switchable ? await listAllowedBranches(session) : [];
  const switcher =
    scope.switchable && scope.selected ? (
      // Keyed by the choice, so both copies (sidebar, phone menu) reset after a refresh.
      <BranchSwitcher key={scope.selected} branches={branches} value={scope.selected} />
    ) : null;
  // Items whose page the role is refused are left out (issue #658): the item's `requires`, else the section's permission. A
  // convenience only: the page and the API check the permission again.
  const hiddenSegments = permissionHiddenSegments(NAV.staff, (action, resource) => can(session, action, resource as PermissionResource));
  // Payroll (issue #142) and the pay-rates list (issue #306): a teacher's `own` pay scope passes can() but has no staff screen (their
  // views are #143's and /teacher/pay-rates), so both entries are hidden.
  if (session.role === "teacher") {
    for (const seg of ["payroll", "payroll/rates"]) if (!hiddenSegments.includes(seg)) hiddenSegments.push(seg);
  }
  // Leave inbox and cover list (issue #105): behind FEATURE_LEAVE_REQUESTS; a teacher's view is My leave.
  if (session.role === "teacher" || !leaveRequestsEnabled()) {
    for (const seg of ["leave", "leave/cover"]) if (!hiddenSegments.includes(seg)) hiddenSegments.push(seg);
  }
  // Teacher availability grid (issue #103): behind its flag; a teacher's own scope has no grid (their editor is /teacher/availability).
  if ((session.role === "teacher" || !teacherAvailabilityEnabled()) && !hiddenSegments.includes("teachers/availability")) hiddenSegments.push("teachers/availability");
  // Review queue of parents' absence messages (issue #134): behind FEATURE_ABSENCE_MESSAGES.
  if (!absenceMessagesEnabled() && !hiddenSegments.includes("absences/review")) hiddenSegments.push("absences/review");
  // Approvals of manual discounts (issue #147): behind FEATURE_MANUAL_DISCOUNTS.
  if (!manualDiscountsEnabled() && !hiddenSegments.includes("approvals")) hiddenSegments.push("approvals");
  // Reports > Promotions (issue #166): behind FEATURE_PROMOTION_REPORTS.
  if (!promotionReportsEnabled() && !hiddenSegments.includes("reports/promotions")) hiddenSegments.push("reports/promotions");
  // The owner's approvals inbox (issue #163): behind FEATURE_OWNER_APPROVALS.
  if (!ownerApprovalsEnabled() && !hiddenSegments.includes("approvals/m")) hiddenSegments.push("approvals/m");
  // Settings → Cảnh báo (issue #161): behind FEATURE_OWNER_ALERTS.
  if (!ownerAlertsEnabled() && !hiddenSegments.includes("settings/alerts")) hiddenSegments.push("settings/alerts");
  // Settings → Báo cáo tuần (issue #162): behind FEATURE_WEEKLY_SUMMARY.
  if (!weeklySummaryEnabled() && !hiddenSegments.includes("settings/weekly-summary")) hiddenSegments.push("settings/weekly-summary");
  // Settings → Thông tin thêm của học viên (issue #172): behind FEATURE_STUDENT_FIELDS.
  if (!studentFieldsEnabled() && !hiddenSegments.includes("settings/student-fields")) hiddenSegments.push("settings/student-fields");
  // Settings → support access (#185): behind FEATURE_SUPPORT_ACCESS.
  if (!supportAccessEnabled() && !hiddenSegments.includes("settings/support-access")) hiddenSegments.push("settings/support-access");
  // Commission rules (issue #151, defaults row 36): sales see the entry only when the center allows it.
  if (session.role === "sales" && !hiddenSegments.includes("settings/commission-rules") && !(await withTenant(session.ctx, (tx) => salesMaySeeRules(tx)))) {
    hiddenSegments.push("settings/commission-rules");
  }
  // Import entry (issue #646): one line, placed by role; hidden while FEATURE_IMPORT_WIZARD is off or when no kind may be imported.
  const importPlacement = importNavPlacement(await importLinkKindsFor(session));
  for (const [placement, seg] of Object.entries(IMPORT_NAV_SEGMENTS)) {
    if (placement !== importPlacement && !hiddenSegments.includes(seg)) hiddenSegments.push(seg);
  }
  return (
    <StaffShell theme={theme} hiddenSegments={hiddenSegments} branchSwitcher={switcher} userMenu={
        <>
          {notificationsEnabled() && <NotificationBell session={session} />}
          <SignedInUserMenu session={session} />
        </>
      }>
      {children}
    </StaffShell>
  );
}

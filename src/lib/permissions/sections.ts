// Which permission each staff navigation section needs (issue #6). A section missing here, or
// mapped to null, is open to every signed-in staff member (its feature adds a check when it
// ships). Pages check it with authorize(); the database checks the data again.
import type { PermissionAction, PermissionResource } from "./map";

export type SectionPermission = { action: PermissionAction; resource: PermissionResource } | null;

export const STAFF_SECTION_PERMISSIONS: Record<string, SectionPermission> = {
  "": null,
  // Business performance (issue #156): the hub (its money section checks the same permission itself) reads finance reports (owner, branch managers
  // and accountants of their branches); sales, HR and teachers are refused (403, audited).
  overview: { action: "read", resource: "finance_reports" },
  // Lead pipeline (issue #108): the student-records roles; HR and teachers are refused (403).
  leads: { action: "read", resource: "leads" },
  students: { action: "read", resource: "students" },
  // Review queue of parents' absence messages (issue #134, behind FEATURE_ABSENCE_MESSAGES): owner, branch managers and sales.
  "absences/review": { action: "read", resource: "absence_reviews" },
  // Import entry (issue #646): menu links to /staff/students/import, placed under Students, Teachers or Tuition by role. Not a section of its own: the menu
  // check is the combined "may import any kind" rule (src/features/import/link.ts), so it must not inherit the students permission (HR lacks it); the wizard page checks the rights.
  "students/import": null,
  "teachers/import": null,
  "tuition/import": null,
  enrolments: { action: "read", resource: "enrolments" },
  // Renewal list (issue #127): owner, branch managers, sales and the accountant (read only); HR and teachers: 403.
  renewals: { action: "read", resource: "renewals" },
  courses: { action: "read", resource: "courses" },
  classes: { action: "read", resource: "classes" },
  // Weekly calendar (issue #140): office roles and HR read; teachers are refused (their own week is the timetable).
  schedule: { action: "read", resource: "schedule_calendar" },
  rooms: { action: "read", resource: "rooms" },
  // Room calendar (issue #107): every staff role; a teacher reads only their own bookings and sessions.
  "rooms/calendar": { action: "read", resource: "room_bookings" },
  holidays: { action: "read", resource: "holidays" },
  teachers: { action: "read", resource: "teachers" },
  // Teacher availability grid (issue #103): every office role reads its branches; teachers are refused here (their editor is /teacher/availability).
  "teachers/availability": { action: "read", resource: "teacher_availability" },
  // Leave inbox (issue #105): owner, branch managers and HR (HR view only); sales, accountants and teachers (My leave) are refused.
  leave: { action: "read", resource: "leave_requests" },
  // The branch's "needs substitute" list (issue #105): owner and branch managers.
  "leave/cover": { action: "read", resource: "leave_decisions" },
  // Payroll (issue #142): owner, accountants, HR and branch managers (their branches); sales and teachers: 403.
  payroll: { action: "read", resource: "teacher_pay" },
  // Teacher pay rates list (issue #306): the pay readers; teachers and sales: 403.
  "payroll/rates": { action: "read", resource: "teacher_pay" },
  tuition: { action: "read", resource: "tuition" },
  "tuition/ledger": { action: "read", resource: "tuition" },
  "tuition/overdue": { action: "read", resource: "tuition" },
  "tuition/tasks": { action: "read", resource: "tuition" },
  "tuition/pause-returns": { action: "read", resource: "pauses" },
  // Commission (issue #152): owner, branch managers, accountants (their branches) and sales (own lines);
  // HR and teachers are refused. The unassigned-payments list: owner, branch managers, accountants.
  commission: { action: "read", resource: "commission" },
  "commission/unassigned": { action: "read", resource: "commission_unassigned" },
  // Commission statements (issue #153): the commission readers; approvals: the owner.
  "commission/statements": { action: "read", resource: "commission_statements" },
  "commission/approvals": { action: "read", resource: "commission_statement_approval" },
  // Monthly sales targets (issue #150): owner, branch managers, accountants; sales see their own.
  // Sales dashboard (issue #164): the same roles; sales see only their own figures.
  "commission/dashboard": { action: "read", resource: "sales_dashboard" },
  "commission/targets": { action: "read", resource: "sales_targets" },
  // Promotions (issue #110): owner, branch managers, accountants and sales (active only); HR and teachers: 403.
  promotions: { action: "read", resource: "promotions" },
  // Discount requests (issue #147, behind FEATURE_MANUAL_DISCOUNTS): owner, branch managers and accountants of their
  // branches, sales their own enrolments' requests; HR and teachers: 403.
  approvals: { action: "read", resource: "discount_requests" },
  // "Cần duyệt" (issue #163, behind FEATURE_OWNER_APPROVALS): the owner only; everyone else: 403.
  "approvals/m": { action: "read", resource: "owner_approvals" },
  // Message log (issue #131): owner and branch managers; accountant, HR, sales and teachers: 403.
  messages: { action: "read", resource: "message_log" },
  // Messages waiting for approval (issue #130): owner and branch managers; everyone else: 403.
  "messages/approval": { action: "read", resource: "message_approval" },
  // Incoming messages that matched no parent (issue #135): the owner only.
  "messages/unmatched": { action: "read", resource: "unmatched_messages" },
  reports: null,
  // Reports > Finance > Earned and outstanding (issue #168): owner, branch managers and accountants.
  "reports/earned-outstanding": { action: "read", resource: "finance_reports" },
  // Reports > Finance > Cash collected, refunds, transfers and pauses (issue #167): the same roles.
  "reports/cash-collected": { action: "read", resource: "finance_reports" },
  // Reports > Promotions (issue #166): the same roles; sales, HR and teachers: 403.
  "reports/promotions": { action: "read", resource: "finance_reports" },
  "reports/pay-commission": { action: "read", resource: "pay_report" },
  // Reports > Students (issue #169): owner, branch managers, accountants and sales (counts, no money); HR and teachers: 403.
  "reports/students": { action: "read", resource: "student_reports" },
  settings: { action: "read", resource: "settings" },
  // Center rules (issue #78, ADR 0013): the owner edits, branch managers read; everyone else is refused.
  "settings/rules": { action: "read", resource: "center_rules" },
  // Message texts and sending modes (issue #130): the owner only; everyone else: 403.
  "settings/messages": { action: "read", resource: "message_templates" },
  // Commission rules (issue #151, defaults row 36): the owner edits; accountants and branch managers read;
  // sales only when the center allows it (the page and the nav check the setting too); HR and teachers: 403.
  "settings/commission-rules": { action: "read", resource: "commission_rules" },
  // Users (issue #77, ADR 0004 §10): the owner only (resource `users`); everyone else is refused (403).
  "settings/users": { action: "read", resource: "users" },
  // Audit log (issue #180): the owner only (the `settings` resource); everyone else is refused (403).
  "settings/audit-log": { action: "read", resource: "settings" },
  // Support access (#185, ADR 0027): the owner only, behind FEATURE_SUPPORT_ACCESS.
  "settings/support-access": { action: "read", resource: "settings" },
  // Usage (issue #182): the owner only (the `usage` resource); everyone else is refused (403).
  "settings/usage": { action: "read", resource: "usage" },
  // Data export (issue #181): the owner only (the `data_export` resource); everyone else is refused (403).
  "settings/data-export": { action: "read", resource: "data_export" },
  // Alerts (issue #161): the owner only (write owner_alerts); everyone else is refused (403).
  "settings/alerts": { action: "write", resource: "owner_alerts" },
  // Weekly summary (issue #162): the owner only (resource `weekly_summary`); everyone else is refused (403).
  "settings/weekly-summary": { action: "write", resource: "weekly_summary" },
  // The center's own student fields (issue #172): the owner only (write student_fields); everyone else is refused (403).
  "settings/student-fields": { action: "write", resource: "student_fields" },
};

export function staffSectionPermission(segment: string): SectionPermission {
  return Object.hasOwn(STAFF_SECTION_PERMISSIONS, segment) ? STAFF_SECTION_PERMISSIONS[segment] : null;
}

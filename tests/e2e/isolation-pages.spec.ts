import { readdirSync } from "node:fs";
import path from "node:path";
import { expect, test, type Page, type TestInfo } from "@playwright/test";
import { STAFF_ROLES } from "../../src/db/schema";
import { sectionSegments, type ShellKind } from "../../src/components/shells/nav-config";
import { can, type PermissionContext } from "../../src/lib/permissions/map";
import { staffSectionPermission, type SectionPermission } from "../../src/lib/permissions/sections";
import { CENTER_A, CENTER_B, centerUrl } from "./center-url";
import { deleteUnmatchedMessages, auditMarker, deniedEntriesTagged, ensureAssessmentSheetFixture, ensureStatementFixture, newEntries, receiptOfEnrolment, SEED, seededLeavePartId, seededLeaveRequestId, seedUser } from "./db";
import { SESSION_COOKIE, signIn } from "./sign-in";
import { contentLoaded } from "./loaded";

// Tenant-isolation and permission suite for staff and teacher pages (issue #7 AC3, AC4).
// Pages are discovered from src/app/staff and src/app/teacher; `/<shell>/[section]` is expanded
// from the navigation config. A new static staff page must declare its permission in
// PAGE_PERMISSIONS (null = open to all staff), and any other dynamic segment, in either shell,
// fails the discovery test until DYNAMIC_FILLS says how to fill it: no page is skipped silently.

const APP_DIR = path.join(__dirname, "..", "..", "src", "app");
const FORBIDDEN_TEXT = "Bạn không có quyền xem trang này";
const BRANCH_COOKIE = "__Host-iem_branch";

/** The permission each staff page checks with checkPageAccess(); "[section]" pages use sections.ts. */
const PAGE_PERMISSIONS: Record<string, SectionPermission | "per-section"> = {
  "/staff": null,
  "/staff/[section]": "per-section",
  // Lead pipeline (issue #108): the student-records roles read (the accountant read-only); owner, branch managers and sales add.
  // Promotions (issue #110): owner, branch managers, accountants and sales (active only); HR and teachers are refused (AC6).
  "/staff/promotions": { action: "read", resource: "promotions" },
  // Vouchers (issue #148, behind FEATURE_VOUCHERS): the same readers as promotions (owner, branch managers, accountants, sales); HR and teachers: 403.
  "/staff/promotions/vouchers": { action: "read", resource: "promotions" },
  // Referrals (issue #149, behind FEATURE_REFERRALS): the referral readers (owner, branch managers, accountants, sales); HR and teachers: 403.
  "/staff/promotions/referrals": { action: "read", resource: "referrals" },
  // Approvals of manual discounts (issue #147, behind FEATURE_MANUAL_DISCOUNTS): owner, branch managers, accountants and sales (their own enrolments' requests); HR and teachers: 403.
  "/staff/approvals": { action: "read", resource: "discount_requests" },
  // "Cần duyệt" (issue #163, behind FEATURE_OWNER_APPROVALS): the owner's inbox and decision screens; every other role is refused (403, audited).
  "/staff/approvals/m": { action: "read", resource: "owner_approvals" },
  "/staff/approvals/m/[type]/[id]": { action: "read", resource: "owner_approvals" },
  "/staff/leads": { action: "read", resource: "leads" },
  "/staff/leads/new": { action: "write", resource: "leads" },
  "/staff/students/import": { action: "write", resource: "import" },
  "/staff/courses": { action: "read", resource: "courses" },
  "/staff/rooms": { action: "read", resource: "rooms" },
  "/staff/rooms/calendar": { action: "read", resource: "room_bookings" },
  // Weekly calendar (issue #140): owner, branch managers, sales, accountants and HR read; teachers are refused (their own week is the timetable).
  "/staff/schedule": { action: "read", resource: "schedule_calendar" },
  "/staff/holidays": { action: "read", resource: "holidays" },
  "/staff/teachers": { action: "read", resource: "teachers" },
  "/staff/teachers/[teacherId]/timetable": { action: "read", resource: "teacher_timetable" },
  // Teacher availability (issue #103): every office role reads its branches (accountants and sales read only); the
  // grid refuses a teacher (their own week is the editor), the teacher's own page opens for the teacher login's profile.
  "/staff/teachers/availability": { action: "read", resource: "teacher_availability" },
  "/staff/teachers/[teacherId]/availability": { action: "read", resource: "teacher_availability" },
  // Leave requests (issue #104): the notification list is every staff user's own; a request opens for the owner, HR,
  // branch managers (their branches' parts) and the teacher (their own); sales and accountants are refused.
  "/staff/notifications": null,
  "/staff/leave/[leaveRequestId]": { action: "read", resource: "leave_requests" },
  // Leave decisions (issue #105): the inbox and a part open for the owner, branch managers and HR (HR view only);
  // sales, accountants and teachers (My leave) are refused. The cover list is for the owner and branch managers.
  "/staff/leave": { action: "read", resource: "leave_requests" },
  "/staff/leave/parts/[partId]": { action: "read", resource: "leave_requests" },
  "/staff/leave/cover": { action: "read", resource: "leave_decisions" },
  // Substitute picker (issue #106): the owner and branch managers of the lesson's branch; HR, accountants, sales and teachers are refused.
  "/staff/leave/cover/[sessionId]": { action: "read", resource: "substitutes" },
  // Teacher pay rates (issue #141): owner, accountants, HR and branch managers of the branch; a teacher only their
  // own (the page opened here is the teacher login's own profile); sales are refused.
  "/staff/teachers/[teacherId]/pay-rates": { action: "read", resource: "teacher_pay" },
  // Payroll (issue #142): owner, accountants, HR and branch managers (their branches); teachers and sales are refused.
  // Teacher pay rates list (issue #306): the pay readers; teachers and sales are refused.
  "/staff/payroll/rates": { action: "read", resource: "teacher_pay" },
  "/staff/payroll": { action: "read", resource: "teacher_pay" },
  "/staff/payroll/[periodId]": { action: "read", resource: "teacher_pay" },
  "/staff/payroll/[periodId]/teachers/[teacherId]": { action: "read", resource: "teacher_pay" },
  "/staff/classes": { action: "read", resource: "classes" },
  "/staff/classes/[classId]": { action: "read", resource: "classes" },
  "/staff/students": { action: "read", resource: "students" },
  "/staff/students/[studentId]": { action: "read", resource: "students" },
  "/staff/students/new": { action: "write", resource: "students" },
  "/staff/students/[studentId]/edit": { action: "write", resource: "students" },
  "/staff/students/[studentId]/enrol": { action: "write", resource: "enrolments" },
  "/staff/students/[studentId]/absences": { action: "write", resource: "students" },
  // Merging duplicate records (issue #171, behind FEATURE_RECORD_MERGE): the owner and branch managers of the branch; sales, accountants, HR and teachers are refused (AC4).
  "/staff/students/[studentId]/merge": { action: "write", resource: "record_merge" },
  // Payment schedule of an enrolment (issue #83): the tuition roles of the branch; HR and
  // teachers are refused (AC6).
  "/staff/students/[studentId]/enrolments/[enrolmentId]": { action: "read", resource: "tuition" },
  // Registration form (issue #88): the tuition roles of the branch; HR and teachers are refused (AC5).
  "/staff/students/[studentId]/enrolments/[enrolmentId]/registration-form": { action: "read", resource: "tuition" },
  // Receipt (issue #85): the tuition roles of the branch; HR and teachers are refused (AC5).
  "/staff/receipts/[receiptId]": { action: "read", resource: "tuition" },
  // Tuition ledger (issue #89): the tuition roles; HR and teachers are refused (AC6).
  "/staff/tuition/ledger": { action: "read", resource: "tuition" },
  // Overdue list and My tasks (issue #118): the tuition roles; HR and teachers are refused (AC7).
  "/staff/tuition/overdue": { action: "read", resource: "tuition" },
  "/staff/tuition/tasks": { action: "read", resource: "tuition" },
  // Students returning from a pause (issue #123): owner, branch managers and accountants; sales, HR and teachers are refused (AC5).
  "/staff/tuition/pause-returns": { action: "read", resource: "pauses" },
  // Business performance (issue #156): the hub redirects to the money section, which checks finance_reports (owner, branch
  // managers and accountants); sales, HR and teachers are refused and it is audited once (the hub writes nothing).
  "/staff/overview": { action: "read", resource: "finance_reports" },
  "/staff/overview/money": { action: "read", resource: "finance_reports" },
  "/staff/overview/students": { action: "read", resource: "finance_reports" },
  // Teaching and parents (issue #158) and the list behind its figures: the same roles as the money figures (owner, branch managers and
  // accountants); sales, HR and teachers are refused and it is audited once.
  "/staff/overview/teaching": { action: "read", resource: "finance_reports" },
  "/staff/overview/teaching/list": { action: "read", resource: "finance_reports" },
  // Branch comparison (issue #160): the same roles; sales, HR and teachers are refused and it is audited once.
  "/staff/overview/compare": { action: "read", resource: "finance_reports" },
  // Costs and teaching margin (issue #159, ADR 0024): the owner; a branch manager or accountant only when the tenant setting
  // reports.teaching_margin_roles names the role (empty in the seed, so they are refused here too: see MARGIN_REFUSED below); HR, sales and teachers are refused.
  "/staff/overview/costs": { action: "read", resource: "teaching_margin" },
  // Earned and outstanding report (issue #168): owner, branch managers and accountants; sales, HR and teachers are refused (AC4).
  "/staff/reports/earned-outstanding": { action: "read", resource: "finance_reports" },
  // Cash collected, refunds, transfers and pauses report (issue #167): the same roles; sales, HR and teachers are refused (AC5).
  "/staff/reports/cash-collected": { action: "read", resource: "finance_reports" },
  // Discount, referral and promotion usage report (issue #166): owner, branch managers and accountants; sales, HR and teachers are refused (AC5).
  "/staff/reports/promotions": { action: "read", resource: "finance_reports" },
  // Pay and commission report (issue #170): owner, branch managers, accountants and HR (pay section); sales and teachers are refused (AC3).
  "/staff/reports/pay-commission": { action: "read", resource: "pay_report" },
  // Students report and its drill-down list (issue #169): owner, branch managers, accountants and sales (no money in it); HR and teachers are refused (AC4).
  "/staff/reports/students": { action: "read", resource: "student_reports" },
  "/staff/reports/students/list": { action: "read", resource: "student_reports" },
  // Center rules (issue #78): the owner edits, branch managers read; everyone else is refused.
  "/staff/settings/rules": { action: "read", resource: "center_rules" },
  // Support access (#185, behind FEATURE_SUPPORT_ACCESS, on when the support login is set): the owner only; everyone else is refused and it is audited.
  "/staff/settings/support-access": { action: "read", resource: "settings" },
  // Audit log (issue #180): the owner only; everyone else is refused.
  "/staff/settings/audit-log": { action: "read", resource: "settings" },
  // Usage (issue #182): the owner only (resource `usage`); everyone else is refused.
  "/staff/settings/usage": { action: "read", resource: "usage" },
  // Data export (issue #181): the owner only (resource `data_export`); everyone else is refused.
  "/staff/settings/data-export": { action: "read", resource: "data_export" },
  // Users (issue #77): the owner only (resource `users`); everyone else is refused and it is audited.
  "/staff/settings/users": { action: "read", resource: "users" },
  // Alerts (issue #161, behind FEATURE_OWNER_ALERTS): the owner only (write owner_alerts, also for the accountant who may see alerts); everyone else is refused and it is audited.
  "/staff/settings/alerts": { action: "write", resource: "owner_alerts" },
  // Weekly summary (issue #162, behind FEATURE_WEEKLY_SUMMARY): the owner only (write weekly_summary); everyone else is refused and it is audited.
  "/staff/settings/weekly-summary": { action: "write", resource: "weekly_summary" },
  // Thông tin thêm của học viên (issue #172, behind FEATURE_STUDENT_FIELDS): the owner only (write student_fields).
  "/staff/settings/student-fields": { action: "write", resource: "student_fields" },
  // Commission rules (issue #151): owner, branch managers and accountants; sales only when the center allows it
  // (off in the seed, so they are refused here too: see SALES_REFUSED below); HR and teachers are refused.
  "/staff/settings/commission-rules": { action: "read", resource: "commission_rules" },
  // Commission (issue #152): owner, branch managers, accountants and sales (own lines); HR and teachers are refused.
  "/staff/commission": { action: "read", resource: "commission" },
  // Unassigned payments (issue #152 AC4): owner, branch managers and accountants; sales, HR and teachers are refused.
  "/staff/commission/unassigned": { action: "read", resource: "commission_unassigned" },
  // Commission statements (issue #153): owner, branch managers, accountants and sales (own approved); HR and teachers are refused.
  "/staff/commission/statements": { action: "read", resource: "commission_statements" },
  "/staff/commission/statements/[statementId]": { action: "read", resource: "commission_statements" },
  // Approvals (issue #153): the owner only.
  "/staff/commission/approvals": { action: "read", resource: "commission_statement_approval" },
  // Monthly sales targets (issue #150): owner, branch managers, accountants and sales (own target); HR and teachers are refused.
  "/staff/commission/targets": { action: "read", resource: "sales_targets" },
  // Sales dashboard (issue #164): owner, branch managers, accountants and sales (own figures); HR and teachers are refused.
  "/staff/commission/dashboard": { action: "read", resource: "sales_dashboard" },
  "/staff/courses/[courseId]/syllabus": { action: "read", resource: "courses" },
  // Renewal list and a course's renewal rule (issue #127): owner, branch managers, sales and the accountant
  // (read; only owner and branch managers set rules); HR and teachers are refused (AC5).
  "/staff/renewals": { action: "read", resource: "renewals" },
  "/staff/courses/[courseId]/renewal": { action: "read", resource: "renewal_rules" },
  // Message log and one message (issue #131): owner and branch managers; accountant, HR, sales and teachers are refused (AC6).
  // Review queue of parents' absence messages (issue #134, behind FEATURE_ABSENCE_MESSAGES): owner, branch managers and sales; the others are refused.
  "/staff/absences/review": { action: "read", resource: "absence_reviews" },
  "/staff/absences/review/[kind]/[id]": { action: "read", resource: "absence_reviews" },
  "/staff/messages": { action: "read", resource: "message_log" },
  "/staff/messages/[messageId]": { action: "read", resource: "message_log" },
  // Messages waiting for approval (issue #130): owner and branch managers; accountant, HR, sales and teachers are refused.
  "/staff/messages/approval": { action: "read", resource: "message_approval" },
  "/staff/messages/unmatched": { action: "read", resource: "unmatched_messages" },
  // Message texts, Zalo ids and sending modes (issue #130): the owner only; everyone else (branch managers too) is refused.
  "/staff/settings/messages": { action: "read", resource: "message_templates" },
  "/staff/settings/messages/[type]": { action: "read", resource: "message_templates" },
  // Teacher shell (issue #40): the timetable screens are for teachers, the owner and branch
  // managers (who get a pointer to the teacher list); sales, accountant and HR are refused.
  // Teacher pages not listed here (the placeholder sections) are open to all staff.
  "/teacher": { action: "read", resource: "teacher_timetable" },
  "/teacher/timetable": { action: "read", resource: "teacher_timetable" },
  // A teacher's own availability editor (issue #103): other roles are pointed to the grid.
  "/teacher/availability": { action: "read", resource: "teacher_availability" },
  // The teacher's leave form and "My leave" (issue #104): only the teacher uses them; other readers are pointed to the notifications, sales and accountants are refused.
  "/teacher/leave": { action: "read", resource: "leave_requests" },
  "/teacher/leave/new": { action: "read", resource: "leave_requests" },
  // The teacher's own notifications (issue #353): every staff user reads their own.
  "/teacher/notifications": null,
  // A teacher's own pay rates, read-only (issue #141): same permission as the staff page; sales are refused.
  "/teacher/pay-rates": { action: "read", resource: "teacher_pay" },
  // "Cá nhân" (issue #143) links to the teacher's own pay; the pay pages are the teacher's own approved statements
  // (`own` pay, decided by the login's teacher profile). Owner, accountant, HR and branch managers are pointed to the staff
  // screens; sales are refused.
  "/teacher/me": { action: "read", resource: "teacher_timetable" },
  "/teacher/pay": { action: "read", resource: "teacher_pay" },
  "/teacher/pay/[periodId]": { action: "read", resource: "teacher_pay" },
  "/teacher/sessions/[sessionId]": { action: "read", resource: "teacher_timetable" },
  // Attendance (issue #41): the teacher's sheet sits with the session page; a session's
  // attendance from the class detail is read by every role with attendance (writes by role).
  "/teacher/sessions/[sessionId]/attendance": { action: "read", resource: "teacher_timetable" },
  "/staff/classes/[classId]/sessions/[sessionId]": { action: "read", resource: "attendance" },
  // Lesson report (issue #92): the teacher's screen sits with the session page; from the class
  // detail it is read by the student-records roles of the branch (HR refused, AC6).
  "/teacher/sessions/[sessionId]/report": { action: "read", resource: "teacher_timetable" },
  // A separate make-up lesson's sheet (issue #126): the booking's teacher, the owner and branch managers; the others are refused.
  "/teacher/makeup/[bookingId]": { action: "read", resource: "makeup_booking_marks" },
  "/staff/classes/[classId]/sessions/[sessionId]/report": { action: "read", resource: "lesson_reports" },
  // Class tests and scores (issue #173): the student-records roles of the branch and a teacher of the class read
  // (the teacher's phone screens sit under /teacher/classes); HR is refused (AC3), another teacher's class is a 404 (AC4).
  "/staff/classes/[classId]/assessments": { action: "read", resource: "class_assessments" },
  "/staff/classes/[classId]/assessments/[assessmentId]": { action: "read", resource: "class_assessments" },
  // Placement tests (issue #165): the teacher's own page lists only the tests they lead; the owner, branch managers, sales and
  // the accountant read (they are pointed to the lead list); HR is refused (AC3).
  "/teacher/placement-tests": { action: "read", resource: "placement_tests" },
  "/teacher/classes/[classId]/assessments": { action: "read", resource: "class_assessments" },
  "/teacher/classes/[classId]/assessments/[assessmentId]": { action: "read", resource: "class_assessments" },
};

/** The branch-1 seed enrolment with a two-instalment schedule and one payment (#72, #83). */
const RECEIPT_PLACEHOLDER = "00000000-0000-4000-8000-000000000000";
const STATEMENT_PLACEHOLDER = "00000000-0000-4000-8000-000000000001";
const LEAVE_PLACEHOLDER = "00000000-0000-4000-8000-000000000002";
const LEAVE_PART_PLACEHOLDER = "00000000-0000-4000-8000-000000000003";
const SHEET_PLACEHOLDER = "00000000-0000-4000-8000-000000000004";
const PAID1 = SEED.A.records.enrolments.find((e) => e.id === SEED.A.records.payments.find((p) => p.branchId === SEED.A.branches[0].id)!.enrolmentId)!;
const TN1A = SEED.A.records.schedule.classes.find((c) => c.code === "TN1-A")!;
const TN1A_SESSION = SEED.A.records.schedule.sessions.find((s) => s.classId === TN1A.id)!;

/**
 * Values for dynamic segments other than `/<shell>/[section]`, one per segment in order. A branch-1 seed student: roles
 * without branch 1 get the 404 page (no hint it exists), which is not a refusal. A branch-1
 * seed class of the teacher login (TN1-A): sales (branch 2) get the 404 page. The teacher
 * login's own profile and one of its sessions for the timetable pages (issue #40).
 */
const DYNAMIC_FILLS: Record<string, string | string[]> = {
  // An item that does not exist (issue #134): the roles without the permission are refused before any lookup.
  "/staff/absences/review/[kind]/[id]": ["messages", "00000000-0000-4000-8000-000000000005"],
  // Teacher 1 (the teacher login, branches 1 and 2): the teacher's own; a branch-1 manager's.
  "/staff/teachers/[teacherId]/timetable": SEED.A.records.schedule.teachers[0].id,
  "/staff/teachers/[teacherId]/pay-rates": SEED.A.records.schedule.teachers[0].id,
  "/staff/teachers/[teacherId]/availability": SEED.A.records.schedule.teachers[0].id,
  // The seeded open period (2020-02, drafts of teachers 1 and 3) and teacher 1, who has a draft part in it (#142).
  "/staff/payroll/[periodId]": SEED.A.records.pay.periods[1].id,
  "/staff/payroll/[periodId]/teachers/[teacherId]": [SEED.A.records.pay.periods[1].id, SEED.A.records.schedule.teachers[0].id],
  // The seeded approved period (2020-01): teacher 1, the teacher login, has approved statements in it (#143).
  "/teacher/pay/[periodId]": SEED.A.records.pay.periods[0].id,
  // A session of TN1-A (teacher 1, branch 1).
  "/teacher/sessions/[sessionId]": TN1A_SESSION.id,
  "/teacher/sessions/[sessionId]/attendance": TN1A_SESSION.id,
  "/staff/classes/[classId]": TN1A.id,
  // The same session for the substitute picker (#106): the roles without the permission are refused before any lookup.
  "/staff/leave/cover/[sessionId]": TN1A_SESSION.id,
  "/staff/classes/[classId]/sessions/[sessionId]": [TN1A.id, TN1A_SESSION.id],
  // A test sheet of TN1-A (teacher 1, branch 1), made by the database helper before the tests run (#173).
  "/staff/classes/[classId]/assessments": TN1A.id,
  "/staff/classes/[classId]/assessments/[assessmentId]": [TN1A.id, SHEET_PLACEHOLDER],
  "/teacher/classes/[classId]/assessments": TN1A.id,
  "/teacher/classes/[classId]/assessments/[assessmentId]": [TN1A.id, SHEET_PLACEHOLDER],
  "/teacher/sessions/[sessionId]/report": TN1A_SESSION.id,
  "/staff/classes/[classId]/sessions/[sessionId]/report": [TN1A.id, TN1A_SESSION.id],
  "/staff/students/[studentId]": SEED.A.records.students.find((s) => s.branchId === SEED.A.branches[0].id)!.id,
  "/staff/students/[studentId]/edit": SEED.A.records.students.find((s) => s.branchId === SEED.A.branches[0].id)!.id,
  "/staff/students/[studentId]/enrol": SEED.A.records.students.find((s) => s.branchId === SEED.A.branches[0].id)!.id,
  "/staff/students/[studentId]/absences": SEED.A.records.students.find((s) => s.branchId === SEED.A.branches[0].id)!.id,
  "/staff/students/[studentId]/merge": SEED.A.records.students.find((s) => s.branchId === SEED.A.branches[0].id)!.id,
  "/staff/courses/[courseId]/syllabus": SEED.A.records.courses[0].id,
  // Offered at both branches (the seed's first course): every renewal reader has a branch where it is offered.
  "/staff/courses/[courseId]/renewal": SEED.A.records.courses[0].id,
  // Sales (branch 2 only) get the 404 page for this branch-1 enrolment.
  "/staff/students/[studentId]/enrolments/[enrolmentId]": [PAID1.studentId, PAID1.id],
  "/staff/students/[studentId]/enrolments/[enrolmentId]/registration-form": [PAID1.studentId, PAID1.id],
  // The seeded receipt's id is only known from the database: the placeholder is replaced before the tests run.
  "/staff/receipts/[receiptId]": RECEIPT_PLACEHOLDER,
  // An approved statement of branch 1 (issue #153), also made by the database helper before the tests run: sales
  // (branch 2) get the 404 page for it, the other office roles open it.
  "/staff/commission/statements/[statementId]": STATEMENT_PLACEHOLDER,
  // The seeded leave request of the teacher login (issue #104), found in the database before the tests run.
  "/staff/leave/[leaveRequestId]": LEAVE_PLACEHOLDER,
  // The seeded request's branch-1 part (issue #105), found in the database before the tests run.
  "/staff/leave/parts/[partId]": LEAVE_PART_PLACEHOLDER,
  // The seeded absent notice of center A (branch 1): the other branch's manager gets the 404 page, the
  // roles without the permission are refused before any lookup.
  // A booking that does not exist: the roles without the permission are refused before any lookup (#126).
  "/teacher/makeup/[bookingId]": "00000000-0000-4000-8000-0000000000b0",
  "/staff/messages/[messageId]": `00000000-0000-4000-800b-${SEED.A.id.slice(-12)}`, // scripts/db/seed-lib.mts sentMessageSeedId
  // A waiting-item screen (issue #163): an id that does not exist, so the roles without the permission are refused before any lookup and the owner meets the "no longer waiting" page.
  "/staff/approvals/m/[type]/[id]": ["discount", "00000000-0000-4000-8000-0000000000a1"],
  // A message type (issue #130): the owner opens it, everyone else is refused before the type is read.
  "/staff/settings/messages/[type]": "absent_notice",
};

type StaffPage = { path: string; permission: SectionPermission; shell: ShellKind };
type Discovery = { patterns: string[]; pages: StaffPage[]; unhandled: string[] };

function pagePatterns(dir: string, segments: string[]): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (entry.name.startsWith("_")) continue;
      const next = /^\(.*\)$/.test(entry.name) ? segments : [...segments, entry.name];
      found.push(...pagePatterns(path.join(dir, entry.name), next));
    } else if (/^page\.(tsx|ts|jsx|js)$/.test(entry.name)) {
      found.push(`/${segments.join("/")}`);
    }
  }
  return found.sort();
}

/**
 * Every concrete page URL of a shell, with the permission it needs. Patterns with a dynamic
 * segment other than the shell's own `/<shell>/[section]` are returned in `unhandled`.
 */
function discoverPages(shell: "staff" | "teacher"): Discovery {
  const patterns = pagePatterns(path.join(APP_DIR, shell), [shell]);
  const pages: StaffPage[] = [];
  const unhandled: string[] = [];
  for (const pattern of patterns) {
    const declared = PAGE_PERMISSIONS[pattern] ?? null;
    if (pattern === `/${shell}/[section]`) {
      for (const section of sectionSegments(shell)) {
        const p = pattern.replace("[section]", section);
        // A static page with the same path wins over the dynamic one.
        if (patterns.includes(p)) continue;
        pages.push({ path: p, permission: shell === "staff" ? staffSectionPermission(section) : null, shell });
      }
    } else if (pattern.includes("[") && Object.hasOwn(DYNAMIC_FILLS, pattern)) {
      const fills = [DYNAMIC_FILLS[pattern]].flat();
      let i = 0;
      const p = pattern.replace(/\[[^\]]+\]/g, () => fills[i++]);
      pages.push({ path: p, permission: declared === "per-section" || declared === undefined ? null : declared, shell });
    } else if (pattern.includes("[")) {
      unhandled.push(pattern);
    } else {
      pages.push({ path: pattern, permission: declared === "per-section" || declared === undefined ? null : declared, shell });
    }
  }
  return { patterns, pages, unhandled };
}

const STAFF = discoverPages("staff");
test.beforeAll(async () => {
  const { id } = await receiptOfEnrolment(SEED.A, PAID1.id);
  const statementId = await ensureStatementFixture(SEED.A, SEED.A.branches[0].id);
  const leaveId = await seededLeaveRequestId(SEED.A);
  const leavePartId = await seededLeavePartId(SEED.A, SEED.A.branches[0].id);
  const sheetId = await ensureAssessmentSheetFixture(SEED.A, TN1A.id);
  for (const p of STAFF.pages) {
    p.path = p.path.replace(RECEIPT_PLACEHOLDER, id).replace(STATEMENT_PLACEHOLDER, statementId).replace(LEAVE_PLACEHOLDER, leaveId).replace(LEAVE_PART_PLACEHOLDER, leavePartId).replace(SHEET_PLACEHOLDER, sheetId);
  }
  for (const p of TEACHER.pages) p.path = p.path.replace(SHEET_PLACEHOLDER, sheetId);
});
const TEACHER = discoverPages("teacher");
const desktopOnly = (info: TestInfo) => test.skip(info.project.name !== "desktop", "runs once (desktop project)");

/** Pages the map lets sales open but a tenant setting closes (off in the seed): sales are refused and it is audited. */
const SALES_REFUSED = new Set(["/staff/settings/commission-rules"]);

/** The costs page (#159): the map lets a branch manager and an accountant in, the tenant setting (empty in the seed) closes it: refused and audited. */
const MARGIN_REFUSED = new Set(["/staff/overview/costs"]);

/**
 * Payroll pages (issue #142): the map gives a teacher `own` pay, but these staff screens have no "own" rows (a
 * teacher's view of their pay is #143's), so a teacher is refused here and it is audited. The availability grid (#103)
 * is refused to a teacher the same way: their own week is the editor.
 */
const TEACHER_REFUSED = (path: string) =>
  path === "/staff/payroll" ||
  path.startsWith("/staff/payroll/") ||
  path === "/staff/teachers/availability" ||
  // Leave inbox and parts (#105): a teacher's `own` scope has no staff inbox (their view is My leave).
  path === "/staff/leave" ||
  path.startsWith("/staff/leave/parts/");

const ctxOf = (role: string): PermissionContext => {
  const u = seedUser(SEED.A, role);
  return {
    tenantId: SEED.A.id,
    userId: u.id,
    role: u.role,
    branchIds: u.role === "owner" ? SEED.A.branches.map((b) => b.id) : u.branchIds,
  };
};

/** Waits until the page's own content (heading or refusal) is rendered. */
async function settled(page: Page) {
  await expect(page.locator("main").getByRole("heading", { level: 1 }).or(page.getByText(FORBIDDEN_TEXT)).first()).toBeVisible();
}

// The owner's walk opens the unmatched messages list (#135): its audit entry would block a rollback of 0186.
test.afterAll(async () => {
  await deleteUnmatchedMessages(SEED.A, { marker: "isolation-pages-none", ids: [] });
});

test("discovery: every staff page declares its permission, the dynamic sections expand, and no dynamic page is left out", ({}, info) => {
  desktopOnly(info);
  // Any dynamic segment other than /<shell>/[section], staff or teacher, must be taught here.
  expect(STAFF.unhandled, "teach isolation-pages.spec.ts how to fill these staff segments").toEqual([]);
  expect(TEACHER.unhandled, "teach isolation-pages.spec.ts how to fill these teacher segments").toEqual([]);
  for (const pattern of STAFF.patterns) {
    expect(Object.hasOwn(PAGE_PERMISSIONS, pattern), `${pattern}: add it to PAGE_PERMISSIONS`).toBe(true);
  }
  for (const pattern of Object.keys(PAGE_PERMISSIONS)) expect([...STAFF.patterns, ...TEACHER.patterns], "stale PAGE_PERMISSIONS entry").toContain(pattern);
  expect(STAFF.pages.map((p) => p.path)).toEqual(expect.arrayContaining(["/staff", "/staff/tuition", "/staff/students/import"]));
  expect(TEACHER.pages.length).toBeGreaterThan(1);
  // Every staff role of the schema has a seed user, so the matrix below covers all roles.
  for (const role of STAFF_ROLES) expect(seedUser(SEED.A, role), `seed user for ${role}`).toBeDefined();
});

test("center A's session replayed on center B's subdomain opens no staff or teacher page", async ({ page, baseURL, context }, info) => {
  test.setTimeout(120_000); // walks every staff and teacher page
  desktopOnly(info);
  await signIn(page, baseURL, CENTER_A.label, "owner");
  const session = (await context.cookies()).find((c) => c.name === SESSION_COOKIE)!;
  await context.addCookies([{ ...session, domain: new URL(centerUrl(baseURL, CENTER_B.label)).hostname }]);
  for (const p of [...STAFF.pages, ...TEACHER.pages]) {
    await page.goto(centerUrl(baseURL, CENTER_B.label, p.path));
    await contentLoaded(page);
    await expect(page, p.path).toHaveURL(centerUrl(baseURL, CENTER_B.label, "/login"));
    await expect(page.getByText(CENTER_A.name)).toHaveCount(0);
  }
});

// Permission matrix for pages: every staff role (STAFF_ROLES) of center A against every staff
// and teacher page that checks a permission. The refusal is shown in the page and audited
// (`permission.denied`) exactly once per refused visit; the entries are those written with this
// test's own user agent, so the phone and desktop runs cannot satisfy each other's checks.
for (const role of STAFF_ROLES) {
  test(`${role}: staff pages open or refuse exactly as the permission map says, and refusals are audited`, async ({ browser, baseURL }) => {
    test.setTimeout(120_000); // walks every staff and teacher page
    const ua = auditMarker();
    const context = await browser.newContext({ userAgent: ua });
    try {
      const page = await context.newPage();
      const ctx = ctxOf(role);
      const before = await deniedEntriesTagged(SEED.A, ctx.userId, ua);
      expect(before).toEqual([]);
      await signIn(page, baseURL, CENTER_A.label, role);
      const denied: string[] = [];
      for (const p of [...STAFF.pages, ...TEACHER.pages]) {
        // The import page also opens for tuition writers (payment history import, #87) and for HR (teacher files, #177).
        const allowed =
          p.permission === null ||
          (can(ctx, p.permission.action, p.permission.resource) && !(role === "sales" && SALES_REFUSED.has(p.path)) && !((role === "branch_manager" || role === "accountant") && MARGIN_REFUSED.has(p.path)) && !(role === "teacher" && TEACHER_REFUSED(p.path))) ||
          (p.path === "/staff/students/import" && (can(ctx, "write", "tuition") || can(ctx, "write", "teachers")));
        await page.goto(centerUrl(baseURL, CENTER_A.label, p.path));
        await settled(page);
        await expect(page.getByText(FORBIDDEN_TEXT), `${role} ${p.path}`).toHaveCount(allowed ? 0 : 1);
        if (!allowed && p.permission) denied.push(`${p.permission.resource}.${p.permission.action}`);
      }
      // Not vacuous: settings is owner-only, so every other role meets at least one refusal.
      if (role === "owner") expect(denied).toEqual([]);
      else expect(denied.length, `${role} should be refused somewhere`).toBeGreaterThan(0);
      const fresh = newEntries(before, await deniedEntriesTagged(SEED.A, ctx.userId, ua));
      // Exactly one entry per refused visit (issue #70), for exactly the refused permissions:
      // each refusal is audited once, and no page the role may open writes one.
      const keys = fresh.map((e) => e.data?.permission).sort();
      expect(keys, `${role}: one permission.denied entry per refused page visit`).toEqual([...denied].sort());
      for (const e of fresh) expect(e.data?.role).toBe(role);
    } finally {
      await context.close();
    }
  });
}

// Issue #70: with Partial Prefetching a page request is rendered twice (the response and an
// embedded runtime prefetch); the refusal must still be audited once per visit, whether the
// page is loaded as a document or reached by a client-side navigation.
test("one refused visit writes exactly one permission.denied entry, by document load and by client navigation", async ({ browser, baseURL }, info) => {
  // A section the teacher is refused; its menu entry is hidden since #658.
  desktopOnly(info);
  const ua = auditMarker();
  const context = await browser.newContext({ userAgent: ua });
  try {
    const page = await context.newPage();
    const ctx = ctxOf("teacher");
    const settings = staffSectionPermission("students");
    expect(settings && can(ctx, settings.action, settings.resource), "teacher is refused students").toBe(false);
    const key = `${settings!.resource}.${settings!.action}`;
    const before = await deniedEntriesTagged(SEED.A, ctx.userId, ua);
    await signIn(page, baseURL, CENTER_A.label, "teacher");
    // The staff home (open to all) and its menu prefetches write nothing.
    await settled(page);
    expect(newEntries(before, await deniedEntriesTagged(SEED.A, ctx.userId, ua))).toEqual([]);

    // The menu no longer offers a page the teacher is refused (#658), so the client-side navigation goes through the Next router.
    await expect(page.getByRole("navigation").getByRole("link", { name: "Học viên", exact: true })).toHaveCount(0);
    await page.evaluate(() => (window as unknown as { next: { router: { push: (href: string) => void } } }).next.router.push("/staff/students"));
    await expect(page).toHaveURL(centerUrl(baseURL, CENTER_A.label, "/staff/students"));
    await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
    const afterClick = newEntries(before, await deniedEntriesTagged(SEED.A, ctx.userId, ua));
    expect(afterClick.map((e) => e.data?.permission)).toEqual([key]);

    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students"));
    await expect(page.getByText(FORBIDDEN_TEXT)).toBeVisible();
    const afterLoad = newEntries(before, await deniedEntriesTagged(SEED.A, ctx.userId, ua));
    expect(afterLoad.map((e) => e.data?.permission)).toEqual([key, key]);
  } finally {
    await context.close();
  }
});

test("a branch-1 user with the branch cookie set to branch 2 (or another center's branch) sees only branch 1", async ({ page, baseURL, context }) => {
  // It walks every staff page twice, so the time grows with each new page (about 2 minutes on a loaded machine).
  test.setTimeout(240_000);
  await signIn(page, baseURL, CENTER_A.label, "branch_manager");
  const [branch1, branch2] = SEED.A.branches;
  const host = new URL(centerUrl(baseURL, CENTER_A.label)).hostname;
  for (const value of [branch2.id, SEED.B.branches[0].id]) {
    await context.addCookies([{ name: BRANCH_COOKIE, value, domain: host, path: "/", secure: true, httpOnly: true, sameSite: "Lax" }]);
    // The import page offers the user's branches and starts on the cookie's branch if allowed.
    await page.goto(centerUrl(baseURL, CENTER_A.label, "/staff/students/import"));
    const picker = page.getByRole("combobox", { name: "Chi nhánh" }).last();
    await expect(picker).toHaveText(branch1.name);
    await picker.click();
    await expect(page.getByRole("option")).toHaveText([branch1.name]);
    await page.keyboard.press("Escape");
    for (const p of STAFF.pages) {
      await page.goto(centerUrl(baseURL, CENTER_A.label, p.path));
      await contentLoaded(page);
      await settled(page);
      await expect(page.getByText(branch2.name), `${p.path} with cookie ${value}`).toHaveCount(0);
      await expect(page.getByText(SEED.B.branches[0].name)).toHaveCount(0);
    }
  }
});

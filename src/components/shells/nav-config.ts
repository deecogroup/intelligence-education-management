import {
  AlarmClockIcon,
  BadgeCheckIcon,
  BellRingIcon,
  MailIcon,
  ListPlusIcon,
  InboxIcon,
  MailCheckIcon,
  MessageCircleQuestionIcon,
  MailQuestionIcon,
  MessageSquareMoreIcon,
  FileSpreadsheetIcon,
  FileUpIcon,
  BadgePercentIcon,
  BookOpenIcon,
  CalendarClockIcon,
  CalendarDaysIcon,
  CalendarOffIcon,
  CalendarRangeIcon,
  ClipboardCheckIcon,
  UserRoundXIcon,
  UserRoundPlusIcon,
  ChartColumnIcon,
  DownloadIcon,
  CirclePauseIcon,
  ClipboardListIcon,
  EllipsisIcon,
  DoorOpenIcon,
  GaugeIcon,
  GraduationCapIcon,
  HandCoinsIcon,
  HouseIcon,
  BanknoteIcon,
  CoinsIcon,
  CalculatorIcon,
  LandmarkIcon,
  LayoutDashboardIcon,
  LibraryIcon,
  LifeBuoyIcon,
  MessageSquareTextIcon,
  ListChecksIcon,
  ScrollTextIcon,
  NotebookPenIcon,
  ReceiptTextIcon,
  SettingsIcon,
  TargetIcon,
  PercentIcon,
  RefreshCwIcon,
  SlidersHorizontalIcon,
  SunIcon,
  UserIcon,
  UserCogIcon,
  UserPlusIcon,
  UsersIcon,
  UsersRoundIcon,
  TrendingUpIcon,
  WalletIcon,
  type LucideIcon,
} from "lucide-react";

export type NavItem = {
  /** Path segment under the shell's base path; "" is the shell's home. */
  segment: string;
  /** Path segment the item opens when it differs from `segment` (the import entry sits at three places, one page). */
  target?: string;
  /** i18n key under `shell.<shell>.nav`. */
  labelKey: string;
  icon: LucideIcon;
  /** Other sections of the shell whose pages light this item up too (portal "Thêm" holds absence and attendance). */
  alsoActiveFor?: string[];
  /** Shown only to users with this permission in at least one branch (the page and API check it again). */
  requires?: { action: "read" | "write"; resource: "owner_alerts" | "weekly_summary" | "student_fields" | "tuition" | "leads" | "renewals" | "settings" | "center_rules" | "pauses" | "finance_reports" | "student_reports" | "commission_rules" | "commission" | "commission_unassigned" | "commission_statements" | "commission_statement_approval" | "owner_approvals" | "sales_targets" | "promotions" | "discount_requests" | "sales_dashboard" | "teacher_pay" | "message_log" | "absence_reviews" | "message_approval" | "unmatched_messages" | "message_templates" | "pay_report" | "teacher_availability" | "leave_requests" | "leave_decisions" | "users" | "usage" | "data_export" };
};

export type ShellKind = "staff" | "teacher" | "portal";

export const SHELL_BASE: Record<ShellKind, string> = {
  staff: "/staff",
  teacher: "/teacher",
  portal: "/portal",
};

export const NAV: Record<ShellKind, NavItem[]> = {
  staff: [
    { segment: "", labelKey: "dashboard", icon: LayoutDashboardIcon },
    // Business performance (issue #156): the money section needs finance reports (owner, branch managers, accountants); #157 widens it when it adds a section other roles read.
    { segment: "overview", labelKey: "businessOverview", icon: TrendingUpIcon, requires: { action: "read", resource: "finance_reports" } },
    // Lead pipeline (issue #108): the student-records roles; HR and teachers never see it.
    { segment: "leads", labelKey: "leads", icon: UserPlusIcon, requires: { action: "read", resource: "leads" } },
    { segment: "students", labelKey: "students", icon: UsersIcon },
    // Import wizard (issue #646): one entry, placed by role (under Students, under Teachers or next to Tuition); the layout shows only the one that applies, and none while FEATURE_IMPORT_WIZARD is off.
    { segment: "students/import", labelKey: "import", icon: FileUpIcon },
    // Review queue of parents' absence messages (issue #134): behind FEATURE_ABSENCE_MESSAGES (the layout hides it while off).
    { segment: "absences/review", labelKey: "absenceReview", icon: MessageCircleQuestionIcon, requires: { action: "read", resource: "absence_reviews" } },
    { segment: "enrolments", labelKey: "enrolments", icon: ClipboardListIcon },
    // Renewal list (issue #127): owner, branch managers, sales and the accountant; HR and teachers never see it.
    { segment: "renewals", labelKey: "renewals", icon: RefreshCwIcon, requires: { action: "read", resource: "renewals" } },
    { segment: "courses", labelKey: "courses", icon: LibraryIcon },
    { segment: "classes", labelKey: "classes", icon: GraduationCapIcon },
    { segment: "schedule", labelKey: "schedule", icon: CalendarDaysIcon },
    { segment: "rooms", labelKey: "rooms", icon: DoorOpenIcon },
    // Room calendar and bookings (issue #107): every staff role reads (a teacher only their own); owner, branch managers and sales book.
    { segment: "rooms/calendar", labelKey: "roomCalendar", icon: CalendarRangeIcon },
    { segment: "holidays", labelKey: "holidays", icon: CalendarOffIcon },
    { segment: "teachers", labelKey: "teachers", icon: BookOpenIcon },
    { segment: "teachers/import", target: "students/import", labelKey: "import", icon: FileUpIcon },
    // Teacher availability grid (issue #103): every office role reads its branches; teachers have their own editor. Behind FEATURE_TEACHER_AVAILABILITY (the layout hides it while off).
    { segment: "teachers/availability", labelKey: "teacherAvailability", icon: CalendarClockIcon, requires: { action: "read", resource: "teacher_availability" } },
    // Leave inbox and the branch's "needs substitute" list (issue #105): owner, branch managers (HR reads the inbox only). Behind FEATURE_LEAVE_REQUESTS and hidden from teachers (their view is My leave) by the layout.
    { segment: "leave", labelKey: "leave", icon: ClipboardCheckIcon, requires: { action: "read", resource: "leave_requests" } },
    { segment: "leave/cover", labelKey: "leaveCover", icon: UserRoundPlusIcon, requires: { action: "read", resource: "leave_decisions" } },
    // Payroll (issue #142): owner, accountants, HR and branch managers (their branches); sales and teachers never see it.
    { segment: "payroll", labelKey: "payroll", icon: CalculatorIcon, requires: { action: "read", resource: "teacher_pay" } },
    // Teacher pay rates (issue #306): the pay roles reach each teacher's rates without the teacher list (accountants cannot open it).
    { segment: "payroll/rates", labelKey: "payrollRates", icon: CoinsIcon, requires: { action: "read", resource: "teacher_pay" } },
    { segment: "tuition", labelKey: "tuition", icon: WalletIcon },
    { segment: "tuition/import", target: "students/import", labelKey: "import", icon: FileUpIcon },
    // Under Tuition (issue #89): the ledger, for tuition readers only; HR and teachers never see it.
    { segment: "tuition/ledger", labelKey: "tuitionLedger", icon: ReceiptTextIcon, requires: { action: "read", resource: "tuition" } },
    // Overdue list and My tasks (issue #118): the same readers; sales see only their own tasks.
    { segment: "tuition/overdue", labelKey: "tuitionOverdue", icon: AlarmClockIcon, requires: { action: "read", resource: "tuition" } },
    { segment: "tuition/tasks", labelKey: "tuitionTasks", icon: ListChecksIcon, requires: { action: "read", resource: "tuition" } },
    // Students returning from a pause (issue #123): owner, branch managers and accountants.
    { segment: "tuition/pause-returns", labelKey: "tuitionPauseReturns", icon: CirclePauseIcon, requires: { action: "read", resource: "pauses" } },
    // Commission (issue #152): owner, branch managers, accountants and sales; HR and teachers never see it.
    { segment: "commission/dashboard", labelKey: "salesDashboard", icon: GaugeIcon, requires: { action: "read", resource: "sales_dashboard" } },
    { segment: "commission", labelKey: "commission", icon: HandCoinsIcon, requires: { action: "read", resource: "commission" } },
    { segment: "commission/unassigned", labelKey: "commissionUnassigned", icon: UserRoundXIcon, requires: { action: "read", resource: "commission_unassigned" } },
    // Commission statements (issue #153): the commission readers; the approvals list is the owner's.
    { segment: "commission/statements", labelKey: "commissionStatements", icon: FileSpreadsheetIcon, requires: { action: "read", resource: "commission_statements" } },
    { segment: "commission/approvals", labelKey: "commissionApprovals", icon: BadgeCheckIcon, requires: { action: "read", resource: "commission_statement_approval" } },
    { segment: "commission/targets", labelKey: "salesTargets", icon: TargetIcon, requires: { action: "read", resource: "sales_targets" } },
    { segment: "promotions", labelKey: "promotions", icon: BadgePercentIcon, requires: { action: "read", resource: "promotions" } },
    // Approvals (issue #147): manual discount requests. Owner, branch managers, accountants; sales see their own. Behind FEATURE_MANUAL_DISCOUNTS (the layout hides it while off).
    { segment: "approvals", labelKey: "approvals", icon: BadgeCheckIcon, requires: { action: "read", resource: "discount_requests" } },
    // "Cần duyệt" (issue #163): the owner's inbox of everything waiting for a decision, made for the phone. Owner only; behind FEATURE_OWNER_APPROVALS (the layout hides it while off).
    { segment: "approvals/m", labelKey: "ownerApprovals", icon: InboxIcon, requires: { action: "read", resource: "owner_approvals" } },
    // Message log (issue #131): owner and branch managers; everyone else never sees it.
    { segment: "messages", labelKey: "messages", icon: MessageSquareTextIcon, requires: { action: "read", resource: "message_log" } },
    // Messages waiting for approval (issue #130): owner and branch managers of the message's branch.
    { segment: "messages/approval", labelKey: "messageApproval", icon: MailCheckIcon, requires: { action: "read", resource: "message_approval" } },
    // Incoming Zalo messages that matched no parent (issue #135): the owner only.
    { segment: "messages/unmatched", labelKey: "messageUnmatched", icon: MailQuestionIcon, requires: { action: "read", resource: "unmatched_messages" } },
    { segment: "reports", labelKey: "reports", icon: ChartColumnIcon },
    // Reports > Finance > Earned and outstanding (issue #168): owner, branch managers and accountants.
    { segment: "reports/earned-outstanding", labelKey: "reportsEarnedOutstanding", icon: LandmarkIcon, requires: { action: "read", resource: "finance_reports" } },
    { segment: "reports/cash-collected", labelKey: "reportsCash", icon: BanknoteIcon, requires: { action: "read", resource: "finance_reports" } },
    // Reports > Finance > Pay and commission (issue #170): owner, branch managers, accountants and HR (commission section: not HR).
    // Reports > Promotions (issue #166): discounts, referrals and promotion usage; owner, branch managers and accountants. Behind FEATURE_PROMOTION_REPORTS (the layout hides it while off).
    { segment: "reports/promotions", labelKey: "reportsPromotions", icon: BadgePercentIcon, requires: { action: "read", resource: "finance_reports" } },
    { segment: "reports/pay-commission", labelKey: "reportsPayCommission", icon: HandCoinsIcon, requires: { action: "read", resource: "pay_report" } },
    // Reports > Students (issue #169): owner, branch managers, accountants and sales; HR and teachers never see it.
    { segment: "reports/students", labelKey: "reportsStudents", icon: UsersRoundIcon, requires: { action: "read", resource: "student_reports" } },
    // Settings (owner only) and, under it, Center rules (issue #78): the owner edits, branch managers
    // read, so a branch manager sees only the second entry. Other roles see neither.
    { segment: "settings", labelKey: "settings", icon: SettingsIcon, requires: { action: "read", resource: "settings" } },
    { segment: "settings/rules", labelKey: "centerRules", icon: SlidersHorizontalIcon, requires: { action: "read", resource: "center_rules" } },
    // Message texts, Zalo template ids, sending modes (issue #130): the owner only.
    { segment: "settings/messages", labelKey: "messageSettings", icon: MessageSquareMoreIcon, requires: { action: "read", resource: "message_templates" } },
    // Commission rules (issue #151): owner edits; accountant and branch manager read; sales only when the center allows (layout checks the setting).
    { segment: "settings/commission-rules", labelKey: "commissionRules", icon: PercentIcon, requires: { action: "read", resource: "commission_rules" } },
    // Users (issue #77): the owner only (the `users` resource; defaults row 59 is open).
    { segment: "settings/users", labelKey: "users", icon: UserCogIcon, requires: { action: "read", resource: "users" } },
    // Support access (#185, ADR 0027): the owner approves platform support visits; behind FEATURE_SUPPORT_ACCESS (the layout hides it while off).
    { segment: "settings/support-access", labelKey: "supportAccess", icon: LifeBuoyIcon, requires: { action: "read", resource: "settings" } },
    // Audit log (issue #180): the owner only.
    { segment: "settings/audit-log", labelKey: "auditLog", icon: ScrollTextIcon, requires: { action: "read", resource: "settings" } },
    // Usage (issue #182): the owner only.
    { segment: "settings/usage", labelKey: "usage", icon: ChartColumnIcon, requires: { action: "read", resource: "usage" } },
    // Alerts (issue #161): the owner only (write owner_alerts); behind FEATURE_OWNER_ALERTS (the layout hides it while off).
    { segment: "settings/alerts", labelKey: "ownerAlerts", icon: BellRingIcon, requires: { action: "write", resource: "owner_alerts" } },
    // Weekly summary (issue #162): the owner only (write weekly_summary); behind FEATURE_WEEKLY_SUMMARY (the layout hides it while off).
    { segment: "settings/weekly-summary", labelKey: "weeklySummary", icon: MailIcon, requires: { action: "write", resource: "weekly_summary" } },
    // The center's own student fields (issue #172): the owner only (write student_fields); behind FEATURE_STUDENT_FIELDS (the layout hides it while off).
    { segment: "settings/student-fields", labelKey: "studentFields", icon: ListPlusIcon, requires: { action: "write", resource: "student_fields" } },
    // Data export (issue #181): the owner only.
    { segment: "settings/data-export", labelKey: "dataExport", icon: DownloadIcon, requires: { action: "read", resource: "data_export" } },
  ],
  // Bottom navigation: four items for teachers; the portal has a fifth, "Thêm" (#176), which holds the
  // absence form (#97) and the other pages (BOTTOM_NAV_MAX).
  teacher: [
    { segment: "", labelKey: "today", icon: SunIcon },
    { segment: "timetable", labelKey: "timetable", icon: CalendarDaysIcon },
    { segment: "reports", labelKey: "reports", icon: NotebookPenIcon },
    { segment: "me", labelKey: "me", icon: UserIcon },
  ],
  portal: [
    { segment: "", labelKey: "home", icon: HouseIcon },
    { segment: "schedule", labelKey: "schedule", icon: CalendarDaysIcon },
    { segment: "learning", labelKey: "learning", icon: BookOpenIcon },
    // Payments (issue #132): hidden from a student account while the center hides payments from students (defaults row 31).
    { segment: "payments", labelKey: "tuition", icon: WalletIcon },
    // More (issue #176): absence report, attendance and make-up credits, results, syllabus, sign out.
    { segment: "more", labelKey: "more", icon: EllipsisIcon, alsoActiveFor: ["absence", "attendance"] },
  ],
};

/** Most items a bottom navigation holds: five still leave each about 75 px at 375 px. */
export const BOTTOM_NAV_MAX = 5;

export function navHref(shell: ShellKind, segment: string): string {
  return segment ? `${SHELL_BASE[shell]}/${segment}` : SHELL_BASE[shell];
}

/** Non-home sections, for placeholder pages until each feature ships. */
export function sectionSegments(shell: ShellKind): string[] {
  // Items nested under a section (`tuition/ledger`) have their own pages, not a placeholder.
  return NAV[shell].map((i) => i.segment).filter((s) => Boolean(s) && !s.includes("/"));
}

/** Whether `pathname` is inside the nav item (home matches only exactly). */
export function isActive(pathname: string, shell: ShellKind, segment: string): boolean {
  const href = navHref(shell, segment);
  if (!segment) return pathname === href;
  const extra = NAV[shell].find((i) => i.segment === segment)?.alsoActiveFor ?? [];
  if (extra.some((e) => pathname === navHref(shell, e) || pathname.startsWith(`${navHref(shell, e)}/`))) return true;
  // A section with a nested item of its own does not light up for that item's pages.
  const nested = NAV[shell].some((i) => i.segment.startsWith(`${segment}/`) && (pathname === navHref(shell, i.segment) || pathname.startsWith(`${navHref(shell, i.segment)}/`)));
  return !nested && (pathname === href || pathname.startsWith(`${href}/`));
}

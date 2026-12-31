// Role × branch permission map (issue #6). Mirrors docs/specs/roles.md; change both together.
//
// Pure: no I/O, no Next.js. Entry points call can()/authorize() after requireStaff() and
// before withTenant() (0007 step 3). Postgres row-level security is the second layer: the
// restricted families (tuition, teacher pay, commission) are also checked by the
// app_can_read_*/app_can_write_* helpers (0006 §2), and tests/db/permissions.test.ts keeps the
// tuition rows of this map and those helpers in agreement.
import type { StaffRole } from "@/db/schema";

export const PERMISSION_ACTIONS = ["read", "write"] as const;
export type PermissionAction = (typeof PERMISSION_ACTIONS)[number];

/**
 * What is being accessed. Names are `[a-z_]` so `<resource>.<action>` is a valid audit
 * permission key (PERMISSION_KEY in src/lib/audit/metadata.ts).
 */
export const PERMISSION_RESOURCES = [
  /** Working in a branch at all: the branch switcher and any request naming a branch. */
  "branches",
  /** Student and family records (personal data of minors). */
  "students",
  /**
   * The lead pipeline (issue #108): leads of a branch with their stage, source, salesperson,
   * follow-up date and history. Read by the student-records roles (the accountant read-only);
   * created and moved by the owner, branch managers and sales. HR and teachers: none. Same as
   * the lead policies (lead_read / lead_insert / lead_update, migration 0051) and app_lead_move.
   */
  "leads",
  /**
   * Who works a lead (issue #109): setting, changing or clearing a lead's salesperson, by hand or
   * by round-robin. Read by the lead readers (the salesperson shows on the board). Written by the
   * owner and branch managers of the lead's branch for anyone eligible there; sales `own`: only
   * themselves as the new salesperson (pass `subjectUserId` = the target user) and only while
   * the lead is unassigned ("take"), which the service checks before the database does. HR,
   * accountants and teachers: none. Same as app_lead_assign() / app_lead_assign_round_robin()
   * and the lead_assign_self_only rule (migration 0051).
   */
  "lead_assignment",
  /**
   * Renewals (issue #127): the renewal list (student, course, sessions left or end date, next
   * course, status, salesperson, last contact, follow-up task), recording a contact, marking lost
   * with a leaving reason, linking a renewing enrolment by hand, changing the next course. Read by
   * the owner, branch managers, sales and the accountant of the renewal's branch (the accountant
   * read-only, defaults row 161); written by the owner, branch managers and sales. HR and teachers:
   * none (AC5). Same as app_can_read_renewal / app_can_write_renewal (migration 0063).
   */
  "renewals",
  /**
   * A course's renewal rule per branch (issue #127 AC1): days before the end date, sessions-left
   * threshold, next course. Read like `renewals`; set and removed by the owner and branch managers
   * of the branch. Same as the renewal_rule policies (app_can_manage_renewal_rule, migration 0063).
   */
  "renewal_rules",
  /**
   * The managers' part of a renewal (issue #127): reopening a renewed or lost renewal and changing
   * its credited salesperson. Owner and branch managers of the branch; sales and the accountant
   * cannot. Same as renewal_guard's renewal_reopen_role / renewal_salesperson_role (migration 0063).
   */
  "renewal_management",
  /**
   * Make-up credits (issue #125, migration 0082): the credits earned by excused absences, the
   * "why no credit" rows and the managers' exceptions. Read by the owner, branch managers,
   * accountants and sales of the branch (the exception reason only by the owner and branch
   * managers); written (grant an exception) by the owner and branch managers. HR and teachers:
   * none (403, audited). Same as makeup_credit_select / makeup_credit_insert (0063, 0082).
   */
  "makeup_credits",
  /**
   * Scheduling a make-up credit into a session of another class or a separate make-up lesson,
   * moving it and unbooking it (issue #126, migration 0132). Owner all branches, branch managers and
   * sales their branches; the accountant (who reads credits) and HR and teachers: none (403, audited).
   * Same as makeup_credit_update, class_enrolment_plan_* and the room_booking writes.
   */
  "makeup_scheduling",
  /**
   * Who is booked into a separate make-up lesson and marking them attended or not (issue #126,
   * migration 0132): the owner, branch managers of the branch, and the booking's teacher (`own`:
   * room_booking.teacher_id is the caller's profile; the definers app_makeup_booking_roster and
   * app_makeup_booking_mark decide per row). Others: none.
   */
  "makeup_booking_marks",
  /**
   * The review queue of parents' absence messages (issue #134, migration 0191): the items, the
   * parent's messages, recording the absence and dismissing. Owner all branches, branch managers and
   * sales their branches; accountant, HR and teachers: none (403, audited; a teacher only sees the
   * roster flag, app_session_absence_flags). Same as the absence_conversation and inbound_message
   * policies and app_absence_review_record().
   */
  "absence_reviews",
  /**
   * The message log (issue #131, migration 0096): every message sent, held, skipped or failed
   * with its cost, its text and related record, and the one retry by hand of a failed message.
   * Owner and branch managers of the branch (read and write); accountant, HR, sales and teachers:
   * none (403, audited). Same as message_select / message_update (0030, 0096).
   */
  "message_log",
  /**
   * Settings > Messages (issue #130, migration 0143): the texts of each message type, the Zalo
   * template ids, the sending mode and the on/off switch. Owner only (all branches); everyone else
   * none (403, audited). Same as message_template_owner_* and message_setting_owner_* (0030).
   */
  "message_templates",
  /**
   * The approval queue (issue #130, migration 0143): messages waiting for staff approval, approved
   * or discarded one by one or as the page shows them. Owner all branches, branch managers their
   * branches; accountant, HR, sales and teachers: none (403, audited). Same as message_update (0143).
   */
  "message_approval",
  /** Incoming Zalo messages that matched no parent (issue #135, ADR 0028 §9). */
  "unmatched_messages",
  /** Enrolments without prices (who studies which course, at which branch). */
  "enrolments",
  /**
   * Going ahead with a new enrolment of a student with overdue tuition (issue #120, defaults row
   * 143). Owner and branch manager of the student's branch; same as enrolment_overdue_guard (0056).
   */
  "overdue_override",
  /**
   * Referrals (issue #149, migrations 0055 and 0149): which guardian referred a lead, the referral list
   * and the reward given by the job. Read by the owner, branch managers, accountants and sales of the
   * branch; recorded and changed by the owner, branch managers and sales (removing: owner and branch
   * manager, checked in the service). HR and teachers: none (403, audited). Same as the referral policies.
   */
  "referrals",
  /** Tuition and payments: prices, fees, payments, receipts, refunds. Restricted. */
  "tuition",
  /** Teacher pay: pay rates, pay statements, payroll. Restricted. */
  "teacher_pay",
  /** Sales figures and commission. Restricted. */
  "commission",
  /**
   * Finance reports (issue #124 onward): earned tuition and tuition received but not yet earned,
   * later the monthly finance reports and the dashboard's money figures. Tuition roles without
   * sales (roles.md "Typical use": the accountant's finance reports; #124 "roles denied"). Same
   * roles as app_can_read_finance() (migration 0052).
   */
  "finance_reports",
  /**
   * Reports > Students (issue #169): new enrolments, renewals, returning students and leavers
   * with reasons, per month and branch, as counts, lists and a file. No money anywhere, so sales
   * read it too (their branches). HR and teachers: none (403); enrolment is readable by them at
   * the database, so this check is the only guard.
   */
  "student_reports",
  /**
   * Reports > Pay and commission, teacher pay section (issue #170, migration 0099): approved and
   * draft (provisional) pay per month per branch. The pay readers without the teacher's `own`
   * (a teacher's own pay is /teacher/pay, never this report): owner, branch managers, accountants
   * and HR of the branch. It is also the page's own permission: every commission_report reader
   * reads this one (map.test.ts checks it), so "the page opens" = "some section is readable".
   * Same roles as app_pay_report_months (pay_report_role, 0099).
   */
  "pay_report",
  /**
   * Reports > Pay and commission, commission section (issue #170, migration 0099; defaults row
   * 34): approved, draft and not-yet-filed commission per month per branch. The commission
   * readers without the salesperson's `own`: owner, branch managers and accountants of the
   * branch. HR, sales and teachers: none. Same roles as app_commission_report_months
   * (commission_report_role, 0099).
   */
  "commission_report",
  /**
   * Business performance > Costs and margin (issue #159, migration 0177, ADR 0024): known costs
   * and the teaching margin. This entry is the widest it can be: a branch manager or accountant
   * also needs their role in the tenant setting `reports.teaching_margin_roles` (owner decision:
   * nobody by default), checked by the page's service and by the database (teaching_margin_role).
   * HR, sales and teachers: none.
   */
  "teaching_margin",
  /**
   * Transfers of an enrolment to another course or branch (issue #122). Writes: the owner, and a
   * branch manager holding the branch of the old enrolment and, for a branch transfer, the new
   * one: the caller checks every branch named (can() takes one). Reads: also the accountant
   * (view only). Sales, HR and teachers: none (AC5). Same as app_transfer_enrolment()
   * (transfer_role, migration 0050); tests/db/transfer-service.test.ts keeps them in agreement.
   */
  "transfers",
  /**
   * Pauses of an enrolment (issue #123, defaults rows 116, 138): pause, change and cancel for the
   * owner and branch managers of the branch (a pause longer than `pauses.max_days` is the owner's:
   * pause_guard); the accountant views (with the reason). Sales, HR and teachers: none (AC5); sales
   * see the dates only, through app_enrolment_pause_periods. Same as pause_select / pause_insert /
   * pause_update (migrations 0050, 0054).
   */
  "pauses",
  /** Sales leaderboard: ranks without amounts (roles.md "plus leaderboard rank"). */
  "sales_leaderboard",
  /** Classes, rooms, sessions and schedules. */
  "classes",
  /** Excel import of students (import wizard). */
  "import",
  /** Course catalogue: names, lengths and where each course is offered (no money). */
  "courses",
  /** List prices of courses (course_fee). Restricted like tuition; set by the owner only. */
  "course_fees",
  /** Rooms of a branch: name, capacity, equipment note, active or not (issue #35). */
  "rooms",
  /**
   * Room bookings outside classes (issue #107, defaults row 41): placement tests, trials, make-up
   * sessions, meetings and events. Owner, branch managers and sales book, move and cancel at their
   * branches; accountants and HR read their branches; a teacher reads only bookings they lead
   * (`own`: room_booking.teacher_id = the login's teacher profile, room_booking_teacher_select).
   * Same as app_can_plan_schedule() and the room_booking policies (0086, 0090).
   */
  "room_bookings",
  /**
   * The staff weekly calendar by room, class or teacher (issue #140): read only. Owner, branch
   * managers, sales, accountants and HR read the sessions of their branches; teachers have none
   * (403: their own week is the teacher timetable). Opening the session editor from it needs
   * `classes` write (planners), checked again by #101's service and the database.
   */
  "schedule_calendar",
  /**
   * The center's own student fields (issue #172): which extra fields exist. Read by the
   * student-records roles; added, changed, removed and put back by the owner only. The values
   * themselves are `students`. Teachers and HR have none here: they get the fields marked visible to
   * them through app_session_student_custom_fields() / app_class_student_custom_fields() only.
   * Same as the custom_field_definition policies (migration 0178).
   */
  "student_fields",
  /** Closures of one branch in the holiday calendar (issue #35, defaults row 20). */
  "holidays",
  /** Center-wide closures in the holiday calendar (no branch): the owner's (defaults row 20). */
  "center_holidays",
  /**
   * Teacher profiles (issue #36): name, branches taught at, home branch, levels, employment
   * type, linked login. No pay: that is `teacher_pay`.
   */
  "teachers",
  /**
   * A teacher's timetable (issue #40): their sessions across branches. A teacher reads their
   * own; the owner and branch managers read any teacher of their branches (details only in
   * their branches, busy elsewhere). No pay.
   */
  "teacher_timetable",
  /**
   * A teacher's weekly availability (issue #103, defaults rows 12 and 243-244): weekly ranges per
   * branch and days off. A teacher reads and writes their own; the owner, branch managers and HR
   * write it for teachers of their branches; accountants and sales read their branches
   * (read only). The week grid of a branch is not for teachers (their own week is the editor).
   * Same as app_can_write_availability() and the teacher_availability policies (0086).
   */
  "teacher_availability",
  /**
   * A teacher's leave requests (issue #104, defaults rows 35, 54, 245-247): submit and cancel your
   * own (write: teacher only; the database also lets the owner, HR and the home-branch manager
   * submit for a teacher and the owner and HR withdraw, with no screen yet). Read: the teacher's
   * own, the owner's, and HR's and branch managers' of the request's home branch; which parts are
   * shown is decided by app_leave_request_parts(). Sales and accountants: none. Decisions are
   * #105's `leave_decisions`. From #105 the owner (any branch) and HR (their branches) may also
   * withdraw a request from the staff page, also after it started (#353).
   */
  "leave_requests",
  /**
   * Deciding the part of a teacher's leave that affects a branch, and that branch's "needs
   * substitute" list (issue #105, defaults rows 35, 248-249): the owner (any branch) and branch
   * managers (their branches). HR reads the inbox through `leave_requests` and decides nothing;
   * sales, accountants and teachers have none. Same as app_can_decide_leave() (0086).
   */
  "leave_decisions",
  /**
   * Substitutes (issue #106, migration 0115, defaults rows 250, 251): the substitute picker of a
   * lesson (suggested teachers of the whole center; those of other branches are labelled, never
   * their classes, hours or leave) and setting, changing or removing a lesson's substitute: the
   * owner (any branch) and branch managers (their branches). HR, accountants, sales and teachers:
   * none (403). The database checks again (app_substitute_availability, the session policies).
   */
  "substitutes",
  /**
   * Attendance of a session (issue #41): who came, with optional notes. No tuition. Teachers
   * read and take attendance of their own sessions (`own`: the session's teacher or substitute,
   * decided per session by the database); writes are inside the attendance window for a
   * teacher, any time for the owner and branch managers (defaults row 22).
   */
  "attendance",
  /**
   * The lesson report of a session (issue #92): what was taught, what carries over, the
   * teacher's note. Teachers read and write their own sessions' (`own`: the session's teacher or
   * substitute, decided per session by the database), writes inside the attendance window; the
   * owner and branch managers correct at any time. HR reads none (defaults row 42).
   */
  "lesson_reports",
  /**
   * The AI draft of a lesson report's parent summary (issue #138, ADR 0031): nobody reads it (nothing is stored), and
   * only the teacher who may write the report writes it (`own`: the substitute if there is one, else the class teacher,
   * inside the attendance window). The owner and branch managers may correct reports but get no draft (403).
   */
  "lesson_summary",
  /**
   * Class test sheets and the scores on them (issue #173, migration 0116; defaults rows 23, 73):
   * mid- and end-of-course tests of a class with a score, level and comment per student. The
   * student-records roles of the branch read them (the accountant and sales read only), and so does
   * a teacher of the class (`own`: the class teacher, or teacher or substitute of one of its
   * sessions, decided per class by the database). Written by the owner, branch managers and a
   * teacher of the class; a teacher changes or deletes only a sheet they created. HR reads none.
   * Same as app_can_read_class_assessment / app_can_write_class_assessment /
   * app_can_change_class_assessment.
   */
  "class_assessments",
  /**
   * Placement tests of leads (issue #165, defaults rows 6, 73, 356-359): a lead booked into a room
   * for a test. Owner, branch managers and sales book and cancel at their branches; the
   * accountant reads; the teacher reads only the tests they lead (`own`: room_booking.teacher_id);
   * HR nothing. Same as the placement_test policies (0147). Booking also needs `room_bookings`.
   */
  "placement_tests",
  /**
   * The result of a placement test (issue #165): an assessment of kind placement linked to its test.
   * Owner and branch managers enter and change any; sales enter and change their own (and read the
   * branch's); the assigned teacher enters the result of their own test and changes only their own
   * (`own`, app_teacher_placement_writer). Accountant reads, HR nothing. Same as the assessment
   * policies (0063, 0116, 0147).
   */
  "placement_results",
  /** Center settings (branding, rules, templates). */
  "settings",
  /**
   * Active-student usage counts per branch and month (issue #182, defaults rows 261-262), shown on
   * Settings → Usage: the owner only (`usage.view` in the issue; actions are read/write, so the key
   * is `usage.read`). Same as active_student_count_select (migration 0121). Counts, no money.
   */
  "usage",
  /**
   * The owner's export of all of the center's data (issue #181, ADR 0018, migration 0152):
   * requesting it, listing past exports and downloading the ZIP. Owner only (all branches);
   * everyone else none (403, audited). Same as data_export_select / data_export_insert (0152).
   */
  "data_export",
  /**
   * Merging duplicate student or parent records (issue #171, defaults rows 16, 74, 372-376; migration
   * 0153): the side-by-side view, the conflict list and the merge itself. Owner everywhere, branch
   * managers in their branches (both records, and every child of a parent); sales, accountants, HR
   * and teachers none (403, audited) before any record is looked up. Same as the definers'
   * role check (app_merge_students / app_merge_parents) and `record_merge_select` / `_insert`.
   */
  "record_merge",
  /**
   * Linking parents to the center's Zalo account (issue #137, ADR 0029 §6, defaults row 473). Read: whether a
   * parent of a child is linked (never a Zalo id). Write: the QR code and removing the links. The
   * accountant reads only; HR and teachers none (403). Same roles as app_guardian_zalo_status and
   * app_guardian_link_code_create / _state / app_guardian_zalo_unlink (0187).
   */
  "zalo_links",
  /**
   * Center rules (issue #78, ADR 0013): the tenant settings of the registry
   * (src/lib/settings/registry.ts), shown on Settings → Center rules. Branch managers read the
   * rules that affect their work; only the owner changes them.
   */
  "center_rules",
  /**
   * Commission rules (issue #151, defaults row 36): percent, fixed and tier rules per branch,
   * shown on Settings → Commission rules. The owner edits; accountants and branch managers read
   * the rules of their branches; sales read only when the center turns on
   * `commission.sales_see_rules` (a setting, so the map cannot decide it: use
   * authorizeCommissionRules() in src/features/commission-rules/access.ts). HR and teachers: none.
   */
  "commission_rules",
  /**
   * Payments that earned no commission because their enrolment has no credited salesperson
   * (issue #152 AC4, defaults rows 165 and 168): informational list for the owner and, in their
   * branches, branch managers and accountants. Sales, HR and teachers: none. Never written.
   */
  "commission_unassigned",
  /**
   * Monthly commission statements (issue #153, defaults rows 34, 179, 180). Read: owner all, branch managers
   * and accountants their branches (drafts included), sales `own` (the database shows them approved ones
   * only; pass `subjectUserId`). Write = build and discard: owner and accountant (app_commission_build_statements,
   * commission_statement policies). HR and teachers: none.
   */
  "commission_statements",
  /** Approving a statement (issue #153 AC2): the owner only (commission_statement_guard). Read = the approvals list. */
  "commission_statement_approval",
  /**
   * The owner's approvals inbox "Cần duyệt" on the phone (issue #163, behind FEATURE_OWNER_APPROVALS): one list and one
   * decision screen over discount requests, refunds, commission statements, pay statements and promotion drafts. The
   * owner only; every other role gets an audited 403 before anything is looked up. The decisions themselves call the
   * existing functions, which keep their own rules.
   */
  "owner_approvals",
  /**
   * Owner alerts (issue #161, migration 0155, ADR 0019; behind FEATURE_OWNER_ALERTS): the alert panel on the overview, the
   * bell item and Settings → Cảnh báo. Read: the owner every alert, branch managers the alerts of their branches (never
   * the center-wide approvals alert); accountants their branches' alerts only while `alerts.accountant_access` is on, a
   * setting the pure map cannot know, so their entry says "may be allowed" and `listOpenOwnerAlerts` refuses (audited
   * 403) while it is off. HR, sales and teachers: none. Write (the settings screen): the owner only.
   */
  "owner_alerts",
  /**
   * Weekly owner summary by email (issue #162, ADR 0023; behind FEATURE_WEEKLY_SUMMARY): Settings → Báo cáo tuần
   * (day, time, on or off). The owner only, for read and write; every other role is refused. The email itself goes to
   * active owner logins by the worker and is not a screen.
   */
  "weekly_summary",
  /**
   * Monthly sales targets (issue #150, defaults rows 34, 67, 141, 186-188). Read: owner all, branch
   * managers and accountants their branches (row 186), sales only their own (pass `subjectUserId`).
   * Write = set, change, clear: the owner; branch managers of the branch only when
   * `sales.targets_branch_manager_edit` is on, which a pure map cannot know: their entry says "may be
   * allowed" and authorizeSalesTargetWrite() reads the setting. HR and teachers: none.
   */
  "sales_targets",
  /**
   * Promotions (issue #110, defaults rows 36, 56, 126, 191): the list with state and times used, the
   * form, activation. Read: owner everywhere; branch managers, accountants and sales at their branches
   * (sales see only the promotions active today: the list service filters, the database never shows
   * them a draft). Write: the owner everywhere; branch managers at their branches, drafts only (the
   * caller sets `status = 'draft'`; the database refuses anything else). Activating and withdrawing
   * are the owner's alone (checked in the service; the database refuses too). HR and teachers: none.
   * Same as the promotion policies (app_can_read_promotion / app_can_manage_promotion, migration 0051).
   */
  "promotions",
  /**
   * Manual discount requests (issue #147, defaults rows 21, 36, 65, 360-364): the list of requests, the
   * "price pending" mark and the history on an enrolment. Read: owner all, branch managers and accountants
   * their branches, sales `own` (only requests on enrolments credited to them: the database filters, the
   * service passes `ownRows`). Write = propose: owner and branch managers; sales only when the center lists
   * them in `discounts.request_roles` and only on their own enrolments, which a pure map cannot know: their
   * entry says "may be allowed" and the service reads the setting and the enrolment's salesperson (the
   * database checks both again, discount_request_guard, 0151). HR and teachers: none (403, audited).
   * Withdrawing is the proposer's or the owner's (checked by the service and the database).
   */
  "discount_requests",
  /**
   * Deciding a manual discount request (issue #147 AC2): the owner everywhere; a branch manager only when
   * `discounts.manager_approve_max_vnd` is above 0 and the request is within it, which a pure map cannot
   * know: their entry says "may be allowed", the service reads the setting and the database checks the
   * amount (app_discount_request_may_decide, 0151). Everyone else: none (403, audited).
   */
  "discount_decisions",
  /**
   * Sales dashboard (issue #164, defaults rows 68, 141, 190): target vs actual, pipeline, conversion and
   * rank. Read: owner all, branch managers and accountants their branches, sales `own` (pass
   * `subjectUserId`; they never see another person's figures). Nobody writes. HR and teachers: none.
   */
  "sales_dashboard",
  /**
   * Waiting list of a planned class (issue #145, defaults rows 24, 275-276): see who waits, add,
   * withdraw and mark "offered". Owner, branch managers and sales of the class's branch. The
   * accountant, HR and teachers get 403 (the database still lets the accountant read entries as
   * student records; the app is narrower).
   */
  "waiting_lists",
  /**
   * Confirming the opening of a planned class (issue #145, row 279): start date, teacher and room,
   * sessions generated. Owner and branch managers of the class's branch; sales plan classes but do
   * not confirm an opening. Generation itself still runs under app_can_plan_schedule().
   */
  "class_opening",
  /**
   * Next-level class proposal near the end of a course (issue #146, defaults rows 290-295): the class
   * tab, the class-list count and the confirmation. Read: owner, branch managers and sales of the
   * class's branch (sales view only); write (confirm): owner and branch managers. Accountant, HR and
   * teachers get 403.
   */
  "next_level",
  /** Staff accounts, roles and branch assignments. */
  "users",
] as const;
export type PermissionResource = (typeof PERMISSION_RESOURCES)[number];

/**
 * How far a granted permission reaches.
 * - `all`: every branch of the center. Only owners, whose branchIds are every branch, so the
 *   branch check is the same as `branch`; the label documents roles.md's "All".
 * - `branch`: the branches the user is assigned to (`user_branch`).
 * - `own`: the user's own rows only (teacher's own pay, salesperson's own commission), and
 *   only in assigned branches.
 */
export type PermissionScope = "all" | "branch" | "own";

type RoleScopes = Partial<Record<StaffRole, PermissionScope>>;

const OFFICE: RoleScopes = { owner: "all", branch_manager: "branch", accountant: "branch", sales: "branch" };
const OWNER_ONLY: RoleScopes = { owner: "all" };

/**
 * The map. A role missing from an entry is denied. Comments cite roles.md and decisions.
 * Finer rules (who approves a discount or refund, price changes after revision 1) belong to
 * the slices and add their own resources here when they ship.
 */
export const PERMISSIONS: Record<PermissionResource, Record<PermissionAction, RoleScopes>> = {
  // Every staff role works in its assigned branches (owners: all). Branches are managed in
  // settings by the owner.
  branches: {
    read: { ...OFFICE, hr: "branch", teacher: "branch" },
    write: OWNER_ONLY,
  },
  // app_can_see_student_records(): owner, branch manager, accountant, sales. Teachers see
  // names on their rosters only through classes (defaults row 23); HR sees none.
  // Writes (issue #33, app_can_write_student_records): owner, branch manager, sales. The
  // accountant reads student records but never changes them.
  students: { read: OFFICE, write: { owner: "all", branch_manager: "branch", sales: "branch" } },
  // Issue #108 AC5, AC6: the same roles as student records, because a lead is a student
  // (lead_read: app_can_see_student_records; lead_insert / lead_update and app_lead_move:
  // app_can_write_student_records, 0051). The accountant views the board without controls.
  // tests/db/lead-pipeline.test.ts keeps this entry and the policies in agreement.
  leads: { read: OFFICE, write: { owner: "all", branch_manager: "branch", sales: "branch" } },
  // Issue #109: assigning a lead. Sales `own`: only themselves (subjectUserId = the new
  // salesperson; "auto" and "unassign" have no subject and are refused for `own` by authorize()),
  // the database refuses the rest (lead_assign_self_only, 0051: sales only while unassigned).
  // tests/db/lead-assignment-schema.test.ts keeps this entry and app_lead_assign in agreement.
  lead_assignment: { read: OFFICE, write: { owner: "all", branch_manager: "branch", sales: "own" } },
  // Issue #127 (roles allowed: owner, branch manager, sales of their branches; the accountant reads
  // only; HR and teachers 403). tests/db/renewal-audit-schema.test.ts keeps these three entries and
  // app_can_read_renewal / app_can_write_renewal / app_can_manage_renewal_rule / renewal_guard in
  // agreement for all six roles.
  renewals: { read: OFFICE, write: { owner: "all", branch_manager: "branch", sales: "branch" } },
  renewal_rules: { read: OFFICE, write: { owner: "all", branch_manager: "branch" } },
  renewal_management: {
    read: { owner: "all", branch_manager: "branch" },
    write: { owner: "all", branch_manager: "branch" },
  },
  // Issue #125: tests/db/makeup-credits.test.ts keeps this entry and makeup_credit_select /
  // makeup_credit_insert (makeup_credit_exception_role) in agreement for all six roles.
  makeup_credits: { read: OFFICE, write: { owner: "all", branch_manager: "branch" } },
  // Issue #126: tests/db/makeup-scheduling.test.ts keeps these entries and the 0132 definers in agreement.
  makeup_scheduling: {
    read: { owner: "all", branch_manager: "branch", sales: "branch" },
    write: { owner: "all", branch_manager: "branch", sales: "branch" },
  },
  makeup_booking_marks: {
    read: { owner: "all", branch_manager: "branch", teacher: "own" },
    write: { owner: "all", branch_manager: "branch", teacher: "own" },
  },
  // Issue #131: tests/db/message-log.test.ts keeps this entry and message_select / message_update
  // (0096) in agreement for all six roles.
  // Issue #134: tests/db/absence-review-service.test.ts keeps this entry and the database in agreement.
  absence_reviews: {
    read: { owner: "all", branch_manager: "branch", sales: "branch" },
    write: { owner: "all", branch_manager: "branch", sales: "branch" },
  },
  message_log: {
    read: { owner: "all", branch_manager: "branch" },
    write: { owner: "all", branch_manager: "branch" },
  },
  // Issue #130: tests/db/message-templates-service.test.ts keeps these entries and the 0030 / 0143
  // policies (message_template, message_setting, message_update) in agreement for all six roles.
  message_templates: {
    read: { owner: "all" },
    write: { owner: "all" },
  },
  // Issue #135: an unmatched incoming message has no branch, so the owner only (inbound_message_select, 0063);
  // tests/db/unmatched-messages.test.ts keeps them in agreement.
  unmatched_messages: { read: OWNER_ONLY, write: OWNER_ONLY },
  message_approval: {
    read: { owner: "all", branch_manager: "branch" },
    write: { owner: "all", branch_manager: "branch" },
  },
  // Enrolments carry no money (0006 §2): every staff role may list them in its branches.
  // Creating one (issue #34 AC7): owner, branch manager, sales; the database checks it again
  // (enrolment_records_insert, 0021). The accountant reads enrolments and prices only.
  enrolments: {
    read: { ...OFFICE, hr: "branch", teacher: "branch" },
    write: { owner: "all", branch_manager: "branch", sales: "branch" },
  },
  // roles.md "Tuition & payments": owner, branch manager, accountant, sales. Not HR, not
  // teachers. Same as app_can_read_tuition / app_can_write_tuition.
  tuition: { read: OFFICE, write: OFFICE },
  // roles.md "Teacher pay": owner yes, branch manager their branches, accountant yes, HR yes,
  // teacher own only, sales no. Writes (0006 §2 app_can_write_pay): owner, accountant, HR.
  teacher_pay: {
    read: { owner: "all", branch_manager: "branch", accountant: "branch", hr: "branch", teacher: "own" },
    write: { owner: "all", accountant: "branch", hr: "branch" },
  },
  // roles.md "Sales figures & commission": owner all, branch manager their branches,
  // accountant "All" (assigned branches, defaults row 34), sales own only, HR and teacher no.
  // Writes (0006 §2 app_can_write_commission): owner, accountant (and the system actor).
  commission: {
    read: { owner: "all", branch_manager: "branch", accountant: "branch", sales: "own" },
    write: { owner: "all", accountant: "branch" },
  },
  // Issue #124 "roles allowed" / "roles denied": owner, branch managers and accountants of the
  // branch; not sales (no finance totals), HR or teachers. Same as app_can_read_finance (0052);
  // tests/db/earned-tuition.test.ts keeps them in agreement. Nothing is written.
  finance_reports: {
    read: { owner: "all", branch_manager: "branch", accountant: "branch" },
    write: {},
  },
  // Issue #169 "roles allowed" / "roles denied": owner, branch managers, accountants and sales of
  // the branch (counts only, no amounts in the report); HR and teachers are refused.
  student_reports: { read: OFFICE, write: {} },
  // Issue #170 "roles allowed": owner, accountant; HR (pay section only); branch managers (their
  // branches); sales and teachers 403. tests/db/pay-commission-report.test.ts keeps these two
  // entries and app_pay_report_months / app_commission_report_months in agreement for all six roles.
  pay_report: {
    read: { owner: "all", branch_manager: "branch", accountant: "branch", hr: "branch" },
    write: {},
  },
  commission_report: {
    read: { owner: "all", branch_manager: "branch", accountant: "branch" },
    write: {},
  },
  // Issue #159: the most each role can get; branch managers and accountants only while the center's
  // setting names them. tests/db/teaching-margin-costs.test.ts keeps this and 0177 in agreement.
  teaching_margin: {
    read: { owner: "all", branch_manager: "branch", accountant: "branch" },
    write: {},
  },
  // Issue #120: the overdue block on enrolments may be overridden by the owner and by a branch
  // manager of the student's branch (enrolment_overdue_guard, 0056). Sales are blocked.
  overdue_override: {
    read: { owner: "all", branch_manager: "branch" },
    write: { owner: "all", branch_manager: "branch" },
  },
  // Issue #149: see the resource's comment. tests/db/referral-rewards.test.ts keeps the policies in agreement.
  referrals: {
    read: { owner: "all", branch_manager: "branch", accountant: "branch", sales: "branch" },
    write: { owner: "all", branch_manager: "branch", sales: "branch" },
  },
  // Issue #122 "roles allowed" / "roles denied": the owner and branch managers transfer (a branch
  // manager only between branches they hold); the accountant views; sales, HR, teachers: 403.
  transfers: {
    read: { owner: "all", branch_manager: "branch", accountant: "branch" },
    write: { owner: "all", branch_manager: "branch" },
  },
  // Issue #123 "roles allowed" / "roles denied": the owner and branch managers pause; the accountant
  // views; sales, HR, teachers: 403.
  pauses: {
    read: { owner: "all", branch_manager: "branch", accountant: "branch" },
    write: { owner: "all", branch_manager: "branch" },
  },
  // Ranks without amounts: those who may see commission, and every salesperson of the branch.
  sales_leaderboard: {
    read: { owner: "all", branch_manager: "branch", accountant: "branch", sales: "branch" },
    write: {},
  },
  // Every staff role reads classes and schedules in its branches (teachers: branches taught
  // at). Planning (defaults row 41, app_can_plan_schedule): owner, branch manager, sales.
  classes: {
    read: { ...OFFICE, hr: "branch", teacher: "branch" },
    write: { owner: "all", branch_manager: "branch", sales: "branch" },
  },
  // Import wizard (issue #11): the roles that add students, in their branches.
  import: {
    read: { owner: "all", branch_manager: "branch", sales: "branch" },
    write: { owner: "all", branch_manager: "branch", sales: "branch" },
  },
  // Course catalogue (issue #29, defaults row 30): every staff role reads course names; the
  // owner manages every course, a branch manager the courses offered only at their branches
  // (app_can_manage_course() decides per course; the map checks each branch named).
  courses: {
    read: { ...OFFICE, hr: "branch", teacher: "branch" },
    write: { owner: "all", branch_manager: "branch" },
  },
  // Rooms (issue #35): every staff role reads the rooms of its branches (timetables show them);
  // the owner and branch managers of the branch manage them (room_manage_* policies).
  rooms: {
    read: { ...OFFICE, hr: "branch", teacher: "branch" },
    write: { owner: "all", branch_manager: "branch" },
  },
  // Holiday calendar (issue #35, defaults row 20): all staff read all closures; a branch
  // closure is written by the owner or a branch manager of that branch, a center-wide closure
  // (no branch) by the owner only. Same as app_can_write_holiday() in the database. The page
  // shows the closures of the branches in the switcher's scope.
  // Room bookings (issue #107; see the resource's comment).
  room_bookings: {
    read: { ...OFFICE, hr: "branch", teacher: "own" },
    write: { owner: "all", branch_manager: "branch", sales: "branch" },
  },
  schedule_calendar: {
    read: { ...OFFICE, hr: "branch" },
    write: {},
  },
  student_fields: { read: OFFICE, write: OWNER_ONLY },
  holidays: {
    read: { ...OFFICE, hr: "branch", teacher: "branch" },
    write: { owner: "all", branch_manager: "branch" },
  },
  center_holidays: {
    read: { ...OFFICE, hr: "branch", teacher: "branch" },
    write: OWNER_ONLY,
  },
  // List prices (defaults rows 30 and 36): read like tuition; only the owner sets them
  // (course_fee policies: app_can_write_tuition and owner only).
  course_fees: { read: OFFICE, write: OWNER_ONLY },
  // Teacher profiles (issue #36, roles.md: HR "teacher records", branch managers "staff"): the
  // owner, HR and branch managers, for teachers at one of their branches. Same roles as
  // app_can_manage_teacher(); the database also limits edits to the home branch's managers
  // (teacher_manage_update) and branch links to managers of both the branch and the home
  // branch (teacher_branch policies, 0015). Planners pick teachers through `classes`.
  teachers: {
    read: { owner: "all", hr: "branch", branch_manager: "branch" },
    write: { owner: "all", hr: "branch", branch_manager: "branch" },
  },
  // Teacher timetable (issue #40 AC7, roles.md "Teacher: Timetable"): a teacher their own
  // (`own`: the profile linked to the login, app_current_teacher_id()); the owner and branch
  // managers any teacher of their branches. Sales, accountant and HR have no timetable screen.
  // The class_session policies decide which sessions show details; the rest show as busy.
  teacher_timetable: {
    read: { owner: "all", branch_manager: "branch", teacher: "own" },
    write: {},
  },
  // Teacher availability (issue #103): see the resource's comment.
  teacher_availability: {
    read: { owner: "all", branch_manager: "branch", hr: "branch", accountant: "branch", sales: "branch", teacher: "own" },
    write: { owner: "all", branch_manager: "branch", hr: "branch", teacher: "own" },
  },
  // Teacher leave requests (issue #104): see the resource's comment.
  leave_requests: {
    read: { owner: "all", hr: "branch", branch_manager: "branch", teacher: "own" },
    write: { owner: "all", hr: "branch", teacher: "own" },
  },
  // Waiting lists and the class opening (issue #145): see the resources' comments.
  waiting_lists: {
    read: { owner: "all", branch_manager: "branch", sales: "branch" },
    write: { owner: "all", branch_manager: "branch", sales: "branch" },
  },
  class_opening: {
    read: {},
    write: { owner: "all", branch_manager: "branch" },
  },
  // Next-level proposal (issue #146): see the resource's comment.
  next_level: {
    read: { owner: "all", branch_manager: "branch", sales: "branch" },
    write: { owner: "all", branch_manager: "branch" },
  },
  // Leave decisions (issue #105): see the resource's comment.
  leave_decisions: {
    read: { owner: "all", branch_manager: "branch" },
    write: { owner: "all", branch_manager: "branch" },
  },
  // Substitutes (issue #106): see the resource's comment.
  substitutes: {
    read: { owner: "all", branch_manager: "branch" },
    write: { owner: "all", branch_manager: "branch" },
  },
  // Attendance (issue #41 AC7, defaults rows 22, 40 and 42 as changed by 0015): the office
  // roles and HR read the attendance of their branches; a teacher reads the sessions they teach
  // or substitute. Writes: the effective teacher of the session (substitute if set) inside the
  // window, the owner and branch managers at any time. Sales, accountant and HR never write.
  // The database checks the same (attendance_* policies, app_attendance_teacher_may_write).
  attendance: {
    read: { ...OFFICE, hr: "branch", teacher: "own" },
    write: { owner: "all", branch_manager: "branch", teacher: "own" },
  },
  // Lesson reports (issue #92 AC2, AC6; 0022 app_can_read/write_lesson_report): the
  // student-records roles of the branch read them, and the teacher or substitute of the session
  // (the class teacher of a covered session reads only, defaults row 40). HR reads none. Writes:
  // the effective teacher inside the attendance window, the owner and branch managers at any time.
  lesson_reports: {
    read: { ...OFFICE, teacher: "own" },
    write: { owner: "all", branch_manager: "branch", teacher: "own" },
  },
  // AI draft of the parent summary (issue #138, ADR 0031): the session's teacher or substitute only.
  lesson_summary: { read: {}, write: { teacher: "own" } },
  // Class test sheets and scores (issue #173; 0116): the student-records roles of the branch and a
  // teacher of the class read; the owner, branch managers and a teacher of the class write. HR none.
  class_assessments: {
    read: { ...OFFICE, teacher: "own" },
    write: { owner: "all", branch_manager: "branch", teacher: "own" },
  },
  // Placement tests of leads (issue #165): see the resources' comments.
  placement_tests: {
    read: { ...OFFICE, teacher: "own" },
    write: { owner: "all", branch_manager: "branch", sales: "branch" },
  },
  placement_results: {
    read: { ...OFFICE, teacher: "own" },
    write: { owner: "all", branch_manager: "branch", sales: "branch", teacher: "own" },
  },
  // roles.md: settings and users belong to the owner.
  settings: { read: OWNER_ONLY, write: OWNER_ONLY },
  // Issue #182: the owner reads the counts; nobody writes them (only the usage job does).
  usage: { read: OWNER_ONLY, write: {} },
  // Issue #181: the owner requests, lists and downloads the full export; everyone else: none.
  data_export: { read: OWNER_ONLY, write: OWNER_ONLY },
  // Issue #171: see the resource's comment.
  zalo_links: { read: OFFICE, write: { owner: "all", branch_manager: "branch", sales: "branch" } },
  record_merge: { read: { owner: "all", branch_manager: "branch" }, write: { owner: "all", branch_manager: "branch" } },
  // Issue #78 AC6: the owner edits; branch managers read (the rules they work under, filtered
  // per setting by `managerVisible`); accountant, HR, sales and teachers have no screen. The
  // database also allows only the owner (or a system/platform actor) to write tenant_setting
  // (0015); every actor of the center still reads it, because SQL rules read it as the caller.
  center_rules: { read: { owner: "all", branch_manager: "branch" }, write: OWNER_ONLY },
  // Issue #151 AC4, defaults row 36: the owner edits (rules are the owner's decision); accountants and
  // branch managers read their branches (app_can_read_commission_rule, 0055; decided with 0057); sales
  // read only when `commission.sales_see_rules` is on, which a pure map cannot know: their entry here
  // only says "may be allowed", and authorizeCommissionRules() reads the setting. HR and teachers: 403.
  commission_rules: { read: OFFICE, write: OWNER_ONLY },
  // Issue #152 AC4, defaults rows 165 and 168: informational, read-only; sales, HR and teachers: 403.
  commission_unassigned: { read: { owner: "all", branch_manager: "branch", accountant: "branch" }, write: {} },
  // Issue #153 AC1-AC4, defaults rows 34, 179, 180. See the resource's comment.
  commission_statements: {
    read: { owner: "all", branch_manager: "branch", accountant: "branch", sales: "own" },
    write: { owner: "all", accountant: "branch" },
  },
  commission_statement_approval: { read: OWNER_ONLY, write: OWNER_ONLY },
  // Issue #163: see the resource's comment.
  owner_approvals: { read: OWNER_ONLY, write: OWNER_ONLY },
  weekly_summary: { read: OWNER_ONLY, write: OWNER_ONLY },
  owner_alerts: { read: { owner: "all", branch_manager: "branch", accountant: "branch" }, write: OWNER_ONLY },
  sales_targets: {
    read: { owner: "all", branch_manager: "branch", accountant: "branch", sales: "own" },
    write: { owner: "all", branch_manager: "branch" },
  },
  // Issue #110: see the resource's comment. Branch managers write drafts only (the service checks the status).
  promotions: { read: OFFICE, write: { owner: "all", branch_manager: "branch" } },
  // Issue #147: see the resources' comments. tests/db/manual-discounts.test.ts keeps the policies in agreement.
  discount_requests: {
    read: { owner: "all", branch_manager: "branch", accountant: "branch", sales: "own" },
    write: { owner: "all", branch_manager: "branch", sales: "own" },
  },
  discount_decisions: { read: { owner: "all", branch_manager: "branch" }, write: { owner: "all", branch_manager: "branch" } },
  sales_dashboard: {
    read: { owner: "all", branch_manager: "branch", accountant: "branch", sales: "own" },
    write: {},
  },
  users: { read: OWNER_ONLY, write: OWNER_ONLY },
};

/** The parts of a staff request context the checks need (StaffContext / StaffSession). */
export type PermissionContext = {
  tenantId: string;
  userId: string;
  role: StaffRole;
  branchIds: readonly string[];
};

/** Resources where `ownRows` cannot stand in for the row's owner: pay and commission. */
const OWN_ROWS_FORBIDDEN: ReadonlySet<PermissionResource> = new Set<PermissionResource>(["teacher_pay", "commission", "commission_statements", "sales_targets", "sales_dashboard"]);

export type PermissionTarget = {
  /**
   * The person the row belongs to (`teacher_user_id`, `sales_user_id`) for `own`-scoped
   * permissions. When given, `own` is allowed only if it is the caller. When omitted, can()
   * answers whether the role may see its own rows at all (menus, "does this role have a
   * screen"). authorize() does NOT accept that for `own` scope without `ownRows`.
   */
  subjectUserId?: string | null;
  /**
   * authorize() only. For an `own`-scoped permission with no `subjectUserId`, the caller says
   * explicitly that "own rows" is enforced elsewhere: the rows are filtered with listFilter()
   * or decided per row by the database (attendance and lesson reports of a session the teacher
   * teaches). Without it, authorize() refuses, so a new pay or commission loader cannot forget
   * the filter by accident (issue #62).
   *
   * Never honoured for `teacher_pay` and `commission` (OWN_ROWS_FORBIDDEN): their rows are
   * always decided by `subjectUserId` (the row's owner) or filtered with listFilter().
   */
  ownRows?: boolean;
};

/** `<resource>.<action>`, the key written to the audit log on a denial. */
export function permissionKey(action: PermissionAction, resource: PermissionResource): string {
  return `${resource}.${action}`;
}

/** The role's scope for an action on a resource, or null when the role has none. */
export function permissionScope(
  ctx: Pick<PermissionContext, "role">,
  action: PermissionAction,
  resource: PermissionResource,
): PermissionScope | null {
  const entry = PERMISSIONS[resource]?.[action];
  if (!entry || !Object.hasOwn(entry, ctx.role)) return null;
  return entry[ctx.role] ?? null;
}

export type DenyReason = "role" | "branch" | "own";

/** Why can() would refuse, or null when it allows. */
export function denyReason(
  ctx: PermissionContext,
  action: PermissionAction,
  resource: PermissionResource,
  branchId?: string | null,
  target: PermissionTarget = {},
): DenyReason | null {
  const scope = permissionScope(ctx, action, resource);
  if (scope === null) return "role";
  // Every scope is limited to the user's branches (owners have all of them). Without a branch
  // the question is "anywhere": a user with no branch at all may do nothing.
  if (branchId === undefined || branchId === null) {
    if (ctx.branchIds.length === 0) return "branch";
  } else if (!ctx.branchIds.includes(branchId)) {
    return "branch";
  }
  if (scope === "own" && target.subjectUserId !== undefined && target.subjectUserId !== ctx.userId) {
    return "own";
  }
  return null;
}

/**
 * Allow (true) or deny (false). `branchId` is the branch of the row or of the list being
 * loaded, taken from the server (session selection or a re-read row), never trusted from the
 * client unchecked. Without `branchId`, answers whether the role may do it in any of its
 * branches (for menus and for picking which branches to offer).
 */
export function can(
  ctx: PermissionContext,
  action: PermissionAction,
  resource: PermissionResource,
  branchId?: string | null,
  target?: PermissionTarget,
): boolean {
  return denyReason(ctx, action, resource, branchId, target) === null;
}

/** The ids among `ctx.branchIds` where the role may do `action` on `resource`. */
export function allowedBranchIdsFor(
  ctx: PermissionContext,
  action: PermissionAction,
  resource: PermissionResource,
): string[] {
  return ctx.branchIds.filter((id) => can(ctx, action, resource, id));
}

export type ListFilter = {
  /** Branches to query: the user's branches where the action is allowed (never empty). */
  branchIds: string[];
  /** For `own` scope, the user id the rows must belong to; null for `all` and `branch`. */
  ownUserId: string | null;
};

/**
 * What a list loader must filter by (issue #62): the allowed branch ids and, for `own` scope,
 * the caller's user id (`teacher_user_id`, `sales_user_id`). Throws ForbiddenError when the
 * role has no permission or no allowed branch. RLS filters the same way as a second layer.
 *
 * The branch ids are the user's assigned branches where the action is allowed. They do NOT
 * follow the branch switcher selection (the cookie preference): a loader that should honour
 * the selection narrows the result itself with branchScopeFromSelection() (or equivalent).
 */
export function listFilter(
  ctx: PermissionContext,
  action: PermissionAction,
  resource: PermissionResource,
  entity?: ForbiddenEntity,
): ListFilter {
  const scope = permissionScope(ctx, action, resource);
  const branchIds = allowedBranchIdsFor(ctx, action, resource);
  if (scope === null || branchIds.length === 0) {
    throw new ForbiddenError({ ctx, action, resource, reason: scope === null ? "role" : "branch", entity });
  }
  return { branchIds, ownUserId: scope === "own" ? ctx.userId : null };
}

/** What a denial is about, for the audit entry. Ids only. */
export type ForbiddenEntity = {
  type: "tenant" | "branch" | "app_user" | "import_job" | "course" | "student" | "enrolment" | "receipt" | "room" | "room_booking" | "discount_request" | "holiday" | "teacher" | "class" | "class_session" | "leave_request_part" | "data_export" | "guardian";
  id?: string | null;
};

/**
 * Thrown by authorize(). Entry points turn it into a 403 (`auth.forbidden`) and write
 * `permission.denied` to the audit log in its own transaction (src/lib/permissions/deny.ts),
 * so the entry survives the refused request. Never serialised to the client.
 */
export class ForbiddenError extends Error {
  readonly code = "auth.forbidden" as const;
  readonly ctx: PermissionContext;
  readonly action: PermissionAction;
  readonly resource: PermissionResource;
  readonly permission: string;
  readonly branchId: string | null;
  readonly reason: DenyReason;
  readonly entity: ForbiddenEntity;

  constructor(input: {
    ctx: PermissionContext;
    action: PermissionAction;
    resource: PermissionResource;
    branchId?: string | null;
    reason: DenyReason;
    entity?: ForbiddenEntity;
  }) {
    const permission = permissionKey(input.action, input.resource);
    // Key and reason only: no ids, names or other request data in the message.
    super(`forbidden: ${permission} (${input.reason})`);
    this.name = "ForbiddenError";
    this.ctx = input.ctx;
    this.action = input.action;
    this.resource = input.resource;
    this.permission = permission;
    this.branchId = input.branchId ?? null;
    this.reason = input.reason;
    this.entity =
      input.entity ?? (input.branchId ? { type: "branch", id: input.branchId } : { type: "tenant", id: null });
  }
}

export function isForbiddenError(e: unknown): e is ForbiddenError {
  return e instanceof ForbiddenError;
}

/**
 * can(), throwing ForbiddenError on a denial. Stricter than can() for `own` scope: without a
 * `subjectUserId` and without `ownRows: true` it refuses (reason `own`). List loaders of
 * own-scoped data use listFilter() instead, which returns the user id to filter by.
 */
export function authorize(
  ctx: PermissionContext,
  action: PermissionAction,
  resource: PermissionResource,
  branchId?: string | null,
  options: PermissionTarget & { entity?: ForbiddenEntity } = {},
): void {
  let reason = denyReason(ctx, action, resource, branchId, options);
  if (
    reason === null &&
    permissionScope(ctx, action, resource) === "own" &&
    options.subjectUserId === undefined &&
    (options.ownRows !== true || OWN_ROWS_FORBIDDEN.has(resource))
  ) {
    reason = "own";
  }
  if (reason !== null) {
    throw new ForbiddenError({ ctx, action, resource, branchId, reason, entity: options.entity });
  }
}

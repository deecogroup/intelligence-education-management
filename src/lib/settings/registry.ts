// The tenant settings registry (issue #78, ADR 0013). Every center rule that has a default
// is declared here once: its key, type, default (from docs/decisions/defaults.md), group on the
// owner's "Center rules" screen, Vietnamese label and help keys, defaults row and scope.
// Code reads settings only through getTenantSettings() (./read.ts); the owner changes them only
// through saveCenterRules() (./service.ts). Pure: no I/O, safe to import from client code.
//
// Agreement with the database: settings that SQL functions also read (`db` below) are
// validated there too, raising 22023 on a malformed value. tests/db/tenant-settings.test.ts
// compares this registry with the live function sources and probes the readers, so a range or
// default changed on one side only fails CI.
import { STAFF_ROLES, type StaffRole } from "@/db/schema";

/** Sections of the Center rules screen, in screen order (issue #78 AC2). */
export const SETTING_GROUPS = [
  "messages",
  "tuition",
  "schedule",
  "student_care",
  "sales",
  "portal",
  "owner_alerts",
  "weekly_summary",
] as const;
export type SettingGroup = (typeof SETTING_GROUPS)[number];
/**
 * Settings changed by support only (#575, ADR 0021): stored per center like every setting, but on no
 * screen, and saveCenterRules() refuses them, so a misused owner session cannot lift its own limits.
 */
export const SUPPORT_SETTING_GROUP = "support";

/**
 * Where a value applies. Only `center` exists today (one row per center in `tenant_setting`);
 * `branch` is reserved for per-branch values (ADR 0013 "Branch scope"), which need a table first.
 */
export const SETTING_SCOPES = ["center", "branch"] as const;
export type SettingScope = (typeof SETTING_SCOPES)[number];

/** Roles allowed in the payment role settings: the tuition family (0006 §2, app_payment_roles_setting). */
export const TUITION_ROLES = [
  "owner",
  "branch_manager",
  "accountant",
  "sales",
] as const satisfies readonly StaffRole[];

/**
 * Roles offered in `discounts.request_roles` (#487, migration 0158): the roles that hold a write on
 * `discount_requests` in the permission map. The accountant is not offered (they record money, they
 * do not negotiate prices); the database ignores an accountant in a stored list
 * (app_discount_request_may_propose, 0158), so the registry refuses it and never reads looser.
 */
export const DISCOUNT_REQUEST_ROLES = [
  "owner",
  "branch_manager",
  "sales",
] as const satisfies readonly StaffRole[];

/** Days of the week as stored in `summary.weekly.weekday`, Monday first. */
export const WEEKDAYS = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** What reads the setting in the database, if anything (ADR 0013 "Agreement with the database"). */
export type SettingDbReader =
  /** `app_setting_int(key, default, min, max)` (0015): default and range compared with the function sources. */
  | "app_setting_int"
  /** A hand-written SQL reader; the DB test probes it with valid and invalid values. */
  | "sql"
  /** Read by TypeScript only. */
  | null;

type Common = {
  group: SettingGroup | typeof SUPPORT_SETTING_GROUP;
  /** Row of docs/decisions/defaults.md the default comes from. */
  defaultsRow: number;
  scope: "center";
  /**
   * Branch managers see it read-only (issue #78 AC6: "values that affect their work"). Hidden
   * from them when false. Other roles never see the screen.
   */
  managerVisible: boolean;
  /**
   * Issues whose code reads the setting today. Empty = declared for a later story: the screen
   * shows it with a "not applied yet" mark (ADR 0013), so the owner is not misled.
   */
  usedBy: readonly number[];
  db: SettingDbReader;
};

export type IntegerSetting = Common & {
  kind: "integer";
  /** `vnd`: a whole-đồng amount entered freely within min..max (ADR 0005: integers, never floats). */
  unit: "minutes" | "hours" | "days" | "count" | "lessons" | "day_of_month" | "vnd" | "percent";
  min: number;
  max: number;
  /** null allowed: "no limit" (shown as a checkbox next to the field). */
  nullable: boolean;
  /**
   * Only with `nullable`: null means "not set" and is entered by leaving the field empty (no checkbox,
   * placeholder and error text in the key's own messages), as in the #638 demo.
   */
  blankIsUnset?: true;
  default: number | null;
};
/** Minutes after local midnight, 0 to 1439; shown and entered as HH:mm in the tenant's time zone. */
export type MinuteOfDaySetting = Common & {
  kind: "minute_of_day";
  default: number;
};
/** A whole-đồng amount chosen from fixed options (ADR 0005: VND integers, never floats). */
export type VndSetting = Common & {
  kind: "vnd";
  options: readonly number[];
  default: number;
};
export type BooleanSetting = Common & { kind: "boolean"; default: boolean };
export type EnumSetting = Common & {
  kind: "enum";
  options: readonly string[];
  default: string;
};
/** A set of staff roles; stored in the order of `options`, each once. */
export type RoleListSetting = Common & {
  kind: "role_list";
  options: readonly StaffRole[];
  default: readonly StaffRole[];
};
/** Distinct whole numbers, stored in descending order (reminder days before a date). */
export type IntegerListSetting = Common & {
  kind: "integer_list";
  unit: "days";
  min: number;
  max: number;
  minItems: number;
  maxItems: number;
  default: readonly number[];
};
/**
 * A text with a fixed format checked by `validateText`: a short code-like value
 * (`code_prefix`, `receipt_number_format`, one line) or a printed document text
 * (`policy_text`: plain multi-line Vietnamese text, see `normalizePolicyText`).
 * `maxLength` counts Unicode code points of the stored form.
 */
export type TextSetting = Common & {
  kind: "text";
  format: "code_prefix" | "receipt_number_format" | "policy_text";
  maxLength: number;
  default: string;
};

export type SettingDefinition =
  | IntegerSetting
  | MinuteOfDaySetting
  | VndSetting
  | BooleanSetting
  | EnumSetting
  | RoleListSetting
  | IntegerListSetting
  | TextSetting;

export type SettingKind = SettingDefinition["kind"];

/** Most characters (code points) of `registration_form.policy_text` (about two A4 pages of small print). */
export const POLICY_TEXT_MAX_LENGTH = 4000;
/** Most lines of `registration_form.policy_text`, blank lines included. */
export const POLICY_TEXT_MAX_LINES = 120;

/**
 * The registry. Keys are `<area>.<name>` (CHECK tenant_setting_key_check). Object order is the
 * screen order within each group. Adding a setting: add it here with its defaults row, add the
 * label and help texts (ADR 0013), and read it with getTenantSettings().
 */
export const TENANT_SETTINGS = {
  // ----- Messages -------------------------------------------------------------------------------
  /** Defaults row 2: no automatic message from 21:00 (app_message_rules, 0030). */
  "messaging.quiet_hours_start_minute": {
    kind: "minute_of_day",
    group: "messages",
    defaultsRow: 2,
    scope: "center",
    managerVisible: true,
    usedBy: [74],
    db: "app_setting_int",
    default: 1260,
  },
  /** Defaults row 2: ... until 07:00. Must differ from the start (issue #78 AC4). */
  "messaging.quiet_hours_end_minute": {
    kind: "minute_of_day",
    group: "messages",
    defaultsRow: 2,
    scope: "center",
    managerVisible: true,
    usedBy: [74],
    db: "app_setting_int",
    default: 420,
  },
  /** Defaults row 3: payment reminders 14, 7 and 3 days before the due date (week 4 reminders). */
  "messaging.payment_reminder_days_before": {
    kind: "integer_list",
    unit: "days",
    group: "messages",
    defaultsRow: 3,
    scope: "center",
    managerVisible: true,
    usedBy: [119],
    // 0136: app_payment_reminder_offsets (the payment reminder job, app_tuition_reminders_due).
    db: "sql",
    min: 1,
    max: 60,
    minItems: 0,
    maxItems: 5,
    default: [14, 7, 3],
  },
  /**
   * Defaults rows 3 and 342: renewal reminders 14, 7 and 3 days before the current course's last
   * day (#128). An empty list = no automatic renewal reminders.
   */
  "messaging.renewal_reminder_days_before": {
    kind: "integer_list",
    unit: "days",
    group: "messages",
    defaultsRow: 3,
    scope: "center",
    managerVisible: true,
    usedBy: [128],
    // 0139: app_renewal_reminder_offsets (the renewal reminder job, app_renewal_reminders_due).
    db: "sql",
    min: 1,
    max: 60,
    minItems: 0,
    maxItems: 5,
    default: [14, 7, 3],
  },
  /**
   * Defaults rows 62 and 354: the homework reminder goes at this local time on the day before the
   * due date (#129; default 18:00). Off: the homework_reminder switch of message_setting.
   */
  "messaging.homework_reminder_minute": {
    kind: "minute_of_day",
    group: "messages",
    defaultsRow: 62,
    scope: "center",
    managerVisible: true,
    usedBy: [129],
    // 0144: app_homework_reminders_due (the homework reminder job).
    db: "app_setting_int",
    default: 1080,
  },
  /**
   * Defaults row 106: a message left `sending` this long (the worker stopped during the channel
   * call) is marked failed / send_unknown and never re-sent (#230, 0045). Read by the sweeper's
   * app_setting_int call in src/lib/messaging/queue/sweep.ts (MESSAGE_SEND_UNKNOWN_DEFAULTS).
   */
  "messaging.send_unknown_after_minutes": {
    kind: "integer",
    unit: "minutes",
    group: "messages",
    defaultsRow: 106,
    scope: "center",
    managerVisible: true,
    usedBy: [230],
    db: "app_setting_int",
    min: 5,
    max: 1440,
    nullable: false,
    default: 10,
  },
  /** Defaults row 107: at most 20 messages to one phone number per window (app_message_recipient_rate, 0045). */
  "messaging.max_per_recipient": {
    kind: "integer",
    unit: "count",
    group: "messages",
    defaultsRow: 107,
    scope: "center",
    managerVisible: true,
    usedBy: [230],
    db: "app_setting_int",
    min: 1,
    max: 1000,
    nullable: false,
    default: 20,
  },
  /** Defaults row 107: ... within a rolling 24 hours. */
  "messaging.recipient_window_hours": {
    kind: "integer",
    unit: "hours",
    group: "messages",
    defaultsRow: 107,
    scope: "center",
    managerVisible: true,
    usedBy: [230],
    db: "app_setting_int",
    min: 1,
    max: 168,
    nullable: false,
    default: 24,
  },
  /**
   * Defaults row 60 (#139): schedule changes one staff member makes within this many minutes of
   * their first change go out as one message per student (app_schedule_notice_collect, 0133).
   */
  "messaging.schedule_change_window_minutes": {
    kind: "integer",
    unit: "minutes",
    group: "messages",
    defaultsRow: 60,
    scope: "center",
    managerVisible: true,
    usedBy: [139],
    db: "app_setting_int",
    min: 1,
    max: 120,
    nullable: false,
    default: 10,
  },
  /**
   * Defaults row 60 (#139): no schedule change message about a session more than this many days
   * ahead (the portal timetable still shows the change; app_schedule_notice_student_items, 0133).
   */
  "messaging.schedule_change_horizon_days": {
    kind: "integer",
    unit: "days",
    group: "messages",
    defaultsRow: 60,
    scope: "center",
    managerVisible: true,
    usedBy: [139],
    db: "app_setting_int",
    min: 1,
    max: 365,
    nullable: false,
    default: 60,
  },
  /** Defaults row 317 (#126): the make-up reminder goes this many hours before the lesson. Read by the app only. */
  "messaging.makeup_reminder_hours_before": {
    kind: "integer",
    unit: "hours",
    group: "messages",
    defaultsRow: 317,
    scope: "center",
    managerVisible: true,
    usedBy: [126],
    db: null,
    min: 1,
    max: 72,
    nullable: false,
    default: 24,
  },
  /** Defaults row 321 (#378): tell the family when a student is moved to another class (the move dialog can untick it). Read by the app only. */
  "messaging.class_change_enabled": {
    kind: "boolean",
    group: "messages",
    defaultsRow: 321,
    scope: "center",
    managerVisible: true,
    usedBy: [378],
    db: null,
    default: true,
  },
  /**
   * Defaults row 414 (#399): whether "tell the families" is ticked by default on the class form when
   * the room, the timetable or start date, or the teacher changes. The person saving decides each
   * time; several changes at once: ticked only when each of them is. Read by the app only.
   */
  "messaging.class_notice_room": {
    kind: "boolean",
    group: "messages",
    defaultsRow: 414,
    scope: "center",
    managerVisible: true,
    usedBy: [399],
    db: null,
    default: true,
  },
  "messaging.class_notice_schedule": {
    kind: "boolean",
    group: "messages",
    defaultsRow: 414,
    scope: "center",
    managerVisible: true,
    usedBy: [399],
    db: null,
    default: true,
  },
  "messaging.class_notice_teacher": {
    kind: "boolean",
    group: "messages",
    defaultsRow: 414,
    scope: "center",
    managerVisible: true,
    usedBy: [399],
    db: null,
    default: false,
  },

  // ----- Tuition --------------------------------------------------------------------------------
  /** Defaults row 4: an instalment is overdue 3 days after its due date. */
  "payments.overdue_grace_days": {
    kind: "integer",
    unit: "days",
    group: "tuition",
    defaultsRow: 4,
    scope: "center",
    managerVisible: true,
    usedBy: [],
    db: "app_setting_int",
    min: 0,
    max: 60,
    nullable: false,
    default: 3,
  },
  /** Defaults row 4: escalated to the branch manager 7 days after the due date (not before the grace ends). */
  "payments.overdue_escalate_days": {
    kind: "integer",
    unit: "days",
    group: "tuition",
    defaultsRow: 4,
    scope: "center",
    managerVisible: true,
    usedBy: [119],
    // 0136: app_follow_up_overdue_escalate (the daily overdue job).
    db: "app_setting_int",
    min: 0,
    max: 90,
    nullable: false,
    default: 7,
  },
  /**
   * Defaults row 143 (#120 AC4): a student with overdue tuition (the payments.overdue_* rule) cannot
   * be enrolled or renewed by hand unless the owner or a branch manager overrides with a reason.
   * Read by the database guard enrolment_overdue_guard (app_overdue_blocks_enrolment, 0056).
   */
  "payments.overdue_blocks_enrolment": {
    kind: "boolean",
    group: "tuition",
    defaultsRow: 143,
    scope: "center",
    managerVisible: true,
    usedBy: [120],
    db: "sql",
    default: true,
  },
  /** Defaults row 33: amounts are rounded to this many đồng by each calculation's shared function. */
  "money.rounding_unit_vnd": {
    kind: "vnd",
    group: "tuition",
    defaultsRow: 33,
    scope: "center",
    managerVisible: true,
    usedBy: [124],
    // 0087: app_vnd_rounding_unit / app_vnd_rounding_mode, for hourly pay lines (pay_statement_line_guard).
    db: "sql",
    options: [1, 100, 500, 1000],
    default: 1,
  },
  /** Defaults row 33: rounding direction (half up for `nearest`). */
  "money.rounding_mode": {
    kind: "enum",
    group: "tuition",
    defaultsRow: 33,
    scope: "center",
    managerVisible: true,
    usedBy: [124],
    // 0087: app_vnd_rounding_unit / app_vnd_rounding_mode, for hourly pay lines (pay_statement_line_guard).
    db: "sql",
    options: ["nearest", "up", "down"],
    default: "nearest",
  },
  /** Defaults rows 45 and 109: who records payments (app_record_payment, 0032/0038) and imports or undoes payment history (0048). */
  "payments.record_roles": {
    kind: "role_list",
    group: "tuition",
    defaultsRow: 45,
    scope: "center",
    managerVisible: true,
    usedBy: [84, 87],
    db: "sql",
    options: TUITION_ROLES,
    default: ["owner", "branch_manager", "accountant", "sales"],
  },
  /** Defaults row 45: who voids or corrects any payment (app_void_payment, 0041). */
  "payments.void_roles": {
    kind: "role_list",
    group: "tuition",
    defaultsRow: 45,
    scope: "center",
    managerVisible: true,
    usedBy: [86],
    db: "sql",
    options: TUITION_ROLES,
    default: ["owner", "branch_manager", "accountant"],
  },
  /** Defaults row 45: who voids only their own payment on the day it was recorded. */
  "payments.void_own_same_day_roles": {
    kind: "role_list",
    group: "tuition",
    defaultsRow: 45,
    scope: "center",
    managerVisible: true,
    usedBy: [86],
    db: "sql",
    options: TUITION_ROLES,
    default: ["sales"],
  },
  /** Defaults row 46: who saves payment schedules (app_replace_payment_schedule, 0036). */
  "payments.schedule_roles": {
    kind: "role_list",
    group: "tuition",
    defaultsRow: 46,
    scope: "center",
    managerVisible: true,
    usedBy: [83],
    db: "sql",
    options: TUITION_ROLES,
    default: ["owner", "branch_manager", "accountant", "sales"],
  },
  /** Defaults row 46: most instalments per enrolment. */
  "payments.max_instalments": {
    kind: "integer",
    unit: "count",
    group: "tuition",
    defaultsRow: 46,
    scope: "center",
    managerVisible: true,
    usedBy: [83],
    db: "sql",
    min: 1,
    max: 99,
    nullable: false,
    default: 6,
  },
  /** Defaults row 98: a payment dated more than this many days back needs a note. */
  "payments.backdate_note_days": {
    kind: "integer",
    unit: "days",
    group: "tuition",
    defaultsRow: 98,
    scope: "center",
    managerVisible: true,
    usedBy: [84],
    db: "sql",
    min: 0,
    max: 3650,
    nullable: false,
    default: 30,
  },
  /** Defaults row 47: receipt number format (app_receipt_number, 0032). */
  "payments.receipt_number_format": {
    kind: "text",
    format: "receipt_number_format",
    group: "tuition",
    defaultsRow: 47,
    scope: "center",
    managerVisible: true,
    usedBy: [72, 84],
    db: "sql",
    maxLength: 40,
    default: "{branch}-{yyyy}-{seq:5}",
  },
  /** Defaults row 47: when the per-branch receipt counter restarts. */
  "payments.receipt_number_reset": {
    kind: "enum",
    group: "tuition",
    defaultsRow: 47,
    scope: "center",
    managerVisible: true,
    usedBy: [72, 84],
    db: "sql",
    options: ["yearly", "never"],
    default: "yearly",
  },
  /**
   * Defaults row 115: a refund needs an approver's decision before it counts (app_request_refund, 0050);
   * the approver is someone other than the requester unless refunds.allow_self_approval (row 122).
   */
  "refunds.approval_required": {
    kind: "boolean",
    group: "tuition",
    defaultsRow: 115,
    scope: "center",
    managerVisible: true,
    usedBy: [],
    db: "sql",
    default: true,
  },
  /** Defaults row 115: who approves or rejects a requested refund (app_decide_refund, 0050). */
  "refunds.approve_roles": {
    kind: "role_list",
    group: "tuition",
    defaultsRow: 115,
    scope: "center",
    managerVisible: true,
    usedBy: [],
    db: "sql",
    options: TUITION_ROLES,
    default: ["owner", "branch_manager"],
  },
  /**
   * Defaults row 115: who records a refund straight away when no approval is required, and who
   * approves when it is not required (app_request_refund / app_decide_refund, 0050).
   */
  "refunds.record_roles": {
    kind: "role_list",
    group: "tuition",
    defaultsRow: 115,
    scope: "center",
    managerVisible: true,
    usedBy: [],
    db: "sql",
    options: TUITION_ROLES,
    default: ["owner", "branch_manager", "accountant"],
  },
  /**
   * Defaults row 122: while refunds.approval_required is on, may the requester approve their own
   * refund? Off by default: a second person approves (app_decide_refund, 0050).
   */
  "refunds.allow_self_approval": {
    kind: "boolean",
    group: "tuition",
    defaultsRow: 122,
    scope: "center",
    managerVisible: true,
    usedBy: [],
    db: "sql",
    default: false,
  },
  /**
   * Defaults row 65 (#147): who may propose a manual discount on an enrolment ("Đề xuất giảm
   * giá"); the owner decides it. Sales, when listed, only on the enrolments credited to them
   * (discount_request_guard via app_discount_request_may_propose, 0151). Not the accountant
   * (#487, 0158: DISCOUNT_REQUEST_ROLES).
   */
  "discounts.request_roles": {
    kind: "role_list",
    group: "tuition",
    defaultsRow: 65,
    scope: "center",
    managerVisible: true,
    usedBy: [147],
    db: "sql",
    options: DISCOUNT_REQUEST_ROLES,
    default: ["owner", "branch_manager"],
  },
  /**
   * Defaults row 65 (#147): a branch manager may approve or decline a manual discount of at most
   * this many đồng at their branch without the owner. 0 (default): every request goes to the owner
   * (app_setting_int in app_discount_manager_approve_max_vnd, read by app_discount_request_may_decide, 0151).
   */
  "discounts.manager_approve_max_vnd": {
    kind: "integer",
    unit: "vnd",
    group: "tuition",
    defaultsRow: 65,
    scope: "center",
    managerVisible: true,
    usedBy: [147],
    db: "app_setting_int",
    min: 0,
    max: 100_000_000,
    nullable: false,
    default: 0,
  },
  /**
   * Defaults row 402 (#488): may someone other than the owner decide (approve or decline) a manual
   * discount request they proposed themselves? Off by default: a branch manager's own request goes
   * to the owner (or to another branch manager of the branch within discounts.manager_approve_max_vnd).
   * The owner always decides their own requests. Read by discount_request_guard through
   * app_discount_allow_self_approval (0158); 42501 discount_request_self_approval when refused.
   */
  "discounts.allow_self_approval": {
    kind: "boolean",
    group: "tuition",
    defaultsRow: 402,
    scope: "center",
    managerVisible: true,
    usedBy: [488],
    db: "sql",
    default: false,
  },
  /**
   * Defaults rows 47 and 112: the center's policy text printed on the registration form
   * ("Phiếu ghi danh", issue #88 AC3). Plain text (`policy_text`): line breaks kept, a blank line
   * starts a paragraph, a line starting with "- " is a list item; no markup. The default "" means
   * "not written yet": the form prints the neutral built-in placeholder from the i18n files and
   * marks it as a placeholder on screen (AC2). Read when a form is opened, so a change applies to
   * forms printed afterwards. Not a restricted figure (ADR 0013): text only, no prices.
   */
  "registration_form.policy_text": {
    kind: "text",
    format: "policy_text",
    group: "tuition",
    defaultsRow: 112,
    scope: "center",
    managerVisible: true,
    usedBy: [88],
    db: null,
    maxLength: POLICY_TEXT_MAX_LENGTH,
    default: "",
  },

  // ----- Schedule -------------------------------------------------------------------------------
  /** Defaults row 12: minimum gap for a teacher between sessions at two different branches. */
  "schedule.travel_buffer_minutes": {
    kind: "integer",
    unit: "minutes",
    group: "schedule",
    defaultsRow: 12,
    scope: "center",
    managerVisible: true,
    usedBy: [100, 103],
    db: null,
    min: 0,
    max: 240,
    nullable: false,
    default: 30,
  },
  /**
   * Defaults row 290 (#146): the next-level proposal of a class appears this many days before its last
   * session. Empty = no proposals. Read by the app only (computed on read); SQL never reads it.
   */
  "schedule.next_level_lead_days": {
    kind: "integer",
    unit: "days",
    group: "schedule",
    defaultsRow: 290,
    scope: "center",
    managerVisible: true,
    usedBy: [146],
    db: null,
    min: 7,
    max: 120,
    nullable: true,
    default: 28,
  },
  /**
   * Defaults row 392 (#158): hours a week each room is open, the base of "room usage" on the owner's overview (open minutes =
   * rooms x open days x hours x 60 / 7). Read by the app only (computed on read); SQL never reads it.
   */
  "schedule.room_open_hours_per_week": {
    kind: "integer",
    unit: "hours",
    group: "schedule",
    defaultsRow: 392,
    scope: "center",
    managerVisible: true,
    usedBy: [158],
    db: null,
    min: 1,
    max: 168,
    nullable: false,
    default: 42,
  },
  /** Defaults row 24: roles that may put more students in a class than its maximum, with a reason. */
  "classes.max_override_roles": {
    kind: "role_list",
    group: "schedule",
    defaultsRow: 24,
    scope: "center",
    managerVisible: true,
    usedBy: [],
    db: null,
    options: ["owner", "branch_manager"],
    default: ["owner", "branch_manager"],
  },
  /**
   * Defaults row 222 (#100 AC4): roles that may save a class despite a teacher or student clash,
   * with a reason. Sales plan classes and see every clash but a manager saves it.
   */
  "schedule.clash_override_roles": {
    kind: "role_list",
    group: "schedule",
    defaultsRow: 222,
    scope: "center",
    managerVisible: true,
    usedBy: [100],
    db: null,
    options: ["owner", "branch_manager"],
    default: ["owner", "branch_manager"],
  },
  /**
   * Defaults row 13: teacher pay is monthly; the period starts on this day of the month (1 = the
   * calendar month). The payday is an open question.
   */
  "pay.period_start_day": {
    kind: "integer",
    unit: "day_of_month",
    group: "schedule",
    defaultsRow: 13,
    scope: "center",
    managerVisible: true,
    usedBy: [],
    db: null,
    min: 1,
    max: 28,
    nullable: false,
    default: 1,
  },
  /**
   * Defaults row 400 (#414, a guess): besides the owner (always), which pay readers see the
   * per-teacher breakdown of Reports → Pay and commission. Read by app_pay_report_people (0157),
   * which refuses the others (42501 pay_report_people_role); an invalid stored value reads as the
   * default. Sales and teachers are never pay readers, so they are not options.
   */
  "pay.report_people_roles": {
    kind: "role_list",
    group: "schedule",
    defaultsRow: 400,
    scope: "center",
    managerVisible: true,
    usedBy: [414],
    db: "sql",
    options: ["branch_manager", "accountant", "hr"],
    default: ["branch_manager", "accountant", "hr"],
  },

  /**
   * Owner decision of 2026-12-27 (#159, defaults row 71): besides the owner (always), who sees the
   * known costs and the teaching margin (Business performance → Costs and margin), at their own
   * branches. Nobody by default. Read by app_teaching_cost_months and app_message_cost_months (0177),
   * which refuse the others (42501 teaching_margin_role); an invalid stored value reads as the
   * default. HR, sales and teachers are never options.
   */
  "reports.teaching_margin_roles": {
    kind: "role_list",
    group: "tuition",
    defaultsRow: 71,
    scope: "center",
    managerVisible: false,
    usedBy: [159],
    db: "sql",
    options: ["branch_manager", "accountant"],
    default: [],
  },

  // ----- Student care ---------------------------------------------------------------------------
  /** Defaults row 22: a teacher opens attendance this many minutes before the start. */
  "attendance.opens_minutes_before": {
    kind: "integer",
    unit: "minutes",
    group: "student_care",
    defaultsRow: 22,
    scope: "center",
    managerVisible: true,
    usedBy: [41],
    db: "app_setting_int",
    min: 0,
    max: 1440,
    nullable: false,
    default: 30,
  },
  /** Defaults row 22: ... and edits it until 23:59 this many days after the session's day. */
  "attendance.teacher_edit_days_after": {
    kind: "integer",
    unit: "days",
    group: "student_care",
    defaultsRow: 22,
    scope: "center",
    managerVisible: true,
    usedBy: [41],
    db: "app_setting_int",
    min: 0,
    max: 31,
    nullable: false,
    default: 1,
  },
  /** Defaults row 5: an excused absence earns a make-up credit (app_makeup_credit_for_excused, 0082). */
  "makeup.credit_for_excused": {
    kind: "boolean",
    group: "student_care",
    defaultsRow: 5,
    scope: "center",
    managerVisible: true,
    usedBy: [125],
    db: "sql",
    default: true,
  },
  /** Defaults row 5: days a make-up credit stays usable after the missed session's local date (app_makeup_credit_valid_days, 0082; defaults row 194); null = no expiry (value not given in row 5). */
  "makeup.credit_valid_days": {
    kind: "integer",
    unit: "days",
    group: "student_care",
    defaultsRow: 5,
    scope: "center",
    managerVisible: true,
    usedBy: [125],
    db: "sql",
    min: 1,
    max: 730,
    nullable: true,
    default: null,
  },
  /** Defaults row 5: most unused (available or scheduled) make-up credits per enrolment (app_makeup_max_credits_held, 0082); null = no limit (value not given in row 5). */
  "makeup.max_credits_held": {
    kind: "integer",
    unit: "count",
    group: "student_care",
    defaultsRow: 5,
    scope: "center",
    managerVisible: true,
    usedBy: [125],
    db: "sql",
    min: 1,
    max: 50,
    nullable: true,
    default: null,
  },
  /** Defaults row 311 (#126): how many days ahead (today included) the make-up scheduler lists lessons. Read by the app only. */
  "makeup.search_days": {
    kind: "integer",
    unit: "days",
    group: "student_care",
    defaultsRow: 311,
    scope: "center",
    managerVisible: true,
    usedBy: [126],
    db: null,
    min: 7,
    max: 90,
    nullable: false,
    default: 28,
  },
  /** Defaults row 19: student code prefix (app_next_student_codes, 0012). */
  "students.code_prefix": {
    kind: "text",
    format: "code_prefix",
    group: "student_care",
    defaultsRow: 19,
    scope: "center",
    managerVisible: true,
    usedBy: [28, 33],
    db: "sql",
    maxLength: 10,
    default: "HV",
  },
  /** Defaults row 116: longest pause a branch manager may record; longer needs the owner (pause_guard, 0050). */
  "pauses.max_days": {
    kind: "integer",
    unit: "days",
    group: "student_care",
    defaultsRow: 116,
    scope: "center",
    managerVisible: true,
    usedBy: [],
    db: "app_setting_int",
    min: 1,
    max: 365,
    nullable: false,
    default: 60,
  },
  /**
   * Defaults row 137 (#123 AC2, rows 11, 117): a pause of a course sold by months moves its end
   * by the pause's length (paused days are not counted). Off: the course runs on its calendar
   * dates and paused days count as used. Courses sold by sessions are not affected (nothing is
   * used while paused). Read by TypeScript (the planned end date and the earned-tuition and refund
   * rules, #124, #121) and by SQL (the end date of early renewal, 0176, #638, and of renewal
   * tasks and reminders, 0180, #653; app_pause_extend_month_courses), which must agree.
   */
  "pauses.extend_month_courses": {
    kind: "boolean",
    group: "student_care",
    defaultsRow: 137,
    scope: "center",
    managerVisible: true,
    usedBy: [123, 638, 653],
    db: "sql",
    default: true,
  },

  // ----- Sales ----------------------------------------------------------------------------------
  /**
   * Defaults row 6: the pipeline includes the placement-test stage. The stage keys are fixed
   * (LEAD_STAGES, lead_stage_check, 0051); a center that does not test leads hides the stage.
   * Read by the lead pipeline (#108).
   */
  "leads.placement_test_stage": {
    kind: "boolean",
    group: "sales",
    defaultsRow: 6,
    scope: "center",
    managerVisible: true,
    usedBy: [],
    db: null,
    default: true,
  },
  /** Defaults row 6: the pipeline includes the trial and trial-done stages (#108, #154). */
  "leads.trial_stages": {
    kind: "boolean",
    group: "sales",
    defaultsRow: 6,
    scope: "center",
    managerVisible: true,
    usedBy: [154],
    db: null,
    default: true,
  },
  /**
   * Defaults row 412 (#399): when the center cancels a lead's trial lesson or moves it to another
   * day, the lead's next contact date becomes today (src/features/trials/released.ts).
   */
  "leads.trial_cancelled_follow_up": {
    kind: "boolean",
    group: "sales",
    defaultsRow: 412,
    scope: "center",
    managerVisible: true,
    usedBy: [399],
    db: null,
    default: true,
  },
  /**
   * Defaults row 7: a new lead without a chosen salesperson is assigned round-robin among the
   * branch's active sales users (app_lead_assign_round_robin, 0051), or left unassigned when
   * `manual` (#109 AC5). The database function does not read it: the lead service decides
   * whether to call it.
   */
  "leads.assignment_mode": {
    kind: "enum",
    group: "sales",
    defaultsRow: 7,
    scope: "center",
    managerVisible: true,
    usedBy: [109],
    db: null,
    options: ["round_robin", "manual"],
    default: "round_robin",
  },
  /**
   * Defaults row 141 (#150 AC3): branch managers set the monthly targets of their branches'
   * salespeople (app_can_set_sales_target, 0055). Off: only the owner sets targets.
   */
  "sales.targets_branch_manager_edit": {
    kind: "boolean",
    group: "sales",
    defaultsRow: 141,
    scope: "center",
    managerVisible: true,
    usedBy: [117],
    db: "sql",
    default: false,
  },
  /**
   * Defaults row 189 (#164): which enrolments count toward the enrolment target on the sales dashboard:
   * new ones and renewals, or new ones only. Read by the dashboard service; the database does not.
   */
  "sales.enrolment_target_counts": {
    kind: "enum",
    group: "sales",
    defaultsRow: 189,
    scope: "center",
    managerVisible: true,
    usedBy: [164],
    db: null,
    options: ["new_and_renewal", "new_only"],
    default: "new_and_renewal",
  },
  /**
   * Defaults row 36 (#151 AC4): salespeople may read the commission rules of their branches
   * (app_can_read_commission_rule, 0055). Off: owner, branch managers and accountants only.
   */
  "commission.sales_see_rules": {
    kind: "boolean",
    group: "sales",
    defaultsRow: 36,
    scope: "center",
    managerVisible: false,
    usedBy: [117, 151],
    db: "sql",
    default: false,
  },
  /**
   * Defaults rows 9 and 120 (#152 AC2): what an approved refund does to commission already
   * earned on the enrolment: `proportional` takes back the refunded share, `none` keeps it
   * (app_commission_refund_reversal, read by the accrual job, 0055).
   */
  "commission.refund_reversal": {
    kind: "enum",
    group: "sales",
    defaultsRow: 120,
    scope: "center",
    managerVisible: false,
    usedBy: [117],
    db: "sql",
    options: ["proportional", "none"],
    default: "proportional",
  },
  /**
   * Defaults row 400 (#414, a guess): besides the owner (always), which commission readers see the
   * per-salesperson breakdown of Reports → Pay and commission. Read by app_commission_report_people
   * (0157), which refuses the others (42501 commission_report_people_role); an invalid stored value
   * reads as the default. HR, sales and teachers never read the commission section: not options.
   */
  "commission.report_people_roles": {
    kind: "role_list",
    group: "sales",
    defaultsRow: 400,
    scope: "center",
    managerVisible: true,
    usedBy: [414],
    db: "sql",
    options: ["branch_manager", "accountant"],
    default: ["branch_manager", "accountant"],
  },
  /**
   * Defaults row 10 (#149 AC2, a guess): what the referring family gets when the referred student
   * pays for the first time. `gift`: the referral's salesperson task says to hand over a gift;
   * `discount`: a single-use voucher of `referrals.reward_discount_vnd` for the family's next
   * enrolment, at the referral's branch (app_referral_reward_kind, read by the reward job, 0149).
   */
  "referrals.reward_kind": {
    kind: "enum",
    group: "sales",
    defaultsRow: 10,
    scope: "center",
    managerVisible: true,
    usedBy: [149],
    db: "sql",
    options: ["gift", "discount"],
    default: "gift",
  },
  /**
   * Defaults row 10 (#149, a guess): the referral discount in whole đồng, used when
   * `referrals.reward_kind` is `discount` (app_referral_reward_discount_vnd, 0149).
   */
  "referrals.reward_discount_vnd": {
    kind: "integer",
    unit: "vnd",
    group: "sales",
    defaultsRow: 10,
    scope: "center",
    managerVisible: true,
    usedBy: [149],
    db: "sql",
    min: 1000,
    max: 100000000,
    nullable: false,
    default: 200000,
  },
  /**
   * Defaults row 10 (#149, a guess): how many days the referral discount voucher stays usable,
   * counted from the day it is created in the tenant's calendar (app_referral_reward_valid_days, 0149).
   */
  "referrals.reward_valid_days": {
    kind: "integer",
    unit: "days",
    group: "sales",
    defaultsRow: 10,
    scope: "center",
    managerVisible: true,
    usedBy: [149],
    db: "sql",
    min: 7,
    max: 730,
    nullable: false,
    default: 180,
  },

  // ----- Early renewal by lessons left (#638) --------------------------------------------------------
  /**
   * Defaults row 337: a course sold by sessions gives early renewal once this many lessons or fewer are
   * left (app_early_renewal_sessions_left, 0176), through the day the last one is marked (0180, #653); null (empty
   * field) = no early renewal by lessons left.
   * In the `sales` group: the owner sets it in Center rules (audited by saveCenterRules, setting.changed),
   * branch managers see it read-only.
   */
  "promotions.early_renewal_sessions_left": {
    kind: "integer",
    unit: "lessons",
    group: "sales",
    defaultsRow: 337,
    scope: "center",
    managerVisible: true,
    usedBy: [638],
    db: "sql",
    min: 1,
    max: 50,
    nullable: true,
    blankIsUnset: true,
    default: null,
  },

  // ----- Absence messages read by AI (#136, ADR 0030; support only, on no screen until a provider is chosen) -----
  /** Defaults row 63: the center agrees that parents' absence messages are read by AI. Without it free text goes to staff. */
  "absence.ai_enabled": {
    kind: "boolean",
    group: "support",
    defaultsRow: 63,
    scope: "center",
    managerVisible: false,
    usedBy: [136],
    db: null,
    default: false,
  },
  /** Defaults row 63: questions a parent may get about one absence message before it goes to staff. */
  "absence.max_follow_ups": {
    kind: "integer",
    unit: "count",
    group: "support",
    defaultsRow: 63,
    scope: "center",
    managerVisible: false,
    usedBy: [136],
    db: null,
    min: 0,
    max: 2,
    nullable: false,
    default: 2,
  },

  // ----- AI lesson summary for parents (#138, ADR 0031; support only, on no screen until a provider is chosen) -----
  /** Defaults row 63: the center agrees that a teacher's lesson note is sent to an AI to be written as a parent summary. */
  "lesson_summary.ai_enabled": {
    kind: "boolean",
    group: "support",
    defaultsRow: 63,
    scope: "center",
    managerVisible: false,
    usedBy: [138],
    db: null,
    default: false,
  },

  // ----- Heavy requests per signed-in user (#575, ADR 0021; support only, on no screen) ------------
  // Defaults row 417. Requests of one class per user and window; read by src/lib/auth/user-request-limit.ts.
  "limits.window_minutes": {
    kind: "integer",
    unit: "minutes",
    group: "support",
    defaultsRow: 417,
    scope: "center",
    managerVisible: false,
    usedBy: [575],
    db: null,
    min: 1,
    max: 1440,
    nullable: false,
    default: 15,
  },
  "limits.import_max": {
    kind: "integer",
    unit: "count",
    group: "support",
    defaultsRow: 417,
    scope: "center",
    managerVisible: false,
    usedBy: [575],
    db: null,
    min: 5,
    max: 10000,
    nullable: false,
    default: 60,
  },
  "limits.data_export_max": {
    kind: "integer",
    unit: "count",
    group: "support",
    defaultsRow: 417,
    scope: "center",
    managerVisible: false,
    usedBy: [575],
    db: null,
    min: 5,
    max: 10000,
    nullable: false,
    default: 20,
  },
  "limits.report_download_max": {
    kind: "integer",
    unit: "count",
    group: "support",
    defaultsRow: 417,
    scope: "center",
    managerVisible: false,
    usedBy: [575],
    db: null,
    min: 5,
    max: 10000,
    nullable: false,
    default: 200,
  },
  "limits.receipt_download_max": {
    kind: "integer",
    unit: "count",
    group: "support",
    defaultsRow: 417,
    scope: "center",
    managerVisible: false,
    usedBy: [575],
    db: null,
    min: 5,
    max: 10000,
    nullable: false,
    default: 300,
  },
  // Per portal account (a family's sign-in), not per staff user: #591, defaults row 418.
  "limits.portal_receipt_download_max": {
    kind: "integer",
    unit: "count",
    group: "support",
    defaultsRow: 418,
    scope: "center",
    managerVisible: false,
    usedBy: [591],
    db: null,
    min: 5,
    max: 10000,
    nullable: false,
    default: 60,
  },
  // ----- Owner alerts (#161, ADR 0019; Settings → Cảnh báo, not on Center rules) ------------------
  // Defaults rows 388-389 (guesses). Thresholds are center-wide; the daily job compares them with the
  // measures in src/features/owner-alerts/rules.ts. Read by TypeScript only.
  "alerts.behind_target.enabled": {
    kind: "boolean",
    group: "owner_alerts",
    defaultsRow: 388,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    default: true,
  },
  "alerts.behind_target.from_day": {
    kind: "integer",
    unit: "day_of_month",
    group: "owner_alerts",
    defaultsRow: 388,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    min: 1,
    max: 28,
    nullable: false,
    default: 10,
  },
  "alerts.behind_target.pace_percent": {
    kind: "integer",
    unit: "percent",
    group: "owner_alerts",
    defaultsRow: 388,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    min: 1,
    max: 100,
    nullable: false,
    default: 80,
  },
  "alerts.renewals_drop.enabled": {
    kind: "boolean",
    group: "owner_alerts",
    defaultsRow: 388,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    default: true,
  },
  "alerts.renewals_drop.points": {
    kind: "integer",
    unit: "percent",
    group: "owner_alerts",
    defaultsRow: 388,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    min: 1,
    max: 100,
    nullable: false,
    default: 10,
  },
  "alerts.renewals_drop.min_decided": {
    kind: "integer",
    unit: "count",
    group: "owner_alerts",
    defaultsRow: 388,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    min: 1,
    max: 1_000,
    nullable: false,
    default: 5,
  },
  "alerts.overdue_high.enabled": {
    kind: "boolean",
    group: "owner_alerts",
    defaultsRow: 388,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    default: true,
  },
  "alerts.overdue_high.amount_vnd": {
    kind: "integer",
    unit: "vnd",
    group: "owner_alerts",
    defaultsRow: 388,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    min: 1_000_000,
    max: 10_000_000_000,
    nullable: false,
    default: 20_000_000,
  },
  "alerts.class_under_minimum.enabled": {
    kind: "boolean",
    group: "owner_alerts",
    defaultsRow: 388,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    default: true,
  },
  "alerts.class_under_minimum.days_before_start": {
    kind: "integer",
    unit: "days",
    group: "owner_alerts",
    defaultsRow: 388,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    min: 0,
    max: 90,
    nullable: false,
    default: 14,
  },
  "alerts.leavers_spike.enabled": {
    kind: "boolean",
    group: "owner_alerts",
    defaultsRow: 388,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    default: true,
  },
  "alerts.leavers_spike.rise_percent": {
    kind: "integer",
    unit: "percent",
    group: "owner_alerts",
    defaultsRow: 388,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    min: 1,
    max: 1_000,
    nullable: false,
    default: 50,
  },
  "alerts.leavers_spike.min_leavers": {
    kind: "integer",
    unit: "count",
    group: "owner_alerts",
    defaultsRow: 388,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    min: 1,
    max: 1_000,
    nullable: false,
    default: 5,
  },
  "alerts.approvals_waiting.enabled": {
    kind: "boolean",
    group: "owner_alerts",
    defaultsRow: 388,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    default: true,
  },
  "alerts.approvals_waiting.wait_hours": {
    kind: "integer",
    unit: "hours",
    group: "owner_alerts",
    defaultsRow: 388,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    min: 1,
    max: 720,
    nullable: false,
    default: 48,
  },
  "alerts.accountant_access": {
    kind: "boolean",
    group: "owner_alerts",
    defaultsRow: 389,
    scope: "center",
    managerVisible: false,
    usedBy: [161],
    db: null,
    default: false,
  },

  // ----- Weekly owner summary (#162, ADR 0023; Settings → Báo cáo tuần, not on Center rules) ------
  // Defaults rows 72 and 430-432. Read by TypeScript only (src/features/weekly-summary/schedule.ts).
  "summary.weekly.enabled": {
    kind: "boolean",
    group: "weekly_summary",
    defaultsRow: 72,
    scope: "center",
    managerVisible: false,
    usedBy: [162],
    db: null,
    default: true,
  },
  "summary.weekly.weekday": {
    kind: "enum",
    group: "weekly_summary",
    defaultsRow: 72,
    scope: "center",
    managerVisible: false,
    usedBy: [162],
    db: null,
    options: WEEKDAYS,
    default: "monday",
  },
  /** Minutes after local midnight; 07:30. */
  "summary.weekly.minute": {
    kind: "minute_of_day",
    group: "weekly_summary",
    defaultsRow: 72,
    scope: "center",
    managerVisible: false,
    usedBy: [162],
    db: null,
    default: 450,
  },
  /** `zalo` is not offered until a verified Zalo adapter exists (ADR 0023 §1). */
  "summary.weekly.channel": {
    kind: "enum",
    group: "weekly_summary",
    defaultsRow: 72,
    scope: "center",
    managerVisible: false,
    usedBy: [162],
    db: null,
    options: ["email"],
    default: "email",
  },

  // ----- Portal ---------------------------------------------------------------------------------
  /** Defaults row 31: student accounts see tuition and payments in the portal. */
  "portal.students_see_payments": {
    kind: "boolean",
    group: "portal",
    defaultsRow: 31,
    scope: "center",
    managerVisible: true,
    usedBy: [132],
    db: "sql",
    default: true,
  },
  /** Defaults row 99: how many days ahead a portal absence report may start. */
  "absence.portal_max_days_ahead": {
    kind: "integer",
    unit: "days",
    group: "portal",
    defaultsRow: 99,
    scope: "center",
    managerVisible: true,
    usedBy: [97],
    db: null,
    min: 0,
    max: 3650,
    nullable: false,
    default: 365,
  },
  /** Defaults row 100: a portal link in a message works once, for this many days (app_portal_link_create, 0040). */
  "portal.link_valid_days": {
    kind: "integer",
    unit: "days",
    group: "portal",
    defaultsRow: 100,
    scope: "center",
    managerVisible: true,
    usedBy: [79],
    db: "app_setting_int",
    min: 1,
    max: 30,
    nullable: false,
    default: 7,
  },
} as const satisfies Record<string, SettingDefinition>;

export type SettingKey = keyof typeof TENANT_SETTINGS;
export const SETTING_KEYS = Object.keys(TENANT_SETTINGS) as [
  SettingKey,
  ...SettingKey[],
];

/**
 * The only settings the anonymous context (sign-in pages and the parent/student portal) may read
 * (#196, migrations 0129 and 0171, `app_setting_portal_readable()`; a DB test keeps the two lists equal).
 * Any other key read there finds no row and reads as its default: read it in a staff or system
 * context, or through a SECURITY DEFINER function, or add it here and in a migration.
 */
export const PORTAL_READABLE_SETTING_KEYS = [
  "absence.portal_max_days_ahead",
  "portal.students_see_payments",
  "portal.link_valid_days",
  "limits.window_minutes",
  "limits.portal_receipt_download_max",
] as const satisfies readonly SettingKey[];

type ValueOf<D> = D extends { kind: "integer"; nullable: true }
  ? number | null
  : D extends { kind: "integer" | "minute_of_day" | "vnd" }
    ? number
    : D extends { kind: "boolean" }
      ? boolean
      : D extends { kind: "enum"; options: readonly (infer O)[] }
        ? O
        : D extends { kind: "role_list"; options: readonly (infer R)[] }
          ? readonly R[]
          : D extends { kind: "integer_list" }
            ? readonly number[]
            : D extends { kind: "text" }
              ? string
              : never;

/** The typed value of a setting, e.g. `SettingValue<"payments.max_instalments">` is `number`. */
export type SettingValue<K extends SettingKey> = ValueOf<
  (typeof TENANT_SETTINGS)[K]
>;
export type SettingValues<K extends SettingKey = SettingKey> = {
  [P in K]: SettingValue<P>;
};

export function isSettingKey(key: string): key is SettingKey {
  return Object.hasOwn(TENANT_SETTINGS, key);
}

/** A setting only support changes: on no screen, refused by saveCenterRules(). */
export function isSupportSetting(key: SettingKey): boolean {
  return TENANT_SETTINGS[key].group === SUPPORT_SETTING_GROUP;
}

export function settingDefinition<K extends SettingKey>(
  key: K,
): (typeof TENANT_SETTINGS)[K] {
  return TENANT_SETTINGS[key];
}

export function settingDefault<K extends SettingKey>(key: K): SettingValue<K> {
  return TENANT_SETTINGS[key].default as SettingValue<K>;
}

/** i18n keys (messages/vi.json, namespace `centerRules`), e.g. `centerRules.payments.max_instalments.label`. */
export function settingLabelKey(key: SettingKey): string {
  return `centerRules.${key}.label`;
}
export function settingHelpKey(key: SettingKey): string {
  return `centerRules.${key}.help`;
}
export function settingGroupLabelKey(group: SettingGroup): string {
  return `centerRules.groups.${group}`;
}

/** Field error codes of a setting value (ErrorCode catalogue, src/lib/errors.ts). */
export type SettingErrorCode =
  | "settings.invalid_value"
  | "settings.out_of_range"
  | "settings.list_invalid"
  | "settings.code_prefix_invalid"
  | "settings.receipt_format_invalid"
  | "settings.receipt_format_year"
  | "settings.text_too_long"
  | "settings.text_invalid"
  | "settings.quiet_hours_equal"
  | "settings.escalate_before_grace";

export type ParsedSetting<T> =
  | { ok: true; value: T }
  | { ok: false; code: SettingErrorCode };

const isWhole = (v: unknown): v is number =>
  typeof v === "number" && Number.isSafeInteger(v);

/** Code prefix rule of app_next_student_codes (0012): 1 to 10 letters, digits, ".", "_" or "-", starting with a letter or digit. */
const CODE_PREFIX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,9}$/;
/** The tokens of a receipt number format (0032 §7). */
const RECEIPT_TOKEN = /\{(branch|yyyy|yy|seq(:[1-9])?)\}/g;
/** Letters and digits next to {branch}: ASCII only (see PRINTABLE_ASCII), so never looser than [[:alnum:]]. */
const ALNUM = /[A-Za-z0-9]/;
/**
 * The literal parts of a format are printable ASCII only. PostgreSQL's [[:alnum:]] under C.UTF-8
 * also counts some marks (e.g. U+0E31, U+0903) that JavaScript's \p{L}\p{N} does not, so a wider
 * set could save a format app_record_payment then refuses (22023). Stricter is safe.
 */
const PRINTABLE_ASCII = /^[\x20-\x7e]*$/;

/**
 * The structure rules of payments.receipt_number_format, as app_receipt_number() (0032 §7)
 * checks them, apart from the year token (that depends on the reset, see SETTING_RULES).
 */
export function receiptFormatValid(format: string): boolean {
  const chars = [...format];
  if (chars.length < 1 || chars.length > 40) return false;
  if (!PRINTABLE_ASCII.test(format)) return false;
  if (/[{}]/.test(format.replace(RECEIPT_TOKEN, ""))) return false;
  if ((format.match(/\{seq(:[1-9])?\}/g) ?? []).length !== 1) return false;
  const branch = format.match(/\{branch\}/g) ?? [];
  if (branch.length !== 1) return false;
  const at = format.indexOf("{branch}");
  const before = format.slice(0, at);
  const after = format.slice(at + "{branch}".length);
  // {branch} starts the format or follows a literal that is not a letter, digit or token end;
  // it ends the format or is followed by one that is not a letter, digit or token start.
  const prev = [...before].at(-1);
  const next = [...after][0];
  if (prev !== undefined && (ALNUM.test(prev) || prev === "}")) return false;
  if (next !== undefined && (ALNUM.test(next) || next === "{")) return false;
  return true;
}

export function receiptFormatHasYear(format: string): boolean {
  return /\{(yyyy|yy)\}/.test(format);
}

/**
 * Control characters refused in a policy text: C0 and C1 controls other than line feed and tab,
 * and the Unicode line and paragraph separators (they would print as line breaks the screen does
 * not show). Carriage returns are normalised away before this check.
 */
const POLICY_TEXT_FORBIDDEN = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028\u2029]/u;

/**
 * The stored form of a policy text (`policy_text` format): line endings as "\n", Unicode NFC
 * (Vietnamese marks typed either way compare equal), trailing spaces of each line removed, and
 * blank lines at the start and end removed. An all-blank text becomes "" (= the default: the
 * placeholder prints). Leading spaces of a line are kept (indentation).
 */
export function normalizePolicyText(value: string): string {
  return value
    .replace(/\r\n?/g, "\n")
    .normalize("NFC")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/u, ""))
    .join("\n")
    .replace(/^\n+/u, "")
    .replace(/\n+$/u, "");
}

function validateText(
  def: TextSetting,
  value: string,
): SettingErrorCode | null {
  if (def.format === "code_prefix")
    return CODE_PREFIX.test(value) ? null : "settings.code_prefix_invalid";
  if (def.format === "policy_text") {
    if (POLICY_TEXT_FORBIDDEN.test(value)) return "settings.text_invalid";
    if (
      [...value].length > def.maxLength ||
      value.split("\n").length > POLICY_TEXT_MAX_LINES
    )
      return "settings.text_too_long";
    return null;
  }
  return receiptFormatValid(value) ? null : "settings.receipt_format_invalid";
}

/**
 * Validates one value against its definition (issue #78 AC3). Returns the value in its stored
 * form: role lists in option order, integer lists in descending order. Cross-setting rules
 * (quiet hours, overdue days, receipt year token) are in `checkSettingRules`.
 */
export function parseSettingValue<K extends SettingKey>(
  key: K,
  value: unknown,
): ParsedSetting<SettingValue<K>> {
  const def: SettingDefinition = TENANT_SETTINGS[key];
  const done = (v: unknown) => ({
    ok: true as const,
    value: v as SettingValue<K>,
  });
  const bad = (code: SettingErrorCode) => ({ ok: false as const, code });
  switch (def.kind) {
    case "integer":
      if (value === null)
        return def.nullable ? done(null) : bad("settings.invalid_value");
      if (!isWhole(value)) return bad("settings.invalid_value");
      return value < def.min || value > def.max
        ? bad("settings.out_of_range")
        : done(value);
    case "minute_of_day":
      if (!isWhole(value)) return bad("settings.invalid_value");
      return value < 0 || value > 1439
        ? bad("settings.out_of_range")
        : done(value);
    case "vnd":
      if (!isWhole(value)) return bad("settings.invalid_value");
      return def.options.includes(value)
        ? done(value)
        : bad("settings.out_of_range");
    case "boolean":
      return typeof value === "boolean"
        ? done(value)
        : bad("settings.invalid_value");
    case "enum":
      return typeof value === "string" && def.options.includes(value)
        ? done(value)
        : bad("settings.invalid_value");
    case "role_list": {
      if (!Array.isArray(value) || !value.every((r) => typeof r === "string"))
        return bad("settings.invalid_value");
      const options: readonly string[] = def.options;
      if (
        !value.every((r) => options.includes(r)) ||
        new Set(value).size !== value.length
      )
        return bad("settings.list_invalid");
      return done(def.options.filter((r) => value.includes(r)));
    }
    case "integer_list": {
      if (!Array.isArray(value) || !value.every(isWhole))
        return bad("settings.invalid_value");
      if (
        value.length < def.minItems ||
        value.length > def.maxItems ||
        new Set(value).size !== value.length
      ) {
        return bad("settings.list_invalid");
      }
      if (value.some((n) => n < def.min || n > def.max))
        return bad("settings.out_of_range");
      return done([...value].sort((a, b) => b - a));
    }
    case "text": {
      if (typeof value !== "string") return bad("settings.invalid_value");
      const stored =
        def.format === "policy_text" ? normalizePolicyText(value) : value;
      const code = validateText(def, stored);
      return code === null ? done(stored) : bad(code);
    }
  }
}

/** A rule over several settings, checked on the values as they would be after a save. */
export type SettingRule = {
  keys: readonly SettingKey[];
  /** The field the error is shown next to (one of `keys`). */
  field: SettingKey;
  code: SettingErrorCode;
  holds: (values: SettingValues) => boolean;
};

export const SETTING_RULES: readonly SettingRule[] = [
  {
    // Issue #78 AC4. (app_message_rules reads equal values as "no quiet hours"; the screen does
    // not offer that, see ADR 0013.)
    keys: [
      "messaging.quiet_hours_start_minute",
      "messaging.quiet_hours_end_minute",
    ],
    field: "messaging.quiet_hours_end_minute",
    code: "settings.quiet_hours_equal",
    holds: (v) =>
      v["messaging.quiet_hours_start_minute"] !==
      v["messaging.quiet_hours_end_minute"],
  },
  {
    // Defaults row 4: escalation cannot come before the instalment is overdue.
    keys: ["payments.overdue_grace_days", "payments.overdue_escalate_days"],
    field: "payments.overdue_escalate_days",
    code: "settings.escalate_before_grace",
    holds: (v) =>
      v["payments.overdue_escalate_days"] >= v["payments.overdue_grace_days"],
  },
  {
    // 0032 §7: "yearly" needs {yyyy} or {yy}; "never" refuses them.
    keys: ["payments.receipt_number_format", "payments.receipt_number_reset"],
    field: "payments.receipt_number_format",
    code: "settings.receipt_format_year",
    holds: (v) =>
      receiptFormatHasYear(v["payments.receipt_number_format"]) ===
      (v["payments.receipt_number_reset"] === "yearly"),
  },
];

/** Field errors of the rules that fail for `values` (all settings, as they would be stored). */
export function checkSettingRules(
  values: SettingValues,
): Partial<Record<SettingKey, SettingErrorCode>> {
  const errors: Partial<Record<SettingKey, SettingErrorCode>> = {};
  for (const rule of SETTING_RULES) {
    if (!rule.holds(values) && !errors[rule.field])
      errors[rule.field] = rule.code;
  }
  return errors;
}

/** Deep equality of two stored values (JSON scalars and arrays only). */
export function sameSettingValue(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b))
    return (
      a.length === b.length && a.every((x, i) => sameSettingValue(x, b[i]))
    );
  return a === b;
}

/** Every setting's default, as one object. */
export function settingDefaults(): SettingValues {
  return Object.fromEntries(
    SETTING_KEYS.map((k) => [k, TENANT_SETTINGS[k].default]),
  ) as unknown as SettingValues;
}

/** Roles in STAFF_ROLES order, for UI checkboxes (re-exported so client code needs no db import). */
export const ALL_STAFF_ROLES: readonly StaffRole[] = STAFF_ROLES;

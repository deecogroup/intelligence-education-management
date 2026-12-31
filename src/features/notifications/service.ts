// In-app notifications (issue #104, Platform): every signed-in staff user reads and marks their own
// rows; the notification policies (recipient only) are the guard, this service refuses any context
// that is not a signed-in user. Rows are written only by the database's definers (no INSERT here).
import { sql } from "drizzle-orm";
import type { OwnerAlertKind, Tx } from "@/db";
import { partViewStatus } from "@/features/leave/rules";
import { fail, ok, type Result } from "@/lib/errors";
import type { PermissionContext } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings/read";
import { z } from "zod";
import { MAX_NOTIFICATION_IDS, MAX_NOTIFICATIONS_PAGE, type NotificationItem } from "./types";

const listSchema = z.object({ before: z.string().max(80).optional(), limit: z.number().int().min(1).max(MAX_NOTIFICATIONS_PAGE).optional() }).strict();
const markSchema = z.union([
  z.object({ ids: z.array(z.uuid()).max(MAX_NOTIFICATION_IDS) }).strict(),
  z.object({ all: z.literal(true) }).strict(),
]);

const signedIn = (ctx: PermissionContext) => Boolean(ctx.userId) && Boolean(ctx.tenantId);
const iso = (v: Date | string) => (v instanceof Date ? v : new Date(v)).toISOString();

type Row = {
  id: string;
  kind: NotificationItem["kind"];
  created_at: Date | string;
  read_at: Date | string | null;
  part_id: string | null;
  request_id: string | null;
  branch_id: string | null;
  teacher_id: string | null;
  teacher_name: string | null;
  starts_on: string | null;
  ends_on: string | null;
  starts_time: string | null;
  ends_time: string | null;
  request_status: "active" | "withdrawn" | null;
  branch_name: string | null;
  part_status: "pending" | "approved" | "declined" | null;
  note: string | null;
  class_id: string | null;
  class_code: string | null;
  class_name: string | null;
  class_branch_name: string | null;
  class_min_students: number | null;
  task_id: string | null;
  task_enrolment_id: string | null;
  task_student_id: string | null;
  task_student_name: string | null;
  task_course_name: string | null;
  task_branch_name: string | null;
  referral_reward_kind: "discount" | "gift" | null;
  referral_reward_value_vnd: string | null;
  referrer_name: string | null;
  has_referral: boolean;
  dr_id: string | null;
  dr_enrolment_id: string | null;
  dr_student_id: string | null;
  dr_student_name: string | null;
  dr_course_name: string | null;
  dr_branch_name: string | null;
  dr_requested: string | number | null;
  dr_decided: string | number | null;
  dr_note: string | null;
  oa_id: string | null;
  oa_kind: OwnerAlertKind | null;
  oa_branch_name: string | null;
  oa_opened_on: string | null;
  oa_cleared: boolean | null;
  sa_code: string | null;
  sa_minutes: number | null;
};

/**
 * The caller's notifications, newest first, 50 a page. ONE statement: the notification joined to
 * the leave part, its request and the teacher, all under the caller's own policies; a row whose
 * part the caller can no longer read has `leave: null`. `before` is "<created_at ISO>|<id>".
 */
export async function listMyNotifications(tx: Tx, ctx: PermissionContext, raw: { before?: string; limit?: number } = {}): Promise<Result<{ items: NotificationItem[]; nextBefore: string | null }>> {
  if (!signedIn(ctx)) return fail("auth.forbidden");
  const parsed = listSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const limit = parsed.data.limit ?? MAX_NOTIFICATIONS_PAGE;
  let cursor = sql``;
  if (parsed.data.before) {
    const [at, id] = parsed.data.before.split("|");
    if (!at || !id || Number.isNaN(Date.parse(at)) || !z.uuid().safeParse(id).success) return fail("validation.invalid");
    cursor = sql`and (n.created_at, n.id) < (${at}::timestamptz, ${id}::uuid)`;
  }
  const rows = (await tx.execute(sql`
    select n.id::text, n.kind, to_char(n.created_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as created_at, n.read_at,
           p.id::text as part_id, r.id::text as request_id, p.branch_id::text as branch_id, r.teacher_id::text as teacher_id,
           t.full_name as teacher_name, r.starts_on::text as starts_on, r.ends_on::text as ends_on,
           to_char(r.starts_time, 'HH24:MI') as starts_time, to_char(r.ends_time, 'HH24:MI') as ends_time,
           r.status as request_status, p.status as part_status, p.note, b.name as branch_name,
           c.id::text as class_id, c.code as class_code, c.name as class_name, cb.name as class_branch_name, c.min_students::int as class_min_students,
           ft.id::text as task_id, ft.enrolment_id::text as task_enrolment_id, ts.id::text as task_student_id, ts.full_name as task_student_name,
           tc.name as task_course_name, tb.name as task_branch_name,
           rf.reward_kind as referral_reward_kind, rf.reward_value_vnd::text as referral_reward_value_vnd,
           rg.full_name as referrer_name, (rf.id is not null) as has_referral,
           dr.id::text as dr_id, dr.enrolment_id::text as dr_enrolment_id, ds.id::text as dr_student_id, ds.full_name as dr_student_name,
           dc.name as dr_course_name, db.name as dr_branch_name, dr.requested_amount_vnd as dr_requested, dr.decided_amount_vnd as dr_decided, dr.decision_note as dr_note,
           oa.id::text as oa_id, oa.kind as oa_kind, ob.name as oa_branch_name, oa.opened_on::text as oa_opened_on, (oa.cleared_at is not null) as oa_cleared,
           sa.support_code as sa_code, sa.minutes as sa_minutes
      from notification n
      left join leave_request_part p on n.entity_type = 'leave_request_part' and p.id = n.entity_id
      left join leave_request r on r.id = p.leave_request_id
      left join teacher t on t.id = r.teacher_id
      left join branch b on b.id = p.branch_id
      left join class c on n.entity_type = 'class' and c.id = n.entity_id
      left join branch cb on cb.id = c.branch_id
      left join follow_up_task ft on n.entity_type = 'follow_up_task' and ft.id = n.entity_id
      left join enrolment te on te.id = ft.enrolment_id
      left join student ts on ts.id = te.student_id
      left join course tc on tc.id = te.course_id
      left join branch tb on tb.id = ft.branch_id
      left join referral rf on rf.id = ft.referral_id
      left join guardian rg on rg.id = rf.referring_guardian_id
      left join discount_request dr on n.entity_type = 'discount_request' and dr.id = n.entity_id
      left join enrolment de on de.id = dr.enrolment_id
      left join student ds on ds.id = de.student_id
      left join course dc on dc.id = de.course_id
      left join branch db on db.id = dr.branch_id
      left join owner_alert oa on n.entity_type = 'owner_alert' and oa.id = n.entity_id
      left join branch ob on ob.id = oa.branch_id
      left join support_access sa on n.entity_type = 'support_access' and sa.id = n.entity_id
     where true ${cursor}
     order by n.created_at desc, n.id desc
     limit ${limit + 1}`)) as unknown as Row[];
  const page = rows.slice(0, limit);
  // Owner alerts (#161): an accountant reads an alert only while `alerts.accountant_access` is on. The row's
  // `accountant_visible` follows the setting at the next daily run only, so the setting is checked here too:
  // switched off, the bell item shows no alert from the moment the owner saves.
  const alertsHidden =
    ctx.role === "accountant" &&
    page.some((r) => r.oa_id !== null) &&
    !(await getTenantSettings(tx, ["alerts.accountant_access"]))["alerts.accountant_access"];
  const items: NotificationItem[] = page.map((r) => ({
    id: r.id,
    kind: r.kind,
    createdAt: iso(r.created_at),
    readAt: r.read_at ? iso(r.read_at) : null,
    leave:
      r.part_id && r.request_id && r.branch_id && r.teacher_id && r.starts_on && r.ends_on
        ? {
            partId: r.part_id,
            leaveRequestId: r.request_id,
            branchId: r.branch_id,
            branchName: r.branch_name ?? "",
            teacherId: r.teacher_id,
            teacherName: r.teacher_name ?? "",
            startsOn: r.starts_on,
            endsOn: r.ends_on,
            startsTime: r.starts_time,
            endsTime: r.ends_time,
            // The shown status: a manager's "requested" row reads "approved" once decided (#105).
            partStatus: partViewStatus(r.request_status ?? "active", r.part_status ?? "pending"),
            // The manager's note, for the two decision kinds only; the policies decide whether it is readable.
            note: r.kind === "leave.approved" || r.kind === "leave.declined" ? r.note : null,
          }
        : null,
    waitingList:
      r.kind === "waiting_list.minimum_reached" && r.class_id && r.class_code
        ? { classId: r.class_id, classCode: r.class_code, className: r.class_name ?? "", branchName: r.class_branch_name ?? "", minStudents: r.class_min_students }
        : null,
    overdue:
      r.kind === "tuition.overdue_escalated" && r.task_id && r.task_enrolment_id && r.task_student_id
        ? {
            taskId: r.task_id,
            enrolmentId: r.task_enrolment_id,
            studentId: r.task_student_id,
            studentName: r.task_student_name ?? "",
            courseName: r.task_course_name ?? "",
            branchName: r.task_branch_name ?? "",
          }
        : null,
    referral:
      r.kind === "referral.rewarded" && r.task_id && r.has_referral
        ? {
            taskId: r.task_id,
            referrerName: r.referrer_name,
            studentName: r.task_student_name ?? "",
            rewardKind: r.referral_reward_kind,
            rewardValueVnd: r.referral_reward_value_vnd === null ? null : Number(r.referral_reward_value_vnd),
          }
        : null,
    discount:
      r.kind.startsWith("discount_request.") && r.dr_id && r.dr_enrolment_id && r.dr_student_id
        ? {
            requestId: r.dr_id,
            enrolmentId: r.dr_enrolment_id,
            studentId: r.dr_student_id,
            studentName: r.dr_student_name ?? "",
            courseName: r.dr_course_name ?? "",
            branchName: r.dr_branch_name ?? "",
            requestedAmountVnd: Number(r.dr_requested),
            decidedAmountVnd: r.dr_decided === null ? null : Number(r.dr_decided),
            note: r.kind === "discount_request.declined" ? r.dr_note : null,
          }
        : null,
    ownerAlert:
      r.kind === "owner_alert.opened" && r.oa_id && r.oa_kind && r.oa_opened_on && !alertsHidden
        ? { alertId: r.oa_id, kind: r.oa_kind, branchName: r.oa_branch_name, openedOn: r.oa_opened_on, cleared: r.oa_cleared === true }
        : null,
    support: r.kind.startsWith("support.") && r.sa_code ? { supportCode: r.sa_code, minutes: Number(r.sa_minutes) } : null,
  }));
  const last = page[page.length - 1];
  return ok({ items, nextBefore: rows.length > limit && last ? `${last.created_at as string}|${last.id}` : null });
}

/** How many of the caller's notifications are unread (the partial unread index). */
export async function countUnreadNotifications(tx: Tx, ctx: PermissionContext): Promise<Result<number>> {
  if (!signedIn(ctx)) return fail("auth.forbidden");
  const [row] = (await tx.execute(sql`select count(*)::int as n from notification where read_at is null`)) as unknown as { n: number }[];
  return ok(row?.n ?? 0);
}

/** Marks the given notifications (or all) read. The policy limits the update to the caller's own rows. */
export async function markNotificationsRead(tx: Tx, ctx: PermissionContext, raw: { ids: string[] } | { all: true }): Promise<Result<{ updated: number }>> {
  if (!signedIn(ctx)) return fail("auth.forbidden");
  const parsed = markSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  if ("ids" in parsed.data && parsed.data.ids.length === 0) return ok({ updated: 0 });
  const rows = (await tx.execute(
    "ids" in parsed.data
      ? sql`update notification set read_at = now() where id = any(${`{${parsed.data.ids.join(",")}}`}::uuid[]) and read_at is null returning id`
      : sql`update notification set read_at = now() where read_at is null returning id`,
  )) as unknown as unknown[];
  return ok({ updated: rows.length });
}

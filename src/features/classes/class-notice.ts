// "Tell the families" on a class save (#399 item 7; docs/specs/architecture.md section 4 "Migrated:
// session guests and class change notices"; defaults rows 414-416). One `schedule_change` row of kind
// `class_update` per save that changed the teacher, room, weekly timetable or start date, with
// `notify_families` = staff ticked the box AND a message can go out. The notice job turns the ticked
// ones into messages (app_schedule_notice_collect, 0166); nothing is sent from here, so an undo
// within the combining window sends nothing. Consent, quiet hours and approval stay the worker's.
import { sql } from "drizzle-orm";
import { scheduleChange, type ScheduleChangePatternSlot, type Tx } from "@/db";
import { scheduleMessagesEnabled } from "@/lib/messaging/schedule-messages-flag";
import type { PermissionContext } from "@/lib/permissions/map";
import { getTenantSettings } from "@/lib/settings";
import { sortSlots, type Slot } from "./pattern";
import { CLASS_NOTICE_FIELDS, type ClassNoticeBlock, type ClassNoticeField, type ClassNoticePreview } from "./session-guests-types";

/** The part of a class the log row keeps before and after. */
export type ClassNoticeState = { teacherId: string | null; roomId: string | null; startDate: string; slots: readonly Slot[] };

/** The changed fields families can be told about, in the form's order. */
export const noticeFields = (changed: readonly string[]): ClassNoticeField[] => CLASS_NOTICE_FIELDS.filter((f) => changed.includes(f));

/** Defaults row 414: ticked only when every changed part is ticked by default (a teacher change keeps it off: call first). */
export function noticeDefaultOn(changes: readonly ClassNoticeField[], on: { teacher: boolean; room: boolean; schedule: boolean }): boolean {
  if (changes.length === 0) return false;
  return changes.every((f) => (f === "teacherId" ? on.teacher : f === "roomId" ? on.room : on.schedule));
}

/** Whether a message could go out at all: the feature and the center's switch for this message type, and a lesson to name. */
async function noticeBlock(tx: Tx, hasSessions: boolean): Promise<ClassNoticeBlock | null> {
  if (!scheduleMessagesEnabled()) return "messages_off";
  const [rule] = (await tx.execute(sql`select enabled from app_message_rules('schedule_change')`)) as unknown as { enabled: boolean }[];
  if (!rule?.enabled) return "messages_off";
  return hasSessions ? null : "no_lessons";
}

/** Enrolled students of the class (regular places not left by today) and those whose family agreed to messages. */
async function noticeAudience(tx: Tx, ctx: PermissionContext, classId: string, today: string): Promise<{ studentCount: number; consentedCount: number }> {
  const [r] = (await tx.execute(sql`
    select count(*)::int as "studentCount",
           (count(*) filter (where (
             select c.decision from consent_record c
              where c.tenant_id = ${ctx.tenantId} and c.student_id = m.student_id and c.scope = 'messages'
              order by c.occurred_at desc, c.id desc limit 1) = 'granted'))::int as "consentedCount"
      from (select distinct ce.student_id from class_enrolment ce
             where ce.tenant_id = ${ctx.tenantId} and ce.class_id = ${classId}::uuid and ce.tag = 'regular'
               and (ce.left_on is null or ce.left_on >= ${today}::date)) m`)) as unknown as { studentCount: number; consentedCount: number }[];
  return r;
}

export async function classNoticePreview(
  tx: Tx,
  ctx: PermissionContext,
  c: { classId: string; changes: ClassNoticeField[]; hasSessions: boolean; today: string },
): Promise<ClassNoticePreview> {
  if (c.changes.length === 0) return { changes: [], available: false, blocked: null, defaultOn: false, studentCount: 0, consentedCount: 0 };
  const blocked = await noticeBlock(tx, c.hasSessions);
  const s = await getTenantSettings(tx, ["messaging.class_notice_teacher", "messaging.class_notice_room", "messaging.class_notice_schedule"]);
  return {
    changes: c.changes,
    available: blocked === null,
    blocked,
    defaultOn:
      blocked === null &&
      noticeDefaultOn(c.changes, { teacher: s["messaging.class_notice_teacher"], room: s["messaging.class_notice_room"], schedule: s["messaging.class_notice_schedule"] }),
    ...(await noticeAudience(tx, ctx, c.classId, c.today)),
  };
}

const patternOf = (slots: readonly Slot[]): ScheduleChangePatternSlot[] =>
  sortSlots([...slots]).map((x) => ({ weekday: x.weekday, startTime: x.startTime, endTime: x.endTime }));

/**
 * Logs a class save (after the class and its pattern are written; the database guard compares the
 * row with them). Returns what was recorded: `notified` is the tick only when a message can go out.
 */
export async function logClassUpdate(
  sp: Tx,
  ctx: PermissionContext,
  c: { id: string; branchId: string; previous: ClassNoticeState; next: ClassNoticeState; notify: boolean; hasSessions: boolean; today: string },
): Promise<{ changeId: string; notified: boolean }> {
  const notified = c.notify && (await noticeBlock(sp, c.hasSessions)) === null;
  const audience = notified ? await noticeAudience(sp, ctx, c.id, c.today) : null;
  const [row] = await sp
    .insert(scheduleChange)
    .values({
      tenantId: ctx.tenantId,
      branchId: c.branchId,
      classId: c.id,
      kind: "class_update",
      previousRoomId: c.previous.roomId,
      previousTeacherId: c.previous.teacherId,
      previousStartDate: c.previous.startDate,
      previousPattern: patternOf(c.previous.slots),
      roomId: c.next.roomId,
      teacherId: c.next.teacherId,
      startDate: c.next.startDate,
      pattern: patternOf(c.next.slots),
      notifyFamilies: notified,
      notifyStudentCount: audience?.consentedCount ?? null,
    })
    .returning({ id: scheduleChange.id });
  return { changeId: row.id, notified };
}

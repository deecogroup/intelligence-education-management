// Old and new values of an audit entry, and who may read them (issue #180 AC2). Pure: no I/O.
// Entries store their data as flat JSON (src/lib/audit/metadata.ts). A pair is `oldX` with `newX`,
// or `previousX` with `x`. Values of a restricted family (tuition, teacher pay, commission,
// promotion) are shown only to roles that read that family; the database already hides the whole
// entry from other roles, and this repeats the rule so it stays right if access is widened.
import { auditActionCategory, type AuditAction, type AuditRestrictedCategory } from "@/lib/audit/actions";
import { can, type PermissionContext } from "@/lib/permissions/map";
import type { AuditActor, AuditChange, AuditValue, AuditValueKind } from "./types";

const MONEY_KEY = /vnd$/i;
const MAX_TEXT = 200;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;
// Ids are not shown: a short uuid tells a person nothing (the record column has the entry's own).
const ID_KEY = /Ids?$/;

/** How a pair is shown: by its name (VND) or by what its values look like (an instant or a day). */
export function kindOf(field: string, before: AuditValue, after: AuditValue): AuditValueKind {
  if (MONEY_KEY.test(field)) return "money";
  const strings = [before, after].filter((v): v is string => typeof v === "string");
  if (strings.length > 0 && strings.every((v) => ISO_INSTANT.test(v))) return "instant";
  if (strings.length > 0 && strings.every((v) => ISO_DAY.test(v))) return "date";
  return "plain";
}

/**
 * Where the Vietnamese label of a status-like value lives in messages/vi.json, by entity type and
 * field. No entry = the raw code is shown.
 */
const VALUE_LABELS: Record<string, string> = {
  "app_user.role": "shell.roles",
  "attendance.status": "attendance.status",
  "lesson_report.coverage": "lessonReport.coverage",
  "pay_rate.unit": "payRates.units",
  "payroll_period.status": "payroll.status",
  "promotion.status": "promotions.states",
  "student.status": "students.status",
  "student.recipient": "students.profile.messageRecipient",
  "enrolment.status": "students.profile.enrolmentStatus",
  "class.status": "classes.status",
  "class_session.status": "timetable.status",
  "course.status": "courses.status",
  "room.status": "rooms.status",
  "teacher.status": "teachers.status",
  "refund.status": "refunds.status",
  "renewal.status": "renewals.status",
  "leave_request.status": "leave.status",
  "makeup_credit.status": "makeupCredits.status",
  "follow_up_task.status": "followUpTasks.status",
  "commission_statement.status": "commissionStatements.status",
};

/** The messages namespace for the values of `field` on `entityType`, or null. */
export function valueLabelNamespace(entityType: string, field: string): string | null {
  return VALUE_LABELS[`${entityType}.${field}`] ?? null;
}

/** Who did it, as shown. Family members in the portal are stored as `anonymous` (they are not staff). */
export function auditActorOf(r: { actor_type: "user" | "anonymous" | "system" | "platform"; actor_user_id: string | null; actor_name: string | null; action: string; entity_type: string }): AuditActor {
  if (r.actor_type === "user" && r.actor_user_id) return { type: "user", userId: r.actor_user_id, name: r.actor_name };
  if (r.actor_type === "user" || r.actor_type === "anonymous") {
    return r.action.startsWith("portal.") || r.entity_type === "portal_account" ? { type: "portal" } : { type: "anonymous" };
  }
  return { type: r.actor_type };
}

// Where the new value of a `previousX` pair is stored when it is not `x`: a phone change on a
// student or guardian writes `currentMasked`, a moved portal number writes `recipientMasked`.
const AFTER_ALIASES: Record<string, string[]> = { masked: ["currentMasked", "recipientMasked"] };

const FROM_TO_FIELDS = new Set(["status", "recipient"]);

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

function plain(v: unknown): AuditValue | undefined {
  if (v === null) return null;
  if (typeof v === "string") return v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT)}…` : v;
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (v === undefined) return undefined;
  const text = JSON.stringify(v);
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

const START_WORDS = new Set(["start", "starts", "from", "begin", "begins", "open", "opens"]);
const END_WORDS = new Set(["end", "ends", "to", "until", "close", "closes"]);

/** 0 = a start/from field, 2 = an end/to field, 1 = anything else (kept in its stored order). */
export function fieldRank(field: string): 0 | 1 | 2 {
  const words = field.replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().split(/[\s._-]+/);
  if (words.some((w) => START_WORDS.has(w))) return 0;
  if (words.some((w) => END_WORDS.has(w))) return 2;
  return 1;
}

/** Start before end, otherwise the order the data had (the sort is stable). */
export function orderChanges(changes: AuditChange[]): AuditChange[] {
  return [...changes].sort((a, b) => fieldRank(a.field) - fieldRank(b.field));
}

/**
 * The old/new pairs in an entry's data. `oldX`/`newX`, `previousX`/`x` and `xFrom`/`xTo` make one
 * pair named `x`. A phone's `previousMasked` pairs with `currentMasked` or `recipientMasked`, and a
 * pair empty on both sides is left out. A lone `oldX` or `previousX` pairs with nothing ("no new
 * value"). For `setting.changed` the pair is named by the setting key.
 */
export function extractChanges(data: Record<string, unknown> | null): AuditChange[] {
  if (!data) return [];
  const out: AuditChange[] = [];
  const used = new Set<string>();
  const settingKey = typeof data.setting === "string" ? data.setting : null;
  for (const [key, raw] of Object.entries(data)) {
    const m = /^(old|previous)([A-Z].*)$/.exec(key);
    if (!m) continue;
    const field = lowerFirst(m[2]);
    if (ID_KEY.test(field)) continue;
    const candidates = m[1] === "old" ? [`new${m[2]}`] : [field, ...(AFTER_ALIASES[field] ?? [])];
    const afterKey = candidates.find((k) => Object.hasOwn(data, k) && !used.has(k)) ?? null;
    used.add(key);
    if (afterKey) used.add(afterKey);
    const before = plain(raw) ?? null;
    const after = afterKey ? (plain(data[afterKey]) ?? null) : null;
    // `previousMasked: null, currentMasked: null` is written when the phone did not change.
    if (before === null && after === null && afterKey !== null) continue;
    out.push({ field: field === "value" && settingKey ? settingKey : field, before, after, kind: kindOf(field, before, after) });
  }
  // `xFrom` with `xTo`, for a fixed list of fields only: student.updated is the only writer of
  // such keys (statusFrom/statusTo, recipientFrom/recipientTo). Other `...From`/`...To` keys are
  // ranges, not changes (promotion validFrom/validTo, ledger.exported dueFrom/dueTo).
  for (const [key, raw] of Object.entries(data)) {
    const m = /^([a-z][A-Za-z0-9]*)From$/.exec(key);
    if (!m || used.has(key) || !FROM_TO_FIELDS.has(m[1])) continue;
    const toKey = `${m[1]}To`;
    if (!Object.hasOwn(data, toKey)) continue;
    used.add(key);
    used.add(toKey);
    const before = plain(raw) ?? null;
    const after = plain(data[toKey]) ?? null;
    if (before === null && after === null) continue;
    out.push({ field: m[1], before, after, kind: kindOf(m[1], before, after) });
  }
  // A `newX` with no old counterpart (a row created): shown with an empty "before".
  for (const [key, raw] of Object.entries(data)) {
    const m = /^new([A-Z].*)$/.exec(key);
    if (!m || used.has(key)) continue;
    const field = lowerFirst(m[1]);
    if (ID_KEY.test(field)) continue;
    const after = plain(raw) ?? null;
    out.push({ field, before: null, after, kind: kindOf(field, null, after) });
  }
  return orderChanges(out);
}

/**
 * Who reads a restricted family's values, as the permission map says it. Promotion entries are
 * the owner's alone (migration 0079); discount entries the tuition readers other than sales
 * (migration 0151); the others follow their section's read permission.
 */
export function canReadAuditFamily(ctx: PermissionContext, family: AuditRestrictedCategory, branchId: string | null): boolean {
  switch (family) {
    case "tuition":
      return can(ctx, "read", "tuition", branchId);
    case "pay":
      return can(ctx, "read", "teacher_pay", branchId);
    case "commission":
      return can(ctx, "read", "commission", branchId);
    case "promotion":
    case "support": // Migration 0194: platform support access is between the owner and the platform.
      return ctx.role === "owner";
    case "discount":
      // Migration 0151: the discount request readers of the branch, without sales (who read only
      // the requests on their own enrolments, not every entry of the branch).
      return ctx.role !== "sales" && can(ctx, "read", "tuition", branchId);
  }
}

export type MaskedChanges = { changes: AuditChange[]; masked: boolean; restricted: AuditRestrictedCategory | null };

/** The values of one entry as this caller may see them. `masked` = there were values and they are hidden. */
export function changesFor(
  ctx: PermissionContext,
  action: string,
  data: Record<string, unknown> | null,
  branchId: string | null,
): MaskedChanges {
  const restricted = auditActionCategory(action as AuditAction);
  const changes = extractChanges(data);
  if (restricted !== null && !canReadAuditFamily(ctx, restricted, branchId)) {
    return { changes: [], masked: changes.length > 0, restricted };
  }
  return { changes, masked: false, restricted };
}

// The text a quick-reply button sends (ADR 0027 §6), read without AI:
//   #iem/absence/1?student=<uuid>&from=YYYY-MM-DD&to=YYYY-MM-DD&reason=sick|family|travel|other
// UNTRUSTED input: anyone can type it. Parsing records nothing; the reader (#136) must check the child.
import { z } from "zod";
import { REASON_CHOICES, type ReasonChoice } from "@/features/portal-absence/schema";

export const QUICK_REPLY_PREFIX = "#iem/";
const ABSENCE_HEAD = "#iem/absence/1?";

export type AbsenceQuickReplyFields = { studentId?: string; fromDate?: string; toDate?: string; reason?: ReasonChoice };
export type AbsenceQuickReplyPayload = { kind: "absence"; version: 1 } & AbsenceQuickReplyFields;

export type ParsedQuickReply = { kind: "none" } | { kind: "invalid" } | { kind: "absence"; payload: AbsenceQuickReplyPayload };

const FIELDS = { student: "studentId", from: "fromDate", to: "toDate", reason: "reason" } as const;

const uuid = z.uuid();
function isDate(value: string): boolean {
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

const VALID: Record<keyof typeof FIELDS, (value: string) => boolean> = {
  student: (v) => uuid.safeParse(v).success,
  from: isDate,
  to: isDate,
  reason: (v) => (REASON_CHOICES as readonly string[]).includes(v),
};

export function buildAbsenceQuickReply(fields: AbsenceQuickReplyFields): string {
  const parts = (Object.keys(FIELDS) as (keyof typeof FIELDS)[]).flatMap((name) => {
    const value = fields[FIELDS[name]];
    return value ? [`${name}=${value}`] : [];
  });
  return `${ABSENCE_HEAD}${parts.join("&")}`;
}

export function parseQuickReply(text: string): ParsedQuickReply {
  const value = text.trim();
  if (!value.startsWith(QUICK_REPLY_PREFIX)) return { kind: "none" };
  if (!value.startsWith(ABSENCE_HEAD)) return { kind: "invalid" };
  const fields: Record<string, string> = {};
  for (const part of value.slice(ABSENCE_HEAD.length).split("&")) {
    const at = part.indexOf("=");
    const name = part.slice(0, at);
    const field = part.slice(at + 1);
    if (at < 1 || !Object.hasOwn(FIELDS, name)) return { kind: "invalid" };
    const known = name as keyof typeof FIELDS;
    if (Object.hasOwn(fields, FIELDS[known]) || !VALID[known](field)) return { kind: "invalid" };
    fields[FIELDS[known]] = field;
  }
  const { studentId, fromDate, toDate, reason } = fields as AbsenceQuickReplyFields;
  if (toDate && (!fromDate || toDate < fromDate)) return { kind: "invalid" };
  return {
    kind: "absence",
    payload: {
      kind: "absence",
      version: 1,
      ...(studentId && { studentId }),
      ...(fromDate && { fromDate }),
      ...(toDate && { toDate }),
      ...(reason && { reason }),
    },
  };
}

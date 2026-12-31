// Turns stored rows of the review queue into what staff see (issue #134). Pure. The stored payload and draft are
// read with suspicion: only well-formed fields count.
import { z } from "zod";
import { readStored } from "@/features/absence-messages/draft";
import { REASON_CHOICES } from "@/features/portal-absence/schema";
import { ABSENCE_FIELDS, type AbsenceField } from "@/lib/ai/absence/types";
import type { ReviewItem, ReviewItemRef, ReviewMessageContent } from "./types";

const day = z.iso.date().optional().catch(undefined);
const reason = z.enum(REASON_CHOICES).optional().catch(undefined);

export function readExtracted(value: unknown, studentId: string | null): ReviewItem["extracted"] {
  const d = readStored(value);
  return { studentId, fromDate: d.fromDate ?? null, toDate: d.toDate ?? d.fromDate ?? null, reason: d.reason ?? null };
}

export function missingFields(e: ReviewItem["extracted"]): AbsenceField[] {
  const known: Record<AbsenceField, boolean> = { student: !!e.studentId, dates: !!e.fromDate, reason: !!e.reason };
  return ABSENCE_FIELDS.filter((f) => !known[f]);
}

/** A pressed button's fields. Its child id is not resolved: anyone can type a button's text. */
const button = z.object({ kind: z.literal("absence"), fromDate: day, toDate: day, reason });

export function messageContent(body: string | null, payload: unknown): ReviewMessageContent {
  if (payload === null || payload === undefined) {
    return body === null ? { kind: "unsupported", caption: null } : { kind: "text", text: body };
  }
  const b = button.safeParse(payload);
  if (b.success) return { kind: "button", fromDate: b.data.fromDate ?? null, toDate: b.data.toDate ?? null, reason: b.data.reason ?? null };
  return { kind: "unsupported", caption: body };
}

/** The item a `[kind]/[id]` address names, or null when it names none. */
export function parseItemRef(kind: string, id: string): ReviewItemRef | null {
  const parsed = z.uuid().safeParse(id);
  if (!parsed.success) return null;
  const value = parsed.data.toLowerCase();
  if (kind === "conversation") return { kind, id: value };
  if (kind === "messages") return { kind, guardianId: value };
  return null;
}

export function itemHref(ref: ReviewItemRef): string {
  return `/staff/absences/review/${ref.kind}/${ref.kind === "conversation" ? ref.id : ref.guardianId}`;
}

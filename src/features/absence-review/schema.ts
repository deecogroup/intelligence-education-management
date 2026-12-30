// Input of the two actions of the review queue (issue #134). Pure.
import { z } from "zod";
import { isBlank, REASON_CHOICES, REASON_NOTE_MAX } from "@/features/portal-absence/schema";
import { optionalDate } from "@/features/students/schemas";
import { ABSENCE_REVIEW_MAX_MESSAGES } from "./types";

/** The database's limit of review_note. */
export const REVIEW_NOTE_MAX = 500;

const normalise = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ");
const note = (max: number) =>
  z
    .string()
    .optional()
    .transform((s) => normalise(s ?? ""))
    .pipe(z.string().max(max, "validation.too_long"))
    .transform((s) => (isBlank(s) ? "" : s));

const item = {
  ref: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("conversation"), id: z.uuid() }),
    z.strictObject({ kind: z.literal("messages"), guardianId: z.uuid() }),
  ]),
  version: z.number().int().positive().nullable(),
  messageIds: z.array(z.uuid()).max(ABSENCE_REVIEW_MAX_MESSAGES),
};

type Item = { ref: { kind: "conversation" | "messages" }; version: number | null; messageIds: string[] };
/** A conversation comes with its version; ordinary messages are their ids. */
const complete = (v: Item) => (v.ref.kind === "conversation" ? v.version !== null : v.messageIds.length > 0);

export const recordFromReviewSchema = z
  .strictObject({
    ...item,
    studentId: z.uuid("validation.required"),
    fromDate: optionalDate.pipe(z.string("validation.required")),
    toDate: optionalDate.optional(),
    reason: z.enum(REASON_CHOICES, "validation.required"),
    note: note(REASON_NOTE_MAX),
  })
  .refine(complete, { path: ["ref"] })
  .transform((v) => ({ ...v, toDate: v.toDate ?? v.fromDate }))
  .superRefine((v, c) => {
    // "Lý do khác" says nothing by itself (as in the portal form).
    if (v.reason === "other" && v.note === "") c.addIssue({ code: "custom", path: ["note"], message: "validation.required" });
  });

export const dismissReviewSchema = z
  .strictObject({ ...item, note: note(REVIEW_NOTE_MAX) })
  .refine(complete, { path: ["ref"] })
  .superRefine((v, c) => {
    // Required for a conversation, optional for ordinary messages (defaults row 497).
    if (v.ref.kind === "conversation" && v.note === "") c.addIssue({ code: "custom", path: ["note"], message: "validation.required" });
  });

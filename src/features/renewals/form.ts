// Renewal actions and rule editor (issue #127): input schemas. Pure (zod only), shared by the
// services, the screens and the unit tests. Field errors are codes; the client shows Vietnamese
// text from messages/vi.json. Text is trimmed, NFC, whitespace collapsed; empty means absent.
import { z } from "zod";
import { RENEWAL_LOST_REASONS } from "@/db/schema";
import { RENEWAL_CONTACT_AHEAD_MS, RENEWAL_NOTE_MAX } from "./types";

export { fieldErrors } from "@/features/students/schemas";

const clean = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim();

/** Optional one-paragraph note: empty becomes undefined, at most 1000 characters. */
const note = z
  .string()
  .transform(clean)
  .pipe(z.string().max(RENEWAL_NOTE_MAX, "validation.too_long"))
  .transform((s) => (s === "" ? undefined : s))
  .optional();

const version = z.coerce.number().int().min(1);

/** An ISO instant; the service refuses one more than 5 minutes ahead (the database says so again). */
const contactedAt = z
  .string()
  .transform((s, ctx) => {
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) {
      ctx.addIssue({ code: "custom", message: "validation.invalid" });
      return z.NEVER;
    }
    return d;
  })
  .optional();

export const recordContactSchema = z.strictObject({
  renewalId: z.uuid(),
  version,
  contactedAt,
  note,
  /** Also mark the renewal's open task done, with the note as its outcome (default off). */
  markTaskDone: z.boolean().optional(),
});
export type RecordContactInput = z.input<typeof recordContactSchema>;

/** The latest a contact may be dated (now + 5 minutes), for the service to compare against. */
export const contactLimit = (now: Date): Date => new Date(now.getTime() + RENEWAL_CONTACT_AHEAD_MS);

export const markLostSchema = z.strictObject({
  renewalId: z.uuid(),
  version,
  reason: z.enum(RENEWAL_LOST_REASONS, { error: () => "renewals.lost_reason_required" }),
  note,
});
export type MarkLostInput = z.input<typeof markLostSchema>;

export const linkRenewalSchema = z.strictObject({
  renewalId: z.uuid(),
  version,
  enrolmentId: z.uuid(),
});

export const reopenRenewalSchema = z.strictObject({ renewalId: z.uuid(), version });

export const updateRenewalSchema = z.strictObject({
  renewalId: z.uuid(),
  version,
  /** Absent = unchanged; null clears (any course renews). */
  nextCourseId: z.uuid().nullable().optional(),
  salespersonUserId: z.uuid().nullable().optional(),
});

const days = z.number().int("validation.invalid").min(1, "validation.invalid").max(365, "validation.invalid");
const left = z.number().int("validation.invalid").min(1, "validation.invalid").max(200, "validation.invalid");

export const saveRenewalRuleSchema = z.strictObject({
  courseId: z.uuid(),
  branchIds: z
    .array(z.uuid())
    .min(1)
    .refine((ids) => new Set(ids.map((i) => i.toLowerCase())).size === ids.length, "validation.invalid"),
  daysBeforeEnd: days.nullish().transform((v) => v ?? null),
  sessionsLeftThreshold: left.nullish().transform((v) => v ?? null),
  nextCourseId: z.uuid().nullish().transform((v) => v ?? null),
  /** The row versions the screen showed, by branch (absent for a branch without a rule). */
  versions: z.record(z.uuid(), z.coerce.number().int().min(1)).optional(),
});
export type SaveRenewalRuleInput = z.input<typeof saveRenewalRuleSchema>;

export const deleteRenewalRuleSchema = z.strictObject({ courseId: z.uuid(), branchId: z.uuid(), version });

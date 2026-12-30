// Student form, parents and consent (issue #33): input schemas. Pure (zod only), shared by the
// service and its unit tests. Field errors are codes (0007); the client shows Vietnamese text
// from messages/vi.json.
import { z } from "zod";
import {
  CONSENT_DECISIONS,
  CONSENT_NOTE_MAX_LENGTH,
  CONSENT_SCOPES,
  GUARDIAN_RELATIONSHIPS,
  MESSAGE_RECIPIENTS,
  STUDENT_STATUSES,
} from "@/db/schema";
import { normalizeVnPhone } from "@/lib/phone";

const clean = (s: string) => s.normalize("NFC").trim().replace(/\s+/g, " ");

/** A required name: 1 to 120 characters after tidying. */
export const personName = z
  .string()
  .transform(clean)
  .pipe(z.string().min(1, "validation.required").max(120, "validation.too_long"));

/** Optional text: empty becomes null. */
const optionalText = (max: number) =>
  z
    .string()
    .transform(clean)
    .pipe(z.string().max(max, "validation.too_long"))
    .transform((s) => (s === "" ? null : s));

/** A Vietnamese phone in any written form, stored normalised (src/lib/phone.ts). */
export const requiredPhone = z.string().transform((v, c) => {
  if (v.trim() === "") {
    c.addIssue({ code: "custom", message: "validation.required" });
    return z.NEVER;
  }
  const n = normalizeVnPhone(v);
  if (!n) {
    c.addIssue({ code: "custom", message: "students.invalid_phone" });
    return z.NEVER;
  }
  return n;
});

const optionalPhone = z.string().transform((v, c) => {
  if (v.trim() === "") return null;
  const n = normalizeVnPhone(v);
  if (!n) {
    c.addIssue({ code: "custom", message: "students.invalid_phone" });
    return z.NEVER;
  }
  return n;
});

const optionalEmail = z
  .string()
  .transform((s) => s.trim().toLowerCase())
  .pipe(z.union([z.literal(""), z.email("students.invalid_email").max(200, "validation.too_long")]))
  .transform((s) => (s === "" ? null : s));

/** A calendar date `YYYY-MM-DD` that exists, or empty (null). */
export const optionalDate = z.string().transform((v, c) => {
  const s = v.trim();
  if (s === "") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  const d = m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3])) : null;
  if (!m || !d || d.getUTCFullYear() !== +m[1] || d.getUTCMonth() !== +m[2] - 1 || d.getUTCDate() !== +m[3]) {
    c.addIssue({ code: "custom", message: "students.invalid_date" });
    return z.NEVER;
  }
  return s;
});

/** The student fields of the add and edit forms (AC1). */
export const studentFieldsSchema = z.object({
  fullName: personName,
  dateOfBirth: optionalDate,
  school: optionalText(120),
  grade: optionalText(30),
  level: optionalText(60),
  learningGoal: optionalText(500),
  leadSource: optionalText(120),
  messageRecipient: z.enum(MESSAGE_RECIPIENTS),
  phone: optionalPhone,
});

export const guardianInputSchema = z.strictObject({
  fullName: personName,
  phone: requiredPhone,
  relationship: z.enum(GUARDIAN_RELATIONSHIPS),
});

/**
 * The center's own fields (#172): raw form values by field id. Only sent while FEATURE_STUDENT_FIELDS is on; the service
 * parses them against the fields in use.
 */
const customFieldsInput = z.record(z.uuid(), z.string().max(2000)).optional();

export const createStudentSchema = z.strictObject({
  ...studentFieldsSchema.shape,
  branchId: z.uuid(),
  guardian: guardianInputSchema,
  /** Staff saw the likely-duplicate warning and chose to save anyway (defaults row 16). */
  overrideDuplicate: z.boolean().default(false),
  customFields: customFieldsInput,
});
export type CreateStudentInput = z.input<typeof createStudentSchema>;

export const updateStudentSchema = z.strictObject({
  ...studentFieldsSchema.shape,
  id: z.uuid(),
  version: z.coerce.number().int().min(1),
  /** Status change only (leaving flow with reasons is out of scope). */
  status: z.enum(STUDENT_STATUSES),
  customFields: customFieldsInput,
});
export type UpdateStudentInput = z.input<typeof updateStudentSchema>;

export const addGuardianSchema = z.strictObject({
  studentId: z.uuid(),
  ...guardianInputSchema.shape,
  primary: z.boolean().default(false),
});

export const guardianLinkSchema = z.strictObject({
  studentId: z.uuid(),
  guardianId: z.uuid(),
});

export const updateGuardianLinkSchema = z.strictObject({
  studentId: z.uuid(),
  guardianId: z.uuid(),
  relationship: z.enum(GUARDIAN_RELATIONSHIPS),
  primary: z.boolean(),
});

export const updateGuardianSchema = z.strictObject({
  studentId: z.uuid(),
  guardianId: z.uuid(),
  version: z.coerce.number().int().min(1),
  fullName: personName,
  phone: requiredPhone,
  email: optionalEmail,
});

export const recordConsentSchema = z.strictObject({
  studentId: z.uuid(),
  /** The parent who gave or withdrew consent; null only for an adult student consenting for themselves. */
  guardianId: z.uuid().nullable(),
  scopes: z.array(z.enum(CONSENT_SCOPES)).min(1, "students.consent_scope_required").max(CONSENT_SCOPES.length),
  decision: z.enum(CONSENT_DECISIONS, "validation.required"),
  /** The day it was given (`YYYY-MM-DD`), not in the future. */
  date: optionalDate.pipe(z.string("validation.required")),
  /**
   * Why staff record it for the family (#175, migration 0154): the database requires it for a
   * withdrawal and for a grant that reverses a portal withdrawal (23514
   * consent_record_staff_note_required). The service refuses a withdrawal without it.
   */
  note: z.string().trim().min(1).max(CONSENT_NOTE_MAX_LENGTH).nullable().optional(),
});

/** Field errors as codes, by the first path segment (nested guardian fields as `guardian.<field>`). */
export function fieldErrors(error: z.ZodError): Record<string, string> {
  const out: Record<string, string> = {};
  for (const issue of error.issues) {
    const key = issue.path[0] === "guardian" && issue.path[1] ? `guardian.${String(issue.path[1])}` : String(issue.path[0] ?? "form");
    if (out[key]) continue;
    out[key] = /^[a-z_]+\.[a-z_]+$/.test(issue.message) ? issue.message : "validation.invalid";
  }
  return out;
}

/** Age in whole years on `today` (both `YYYY-MM-DD`). */
export function ageOn(dateOfBirth: string, today: string): number {
  const [y, m, d] = dateOfBirth.split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
}

/**
 * Whether a student is a minor (defaults row 27: age of majority 18, as migration 0009). A
 * student without a date of birth counts as a minor, so the stricter rule applies.
 */
export function isMinor(dateOfBirth: string | null, today: string): boolean {
  return dateOfBirth === null || ageOn(dateOfBirth, today) < 18;
}

/** The instant for a consent date: now when it is today, else noon of that day in the tenant's zone. */
export function consentInstant(date: string, today: string, timeZone: string, now: Date): Date {
  if (date === today) return now;
  // Noon local is the same calendar day for every offset up to ±12 h, so the date shown is the
  // one typed. The zone's offset at that moment comes from Intl (no string parsing of dates).
  const noonUtc = new Date(`${date}T12:00:00Z`);
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    })
      .formatToParts(noonUtc)
      .map((x) => [x.type, Number(x.value)]),
  );
  const localAsUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return new Date(noonUtc.getTime() - (localAsUtc - noonUtc.getTime()));
}

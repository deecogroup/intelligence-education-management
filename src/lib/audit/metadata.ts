import { z } from "zod";
import { IMPORT_KINDS, STAFF_ROLES } from "@/db/schema";
import {
  COURSE_AUDIT_FIELDS,
  IMPORT_FILLABLE_FIELDS,
  PORTAL_SIGN_IN_FAILURE_REASONS,
  SIGN_IN_FAILURE_REASONS,
  SIGN_IN_METHODS,
  type AuditAction,
} from "./actions";

/**
 * Per-action metadata allowlist (issue #12, first layer).
 *
 * Each audit action lists the metadata keys it may carry and the shape of each value. The
 * writer keeps only listed keys whose values match; everything else is dropped. The generic
 * sanitiser (./sanitize.ts) then runs over what is left as a second layer.
 *
 * Adding an action to AUDIT_ACTIONS needs an entry here (the type below enforces it). Keep
 * values to enums, ids and counts: never names, phone numbers, emails, URLs or free text.
 */

/** A permission key of `can()`, e.g. `import.upload`. */
export const PERMISSION_KEY = /^[a-z][a-z_]{0,31}(\.[a-z][a-z_]{0,31}){1,3}$/;

/** A non-negative row count. */
const COUNT = z.number().int().nonnegative().max(1_000_000);
/** An amount in VND: a non-negative integer (money is never a float). */
const VND = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
/** A phone masked by maskPhone() (src/lib/messaging): seven `*` and the last three digits. */
export const MASKED_PHONE = /^[*]{7}[0-9]{3}$/;

type MetadataShape = Record<string, z.ZodType>;

export const AUDIT_METADATA_SCHEMAS = {
  "auth.sign_in": { method: z.enum(SIGN_IN_METHODS) },
  "auth.sign_out": {},
  "auth.sign_in_failed": { reason: z.enum(SIGN_IN_FAILURE_REASONS), method: z.enum(SIGN_IN_METHODS) },
  "permission.denied": {
    permission: z.string().regex(PERMISSION_KEY),
    role: z.enum(STAFF_ROLES).nullable(),
  },
  "seed.created": {},
  "import.uploaded": { totalRows: COUNT },
  "import.checked": {
    ready: COUNT,
    warning: COUNT,
    error: COUNT,
    duplicate: COUNT,
    /** Rows matched to a student of a branch outside the user's branches (cross-branch read). */
    crossBranchMatches: COUNT,
    /** Distinct contact numbers looked up across branches by that check (count only). */
    lookups: COUNT,
  },
  "import.error_file_downloaded": { rows: COUNT },
  "import.committed": {
    /** Students created. */
    created: COUNT,
    /** Existing students whose empty fields were filled (one import.student_filled each). */
    filled: COUNT,
    /** Rows not saved (errors, duplicates the user skipped). */
    skipped: COUNT,
    /** Guardians created (one per new normalised parent phone). Not `guardians…`: person keys must be ids. */
    familiesCreated: COUNT,
    /** Existing guardians a new student was linked to (siblings, also across branches). */
    familiesReused: COUNT,
    /** Distinct parent contact numbers looked up across branches at commit (as in import.checked). */
    lookups: COUNT,
    /** What the job imported (issue #30); absent on student imports committed before it. */
    kind: z.enum(IMPORT_KINDS),
    /** Enrolment imports: enrolments created (also in `created`). */
    enrolmentsCreated: COUNT,
    /**
     * Enrolment imports: students set to enrolled (one import.student_enrolled each). Not
     * `students…`: person keys must be ids.
     */
    enrolledCount: COUNT,
    /** Enrolment imports: enrolments saved without an agreed price (unknown, not 0). */
    pricesUnknown: COUNT,
  },
  "import.student_filled": {
    importJobId: z.uuid(),
    /** Names of the filled fields, each at most once; never their values. */
    fields: z
      .array(z.enum(IMPORT_FILLABLE_FIELDS))
      .min(1)
      .max(IMPORT_FILLABLE_FIELDS.length)
      .refine((xs) => new Set(xs).size === xs.length, "duplicate field"),
  },
  "import.student_enrolled": {
    importJobId: z.uuid(),
    /** Status before the import; `enrolled` students are not changed and not logged. */
    previousStatus: z.enum(["lead", "left"]),
  },
  "course.created": { branchCount: COUNT },
  "course.updated": {
    /** Names of the changed fields, each at most once; never their values. */
    fields: z
      .array(z.enum(COURSE_AUDIT_FIELDS))
      .min(1)
      .max(COURSE_AUDIT_FIELDS.length)
      .refine((xs) => new Set(xs).size === xs.length, "duplicate field"),
  },
  "course.fee_changed": { oldFeeVnd: VND.nullable(), newFeeVnd: VND },
  "portal.sign_in": { method: z.enum(SIGN_IN_METHODS), recipientMasked: z.string().regex(MASKED_PHONE) },
  "portal.sign_in_failed": {
    reason: z.enum(PORTAL_SIGN_IN_FAILURE_REASONS),
    method: z.enum(SIGN_IN_METHODS),
    recipientMasked: z.string().regex(MASKED_PHONE),
  },
  "portal.sign_out": {},
  "portal.phone_moved": {
    method: z.enum(SIGN_IN_METHODS),
    previousMasked: z.string().regex(MASKED_PHONE),
    recipientMasked: z.string().regex(MASKED_PHONE),
  },
  "portal.account_detached": { previousMasked: z.string().regex(MASKED_PHONE) },
} as const satisfies Record<AuditAction, MetadataShape>;

export type AuditMetadataValidation = {
  /** Listed keys with valid values. */
  data: Record<string, unknown>;
  /** Keys that were not listed for the action or whose value did not match. Never values. */
  dropped: string[];
};

/** Keeps only the keys `action` allows, with values of the allowed shape. Never throws. */
export function validateAuditMetadata(action: AuditAction, input: unknown): AuditMetadataValidation {
  const data: Record<string, unknown> = {};
  const dropped: string[] = [];
  if (input === undefined || input === null) return { data, dropped };
  if (typeof input !== "object" || Array.isArray(input)) return { data, dropped: ["<root>"] };
  const shape: MetadataShape = AUDIT_METADATA_SCHEMAS[action];
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue;
    const schema = Object.hasOwn(shape, key) ? shape[key] : undefined;
    // Do not echo an unlisted key that is not identifier-shaped: it may be personal data.
    const label = /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(key) ? key : "<invalid key>";
    if (!schema) {
      dropped.push(label);
      continue;
    }
    const parsed = schema.safeParse(value);
    if (parsed.success) data[key] = parsed.data;
    else dropped.push(label);
  }
  return { data, dropped };
}

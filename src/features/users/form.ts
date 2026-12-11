// Staff user administration (issue #77): the input rules shared by the screen and the service. Pure:
// no I/O, no "server-only". Roles and branches: an owner holds every branch and has no
// user_branch rows (architecture.md §4); every other role needs at least one branch.
import { z } from "zod";
import { STAFF_ROLES, type StaffRole } from "@/db/schema";
import { EMAIL_MAX_LENGTH } from "@/lib/auth/config";
import { normalizeEmail } from "@/lib/auth/email";
import { ERROR_CODES, type ErrorCode } from "@/lib/errors";

/** Order of the role choices on the screen. */
export const USER_ROLES = STAFF_ROLES;

/** Most branches one login may hold (also the audit metadata limit). */
export const MAX_USER_BRANCHES = 50;
/** Longest full name. */
export const MAX_USER_NAME = 120;

/** Whether a role holds every branch of the center (no branch picker). */
export const roleHoldsAllBranches = (role: StaffRole): boolean => role === "owner";

const fullName = z
  .string("validation.required")
  .transform((s) => s.normalize("NFC").trim().replace(/\s+/g, " "))
  .pipe(z.string().min(1, "validation.required").max(MAX_USER_NAME, "validation.too_long"));

const email = z
  .string("validation.required")
  .transform(normalizeEmail)
  .pipe(z.string().min(1, "validation.required").max(EMAIL_MAX_LENGTH, "validation.too_long"))
  .pipe(z.email("users.invalid_email"));

const role = z.enum(STAFF_ROLES, "validation.invalid");

const branchIds = z
  .array(z.uuid("validation.invalid"), "validation.invalid")
  .max(MAX_USER_BRANCHES, "validation.invalid")
  .transform((ids) => [...new Set(ids.map((id) => id.toLowerCase()))]);

export const createUserSchema = z.strictObject({ fullName, email, role, branchIds });
export type CreateUserInput = z.input<typeof createUserSchema>;

export const updateUserSchema = z.strictObject({ id: z.uuid(), version: z.coerce.number().int().min(1), fullName, email, role, branchIds });
export type UpdateUserInput = z.input<typeof updateUserSchema>;

/** Deactivate, reactivate and resend: the login and the version the screen showed. */
export const userRefSchema = z.strictObject({ id: z.uuid(), version: z.coerce.number().int().min(1) });

/** The first message of each failed field, as a code (`fields` of a validation.invalid answer). */
export function userFieldErrors(error: z.ZodError): Record<string, ErrorCode> {
  const out: Record<string, ErrorCode> = {};
  for (const i of error.issues) {
    const key = String(i.path[0] ?? "form");
    if (!out[key]) out[key] = (ERROR_CODES as readonly string[]).includes(i.message) ? (i.message as ErrorCode) : "validation.invalid";
  }
  return out;
}

/**
 * The branches a linked teacher profile shares with the login as the dialog opened that the selection
 * now drops (#370), in profile order: profile ∩ login-at-open − selected.
 */
export function branchesStillOnProfile(selected: readonly string[], profileBranchIds: readonly string[], loginBranchIds: readonly string[]): string[] {
  return profileBranchIds.filter((id) => loginBranchIds.includes(id) && !selected.includes(id));
}

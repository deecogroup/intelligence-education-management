// Teacher profiles (issue #36). Rules (spec 04, roles.md, migration 0015):
// - One profile per teacher per center, tenant-level: a home branch and the branches taught at
//   (always including the home branch), levels (free-text tags, compared with course.level),
//   employment type, an optional display name for parents, and optionally the teacher's staff
//   login (an active user with role `teacher`, linked to one profile only).
// - The owner, HR and branch managers see the teachers who teach at one of their branches
//   (owner: all). Anyone else with the role but none of the teacher's branches gets
//   `not_found`: teachers are tenant-level rows, so this is app code (0007 step 4).
// - Only the owner, HR or a manager of the HOME branch edit a profile (teacher_manage_update).
//   They add or remove only branches they hold themselves (teacher_branch policies, 0015):
//   other branches of the teacher are kept as they are. Changing the home branch needs rights
//   on the old and the new one.
// - A deactivated teacher cannot be given a new class (class_guard, 0015); existing classes
//   keep them. listTeacherChoices() offers active teachers only.
// - A branch is not removed while the teacher still has a planned or open class there, or a
//   future session (as teacher or substitute): `teachers.branch_in_use`.
// - Linked login and branches (architecture.md §4, until user administration syncs them): when
//   a branch is added to a linked teacher, or a login is linked, the login gets the matching
//   `user_branch` rows in the same transaction, so the teacher sees their sessions there; when
//   a branch is removed, the login's row for that branch is removed too (even when the owner had
//   granted it separately: defaults row 85, open). Unlinking a login, or linking another one,
//   leaves the old login's branches alone (user administration).
// - Who may link (review of #36): linking gives a login branch access, and user_branch has no
//   write guard beyond tenant isolation. So a change of the linked login (link, relink or
//   unlink) needs rights on EVERY branch of the teacher (the owner always has them); otherwise
//   `teachers.link_needs_all_branches` on the field. The login is granted only branches the
//   editor manages. Only logins that already work at one of the editor's branches are offered
//   or accepted (owner: every teacher login of the center).
// - No pay data here (AC7): pay rates are `pay_rate`, week 4.
import { canOpenPayRates } from "@/features/pay-rates/access";
import { normalizeVnPhone } from "@/lib/phone";
import { and, asc, eq, exists, gt, inArray, isNotNull, notInArray, or, sql } from "drizzle-orm";
import { z } from "zod";
import { appUser, branch, classSession, EMPLOYMENT_TYPES, schoolClass, teacher, teacherBranch, teacherContact, userBranch, type EmploymentType, type Tx } from "@/db";
import type { AuditRequest } from "@/lib/audit";
import { writeAudit } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { allowedBranchIdsFor, authorize, can, ForbiddenError, permissionScope, type PermissionContext } from "@/lib/permissions/map";

/** Most branches one teacher may teach at (also the audit metadata limit). */
export const MAX_TEACHER_BRANCHES = 20;
/** Most level tags per teacher. */
export const MAX_TEACHER_LEVELS = 20;

export type LinkedUser = { id: string; email: string; fullName: string };

export type TeacherView = {
  id: string;
  fullName: string;
  /** Shown to parents and students in the portal; null = the full name. */
  displayName: string | null;
  homeBranchId: string;
  /** The teacher's branches (home included) that this user may see. */
  branchIds: string[];
  /** How many other branches the teacher has (counted, not named, for this user). */
  otherBranchCount: number;
  levels: string[];
  employmentType: EmploymentType | null;
  isActive: boolean;
  version: number;
  linkedUser: LinkedUser | null;
  /** Whether this user may edit the profile (owner, or HR / branch manager of the home branch). */
  canEdit: boolean;
  /** Whether this user reads the teacher's pay at one of the teacher's branches (the pay-rates button; issue #306). */
  canViewPayRates: boolean;
  /**
   * The teacher's own phone and email (#177, teacher_contact): only for the owner, HR and branch managers of one of the
   * teacher's branches (row-level security); null for every other reader. Never in logs, errors or audit metadata.
   */
  contact: { phone: string | null; email: string | null } | null;
};

const text = (max: number) =>
  z
    .string()
    .transform((s) => s.normalize("NFC").trim().replace(/\s+/g, " "))
    .pipe(z.string().max(max));
const fullName = text(120).pipe(z.string().min(1));
const displayName = text(60)
  .transform((s) => (s === "" ? null : s))
  .nullish()
  .transform((v) => v ?? null);
const levels = z
  .array(text(60))
  .max(MAX_TEACHER_LEVELS * 2)
  .transform((xs) => {
    // Empty tags dropped; duplicates (ignoring case) kept once, first spelling wins.
    const seen = new Set<string>();
    return xs.filter((x) => x !== "" && !seen.has(x.toLowerCase()) && seen.add(x.toLowerCase()));
  })
  .pipe(z.array(z.string()).max(MAX_TEACHER_LEVELS));
// Contact (#177): absent = leave as it is; empty or null = clear; otherwise a Vietnamese phone (normalised) or an email (lower case).
const contactPhone = z
  .string()
  .transform((v) => v.trim())
  .pipe(z.union([z.literal(""), z.string().refine((v) => normalizeVnPhone(v) !== null)]))
  .transform((v) => (v === "" ? null : normalizeVnPhone(v)))
  .nullish();
const contactEmail = z
  .string()
  .transform((v) => v.trim().toLowerCase())
  .pipe(z.union([z.literal(""), z.string().min(3).max(254).regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/)]))
  .transform((v) => (v === "" ? null : v))
  .nullish();
const appUserId = z
  .union([z.uuid(), z.literal("")])
  .nullish()
  .transform((v) => (v ? v.toLowerCase() : null));

export const teacherInputSchema = z.strictObject({
  fullName,
  displayName,
  homeBranchId: z.uuid(),
  /** Branches taught at; the home branch is added when missing. */
  branchIds: z.array(z.uuid()).max(MAX_TEACHER_BRANCHES),
  levels,
  employmentType: z.enum(EMPLOYMENT_TYPES),
  appUserId,
  phone: contactPhone,
  email: contactEmail,
});
export type TeacherInput = z.input<typeof teacherInputSchema>;

export const teacherUpdateSchema = teacherInputSchema.extend({
  id: z.uuid(),
  version: z.coerce.number().int().min(1),
  isActive: z.boolean(),
});
export type TeacherUpdateInput = z.input<typeof teacherUpdateSchema>;

const fieldErrors = (error: z.ZodError) =>
  Object.fromEntries(error.issues.map((i) => [String(i.path[0] ?? "form"), "validation.invalid" as const]));

const entity = (id?: string) => ({ entity: { type: "teacher" as const, id } });

const pgError = (e: unknown) => {
  const err = e as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
  return err.cause ?? err;
};
const isUserTaken = (e: unknown) => {
  const c = pgError(e);
  return c.code === "23505" && c.constraint_name === "teacher_tenant_app_user_key";
};

/** All branches of the teacher (home and taught at). */
const allBranchesOf = (t: { homeBranchId: string; branchIds: readonly string[] }) => [...new Set([t.homeBranchId, ...t.branchIds])];

/** Whether the user sees the teacher: owner, or one of the teacher's branches is theirs. */
function maySee(ctx: PermissionContext, branchIds: readonly string[]): boolean {
  return branchIds.some((b) => can(ctx, "read", "teachers", b));
}

/** Owner, HR or branch manager of the home branch (teacher_manage_update). */
function mayEdit(ctx: PermissionContext, homeBranchId: string): boolean {
  return can(ctx, "write", "teachers", homeBranchId);
}

async function branchesOf(tx: Tx, tenantId: string, teacherIds?: string[]): Promise<Map<string, string[]>> {
  const rows = await tx
    .select({ teacherId: teacherBranch.teacherId, branchId: teacherBranch.branchId })
    .from(teacherBranch)
    .where(and(eq(teacherBranch.tenantId, tenantId), teacherIds ? inArray(teacherBranch.teacherId, teacherIds) : undefined));
  const out = new Map<string, string[]>();
  for (const r of rows) out.set(r.teacherId, [...(out.get(r.teacherId) ?? []), r.branchId]);
  return out;
}

/**
 * Teachers who teach at (or have their home in) one of `branchIds` (the switcher's scope, a
 * subset of the user's branches), by name. Teachers of other branches are not returned.
 */
export async function listTeachers(tx: Tx, ctx: PermissionContext, branchIds: readonly string[]): Promise<TeacherView[]> {
  authorize(ctx, "read", "teachers", null, entity());
  const scope = [...new Set(branchIds.filter((b) => can(ctx, "read", "teachers", b)))];
  if (scope.length === 0) return [];
  const inScope = tx
    .select({ one: sql`1` })
    .from(teacherBranch)
    .where(and(eq(teacherBranch.tenantId, teacher.tenantId), eq(teacherBranch.teacherId, teacher.id), inArray(teacherBranch.branchId, scope)));
  const rows = await tx
    .select({
      t: teacher,
      user: { id: appUser.id, email: appUser.email, fullName: appUser.fullName },
    })
    .from(teacher)
    .leftJoin(appUser, and(eq(appUser.tenantId, teacher.tenantId), eq(appUser.id, teacher.appUserId)))
    .where(and(eq(teacher.tenantId, ctx.tenantId), or(inArray(teacher.homeBranchId, scope), exists(inScope))))
    .orderBy(asc(sql`lower(${teacher.fullName})`), asc(teacher.id));
  if (rows.length === 0) return [];
  const links = await branchesOf(
    tx,
    ctx.tenantId,
    rows.map((r) => r.t.id),
  );
  // Row-level security returns contact rows only to the owner, HR and managers of one of the teacher's branches.
  const contacts = new Map(
    (
      await tx
        .select({ teacherId: teacherContact.teacherId, phone: teacherContact.phone, email: teacherContact.email })
        .from(teacherContact)
        .where(and(eq(teacherContact.tenantId, ctx.tenantId), inArray(teacherContact.teacherId, rows.map((r) => r.t.id))))
    ).map((c) => [c.teacherId, { phone: c.phone, email: c.email }]),
  );
  return rows.map(({ t, user }) => ({ ...toView(ctx, t, links.get(t.id) ?? [], user), contact: mayReadContact(ctx, [t.homeBranchId, ...(links.get(t.id) ?? [])]) ? (contacts.get(t.id) ?? { phone: null, email: null }) : null }));
}

/** Owner, HR and branch managers of one of the teacher's branches (the teacher_contact read policy). */
function mayReadContact(ctx: PermissionContext, branchIds: readonly string[]): boolean {
  return branchIds.some((b) => can(ctx, "write", "teachers", b));
}

function toView(ctx: PermissionContext, t: typeof teacher.$inferSelect, branchIds: string[], user: LinkedUser | null): TeacherView {
  const all = allBranchesOf({ homeBranchId: t.homeBranchId, branchIds });
  const visible = all.filter((b) => can(ctx, "read", "teachers", b));
  return {
    id: t.id,
    fullName: t.fullName,
    displayName: t.displayName,
    homeBranchId: t.homeBranchId,
    branchIds: visible,
    otherBranchCount: all.length - visible.length,
    levels: t.levels,
    employmentType: t.employmentType,
    isActive: t.isActive,
    version: t.version,
    linkedUser: user?.id ? user : null,
    canEdit: mayEdit(ctx, t.homeBranchId),
    // Decided on all of the teacher's branches, also those the `teachers` permission hides from this user.
    canViewPayRates: canOpenPayRates(ctx, all),
    contact: null,
  };
}

/**
 * Logins this user may link: the owner any (scope `all`); HR and branch managers only logins
 * with a `user_branch` row at one of the branches where they manage teachers. Undefined = no
 * limit.
 */
function loginScope(tx: Tx, ctx: PermissionContext) {
  if (permissionScope(ctx, "write", "teachers") === "all") return undefined;
  const manageable = allowedBranchIdsFor(ctx, "write", "teachers");
  if (manageable.length === 0) return sql`false`;
  return exists(
    tx
      .select({ one: sql`1` })
      .from(userBranch)
      .where(and(eq(userBranch.tenantId, appUser.tenantId), eq(userBranch.userId, appUser.id), inArray(userBranch.branchId, manageable))),
  );
}

/**
 * Logins linked to a teacher profile, with the profile's branches (issue #370). One query; no pay
 * data. Key: the login's id (`app_user.id`). Used by the staff user screen, which never reads the
 * teacher tables itself.
 */
export async function linkedTeacherProfiles(tx: Tx, tenantId: string): Promise<Map<string, { teacherId: string; branchIds: string[] }>> {
  const rows = await tx
    .select({ userId: teacher.appUserId, teacherId: teacher.id, branchId: teacherBranch.branchId })
    .from(teacher)
    .leftJoin(teacherBranch, and(eq(teacherBranch.tenantId, teacher.tenantId), eq(teacherBranch.teacherId, teacher.id)))
    .where(and(eq(teacher.tenantId, tenantId), isNotNull(teacher.appUserId)));
  const out = new Map<string, { teacherId: string; branchIds: string[] }>();
  for (const r of rows) {
    const entry = out.get(r.userId!) ?? { teacherId: r.teacherId, branchIds: [] };
    if (r.branchId && !entry.branchIds.includes(r.branchId)) entry.branchIds.push(r.branchId);
    out.set(r.userId!, entry);
  }
  return out;
}

/**
 * Staff logins that may be linked to a profile: active users with role `teacher` who are not
 * linked to a profile yet (plus `keepId`, the login of the profile being edited), and who work
 * at one of the user's manageable branches (owner: all). Names and emails only.
 */
export async function listLinkableUsers(tx: Tx, ctx: PermissionContext, keepId?: string | null): Promise<LinkedUser[]> {
  authorize(ctx, "write", "teachers", null, entity());
  const linked = tx
    .select({ id: teacher.appUserId })
    .from(teacher)
    .where(and(eq(teacher.tenantId, ctx.tenantId), isNotNull(teacher.appUserId)));
  const open = and(notInArray(appUser.id, linked), loginScope(tx, ctx));
  return tx
    .select({ id: appUser.id, email: appUser.email, fullName: appUser.fullName })
    .from(appUser)
    .where(and(eq(appUser.tenantId, ctx.tenantId), eq(appUser.role, "teacher"), eq(appUser.status, "active"), keepId ? or(open, eq(appUser.id, keepId)) : open))
    .orderBy(asc(appUser.fullName), asc(appUser.email));
}

/**
 * Active teachers who teach at `branchId`, for choosing a class's teacher (#37). Deactivated
 * teachers are never offered (AC4; class_guard refuses them too). Needs class planning rights
 * at the branch.
 */
export async function listTeacherChoices(tx: Tx, ctx: PermissionContext, branchId: string): Promise<{ id: string; fullName: string; levels: string[] }[]> {
  authorize(ctx, "write", "classes", branchId, entity());
  return tx
    .select({ id: teacher.id, fullName: teacher.fullName, levels: teacher.levels })
    .from(teacher)
    .innerJoin(teacherBranch, and(eq(teacherBranch.tenantId, teacher.tenantId), eq(teacherBranch.teacherId, teacher.id)))
    .where(and(eq(teacher.tenantId, ctx.tenantId), eq(teacher.isActive, true), eq(teacherBranch.branchId, branchId)))
    .orderBy(asc(sql`lower(${teacher.fullName})`), asc(teacher.id));
}

/** Every branch of the center with its status (all staff may read branches). */
async function branchStatuses(tx: Tx, tenantId: string): Promise<Map<string, string>> {
  const rows = await tx.select({ id: branch.id, status: branch.status }).from(branch).where(eq(branch.tenantId, tenantId));
  return new Map(rows.map((r) => [r.id, r.status]));
}

/**
 * The login may be linked: an active user with role teacher of this center, at one of the
 * user's manageable branches (as listLinkableUsers offers), not linked elsewhere.
 */
async function checkLinkable(tx: Tx, ctx: PermissionContext, userId: string, teacherId?: string): Promise<Result<null>> {
  const [u] = await tx
    .select({ role: appUser.role, status: appUser.status })
    .from(appUser)
    .where(and(eq(appUser.tenantId, ctx.tenantId), eq(appUser.id, userId), loginScope(tx, ctx)));
  if (!u || u.role !== "teacher" || u.status !== "active") return fail("validation.invalid", { fields: { appUserId: "validation.invalid" } });
  const [other] = await tx
    .select({ id: teacher.id })
    .from(teacher)
    .where(and(eq(teacher.tenantId, ctx.tenantId), eq(teacher.appUserId, userId)));
  if (other && other.id !== teacherId) return fail("teachers.user_taken", { fields: { appUserId: "teachers.user_taken" } });
  return ok(null);
}

/**
 * Gives the linked login the user_branch rows of `branchIds` (kept in step with teacher_branch).
 * Returns the branches it did not have yet (for the audit entry).
 */
async function addLoginBranches(tx: Tx, tenantId: string, userId: string, branchIds: string[]): Promise<string[]> {
  if (branchIds.length === 0) return [];
  const rows = await tx
    .insert(userBranch)
    .values(branchIds.map((b) => ({ tenantId, userId, branchId: b })))
    .onConflictDoNothing()
    .returning({ branchId: userBranch.branchId });
  return rows.map((r) => r.branchId);
}

/** A change of the linked login needs rights on every branch of the teacher (see the header). */
const linkNeedsAllBranches = () => fail("teachers.link_needs_all_branches", { fields: { appUserId: "teachers.link_needs_all_branches" } });

export type TeacherDeps = { tx: Tx; request?: AuditRequest };

/** Adds a teacher profile with its branches (owner, or HR / branch manager of every branch named). */
export async function createTeacher(
  deps: TeacherDeps,
  ctx: PermissionContext,
  raw: unknown,
  /**
   * Internal, never from a client: the teachers import that creates this row (#177, teacher.import_job_id; INSERT
   * only, labelled by the job's own commit), with the contact it read (normalised phone and email). An imported
   * teacher may have no employment type (an unknown word in the file is stored as empty).
   */
  internal: { importJobId?: string; contact?: { phone: string | null; email: string | null } } = {},
): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "teachers", null, entity());
  const parsed = (internal.importJobId ? teacherInputSchema.extend({ employmentType: z.enum(EMPLOYMENT_TYPES).nullable() }) : teacherInputSchema).safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  const branchIds = allBranchesOf(input);
  if (branchIds.length > MAX_TEACHER_BRANCHES) return fail("validation.invalid", { fields: { branchIds: "validation.invalid" } });
  for (const b of branchIds) authorize(ctx, "write", "teachers", b, entity());
  const { tx } = deps;
  const statuses = await branchStatuses(tx, ctx.tenantId);
  if (!branchIds.every((b) => statuses.get(b) === "active")) {
    return fail("validation.invalid", { fields: { [statuses.get(input.homeBranchId) === "active" ? "branchIds" : "homeBranchId"]: "validation.invalid" } });
  }
  if (input.appUserId) {
    const linkable = await checkLinkable(tx, ctx, input.appUserId);
    if (!linkable.ok) return linkable;
  }

  let id: string;
  let loginBranchesAdded: string[] = [];
  try {
    // A savepoint, so a login linked meanwhile answers a field error instead of failing the request.
    id = await tx.transaction(async (sp) => {
      const [row] = await sp
        .insert(teacher)
        .values({
          tenantId: ctx.tenantId,
          fullName: input.fullName,
          displayName: input.displayName,
          appUserId: input.appUserId,
          homeBranchId: input.homeBranchId,
          levels: input.levels,
          employmentType: input.employmentType,
          ...(internal.importJobId ? { importJobId: internal.importJobId } : {}),
        })
        .returning({ id: teacher.id });
      await sp.insert(teacherBranch).values(branchIds.map((b) => ({ tenantId: ctx.tenantId, teacherId: row.id, branchId: b })));
      const contact = internal.contact ?? { phone: input.phone ?? null, email: input.email ?? null };
      if (contact.phone || contact.email) {
        await sp.insert(teacherContact).values({ tenantId: ctx.tenantId, teacherId: row.id, phone: contact.phone, email: contact.email });
      }
      // Every branch was authorised above, so the login gets only branches the editor manages.
      if (input.appUserId) loginBranchesAdded = await addLoginBranches(sp, ctx.tenantId, input.appUserId, branchIds);
      return row.id;
    });
  } catch (e) {
    if (isUserTaken(e)) return fail("teachers.user_taken", { fields: { appUserId: "teachers.user_taken" } });
    throw e;
  }
  await writeAudit(tx, {
    action: "teacher.created",
    entityType: "teacher",
    entityId: id,
    branchId: input.homeBranchId,
    metadata: {
      homeBranchId: input.homeBranchId,
      branchIds,
      employmentType: input.employmentType,
      appUserId: input.appUserId,
      loginBranchesAdded,
      loginBranchesRemoved: [],
    },
    request: deps.request,
  });
  return ok({ id });
}

/** Branches among `branchIds` where the teacher still has a planned or open class, or a future session. */
async function branchesInUse(tx: Tx, tenantId: string, teacherId: string, branchIds: string[]): Promise<string[]> {
  if (branchIds.length === 0) return [];
  const [classes, sessions] = await Promise.all([
    tx
      .selectDistinct({ branchId: schoolClass.branchId })
      .from(schoolClass)
      .where(
        and(
          eq(schoolClass.tenantId, tenantId),
          eq(schoolClass.teacherId, teacherId),
          inArray(schoolClass.branchId, branchIds),
          inArray(schoolClass.status, ["planned", "open"]),
        ),
      ),
    tx
      .selectDistinct({ branchId: classSession.branchId })
      .from(classSession)
      .where(
        and(
          eq(classSession.tenantId, tenantId),
          or(eq(classSession.teacherId, teacherId), eq(classSession.substituteTeacherId, teacherId)),
          inArray(classSession.branchId, branchIds),
          inArray(classSession.status, ["scheduled", "moved"]),
          gt(classSession.startsAt, sql`now()`),
        ),
      ),
  ]);
  return [...new Set([...classes, ...sessions].map((r) => r.branchId))];
}

/**
 * Edits a profile (optimistic: `version` must match). Only the owner, HR or a manager of the
 * home branch edit; branches the editor does not hold are kept as they are, whatever the
 * input says, and naming a new one is refused (403).
 */
export async function updateTeacher(deps: TeacherDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "teachers", null, entity());
  const parsed = teacherUpdateSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  const { tx } = deps;

  const [current] = await tx
    .select()
    .from(teacher)
    .where(and(eq(teacher.tenantId, ctx.tenantId), eq(teacher.id, input.id)));
  if (!current) return fail("not_found");
  const currentBranches = allBranchesOf({ homeBranchId: current.homeBranchId, branchIds: (await branchesOf(tx, ctx.tenantId, [current.id])).get(current.id) ?? [] });
  // AC6: a teacher with none of the user's branches does not exist for them.
  if (!maySee(ctx, currentBranches)) return fail("not_found");
  // AC3: the owner, HR or a manager of the home branch; other managers of the teacher's branches only read.
  authorize(ctx, "write", "teachers", current.homeBranchId, entity(current.id));

  const manageable = (b: string) => can(ctx, "write", "teachers", b);
  // Branches outside the editor's own are kept as they are; the home branch is always taught at.
  const kept = currentBranches.filter((b) => !manageable(b));
  const branchIds = [...new Set([input.homeBranchId, ...input.branchIds.filter(manageable), ...kept])];
  const added = branchIds.filter((b) => !currentBranches.includes(b));
  const removed = currentBranches.filter((b) => !branchIds.includes(b));
  // A new home branch or a new branch must be the editor's (the database checks it too).
  for (const b of [input.homeBranchId, ...added, ...input.branchIds.filter((b) => !manageable(b) && !currentBranches.includes(b))]) {
    authorize(ctx, "write", "teachers", b, entity(current.id));
  }
  if (branchIds.length > MAX_TEACHER_BRANCHES) return fail("validation.invalid", { fields: { branchIds: "validation.invalid" } });
  if (current.version !== input.version) return fail("conflict.stale");
  const statuses = await branchStatuses(tx, ctx.tenantId);
  if (!added.every((b) => statuses.get(b) === "active")) {
    return fail("validation.invalid", { fields: { [added.includes(input.homeBranchId) ? "homeBranchId" : "branchIds"]: "validation.invalid" } });
  }
  const linkChanged = input.appUserId !== current.appUserId;
  // B1: linking grants branch access, so only someone who manages all the teacher's branches.
  if (linkChanged && kept.length > 0) return linkNeedsAllBranches();
  if (input.appUserId && linkChanged) {
    const linkable = await checkLinkable(tx, ctx, input.appUserId, current.id);
    if (!linkable.ok) return linkable;
  }
  if ((await branchesInUse(tx, ctx.tenantId, current.id, removed)).length > 0) {
    return fail("teachers.branch_in_use", { fields: { branchIds: "teachers.branch_in_use" } });
  }

  const next = {
    fullName: input.fullName,
    displayName: input.displayName,
    homeBranchId: input.homeBranchId,
    levels: input.levels,
    employmentType: input.employmentType,
    isActive: input.isActive,
    appUserId: input.appUserId,
  };
  type Field = "fullName" | "displayName" | "homeBranchId" | "branchIds" | "levels" | "employmentType" | "isActive" | "appUserId" | "phone" | "email";
  const changed: Field[] = [];
  for (const k of ["fullName", "displayName", "homeBranchId", "employmentType", "isActive", "appUserId"] as const) {
    if (next[k] !== current[k]) changed.push(k);
  }
  if (next.levels.join("\u0000") !== current.levels.join("\u0000")) changed.push("levels");
  // Contact (#177): only what the input names; compared with what is stored (the editor may read it: same writers as the profile).
  const [storedContact] = await tx
    .select({ phone: teacherContact.phone, email: teacherContact.email })
    .from(teacherContact)
    .where(and(eq(teacherContact.tenantId, ctx.tenantId), eq(teacherContact.teacherId, current.id)));
  const nextContact = {
    phone: input.phone === undefined ? (storedContact?.phone ?? null) : input.phone,
    email: input.email === undefined ? (storedContact?.email ?? null) : input.email,
  };
  if (nextContact.phone !== (storedContact?.phone ?? null)) changed.push("phone");
  if (nextContact.email !== (storedContact?.email ?? null)) changed.push("email");
  if (added.length || removed.length) changed.push("branchIds");

  let loginBranchesAdded: string[] = [];
  let loginBranchesRemoved: string[] = [];
  try {
    await tx.transaction(async (sp) => {
      // Links first: the new home branch must be taught at, and the old home's link may go.
      if (added.length) {
        await sp.insert(teacherBranch).values(added.map((b) => ({ tenantId: ctx.tenantId, teacherId: current.id, branchId: b })));
      }
      // Always bumps the version, so two edits of one profile cannot both pass.
      const updated = await sp
        .update(teacher)
        .set({ ...next, version: sql`${teacher.version} + 1` })
        .where(and(eq(teacher.tenantId, ctx.tenantId), eq(teacher.id, current.id), eq(teacher.version, input.version)))
        .returning({ id: teacher.id });
      // 0 rows: someone else saved first (RLS also answers a refused UPDATE with 0 rows).
      if (updated.length !== 1) throw new Refused();
      if (changed.includes("phone") || changed.includes("email")) {
        // The app role may not delete a contact row (0173): clearing both values keeps an empty row.
        await sp
          .insert(teacherContact)
          .values({ tenantId: ctx.tenantId, teacherId: current.id, phone: nextContact.phone, email: nextContact.email })
          .onConflictDoUpdate({ target: [teacherContact.tenantId, teacherContact.teacherId], set: { phone: nextContact.phone, email: nextContact.email } });
      }
      if (removed.length) {
        const gone = await sp
          .delete(teacherBranch)
          .where(and(eq(teacherBranch.tenantId, ctx.tenantId), eq(teacherBranch.teacherId, current.id), inArray(teacherBranch.branchId, removed)))
          .returning({ b: teacherBranch.branchId });
        if (gone.length !== removed.length) throw new Refused();
      }
      // The linked login follows the teacher's branches (see the header).
      // Only branches the editor manages are granted (a link change needs all of them, above).
      if (next.appUserId) {
        const loginGets = (linkChanged ? branchIds : added).filter(manageable);
        loginBranchesAdded = await addLoginBranches(sp, ctx.tenantId, next.appUserId, loginGets);
        if (removed.length) {
          const gone = await sp
            .delete(userBranch)
            .where(and(eq(userBranch.tenantId, ctx.tenantId), eq(userBranch.userId, next.appUserId), inArray(userBranch.branchId, removed)))
            .returning({ branchId: userBranch.branchId });
          loginBranchesRemoved = gone.map((r) => r.branchId);
        }
      }
    });
  } catch (e) {
    if (e instanceof Refused) {
      const [now] = await tx.select({ version: teacher.version }).from(teacher).where(and(eq(teacher.tenantId, ctx.tenantId), eq(teacher.id, current.id)));
      if (now && now.version !== input.version) return fail("conflict.stale");
      // Unchanged version: the database refused although the map allowed it.
      throw new ForbiddenError({ ctx, action: "write", resource: "teachers", reason: "branch", entity: { type: "teacher", id: current.id } });
    }
    if (isUserTaken(e)) return fail("teachers.user_taken", { fields: { appUserId: "teachers.user_taken" } });
    throw e;
  }
  if (changed.length) {
    await writeAudit(tx, {
      action: "teacher.updated",
      entityType: "teacher",
      entityId: current.id,
      branchId: next.homeBranchId,
      metadata: {
        fields: changed,
        homeBranchId: next.homeBranchId,
        branchIds,
        isActive: next.isActive,
        appUserId: next.appUserId,
        loginBranchesAdded,
        loginBranchesRemoved,
      },
      request: deps.request,
    });
  }
  return ok({ id: current.id });
}

/**
 * Adds one branch to a teacher's branches (issue #106: a substitute from another branch is given
 * the lesson's branch while being assigned). Needs rights on BOTH the branch and the teacher's
 * home branch (the owner, or a manager holding both: the teacher_branch and teacher policies of
 * 0005 and 0015). The linked login gets the matching `user_branch` row in the same transaction, so
 * it sees the lesson. Audited as `teacher.updated` with `fields: ["branchIds"]`. A branch the
 * teacher already teaches at is not an error (`added: false`, nothing written).
 */
export async function addTeacherBranch(
  deps: TeacherDeps,
  ctx: PermissionContext,
  raw: { teacherId: string; branchId: string },
): Promise<Result<{ added: boolean }>> {
  authorize(ctx, "write", "teachers", null, entity());
  const parsed = z.strictObject({ teacherId: z.uuid(), branchId: z.uuid() }).safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const { teacherId, branchId } = parsed.data;
  const { tx } = deps;
  const [current] = await tx
    .select()
    .from(teacher)
    .where(and(eq(teacher.tenantId, ctx.tenantId), eq(teacher.id, teacherId)));
  if (!current) return fail("not_found");
  authorize(ctx, "write", "teachers", branchId, entity(current.id));
  authorize(ctx, "write", "teachers", current.homeBranchId, entity(current.id));
  const statuses = await branchStatuses(tx, ctx.tenantId);
  if (statuses.get(branchId) !== "active") return fail("validation.invalid", { fields: { branchId: "validation.invalid" } });
  const existing = (await branchesOf(tx, ctx.tenantId, [current.id])).get(current.id) ?? [];
  const before = allBranchesOf({ homeBranchId: current.homeBranchId, branchIds: existing });
  if (before.includes(branchId)) return ok({ added: false });
  const branchIds = [...before, branchId];
  if (branchIds.length > MAX_TEACHER_BRANCHES) return fail("validation.invalid", { fields: { branchId: "validation.invalid" } });
  const loginBranchesAdded = await tx.transaction(async (sp) => {
    await sp.insert(teacherBranch).values({ tenantId: ctx.tenantId, teacherId: current.id, branchId });
    // Always bumps the version, as every profile edit does.
    const updated = await sp
      .update(teacher)
      .set({ version: sql`${teacher.version} + 1` })
      .where(and(eq(teacher.tenantId, ctx.tenantId), eq(teacher.id, current.id)))
      .returning({ id: teacher.id });
    if (updated.length !== 1) throw new ForbiddenError({ ctx, action: "write", resource: "teachers", reason: "branch", entity: { type: "teacher", id: current.id } });
    return current.appUserId ? addLoginBranches(sp, ctx.tenantId, current.appUserId, [branchId]) : [];
  });
  await writeAudit(tx, {
    action: "teacher.updated",
    entityType: "teacher",
    entityId: current.id,
    branchId: current.homeBranchId,
    metadata: {
      fields: ["branchIds"],
      homeBranchId: current.homeBranchId,
      branchIds,
      isActive: current.isActive,
      appUserId: current.appUserId,
      loginBranchesAdded,
      loginBranchesRemoved: [],
    },
    request: deps.request,
  });
  return ok({ added: true });
}

class Refused extends Error {}

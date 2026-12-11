// Staff user administration (issue #77, ADR 0004 §10, migration 0118). Rules:
// - Owner only (permission map `users`; the app_user_* policies check the role again). Every other
//   role is refused (403, permission.denied) before anything is read: defaults row 59 is open, so
//   the check lives here and in that one map entry.
// - A new login is `invited` (no password) with one role and, unless it is an owner, at least one
//   branch. An owner holds every branch and has no user_branch rows. The invitation email is filed
//   in the same transaction (staff_message + delivery job); the worker mints the 72-hour link.
// - The email is stored trimmed and lower-case and is unique within the center only
//   (app_user_tenant_email_key): a taken email is `users.email_taken` on the field.
// - Role and branch changes apply on the user's next request (every request re-reads them). Audit:
//   user.role_changed and user.branches_changed keep old and new; names and emails never go in.
// - The database keeps one active owner always (app_user_last_active_owner) and a login linked to a
//   teacher profile keeps the role teacher (app_user_teacher_role_guard): both answered as codes.
// - Deactivating sets `disabled`: sessions end in the same statement (trigger), history keeps the
//   name (the row stays). Reactivating sets `invited` and files a new invitation.
// - Changing the email of an `invited` login ends its link (it went to the old address) and files a
//   new invitation to the new one.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { appUser, authSession, branch, userBranch, type RequestContext, type StaffRole, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import type { UserAuditField } from "@/lib/audit/actions";
import { fail, ok, type Result } from "@/lib/errors";
import { enqueueStaffMessage, type StaffJobSender } from "@/lib/messaging/staff-message";
import { linkedTeacherProfiles } from "@/features/teachers/service";
import { authorize } from "@/lib/permissions/map";
import { createUserSchema, roleHoldsAllBranches, updateUserSchema, userFieldErrors, userRefSchema } from "./form";

export type UserDeps = { tx: Tx; request?: AuditRequest; /** Tests: where the delivery job goes. */ jobs?: StaffJobSender };
/** The signed-in staff member (the service needs the request context to file the invitation). */
type PermissionContext = Extract<RequestContext, { role: string }>;

const entity = (id?: string) => ({ entity: { type: "app_user" as const, id } });

type PgError = { code?: string; constraint_name?: string; message?: string; where?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

/** The database's refusals of a login write, as answers; null for anything else (rethrown). */
function mapUserError(e: unknown): Result<never> | null {
  const c = pgError(e);
  if (c.code === "23505" && c.constraint_name === "app_user_tenant_email_key") return fail("users.email_taken", { fields: { email: "users.email_taken" } });
  if (c.code === "23514") {
    if (c.constraint_name === "app_user_last_active_owner") return fail("users.last_owner");
    if (/teacher profile/.test(c.message ?? "") || /app_user_teacher_role_guard/.test(c.where ?? "")) return fail("users.teacher_linked");
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------------------------

export type UserItem = {
  id: string;
  fullName: string;
  email: string;
  role: StaffRole;
  status: "invited" | "active" | "disabled";
  /** Empty for an owner (every branch). */
  branchIds: string[];
  /** ISO instant of the last sign-in, null = never. */
  lastLoginAt: string | null;
  version: number;
  /** This is the signed-in user. */
  isSelf: boolean;
  /** An active owner and the only one: the role and the status cannot change. */
  isLastActiveOwner: boolean;
  /** The teacher profile this login is linked to (its branches), null for every other login (#370). */
  teacherProfile: { teacherId: string; branchIds: string[] } | null;
};

export type UsersScreen = {
  users: UserItem[];
  /** Branches the owner may give (active first, then closed ones so a login's old branch still shows). */
  branches: { id: string; name: string; active: boolean }[];
};

/** Every login of the center, by name, with its branches. Owner only. */
export async function listUsers(deps: UserDeps, ctx: PermissionContext): Promise<Result<UsersScreen>> {
  authorize(ctx, "read", "users", null, entity());
  const { tx } = deps;
  const [users, links, branches, profiles] = await Promise.all([
    tx.select().from(appUser).where(eq(appUser.tenantId, ctx.tenantId)).orderBy(asc(appUser.fullName), asc(appUser.id)),
    tx.select({ userId: userBranch.userId, branchId: userBranch.branchId }).from(userBranch).where(eq(userBranch.tenantId, ctx.tenantId)),
    tx.select({ id: branch.id, name: branch.name, status: branch.status }).from(branch).where(eq(branch.tenantId, ctx.tenantId)).orderBy(asc(branch.name)),
    linkedTeacherProfiles(tx, ctx.tenantId),
  ]);
  const byUser = new Map<string, string[]>();
  for (const l of links) byUser.set(l.userId, [...(byUser.get(l.userId) ?? []), l.branchId]);
  const activeOwners = users.filter((u) => u.role === "owner" && u.status === "active");
  return ok({
    users: users.map((u) => ({
      id: u.id,
      fullName: u.fullName,
      email: u.email,
      role: u.role,
      status: u.status as UserItem["status"],
      branchIds: u.role === "owner" ? [] : (byUser.get(u.id) ?? []),
      lastLoginAt: u.lastLoginAt ? u.lastLoginAt.toISOString() : null,
      version: u.version,
      isSelf: u.id === ctx.userId,
      isLastActiveOwner: u.role === "owner" && u.status === "active" && activeOwners.length === 1,
      teacherProfile: u.role === "teacher" ? (profiles.get(u.id) ?? null) : null,
    })),
    branches: [...branches].sort((a, b) => Number(b.status === "active") - Number(a.status === "active")).map((b) => ({ id: b.id, name: b.name, active: b.status === "active" })),
  });
}

// ---------------------------------------------------------------------------------------------
// Writes
// ---------------------------------------------------------------------------------------------

/** The branch ids given must all be branches of the center (active ones, unless the login already holds them). */
async function branchesAreValid(tx: Tx, ctx: PermissionContext, ids: string[], alreadyHeld: readonly string[] = []): Promise<boolean> {
  if (ids.length === 0) return true;
  const rows = await tx.select({ id: branch.id, status: branch.status }).from(branch).where(and(eq(branch.tenantId, ctx.tenantId), inArray(branch.id, ids)));
  if (rows.length !== ids.length) return false;
  return rows.every((r) => r.status === "active" || alreadyHeld.includes(r.id));
}

/** Adds a login as `invited` and files its invitation email. Owner only. */
export async function createUser(deps: UserDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "users", null, entity());
  const parsed = createUserSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: userFieldErrors(parsed.error) });
  const input = parsed.data;
  const branchIds = roleHoldsAllBranches(input.role) ? [] : input.branchIds;
  if (!roleHoldsAllBranches(input.role) && branchIds.length === 0) return fail("users.branch_required", { fields: { branchIds: "users.branch_required" } });
  const { tx } = deps;
  if (!(await branchesAreValid(tx, ctx, branchIds))) return fail("validation.invalid", { fields: { branchIds: "validation.invalid" } });

  let id: string;
  try {
    // A savepoint, so a taken email answers a field error instead of failing the request.
    id = await tx.transaction(async (sp) => {
      const [row] = await sp
        .insert(appUser)
        .values({ tenantId: ctx.tenantId, email: input.email, fullName: input.fullName, role: input.role, status: "invited" })
        .returning({ id: appUser.id });
      if (branchIds.length > 0) await sp.insert(userBranch).values(branchIds.map((branchId) => ({ tenantId: ctx.tenantId, userId: row.id, branchId })));
      return row.id;
    });
  } catch (e) {
    const mapped = mapUserError(e);
    if (mapped) return mapped;
    throw e;
  }
  await enqueueStaffMessage(tx, ctx, { type: "staff_invitation", userId: id }, deps.jobs);
  await writeAudit(tx, { action: "user.invited", entityType: "app_user", entityId: id, metadata: { role: input.role, branchIds }, request: deps.request });
  return ok({ id });
}

async function loadUser(tx: Tx, ctx: PermissionContext, id: string) {
  const [u] = await tx.select().from(appUser).where(and(eq(appUser.tenantId, ctx.tenantId), eq(appUser.id, id)));
  return u ?? null;
}

async function heldBranches(tx: Tx, ctx: PermissionContext, userId: string): Promise<string[]> {
  const rows = await tx.select({ id: userBranch.branchId }).from(userBranch).where(and(eq(userBranch.tenantId, ctx.tenantId), eq(userBranch.userId, userId)));
  return rows.map((r) => r.id);
}

const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x) => b.includes(x));

/** Changes the name, email, role and branches of a login. Owner only. */
export async function updateUser(deps: UserDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string; version: number }>> {
  authorize(ctx, "write", "users", null, entity());
  const parsed = updateUserSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: userFieldErrors(parsed.error) });
  const input = parsed.data;
  const { tx } = deps;
  const current = await loadUser(tx, ctx, input.id);
  if (!current) return fail("not_found");
  if (current.version !== input.version) return fail("conflict.stale");

  const newBranches = roleHoldsAllBranches(input.role) ? [] : input.branchIds;
  if (!roleHoldsAllBranches(input.role) && newBranches.length === 0) return fail("users.branch_required", { fields: { branchIds: "users.branch_required" } });
  // An owner holds every branch and keeps no rows: rows left from an earlier role are cleared when the role becomes owner.
  const heldRows = await heldBranches(tx, ctx, current.id);
  const oldBranches = current.role === "owner" ? [] : heldRows;
  if (!(await branchesAreValid(tx, ctx, newBranches, heldRows))) return fail("validation.invalid", { fields: { branchIds: "validation.invalid" } });

  const fields: UserAuditField[] = [];
  if (input.fullName !== current.fullName) fields.push("fullName");
  const emailChanged = input.email !== current.email;
  if (emailChanged) fields.push("email");
  const roleChanged = input.role !== current.role;
  const branchesChanged = !sameSet(oldBranches, newBranches);
  if (fields.length === 0 && !roleChanged && !branchesChanged) return ok({ id: current.id, version: current.version });

  const toAdd = newBranches.filter((b) => !heldRows.includes(b));
  const toRemove = heldRows.filter((b) => !newBranches.includes(b));
  const version = current.version + 1;
  try {
    await tx.transaction(async (sp) => {
      const updated = await sp
        .update(appUser)
        .set({
          ...(fields.includes("fullName") ? { fullName: input.fullName } : {}),
          ...(emailChanged ? { email: input.email } : {}),
          ...(roleChanged ? { role: input.role } : {}),
          version,
        })
        .where(and(eq(appUser.tenantId, ctx.tenantId), eq(appUser.id, current.id), eq(appUser.version, current.version)))
        .returning({ id: appUser.id });
      if (updated.length === 0) throw new StaleError();
      if (toRemove.length > 0) await sp.delete(userBranch).where(and(eq(userBranch.tenantId, ctx.tenantId), eq(userBranch.userId, current.id), inArray(userBranch.branchId, toRemove)));
      if (toAdd.length > 0) await sp.insert(userBranch).values(toAdd.map((branchId) => ({ tenantId: ctx.tenantId, userId: current.id, branchId })));
    });
  } catch (e) {
    if (e instanceof StaleError) return fail("conflict.stale");
    const mapped = mapUserError(e);
    if (mapped) return mapped;
    throw e;
  }
  // The old address is no longer the login's: the database ended its link; the new address gets a new one.
  if (emailChanged && current.status === "invited") await enqueueStaffMessage(tx, ctx, { type: "staff_invitation", userId: current.id }, deps.jobs);
  if (fields.length > 0) await writeAudit(tx, { action: "user.updated", entityType: "app_user", entityId: current.id, metadata: { fields }, request: deps.request });
  if (roleChanged) await writeAudit(tx, { action: "user.role_changed", entityType: "app_user", entityId: current.id, metadata: { oldRole: current.role, newRole: input.role }, request: deps.request });
  if (branchesChanged) await writeAudit(tx, { action: "user.branches_changed", entityType: "app_user", entityId: current.id, metadata: { oldBranchIds: oldBranches, newBranchIds: newBranches }, request: deps.request });
  return ok({ id: current.id, version });
}

class StaleError extends Error {}

/** Files a new invitation for an `invited` login; the previous link ends at once. Owner only. */
export async function resendInvitation(deps: UserDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "users", null, entity());
  const parsed = userRefSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { tx } = deps;
  const current = await loadUser(tx, ctx, parsed.data.id);
  if (!current) return fail("not_found");
  if (current.status !== "invited") return fail("users.invalid_status");
  await enqueueStaffMessage(tx, ctx, { type: "staff_invitation", userId: current.id }, deps.jobs);
  await writeAudit(tx, { action: "user.invitation_resent", entityType: "app_user", entityId: current.id, request: deps.request });
  return ok({ id: current.id });
}

/** Sets a login `disabled`: its sessions end in the same statement, its history keeps the name. Owner only. */
export async function deactivateUser(deps: UserDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string; devicesSignedOut: number }>> {
  authorize(ctx, "write", "users", null, entity());
  const parsed = userRefSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { tx } = deps;
  const current = await loadUser(tx, ctx, parsed.data.id);
  if (!current) return fail("not_found");
  if (current.version !== parsed.data.version) return fail("conflict.stale");
  if (current.status === "disabled") return fail("users.invalid_status");
  // Counted before the update: the trigger deletes the sessions in the same statement.
  const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(authSession).where(and(eq(authSession.tenantId, ctx.tenantId), eq(authSession.userId, current.id)));
  try {
    await tx.transaction((sp) =>
      sp.update(appUser).set({ status: "disabled", version: current.version + 1 }).where(and(eq(appUser.tenantId, ctx.tenantId), eq(appUser.id, current.id))),
    );
  } catch (e) {
    const mapped = mapUserError(e);
    if (mapped) return mapped;
    throw e;
  }
  await writeAudit(tx, {
    action: "user.deactivated",
    entityType: "app_user",
    entityId: current.id,
    metadata: { previousStatus: current.status as "invited" | "active", devicesSignedOut: Number(n) },
    request: deps.request,
  });
  return ok({ id: current.id, devicesSignedOut: Number(n) });
}

/** Lets a `disabled` login back: it is `invited` again and a new invitation is filed. Owner only. */
export async function reactivateUser(deps: UserDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "users", null, entity());
  const parsed = userRefSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { tx } = deps;
  const current = await loadUser(tx, ctx, parsed.data.id);
  if (!current) return fail("not_found");
  if (current.version !== parsed.data.version) return fail("conflict.stale");
  if (current.status !== "disabled") return fail("users.invalid_status");
  await tx.update(appUser).set({ status: "invited", version: current.version + 1 }).where(and(eq(appUser.tenantId, ctx.tenantId), eq(appUser.id, current.id)));
  await enqueueStaffMessage(tx, ctx, { type: "staff_invitation", userId: current.id }, deps.jobs);
  await writeAudit(tx, { action: "user.reactivated", entityType: "app_user", entityId: current.id, request: deps.request });
  return ok({ id: current.id });
}

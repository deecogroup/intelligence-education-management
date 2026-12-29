// Rooms of a branch (issue #35). Rules:
// - Every staff role reads the rooms of its branches (timetables show them); the owner and the
//   branch managers of the branch add, edit, deactivate and delete them (permission map
//   `rooms`; the room_manage_* policies check the role again, room's branch policy the branch).
// - The name is unique within the branch (room_tenant_branch_name_key); capacity is a whole
//   number above 0; the equipment note is optional.
// - A room used by a class, a session or a room booking is deactivated, never deleted: the service refuses
//   with `rooms.in_use`, and the foreign keys from class and class_session are the backstop.
//   Deactivation keeps the room on the classes and sessions that already have it (class_guard
//   only checks a room when it is set or changed).
// - A room of a branch the user does not have is not visible (RLS) and answers `not_found`.
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { branch, classSession, room, roomBooking, schoolClass, type Tx } from "@/db";
import type { AuditRequest } from "@/lib/audit";
import { writeAudit } from "@/lib/audit";
import { fail, ok, type Result } from "@/lib/errors";
import { authorize, can, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";

export type RoomView = {
  id: string;
  branchId: string;
  name: string;
  capacity: number;
  equipmentNote: string | null;
  isActive: boolean;
  version: number;
  /** Used by a class or a session (so it can be deactivated but not deleted). */
  inUse: boolean;
  /** Whether this user may edit, deactivate or delete the room. */
  canEdit: boolean;
};

/** Largest capacity accepted (room.capacity is a smallint; no room holds more). */
export const MAX_ROOM_CAPACITY = 500;

const text = (max: number) =>
  z
    .string()
    .transform((s) => s.normalize("NFC").trim().replace(/\s+/g, " "))
    .pipe(z.string().max(max));
const name = text(60).pipe(z.string().min(1));
const note = text(200).transform((s) => (s === "" ? null : s));
// Whole numbers only: "12.5" and "12,5" are refused, not rounded.
const capacity = z
  .union([z.string().regex(/^\s*\d+\s*$/).transform(Number), z.number()])
  .pipe(z.number().int().min(1).max(MAX_ROOM_CAPACITY));

export const roomInputSchema = z.strictObject({
  branchId: z.uuid(),
  name,
  capacity,
  equipmentNote: note.nullish().transform((v) => v ?? null),
});
export type RoomInput = z.input<typeof roomInputSchema>;

export const roomUpdateSchema = z.strictObject({
  id: z.uuid(),
  version: z.coerce.number().int().min(1),
  name,
  capacity,
  equipmentNote: note.nullish().transform((v) => v ?? null),
  isActive: z.boolean(),
});
export type RoomUpdateInput = z.input<typeof roomUpdateSchema>;

export const roomDeleteSchema = z.strictObject({ id: z.uuid(), version: z.coerce.number().int().min(1) });

const fieldErrors = (error: z.ZodError) =>
  Object.fromEntries(error.issues.map((i) => [String(i.path[0] ?? "form"), "validation.invalid" as const]));

const isUniqueName = (e: unknown) => {
  const err = e as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
  const c = err.cause ?? err;
  return c.code === "23505" && c.constraint_name === "room_tenant_branch_name_key";
};
const isForeignKeyUse = (e: unknown) => {
  const err = e as { code?: string; constraint_name?: string; cause?: { code?: string; constraint_name?: string } };
  const c = err.cause ?? err;
  return (
    c.code === "23503" &&
    (c.constraint_name === "class_room_fk" || c.constraint_name === "class_session_room_fk" || c.constraint_name === "room_booking_room_fk")
  );
};

const entity = (id?: string) => ({ entity: { type: "room" as const, id } });

/** Rooms of `branchIds` (the branch switcher's scope, a subset of the user's branches), by branch and name. */
export async function listRooms(tx: Tx, ctx: PermissionContext, branchIds: readonly string[]): Promise<RoomView[]> {
  authorize(ctx, "read", "rooms", null, entity());
  const ids = branchIds.filter((b) => can(ctx, "read", "rooms", b));
  if (ids.length === 0) return [];
  const rows = await tx
    .select()
    .from(room)
    .where(and(eq(room.tenantId, ctx.tenantId), inArray(room.branchId, ids)))
    .orderBy(asc(room.branchId), asc(room.name));
  if (rows.length === 0) return [];
  const used = await usedRoomIds(
    tx,
    ctx.tenantId,
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    id: r.id,
    branchId: r.branchId,
    name: r.name,
    capacity: r.capacity,
    equipmentNote: r.equipmentNote,
    isActive: r.isActive,
    version: r.version,
    inUse: used.has(r.id),
    canEdit: can(ctx, "write", "rooms", r.branchId),
  }));
}

/** Rooms among `ids` that a class, a session or a room booking (cancelled ones too, #107) uses, as far as the caller can read them. */
async function usedRoomIds(tx: Tx, tenantId: string, ids: string[]): Promise<Set<string>> {
  const [classes, sessions, bookings] = await Promise.all([
    tx
      .selectDistinct({ id: schoolClass.roomId })
      .from(schoolClass)
      .where(and(eq(schoolClass.tenantId, tenantId), inArray(schoolClass.roomId, ids))),
    tx
      .selectDistinct({ id: classSession.roomId })
      .from(classSession)
      .where(and(eq(classSession.tenantId, tenantId), inArray(classSession.roomId, ids))),
    tx
      .selectDistinct({ id: roomBooking.roomId })
      .from(roomBooking)
      .where(and(eq(roomBooking.tenantId, tenantId), inArray(roomBooking.roomId, ids))),
  ]);
  return new Set([...classes, ...sessions, ...bookings].flatMap((r) => (r.id ? [r.id] : [])));
}

export type RoomDeps = { tx: Tx; request?: AuditRequest };

/** Adds a room at one of the user's branches (owner, or a branch manager of that branch). */
export async function createRoom(
  deps: RoomDeps,
  ctx: PermissionContext,
  raw: unknown,
  /** Internal, never from a client: the rooms import that creates this row (#177, room.import_job_id; INSERT only, labelled by the job's own commit). */
  internal: { importJobId?: string } = {},
): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "rooms", null, entity());
  const parsed = roomInputSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  authorize(ctx, "write", "rooms", input.branchId, entity());
  const { tx } = deps;
  // A new room only at an active branch of the center.
  const [b] = await tx
    .select({ status: branch.status })
    .from(branch)
    .where(and(eq(branch.tenantId, ctx.tenantId), eq(branch.id, input.branchId)));
  if (b?.status !== "active") return fail("validation.invalid", { fields: { branchId: "validation.invalid" } });

  let id: string;
  try {
    // A savepoint, so a duplicate name answers a field error instead of failing the request.
    id = await tx.transaction(async (sp) => {
      const [row] = await sp
        .insert(room)
        .values({
          tenantId: ctx.tenantId,
          branchId: input.branchId,
          name: input.name,
          capacity: input.capacity,
          equipmentNote: input.equipmentNote,
          ...(internal.importJobId ? { importJobId: internal.importJobId } : {}),
        })
        .returning({ id: room.id });
      return row.id;
    });
  } catch (e) {
    if (isUniqueName(e)) return fail("rooms.name_taken", { fields: { name: "rooms.name_taken" } });
    throw e;
  }
  await writeAudit(tx, {
    action: "room.created",
    entityType: "room",
    entityId: id,
    branchId: input.branchId,
    metadata: { capacity: input.capacity, isActive: true },
    request: deps.request,
  });
  return ok({ id });
}

/** Re-reads a room (RLS: only the user's branches), then checks the right to manage it there. */
async function loadForWrite(tx: Tx, ctx: PermissionContext, id: string) {
  const [current] = await tx
    .select()
    .from(room)
    .where(and(eq(room.tenantId, ctx.tenantId), eq(room.id, id)));
  if (current) authorize(ctx, "write", "rooms", current.branchId, entity(current.id));
  return current ?? null;
}

/**
 * Edits a room's name, capacity and note, or (de)activates it (optimistic: `version` must
 * match). The branch of a room never changes.
 */
export async function updateRoom(deps: RoomDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "rooms", null, entity());
  const parsed = roomUpdateSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  const { tx } = deps;
  const current = await loadForWrite(tx, ctx, input.id);
  if (!current) return fail("not_found");
  if (current.version !== input.version) return fail("conflict.stale");

  const next = { name: input.name, capacity: input.capacity, equipmentNote: input.equipmentNote, isActive: input.isActive };
  const changed = (["name", "capacity", "equipmentNote", "isActive"] as const).filter((k) => next[k] !== current[k]);
  if (changed.length === 0) return ok({ id: current.id });

  try {
    const updated = await tx.transaction((sp) =>
      sp
        .update(room)
        .set({ ...next, version: sql`${room.version} + 1` })
        .where(and(eq(room.tenantId, ctx.tenantId), eq(room.id, current.id), eq(room.version, input.version)))
        .returning({ id: room.id }),
    );
    // 0 rows: someone else saved first (RLS answers a refused UPDATE with 0 rows as well).
    if (updated.length !== 1) return await staleOrRefused(tx, ctx, current.id, input.version);
  } catch (e) {
    if (isUniqueName(e)) return fail("rooms.name_taken", { fields: { name: "rooms.name_taken" } });
    throw e;
  }
  await writeAudit(tx, {
    action: "room.updated",
    entityType: "room",
    entityId: current.id,
    branchId: current.branchId,
    metadata: { fields: changed, capacity: next.capacity, isActive: next.isActive },
    request: deps.request,
  });
  return ok({ id: current.id });
}

/** Deletes a room no class or session uses; a used room answers `rooms.in_use` (deactivate it instead). */
export async function deleteRoom(deps: RoomDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ id: string }>> {
  authorize(ctx, "write", "rooms", null, entity());
  const parsed = roomDeleteSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const { tx } = deps;
  const current = await loadForWrite(tx, ctx, parsed.data.id);
  if (!current) return fail("not_found");
  if (current.version !== parsed.data.version) return fail("conflict.stale");
  if ((await usedRoomIds(tx, ctx.tenantId, [current.id])).size > 0) return fail("rooms.in_use");

  try {
    const gone = await tx.transaction((sp) =>
      sp
        .delete(room)
        .where(and(eq(room.tenantId, ctx.tenantId), eq(room.id, current.id), eq(room.version, parsed.data.version)))
        .returning({ id: room.id }),
    );
    if (gone.length !== 1) return await staleOrRefused(tx, ctx, current.id, parsed.data.version);
  } catch (e) {
    // A class or session the caller cannot read (or added meanwhile) still uses the room.
    if (isForeignKeyUse(e)) return fail("rooms.in_use");
    throw e;
  }
  await writeAudit(tx, { action: "room.deleted", entityType: "room", entityId: current.id, branchId: current.branchId, request: deps.request });
  return ok({ id: current.id });
}

/** After a write matched no row: another edit saved first, or the database refused it. */
async function staleOrRefused(tx: Tx, ctx: PermissionContext, id: string, version: number): Promise<Result<never>> {
  const [now] = await tx
    .select({ version: room.version, branchId: room.branchId })
    .from(room)
    .where(and(eq(room.tenantId, ctx.tenantId), eq(room.id, id)));
  if (!now) return fail("not_found");
  if (now.version !== version) return fail("conflict.stale");
  // Unchanged version: the database's policy refused although the map allowed it.
  throw new ForbiddenError({ ctx, action: "write", resource: "rooms", branchId: now.branchId, reason: "role", entity: { type: "room", id } });
}

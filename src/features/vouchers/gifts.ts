// Gifts on an enrolment (issue #148 AC3; defaults rows 69, 142): free text ("Sách giáo trình", "Balo"),
// recorded with the enrolment, marked given once handed over, shown on the registration form. No stock
// tracking (out of scope; defaults row 69). Rules:
// - Who: tuition readers of the enrolment's branch read; the owner, branch managers and sales of the
//   branch record and mark given (permission `enrolments.write`; enrolment_gift_insert / _update, 0055);
//   the owner and branch managers remove a gift that is not yet given (enrolment_gift_delete). The
//   accountant reads only; HR and teachers get an audited 403.
// - Audit: enrolment_gift.recorded / .given / .removed with ids and the value; never the description.
// - Behind FEATURE_VOUCHERS (the actions answer not found while it is off).
import { and, asc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { enrolment, enrolmentGift, GIFT_DESCRIPTION_MAX, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { authorize, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { MAX_VND, parseVnd } from "@/lib/format/money";

export type GiftDeps = { tx: Tx; request?: AuditRequest };

export type GiftItem = {
  id: string;
  description: string;
  valueVnd: number | null;
  givenAt: string | null;
  version: number;
  canMarkGiven: boolean;
  canRemove: boolean;
};

const recordSchema = z.strictObject({
  enrolmentId: z.uuid(),
  description: z.string().trim().min(1, "validation.required").max(GIFT_DESCRIPTION_MAX, "validation.too_long"),
  /** Whole VND, optional. */
  valueVnd: z
    .union([z.string(), z.number()])
    .optional()
    .transform((v, c) => {
      if (v === undefined || v === "") return null;
      const n = parseVnd(v);
      if (n === null || n > MAX_VND) {
        c.addIssue({ code: "custom", message: "validation.invalid" });
        return z.NEVER;
      }
      return n;
    }),
});
const changeSchema = z.strictObject({ giftId: z.uuid(), version: z.int().min(0) });

function fieldErrors(error: z.ZodError): Record<string, ErrorCode> {
  const out: Record<string, ErrorCode> = {};
  for (const i of error.issues) {
    const key = String(i.path[0] ?? "form");
    if (!out[key]) out[key] = /^validation\.[a-z_]+$/.test(i.message) ? (i.message as ErrorCode) : "validation.invalid";
  }
  return out;
}

/** The gifts of enrolments, oldest first, under row security (tuition readers of the branch). */
export async function listEnrolmentGifts(tx: Tx, ctx: PermissionContext, enrolmentIds: string[]): Promise<Map<string, GiftItem[]>> {
  const out = new Map<string, GiftItem[]>();
  for (const id of enrolmentIds) {
    const rows = await tx.select().from(enrolmentGift).where(eq(enrolmentGift.enrolmentId, id)).orderBy(asc(enrolmentGift.createdAt), asc(enrolmentGift.id));
    const canWrite = ctx.role === "owner" || ((ctx.role === "branch_manager" || ctx.role === "sales") && rows.every((r) => ctx.branchIds.includes(r.branchId)));
    const canRemoveRole = ctx.role === "owner" || ctx.role === "branch_manager";
    out.set(
      id,
      rows.map((g) => ({
        id: g.id,
        description: g.description,
        valueVnd: g.valueVnd,
        givenAt: g.givenAt ? g.givenAt.toISOString() : null,
        version: g.version,
        canMarkGiven: canWrite && g.givenAt === null,
        canRemove: canWrite && canRemoveRole && g.givenAt === null,
      })),
    );
  }
  return out;
}

/** AC3: records a gift on an enrolment. */
export async function recordGift(deps: GiftDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ giftId: string }>> {
  const { tx } = deps;
  authorize(ctx, "write", "enrolments", null, { entity: { type: "enrolment" } });
  const parsed = recordSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: fieldErrors(parsed.error) });
  const input = parsed.data;
  const [e] = await tx.select({ id: enrolment.id, branchId: enrolment.branchId }).from(enrolment).where(eq(enrolment.id, input.enrolmentId.toLowerCase()));
  if (!e) return fail("not_found");
  authorize(ctx, "write", "enrolments", e.branchId, { entity: { type: "enrolment", id: e.id } });
  const [g] = await tx
    .insert(enrolmentGift)
    .values({ tenantId: ctx.tenantId, branchId: e.branchId, enrolmentId: e.id, description: input.description, valueVnd: input.valueVnd })
    .returning({ id: enrolmentGift.id });
  await writeAudit(tx, {
    action: "enrolment_gift.recorded",
    entityType: "enrolment_gift",
    entityId: g.id,
    branchId: e.branchId,
    metadata: { enrolmentId: e.id, valueVnd: input.valueVnd, promotionId: null, voucherId: null },
    request: deps.request,
  });
  return ok({ giftId: g.id });
}

/** Marks a gift handed over (once; never undone). */
export async function markGiftGiven(deps: GiftDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ giftId: string }>> {
  const { tx } = deps;
  authorize(ctx, "write", "enrolments", null, { entity: { type: "enrolment" } });
  const parsed = changeSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const id = parsed.data.giftId.toLowerCase();
  const [g] = await tx.select().from(enrolmentGift).where(eq(enrolmentGift.id, id));
  if (!g) return fail("not_found");
  authorize(ctx, "write", "enrolments", g.branchId, { entity: { type: "enrolment", id: g.enrolmentId } });
  if (g.version !== parsed.data.version) return fail("conflict.stale");
  if (g.givenAt !== null) return fail("gift.already_given");
  const [saved] = await tx
    .update(enrolmentGift)
    .set({ givenAt: sql`now()`, version: sql`${enrolmentGift.version} + 1` })
    .where(and(eq(enrolmentGift.id, id), eq(enrolmentGift.version, g.version)))
    .returning({ id: enrolmentGift.id });
  if (!saved) return fail("conflict.stale");
  await writeAudit(tx, { action: "enrolment_gift.given", entityType: "enrolment_gift", entityId: id, branchId: g.branchId, metadata: { enrolmentId: g.enrolmentId }, request: deps.request });
  return ok({ giftId: id });
}

/** The owner or a branch manager removes a gift that was not given. */
export async function removeGift(deps: GiftDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ giftId: string }>> {
  const { tx } = deps;
  authorize(ctx, "write", "enrolments", null, { entity: { type: "enrolment" } });
  // Sales record and mark given; removing is the owner's and the branch manager's (enrolment_gift_delete).
  if (ctx.role !== "owner" && ctx.role !== "branch_manager") throw new ForbiddenError({ ctx, action: "write", resource: "enrolments", reason: "role" });
  const parsed = changeSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const id = parsed.data.giftId.toLowerCase();
  const [g] = await tx.select().from(enrolmentGift).where(eq(enrolmentGift.id, id));
  if (!g) return fail("not_found");
  authorize(ctx, "write", "enrolments", g.branchId, { entity: { type: "enrolment", id: g.enrolmentId } });
  if (g.version !== parsed.data.version) return fail("conflict.stale");
  if (g.givenAt !== null) return fail("gift.already_given");
  const [gone] = await tx.delete(enrolmentGift).where(and(eq(enrolmentGift.id, id), eq(enrolmentGift.version, g.version), sql`${enrolmentGift.givenAt} is null`)).returning({ id: enrolmentGift.id });
  if (!gone) return fail("conflict.stale");
  await writeAudit(tx, { action: "enrolment_gift.removed", entityType: "enrolment_gift", entityId: id, branchId: g.branchId, metadata: { enrolmentId: g.enrolmentId, valueVnd: g.valueVnd }, request: deps.request });
  return ok({ giftId: id });
}

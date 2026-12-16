// Voucher codes (issue #148, slice D; architecture.md "Migrated: voucher discount lines"; defaults rows 36,
// 56, 142). Rules:
// - Who: the owner creates, withdraws and deletes; the owner, branch managers, accountants and sales of the
//   branch read; HR and teachers get an audited 403 (ForbiddenError, thrown before anything is parsed). Sales
//   and the other readers cannot create (403). The database refuses the same again (voucher_insert, voucher
//   _owner_only, voucher_delete; migrations 0055, 0148).
// - A code is stored upper-case and unique per center (23505 `voucher_tenant_code_key` = code taken). A value
//   is an amount or a percent; the expiry day is required (and not in the past); the usage limit defaults to 1.
// - A batch (many codes in one form) is one insert in one transaction and one `voucher.created` audit entry
//   per code, each with `batchCount`. Codes and values never change afterwards.
// - The app never updates `used_count`: it goes up in the same statement as an enrolment's voucher line
//   (enrolment_discount_guard) and never down.
// - Behind FEATURE_VOUCHERS (the actions answer not found while it is off).
import { randomInt } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { branch, voucher, type Tx, type VoucherStatus } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { allowedBranchIdsFor, authorize, ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";
import { createVouchersSchema, isValidVoucherCode, listVouchersSchema, normalizeVoucherCode, voucherChangeSchema, voucherFieldErrors, voucherState, type PromotionDiscountType, type VoucherState } from "./form";

export type VoucherDeps = { tx: Tx; request?: AuditRequest; now?: () => Date };

type PgError = { code?: string; constraint_name?: string; constraint?: string };
const pgError = (e: unknown): PgError => {
  const err = e as PgError & { cause?: PgError };
  return err.cause ?? err;
};

/** A refusal that ends the work inside a savepoint (the savepoint rolls back; the answer is returned). */
class Abort extends Error {
  constructor(readonly result: { ok: false; error: { code: ErrorCode; fields?: Record<string, ErrorCode> } }) {
    super("aborted");
  }
}

const refuse = (ctx: PermissionContext, action: "read" | "write" = "write") => new ForbiddenError({ ctx, action, resource: "promotions", reason: "role" });

/** The database's refusals of a voucher, as answers. Throws ForbiddenError for row security (42501). */
export function mapVoucherError(err: unknown, ctx: PermissionContext): Result<never> | null {
  const c = pgError(err);
  const constraint = c.constraint_name ?? c.constraint;
  if (c.code === "42501") throw refuse(ctx);
  if (c.code === "23505" && constraint === "voucher_tenant_code_key") return fail("voucher.code_taken", { fields: { codes: "voucher.code_taken" } });
  if (c.code === "23514") {
    switch (constraint) {
      case "voucher_code_check":
        return fail("voucher.code_invalid", { fields: { codes: "voucher.code_invalid" } });
      case "voucher_value_check":
        return fail("validation.invalid", { fields: { percentBp: "validation.invalid", amountVnd: "validation.invalid" } });
      case "voucher_usage_check":
        return fail("validation.invalid", { fields: { usageLimit: "validation.invalid" } });
    }
  }
  return null;
}

export type VoucherItem = {
  id: string;
  code: string;
  branchId: string;
  branchName: string;
  discountType: PromotionDiscountType;
  percentBp: number | null;
  amountVnd: number | null;
  expiresOn: string;
  usageLimit: number;
  usedCount: number;
  status: VoucherStatus;
  state: VoucherState;
  version: number;
  canWithdraw: boolean;
  canDelete: boolean;
};

export type VouchersScreen = {
  timeZone: string;
  today: string;
  role: PermissionContext["role"];
  /** Only the owner creates codes. */
  canCreate: boolean;
  /** The branches a code can be made for (open ones, the owner's). */
  branches: { id: string; name: string }[];
  vouchers: VoucherItem[];
};

const STATE_ORDER: Record<VoucherState, number> = { active: 0, used_up: 1, expired: 2, withdrawn: 3 };

/** AC1 list: every code the caller may read, with used / limit and state today. */
export async function listVouchers(deps: VoucherDeps, ctx: PermissionContext, raw: unknown): Promise<Result<VouchersScreen>> {
  const { tx } = deps;
  authorize(ctx, "read", "promotions");
  const parsed = listVouchersSchema.safeParse(raw ?? {});
  if (!parsed.success) return fail("validation.invalid");
  const branchFilter = parsed.data.branchId?.toLowerCase();
  if (branchFilter) authorize(ctx, "read", "promotions", branchFilter);
  const { today, timeZone } = await tenantToday(deps, ctx.tenantId);
  const rows = await tx
    .select({ v: voucher, branchName: branch.name })
    .from(voucher)
    .innerJoin(branch, and(eq(branch.tenantId, voucher.tenantId), eq(branch.id, voucher.branchId)))
    .where(branchFilter ? and(eq(voucher.tenantId, ctx.tenantId), eq(voucher.branchId, branchFilter)) : eq(voucher.tenantId, ctx.tenantId))
    .orderBy(asc(voucher.expiresOn), asc(voucher.code), asc(voucher.id));
  const isOwner = ctx.role === "owner";
  const vouchers: VoucherItem[] = rows.map(({ v, branchName }) => {
    const state = voucherState({ status: v.status, expiresOn: v.expiresOn, usageLimit: v.usageLimit, usedCount: v.usedCount }, today);
    return {
      id: v.id,
      code: v.code,
      branchId: v.branchId,
      branchName,
      discountType: v.discountType,
      percentBp: v.percentBp,
      amountVnd: v.amountVnd,
      expiresOn: v.expiresOn,
      usageLimit: v.usageLimit,
      usedCount: v.usedCount,
      status: v.status,
      state,
      version: v.version,
      canWithdraw: isOwner && v.status === "active",
      canDelete: isOwner && v.usedCount === 0,
    };
  });
  vouchers.sort((a, b) => STATE_ORDER[a.state] - STATE_ORDER[b.state]);
  const writeIds = new Set(isOwner ? allowedBranchIdsFor(ctx, "write", "promotions") : []);
  const branches = isOwner ? await tx.select({ id: branch.id, name: branch.name }).from(branch).where(and(eq(branch.tenantId, ctx.tenantId), eq(branch.status, "active"))).orderBy(asc(branch.name)) : [];
  return ok({ timeZone, today, role: ctx.role, canCreate: isOwner && writeIds.size > 0, branches: branches.filter((b) => writeIds.has(b.id)), vouchers });
}

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
/** A random code of eight characters without look-alikes, after the optional prefix. */
export function generateVoucherCode(prefix?: string): string {
  let rand = "";
  for (let i = 0; i < 8; i++) rand += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return prefix ? `${normalizeVoucherCode(prefix)}-${rand}` : rand;
}

export type VouchersCreated = { voucherIds: string[]; count: number };

/** AC1: the owner creates one or many codes in one transaction; one `voucher.created` entry per code. */
export async function createVouchers(deps: VoucherDeps, ctx: PermissionContext, raw: unknown): Promise<Result<VouchersCreated>> {
  const { tx } = deps;
  authorize(ctx, "write", "promotions");
  // Creating is the owner's alone (voucher_insert, 0055); sales and branch managers get an audited 403.
  if (ctx.role !== "owner") throw refuse(ctx);
  const parsed = createVouchersSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid", { fields: voucherFieldErrors(parsed.error) });
  const body = parsed.data;
  const branchId = body.branchId.toLowerCase();
  authorize(ctx, "write", "promotions", branchId);
  const [b] = await tx.select({ id: branch.id }).from(branch).where(and(eq(branch.id, branchId), eq(branch.status, "active")));
  if (!b) return fail("validation.invalid", { fields: { branchId: "validation.invalid" } });
  const { today } = await tenantToday(deps, ctx.tenantId);
  if (body.expiresOn < today) return fail("validation.invalid", { fields: { expiresOn: "voucher.expiry_past" } });

  let typed: string[] | null = null;
  if (body.codes) {
    typed = body.codes.map(normalizeVoucherCode);
    if (typed.some((c) => !isValidVoucherCode(c))) return fail("voucher.code_invalid", { fields: { codes: "voucher.code_invalid" } });
    if (new Set(typed).size !== typed.length) return fail("voucher.code_taken", { fields: { codes: "voucher.code_taken" } });
  }
  // Random codes can collide with an existing one (23505): try again with new ones, a few times.
  for (let attempt = 0; attempt < 4; attempt++) {
    const codes = typed ?? Array.from({ length: body.count ?? 1 }, () => generateVoucherCode(body.prefix));
    if (!typed && new Set(codes).size !== codes.length) continue;
    try {
      return await tx.transaction(async (sp) => {
        const rows = await sp
          .insert(voucher)
          .values(
            codes.map((code) => ({
              tenantId: ctx.tenantId,
              branchId,
              code,
              discountType: body.discountType,
              percentBp: body.discountType === "percent" ? body.percentBp : null,
              amountVnd: body.discountType === "amount" ? body.amountVnd : null,
              expiresOn: body.expiresOn,
              usageLimit: body.usageLimit,
            })),
          )
          .returning({ id: voucher.id });
        for (const r of rows) {
          await writeAudit(sp, {
            action: "voucher.created",
            entityType: "voucher",
            entityId: r.id,
            branchId,
            metadata: {
              discountType: body.discountType,
              percentBp: body.discountType === "percent" ? body.percentBp : null,
              amountVnd: body.discountType === "amount" ? body.amountVnd : null,
              expiresOn: body.expiresOn,
              usageLimit: body.usageLimit,
              batchCount: rows.length,
            },
            request: deps.request,
          });
        }
        return ok({ voucherIds: rows.map((r) => r.id), count: rows.length });
      });
    } catch (err) {
      if (err instanceof Abort) return err.result;
      const c = pgError(err);
      if (!typed && c.code === "23505" && (c.constraint_name ?? c.constraint) === "voucher_tenant_code_key") continue;
      const mapped = mapVoucherError(err, ctx);
      if (mapped) return mapped;
      throw err;
    }
  }
  return fail("voucher.code_taken");
}

/** The owner ends a code early. It stays for history; a use already counted stays counted. */
export async function withdrawVoucher(deps: VoucherDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ voucherId: string; version: number }>> {
  const { tx } = deps;
  authorize(ctx, "write", "promotions");
  if (ctx.role !== "owner") throw refuse(ctx);
  const parsed = voucherChangeSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const id = parsed.data.voucherId.toLowerCase();
  const [row] = await tx.select().from(voucher).where(eq(voucher.id, id));
  if (!row) return fail("not_found");
  if (row.version !== parsed.data.version) return fail("conflict.stale");
  if (row.status !== "active") return fail("voucher.status_unchanged");
  try {
    return await tx.transaction(async (sp) => {
      const [saved] = await sp
        .update(voucher)
        .set({ status: "withdrawn", version: sql`${voucher.version} + 1` })
        .where(and(eq(voucher.id, id), eq(voucher.version, row.version)))
        .returning({ version: voucher.version, usedCount: voucher.usedCount });
      if (!saved) throw new Abort(fail("conflict.stale"));
      await writeAudit(sp, { action: "voucher.withdrawn", entityType: "voucher", entityId: id, branchId: row.branchId, metadata: { usedCount: saved.usedCount, version: saved.version }, request: deps.request });
      return ok({ voucherId: id, version: saved.version });
    });
  } catch (err) {
    if (err instanceof Abort) return err.result;
    const mapped = mapVoucherError(err, ctx);
    if (mapped) return mapped;
    throw err;
  }
}

/** The owner deletes a code nobody used. A used one is `voucher.in_use`: withdraw it. */
export async function deleteVoucher(deps: VoucherDeps, ctx: PermissionContext, raw: unknown): Promise<Result<{ voucherId: string }>> {
  const { tx } = deps;
  authorize(ctx, "write", "promotions");
  if (ctx.role !== "owner") throw refuse(ctx);
  const parsed = voucherChangeSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const id = parsed.data.voucherId.toLowerCase();
  const [row] = await tx.select().from(voucher).where(eq(voucher.id, id));
  if (!row) return fail("not_found");
  if (row.version !== parsed.data.version) return fail("conflict.stale");
  if (row.usedCount > 0) return fail("voucher.in_use");
  try {
    return await tx.transaction(async (sp) => {
      const [gone] = await sp.delete(voucher).where(and(eq(voucher.id, id), eq(voucher.version, row.version))).returning({ id: voucher.id });
      if (!gone) throw new Abort(fail("conflict.stale"));
      await writeAudit(sp, {
        action: "voucher.deleted",
        entityType: "voucher",
        entityId: id,
        branchId: row.branchId,
        metadata: { discountType: row.discountType, percentBp: row.percentBp, amountVnd: row.amountVnd, usageLimit: row.usageLimit },
        request: deps.request,
      });
      return ok({ voucherId: id });
    });
  } catch (err) {
    if (err instanceof Abort) return err.result;
    // A line that names the code (23503) can only exist with a use counted; treat it as in use.
    if (pgError(err).code === "23503") return fail("voucher.in_use");
    const mapped = mapVoucherError(err, ctx);
    if (mapped) return mapped;
    throw err;
  }
}

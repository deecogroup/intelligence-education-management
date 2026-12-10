// Old and new values of an audit entry, and who may read them (issue #180 AC2). Pure: no I/O.
// Entries store their data as flat JSON (src/lib/audit/metadata.ts). A pair is `oldX` with `newX`,
// or `previousX` with `x`. Values of a restricted family (tuition, teacher pay, commission,
// promotion) are shown only to roles that read that family; the database already hides the whole
// entry from other roles, and this repeats the rule so it stays right if access is widened.
import { auditActionCategory, type AuditAction, type AuditRestrictedCategory } from "@/lib/audit/actions";
import { can, type PermissionContext } from "@/lib/permissions/map";
import type { AuditChange, AuditValue } from "./types";

const MONEY_KEY = /vnd$/i;
const MAX_TEXT = 200;

const lowerFirst = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

function plain(v: unknown): AuditValue | undefined {
  if (v === null) return null;
  if (typeof v === "string") return v.length > MAX_TEXT ? `${v.slice(0, MAX_TEXT)}…` : v;
  if (typeof v === "number" || typeof v === "boolean") return v;
  if (v === undefined) return undefined;
  const text = JSON.stringify(v);
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text;
}

/**
 * The old/new pairs in an entry's data. `oldX`/`newX` and `previousX`/`x` make one pair named `x`;
 * a lone `oldX` or `previousX` pairs with nothing ("no new value"). For `setting.changed` the pair
 * is named by the setting key.
 */
export function extractChanges(data: Record<string, unknown> | null): AuditChange[] {
  if (!data) return [];
  const out: AuditChange[] = [];
  const used = new Set<string>();
  const settingKey = typeof data.setting === "string" ? data.setting : null;
  for (const [key, raw] of Object.entries(data)) {
    const m = /^(old|previous)([A-Z].*)$/.exec(key);
    if (!m) continue;
    const field = lowerFirst(m[2]);
    const afterKey = m[1] === "old" ? `new${m[2]}` : field;
    used.add(key);
    const hasAfter = Object.hasOwn(data, afterKey);
    if (hasAfter) used.add(afterKey);
    out.push({
      field: field === "value" && settingKey ? settingKey : field,
      before: plain(raw) ?? null,
      after: hasAfter ? (plain(data[afterKey]) ?? null) : null,
      money: MONEY_KEY.test(field),
    });
  }
  // A `newX` with no old counterpart (a row created): shown with an empty "before".
  for (const [key, raw] of Object.entries(data)) {
    const m = /^new([A-Z].*)$/.exec(key);
    if (!m || used.has(key)) continue;
    const field = lowerFirst(m[1]);
    out.push({ field, before: null, after: plain(raw) ?? null, money: MONEY_KEY.test(field) });
  }
  return out;
}

/**
 * Who reads a restricted family's values, as the permission map says it. Promotion entries are
 * the owner's alone (migration 0079); the others follow their section's read permission.
 */
export function canReadAuditFamily(ctx: PermissionContext, family: AuditRestrictedCategory, branchId: string | null): boolean {
  switch (family) {
    case "tuition":
      return can(ctx, "read", "tuition", branchId);
    case "pay":
      return can(ctx, "read", "teacher_pay", branchId);
    case "commission":
      return can(ctx, "read", "commission", branchId);
    case "promotion":
      return ctx.role === "owner";
  }
}

export type MaskedChanges = { changes: AuditChange[]; masked: boolean; restricted: AuditRestrictedCategory | null };

/** The values of one entry as this caller may see them. `masked` = there were values and they are hidden. */
export function changesFor(
  ctx: PermissionContext,
  action: string,
  data: Record<string, unknown> | null,
  branchId: string | null,
): MaskedChanges {
  const restricted = auditActionCategory(action as AuditAction);
  const changes = extractChanges(data);
  if (restricted !== null && !canReadAuditFamily(ctx, restricted, branchId)) {
    return { changes: [], masked: changes.length > 0, restricted };
  }
  return { changes, masked: false, restricted };
}

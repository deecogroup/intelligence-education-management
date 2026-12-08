import "server-only";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { tenantSetting, type Tx } from "@/db";
import { writeAudit, type AuditRequest } from "@/lib/audit";
import { isForbiddenMetadataString } from "@/lib/audit/sanitize";
import { fail, ok, type ErrorCode, type Result } from "@/lib/errors";
import { authorize, can, type PermissionContext } from "@/lib/permissions/map";
import { effectiveValue, readStoredSettings, type StoredSetting } from "./read";
import {
  isSettingKey,
  parseSettingValue,
  sameSettingValue,
  SETTING_GROUPS,
  SETTING_KEYS,
  SETTING_RULES,
  settingDefault,
  TENANT_SETTINGS,
  type SettingDefinition,
  type SettingGroup,
  type SettingKey,
  type SettingValues,
} from "./registry";

// Settings → Center rules (issue #78, ADR 0013): the screen's read and the owner's save.
// Entry points (the page and the Server Action) call requireStaff() first, then these inside
// one withTenant transaction (ADR 0007). Both call authorize() themselves, so a ForbiddenError
// (403, audited by the entry point with auditForbidden) comes before anything is read.

/** One setting as the screen shows it. `definition` is the registry entry (type, range, options). */
export type CenterRule = {
  key: SettingKey;
  group: SettingGroup;
  definition: SettingDefinition;
  /** The effective value (the default when nothing valid is stored). */
  value: unknown;
  defaultValue: unknown;
  /** AC2: still the default (nothing stored, or the stored value equals it). */
  isDefault: boolean;
  /** The row's version for the save (ADR 0005 optimistic locking); null when nothing is stored. */
  version: number | null;
  /** When the stored value was last changed (ISO, UTC); null when nothing is stored. */
  updatedAt: string | null;
  /** A stored value the registry refuses (hand edit): the screen shows the default and a warning. */
  storedInvalid: boolean;
  /** No story reads it yet: the screen marks it "not applied yet". */
  inUse: boolean;
};

export type CenterRulesView = {
  /** Only the owner saves (AC6); branch managers get a read-only screen. */
  editable: boolean;
  /** Groups in screen order; groups without a visible setting are left out. */
  groups: { group: SettingGroup; rules: CenterRule[] }[];
};

function toRule(key: SettingKey, stored: StoredSetting | undefined): CenterRule {
  const definition: SettingDefinition = TENANT_SETTINGS[key];
  const { value, storedInvalid } = effectiveValue(key, stored);
  const defaultValue = settingDefault(key);
  return {
    key,
    group: definition.group,
    definition,
    value,
    defaultValue,
    isDefault: sameSettingValue(value, defaultValue),
    version: stored?.version ?? null,
    updatedAt: stored ? stored.updatedAt.toISOString() : null,
    storedInvalid,
    inUse: definition.usedBy.length > 0,
  };
}

/**
 * The Center rules screen (AC2, AC6). Owner: every setting, editable. Branch manager: the
 * settings marked `managerVisible`, read-only. Other roles: ForbiddenError (the section is
 * hidden for them; a direct request answers 403).
 */
export async function listCenterRules(tx: Tx, ctx: PermissionContext): Promise<CenterRulesView> {
  authorize(ctx, "read", "center_rules", null, { entity: { type: "tenant", id: ctx.tenantId } });
  const editable = can(ctx, "write", "center_rules");
  const stored = await readStoredSettings(tx);
  const keys = SETTING_KEYS.filter((k) => editable || TENANT_SETTINGS[k].managerVisible);
  const rules = keys.map((k) => toRule(k, stored.get(k)));
  return {
    editable,
    groups: SETTING_GROUPS.map((group) => ({ group, rules: rules.filter((r) => r.group === group) })).filter((g) => g.rules.length > 0),
  };
}

/** Most settings in one save (the screen saves one group at a time). */
export const CENTER_RULES_MAX_CHANGES = 40;

const changeSchema = z.union([
  z.strictObject({
    key: z.string().max(80),
    /** The version the screen loaded (null: nothing was stored). */
    version: z.int().min(1).nullable(),
    value: z.json(),
  }),
  z.strictObject({
    key: z.string().max(80),
    version: z.int().min(1).nullable(),
    /** Back to the default: the stored row is removed. */
    useDefault: z.literal(true),
  }),
]);

export const saveCenterRulesSchema = z.strictObject({
  changes: z.array(changeSchema).min(1).max(CENTER_RULES_MAX_CHANGES),
});
export type SaveCenterRulesInput = z.input<typeof saveCenterRulesSchema>;

export type CenterRulesSaved = {
  /** The changed settings as now stored; unchanged ones are left out (no audit entry either). */
  changed: CenterRule[];
};

export type SettingsDeps = { tx: Tx; request?: AuditRequest };

/** A value as it may appear in the audit entry, or undefined when it would be dropped. */
function auditable(value: unknown): unknown {
  const strings = Array.isArray(value) ? value : [value];
  return strings.some((v) => typeof v === "string" && isForbiddenMetadataString(v)) ? undefined : value;
}

/**
 * Saves the owner's changes to center rules in one transaction (AC3, AC4, AC6):
 *
 * - owner only (`center_rules.write`; RLS refuses everyone else too, 0015);
 * - each value validated by its registry type, then the cross-setting rules on the values as
 *   they would be stored; any failure refuses the whole save with field errors
 *   (`validation.invalid`, `fields[<setting key>] = settings.*`);
 * - optimistic locking per setting: `version` must be the stored row's (null when none), else
 *   `conflict.stale` with the stale keys as fields; saves of one center are serialised by a
 *   transaction-scoped advisory lock so the cross-setting rules see a stable state;
 * - a value equal to the default removes the row (the center follows the default again);
 * - one `setting.changed` audit entry per setting whose effective value changed.
 */
export async function saveCenterRules(deps: SettingsDeps, ctx: PermissionContext, raw: unknown): Promise<Result<CenterRulesSaved>> {
  authorize(ctx, "write", "center_rules", null, { entity: { type: "tenant", id: ctx.tenantId } });
  const parsed = saveCenterRulesSchema.safeParse(raw);
  if (!parsed.success) return fail("validation.invalid");
  const { tx } = deps;

  const fields: Record<string, ErrorCode> = {};
  const next = new Map<SettingKey, { version: number | null; value: unknown }>();
  for (const change of parsed.data.changes) {
    if (!isSettingKey(change.key)) {
      fields[change.key] = "settings.unknown_setting";
      continue;
    }
    if (next.has(change.key)) return fail("validation.invalid");
    if ("useDefault" in change) {
      next.set(change.key, { version: change.version, value: settingDefault(change.key) });
      continue;
    }
    const value = parseSettingValue(change.key, change.value);
    if (!value.ok) fields[change.key] = value.code;
    else next.set(change.key, { version: change.version, value: value.value });
  }
  if (Object.keys(fields).length > 0) return fail("validation.invalid", { fields });

  // One save at a time per center: the rules below compare settings across rows.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`tenant_setting:${ctx.tenantId}`}, 0))`);
  const stored = await readStoredSettings(tx);

  const stale: Record<string, ErrorCode> = {};
  for (const [key, change] of next) {
    if ((stored.get(key)?.version ?? null) !== change.version) stale[key] = "conflict.stale";
  }
  if (Object.keys(stale).length > 0) return fail("conflict.stale", { fields: stale });

  const before = Object.fromEntries(SETTING_KEYS.map((k) => [k, effectiveValue(k, stored.get(k)).value])) as unknown as SettingValues;
  const after = { ...before } as Record<SettingKey, unknown>;
  for (const [key, change] of next) after[key] = change.value;
  // Only rules that involve a setting being saved: a pair made invalid by a hand edit must not
  // block unrelated saves.
  for (const rule of SETTING_RULES) {
    if (rule.keys.some((k) => next.has(k)) && !rule.holds(after as unknown as SettingValues) && !fields[rule.field]) {
      fields[rule.field] = rule.code;
    }
  }
  if (Object.keys(fields).length > 0) return fail("validation.invalid", { fields });

  const changed: CenterRule[] = [];
  for (const [key, change] of next) {
    const row = stored.get(key);
    const oldValue = before[key];
    const toDefault = sameSettingValue(change.value, settingDefault(key));
    // Nothing to do when the effective value and the storage form stay the same.
    if (sameSettingValue(oldValue, change.value) && (toDefault ? row === undefined : row !== undefined && !effectiveValue(key, row).storedInvalid)) {
      continue;
    }
    const where = and(eq(tenantSetting.tenantId, ctx.tenantId), eq(tenantSetting.key, key), eq(tenantSetting.version, change.version ?? 0));
    let written: StoredSetting | undefined;
    if (toDefault) {
      if (row) {
        const gone = await tx.delete(tenantSetting).where(where).returning({ key: tenantSetting.key });
        if (gone.length === 0) return fail("conflict.stale", { fields: { [key]: "conflict.stale" } });
      }
    } else if (row) {
      const [r] = await tx
        .update(tenantSetting)
        .set({ value: change.value, updatedBy: ctx.userId, version: sql`${tenantSetting.version} + 1` })
        .where(where)
        .returning({ version: tenantSetting.version, updatedAt: tenantSetting.updatedAt });
      if (!r) return fail("conflict.stale", { fields: { [key]: "conflict.stale" } });
      written = { key, value: change.value, version: r.version, updatedAt: r.updatedAt };
    } else {
      const [r] = await tx
        .insert(tenantSetting)
        .values({ tenantId: ctx.tenantId, key, value: change.value, updatedBy: ctx.userId })
        .onConflictDoNothing()
        .returning({ version: tenantSetting.version, updatedAt: tenantSetting.updatedAt });
      if (!r) return fail("conflict.stale", { fields: { [key]: "conflict.stale" } });
      written = { key, value: change.value, version: r.version, updatedAt: r.updatedAt };
    }
    const rule = toRule(key, written);
    changed.push(rule);
    if (sameSettingValue(oldValue, change.value)) continue; // storage form only (e.g. an invalid row replaced by its default)
    const oldLogged = auditable(oldValue);
    const newLogged = auditable(change.value);
    const omitted = oldLogged === undefined || newLogged === undefined;
    await writeAudit(tx, {
      action: "setting.changed",
      entityType: "tenant_setting",
      entityId: key,
      metadata: {
        setting: key,
        ...(omitted ? { valuesOmitted: true } : { oldValue: oldLogged, newValue: newLogged }),
        wasDefault: sameSettingValue(oldValue, settingDefault(key)),
        isDefault: toDefault,
      },
      request: deps.request,
    });
  }
  return ok({ changed });
}

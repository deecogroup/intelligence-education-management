import "server-only";
import { and, eq, inArray, sql } from "drizzle-orm";
import { tenantSetting, type Tx } from "@/db";
import {
  parseSettingValue,
  SETTING_KEYS,
  settingDefault,
  type SettingKey,
  type SettingValue,
  type SettingValues,
} from "./registry";

// The single read path for tenant settings (issue #78, ADR 0013). Reads the transaction's own
// center (`app_current_tenant_id()`; RLS: staff, system and platform actors read every row of
// tenant_setting; the anonymous context, i.e. the portal, only PORTAL_READABLE_SETTING_KEYS,
// migration 0129), so it works in staff, portal and system contexts alike. A key that is not
// stored (or not readable in the context), or whose stored value does not pass the registry (only
// possible through a hand edit: saveCenterRules refuses it), reads as the default. The SQL readers raise 22023 on such a value instead, so a
// malformed setting is still noticed where the database enforces it.

/** One stored row as the settings screen needs it. */
export type StoredSetting = {
  key: SettingKey;
  value: unknown;
  version: number;
  updatedAt: Date;
};

/** The stored rows of `keys` (registered keys only) in the current tenant, without defaults applied. */
export async function readStoredSettings(
  tx: Tx,
  keys: readonly SettingKey[] = SETTING_KEYS,
): Promise<Map<SettingKey, StoredSetting>> {
  if (keys.length === 0) return new Map();
  const rows = await tx
    .select({
      key: tenantSetting.key,
      value: tenantSetting.value,
      version: tenantSetting.version,
      updatedAt: tenantSetting.updatedAt,
    })
    .from(tenantSetting)
    .where(
      and(
        eq(tenantSetting.tenantId, sql`app_current_tenant_id()`),
        inArray(tenantSetting.key, [...keys]),
      ),
    );
  return new Map(
    rows.map((r) => [
      r.key as SettingKey,
      {
        key: r.key as SettingKey,
        value: r.value,
        version: r.version,
        updatedAt: r.updatedAt,
      },
    ]),
  );
}

/** The effective value of a stored value: the parsed value, else the default. */
export function effectiveValue<K extends SettingKey>(
  key: K,
  stored: StoredSetting | undefined,
): { value: SettingValue<K>; storedInvalid: boolean } {
  if (stored === undefined)
    return { value: settingDefault(key), storedInvalid: false };
  const parsed = parseSettingValue(key, stored.value);
  return parsed.ok
    ? { value: parsed.value, storedInvalid: false }
    : { value: settingDefault(key), storedInvalid: true };
}

/**
 * The typed values of `keys` in the current tenant, defaults applied:
 *
 * ```ts
 * const s = await getTenantSettings(tx, ["payments.max_instalments", "payments.schedule_roles"]);
 * s["payments.max_instalments"]; // number
 * ```
 *
 * Call it inside the entry point's `withTenant` transaction (ADR 0007), once per request with
 * every key the request needs.
 */
export async function getTenantSettings<K extends SettingKey>(
  tx: Tx,
  keys: readonly K[],
): Promise<Pick<SettingValues, K>> {
  const stored = await readStoredSettings(tx, keys);
  const out = {} as Pick<SettingValues, K>;
  for (const key of keys)
    out[key] = effectiveValue(key, stored.get(key)).value as Pick<
      SettingValues,
      K
    >[K];
  return out;
}

/** One setting's typed value in the current tenant. */
export async function getTenantSetting<K extends SettingKey>(
  tx: Tx,
  key: K,
): Promise<SettingValue<K>> {
  return (await getTenantSettings(tx, [key]))[key] as SettingValue<K>;
}

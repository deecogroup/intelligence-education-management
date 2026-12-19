// No "server-only" marker (issue #161): the alerts job, run by the message worker under tsx outside Next, reads its
// thresholds here (the single read path). Importing it from client code still fails: it imports the database client.
import { and, eq, inArray, sql } from "drizzle-orm";
import { tenantSetting, type Tx } from "@/db";
import { env } from "@/lib/env";
import {
  parseSettingValue,
  PORTAL_READABLE_SETTING_KEYS,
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
//
// Outside production (DEPLOY_ENV, ADR 0009), asking for a key that is not in
// PORTAL_READABLE_SETTING_KEYS in the anonymous context (or one whose actor type does not resolve,
// as the RLS policy treats it) throws instead of silently reading the default (issue #417): such a
// read is a bug, since the database hides the stored value from that context. Production keeps
// the default so a missed case degrades instead of failing a family's page.

const PORTAL_READABLE: ReadonlySet<string> = new Set(PORTAL_READABLE_SETTING_KEYS);

/** Thrown outside production when the anonymous context asks for a setting it cannot read. */
export class SettingNotReadableError extends Error {
  constructor(readonly keys: readonly SettingKey[]) {
    super(
      `tenant settings not readable in the anonymous (portal) context: ${keys.join(", ")} ` +
        "(add the key to PORTAL_READABLE_SETTING_KEYS and app_setting_portal_readable(), or read it in a staff or system context)",
    );
    this.name = "SettingNotReadableError";
  }
}

async function assertReadableInContext(tx: Tx, keys: readonly SettingKey[]): Promise<void> {
  const hidden = keys.filter((k) => !PORTAL_READABLE.has(k));
  if (hidden.length === 0 || env().DEPLOY_ENV === "production") return;
  const [row] = (await tx.execute(
    sql`select coalesce(app_current_actor_type() <> 'anonymous', false) as visible`,
  )) as unknown as { visible: boolean }[];
  if (!row?.visible) throw new SettingNotReadableError(hidden);
}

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
  await assertReadableInContext(tx, keys);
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

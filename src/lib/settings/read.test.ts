import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Tx } from "@/db";
import { getTenantSetting, getTenantSettings, readStoredSettings, SettingNotReadableError } from "./read";
import { settingDefault } from "./registry";

// Issue #417: in the anonymous (portal) context, asking for a setting the database hides from it
// (not in PORTAL_READABLE_SETTING_KEYS, migration 0129) throws outside production instead of
// silently reading the default. The database side is tests/db/db-rule-hardening.test.ts.

const deployEnv = vi.hoisted(() => ({ value: "development" as string }));
vi.mock("@/lib/env", () => ({ env: () => ({ DEPLOY_ENV: deployEnv.value }) }));

/** A fake transaction: `execute` answers the actor probe, the select chain answers `stored`. */
function fakeTx(opts: { visible: boolean; stored?: { key: string; value: unknown }[] }) {
  const execute = vi.fn(async () => [{ visible: opts.visible }]);
  const where = vi.fn(async () =>
    (opts.stored ?? []).map((r) => ({ ...r, version: 1, updatedAt: new Date(0) })),
  );
  const select = vi.fn(() => ({ from: () => ({ where }) }));
  return { tx: { execute, select } as unknown as Tx, execute, select };
}

beforeEach(() => {
  deployEnv.value = "development";
});

describe("reading settings in the anonymous context (#417)", () => {
  it.each(["development", "test", "staging"])("throws for a non-portal key when DEPLOY_ENV=%s", async (value) => {
    deployEnv.value = value;
    const { tx, select } = fakeTx({ visible: false });
    await expect(getTenantSetting(tx, "pauses.max_days")).rejects.toBeInstanceOf(SettingNotReadableError);
    await expect(
      getTenantSettings(tx, ["absence.portal_max_days_ahead", "pauses.max_days"]),
    ).rejects.toThrow(/pauses\.max_days/);
    // Nothing is read once the request is refused.
    expect(select).not.toHaveBeenCalled();
  });

  it("names only the hidden keys", async () => {
    const { tx } = fakeTx({ visible: false });
    const err = await readStoredSettings(tx, ["portal.link_valid_days", "pauses.max_days", "pauses.extend_month_courses"]).catch(
      (e: unknown) => e,
    );
    expect(err).toBeInstanceOf(SettingNotReadableError);
    expect((err as SettingNotReadableError).keys).toEqual(["pauses.max_days", "pauses.extend_month_courses"]);
  });

  it("reads portal keys without probing the context", async () => {
    const { tx, execute } = fakeTx({ visible: false, stored: [{ key: "absence.portal_max_days_ahead", value: 30 }] });
    expect(await getTenantSetting(tx, "absence.portal_max_days_ahead")).toBe(30);
    expect(execute).not.toHaveBeenCalled();
  });

  it("in production, keeps the default and does not probe the context", async () => {
    deployEnv.value = "production";
    const { tx, execute } = fakeTx({ visible: false });
    expect(await getTenantSetting(tx, "pauses.max_days")).toBe(settingDefault("pauses.max_days"));
    expect(execute).not.toHaveBeenCalled();
  });

  it("staff, system and platform contexts read any key", async () => {
    const { tx, execute } = fakeTx({ visible: true, stored: [{ key: "pauses.max_days", value: 45 }] });
    expect(await getTenantSetting(tx, "pauses.max_days")).toBe(45);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

// Center rules (issue #78, ADR 0013, migration 0047): the settings registry agrees with the SQL
// readers (ranges, defaults, which keys exist), getTenantSettings reads only the transaction's
// center, and saveCenterRules lets only the owner change rules, validates them, locks
// optimistically and audits `setting.changed`. Service calls run as the APP role; the reader
// probes as the owner role (the readers are internal functions without EXECUTE for the app).
// Every case rolls back, so the seed stays intact.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import {
  MESSAGE_SEND_UNKNOWN_DEFAULTS,
  MESSAGE_SEND_UNKNOWN_SETTING,
  type StaffRole,
} from "@/db/schema";
import { withTenant } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import type { StaffContext } from "@/lib/auth/session";
import { ForbiddenError } from "@/lib/permissions/map";
import { getTenantSetting, getTenantSettings } from "@/lib/settings/read";
import {
  isSettingKey,
  parseSettingValue,
  isSupportSetting,
  SETTING_KEYS,
  SETTING_RULES,
  settingDefaults,
  TENANT_SETTINGS,
  type SettingDefinition,
  type SettingKey,
  type SettingValues,
} from "@/lib/settings/registry";
import { effectiveValue, readStoredSettings } from "@/lib/settings/read";
import {
  listCenterRules,
  listOwnerAlertSettings,
  saveCenterRules as saveRules,
} from "@/lib/settings/service";
import { SEED_CENTER_SETTINGS, SEED_SETTINGS, SEED_TENANTS, seedSettingsOf } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);

/** saveCenterRules as the screen calls it: each change carries the value it loaded (the one in effect now) unless the test says otherwise. */
async function saveCenterRules(
  deps: { tx: Tx },
  c: StaffContext,
  input: { changes: Record<string, unknown>[] },
) {
  const stored = await readStoredSettings(deps.tx);
  const changes = input.changes.map((ch) =>
    "loadedValue" in ch
      ? ch
      : {
          ...ch,
          loadedValue: isSettingKey(ch.key as string)
            ? effectiveValue(
                ch.key as SettingKey,
                stored.get(ch.key as SettingKey),
              ).value
            : null,
        },
  );
  return saveRules(deps, c, { changes } as never);
}

function ctx(role: StaffRole, t = A): StaffContext {
  const u = t.users.find((x) => x.role === role)!;
  return {
    actorType: "user",
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds,
  };
}

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

class Rollback extends Error {}
async function rolledBack<T>(
  c: RequestContext,
  fn: (tx: Tx) => Promise<T>,
  db: Db = app.db,
): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
const rows = async <T>(tx: Tx | Db, q: ReturnType<typeof sql>) =>
  (await tx.execute(q)) as unknown as T[];

/** Runs `q` in a savepoint; the SQLSTATE it raised, or null. */
async function sqlstate(
  tx: Tx,
  q: ReturnType<typeof sql>,
): Promise<string | null> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
    return null;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "unknown";
  }
}
const put = (tx: Tx, tenantId: string, key: string, value: unknown) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${tenantId}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);

const def = (k: SettingKey): SettingDefinition => TENANT_SETTINGS[k];

// ===== Agreement with the database ==============================================================

describe("registry and SQL readers agree (AC1)", () => {
  let sources: string;
  beforeAll(async () => {
    const r = await rows<{ src: string }>(
      owner.db,
      sql`select string_agg(p.prosrc, E'\n') as src from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public'`,
    );
    sources = r[0].src;
  });

  it("every app_setting_int call names a registered setting with the same default and range", () => {
    const calls: string[][] = [
      ...sources.matchAll(
        /app_setting_int\('([a-z0-9_.]+)',\s*(-?\d+),\s*(-?\d+),\s*(-?\d+)\)/g,
      ),
    ];
    expect(calls.length).toBeGreaterThan(0);
    // Readers outside SQL functions: the message sweeper calls app_setting_int from TypeScript
    // with these constants (src/lib/messaging/queue/sweep.ts, 0045).
    const { minutes, min: sweepMin, max: sweepMax } = MESSAGE_SEND_UNKNOWN_DEFAULTS;
    calls.push(["", MESSAGE_SEND_UNKNOWN_SETTING, String(minutes), String(sweepMin), String(sweepMax)]);
    const seen = new Set<string>();
    for (const [, key, dflt, min, max] of calls) {
      seen.add(key);
      expect(isSettingKey(key), key).toBe(true);
      const d = def(key as SettingKey);
      expect(d.db, key).toBe("app_setting_int");
      const range =
        d.kind === "minute_of_day"
          ? { min: 0, max: 1439 }
          : d.kind === "integer"
            ? { min: d.min, max: d.max }
            : null;
      expect(
        { default: Number(dflt), min: Number(min), max: Number(max) },
        key,
      ).toEqual({ default: d.default, ...range });
    }
    for (const k of SETTING_KEYS.filter((k) => def(k).db === "app_setting_int"))
      expect(seen.has(k), k).toBe(true);
  });

  it("every key a SQL function reads is registered as read by SQL, and every SQL-read key is read", () => {
    const literal = new Set(
      [
        ...sources.matchAll(
          /\.key = '([a-z0-9_.]+)'|app_payment_roles_setting\('([a-z0-9_.]+)'/g,
        ),
      ].map((m) => m[1] ?? m[2]),
    );
    expect(literal.size).toBeGreaterThan(0);
    for (const key of literal) {
      expect(isSettingKey(key), key).toBe(true);
      expect(def(key as SettingKey).db, key).toBe("sql");
    }
    for (const k of SETTING_KEYS.filter((k) => def(k).db === "sql"))
      expect(literal.has(k), k).toBe(true);
  });

  it("the SQL range messages match the registry ranges", () => {
    const msgs = [
      ...sources.matchAll(
        /tenant setting ([a-z0-9_.]+) must be a whole number from (\d+) to (\d+)/g,
      ),
    ];
    expect(msgs.length).toBeGreaterThan(0);
    for (const [, key, min, max] of msgs) {
      const d = def(key as SettingKey);
      expect(d.kind === "integer" && { min: d.min, max: d.max }, key).toEqual({
        min: Number(min),
        max: Number(max),
      });
    }
  });

  it("the SQL role defaults match the registry defaults", () => {
    const calls = [
      ...sources.matchAll(
        /app_payment_roles_setting\('([a-z0-9_.]+)',\s*ARRAY\[([^\]]*)\]/g,
      ),
    ];
    expect(calls.length).toBeGreaterThan(0);
    for (const [, key, list] of calls) {
      const roles = [...list.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
      expect(roles, key).toEqual([
        ...(def(key as SettingKey).default as readonly string[]),
      ]);
    }
  });

  // Behaviour: each value is stored, then the SQL reader runs; it must accept exactly what the
  // registry accepts (both directions).
  const ownerCtx: RequestContext = ctx("owner");
  async function probe(
    key: SettingKey,
    values: unknown[],
    call: ReturnType<typeof sql>,
    extra?: (tx: Tx) => Promise<void>,
  ) {
    return rolledBack(
      ownerCtx,
      async (tx) => {
        await extra?.(tx);
        const out: { value: unknown; db: boolean; registry: boolean }[] = [];
        for (const value of values) {
          await put(tx, A.id, key, value);
          const state = await sqlstate(tx, call);
          expect(
            state === null || state === "22023",
            `${key} ${JSON.stringify(value)}: ${state}`,
          ).toBe(true);
          out.push({
            value,
            db: state === null,
            registry: parseSettingValue(key, value).ok,
          });
        }
        return out;
      },
      owner.db,
    );
  }
  const agree = (r: { value: unknown; db: boolean; registry: boolean }[]) => {
    for (const x of r) expect(x.db, JSON.stringify(x.value)).toBe(x.registry);
  };

  it("payment role lists", async () => {
    const values = [
      [],
      ["owner"],
      ["sales", "owner"],
      ["owner", "branch_manager", "accountant", "sales"],
      ["teacher"],
      ["hr", "owner"],
      "owner",
      [1],
    ];
    for (const key of [
      "payments.record_roles",
      "payments.void_roles",
      "payments.void_own_same_day_roles",
      "payments.schedule_roles",
      "refunds.approve_roles",
      "refunds.record_roles",
    ] as const) {
      agree(
        await probe(
          key,
          values,
          sql`select app_payment_roles_setting(${key}, array['owner'])`,
        ),
      );
      // A role listed twice: the registry refuses it (the screen cannot produce it). The reader
      // function accepts it as it does any list of known roles, so this is the one place the
      // registry is deliberately stricter than the database (never looser).
      const [dup] = await probe(
        key,
        [["owner", "owner"]],
        sql`select app_payment_roles_setting(${key}, array['owner'])`,
      );
      expect(dup).toMatchObject({ db: true, registry: false });
    }
  });

  it("discounts.request_roles (0151, 0158): the payment role reader, without the accountant in the options", async () => {
    // #487: the registry offers owner, branch manager and sales only. The reader still accepts any
    // known tuition role (it is app_payment_roles_setting), and app_discount_request_may_propose
    // ignores an accountant in the list (tests/db/manual-discounts.test.ts), so a list naming the
    // accountant is the one value where the registry is stricter than the reader (never looser).
    const key = "discounts.request_roles";
    const call = sql`select app_payment_roles_setting(${key}, array['owner'])`;
    agree(await probe(key, [[], ["owner"], ["sales", "owner"], ["owner", "branch_manager", "sales"], ["teacher"], ["hr", "owner"], "owner", [1]], call));
    const stricter = await probe(key, [["accountant"], ["owner", "branch_manager", "accountant", "sales"], ["owner", "owner"]], call);
    for (const r of stricter) expect(r, JSON.stringify(r.value)).toMatchObject({ db: true, registry: false });
  });

  it("discounts.allow_self_approval (JSON boolean, 0158)", async () => {
    agree(
      await probe(
        "discounts.allow_self_approval",
        [true, false, "true", 1, 0, null, [], {}],
        sql`select app_discount_allow_self_approval()`,
      ),
    );
  });

  it("refunds.approval_required, refunds.allow_self_approval and portal.students_see_payments (JSON booleans, 0050)", async () => {
    const values = [true, false, "true", 1, 0, null, [], {}];
    agree(
      await probe(
        "refunds.approval_required",
        values,
        sql`select app_refund_approval_required()`,
      ),
    );
    agree(
      await probe(
        "refunds.allow_self_approval",
        values,
        sql`select app_refund_allow_self_approval()`,
      ),
    );
    agree(
      await probe(
        "portal.students_see_payments",
        values,
        sql`select app_portal_students_see_payments()`,
      ),
    );
  });

  it("payments.overdue_blocks_enrolment (JSON boolean, 0056)", async () => {
    agree(
      await probe(
        "payments.overdue_blocks_enrolment",
        [true, false, "true", 1, 0, null, [], {}],
        sql`select app_overdue_blocks_enrolment()`,
      ),
    );
  });

  it("pauses.extend_month_courses and promotions.early_renewal_sessions_left (0176)", async () => {
    agree(await probe("pauses.extend_month_courses", [true, false, "true", 1, 0, null, [], {}], sql`select app_pause_extend_month_courses()`));
    agree(await probe("promotions.early_renewal_sessions_left", [null, 1, 3, 50, 0, 51, -1, 2.5, "3", true, []], sql`select app_early_renewal_sessions_left()`));
  });

  it("makeup.credit_for_excused, makeup.credit_valid_days and makeup.max_credits_held (0082)", async () => {
    agree(
      await probe(
        "makeup.credit_for_excused",
        [true, false, "true", 1, 0, null, [], {}],
        sql`select app_makeup_credit_for_excused()`,
      ),
    );
    agree(
      await probe(
        "makeup.credit_valid_days",
        [1, 30, 730, null, 0, 731, -1, 1.5, "30", true],
        sql`select app_makeup_credit_valid_days()`,
      ),
    );
    agree(
      await probe(
        "makeup.max_credits_held",
        [1, 5, 50, null, 0, 51, 2.5, "3", false],
        sql`select app_makeup_max_credits_held()`,
      ),
    );
  });

  // These three (0055) never raise: two run inside row policies and one inside the accrual job,
  // where an error would refuse every read or stall the tenant's accrual. A value the registry
  // accepts reads as itself; any other value reads as the registry default.
  it("sales.targets_branch_manager_edit, commission.sales_see_rules (JSON booleans) and commission.refund_reversal (0055): invalid reads as the default", async () => {
    const booleans = [true, false, "true", 1, 0, null, [], {}];
    const cases = [
      { key: "sales.targets_branch_manager_edit", values: booleans, fn: "app_sales_targets_branch_manager_edit" },
      { key: "commission.sales_see_rules", values: booleans, fn: "app_commission_sales_see_rules" },
      {
        key: "commission.refund_reversal",
        values: ["proportional", "none", "full", "NONE", true, 1, null, ["none"]],
        fn: "app_commission_refund_reversal",
      },
    ] as const;
    // refund_reversal has no EXECUTE for the app role (definer-internal): read as the owner role.
    const r = await rolledBack(
      ownerCtx,
      async (tx) => {
        const out: { key: string; value: unknown; got: unknown; want: unknown }[] = [];
        for (const c of cases) {
          for (const value of c.values) {
            await put(tx, A.id, c.key, value);
            const [row] = await rows<{ v: unknown }>(tx, sql`select ${sql.identifier(c.fn)}() as v`);
            const parsed = parseSettingValue(c.key, value);
            out.push({ key: c.key, value, got: row.v, want: parsed.ok ? parsed.value : def(c.key).default });
          }
        }
        return out;
      },
      owner.db,
    );
    expect(r.length).toBe(24);
    for (const x of r) expect(x.got, `${x.key} ${JSON.stringify(x.value)}`).toEqual(x.want);
  });

  // 0157 (#414): who besides the owner sees the per-person breakdown of the pay and commission
  // report. Read inside the report functions, as the caller (EXECUTE for the app role); never
  // raise. A value the registry accepts reads as itself (as a set of roles); anything else reads
  // as the registry default.
  it("pay.report_people_roles and commission.report_people_roles (0157): invalid reads as the default", async () => {
    const values = [
      [],
      ["hr"],
      ["accountant", "branch_manager"],
      ["branch_manager", "accountant", "hr"],
      ["owner"],
      ["sales"],
      ["hr", "hr"],
      "hr",
      null,
      [1],
      {},
    ];
    const cases = [
      { key: "pay.report_people_roles", fn: "app_pay_report_people_roles" },
      { key: "commission.report_people_roles", fn: "app_commission_report_people_roles" },
    ] as const;
    const r = await rolledBack(ownerCtx, async (tx) => {
      const out: { key: string; value: unknown; got: string[]; want: string[] }[] = [];
      for (const c of cases) {
        for (const value of values) {
          await put(tx, A.id, c.key, value);
          const [row] = await rows<{ v: string[] }>(tx, sql`select ${sql.identifier(c.fn)}() as v`);
          const parsed = parseSettingValue(c.key, value);
          const want = (parsed.ok ? parsed.value : def(c.key).default) as readonly string[];
          out.push({ key: c.key, value, got: [...row.v].sort(), want: [...want].sort() });
        }
      }
      return out;
    });
    expect(r.length).toBe(22);
    for (const x of r) expect(x.got, `${x.key} ${JSON.stringify(x.value)}`).toEqual(x.want);
    // Default: the readers of each section (the commission one never names HR).
    expect(def("pay.report_people_roles").default).toEqual(["branch_manager", "accountant", "hr"]);
    expect(def("commission.report_people_roles").default).toEqual(["branch_manager", "accountant"]);
  });

  // 0177 (#159): who besides the owner sees the costs and the teaching margin; anything invalid closes it.
  it("reports.teaching_margin_roles (0177): nobody by default; invalid reads as the default", async () => {
    const key = "reports.teaching_margin_roles";
    const values = [[], ["accountant"], ["accountant", "branch_manager"], ["hr"], ["owner"], ["accountant", "sales"], ["accountant", "accountant"], "accountant", null, [1], {}];
    const r = await rolledBack(ownerCtx, async (tx) => {
      const out: { value: unknown; got: string[]; want: string[] }[] = [];
      for (const value of values) {
        await put(tx, A.id, key, value);
        const [row] = await rows<{ v: string[] }>(tx, sql`select app_teaching_margin_roles() as v`);
        const parsed = parseSettingValue(key, value);
        out.push({ value, got: [...row.v].sort(), want: [...((parsed.ok ? parsed.value : def(key).default) as readonly string[])].sort() });
      }
      return out;
    });
    expect(r.length).toBe(11);
    for (const x of r) expect(x.got, JSON.stringify(x.value)).toEqual(x.want);
    expect(def(key).default).toEqual([]);
  });

  // 0149 (#149): the reward job's readers, definer-internal like refund_reversal (read as the owner
  // role). A value the registry accepts reads as itself; anything else reads as the registry default.
  it("referrals.reward_kind, reward_discount_vnd and reward_valid_days (0149): invalid reads as the default", async () => {
    const cases = [
      { key: "referrals.reward_kind", values: ["gift", "discount", "voucher", "GIFT", true, 1, null, ["gift"]], fn: "app_referral_reward_kind" },
      {
        key: "referrals.reward_discount_vnd",
        values: [1000, 200000, 100000000, 999, 100000001, 1500.5, "200000", null, true],
        fn: "app_referral_reward_discount_vnd",
      },
      { key: "referrals.reward_valid_days", values: [7, 180, 730, 6, 731, 30.5, "30", null], fn: "app_referral_reward_valid_days" },
    ] as const;
    const r = await rolledBack(
      ownerCtx,
      async (tx) => {
        const out: { key: string; value: unknown; got: unknown; want: unknown }[] = [];
        for (const c of cases) {
          for (const value of c.values) {
            await put(tx, A.id, c.key, value);
            const [row] = await rows<{ v: unknown }>(tx, sql`select ${sql.identifier(c.fn)}()::text as v`);
            const parsed = parseSettingValue(c.key, value);
            out.push({ key: c.key, value, got: row.v, want: String(parsed.ok ? parsed.value : def(c.key).default) });
          }
        }
        return out;
      },
      owner.db,
    );
    expect(r.length).toBe(25);
    for (const x of r) expect(x.got, `${x.key} ${JSON.stringify(x.value)}`).toEqual(x.want);
  });

  it("payments.backdate_note_days", async () => {
    agree(
      await probe(
        "payments.backdate_note_days",
        [0, 30, 3650, -1, 3651, 1.5, "30", true],
        sql`select app_payment_backdate_note_days()`,
      ),
    );
  });

  it("messaging.payment_reminder_days_before (0136, the payment reminder job)", async () => {
    agree(
      await probe(
        "messaging.payment_reminder_days_before",
        [[14, 7, 3], [3, 14, 7], [], [1], [60], [1, 2, 3, 4, 5], [7.0], [0], [61], [3, 3], [1, 2, 3, 4, 5, 6], [1.5], ["7"], [null], 7, "14", true, {}],
        sql`select app_payment_reminder_offsets()`,
      ),
    );
  });

  it("money.rounding_unit_vnd and money.rounding_mode (0087, hourly pay lines)", async () => {
    agree(
      await probe(
        "money.rounding_unit_vnd",
        [1, 100, 500, 1000, 1.0, 0, 10, 250, 1.5, "100", true, [], {}],
        sql`select app_vnd_rounding_unit()`,
      ),
    );
    agree(
      await probe(
        "money.rounding_mode",
        ["nearest", "up", "down", "NEAREST", "", 1, true, ["up"], {}],
        sql`select app_vnd_rounding_mode()`,
      ),
    );
  });

  it("students.code_prefix", async () => {
    const values = [
      "HV",
      "A",
      "hv-2026",
      "X.Y_Z",
      "ABCDEFGHIJ",
      "",
      "-HV",
      "HV 1",
      "ABCDEFGHIJK",
      "Học",
      12,
    ];
    agree(
      await probe(
        "students.code_prefix",
        values,
        sql`select app_next_student_codes(1)`,
      ),
    );
  });

  it("payments.receipt_number_format and _reset, together", async () => {
    const cases: [string, string][] = [
      ["{branch}-{yyyy}-{seq:5}", "yearly"],
      ["PT/{branch}/{seq}/{yy}", "yearly"],
      ["Số {branch}-{yy}-{seq}", "yearly"], // non-ASCII literal: the database accepts it, the registry is stricter
      // non-ASCII next to {branch}: combining and spacing marks that [[:alnum:]] may count
      ["\u0e31{branch}-{yy}-{seq}", "yearly"],
      ["{branch}\u0e31-{yy}-{seq}", "yearly"],
      ["\u0903{branch}-{yy}-{seq}", "yearly"],
      ["{branch}\u0903-{yy}-{seq}", "yearly"],
      ["\u0301{branch}-{yy}-{seq}", "yearly"],
      ["{branch}\u00e9-{yy}-{seq}", "yearly"],
      ["{branch}-{seq:6}", "never"],
      ["{branch}-{yyyy}-{seq:5}", "never"],
      ["{branch}-{seq:6}", "yearly"],
      ["{branch}{yy}{seq}", "yearly"],
      ["X{branch}-{yy}-{seq}", "yearly"],
      ["{branch}-{yy}-{seq}-{seq}", "yearly"],
      ["{branch}-{yy}-{seq:0}", "yearly"],
      ["{branch}-{yy}-{month}-{seq}", "yearly"],
      [`{branch}-{yy}-${"x".repeat(30)}-{seq}`, "yearly"],
    ];
    for (const [format, reset] of cases) {
      const r = await rolledBack(
        ownerCtx,
        async (tx) => {
          await put(tx, A.id, "payments.receipt_number_reset", reset);
          await put(tx, A.id, "payments.receipt_number_format", format);
          return sqlstate(tx, sql`select app_receipt_number(${B1}, now())`);
        },
        owner.db,
      );
      const values = {
        ...settingDefaults(),
        "payments.receipt_number_format": format,
        "payments.receipt_number_reset": reset,
      } as SettingValues;
      const registry =
        parseSettingValue("payments.receipt_number_format", format).ok &&
        SETTING_RULES.filter((rule) =>
          rule.keys.includes("payments.receipt_number_format"),
        ).every((rule) => rule.holds(values));
      expect(r === null || r === "22023", `${format} ${reset}: ${r}`).toBe(
        true,
      );
      // The registry may be stricter than the database, never looser: whatever it accepts, the
      // database accepts too (otherwise every app_record_payment would raise 22023).
      if (registry) expect(r, `${format} / ${reset}`).toBe(null);
    }
  });

  it("app_setting_int keys refuse what the registry refuses", async () => {
    for (const key of SETTING_KEYS.filter(
      (k) => def(k).db === "app_setting_int",
    )) {
      const d = def(key);
      const [min, max] = d.kind === "integer" ? [d.min, d.max] : [0, 1439];
      agree(
        await probe(
          key,
          [min, max, min - 1, max + 1, 1.5, "1"],
          sql`select app_setting_int(${key}, 0, ${min}, ${max})`,
        ),
      );
    }
  });

  it("the seed stores registered, valid settings only", () => {
    for (const [key, value] of [SEED_SETTINGS, ...Object.values(SEED_CENTER_SETTINGS)].flatMap((s) => Object.entries(s))) {
      expect(isSettingKey(key), key).toBe(true);
      expect(parseSettingValue(key as SettingKey, value).ok, key).toBe(true);
    }
  });
});

// ===== Reading ===================================================================================

describe("getTenantSettings", () => {
  it("typed values with defaults; a malformed stored value reads as the default", async () => {
    const r = await rolledBack(ctx("owner"), async (tx) => {
      const before = await getTenantSettings(tx, [
        "payments.max_instalments",
        "makeup.credit_valid_days",
        "payments.void_roles",
      ]);
      await put(tx, A.id, "payments.max_instalments", 3);
      await put(tx, A.id, "payments.void_roles", ["owner", "teacher"]);
      const after = await getTenantSettings(tx, [
        "payments.max_instalments",
        "payments.void_roles",
      ]);
      return { before, after };
    });
    expect(r.before).toEqual({
      "payments.max_instalments": 6,
      "makeup.credit_valid_days": 90,
      "payments.void_roles": ["owner", "branch_manager", "accountant"],
    });
    expect(r.after).toEqual({
      "payments.max_instalments": 3,
      "payments.void_roles": ["owner", "branch_manager", "accountant"],
    });
  });

  it("reads only the transaction's center, in every context", async () => {
    // Center B stores a value; center A's staff and portal-less contexts still see A's default.
    const r = await rolledBack(ctx("owner", B), async (tx) => {
      await put(tx, B.id, "portal.link_valid_days", 3);
      return getTenantSetting(tx, "portal.link_valid_days");
    });
    expect(r).toBe(3);
    for (const role of ["owner", "teacher", "hr"] as const) {
      expect(
        await rolledBack(ctx(role), (tx) =>
          getTenantSetting(tx, "portal.link_valid_days"),
        ),
        role,
      ).toBe(7);
    }
    const system: RequestContext = {
      actorType: "system",
      tenantId: A.id,
      userId: null,
      role: null,
      branchIds: [],
    };
    expect(
      await rolledBack(system, (tx) =>
        getTenantSetting(tx, "makeup.credit_valid_days"),
      ),
    ).toBe(90);
  });
});

// ===== The screen ================================================================================

describe("listOwnerAlertSettings (#161)", () => {
  it("owner: the owner_alerts group only, editable, all at their defaults; every other role is refused", async () => {
    const view = await rolledBack(ctx("owner"), (tx) => listOwnerAlertSettings(tx, ctx("owner")));
    expect(view.editable).toBe(true);
    expect(view.groups.map((g) => g.group)).toEqual(["owner_alerts"]);
    expect(view.groups[0].rules.map((r) => r.key).sort()).toEqual(SETTING_KEYS.filter((k) => TENANT_SETTINGS[k].group === "owner_alerts").sort());
    expect(view.groups[0].rules.every((r) => r.isDefault && r.inUse)).toBe(true);
    for (const role of ["branch_manager", "accountant", "sales", "hr", "teacher"] as const) {
      await expect(rolledBack(ctx(role), (tx) => listOwnerAlertSettings(tx, ctx(role))), role).rejects.toBeInstanceOf(ForbiddenError);
    }
  });
});

describe("listCenterRules (AC2, AC6)", () => {
  it("owner: every setting, grouped, with value, default flag and version", async () => {
    const view = await rolledBack(ctx("owner"), (tx) =>
      listCenterRules(tx, ctx("owner")),
    );
    expect(view.editable).toBe(true);
    expect(view.groups.map((g) => g.group)).toEqual([
      "messages",
      "tuition",
      "schedule",
      "student_care",
      // Slice D's lead settings (#75): stages and assignment mode.
      "sales",
      "portal",
    ]);
    const all = view.groups.flatMap((g) => g.rules);
    // The alert settings (#161) and the weekly summary (#162) have their own screens, Settings → Cảnh báo and Báo cáo tuần.
    expect(all.map((r) => r.key).sort()).toEqual([...SETTING_KEYS].filter((k) => !["owner_alerts", "weekly_summary"].includes(TENANT_SETTINGS[k].group) && !isSupportSetting(k)).sort());
    const byKey = new Map(all.map((r) => [r.key, r]));
    // Seeded: the travel buffer equals its default (stored row), make-up credits changed.
    // The clash check (#100) uses the travel buffer.
    expect(byKey.get("schedule.travel_buffer_minutes")).toMatchObject({
      value: 30,
      isDefault: true,
      version: 1,
      inUse: true,
    });
    expect(byKey.get("makeup.credit_valid_days")).toMatchObject({
      value: 90,
      defaultValue: null,
      isDefault: false,
      version: 1,
    });
    expect(byKey.get("payments.max_instalments")).toMatchObject({
      value: 6,
      isDefault: true,
      version: null,
      updatedAt: null,
      inUse: true,
    });
  });

  it("branch manager: read-only; other roles: refused", async () => {
    const view = await rolledBack(ctx("branch_manager"), (tx) =>
      listCenterRules(tx, ctx("branch_manager")),
    );
    expect(view.editable).toBe(false);
    expect(view.groups.flatMap((g) => g.rules).length).toBe(
      SETTING_KEYS.filter((k) => def(k).managerVisible).length,
    );
    for (const role of ["accountant", "hr", "sales", "teacher"] as const) {
      await expect(
        rolledBack(ctx(role), (tx) => listCenterRules(tx, ctx(role))),
        role,
      ).rejects.toBeInstanceOf(ForbiddenError);
    }
  });

  it("flags a stored value the registry refuses", async () => {
    const view = await rolledBack(ctx("owner"), async (tx) => {
      await put(tx, A.id, "payments.backdate_note_days", "thirty");
      return listCenterRules(tx, ctx("owner"));
    });
    expect(
      view.groups
        .flatMap((g) => g.rules)
        .find((r) => r.key === "payments.backdate_note_days"),
    ).toMatchObject({
      value: 30,
      storedInvalid: true,
      version: 1,
    });
  });
});

// ===== Saving ====================================================================================

const settingAudits = (tx: Tx) =>
  rows<{
    entity_id: string;
    branch_id: string | null;
    actor_user_id: string | null;
    data: Record<string, unknown>;
  }>(
    tx,
    sql`select entity_id, branch_id, actor_user_id, data from audit_log
         where action = 'setting.changed' and entity_type = 'tenant_setting' order by id`,
  );

describe("saveCenterRules (AC3, AC4, AC6)", () => {
  const o = ctx("owner");

  it("owner changes a value, changes it again with the new version, then goes back to the default; each audited", async () => {
    const r = await rolledBack(o, async (tx) => {
      const first = await saveCenterRules({ tx }, o, {
        changes: [
          { key: "payments.backdate_note_days", version: null, value: 10 },
        ],
      });
      const row1 = await rows<{
        value: number;
        version: number;
        updated_by: string;
      }>(
        tx,
        sql`select value, version, updated_by from tenant_setting where key = 'payments.backdate_note_days'`,
      );
      const read = await getTenantSetting(tx, "payments.backdate_note_days");
      const stale = await saveCenterRules({ tx }, o, {
        changes: [
          { key: "payments.backdate_note_days", version: null, value: 12 },
        ],
      });
      const second = await saveCenterRules({ tx }, o, {
        changes: [
          { key: "payments.backdate_note_days", version: 1, value: 12 },
        ],
      });
      const back = await saveCenterRules({ tx }, o, {
        changes: [
          { key: "payments.backdate_note_days", version: 2, useDefault: true },
        ],
      });
      const gone = await rows(
        tx,
        sql`select 1 from tenant_setting where key = 'payments.backdate_note_days'`,
      );
      return {
        first,
        row1,
        read,
        stale,
        second,
        back,
        gone,
        audits: await settingAudits(tx),
      };
    });
    expect(r.first).toMatchObject({
      ok: true,
      data: {
        changed: [
          {
            key: "payments.backdate_note_days",
            value: 10,
            isDefault: false,
            version: 1,
          },
        ],
      },
    });
    expect(r.row1).toEqual([{ value: 10, version: 1, updated_by: o.userId }]);
    expect(r.read).toBe(10);
    expect(r.stale).toEqual({
      ok: false,
      error: {
        code: "conflict.stale",
        fields: { "payments.backdate_note_days": "conflict.stale" },
      },
    });
    expect(r.second).toMatchObject({
      ok: true,
      data: { changed: [{ value: 12, version: 2 }] },
    });
    expect(r.back).toMatchObject({
      ok: true,
      data: { changed: [{ value: 30, isDefault: true, version: null }] },
    });
    expect(r.gone).toEqual([]);
    expect(r.audits).toEqual([
      {
        entity_id: "payments.backdate_note_days",
        branch_id: null,
        actor_user_id: o.userId,
        data: {
          setting: "payments.backdate_note_days",
          oldValue: 30,
          newValue: 10,
          wasDefault: true,
          isDefault: false,
        },
      },
      {
        entity_id: "payments.backdate_note_days",
        branch_id: null,
        actor_user_id: o.userId,
        data: {
          setting: "payments.backdate_note_days",
          oldValue: 10,
          newValue: 12,
          wasDefault: false,
          isDefault: false,
        },
      },
      {
        entity_id: "payments.backdate_note_days",
        branch_id: null,
        actor_user_id: o.userId,
        data: {
          setting: "payments.backdate_note_days",
          oldValue: 12,
          newValue: 30,
          wasDefault: false,
          isDefault: true,
        },
      },
    ]);
  });

  it("lessons left N (#638, criterion 9): each change of N writes one setting.changed entry; empty goes back to not set; a branch manager is refused", async () => {
    const key = "promotions.early_renewal_sessions_left";
    const r = await rolledBack(o, async (tx) => {
      const set3 = await saveCenterRules({ tx }, o, { changes: [{ key, version: null, value: 3 }] });
      const set5 = await saveCenterRules({ tx }, o, { changes: [{ key, version: 1, value: 5 }] });
      const same = await saveCenterRules({ tx }, o, { changes: [{ key, version: 2, value: 5 }] });
      const refused = [] as unknown[];
      for (const value of [60, 0, 2.5, "3"])
        refused.push(await saveCenterRules({ tx }, o, { changes: [{ key, version: 2, value }] }));
      const cleared = await saveCenterRules({ tx }, o, { changes: [{ key, version: 2, value: null }] });
      const left = await rows(tx, sql`select 1 from tenant_setting where key = ${key}`);
      const audits = (await settingAudits(tx)).filter((a) => a.entity_id === key);
      return { set3, set5, same, refused, cleared, left, audits };
    });
    expect(r.set3.ok && r.set5.ok && r.same.ok && r.cleared.ok).toBe(true);
    for (const x of r.refused as { ok: boolean; error?: { fields?: Record<string, string> } }[]) {
      expect(x.ok).toBe(false);
      expect(Object.keys(x.error?.fields ?? {})).toEqual([key]);
    }
    expect(r.left).toEqual([]);
    // 3 changes (null to 3, 3 to 5, 5 to not set); the unchanged save and the refused ones write nothing.
    expect(r.audits).toHaveLength(3);
    expect(r.audits.map((a) => [a.data.oldValue, a.data.newValue])).toEqual([[null, 3], [3, 5], [5, null]]);
    expect(r.audits.every((a) => a.actor_user_id === o.userId)).toBe(true);
    const m = ctx("branch_manager");
    await expect(
      rolledBack(m, (tx) => saveCenterRules({ tx }, m, { changes: [{ key, version: null, value: 3 }] })),
    ).rejects.toBeInstanceOf(ForbiddenError);
    // The manager sees it read-only; the screen lists it in the sales group.
    const view = await rolledBack(m, (tx) => listCenterRules(tx, m));
    const sales = view.groups.find((g) => g.group === "sales")!;
    expect(sales.rules.map((x) => x.key)).toContain(key);
  });

  it("saves a group at once: lists, booleans, nullables; an unchanged value is neither written nor audited", async () => {
    const r = await rolledBack(o, async (tx) => {
      const saved = await saveCenterRules({ tx }, o, {
        changes: [
          {
            key: "messaging.payment_reminder_days_before",
            version: null,
            value: [3, 10],
          },
          { key: "makeup.credit_valid_days", version: 1, value: null },
          { key: "portal.students_see_payments", version: null, value: false },
          { key: "schedule.travel_buffer_minutes", version: 1, value: 30 },
        ],
      });
      return {
        saved,
        audits: await settingAudits(tx),
        values: await getTenantSettings(tx, [
          "messaging.payment_reminder_days_before",
          "makeup.credit_valid_days",
          "portal.students_see_payments",
        ]),
      };
    });
    expect(r.saved.ok).toBe(true);
    expect(r.values).toEqual({
      "messaging.payment_reminder_days_before": [10, 3],
      "makeup.credit_valid_days": null,
      "portal.students_see_payments": false,
    });
    expect(
      r.audits.map((a) => [a.entity_id, a.data.oldValue, a.data.newValue]),
    ).toEqual([
      ["messaging.payment_reminder_days_before", [14, 7, 3], [10, 3]],
      ["makeup.credit_valid_days", 90, null],
      ["portal.students_see_payments", true, false],
    ]);
  });

  it("refuses invalid values with a field error each, and writes nothing (AC4)", async () => {
    const r = await rolledBack(o, async (tx) => {
      const results = [
        await saveCenterRules({ tx }, o, {
          changes: [
            {
              key: "messaging.quiet_hours_end_minute",
              version: null,
              value: 1260,
            },
          ],
        }),
        await saveCenterRules({ tx }, o, {
          changes: [
            { key: "payments.overdue_grace_days", version: null, value: -1 },
            {
              key: "payments.record_roles",
              version: null,
              value: ["owner", "teacher"],
            },
            { key: "no.such_setting", version: null, value: 1 },
          ],
        }),
        await saveCenterRules({ tx }, o, {
          changes: [
            {
              key: "payments.receipt_number_reset",
              version: null,
              value: "never",
            },
          ],
        }),
        await saveCenterRules({ tx }, o, {
          changes: [
            { key: "payments.overdue_grace_days", version: null, value: 10 },
          ],
        }),
        await saveCenterRules({ tx }, o, { changes: [] }),
        await saveCenterRules({ tx }, o, {
          changes: [
            {
              key: "portal.link_valid_days",
              version: null,
              value: 3,
              tenantId: B.id,
            },
          ],
        }),
        await saveCenterRules({ tx }, o, {
          changes: [
            { key: "portal.link_valid_days", version: null, value: 3 },
            { key: "portal.link_valid_days", version: null, value: 4 },
          ],
        }),
      ];
      return {
        results,
        n: (await rows(tx, sql`select 1 from tenant_setting`)).length,
        audits: await settingAudits(tx),
      };
    });
    expect(r.results.map((x) => (x.ok ? "ok" : x.error))).toEqual([
      {
        code: "validation.invalid",
        fields: {
          "messaging.quiet_hours_end_minute": "settings.quiet_hours_equal",
        },
      },
      {
        code: "validation.invalid",
        fields: {
          "payments.overdue_grace_days": "settings.out_of_range",
          "payments.record_roles": "settings.list_invalid",
          "no.such_setting": "settings.unknown_setting",
        },
      },
      {
        code: "validation.invalid",
        fields: {
          "payments.receipt_number_format": "settings.receipt_format_year",
        },
      },
      {
        code: "validation.invalid",
        fields: {
          "payments.overdue_escalate_days": "settings.escalate_before_grace",
        },
      },
      { code: "validation.invalid" },
      { code: "validation.invalid" },
      { code: "validation.invalid" },
    ]);
    expect(r.n).toBe(Object.keys(seedSettingsOf(A)).length);
    expect(r.audits).toEqual([]);
  });

  it("a pair that is valid together is saved together (receipt numbers that never restart)", async () => {
    const r = await rolledBack(o, async (tx) => {
      const saved = await saveCenterRules({ tx }, o, {
        changes: [
          {
            key: "payments.receipt_number_reset",
            version: null,
            value: "never",
          },
          {
            key: "payments.receipt_number_format",
            version: null,
            value: "PT {branch}-{seq:6}",
          },
        ],
      });
      return { saved, audits: await settingAudits(tx) };
    });
    expect(r.saved.ok).toBe(true);
    // A format with a space cannot go into audit metadata (sanitiser): values are left out.
    expect(r.audits.map((a) => a.data)).toEqual([
      {
        setting: "payments.receipt_number_reset",
        oldValue: "yearly",
        newValue: "never",
        wasDefault: true,
        isDefault: false,
      },
      {
        setting: "payments.receipt_number_format",
        valuesOmitted: true,
        wasDefault: true,
        isDefault: false,
      },
    ]);
  });

  it("an unknown key such as __proto__ is refused as an ordinary key", async () => {
    const r = await rolledBack(o, (tx) =>
      saveCenterRules({ tx }, o, {
        changes: [{ key: "__proto__", version: null, value: 1 }],
      }),
    );
    expect(r.ok).toBe(false);
    const fields = (r as { error: { fields: Record<string, string> } }).error
      .fields;
    expect(Object.keys(fields)).toEqual(["__proto__"]);
    expect(Object.getOwnPropertyDescriptor(fields, "__proto__")?.value).toBe(
      "settings.unknown_setting",
    );
  });

  it("the support settings of the AI (#136), the boolean one too, are refused like every support setting", async () => {
    for (const [key, value] of [["absence.ai_enabled", true], ["absence.max_follow_ups", 1]] as const) {
      const r = await rolledBack(o, (tx) => saveCenterRules({ tx }, o, { changes: [{ key, version: null, loadedValue: value, value }] }));
      expect((r as { error: { fields: Record<string, string> } }).error.fields).toEqual({ [key]: "settings.unknown_setting" });
    }
  });

  it("a stale key refuses the whole save: nothing else is written or audited", async () => {
    const r = await rolledBack(o, async (tx) => {
      await put(tx, A.id, "payments.backdate_note_days", 10);
      const res = await saveCenterRules({ tx }, o, {
        changes: [
          { key: "payments.max_instalments", version: null, value: 9 },
          { key: "payments.backdate_note_days", version: null, value: 12 }, // stale: a row exists now
        ],
      });
      const stored = await rows<{ key: string }>(
        tx,
        sql`select key from tenant_setting where key in ('payments.max_instalments', 'payments.backdate_note_days') order by key`,
      );
      return { res, stored, audits: await settingAudits(tx) };
    });
    expect(r.res).toEqual({
      ok: false,
      error: {
        code: "conflict.stale",
        fields: { "payments.backdate_note_days": "conflict.stale" },
      },
    });
    expect(r.stored).toEqual([{ key: "payments.backdate_note_days" }]);
    expect(r.audits).toEqual([]);
  });

  it("a reset followed by a new insert (version 1 again) is still stale for a tab that loaded the old value", async () => {
    const r = await rolledBack(o, async (tx) => {
      await put(tx, A.id, "payments.backdate_note_days", 10); // the tab loads: version 1, value 10
      const reset = await saveCenterRules({ tx }, o, {
        changes: [
          {
            key: "payments.backdate_note_days",
            version: 1,
            loadedValue: 10,
            useDefault: true,
          },
        ],
      });
      await put(tx, A.id, "payments.backdate_note_days", 20); // someone else sets 20: the row is back at version 1
      const rowNow = await rows<{ version: number }>(
        tx,
        sql`select version from tenant_setting where key = 'payments.backdate_note_days'`,
      );
      const stale = await saveCenterRules({ tx }, o, {
        changes: [
          {
            key: "payments.backdate_note_days",
            version: 1,
            loadedValue: 10,
            value: 15,
          },
        ],
      });
      const staleReset = await saveCenterRules({ tx }, o, {
        changes: [
          {
            key: "payments.backdate_note_days",
            version: 1,
            loadedValue: 10,
            useDefault: true,
          },
        ],
      });
      const fresh = await saveCenterRules({ tx }, o, {
        changes: [
          {
            key: "payments.backdate_note_days",
            version: 1,
            loadedValue: 20,
            value: 15,
          },
        ],
      });
      return {
        reset,
        rowNow,
        stale,
        staleReset,
        fresh,
        value: await getTenantSetting(tx, "payments.backdate_note_days"),
      };
    });
    expect(r.reset.ok).toBe(true);
    expect(r.rowNow).toEqual([{ version: 1 }]);
    const refused = {
      ok: false,
      error: {
        code: "conflict.stale",
        fields: { "payments.backdate_note_days": "conflict.stale" },
      },
    };
    expect(r.stale).toEqual(refused);
    expect(r.staleReset).toEqual(refused);
    expect(r.fresh.ok).toBe(true);
    expect(r.value).toBe(15);
  });

  it("replaces a malformed stored value", async () => {
    const r = await rolledBack(o, async (tx) => {
      await put(tx, A.id, "payments.backdate_note_days", "thirty");
      const toDefault = await saveCenterRules({ tx }, o, {
        changes: [
          { key: "payments.backdate_note_days", version: 1, value: 30 },
        ],
      });
      const gone = await rows(
        tx,
        sql`select 1 from tenant_setting where key = 'payments.backdate_note_days'`,
      );
      return { toDefault, gone };
    });
    expect(r.toDefault).toMatchObject({
      ok: true,
      data: { changed: [{ value: 30, isDefault: true, version: null }] },
    });
    expect(r.gone).toEqual([]);
  });

  it("only the owner saves (AC6): the service refuses before anything, and the database refuses direct writes", async () => {
    for (const role of [
      "branch_manager",
      "accountant",
      "hr",
      "sales",
      "teacher",
    ] as const) {
      const c = ctx(role);
      await expect(
        rolledBack(c, (tx) =>
          saveCenterRules({ tx }, c, {
            changes: [
              { key: "portal.link_valid_days", version: null, value: 3 },
            ],
          }),
        ),
        role,
      ).rejects.toBeInstanceOf(ForbiddenError);
      // Attacks as iem_app: change the seeded row, insert a new one, delete one.
      const attack = await rolledBack(c, async (tx) => ({
        update: (
          await rows(
            tx,
            sql`update tenant_setting set value = '5'::jsonb, version = version + 1 where key = 'makeup.credit_valid_days' returning 1`,
          )
        ).length,
        insert: await sqlstate(
          tx,
          sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'portal.link_valid_days', '30'::jsonb)`,
        ),
        delete: (
          await rows(
            tx,
            sql`delete from tenant_setting where key = 'schedule.travel_buffer_minutes' returning 1`,
          )
        ).length,
      }));
      expect(attack, role).toEqual({ update: 0, insert: "42501", delete: 0 });
    }
  });

  it("an owner cannot change another center's rules", async () => {
    const r = await rolledBack(o, async (tx) => ({
      update: (
        await rows(
          tx,
          sql`update tenant_setting set value = '5'::jsonb where tenant_id = ${B.id} returning 1`,
        )
      ).length,
      insert: await sqlstate(
        tx,
        sql`insert into tenant_setting (tenant_id, key, value) values (${B.id}, 'portal.link_valid_days', '30'::jsonb)`,
      ),
    }));
    expect(r).toEqual({ update: 0, insert: "42501" });
  });

  it("the audit entry is not restricted: every staff role of the center reads it", async () => {
    const r = await rolledBack(o, async (tx) => {
      await saveCenterRules({ tx }, o, {
        changes: [{ key: "portal.link_valid_days", version: null, value: 3 }],
      });
      return rows<{ c: string }>(
        tx,
        sql`select app_audit_action_category('setting.changed') as c`,
      );
    });
    expect(r).toEqual([{ c: null }]);
  });

  it("leaves the seed's settings as they were", async () => {
    const n = await rolledBack(o, (tx) =>
      rows(tx, sql`select key from tenant_setting order by key`),
    );
    expect(n.map((x) => (x as { key: string }).key)).toEqual(
      Object.keys(seedSettingsOf(A)).sort(),
    );
  });
});

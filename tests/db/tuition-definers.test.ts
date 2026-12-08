// Blast radius of the owner-role tuition twins (0050, ADR 0006 §2 amended). Since 0050 the
// restrictive `restricted_tuition_owner_select` policies (and the `*_portal_read` permissive
// ones) let ANY SECURITY DEFINER function running as the anonymous (portal) or system (job) actor
// read tuition rows of its tenant, and the invoker readers admit those actors inside a definer
// (app_tuition_definer_read). Every such definer must filter what it returns itself, so each one
// is reviewed and listed here. The test reads the catalog: a definer that reaches a restricted
// tuition table (directly, or through any chain of public functions) and does not refuse every
// actor but a signed-in user must be on the allowlist, or CI fails.
//
// Detection is textual (function sources), on purpose conservative: table names after
// FROM/JOIN/UPDATE/INTO, function names followed by "(", comments included. The "user only" gate
// is the usual first check `app_current_actor_type() IS DISTINCT FROM 'user'`. A probe definer
// created in a rolled-back transaction proves the detector flags a new ungated reader.
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * Definers that may run as the anonymous or system actor and reach tuition rows, each reviewed:
 * what it returns and why that is safe.
 */
const ALLOWLIST: Record<string, string> = {
  // 0050 (#118): system job or owner/branch manager/accountant; returns task ids and changes,
  // never an amount (reads overdue amounts to decide only).
  app_follow_up_overdue_sync: "returns task ids only",
  // 0050 (#114 AC5): anonymous portal only, after app_portal_tuition_allowed() (the account's
  // own eligible children, and portal.students_see_payments for a student account).
  app_portal_student_instalments: "portal: own children only",
  app_portal_student_payments: "portal: own children only; no reasons, no staff names",
  app_portal_student_tuition: "portal: own children only",
};

type Fn = { name: string; src: string; definer: boolean };

const USER_ONLY = /app_current_actor_type\(\)\s+IS\s+DISTINCT\s+FROM\s+'user'/i;

/** Definers that reach a tuition table and are not gated to signed-in users, sorted. */
function ungatedTuitionDefiners(fns: Fn[], tables: string[]): string[] {
  const tableRe = new RegExp(`\\b(from|join|update|into)\\s+(public\\.)?"?(${tables.join("|")})\\b`, "i");
  const byName = new Map<string, string[]>();
  for (const f of fns) byName.set(f.name, [...(byName.get(f.name) ?? []), f.src]);
  const names = [...byName.keys()];
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const calls = new Map(
    names.map((n) => [
      n,
      names.filter((g) => g !== n && byName.get(n)!.some((s) => new RegExp(`\\b${escape(g)}\\s*\\(`).test(s))),
    ]),
  );
  const reaches = new Map(names.map((n) => [n, byName.get(n)!.some((s) => tableRe.test(s))]));
  for (let changed = true; changed; ) {
    changed = false;
    for (const n of names) {
      if (!reaches.get(n) && calls.get(n)!.some((g) => reaches.get(g))) {
        reaches.set(n, true);
        changed = true;
      }
    }
  }
  const definers = new Set(fns.filter((f) => f.definer).map((f) => f.name));
  return [...definers]
    .filter((n) => reaches.get(n) && !byName.get(n)!.some((s) => USER_ONLY.test(s)))
    .sort();
}

let pg: postgres.Sql;
beforeAll(() => {
  pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await pg?.end({ timeout: 5 });
});

async function catalog(tx: postgres.Sql | postgres.TransactionSql): Promise<{ fns: Fn[]; tables: string[] }> {
  const fns = (await tx`select p.proname as name, p.prosrc as src, p.prosecdef as definer
                          from pg_proc p where p.pronamespace = 'public'::regnamespace`) as unknown as Fn[];
  const tables = (
    (await tx`select distinct tablename from pg_policies
               where schemaname = 'public' and policyname like 'restricted_tuition%' order by 1`) as unknown as { tablename: string }[]
  ).map((r) => r.tablename);
  return { fns, tables };
}

describe("SECURITY DEFINER functions that read tuition outside a staff user's context", () => {
  it("the tuition family is the tables with restricted_tuition policies", async () => {
    const { tables } = await catalog(pg);
    expect(tables).toEqual(expect.arrayContaining(["enrolment_price", "payment", "payment_schedule", "receipt", "refund", "transfer_amount"]));
  });

  it("are exactly the reviewed allowlist", async () => {
    const { fns, tables } = await catalog(pg);
    expect(ungatedTuitionDefiners(fns, tables)).toEqual(Object.keys(ALLOWLIST).sort());
  });

  it("a new ungated definer reaching tuition through a helper is caught (probe, rolled back)", async () => {
    class Done extends Error {}
    let found: string[] = [];
    await pg
      .begin(async (tx) => {
        await tx.unsafe(`CREATE FUNCTION zz_probe_helper(p uuid) RETURNS bigint LANGUAGE sql STABLE
                           AS $$ SELECT m.paid_vnd FROM public.app_enrolment_money_rows(ARRAY[p]) m $$`);
        await tx.unsafe(`CREATE FUNCTION zz_probe_definer(p uuid) RETURNS bigint LANGUAGE sql STABLE SECURITY DEFINER
                           SET search_path = pg_catalog, public, pg_temp AS $$ SELECT public.zz_probe_helper(p) $$`);
        await tx.unsafe(`CREATE FUNCTION zz_probe_gated(p uuid) RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER
                           SET search_path = pg_catalog, public, pg_temp AS $$
                           BEGIN
                             IF public.app_current_actor_type() IS DISTINCT FROM 'user' THEN RAISE EXCEPTION 'no'; END IF;
                             RETURN (SELECT sum(amount_vnd) FROM public.payment WHERE enrolment_id = p);
                           END $$`);
        const { fns, tables } = await catalog(tx);
        found = ungatedTuitionDefiners(fns, tables);
        throw new Done();
      })
      .catch((e) => {
        if (!(e instanceof Done)) throw e;
      });
    expect(found).toContain("zz_probe_definer");
    expect(found).not.toContain("zz_probe_gated");
    expect(found).not.toContain("zz_probe_helper"); // not a definer
  });
});

// The platform support role (ADR 0027 §1, §6, issue #185), as scripts/db/bootstrap.sql leaves it
// after the migrations and pg-boss: no table, column or sequence right and no large-object
// function; of ours it can execute exactly the list of §11 (migration 0194), and iem_app none of the admin side.
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { dbTestEnv } from "./load-env";

const env = dbTestEnv();
const owner = postgres(env.DATABASE_OWNER_URL!, { max: 1 });
afterAll(() => owner.end({ timeout: 5 }));

/** ADR 0027 §11. A new one needs a migration and an amendment of the record. */
const SUPPORT_FUNCTIONS = [
  "app_admin_session_touch",
  "app_admin_setup_check",
  "app_admin_setup_complete",
  "app_admin_sign_in_begin",
  "app_admin_sign_in_finish",
  "app_admin_sign_out",
  "app_admin_step_up_begin",
  "app_support_center_find",
  "app_support_read_delivery",
  "app_support_read_imports",
  "app_support_read_overview",
  "app_support_request_create",
  "app_support_request_list",
  "app_support_request_withdraw",
  "app_support_view_open",
  "app_support_visit_end",
  "app_support_visit_open",
];

describe("iem_support (ADR 0027)", () => {
  it("has no special attribute and no membership, and a low connection limit", async () => {
    const [role] = await owner`
      select rolsuper, rolbypassrls, rolcreaterole, rolcreatedb, rolreplication, rolinherit, rolconnlimit,
             (select count(*)::int from pg_auth_members m where m.member = r.oid) as memberships
      from pg_roles r where rolname = 'iem_support'`;
    expect(role).toEqual({
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
      rolcreatedb: false,
      rolreplication: false,
      rolinherit: false,
      rolconnlimit: 5,
      memberships: 0,
    });
  });

  it("has no right on any table, column, view or sequence", async () => {
    const relations = await owner`
      select n.nspname || '.' || c.relname as name
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname not in ('pg_catalog', 'information_schema', 'pg_toast')
        and case
          when c.relkind = 'S' then has_sequence_privilege('iem_support', c.oid, 'USAGE,SELECT,UPDATE')
          when c.relkind in ('r', 'p', 'v', 'm', 'f') then
            has_table_privilege('iem_support', c.oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
            or has_any_column_privilege('iem_support', c.oid, 'SELECT,INSERT,UPDATE,REFERENCES')
          else false
        end`;
    expect(relations).toEqual([]);
  });

  it("may only use the public schema, and create nothing anywhere", async () => {
    const schemas = await owner`
      select nspname as name,
             has_schema_privilege('iem_support', oid, 'CREATE') as can_create
      from pg_namespace
      where nspname not in ('pg_catalog', 'information_schema') and has_schema_privilege('iem_support', oid, 'USAGE,CREATE')`;
    expect([...schemas]).toEqual([{ name: "public", can_create: false }]);
    const [database] = await owner`
      select has_database_privilege('iem_support', current_database(), 'CREATE') as can_create,
             has_database_privilege('iem_support', current_database(), 'TEMPORARY') as can_temp`;
    expect(database).toEqual({ can_create: false, can_temp: false });
  });

  it("can execute exactly the functions of ADR 0027 §11, all SECURITY DEFINER with a fixed search_path", async () => {
    const callable = await owner`
      select p.proname as name, p.prosecdef as definer, 'search_path=pg_catalog, public, pg_temp' = any (p.proconfig) as pinned
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname not in ('pg_catalog', 'information_schema')
        and has_schema_privilege('iem_support', n.oid, 'USAGE')
        and has_function_privilege('iem_support', p.oid, 'EXECUTE')
      order by p.proname collate "C"`;
    expect(callable.map((f) => f.name)).toEqual(SUPPORT_FUNCTIONS);
    expect(callable.filter((f) => !f.definer || !f.pinned)).toEqual([]);
  });

  it("its read functions are STABLE, so they cannot write; their shared check is VOLATILE, so it sees an End now", async () => {
    const reads = await owner`select proname as name, provolatile as v from pg_proc where proname like 'app_support_read_%' order by 1`;
    expect(reads.map((r) => `${r.name}:${r.v}`)).toEqual([
      "app_support_read_begin:v", "app_support_read_delivery:s", "app_support_read_imports:s", "app_support_read_overview:s",
    ]);
  });

  it("iem_app has no right on the admin tables and executes only the center owner's functions", async () => {
    const [tables] = await owner`
      select count(*)::int as n,
             count(*) filter (where has_table_privilege('iem_app', oid, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER')
                                 or has_any_column_privilege('iem_app', oid, 'SELECT,INSERT,UPDATE,REFERENCES'))::int as open
      from pg_class where relnamespace = 'public'::regnamespace and relkind = 'r'
        and (relname like 'platform\\_admin%' or relname = 'support_view')`;
    expect(tables).toEqual({ n: 7, open: 0 });
    const columns = await owner`
      select attname as name from pg_attribute where attrelid = 'support_access'::regclass and attnum > 0
        and not has_column_privilege('iem_app', attrelid, attnum, 'SELECT')`;
    expect([...columns]).toEqual([{ name: "opened_session_id" }]);
    const [write] = await owner`select has_any_column_privilege('iem_app', 'support_access', 'INSERT,UPDATE') or has_table_privilege('iem_app', 'support_access', 'DELETE,TRUNCATE') as any`;
    expect(write!.any).toBe(false);
    const functions = await owner`
      select proname as name from pg_proc
      where pronamespace = 'public'::regnamespace and (proname like 'app\\_admin\\_%' or proname like 'app\\_support\\_%')
        and has_function_privilege('iem_app', oid, 'EXECUTE') order by 1`;
    expect(functions.map((f) => f.name)).toEqual(["app_support_access_cancel_approval", "app_support_access_decide", "app_support_access_end", "app_support_access_state"]);
  });

  it("can execute no large-object function", async () => {
    const [functions] = await owner`
      select count(*)::int as total,
             count(*) filter (where has_function_privilege('iem_support', p.oid, 'EXECUTE'))::int as callable
      from pg_proc p
      where p.pronamespace = 'pg_catalog'::regnamespace
        and (p.proname like 'lo\\_%' or p.proname in ('loread', 'lowrite'))`;
    expect(functions!.total).toBeGreaterThan(10);
    expect(functions!.callable).toBe(0);
  });

  // CI always has the URL; a local database bootstrapped without a support password does not.
  it.skipIf(!env.DATABASE_SUPPORT_URL && !env.CI)("is refused when it signs in and reads or writes", async () => {
    const support = postgres(env.DATABASE_SUPPORT_URL!, { max: 1 });
    try {
      expect([...(await support`select session_user as name`)]).toEqual([{ name: "iem_support" }]);
      await expect(support`select 1 from tenant`).rejects.toThrow(/permission denied/);
      await expect(support`select lo_from_bytea(0, 'x'::bytea)`).rejects.toThrow(/permission denied/);
    } finally {
      await support.end({ timeout: 5 });
    }
  });
});

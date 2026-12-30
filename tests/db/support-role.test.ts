// The platform support role (ADR 0027 §1, §6, issue #185), as scripts/db/bootstrap.sql leaves it
// after the migrations and pg-boss: no table, column or sequence right and no large-object
// function. The migration of §13 PR 5 adds its functions and revokes the trigger functions that
// PUBLIC can execute; until then those are the only ones of ours it can execute.
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";
import { dbTestEnv } from "./load-env";

const env = dbTestEnv();
const owner = postgres(env.DATABASE_OWNER_URL!, { max: 1 });
afterAll(() => owner.end({ timeout: 5 }));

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

  it("can execute no function of ours but trigger functions, which cannot be called", async () => {
    const callable = await owner`
      select p.oid::regprocedure::text as name
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname not in ('pg_catalog', 'information_schema')
        and has_schema_privilege('iem_support', n.oid, 'USAGE')
        and has_function_privilege('iem_support', p.oid, 'EXECUTE')
        and p.prorettype <> 'trigger'::regtype`;
    expect(callable).toEqual([]);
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

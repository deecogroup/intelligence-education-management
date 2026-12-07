// Catalog queries behind the tenant- and branch-isolation suite (issue #7). The suite discovers
// tables from the Postgres catalog instead of a hand-written list, so a table added by a later
// migration is checked automatically. The same functions run against a throwaway probe table
// (in a rolled-back transaction) to prove that a forgotten policy makes the suite fail.
import { sql } from "drizzle-orm";
import type { Db, Tx } from "@/db/client";

/** Platform tables that carry tenant_id but deliberately have no RLS (architecture.md). */
export const NO_RLS_ALLOWLIST = ["tenant_domain"];

/**
 * Tables with a branch_id column whose rows every branch of the tenant may see, with the
 * reason. Any other table with branch_id must be branch-scoped (`tenant_branch_isolation`).
 */
export const TENANT_WIDE_BRANCH_TABLES: Record<string, string> = {
  audit_log: "audit trail of the whole center; append-only, read by owner-level screens (architecture.md §2)",
  user_branch: "user administration is tenant-level (architecture.md, tenant-level tables in v1)",
  course_branch: "course catalogue is shared by the center; writes are branch-checked (0006)",
  teacher_branch: "staff see where each teacher works (substitutes, clash checks); writes are branch-checked",
  holiday: "a holiday with branch_id NULL applies to all branches; writes are branch-checked",
  teacher_busy_slot: "cross-branch clash projection, holds no personal data (0006 §3)",
};

type Conn = Db | Tx;

async function rows<T>(db: Conn, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

/** Tables with RLS-protected tenant data: every public table with tenant_id, plus `tenant`. */
export async function listTenantTables(db: Conn): Promise<string[]> {
  const r = await rows<{ table_name: string }>(
    db,
    sql`select table_name from information_schema.columns
        where table_schema = 'public' and column_name = 'tenant_id'
        order by table_name`,
  );
  return ["tenant", ...r.map((x) => x.table_name).filter((t) => !NO_RLS_ALLOWLIST.includes(t))];
}

/** Ordinary tables in public whose row-level security is not both enabled and forced. */
export async function tablesWithoutForcedRls(db: Conn): Promise<string[]> {
  const r = await rows<{ relname: string }>(
    db,
    sql`select relname from pg_class
        where relnamespace = 'public'::regnamespace and relkind in ('r', 'p')
          and not (relrowsecurity and relforcerowsecurity)
        order by relname`,
  );
  return r.map((x) => x.relname);
}

/** Tenant-owned tables (tenant_id) that are missing forced RLS: must always be empty. */
export async function tenantTablesWithoutForcedRls(db: Conn): Promise<string[]> {
  const [tenantTables, unforced] = await Promise.all([listTenantTables(db), tablesWithoutForcedRls(db)]);
  return tenantTables.filter((t) => unforced.includes(t));
}

/** Tables (other than `tenant`) that carry both tenant_id and branch_id. */
export async function tablesWithBranchColumn(db: Conn): Promise<string[]> {
  const r = await rows<{ table_name: string }>(
    db,
    sql`select b.table_name from information_schema.columns b
        join information_schema.columns t
          on t.table_schema = b.table_schema and t.table_name = b.table_name and t.column_name = 'tenant_id'
        where b.table_schema = 'public' and b.column_name = 'branch_id'
        order by b.table_name`,
  );
  return r.map((x) => x.table_name);
}

/**
 * Branch-scoped tables: a permissive policy that checks both the tenant and
 * app_branch_allowed(branch_id) (the `tenant_branch_isolation` template, architecture.md §2).
 */
export async function branchScopedTables(db: Conn): Promise<string[]> {
  const r = await rows<{ tablename: string }>(
    db,
    sql`select distinct tablename from pg_policies
        where schemaname = 'public' and permissive = 'PERMISSIVE' and cmd = 'ALL'
          and qual like '%app_current_tenant_id()%' and qual like '%app_branch_allowed(branch_id)%'
        order by tablename`,
  );
  return r.map((x) => x.tablename);
}

/**
 * Tables with branch_id that are neither branch-scoped nor in TENANT_WIDE_BRANCH_TABLES:
 * must always be empty. A new table that forgets the branch policy shows up here.
 */
export async function branchTablesWithoutBranchPolicy(db: Conn): Promise<string[]> {
  const [withBranch, scoped] = await Promise.all([tablesWithBranchColumn(db), branchScopedTables(db)]);
  return withBranch.filter((t) => !scoped.includes(t) && !Object.hasOwn(TENANT_WIDE_BRANCH_TABLES, t));
}

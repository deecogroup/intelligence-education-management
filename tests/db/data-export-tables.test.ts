// The data export's table classification (issue #181, ADR 0018 §3, src/features/data-export/tables.ts)
// against the live schema. Fails when:
// - a tenant table (a `tenant_id` column, or `tenant` itself) is not classified, or a classified
//   table no longer exists (the list must follow the schema both ways, in name order);
// - an exported table has a column that looks like a secret (SECRET_COLUMN_PATTERN) or is bytea
//   without omitting it, or names an `omit` / `files` column that does not exist;
// - the app role cannot read a column the export would select (column grants);
// - in the owner's context of center A, reading an exported table with the export's column list
//   errors or returns a row of another center (#181 AC2: tenant rows only).
// Secret and sign-in tables are excluded whatever the owner's row security allows.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { setRequestContext } from "@/db/tenant";
import {
  DATA_EXPORT_TABLES,
  SECRET_COLUMN_PATTERN,
  exportedTables,
  type DataExportTableRule,
} from "@/features/data-export/tables";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

type Column = { table_name: string; column_name: string; data_type: string; readable: boolean };

async function tenantTables(): Promise<string[]> {
  const r = await rows<{ t: string }>(
    app.db,
    sql`select c.relname as t
          from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind in ('r', 'p')
           and (c.relname = 'tenant'
                or exists (select 1 from pg_attribute a
                            where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped))
         order by 1`,
  );
  return r.map((x) => x.t);
}

async function columns(): Promise<Column[]> {
  return rows<Column>(
    app.db,
    sql`select k.table_name::text, k.column_name::text, k.data_type::text,
               has_column_privilege('iem_app', format('public.%I', k.table_name), k.column_name, 'SELECT') as readable
          from information_schema.columns k
         where k.table_schema = 'public'
         order by k.table_name, k.ordinal_position`,
  );
}

describe("data export: table classification", () => {
  it("classifies every tenant table, and only existing ones, in name order", async () => {
    const live = await tenantTables();
    const listed = Object.keys(DATA_EXPORT_TABLES);
    expect(live.filter((t) => !listed.includes(t))).toEqual([]); // a new tenant table: classify it
    expect(listed.filter((t) => !live.includes(t))).toEqual([]); // a dropped table: remove it
    expect(listed).toEqual([...listed].sort());
  });

  it("sign-in secrets and security logs are never exported", () => {
    const rule = (t: string) => (DATA_EXPORT_TABLES as Record<string, DataExportTableRule>)[t];
    for (const t of ["user_credential", "session", "one_time_code", "password_reset_token", "staff_invitation_token", "portal_link_token"]) {
      expect(rule(t), t).toEqual({ kind: "exclude", reason: "secret" });
    }
    for (const t of ["login_attempt", "code_check_failure", "password_reset_request", "message_send_log"]) {
      expect(rule(t), t).toEqual({ kind: "exclude", reason: "security_log" });
    }
  });

  it("the write-order counter seq is left out of the export of schedule_change and student_leaving", () => {
    const omitted = (t: string) => exportedTables().find((e) => e.table === t)?.omit ?? [];
    expect(omitted("schedule_change")).toContain("seq");
    expect(omitted("student_leaving")).toContain("seq");
  });

  it("exported tables have no secret-looking or bytea column left in, and every omit/files column exists and is readable", async () => {
    const cols = await columns();
    const problems: string[] = [];
    for (const { table, omit, files } of exportedTables()) {
      const mine = cols.filter((c) => c.table_name === table);
      if (mine.length === 0) problems.push(`${table}: no columns`);
      for (const c of [...omit, ...files]) {
        if (!mine.some((m) => m.column_name === c)) problems.push(`${table}.${c}: listed but missing`);
      }
      for (const c of mine) {
        if (omit.includes(c.column_name)) continue;
        if (SECRET_COLUMN_PATTERN.test(c.column_name)) problems.push(`${table}.${c.column_name}: looks like a secret`);
        if (c.data_type === "bytea") problems.push(`${table}.${c.column_name}: bytea`);
        if (!c.readable) problems.push(`${table}.${c.column_name}: not readable by the app role`);
      }
      for (const f of files) {
        const c = mine.find((m) => m.column_name === f);
        if (c && c.data_type !== "text") problems.push(`${table}.${f}: a file column must be text`);
      }
    }
    expect(problems).toEqual([]);
  });

  it("in the owner's context, each exported table reads with the export's columns and only the center's own rows", async () => {
    const cols = await columns();
    const owner = A.users.find((u) => u.role === "owner")!;
    const ctx: RequestContext = { tenantId: A.id, userId: owner.id, role: "owner", branchIds: A.branches.map((b) => b.id) };
    const result = await app.db
      .transaction(async (tx) => {
        await setRequestContext(tx, ctx);
        const out: Record<string, { rows: number; foreign: number } | string> = {};
        for (const { table, omit } of exportedTables()) {
          const list = cols.filter((c) => c.table_name === table && !omit.includes(c.column_name)).map((c) => c.column_name);
          const tenantCol = table === "tenant" ? "id" : "tenant_id";
          try {
            await tx.transaction(async (sp) => {
              const quoted = list.map((c) => `"${c}"`).join(", ");
              const [r] = await rows<{ n: number; foreign: number }>(
                sp,
                sql.raw(
                  `select count(*)::int as n, count(*) filter (where "${tenantCol}" <> '${A.id}')::int as foreign
                     from (select ${quoted} from "${table}") x`,
                ),
              );
              out[table] = { rows: r.n, foreign: r.foreign };
            });
          } catch (e) {
            const c = (e as { cause?: { code?: string } }).cause ?? (e as { code?: string });
            out[table] = `error ${c.code}`;
          }
        }
        throw Object.assign(new Error("rollback"), { out });
      })
      .catch((e: Error & { out?: Record<string, { rows: number; foreign: number } | string> }) => {
        if (!e.out) throw e;
        return e.out;
      });
    const errors = Object.entries(result).filter(([, v]) => typeof v === "string");
    expect(errors).toEqual([]);
    const foreign = Object.entries(result).filter(([, v]) => typeof v !== "string" && v.foreign > 0);
    expect(foreign).toEqual([]);
    // The center's own record is in the export (one row of `tenant`).
    expect(result.tenant).toEqual({ rows: 1, foreign: 0 });
  });
});

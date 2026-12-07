// Roll back applied migrations using drizzle/down/<tag>.sql, newest first.
// Usage: pnpm db:rollback          (last migration)
//        pnpm db:rollback --all    (every migration; destroys all data)
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { MIGRATIONS_DIR, MIGRATIONS_SCHEMA, MIGRATIONS_TABLE, ownerUrl, readJournal } from "./shared.mts";

const all = process.argv.includes("--all");
const table = `"${MIGRATIONS_SCHEMA}"."${MIGRATIONS_TABLE}"`;
const sql = postgres(ownerUrl(), { max: 1, onnotice: () => {} });

try {
  const [{ exists }] = await sql<{ exists: boolean }[]>`
    select to_regclass(${`${MIGRATIONS_SCHEMA}.${MIGRATIONS_TABLE}`}) is not null as exists`;
  const applied = exists
    ? await sql<{ id: number; created_at: string }[]>`
        select id, created_at from ${sql.unsafe(table)} order by created_at desc`
    : [];
  if (applied.length === 0) {
    console.log("Nothing to roll back.");
  }
  const journal = readJournal();
  for (const row of all ? applied : applied.slice(0, 1)) {
    const entry = journal.find((e) => String(e.when) === String(row.created_at));
    if (!entry) throw new Error(`No journal entry for applied migration at ${row.created_at}`);
    const downSql = readFileSync(path.join(MIGRATIONS_DIR, "down", `${entry.tag}.sql`), "utf8");
    await sql.begin(async (tx) => {
      await tx.unsafe(downSql);
      await tx.unsafe(`delete from ${table} where id = $1`, [row.id]);
    });
    console.log(`Rolled back ${entry.tag}`);
  }
} finally {
  await sql.end({ timeout: 5 });
}

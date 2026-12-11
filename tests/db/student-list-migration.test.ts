// Migration 0014_student_list_and_profile (issue #32): app_fold_text() and the rollback. 0014 was
// merged after 0015_schedule_chain and runs after it, so its down restores the 0015 action list.
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const DIR = path.resolve(import.meta.dirname, "../../drizzle");
const upSql = readFileSync(path.join(DIR, "0014_student_list_and_profile.sql"), "utf8");
const downSql = readFileSync(path.join(DIR, "down", "0014_student_list_and_profile.sql"), "utf8");

let owner: postgres.Sql;
let app: postgres.Sql;
beforeAll(() => {
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  app = postgres(process.env.DATABASE_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await owner?.end({ timeout: 5 });
  await app?.end({ timeout: 5 });
});

class Rollback extends Error {}
async function ownerRolledBack(fn: (tx: postgres.TransactionSql) => Promise<void>) {
  try {
    await owner.begin(async (tx) => {
      await fn(tx);
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}

describe("app_fold_text", () => {
  it("folds Vietnamese accents and case for the app role", async () => {
    const [r] = await app`select app_fold_text('Nguyễn Thị Ánh ĐÀO') as f, app_fold_text(${"Nguyễn"}) as nfd`;
    expect(r).toEqual({ f: "nguyen thi anh dao", nfd: "nguyen" });
  });
});

describe("rollback of 0014", () => {
  it("refuses while audit_log holds student.* entries", async () => {
    let err = "";
    await ownerRolledBack(async (tx) => {
      await tx`select set_config('app.tenant_id', ${A.id}, true)`;
      await tx`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id)
               values (${A.id}, 'system', 'student.list_viewed', 'tenant', ${A.id})`;
      err = await tx.unsafe(downSql).then(
        () => "",
        (e: Error) => e.message,
      );
    });
    expect(err).toMatch(/before rolling back 0014/);
  });

  it("restores the 0015 action list and runs up again (inside one rolled-back transaction)", async () => {
    const seen: Record<string, unknown> = {};
    const def = async (tx: postgres.TransactionSql) =>
      String((await tx`select pg_get_constraintdef(oid) as def from pg_constraint where conname = 'audit_log_action_check'`)[0].def);
    const fold = async (tx: postgres.TransactionSql) =>
      (await tx`select count(*)::int as n from pg_proc where proname = 'app_fold_text'`)[0].n;
    await ownerRolledBack(async (tx) => {
      // The down refuses while student.* entries exist, and its restored (0015) list cannot hold
      // actions of later migrations (0016, 0018): clear every entry outside that list first.
      const restored = [...downSql.matchAll(/'([a-z_]+\.[a-z_]+)'/g)].map((m) => m[1]).filter((a) => !a.startsWith("student."));
      await tx`alter table audit_log no force row level security`;
      await tx`delete from audit_log where action <> all(${restored})`;
      await tx`alter table audit_log force row level security`;
      await tx.unsafe(downSql);
      const d = await def(tx);
      seen.down = { room: d.includes("room.created"), course: d.includes("course.fee_changed"), student: d.includes("student.viewed"), fold: await fold(tx) };
      await tx.unsafe(upSql);
      const u = await def(tx);
      seen.up = { room: u.includes("room.created"), course: u.includes("course.fee_changed"), student: u.includes("student.viewed"), fold: await fold(tx) };
    });
    expect(seen).toEqual({
      down: { room: true, course: true, student: false, fold: 0 },
      up: { room: true, course: true, student: true, fold: 1 },
    });
  });
});

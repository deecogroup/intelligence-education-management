// app_promotion_conditions_core runs without JIT compilation (issue #653, migration 0182). CREATE OR REPLACE
// FUNCTION drops the setting silently: a migration replacing the function must set it again. Rolled-back
// transaction as the owner role.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { DOWN_0181, REAPPLY_0181, ROLLBACK_0181, UP_0181 } from "./rollback-0181";
import { REAPPLY_0180, ROLLBACK_0180 } from "./rollback-0180";
import { REAPPLY_0182, ROLLBACK_0182 } from "./rollback-0182";

const PATH = "search_path=pg_catalog, public, pg_temp";

let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await owner?.close();
});

const configs = async (tx: Db | Tx) =>
  (
    (await tx.execute(sql`select proconfig as config from pg_proc
                           where pronamespace = 'public'::regnamespace and proname = 'app_promotion_conditions_core'`)) as unknown as {
      config: string[] | null;
    }[]
  ).map((r) => r.config);

class Rollback extends Error {}

describe("app_promotion_conditions_core without JIT (0182)", () => {
  it("has jit = off and its pinned search_path; a migration replacing the function must set both again", async () => {
    expect(await configs(owner.db)).toEqual([[PATH, "jit=off"]]);
  });

  it("rolling back removes only the jit setting, re-applying sets it, also when an older migration replaces the function; the chain", async () => {
    const seen: (string[] | null)[][] = [];
    await owner.db
      .transaction(async (tx) => {
        for (const step of [ROLLBACK_0182, REAPPLY_0182, ROLLBACK_0180, REAPPLY_0180]) {
          await tx.execute(sql.raw(step));
          seen.push(await configs(tx));
        }
        throw new Rollback();
      })
      .catch((e) => {
        if (!(e instanceof Rollback)) throw e;
      });
    expect(seen).toEqual([[[PATH]], [[PATH, "jit=off"]], [[PATH]], [[PATH, "jit=off"]]]);
    expect(ROLLBACK_0181).toBe(`${ROLLBACK_0182}\n${DOWN_0181}`);
    expect(REAPPLY_0181).toBe(`${UP_0181}\n${REAPPLY_0182}`);
  });
});

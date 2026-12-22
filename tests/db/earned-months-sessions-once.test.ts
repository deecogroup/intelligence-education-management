// Migration 0160_earned_months_sessions_once (issue #501): app_earned_tuition_inputs_months reads each class session
// once instead of once per attendance mark. The figures are compared month by month with the single-month function in
// earned-tuition-months.test.ts (scenario and seed); here: the session step really runs once, the function's security
// did not change, and the rollback restores 0132's body exactly.
import { readFileSync } from "node:fs";
import path from "node:path";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ROLLBACK_0159, REAPPLY_0159, DOWN_0159, UP_0159 } from "./rollback-0159";
import { DOWN_0160, REAPPLY_0160, ROLLBACK_0160, UP_0160 } from "./rollback-0160";
import { REAPPLY_0161, ROLLBACK_0161 } from "./rollback-0161";

const FN = "app_earned_tuition_inputs_months";
type State = { body: string; definer: boolean; volatility: string; config: string[]; owner: string; acl: string };

let owner: postgres.Sql;
beforeAll(() => {
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await owner.end();
});

const state = async (tx: postgres.Sql | postgres.TransactionSql): Promise<State> =>
  (
    await tx<State[]>`
      select prosrc as body, prosecdef as definer, provolatile as volatility, proconfig as config,
             proowner::regrole::text as owner, proacl::text as acl
        from pg_proc where proname = ${FN}`
  )[0];

/** The function's body as written in a migration file (between its $$ quotes). */
function bodyIn(sql: string): string {
  const m = new RegExp(`CREATE OR REPLACE FUNCTION ${FN}\\([\\s\\S]*?AS \\$\\$([\\s\\S]*?)\\$\\$;`).exec(sql);
  if (!m) throw new Error(`${FN} not found`);
  return m[1];
}

describe("0160: earned months read each class session once", () => {
  it("reads the sessions in a materialized step and keeps the function an invoker the app role alone may run", async () => {
    const s = await state(owner);
    expect(s.body).toBe(bodyIn(UP_0160));
    // Without MATERIALIZED the step is inlined: back to one class_session lookup per mark.
    expect(s.body).toMatch(/cs AS MATERIALIZED \(\s+SELECT s\.id, \(s\.starts_at AT TIME ZONE v_tz\)::date AS local_day\s+FROM public\.class_session s\s+WHERE s\.tenant_id = v_tenant AND s\.status <> 'cancelled'/);
    expect(s).toMatchObject({ definer: false, volatility: "s", owner: "iem_owner", config: ["search_path=pg_catalog, public, pg_temp"] });
    expect(s.acl).toBe("{iem_owner=X/iem_owner,iem_app=X/iem_owner}");
  });

  it("rolls back to 0132's body verbatim and up again, with the same owner and grants", async () => {
    const original = readFileSync(path.resolve(import.meta.dirname, "../../drizzle/0132_makeup_scheduling.sql"), "utf8");
    class Done extends Error {}
    let out: { before: State; down: State; up: State } | undefined;
    await owner
      .begin(async (tx) => {
        const before = await state(tx);
        await tx.unsafe(ROLLBACK_0160);
        const down = await state(tx);
        await tx.unsafe(REAPPLY_0160);
        out = { before, down, up: await state(tx) };
        throw new Done();
      })
      .catch((e) => {
        if (!(e instanceof Done)) throw e;
      });
    expect(out!.down).toEqual({ ...out!.before, body: bodyIn(original) });
    expect(out!.up).toEqual(out!.before);
  });

  it("ROLLBACK_0160 runs 0161 first; ROLLBACK_0159 runs 0160 first and REAPPLY_0159 re-applies it last", () => {
    expect(ROLLBACK_0160).toBe(`${ROLLBACK_0161}\n${DOWN_0160}`);
    expect(REAPPLY_0160).toBe(`${UP_0160}\n${REAPPLY_0161}`);
    expect(ROLLBACK_0159).toBe(`${ROLLBACK_0160}\n${DOWN_0159}`);
    expect(REAPPLY_0159).toBe(`${UP_0159}\n${REAPPLY_0160}`);
  });
});

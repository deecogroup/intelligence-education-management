// Staff users, follow-ups from the #77 review (issue #370, migration 0130) against the database, as
// the APP role unless noted:
// - AC2: HR and branch managers write user_branch only for a teacher login LINKED to a teacher
//   profile, at a branch they hold (unlinked teacher logins, other roles, other branches and
//   other actors are refused); the owner is unchanged; unlinking takes the exception away.
// - AC3: changing a login's email ends its live password reset links at once (`email_changed`):
//   the check and the redeem answer 'expired'; other logins' links, earlier ended links and other
//   changes are untouched; the app role still cannot touch the token table itself; the worker's
//   recipient read locks the login's row so an email change cannot slip between the address read
//   and the minted link's commit.
// - The rollback of 0130 and the chain from 0129 (and so 0125 and 0124).
// Every case runs in one transaction that is rolled back.
import { randomBytes, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { PASSWORD_RESET_TOKEN_END_REASONS, type StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import type { RequestContext } from "@/db/context";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0124, ROLLBACK_0124 } from "./rollback-0124";
import { CLEAR_0125, DOWN_0125, REAPPLY_0125, ROLLBACK_0125, UP_0125 } from "./rollback-0125";
import { DOWN_0129, REAPPLY_0129, ROLLBACK_0129, UP_0129 } from "./rollback-0129";
import { DOWN_0130, REAPPLY_0130, ROLLBACK_0130, UP_0130 } from "./rollback-0130";
import { DOWN_0133, REAPPLY_0133, ROLLBACK_0133, UP_0133 } from "./rollback-0133";
import { DOWN_0136, UP_0136 } from "./rollback-0136";
import { CLEAR_0132, DOWN_0132, REAPPLY_0132, ROLLBACK_0132, UP_0132 } from "./rollback-0132";

const [A, B] = SEED_TENANTS;
type SeedTenant = (typeof SEED_TENANTS)[number];

const userOf = (role: StaffRole, t: SeedTenant = A) => t.users.find((x) => x.role === role)!;
function staff(role: StaffRole, t: SeedTenant = A, branchIds?: string[]): RequestContext {
  const u = userOf(role, t);
  return { tenantId: t.id, userId: u.id, role, branchIds: branchIds ?? (role === "owner" ? t.branches.map((b) => b.id) : u.branchIds) };
}
const system = (t: SeedTenant = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
const anonymous = (t: SeedTenant = A): RequestContext => ({ actorType: "anonymous", tenantId: t.id, userId: null, role: null, branchIds: [] });

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 3 });
});
afterAll(async () => {
  await app?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

class Rollback extends Error {}
type As = (c: RequestContext) => Promise<void>;
async function scenario<T>(fn: (tx: Tx, as: As) => Promise<T>): Promise<T> {
  let result: T | undefined;
  try {
    await app.db.transaction(async (tx) => {
      result = await fn(tx, (c) => setRequestContext(tx, c));
      throw new Rollback();
    });
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

/** The Postgres error code of a statement run in a savepoint, or null when it passed. */
async function code(tx: Tx, fn: (sp: Tx) => Promise<unknown>): Promise<string | null> {
  try {
    await tx.transaction(async (sp) => {
      await fn(sp);
    });
    return null;
  } catch (e) {
    const c = ((e as { cause?: unknown }).cause ?? e) as { code?: string };
    return String(c.code);
  }
}
/** Rows a statement touched (0 when RLS hid them all). */
async function affected(tx: Tx, query: ReturnType<typeof sql>): Promise<number> {
  return (await rows<{ n: number }>(tx, sql`with x as (${query} returning 1) select count(*)::int as n from x`))[0].n;
}

/** Owner-role transaction (rolled back). */
async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
  const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  let out: T | undefined;
  class Done extends Error {}
  try {
    await pg.begin(async (tx) => {
      out = await fn(tx);
      throw new Done();
    });
  } catch (e) {
    if (!(e instanceof Done)) throw e;
  } finally {
    await pg.end({ timeout: 5 });
  }
  return out as T;
}
async function rawContext(tx: postgres.TransactionSql, c: { tenantId: string; actor: string; userId?: string; role?: string }) {
  await tx`select set_config('app.tenant_id', ${c.tenantId}, true), set_config('app.actor_type', ${c.actor}, true),
                  set_config('app.user_id', ${c.userId ?? ""}, true), set_config('app.role', ${c.role ?? ""}, true),
                  set_config('app.branch_ids', '', true)`;
}

const tokenHash = () => randomBytes(32).toString("hex");
const PHC = "$argon2id$v=19$m=19456,t=2,p=1$c2FsdHNhbHRzYWx0c2FsdA$aGFzaGhhc2hoYXNoaGFzaGhhc2hoYXNoaGFzaGhhc2g";
const fakeEmail = (label: string) => `${label}.${randomUUID().slice(0, 8)}@mau-a.example`;

/** As the owner: a new login (`role`, status `status`); returns its id. Leaves the owner context set. */
async function addLogin(tx: Tx, as: As, role: StaffRole, status: "invited" | "active" = "invited"): Promise<string> {
  await as(staff("owner"));
  const [u] = await rows<{ id: string }>(
    tx,
    sql`insert into app_user (tenant_id, email, full_name, role, status) values (${A.id}, ${fakeEmail("moi")}, 'Nhân Viên Mới (Mẫu)', ${role}, ${status}) returning id`,
  );
  return u.id;
}

/** As the system actor: a queued password_reset to `userId` with a minted link; returns the message and the hash. */
async function resetLink(tx: Tx, as: As, userId: string, t: SeedTenant = A) {
  await as(system(t));
  const [m] = await rows<{ id: string }>(tx, sql`insert into staff_message (tenant_id, message_type, user_id) values (${t.id}, 'password_reset', ${userId}) returning id`);
  const hash = tokenHash();
  await tx.execute(sql`select app_password_reset_mint(${m.id}, ${hash})`);
  return { messageId: m.id, hash };
}
async function check(tx: Tx, hash: string): Promise<string> {
  return (await rows<{ o: string }>(tx, sql`select app_password_reset_check(${hash}) as o`))[0].o;
}
async function redeemOutcome(tx: Tx, hash: string): Promise<string> {
  return (await rows<{ outcome: string }>(tx, sql`select outcome from app_password_reset_redeem(${hash}, ${PHC})`))[0].outcome;
}

describe("user_branch: the HR / branch-manager exception needs a linked teacher profile (#370 AC2)", () => {
  it("linked teacher login at their own branch: allowed; unlinked teacher login, another branch, other roles: refused", async () => {
    const [B1, B2] = A.branches.map((b) => b.id);
    const out = await scenario(async (tx, as) => {
      const unlinked = await addLogin(tx, as, "teacher");
      const linked = await addLogin(tx, as, "teacher");
      await tx.execute(sql`insert into teacher (tenant_id, full_name, app_user_id, home_branch_id) values (${A.id}, 'Giáo Viên Mẫu (Mẫu)', ${linked}, ${B1})`);
      // Rows for the delete cases, added by the owner (always allowed).
      await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${unlinked}, ${B1}), (${A.id}, ${unlinked}, ${B2})`);
      const add = (u: string, b: string) => sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${u}, ${b})`;
      const r: Record<string, unknown> = {};
      for (const [label, c] of [
        ["hr", staff("hr", A, [B1])],
        ["bm", staff("branch_manager", A, [B1])],
      ] as const) {
        await as(c);
        r[label] = {
          unlinkedAdd: await code(tx, (sp) => sp.execute(add(unlinked, B1))),
          unlinkedRemove: await affected(tx, sql`delete from user_branch where user_id = ${unlinked} and branch_id = ${B1}`),
          linkedAdd: await code(tx, (sp) => sp.execute(add(linked, B1))),
          linkedOtherBranch: await code(tx, (sp) => sp.execute(add(linked, B2))),
          linkedRemove: await affected(tx, sql`delete from user_branch where user_id = ${linked} and branch_id = ${B1}`),
        };
      }
      for (const role of ["sales", "accountant", "teacher"] as const) {
        await as(staff(role));
        r[role] = { add: await code(tx, (sp) => sp.execute(add(linked, B1))) };
      }
      await as(system());
      r.system = await code(tx, (sp) => sp.execute(add(linked, B1)));
      await as(staff("owner"));
      r.ownerRemovesUnlinked = await affected(tx, sql`delete from user_branch where user_id = ${unlinked} and branch_id = ${B2}`);
      return r;
    });
    for (const label of ["hr", "bm"]) {
      expect(out[label], label).toEqual({ unlinkedAdd: "42501", unlinkedRemove: 0, linkedAdd: null, linkedOtherBranch: "42501", linkedRemove: 1 });
    }
    for (const role of ["sales", "accountant", "teacher"]) expect(out[role], role).toEqual({ add: "42501" });
    expect(out.system).toBe("42501");
    expect(out.ownerRemovesUnlinked).toBe(1);
  });

  it("the owner still writes any login's branches; unlinking the profile takes the exception away", async () => {
    const [B1, B2] = A.branches.map((b) => b.id);
    const out = await scenario(async (tx, as) => {
      const login = await addLogin(tx, as, "teacher");
      const sales = await addLogin(tx, as, "sales");
      const owner = {
        unlinkedTeacher: await code(tx, (sp) => sp.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${login}, ${B2})`)),
        sales: await code(tx, (sp) => sp.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${sales}, ${B2})`)),
      };
      const [p] = await rows<{ id: string }>(
        tx,
        sql`insert into teacher (tenant_id, full_name, app_user_id, home_branch_id) values (${A.id}, 'Giáo Viên Mẫu (Mẫu)', ${login}, ${B1}) returning id`,
      );
      await as(staff("hr", A, [B1]));
      const whileLinked = await code(tx, (sp) => sp.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${login}, ${B1})`));
      await as(staff("owner"));
      await tx.execute(sql`update teacher set app_user_id = null where id = ${p.id}`);
      await as(staff("hr", A, [B1]));
      const afterUnlink = {
        remove: await affected(tx, sql`delete from user_branch where user_id = ${login} and branch_id = ${B1}`),
        add: await code(tx, (sp) => sp.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${login}, ${B1})`)),
      };
      return { owner, whileLinked, afterUnlink };
    });
    expect(out.owner).toEqual({ unlinkedTeacher: null, sales: null });
    expect(out.whileLinked).toBeNull();
    expect(out.afterUnlink).toEqual({ remove: 0, add: "42501" });
  });

  it("HR of another center cannot write a linked teacher login's branches here", async () => {
    const out = await scenario(async (tx, as) => {
      await as(staff("hr", B, B.branches.map((b) => b.id)));
      return code(tx, (sp) => sp.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${userOf("teacher").id}, ${A.branches[0].id})`));
    });
    expect(out).toBe("42501");
  });
});

describe("an email change ends live password reset links (#370 AC3)", () => {
  it("the login's live link ends: check and redeem answer 'expired'; other logins' links stay valid", async () => {
    const out = await scenario(async (tx, as) => {
      const sales = userOf("sales").id;
      const accountant = userOf("accountant").id;
      const mine = await resetLink(tx, as, sales);
      const theirs = await resetLink(tx, as, accountant);
      await as(anonymous());
      const before = await check(tx, mine.hash);
      await as(staff("owner"));
      await tx.execute(sql`update app_user set email = ${fakeEmail("sua")} where id = ${sales}`);
      await as(anonymous());
      return {
        before,
        after: await check(tx, mine.hash),
        redeem: await redeemOutcome(tx, mine.hash),
        other: await check(tx, theirs.hash),
      };
    });
    expect(out).toEqual({ before: "valid", after: "expired", redeem: "expired", other: "valid" });
  });

  it("other changes (name, role, branches, sign-in stamp) and an unchanged email keep the link", async () => {
    const out = await scenario(async (tx, as) => {
      const sales = userOf("sales").id;
      const { hash } = await resetLink(tx, as, sales);
      await as(staff("owner"));
      await tx.execute(sql`update app_user set full_name = 'Tên Khác (Mẫu)' where id = ${sales}`);
      await tx.execute(sql`update app_user set email = email where id = ${sales}`);
      await tx.execute(sql`update app_user set role = 'accountant' where id = ${sales}`);
      await as(anonymous());
      await tx.execute(sql`update app_user set last_login_at = now() where id = ${sales}`);
      return check(tx, hash);
    });
    expect(out).toBe("valid");
  });

  it("a link minted after the change, to the new address, works; ended links keep their reason", async () => {
    const out = await ownerRolledBack(async (tx) => {
      // As the owner role with request contexts, to read end_reason (the app role reads tenant_id only).
      const sales = userOf("sales").id;
      await rawContext(tx, { tenantId: A.id, actor: "system" });
      const mint = async () => {
        const [m] = await tx`insert into staff_message (tenant_id, message_type, user_id) values (${A.id}, 'password_reset', ${sales}) returning id`;
        const h = tokenHash();
        await tx`select app_password_reset_mint(${m.id as string}, ${h})`;
        return h;
      };
      const first = await mint();
      const second = await mint(); // ends `first` as replaced
      await rawContext(tx, { tenantId: A.id, actor: "user", userId: userOf("owner").id, role: "owner" });
      await tx`update app_user set email = ${fakeEmail("sua")} where id = ${sales}`;
      await rawContext(tx, { tenantId: A.id, actor: "system" });
      const third = await mint();
      const reasons = await tx`select token_hash, end_reason from password_reset_token where token_hash in (${first}, ${second}, ${third})`;
      const by = Object.fromEntries(reasons.map((r) => [r.token_hash as string, r.end_reason as string | null]));
      await rawContext(tx, { tenantId: A.id, actor: "anonymous" });
      const [c] = await tx`select app_password_reset_check(${third}) as o`;
      return { first: by[first], second: by[second], third: by[third], thirdCheck: c.o as string };
    });
    expect(out).toEqual({ first: "replaced", second: "email_changed", third: null, thirdCheck: "valid" });
    expect(PASSWORD_RESET_TOKEN_END_REASONS).toContain("email_changed");
  });

  it("the app role still cannot read or end a link itself, as any actor", async () => {
    const out = await scenario(async (tx, as) => {
      const { hash } = await resetLink(tx, as, userOf("sales").id);
      const r: Record<string, string | null> = {};
      for (const [label, c] of [
        ["owner", staff("owner")],
        ["system", system()],
        ["anonymous", anonymous()],
      ] as const) {
        await as(c);
        r[label] = await code(tx, (sp) =>
          sp.execute(sql`update password_reset_token set ended_at = now(), end_reason = 'email_changed' where token_hash = ${hash}`),
        );
      }
      await as(staff("owner"));
      r.read = await code(tx, (sp) => sp.execute(sql`select end_reason from password_reset_token`));
      await as(anonymous());
      r.stillValid = await check(tx, hash);
      return r;
    });
    expect(out).toEqual({ owner: "42501", system: "42501", anonymous: "42501", read: "42501", stillValid: "valid" });
  });

  it("the owner role inside a definer may end a link only as email_changed, and only as the owner actor", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const sales = userOf("sales").id;
      await rawContext(tx, { tenantId: A.id, actor: "system" });
      const [m] = await tx`insert into staff_message (tenant_id, message_type, user_id) values (${A.id}, 'password_reset', ${sales}) returning id`;
      const h = tokenHash();
      await tx`select app_password_reset_mint(${m.id as string}, ${h})`;
      const attempt = async (reason: string) =>
        tx
          .savepoint((sp) => sp`update password_reset_token set ended_at = now(), end_reason = ${reason} where token_hash = ${h} returning 1`)
          .then((r) => (r.length === 1 ? "ended" : "hidden"))
          .catch((e: { code?: string }) => String(e.code));
      await rawContext(tx, { tenantId: A.id, actor: "user", userId: userOf("owner").id, role: "owner" });
      const ownerOther = await attempt("replaced");
      await rawContext(tx, { tenantId: A.id, actor: "user", userId: userOf("hr").id, role: "hr" });
      const hr = await attempt("email_changed");
      await rawContext(tx, { tenantId: A.id, actor: "user", userId: userOf("owner").id, role: "owner" });
      const owner = await attempt("email_changed");
      return { ownerOther, hr, owner };
    });
    expect(out).toEqual({ ownerOther: "42501", hr: "hidden", owner: "ended" });
  });

  it("an email change waits for a delivery that has read the address (the recipient read locks the login's row)", async () => {
    // The worker's transaction reads the recipient and holds; a change of the same login's row in
    // another transaction must wait (lock_timeout -> 55P03). A name change is used: it takes the
    // weaker row lock (FOR NO KEY UPDATE) that the staff message's foreign key alone would not block,
    // so only the recipient read's FOR SHARE can make it wait. Control: without the read it passes.
    const sales = userOf("sales").id;
    async function run(readRecipient: boolean): Promise<string | null> {
      let release!: () => void;
      const hold = new Promise<void>((r) => (release = r));
      let ready!: () => void;
      const isReady = new Promise<void>((r) => (ready = r));
      const worker = scenario(async (tx, as) => {
        await as(system());
        const [m] = await rows<{ id: string }>(tx, sql`insert into staff_message (tenant_id, message_type, user_id) values (${A.id}, 'password_reset', ${sales}) returning id`);
        if (readRecipient) await tx.execute(sql`select email from app_staff_message_recipient(${m.id})`);
        ready();
        await hold;
      });
      try {
        await isReady;
        return await scenario(async (tx, as) => {
          await as(staff("owner"));
          await tx.execute(sql`set local lock_timeout = '300ms'`);
          return code(tx, (sp) => sp.execute(sql`update app_user set full_name = 'Tên Khác (Mẫu)' where id = ${sales}`));
        });
      } finally {
        release();
        await worker;
      }
    }
    expect(await run(true)).toBe("55P03");
    expect(await run(false)).toBeNull();
  });
});

describe("rollback of 0130", () => {
  type State = { ubw: boolean; effects: boolean; check: boolean; recipientVolatile: string; selectQual: string; constraint: string };
  async function state(tx: postgres.TransactionSql): Promise<State> {
    const [f] = await tx`select pg_get_functiondef('app_user_branch_write_allowed'::regproc) as ubw,
                                pg_get_functiondef('app_user_status_effects'::regproc) as effects,
                                pg_get_functiondef('app_password_reset_check'::regproc) as chk,
                                (select provolatile::text from pg_proc where proname = 'app_staff_message_recipient') as vol,
                                (select qual from pg_policies where tablename = 'password_reset_token' and policyname = 'password_reset_token_select') as sel,
                                (select pg_get_constraintdef(oid) from pg_constraint where conname = 'password_reset_token_end_reason_check') as con`;
    return {
      ubw: (f.ubw as string).includes("public.teacher t"),
      effects: (f.effects as string).includes("'email_changed'"),
      check: (f.chk as string).includes("l.end_reason IS NOT NULL OR"),
      recipientVolatile: f.vol as string,
      selectQual: f.sel as string,
      constraint: f.con as string,
    };
  }

  it("ROLLBACK_0130 restores 0118's / 0114's / 0124's definitions and rewrites email_changed links; REAPPLY_0130 re-applies cleanly", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      // A link ended by an email change, so the down script has a row to rewrite.
      const sales = userOf("sales").id;
      await rawContext(tx, { tenantId: A.id, actor: "system" });
      const [m] = await tx`insert into staff_message (tenant_id, message_type, user_id) values (${A.id}, 'password_reset', ${sales}) returning id`;
      const h = tokenHash();
      await tx`select app_password_reset_mint(${m.id as string}, ${h})`;
      await rawContext(tx, { tenantId: A.id, actor: "user", userId: userOf("owner").id, role: "owner" });
      await tx`update app_user set email = ${fakeEmail("sua")} where id = ${sales}`;
      await tx.unsafe(ROLLBACK_0130);
      const after = await state(tx);
      await rawContext(tx, { tenantId: A.id, actor: "system" });
      const [r] = await tx`select end_reason from password_reset_token where token_hash = ${h}`;
      await rawContext(tx, { tenantId: A.id, actor: "anonymous" });
      const [c] = await tx`select app_password_reset_check(${h}) as o`;
      const [forced] = await tx`select relforcerowsecurity as f from pg_class where relname = 'password_reset_token'`;
      const [trg] = await tx`select tgenabled::text as e from pg_trigger where tgname = 'password_reset_token_guard'`;
      await tx.unsafe(REAPPLY_0130);
      const again = await state(tx);
      return { before, after, again, rewritten: r.end_reason as string, check: c.o as string, forced: forced.f as boolean, guard: trg.e as string };
    });
    expect(out.before).toMatchObject({ ubw: true, effects: true, check: true, recipientVolatile: "v" });
    expect(out.before.selectQual).toContain("'user'");
    expect(out.before.constraint).toContain("'email_changed'");
    expect(out.after).toMatchObject({ ubw: false, effects: false, check: false, recipientVolatile: "s" });
    expect(out.after.selectQual).not.toContain("'user'");
    expect(out.after.constraint).not.toContain("'email_changed'");
    expect(out.rewritten).toBe("replaced");
    expect(out.check).toBe("expired");
    expect(out.forced).toBe(true);
    expect(out.guard).toBe("O");
    expect(out.again).toEqual(out.before);
  });

  it("the chain: ROLLBACK_0129 (and so ROLLBACK_0125 and ROLLBACK_0124) rolls 0130 back first and REAPPLY_0129 re-applies it last", async () => {
    expect(ROLLBACK_0129).toBe(`${ROLLBACK_0130}\n${DOWN_0129}`);
    expect(REAPPLY_0129).toBe(`${UP_0129}\n${REAPPLY_0130}`);
    expect(ROLLBACK_0125).toBe(`${ROLLBACK_0129}\n${CLEAR_0125}\n${DOWN_0125}`);
    expect(REAPPLY_0125).toBe(`${UP_0125}\n${REAPPLY_0129}`);
    expect(ROLLBACK_0124.startsWith(`${ROLLBACK_0125}\n`)).toBe(true);
    expect(REAPPLY_0124.endsWith(`\n${REAPPLY_0125}`)).toBe(true);
    expect(ROLLBACK_0124.split(DOWN_0130).length).toBe(2);
    expect(REAPPLY_0124.split(UP_0130).length).toBe(2);
    // 0132 (#126, idx 102) is newer: ROLLBACK_0130 runs it first, REAPPLY_0130 re-applies it last.
    expect(ROLLBACK_0130).toBe(`${ROLLBACK_0132}\n${DOWN_0130}`);
    expect(REAPPLY_0130).toBe(`${UP_0130}\n${REAPPLY_0132}`);
    expect(ROLLBACK_0124.split(DOWN_0132).length).toBe(2);
    expect(REAPPLY_0124.split(UP_0132).length).toBe(2);
    // 0133 (#139, idx 103) is newer still and reached only through 0132, once.
    expect(ROLLBACK_0132).toBe(`${ROLLBACK_0133}\n${CLEAR_0132}\n${DOWN_0132}`);
    expect(REAPPLY_0132).toBe(`${UP_0132}\n${REAPPLY_0133}`);
    expect(ROLLBACK_0124.split(DOWN_0133).length).toBe(2);
    expect(REAPPLY_0124.split(UP_0133).length).toBe(2);
    // 0136 (#119, idx 105) is newer still, reached only through 0133 and 0135, once.
    expect(ROLLBACK_0124.split(DOWN_0136).length).toBe(2);
    expect(REAPPLY_0124.split(UP_0136).length).toBe(2);
    const out = await ownerRolledBack(async (tx) => {
      await tx.unsafe(ROLLBACK_0124);
      const mid = await state(tx);
      await tx.unsafe(REAPPLY_0124);
      return { mid, end: await state(tx) };
    });
    expect(out.mid.ubw).toBe(false);
    expect(out.end).toMatchObject({ ubw: true, effects: true, check: true, recipientVolatile: "v" });
  });
});

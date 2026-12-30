// Support accounts, sign-in and second factor in the database (issue #185, migration 0194; ADR 0027 §2-§4, required
// tests 5 and 7). The password and code themselves are checked by the app (PR 6); here `verified` stands for its answer.
import type postgres from "postgres";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  asAdmin, cleanUp, code, connect, createAdmin, digest, entries, HASH_PLACEHOLDER, maintenance, newHash, NO_SUPPORT_LOGIN, notices, open, openVisit,
  request, decide, signIn, step, viewOpen, type Admin,
} from "./support-access-helpers";

type Begin = { attempt_id: string | null; outcome: string; admin_id: string | null; password_hash: string | null; totp_secret: string | null };

describe.skipIf(NO_SUPPORT_LOGIN)("support accounts and sign-in (0194)", () => {
  let c: { app: postgres.Sql; owner: postgres.Sql; support: postgres.Sql };
  beforeAll(() => {
    c = { app: connect("app"), owner: connect("owner"), support: connect("support", 5) };
  });
  beforeEach(() => cleanUp(c.owner));
  afterAll(async () => {
    await cleanUp(c.owner);
    await Promise.all(Object.values(c).map((s) => s.end({ timeout: 5 })));
  });

  const begin = async (email: string, hmac: Buffer, ip = digest()) =>
    ({ ...(await c.support<Begin[]>`select * from app_admin_sign_in_begin(${email}, ${hmac}, ${ip})`)[0] }) as Begin;
  const finish = async (attempt: string | null, verified = true, at = step(), hash = newHash()) =>
    (await c.support<{ r: string }[]>`select app_admin_sign_in_finish(${attempt}, ${verified}, ${at}, ${hash}) as r`)[0].r;
  const events = async () => (await c.owner<{ event: string; reason: string | null }[]>`select event, data->>'reason' as reason from platform_admin_event order by id`).map((e) => (e.reason ? `${e.event}:${e.reason}` : e.event));
  const account = async (a: Admin) => ({ ...(await c.owner`select status, failed_in_a_row as failed from platform_admin where id = ${a.id}`)[0] });
  const resetStep = (a: Admin) => c.owner`update platform_admin_credential set last_totp_step = 0 where platform_admin_id = ${a.id}`;
  const setFailed = (a: Admin, n: number) => c.owner`update platform_admin set failed_in_a_row = ${n} where id = ${a.id}`;
  const touch = (session: string) => asAdmin(c.support, session, async (q) => (await q`select * from app_admin_session_touch()`).length);

  it("only the operator's login manages accounts", async () => {
    for (const db of [c.app, c.support]) {
      expect(await code(db`select app_admin_account_create('x@example.com', 'HT-99', ${newHash()})`)).toBe("42501");
      expect(await code(db`select app_admin_account_disable(${crypto.randomUUID()})`)).toBe("42501");
      expect(await code(db`select * from platform_admin`)).toBe("42501");
    }
    expect(await code(c.app`select * from app_admin_sign_in_begin('x@example.com', ${digest()}, ${digest()})`)).toBe("42501");
    // The owner's login has the privilege as the functions' owner; the functions refuse it.
    expect(await code(c.owner`select * from app_admin_sign_in_begin('x@example.com', ${digest()}, ${digest()})`)).toBe("42501");
  });

  it("a setup link works once, for 30 minutes, and activates the account", async () => {
    const token = newHash();
    const [{ id }] = await c.owner`select app_admin_account_create('new@example.com', 'HT-98', ${token}) as id`;
    const check = async (t: string) => ({ ...(await c.support`select outcome, admin_id, email from app_admin_setup_check(${t})`)[0] });
    const complete = async (t: string, at = step()) => (await c.support`select app_admin_setup_complete(${t}, ${HASH_PLACEHOLDER}, 'v1.test', ${at}) as r`)[0].r;
    expect(await check(token)).toEqual({ outcome: "ok", admin_id: id, email: "new@example.com" });
    const invalid = { outcome: "invalid", admin_id: null, email: null };
    expect(await check(newHash())).toEqual(invalid);
    expect(await complete(newHash())).toBe("invalid");
    expect(await complete(token, step() + 10)).toBe("invalid");
    await c.owner`update platform_admin_setup_token set expires_at = now() - interval '1 second' where platform_admin_id = ${id}`;
    expect([await check(token), await complete(token)]).toEqual([invalid, "invalid"]);
    await c.owner`update platform_admin_setup_token set expires_at = now() + interval '1 minute' where platform_admin_id = ${id}`;
    expect(await complete(token)).toBe("ok");
    expect([await check(token), await complete(token)]).toEqual([invalid, "invalid"]);
    expect(await events()).toEqual(["account.created", "account.setup_completed"]);
  });

  it("gives an unknown, invited, locked or disabled account the same answer, also with the right password and code", async () => {
    const [locked, disabled] = [await createAdmin(c.owner, c.support), await createAdmin(c.owner, c.support)];
    await c.owner`update platform_admin set status = 'locked' where id = ${locked.id}`;
    await c.owner`select app_admin_account_disable(${disabled.id})`;
    await c.owner`select app_admin_account_create('invited@example.com', 'HT-97', ${newHash()})`;
    for (const email of ["nobody@example.com", "invited@example.com", locked.email, disabled.email]) {
      const b = await begin(email, digest());
      expect(b, email).toEqual({ attempt_id: expect.any(String), outcome: "ok", admin_id: null, password_hash: null, totp_secret: null });
      expect(await finish(b.attempt_id), email).toBe("refused");
    }
    const active = await createAdmin(c.owner, c.support);
    expect(await finish((await begin(active.email, active.emailHmac)).attempt_id, false)).toBe("refused");
    expect((await events()).filter((e) => e.startsWith("sign_in"))).toEqual([
      "sign_in_failed:unknown_account", "sign_in_failed:invited", "sign_in_failed:locked", "sign_in_failed:disabled", "sign_in_failed:not_verified",
    ]);
  });

  it("counts attempts the same for known and unknown emails, per email and per IP, also in parallel", async () => {
    const a = await createAdmin(c.owner, c.support);
    for (const [email, hmac] of [[a.email, a.emailHmac], ["nobody@example.com", digest()]] as const) {
      const all = await Promise.all(Array.from({ length: 8 }, () => begin(email, hmac)));
      expect(all.map((b) => b.outcome).sort(), email).toEqual([...Array(5).fill("ok"), ...Array(3).fill("too_many_attempts")]);
      expect(all.filter((b) => b.outcome !== "ok").every((b) => b.attempt_id === null && b.admin_id === null)).toBe(true);
    }
    const ip = digest();
    const byIp = [];
    for (let i = 0; i < 7; i++) byIp.push((await begin(`nobody${i}@example.com`, digest(), ip)).outcome);
    expect(byIp).toEqual([...Array(5).fill("ok"), "too_many_attempts", "too_many_attempts"]);
    // Refused requests write one event per IP and window, not one each.
    const [{ n }] = await c.owner`select count(*)::int as n from platform_admin_event where event = 'sign_in_limited' and ip_key = ${ip}`;
    expect(n).toBe(1);
  });

  it("an attempt works once, within 60 seconds, for its own kind and session", async () => {
    const a = await createAdmin(c.owner, c.support);
    await resetStep(a);
    const first = await begin(a.email, a.emailHmac);
    const session = newHash();
    expect(await finish(first.attempt_id, true, step(), session)).toBe("ok");
    await resetStep(a);
    expect(await finish(first.attempt_id)).toBe("refused");
    const failed = await begin(a.email, a.emailHmac);
    expect([await finish(failed.attempt_id, false), await finish(failed.attempt_id)]).toEqual(["refused", "refused"]);
    const late = await begin(a.email, a.emailHmac);
    await c.owner`update platform_admin_attempt set expires_at = now() - interval '1 second' where id = ${late.attempt_id}`;
    expect(await finish(late.attempt_id)).toBe("refused");
    expect(await finish(crypto.randomUUID())).toBe("refused");
    expect(await touch(session)).toBe(1); // none of them touched the running session

    const { id } = await request(c.support, session);
    await decide(c.app, id);
    const stepUp = () => asAdmin(c.support, session, async (q) => (await q`select * from app_admin_step_up_begin(${digest()})`)[0]);
    const openWith = (s: string, attempt: string | null) =>
      asAdmin(c.support, s, async (q) => (await q`select outcome from app_support_visit_open(${id}, ${attempt}, true, ${step()})`)[0].outcome);
    const signInAttempt = await begin(a.email, a.emailHmac);
    expect(await openWith(session, signInAttempt.attempt_id)).toBe("refused"); // the other kind
    const s1 = await stepUp();
    expect(s1).toMatchObject({ outcome: "ok", totp_secret: "v1.test" });
    expect(await finish(s1.attempt_id)).toBe("refused");
    const other = await createAdmin(c.owner, c.support);
    expect(await openWith(await signIn(c.owner, c.support, other), s1.attempt_id)).toBe("refused"); // another account
    const newer = await signIn(c.owner, c.support, a);
    await resetStep(a);
    expect(await openWith(newer, s1.attempt_id)).toBe("refused"); // the person's next session
    expect(await openWith(session, s1.attempt_id)).toBe("no_session");
  });

  it("accepts each code step once and only near the current time", async () => {
    const a = await createAdmin(c.owner, c.support);
    await resetStep(a);
    const now = step();
    const [x, y] = [await begin(a.email, a.emailHmac), await begin(a.email, a.emailHmac)];
    expect((await Promise.all([finish(x.attempt_id, true, now), finish(y.attempt_id, true, now)])).sort()).toEqual(["ok", "refused"]);
    expect(await events()).toContain("sign_in_failed:code_reused");
    expect(await finish((await begin(a.email, a.emailHmac)).attempt_id, true, now - 1)).toBe("refused");
    expect(await finish((await begin(a.email, a.emailHmac)).attempt_id, true, now + 10)).toBe("refused");
    expect(await events()).toContain("sign_in_failed:step_out_of_range");
  });

  it("a successful sign-in starts the failures in a row again, but not the 15-minute counts", async () => {
    const a = await createAdmin(c.owner, c.support);
    await setFailed(a, 8);
    expect(await finish((await begin(a.email, a.emailHmac)).attempt_id, false)).toBe("refused");
    expect(await account(a)).toEqual({ status: "active", failed: 9 });
    await signIn(c.owner, c.support, a); // the 10th check, and it succeeds
    expect(await account(a)).toEqual({ status: "active", failed: 0 });
    for (let i = 0; i < 4; i++) expect((await begin(a.email, a.emailHmac)).outcome).toBe("ok");
    expect((await begin(a.email, a.emailHmac)).outcome).toBe("too_many_attempts"); // 1 + 4 failed
  });

  it("the 10th failure in a row locks the account, which ends its session, requests and running visit", async () => {
    const a = await createAdmin(c.owner, c.support);
    const session = await signIn(c.owner, c.support, a);
    const visit = await openVisit(c, a, session);
    const { id: waiting } = await request(c.support, session, "00000000-0000-0000-0000-000000000000").then(async () => {
      const [{ id }] = await c.owner`select tenant_id as id from tenant_domain where subdomain = 'mau-b'`;
      return request(c.support, session, id);
    });
    await setFailed(a, 9);
    expect(await finish((await begin(a.email, a.emailHmac)).attempt_id, false)).toBe("refused");
    expect(await account(a)).toMatchObject({ status: "locked" });
    expect(await touch(session)).toBe(0);
    expect(await viewOpen(c.support, session, visit)).toMatchObject({ outcome: "no_session" });
    // The lock is the support account's own doing; the owners hear about the visit, not about the request.
    expect((await entries(c.owner, visit)).at(-1)).toMatchObject({ action: "support.ended", actor_type: "platform", platform_admin_id: a.id, data: { endReason: "account_closed" } });
    expect((await entries(c.owner, waiting)).at(-1)).toMatchObject({ action: "support.withdrawn", data: { endReason: "account_closed" } });
    expect((await notices(c.owner, visit)).map((n) => n.kind)).toContain("support.ended");
    expect((await notices(c.owner, waiting)).map((n) => n.kind)).toEqual(["support.requested"]);
    // Checks that were started and broken off count too.
    const b = await createAdmin(c.owner, c.support);
    await setFailed(b, 10);
    expect(await begin(b.email, b.emailHmac)).toMatchObject({ outcome: "ok", admin_id: null });
    expect(await account(b)).toMatchObject({ status: "locked" });
    await c.owner`select app_admin_account_unlock(${b.id})`;
    await signIn(c.owner, c.support, b);
  });

  it("limits code checks per account; a right code takes only its own count back", async () => {
    const a = await createAdmin(c.owner, c.support);
    const session = await signIn(c.owner, c.support, a);
    const { id } = await request(c.support, session);
    await setFailed(a, 3);
    expect(await open(c.owner, c.support, a, session, id)).toMatchObject({ outcome: "not_possible" }); // the code was right
    expect(await account(a)).toMatchObject({ failed: 3 });
    const outcomes = [];
    for (let i = 0; i < 6; i++) outcomes.push(await asAdmin(c.support, session, async (q) => (await q`select outcome from app_admin_step_up_begin(${digest()})`)[0].outcome));
    expect(outcomes).toEqual([...Array(5).fill("ok"), "too_many_attempts"]);
    expect(await account(a)).toMatchObject({ failed: 8 });
  });

  it("a session ends after 15 idle minutes or 4 hours, at sign-out, and with the next sign-in", async () => {
    const a = await createAdmin(c.owner, c.support);
    const s1 = await signIn(c.owner, c.support, a);
    expect(await touch(s1)).toBe(1);
    const shift = (what: string) => c.owner.unsafe(`update platform_admin_session set ${what} where token_hash = '${s1}'`);
    await shift("idle_expires_at = now() - interval '1 second'");
    expect(await touch(s1)).toBe(0);
    await shift("idle_expires_at = now() + interval '1 minute'");
    expect(await touch(s1)).toBe(1);
    await shift("expires_at = now() - interval '1 second', idle_expires_at = now() - interval '1 second'");
    expect(await touch(s1)).toBe(0);
    const s2 = await signIn(c.owner, c.support, a);
    const s3 = await signIn(c.owner, c.support, a);
    expect([await touch(s2), await touch(s3)]).toEqual([0, 1]);
    await asAdmin(c.support, s3, (q) => q`select app_admin_sign_out()`);
    expect(await touch(s3)).toBe(0);
    expect(await touch(newHash())).toBe(0);
  });

  it("disable and reset by the operator end everything, with `system` as the actor in the center's log", async () => {
    const [a, b] = [await createAdmin(c.owner, c.support), await createAdmin(c.owner, c.support)];
    const [sa, sb] = [await signIn(c.owner, c.support, a), await signIn(c.owner, c.support, b)];
    const visit = await openVisit(c, a, sa);
    const { id: approved } = await request(c.support, sb);
    await decide(c.app, approved);
    await c.owner`select app_admin_account_disable(${a.id})`;
    const token = newHash();
    await c.owner`select app_admin_account_reset(${b.id}, ${token})`;
    expect([await touch(sa), await touch(sb)]).toEqual([0, 0]);
    expect((await entries(c.owner, visit)).at(-1)).toMatchObject({ action: "support.ended", actor_type: "system", platform_admin_id: null });
    expect((await entries(c.owner, approved)).at(-1)).toMatchObject({ action: "support.withdrawn", actor_type: "system" });
    expect((await c.owner`select 1 from platform_admin_credential where platform_admin_id in (${a.id}, ${b.id})`).length).toBe(0);
    expect(await code(c.owner`select app_admin_account_reset(${a.id}, ${newHash()})`)).toBe("P0002"); // disabled stays disabled
    expect((await c.support`select outcome from app_admin_setup_check(${token})`)[0].outcome).toBe("ok");
  });

  it("a check started before a reset, disable or lock cannot be finished after it, also when the account is active again", async () => {
    const setUp = async (token: string) =>
      expect((await c.support`select app_admin_setup_complete(${token}, ${HASH_PLACEHOLDER}, 'v1.test', ${step() - 1}) as r`)[0].r).toBe("ok");
    const unused = async (a: Admin) => (await c.owner`select 1 from platform_admin_attempt where platform_admin_id = ${a.id} and used_at is null`).length;

    const a = await createAdmin(c.owner, c.support);
    const old = await begin(a.email, a.emailHmac);
    const token = newHash();
    await c.owner`select app_admin_account_reset(${a.id}, ${token})`;
    expect(await unused(a)).toBe(0);
    await setUp(token); // within the attempt's 60 seconds
    const session = newHash();
    expect(await finish(old.attempt_id, true, step(), session)).toBe("refused");
    expect(await touch(session)).toBe(0);
    expect((await events()).at(-1)).toBe("sign_in_failed:attempt_invalid");
    await signIn(c.owner, c.support, a);

    const b = await createAdmin(c.owner, c.support);
    const pending = await begin(b.email, b.emailHmac);
    await setFailed(b, 9);
    expect(await finish((await begin(b.email, b.emailHmac)).attempt_id, false)).toBe("refused");
    expect(await account(b)).toMatchObject({ status: "locked" });
    expect(await unused(b)).toBe(0);
    await c.owner`select app_admin_account_unlock(${b.id})`;
    expect(await finish(pending.attempt_id)).toBe("refused");

    // Another account's running check is not touched.
    const other = await begin(a.email, a.emailHmac);
    await begin(b.email, b.emailHmac);
    await c.owner`select app_admin_account_disable(${b.id})`;
    expect([await unused(b), await unused(a)]).toEqual([0, 1]);
    await resetStep(a);
    expect(await finish(other.attempt_id)).toBe("ok");
  });

  it("the event log is append-only and accounts are never deleted, for the owner's login too", async () => {
    const a = await createAdmin(c.owner, c.support);
    expect((await c.owner`update platform_admin_event set event = 'sign_in'`).count).toBe(0);
    expect((await c.owner`delete from platform_admin_event`).count).toBe(0);
    expect((await c.owner`delete from platform_admin where id = ${a.id}`).count).toBe(0);
    expect(await maintenance(c.owner, async (q) => (await q`select 1 from platform_admin_event`).length)).toBe(2);
  });
});

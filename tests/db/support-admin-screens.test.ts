// The support person's side of a visit (ADR 0027 §13 PR 8) through the same service the admin screens call, on the
// real iem_support login: find, ask, approve, open with a fresh code, read the three views, end.
import { randomBytes } from "node:crypto";
import { inspect } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db } from "../../src/db/client";
import { totpCipher, type AdminKeys } from "../../src/features/support-access/admin/keys";
import { adminSession, type AdminSession } from "../../src/features/support-access/admin/session";
import {
  createRequest, endVisit, findCenter, getRequest, listRequests, openVisit, readView, withdrawRequest,
} from "../../src/features/support-access/admin/visits";
import { base32Decode, base32Encode, generateTotpSecret, totpCode, totpStep } from "../../src/lib/auth/admin/totp";
import { hashSessionToken } from "../../src/lib/auth/token";
import { A, age, cleanUp, connect, createAdmin, decide, entries, maintenance, NO_SUPPORT_LOGIN, ownerEnd, signIn } from "./support-access-helpers";
import { dbTestEnv } from "./load-env";

const env = dbTestEnv();
const keys: AdminKeys = { hmacKey: "test-only-admin-hmac-key-0123456789", totpKey: randomBytes(32).toString("base64") };
const MARKER = "fake-marker-mo-ta-khong-duoc-in-ra";

describe.skipIf(NO_SUPPORT_LOGIN)("platform support: the admin screens' service (ADR 0027)", () => {
  const owner = connect("owner");
  const support = connect("support");
  const app = connect("app");
  let supportDb: { db: Db; close: () => Promise<void> };
  let db: Db;
  let session: AdminSession;
  const secret = generateTotpSecret();
  const token = randomBytes(32).toString("base64url");

  const options = () => ({ db, keys });
  const code = () => totpCode(base32Decode(base32Encode(secret)), totpStep(new Date()));
  /** The step used at sign-in or at the last opening may be used again. */
  const freshStep = () => owner`update platform_admin_credential set last_totp_step = 0 where platform_admin_id = ${session.adminId}`;

  beforeAll(async () => {
    supportDb = createDb(env.DATABASE_SUPPORT_URL!, { max: 2 });
    db = supportDb.db;
    await cleanUp(owner);
    const admin = await createAdmin(owner, support);
    await maintenance(owner, (q) => q`update platform_admin_credential set totp_secret_encrypted = ${totpCipher(keys).encrypt(secret, admin.id)}
                                       where platform_admin_id = ${admin.id}`);
    const hash = await signIn(owner, support, admin);
    // The helper's session hash, swapped for the hash of a cookie token the app side can name.
    await maintenance(owner, (q) => q`update platform_admin_session set token_hash = ${hashSessionToken(token)} where token_hash = ${hash}`);
    session = (await adminSession(token, db))!;
  });
  afterAll(async () => {
    await cleanUp(owner);
    await supportDb?.close();
    await Promise.all([owner.end(), support.end(), app.end()]);
  });

  async function center() {
    const [row] = await owner<{ subdomain: string }[]>`select subdomain from tenant_domain where tenant_id = ${A.id} limit 1`;
    return (await findCenter(session, `  ${row!.subdomain.toUpperCase()} `, options()))!;
  }
  async function ask(reason = `Kiểm tra mẫu ${MARKER}`) {
    expect(await createRequest(session, { tenantId: A.id, reasonCode: "delivery", reason, minutes: "30" }, options())).toBe("ok");
    return (await listRequests(session, options()))[0]!;
  }

  it("finds a center by its exact address only", async () => {
    expect(await center()).toMatchObject({ tenant_id: A.id, status: "active" });
    for (const typed of ["khong-co", "", "a%", "x".repeat(100)]) expect(await findCenter(session, typed, options()), typed).toBeNull();
  });

  it("validates a request before the database", async () => {
    const good = { tenantId: A.id, reasonCode: "delivery", reason: "Mô tả đủ dài để gửi đi", minutes: "30" };
    expect(await createRequest(session, { ...good, reason: "  ngắn  " }, options())).toBe("invalid_reason");
    expect(await createRequest(session, { ...good, reason: "a".repeat(501) }, options())).toBe("invalid_reason");
    for (const bad of [{ ...good, minutes: "45" }, { ...good, reasonCode: "money" }, { ...good, tenantId: "x" }]) {
      expect(await createRequest(session, bad, options()), JSON.stringify(bad)).toBe("invalid");
    }
    expect(await listRequests(session, options())).toEqual([]);
  });

  it("withdraws, and runs a visit from the request to the owner's End now", async () => {
    const first = await ask();
    expect(await withdrawRequest(session, first.id, options())).toBe("ok");
    expect(await withdrawRequest(session, first.id, options())).toBe("not_possible");
    expect(await withdrawRequest(session, "not-an-id", options())).toBe("not_found");

    const r = await ask();
    await freshStep();
    expect(await openVisit(session, { id: r.id, code: code(), ip: null }, options())).toBe("not_possible");
    expect(await decide(app, r.id)).toBe("ok");
    // A wrong code, then the code that signed in (already used).
    expect(await openVisit(session, { id: r.id, code: "000000x", ip: null }, options())).toBe("refused");
    await freshStep();
    expect(await openVisit(session, { id: r.id, code: code(), ip: null }, options())).toBe("ok");

    const overview = await readView(session, r.id, "overview", options());
    expect(overview.kind).toBe("ok");
    if (overview.kind !== "ok") return;
    expect(overview.data.branches).toHaveLength(A.branches.length);
    expect(overview.data.staff.every((s) => typeof s.count === "number")).toBe(true);
    expect(overview.request.expires_at).toBeInstanceOf(Date);
    for (const view of ["delivery", "imports"] as const) {
      const result = await readView(session, r.id, view, options());
      expect(result.kind, view).toBe("ok");
      // Nothing of a person in anything that was returned.
      for (const u of A.users) expect(inspect(result, { depth: 6 })).not.toContain(u.email);
    }
    // One entry per screen, in the center's own records. Row security hides both tables from a plain query.
    const views = await maintenance(owner, async (q) => (await q<{ tenant_id: string; view_code: string }[]>`
      select tenant_id, view_code from support_view where support_access_id = ${r.id} order by view_code`).map((v) => ({ ...v })));
    expect(views).toEqual(["delivery", "imports", "overview"].map((view_code) => ({ tenant_id: A.id, view_code })));
    const viewed = (await entries(owner, r.id)).filter((e) => e.action === "support.viewed");
    expect(viewed.map((e) => e.data?.view)).toEqual(["overview", "delivery", "imports"]);
    for (const e of viewed) expect(e).toMatchObject({ tenant_id: A.id, actor_type: "platform", platform_admin_id: session.adminId });

    expect(await ownerEnd(app, r.id)).toBe("ok");
    const after = await readView(session, r.id, "overview", options());
    expect(after).toMatchObject({ kind: "closed", request: { state: "ended", end_reason: "owner_ended" } });
    expect(await endVisit(session, r.id, options())).toBe("not_possible");
  });

  it("an approved visit nobody opened lapses, and cannot be opened or read", async () => {
    const r = await ask();
    expect(await decide(app, r.id)).toBe("ok");
    await age(owner, r.id, "25 hours");
    expect(await getRequest(session, r.id, options())).toMatchObject({ state: "lapsed", opened_at: null, decided_at: expect.any(Date) });
    await freshStep();
    expect(await openVisit(session, { id: r.id, code: code(), ip: null }, options())).toBe("not_possible");
    expect((await readView(session, r.id, "overview", options())).kind).toBe("closed");
    await age(owner, r.id, "2 days");
  });

  it("answers another support person 'not found' for this one's request and visit ids, and records nothing", async () => {
    const r = await ask();
    expect(await decide(app, r.id)).toBe("ok");
    const otherAdmin = await createAdmin(owner, support);
    await maintenance(owner, (q) => q`update platform_admin_credential set totp_secret_encrypted = ${totpCipher(keys).encrypt(secret, otherAdmin.id)}
                                       where platform_admin_id = ${otherAdmin.id}`);
    const otherToken = randomBytes(32).toString("base64url");
    const hash = await signIn(owner, support, otherAdmin);
    await maintenance(owner, (q) => q`update platform_admin_session set token_hash = ${hashSessionToken(otherToken)} where token_hash = ${hash}`);
    const other = (await adminSession(otherToken, db))!;
    const attempt = async () => {
      expect(await listRequests(other, options())).toEqual([]);
      expect(await getRequest(other, r.id, options())).toBeNull();
      expect(await withdrawRequest(other, r.id, options())).toBe("not_found");
      expect(await endVisit(other, r.id, options())).toBe("not_found");
      for (const view of ["overview", "delivery", "imports"] as const) expect(await readView(other, r.id, view, options())).toEqual({ kind: "not_found" });
      await owner`update platform_admin_credential set last_totp_step = 0 where platform_admin_id = ${other.adminId}`;
      expect(await openVisit(other, { id: r.id, code: code(), ip: null }, options())).toBe("not_found");
    };
    await attempt(); // approved, not opened
    await freshStep();
    expect(await openVisit(session, { id: r.id, code: code(), ip: null }, options())).toBe("ok");
    await attempt(); // open
    expect((await getRequest(session, r.id, options()))?.state).toBe("open");
    expect((await entries(owner, r.id)).map((e) => e.action)).toEqual(["support.requested", "support.approved", "support.opened"]);
    expect(await endVisit(session, r.id, options())).toBe("ok");
    await age(owner, r.id, "2 days");
  });

  it("support ends its own visit, and time running out closes it", async () => {
    for (const how of ["end", "expire"] as const) {
      const r = await ask();
      await decide(app, r.id);
      await freshStep();
      expect(await openVisit(session, { id: r.id, code: code(), ip: null }, options())).toBe("ok");
      if (how === "end") expect(await endVisit(session, r.id, options())).toBe("ok");
      else await age(owner, r.id, "31 minutes");
      expect(await readView(session, r.id, "imports", options())).toMatchObject({ kind: "closed", request: { state: how === "end" ? "ended" : "expired" } });
      await age(owner, r.id, "2 days");
    }
  });

  it("a failed call carries none of the inputs", async () => {
    const broken = createDb(env.DATABASE_URL!, { max: 1 });
    try {
      // The web app's login may not call the support functions: 42501.
      const error = await createRequest(session, { tenantId: A.id, reasonCode: "other", reason: `Lỗi mẫu ${MARKER}`, minutes: 15 }, { db: broken.db }).catch((e) => e);
      expect(error).toMatchObject({ name: "SupportDbError", code: "42501" });
      const shown = inspect(error, { depth: 6, showHidden: true });
      for (const secretText of [MARKER, session.sessionHash]) expect(shown).not.toContain(secretText);
    } finally {
      await broken.close();
    }
  });

  it("answers no_session once the session is gone", async () => {
    const r = await ask().catch(() => null);
    await maintenance(owner, (q) => q`update platform_admin_session set ended_at = now() where platform_admin_id = ${session.adminId}`);
    expect(await createRequest(session, { tenantId: A.id, reasonCode: "other", reason: "Mô tả đủ dài để gửi đi", minutes: 15 }, options())).toBe("no_session");
    expect(await openVisit(session, { id: r?.id ?? crypto.randomUUID(), code: "000000", ip: null }, options())).toBe("no_session");
  });
});

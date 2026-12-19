// Signed portal links (issue #79) and the portal address for `{lien_ket}` (issue #230 item 3):
// drizzle/0040_portal_links.sql, ADR 0010 §4, ADR 0011 §5. Runs as the APP role unless stated
// otherwise. Every case runs in a rolled-back transaction: the worker's part as the system actor,
// the visitor's part as the anonymous actor of the center, switched with setRequestContext.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { type StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { anonymousContext, type RequestContext } from "@/db/context";
import { generatePortalLinkToken, hashPortalLinkToken, isPortalLinkTargetPath, redactPortalLinkTokens } from "@/lib/auth/portal/link-contract";
import { ipRateLimitBucket } from "@/lib/auth/rate-limit";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";

const [A, B] = SEED_TENANTS;
const portal = A.records.portalAccount;

const userOf = (role: StaffRole, t = A) => t.users.find((x) => x.role === role)!;
function staff(role: StaffRole, t = A): RequestContext {
  const u = userOf(role, t);
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
const system = (t = A): RequestContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: t.branches.map((b) => b.id),
});
const anon = (t = A) => anonymousContext(t.id);

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

async function rows<T>(db: Db | Tx, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}
type PgErr = { code?: string; message: string };
async function pgError(p: Promise<unknown>): Promise<PgErr> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; code?: string; cause?: { message?: string; code?: string } };
    return { code: err.cause?.code ?? err.code, message: err.cause?.message ?? err.message };
  }
  throw new Error("expected the query to fail");
}
/** Run `q` in a savepoint and return its error, so the transaction goes on. */
const failsInSavepoint = (tx: Tx, q: ReturnType<typeof sql>) => pgError(tx.transaction(async (sp) => sp.execute(q)));

class Rollback extends Error {}
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, db?: Db): Promise<T> {
  let result: T | undefined;
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      db ?? app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
  return result as T;
}

const msgId = (n: number) => `00000000-0000-4000-8039-${String(n).padStart(12, "0")}`;
const BUCKET = "198.51.100.39/32";

/** As the system actor: a queued consent request to the seed portal account's guardian. */
async function linkMessage(tx: Tx, id: string, type = "consent_request", kind: "guardian" | "student" = "guardian") {
  await setRequestContext(tx, staff("owner"));
  const studentId = portal.studentIds[0];
  const [{ b }] = await rows<{ b: string }>(tx, sql`select branch_id as b from student where id = ${studentId}`);
  await setRequestContext(tx, system());
  await tx.execute(
    sql`insert into message (id, tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id,
                             related_type, related_id, occasion)
        values (${id}, ${A.id}, ${b}, ${type}, ${kind}, ${studentId}, ${kind === "guardian" ? portal.guardianId : null},
                'student', ${studentId}, ${`test0040_${id.slice(-4)}`})`,
  );
}

type Created = { portal_account_id: string; days: number };
async function create(tx: Tx, id: string, hash: string, target = "/portal/consent"): Promise<Created[]> {
  return rows<Created>(
    tx,
    sql`select portal_account_id::text,
               round(extract(epoch from expires_at - now()) / 86400)::int as days
          from app_portal_link_create(${id}, ${hash}, ${target})`,
  );
}

type Redeemed = {
  outcome: string;
  portal_account_id: string | null;
  kind: string | null;
  student_ids: string[];
  target_path: string | null;
  phone: string | null;
  phone_masked: string | null;
};
async function redeem(tx: Tx, hash: string, bucket: string | null = BUCKET, max = 20, windowMinutes = 15): Promise<Redeemed> {
  const [r] = await rows<Redeemed>(
    tx,
    sql`select outcome, portal_account_id::text, kind, student_ids::text[] as student_ids, target_path, phone, phone_masked
          from app_portal_link_redeem(${hash}, ${bucket}, ${max}::int, ${windowMinutes}::int)`,
  );
  return r;
}
const failures = async (tx: Tx, bucket = BUCKET) =>
  (await rows<{ n: number }>(tx, sql`select count(*)::int as n from code_check_failure where ip = ${bucket}::inet`))[0].n;

/** A minted link for the seed portal account, in this transaction; the context is left anonymous. */
async function minted(tx: Tx, n: number, target = "/portal/consent") {
  const token = generatePortalLinkToken();
  const hash = hashPortalLinkToken(token);
  await linkMessage(tx, msgId(n));
  const created = await create(tx, msgId(n), hash, target);
  await setRequestContext(tx, anon());
  return { token, hash, created };
}

const sortedChildren = [...portal.studentIds].sort();
const masked = `*******${portal.phone.slice(-3)}`;

describe("app_tenant_subdomain (#230 item 3)", () => {
  it("gives the system actor its own center's subdomain only", async () => {
    const read = (c: RequestContext) =>
      inRolledBack(c, async (tx) => (await rows<{ s: string | null }>(tx, sql`select app_tenant_subdomain() as s`))[0].s);
    expect(await read(system(A))).toBe(A.subdomain);
    expect(await read(system(B))).toBe(B.subdomain);
    for (const c of [staff("owner"), staff("branch_manager"), staff("teacher"), anon()]) {
      const e = await pgError(read(c));
      expect(e.code, JSON.stringify(c)).toBe("42501");
    }
  });
});

describe("app_portal_link_create (#79 AC1)", () => {
  it("mints a 7-day link for the recipient's own account; only the hash is stored", async () => {
    const { hash, created } = await inRolledBack(system(), (tx) => minted(tx, 1));
    expect(created).toEqual([{ portal_account_id: portal.id, days: 7 }]);
    // Rolled back: nothing left.
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("takes the lifetime from the tenant setting portal.link_valid_days (1..30)", async () => {
    const r = await inRolledBack(staff("owner"), async (tx) => {
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'portal.link_valid_days', '3'::jsonb)`);
      await linkMessage(tx, msgId(2));
      const three = await create(tx, msgId(2), "a1".repeat(32));
      await setRequestContext(tx, staff("owner"));
      await tx.execute(sql`update tenant_setting set value = '31'::jsonb where key = 'portal.link_valid_days'`);
      await setRequestContext(tx, system());
      const tooLong = await failsInSavepoint(tx, sql`select * from app_portal_link_create(${msgId(2)}, ${"a2".repeat(32)}, '/portal')`);
      return { three: three[0].days, tooLong: tooLong.code };
    });
    expect(r).toEqual({ three: 3, tooLong: "22023" });
  });

  it("refuses a malformed hash and any target outside the portal (path injection)", async () => {
    const r = await inRolledBack(system(), async (tx) => {
      await linkMessage(tx, msgId(3));
      const out: Record<string, string | undefined> = {};
      out.hash = (await failsInSavepoint(tx, sql`select * from app_portal_link_create(${msgId(3)}, 'not-a-hash', '/portal')`)).code;
      out.upper = (await failsInSavepoint(tx, sql`select * from app_portal_link_create(${msgId(3)}, ${"AB".repeat(32)}, '/portal')`)).code;
      for (const p of [
        "https://evil.example/portal",
        "//evil.example",
        "/portal//evil.example",
        "/portal/../staff",
        "/portal/%2e%2e/staff",
        "/staff/students",
        "/l/abc",
        "/portal\\evil",
        "/portal/x y",
        "/portal?next=%2F%2Fevil.example",
        "/portal/\nx",
        "",
        `/portal/${"a".repeat(500)}`,
      ]) {
        out[p] = (await failsInSavepoint(tx, sql`select * from app_portal_link_create(${msgId(3)}, ${"b1".repeat(32)}, ${p})`)).code;
        expect(isPortalLinkTargetPath(p), p).toBe(false);
      }
      return out;
    });
    for (const [k, code] of Object.entries(r)) expect(code, k).toBe("22023");
  });

  it("agrees with app_message_render_values: no link without an active, current, eligible account", async () => {
    const r = await inRolledBack(staff("owner"), async (tx) => {
      await linkMessage(tx, msgId(4));
      let n = 0;
      const both = async () => {
        await setRequestContext(tx, system());
        const [v] = await rows<{ a: string | null }>(tx, sql`select portal_account_id::text as a from app_message_render_values(${msgId(4)})`);
        const c = await create(tx, msgId(4), createHash("sha256").update(`x${++n}`).digest("hex"));
        await setRequestContext(tx, staff("owner"));
        return [v.a, c[0]?.portal_account_id ?? null];
      };
      const out: Record<string, (string | null)[]> = { active: await both() };
      await tx.execute(sql`update portal_account set status = 'disabled' where id = ${portal.id}`);
      out.disabled = await both();
      await tx.execute(sql`update portal_account set status = 'active' where id = ${portal.id}`);
      await tx.execute(sql`update guardian set phone = '0900000039' where id = ${portal.guardianId}`);
      out.phoneChanged = await both();
      await tx.execute(sql`update guardian set phone = ${portal.phone} where id = ${portal.guardianId}`);
      await tx.execute(sql`update student set status = 'left' where id = ${portal.studentIds[0]}`);
      out.studentLeft = await both();
      return out;
    });
    expect(r).toEqual({
      active: [portal.id, portal.id],
      disabled: [null, null],
      phoneChanged: [null, null],
      studentLeft: [null, null],
    });
  });

  it("mints nothing for a final or unknown message", async () => {
    const r = await inRolledBack(system(), async (tx) => {
      await linkMessage(tx, msgId(5), "consent_request");
      await tx.execute(sql`update message set status = 'failed', last_error_code = 'send_failed' where id = ${msgId(5)}`);
      const final = await create(tx, msgId(5), "c1".repeat(32));
      const unknown = await create(tx, "00000000-0000-4000-8039-0000000fffff", "c2".repeat(32));
      return { final: final.length, unknown: unknown.length };
    });
    expect(r).toEqual({ final: 0, unknown: 0 });
  });

  it("is for the system actor only; the app role writes no link row itself", async () => {
    for (const c of [staff("owner"), staff("branch_manager"), staff("teacher"), anon()]) {
      const e = await pgError(
        inRolledBack(c, (tx) => tx.execute(sql`select * from app_portal_link_create(${msgId(6)}, ${"d1".repeat(32)}, '/portal')`)),
      );
      expect(e.code, JSON.stringify(c.role ?? c.actorType)).toBe("42501");
    }
    for (const c of [system(), anon(), staff("owner")]) {
      const r = await inRolledBack(c, async (tx) => ({
        insert: (
          await failsInSavepoint(
            tx,
            sql`insert into portal_link_token (tenant_id, portal_account_id, target_path, token_hash, sent_to_phone, expires_at)
                values (${A.id}, ${portal.id}, '/portal', ${"d2".repeat(32)}, ${portal.phone}, now() + interval '1 day')`,
          )
        ).message,
        select: (await failsInSavepoint(tx, sql`select token_hash, portal_account_id, target_path from portal_link_token`)).message,
        update: (await failsInSavepoint(tx, sql`update portal_link_token set used_at = now()`)).message,
      }));
      for (const m of Object.values(r)) expect(m).toMatch(/permission denied/);
    }
  });
});

describe("app_portal_link_redeem (#79 AC2-AC7)", () => {
  it("opens the account once and returns the target; a replay answers 'used' with the phone it was sent to", async () => {
    const r = await inRolledBack(system(), async (tx) => {
      const { hash } = await minted(tx, 10, "/portal/learning?student=x");
      const first = await redeem(tx, hash);
      // The session the app then creates (auth_method portal_link) in the anonymous context.
      await tx.execute(
        sql`insert into session (token_hash, tenant_id, portal_account_id, auth_method, idle_expires_at, expires_at)
            values (${"e1".repeat(32)}, ${A.id}, ${first.portal_account_id}, 'portal_link', now() + interval '1 hour', now() + interval '1 day')`,
      );
      const again = await redeem(tx, hash);
      return { first, again, failures: await failures(tx) };
    });
    expect(r.first).toEqual({
      outcome: "signed_in",
      portal_account_id: portal.id,
      kind: "guardian",
      student_ids: sortedChildren,
      target_path: "/portal/learning?student=x",
      phone: null,
      phone_masked: masked,
    });
    expect(r.again).toEqual({
      outcome: "used",
      portal_account_id: null,
      kind: null,
      student_ids: [],
      target_path: "/portal/learning?student=x",
      phone: portal.phone,
      phone_masked: masked,
    });
    expect(r.failures).toBe(0);
  });

  it("is single-use under concurrency: a parallel redeem waits and then gets 'used'", async () => {
    // Tenant B's seed link (its token was dropped; the owner role reads its hash). Committed:
    // the seed link of B ends up used, which no other test relies on.
    const [{ h }] = await withTenant(anon(B), (tx) => rows<{ h: string }>(tx, sql`select token_hash as h from portal_link_token limit 1`), owner.db);
    const other = createDb(process.env.DATABASE_URL!, { max: 1 });
    try {
      let release!: () => void;
      const hold = new Promise<void>((res) => (release = res));
      let first = "";
      const a = withTenant(anon(B), async (tx) => {
        first = (await redeem(tx, h, null)).outcome;
        await hold; // keeps the row lock until released, then commits
      }, app.db);
      await new Promise((res) => setTimeout(res, 300));
      const b = inRolledBack(anon(B), async (tx) => (await redeem(tx, h, null)).outcome, other.db);
      await new Promise((res) => setTimeout(res, 300));
      release();
      await a;
      expect({ first, second: await b }).toEqual({ first: "signed_in", second: "used" });
    } finally {
      await other.close();
    }
  });

  it("refreshes the account's students, as code sign-in does (ADR 0011 §4)", async () => {
    const r = await inRolledBack(staff("owner"), async (tx) => {
      await tx.execute(sql`delete from portal_account_student where portal_account_id = ${portal.id} and student_id = ${sortedChildren[0]}`);
      await setRequestContext(tx, system());
      const { hash } = await minted(tx, 12);
      const out = await redeem(tx, hash);
      const links = await rows<{ s: string }>(tx, sql`select student_id::text as s from portal_account_student where portal_account_id = ${portal.id} order by 1`);
      const [acc] = await rows<{ recent: boolean }>(tx, sql`select last_sign_in_at = now() as recent from portal_account where id = ${portal.id}`);
      return { outcome: out.outcome, links: links.map((x) => x.s), recent: acc.recent };
    });
    expect(r).toEqual({ outcome: "signed_in", links: sortedChildren, recent: true });
  });

  it("refuses another center's token as not found and counts it per IP (AC5)", async () => {
    const r = await inRolledBack(system(), async (tx) => {
      const { hash } = await minted(tx, 13);
      await setRequestContext(tx, anon(B));
      const onB = await redeem(tx, hash);
      const bFailures = await failures(tx);
      await setRequestContext(tx, anon(A));
      const aFailures = await failures(tx);
      const onA = await redeem(tx, hash);
      return { onB: onB.outcome, bFailures, aFailures, onA: onA.outcome };
    });
    expect(r).toEqual({ onB: "not_found", bFailures: 1, aFailures: 0, onA: "signed_in" });
  });

  it("answers unknown and malformed tokens 'not found', counting a guess only with a known IP", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const out = [
        (await redeem(tx, "f0".repeat(32))).outcome,
        (await redeem(tx, "not-a-hash")).outcome,
        (await redeem(tx, "' or true --")).outcome,
        (await redeem(tx, "f1".repeat(32), null)).outcome,
      ];
      return { out, failures: await failures(tx) };
    });
    expect(r).toEqual({ out: ["not_found", "not_found", "not_found", "not_found"], failures: 3 });
  });

  it("throttles after 20 failures from one IP bucket in 15 minutes, before reading the token (AC7)", async () => {
    const r = await inRolledBack(system(), async (tx) => {
      const { hash } = await minted(tx, 14);
      for (let i = 0; i < 19; i++) await tx.execute(sql`insert into code_check_failure (tenant_id, ip) values (${A.id}, ${BUCKET}::inet)`);
      const nineteenth = await redeem(tx, "f2".repeat(32)); // the 20th failure
      const limited = await redeem(tx, hash);
      const other = await redeem(tx, hash, "198.51.100.40/32", 20, 15); // another bucket is not limited
      return { nineteenth: nineteenth.outcome, limited, other: other.outcome, failures: await failures(tx) };
    });
    expect(r.nineteenth).toBe("not_found");
    expect(r.limited).toEqual({
      outcome: "rate_limited",
      portal_account_id: null,
      kind: null,
      student_ids: [],
      target_path: null,
      phone: null,
      phone_masked: null,
    });
    // Refused before the lookup: the link was still unused for the other bucket.
    expect(r.other).toBe("signed_in");
    expect(r.failures).toBe(20);
  });

  it("shares the per-IP lock of code checks (codeLockKey)", async () => {
    const key = createHash("sha256").update(`iem:otp:${A.id}:ip:${BUCKET}`).digest().readBigInt64BE(0);
    const held = await inRolledBack(anon(), async (tx) => {
      await redeem(tx, "f3".repeat(32));
      const [x] = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from pg_locks
             where locktype = 'advisory' and pid = pg_backend_pid() and objsubid = 1
               and ((classid::bigint << 32) | objid::bigint) = (${key.toString()}::int8 & x'ffffffffffffffff'::int8)`,
      );
      return x.n;
    });
    expect(held).toBe(1);
  });

  it("refuses a malformed IP bucket or limits out of range", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const q = (bucket: string | null, max: number, win: number) =>
        failsInSavepoint(tx, sql`select * from app_portal_link_redeem(${"f4".repeat(32)}, ${bucket}, ${max}::int, ${win}::int)`);
      return [
        (await q("198.51.100.0/24", 20, 15)).code,
        (await q("2001:db8::1/64", 20, 15)).code,
        (await q("nonsense", 20, 15)).code,
        (await q(null, 0, 15)).code,
        (await q(null, 20, 0)).code,
        // Same buckets, other spellings than ipRateLimitBucket(): another advisory lock key.
        (await q("198.51.100.7", 20, 15)).code,
        (await q("2001:db8::/64", 20, 15)).code,
        (await q("2001:0db8:0:0::/64", 20, 15)).code,
        (await q("2001:DB8:0:0::/64", 20, 15)).code,
        (await q("::FFFF:198.51.100.7/128", 20, 15)).code,
        (await q("::ffff:c633:6407/128", 20, 15)).code,
      ];
    });
    expect(r).toEqual(Array(11).fill("22023"));
  });

  it("accepts every bucket ipRateLimitBucket() produces", async () => {
    const buckets = ["198.51.100.7", "2001:db8::1", "2001:db8:0:1:2:3:4:5", "2001:db8:a:b::9", "::ffff:198.51.100.7", "::1"].map(
      (ip) => ipRateLimitBucket(ip)!,
    );
    expect(buckets).toEqual([
      "198.51.100.7/32",
      "2001:db8:0:0::/64",
      "2001:db8:0:1::/64",
      "2001:db8:a:b::/64",
      "::ffff:198.51.100.7/128",
      "0:0:0:0::/64",
    ]);
    const r = await inRolledBack(anon(), async (tx) => {
      const out: string[] = [];
      for (const b of buckets) out.push((await redeem(tx, "f6".repeat(32), b)).outcome);
      return out;
    });
    expect(r).toEqual(Array(buckets.length).fill("not_found"));
  });

  it("starts no session for an account that lost access, and consumes the link once (AC4)", async () => {
    const cases: [string, ReturnType<typeof sql>, string][] = [
      ["left", sql`update student set status = 'left' where id in ${sql.raw(`('${portal.studentIds.join("','")}')`)}`, "not_eligible"],
      ["disabled", sql`update portal_account set status = 'disabled' where id = ${portal.id}`, "account_disabled"],
      ["phone changed", sql`update guardian set phone = '0900000039' where id = ${portal.guardianId}`, "not_eligible"],
    ];
    for (const [label, change, expected] of cases) {
      const r = await inRolledBack(system(), async (tx) => {
        const { hash } = await minted(tx, 20);
        await setRequestContext(tx, staff("owner"));
        await tx.execute(change);
        await setRequestContext(tx, anon());
        return { first: await redeem(tx, hash), again: await redeem(tx, hash) };
      });
      expect(r.first, label).toMatchObject({ outcome: expected, portal_account_id: portal.id, student_ids: [], target_path: null, phone: null });
      expect(r.again, label).toEqual({ outcome: "used", portal_account_id: null, kind: null, student_ids: [], target_path: null, phone: null, phone_masked: null });
    }
  });

  it("starts no session when the guardian withdrew portal consent for every child (defaults row 43)", async () => {
    const r = await inRolledBack(system(), async (tx) => {
      const { hash } = await minted(tx, 21);
      await setRequestContext(tx, staff("owner"));
      for (const s of portal.studentIds) {
        await tx.execute(
          sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id, occurred_at, note)
              values (${A.id}, ${s}, ${portal.guardianId}, 'portal', 'withdrawn', 'staff', ${userOf("owner").id}, now(), 'Ghi chú mẫu (FAKE)')`,
        );
      }
      await setRequestContext(tx, anon());
      return (await redeem(tx, hash)).outcome;
    });
    expect(r).toBe("not_eligible");
  });

  it("answers an expired link 'expired' with the phone and target, without counting a guess (AC3)", async () => {
    // An expired link can only be stored as the owner role with the guard off (rolled back).
    const r = await inRolledBack(
      system(),
      async (tx) => {
        await linkMessage(tx, msgId(22));
        await tx.execute(sql`alter table portal_link_token disable trigger portal_link_token_guard`);
        await tx.execute(
          sql`insert into portal_link_token (tenant_id, portal_account_id, target_path, token_hash, message_id, sent_to_phone, created_at, expires_at)
              values (${A.id}, ${portal.id}, '/portal/consent', ${"aa".repeat(32)}, ${msgId(22)}, ${portal.phone}, now() - interval '8 days', now() - interval '1 day')`,
        );
        await tx.execute(sql`alter table portal_link_token enable trigger portal_link_token_guard`);
        await setRequestContext(tx, anon());
        return { out: await redeem(tx, "aa".repeat(32)), failures: await failures(tx) };
      },
      owner.db,
    );
    expect(r).toEqual({
      out: { outcome: "expired", portal_account_id: null, kind: null, student_ids: [], target_path: "/portal/consent", phone: portal.phone, phone_masked: masked },
      failures: 0,
    });
  });

  it("is for the anonymous actor only: no staff member, job or other context opens a portal session", async () => {
    for (const c of [staff("owner"), staff("branch_manager"), staff("sales"), staff("teacher"), system()]) {
      const e = await pgError(inRolledBack(c, (tx) => redeem(tx, "f5".repeat(32))));
      expect(e.code, c.role ?? c.actorType).toBe("42501");
    }
  });
});

describe("a link is bound to the phone it was sent to (review of PR 239)", () => {
  const NEW_PHONE = "0900000039";

  it("a live link stops working when the account moves to the holder's new phone; a used one returns no phone", async () => {
    // The real move: staff correct the parent's phone, the parent signs in with a code on the
    // new phone, app_portal_open_account moves the account. Its code must come from a request
    // that started before this transaction (0009), so an earlier transaction is opened first and
    // commits the code row midway (deleted afterwards).
    const rawDb = postgres(process.env.DATABASE_URL!, { max: 2, onnotice: () => {} });
    const step = await rawDb.reserve();
    let codeId: string | null = null;
    try {
      await step`begin`;
      await step`select now()`;
      const r = await inRolledBack(system(), async (tx) => {
        const before = await minted(tx, 40); // redeemed before the move
        const live = await minted(tx, 41); // still live at the move
        const usedBefore = await redeem(tx, before.hash);
        await setRequestContext(tx, staff("owner"));
        await tx.execute(sql`update guardian set phone = ${NEW_PHONE} where id = ${portal.guardianId}`);
        await step`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'anonymous', true),
          set_config('app.user_id', '', true), set_config('app.role', '', true), set_config('app.branch_ids', '', true)`;
        const [code] = await step<{ id: string }[]>`insert into one_time_code (tenant_id, phone, code_hash, channel, expires_at)
          values (${A.id}, ${NEW_PHONE}, ${"0".repeat(64)}, 'sms', now() + interval '5 minutes') returning id`;
        await step`commit`;
        codeId = code.id;
        await setRequestContext(tx, anon());
        await tx.execute(sql`update one_time_code set attempts = attempts + 1, consumed_at = now() where id = ${codeId}`);
        const [moved] = await rows<{ outcome: string; portal_account_id: string; phone_moved: boolean }>(
          tx,
          sql`select outcome, portal_account_id::text, phone_moved from app_portal_open_account(${codeId})`,
        );
        return {
          usedBefore: usedBefore.outcome,
          moved,
          live: await redeem(tx, live.hash),
          liveAgain: await redeem(tx, live.hash),
          before: await redeem(tx, before.hash),
        };
      });
      expect(r.usedBefore).toBe("signed_in");
      expect(r.moved).toEqual({ outcome: "signed_in", portal_account_id: portal.id, phone_moved: true });
      // The holder of the old number gets no session, only the masked number it was sent to.
      expect(r.live).toEqual({
        outcome: "not_eligible",
        portal_account_id: portal.id,
        kind: "guardian",
        student_ids: [],
        target_path: null,
        phone: null,
        phone_masked: masked,
      });
      const nothing = { portal_account_id: null, kind: null, student_ids: [], target_path: null, phone: null, phone_masked: null };
      expect(r.liveAgain).toEqual({ outcome: "used", ...nothing });
      // Never the new number (nor the old one: the account no longer holds it).
      expect(r.before).toEqual({ outcome: "used", ...nothing });
    } finally {
      if (codeId) {
        await rawDb.begin(async (c) => {
          await c`select set_config('app.tenant_id', ${A.id}, true), set_config('app.actor_type', 'anonymous', true),
            set_config('app.user_id', '', true), set_config('app.role', '', true), set_config('app.branch_ids', '', true)`;
          await c`delete from one_time_code where id = ${codeId}`;
        });
      } else {
        await step`rollback`.catch(() => {});
      }
      step.release();
      await rawDb.end({ timeout: 5 });
    }
  });

  it("stores the account's phone at minting; a link whose phone the account no longer holds is refused", async () => {
    // A link sent to another number than the account's (as left by a move and back) never opens it.
    const r = await inRolledBack(
      system(),
      async (tx) => {
        const { hash } = await minted(tx, 42);
        const [{ p }] = await rows<{ p: string }>(tx, sql`select sent_to_phone as p from portal_link_token where token_hash = ${hash}`);
        await setRequestContext(tx, system());
        await linkMessage(tx, msgId(43));
        await tx.execute(
          sql`insert into portal_link_token (tenant_id, portal_account_id, target_path, token_hash, message_id, sent_to_phone, expires_at)
              values (${A.id}, ${portal.id}, '/portal', ${"a9".repeat(32)}, ${msgId(43)}, '0900000038', now() + interval '1 day')`,
        );
        await setRequestContext(tx, anon());
        return { p, other: await redeem(tx, "a9".repeat(32)) };
      },
      owner.db,
    );
    expect(r.p).toBe(portal.phone);
    expect(r.other).toMatchObject({ outcome: "not_eligible", portal_account_id: portal.id, phone: null, phone_masked: "*******038" });
  });
});

describe("one live link per message (review of PR 239)", () => {
  it("a new link for a message ends the earlier unused ones; the earlier one answers 'expired'", async () => {
    const r = await inRolledBack(
      system(),
      async (tx) => {
        await linkMessage(tx, msgId(50));
        // A link of an earlier attempt (an earlier transaction: created an hour ago).
        await tx.execute(sql`alter table portal_link_token disable trigger portal_link_token_guard`);
        await tx.execute(
          sql`insert into portal_link_token (tenant_id, portal_account_id, target_path, token_hash, message_id, sent_to_phone, created_at, expires_at)
              values (${A.id}, ${portal.id}, '/portal/consent', ${"b0".repeat(32)}, ${msgId(50)}, ${portal.phone}, now() - interval '1 hour', now() + interval '6 days')`,
        );
        await tx.execute(sql`alter table portal_link_token enable trigger portal_link_token_guard`);
        // Two more attempts in this transaction: the first of them is marked used by the second.
        const second = await create(tx, msgId(50), "b1".repeat(32));
        const third = await create(tx, msgId(50), "b2".repeat(32));
        await setRequestContext(tx, anon());
        return {
          created: [second.length, third.length],
          old: await redeem(tx, "b0".repeat(32)),
          second: (await redeem(tx, "b1".repeat(32))).outcome,
          third: (await redeem(tx, "b2".repeat(32))).outcome,
        };
      },
      owner.db,
    );
    expect(r.created).toEqual([1, 1]);
    expect(r.old).toMatchObject({ outcome: "expired", portal_account_id: null, target_path: "/portal/consent", phone_masked: masked });
    expect(r.second).toBe("used");
    expect(r.third).toBe("signed_in");
  });

  it("leaves other messages' links alone", async () => {
    const r = await inRolledBack(system(), async (tx) => {
      const a = await minted(tx, 51);
      await setRequestContext(tx, system());
      await linkMessage(tx, msgId(52));
      await create(tx, msgId(52), "b3".repeat(32));
      await setRequestContext(tx, anon());
      return [(await redeem(tx, a.hash)).outcome, (await redeem(tx, "b3".repeat(32))).outcome];
    });
    expect(r).toEqual(["signed_in", "signed_in"]);
  });
});

describe("tokens never stored in message texts (#79 AC6, roles denied)", () => {
  it("refuses a stored text that carries a link token; the redacted text passes", async () => {
    const token = generatePortalLinkToken();
    const text = `Xem: https://${A.subdomain}.example.com/l/${token}`;
    const r = await inRolledBack(system(), async (tx) => {
      await linkMessage(tx, msgId(30));
      const raw = await failsInSavepoint(tx, sql`update message set rendered_text = ${text} where id = ${msgId(30)}`);
      const stored = redactPortalLinkTokens(text);
      await tx.execute(sql`update message set rendered_text = ${stored} where id = ${msgId(30)}`);
      return { raw: raw.message, stored };
    });
    expect(r.raw).toMatch(/message_no_link_token_check/);
    expect(r.stored).not.toContain(token);
  });

  it("refuses a link token in the message's params too", async () => {
    const token = generatePortalLinkToken();
    const r = await inRolledBack(system(), async (tx) => {
      await setRequestContext(tx, staff("owner"));
      const studentId = portal.studentIds[0];
      const [{ b }] = await rows<{ b: string }>(tx, sql`select branch_id as b from student where id = ${studentId}`);
      await setRequestContext(tx, system());
      const params = JSON.stringify({ lien_ket: `https://${A.subdomain}.example.com/l/${token}` });
      return (
        await failsInSavepoint(
          tx,
          sql`insert into message (id, tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id,
                                   related_type, related_id, occasion, params)
              values (${msgId(31)}, ${A.id}, ${b}, 'consent_request', 'guardian', ${studentId}, ${portal.guardianId},
                      'student', ${studentId}, 'test0040', ${params}::jsonb)`,
        )
      ).message;
    });
    expect(r).toMatch(/message_no_link_token_check/);
  });
});

describe("rollback of 0040 (drizzle/down/0040_portal_links.sql)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0040_portal_links.sql"), "utf8").replaceAll("--> statement-breakpoint", "");
  const downSql = readFileSync(path.join(DIR, "down", "0040_portal_links.sql"), "utf8");

  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    let out: T | Error = new Error("not run");
    try {
      await s.begin(async (tx) => {
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    } finally {
      await s.end({ timeout: 5 });
    }
    return out;
  }
  const state = async (tx: postgres.TransactionSql) => ({
    fns: (await tx`select count(*)::int as n from pg_proc where proname in ('app_portal_link_create', 'app_portal_link_redeem', 'app_tenant_subdomain')`)[0].n as number,
    insert: (await tx`select has_table_privilege('iem_app', 'portal_link_token', 'INSERT') as x`)[0].x as boolean,
    textCheck: (await tx`select count(*)::int as n from pg_constraint where conname = 'message_no_link_token_check'`)[0].n as number,
    action: ((await tx`select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'audit_log_action_check'`)[0].d as string).includes("portal.link_sign_in"),
  });

  it("runs down and up again", async () => {
    const r = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await dropAuditRowsOutside(tx, downSql);
      await tx.unsafe(downSql);
      const down = await state(tx);
      await tx.unsafe(upSql);
      return { before, down, up: await state(tx) };
    });
    if (r instanceof Error) throw r;
    const on = { fns: 3, insert: false, textCheck: 1, action: true };
    expect(r).toEqual({ before: on, down: { fns: 0, insert: true, textCheck: 0, action: false }, up: on });
  });

  it("refuses while portal.link_sign_in audit entries exist", async () => {
    const r = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY;
                       INSERT INTO audit_log (tenant_id, actor_type, action, entity_type)
                       VALUES ('${A.id}', 'anonymous', 'portal.link_sign_in', 'portal_account');
                       ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;`);
      await tx.unsafe(downSql);
      return "ran";
    });
    expect(r).toBeInstanceOf(Error);
    expect((r as Error).message).toMatch(/portal\.link_sign_in entries/);
  });
});

// Portal sign-in (issue #43, ADR 0010, drizzle/0009_portal_sign_in.sql): eligibility by phone,
// app_portal_open_account() after a consumed code, the account's current students, who may call
// the functions, no new direct access for the app's anonymous context, staff policies unchanged,
// the keyed code-hash CHECK, the one_time_code guard, accounts following the holder's phone,
// moves reported and stale accounts detached, code_check_failure (0010, issue #64) and the
// SECURITY DEFINER inventory. Runs as the APP role; fixtures are written as the seed owner
// (a `user` context) and every test rolls back, except the code rows of earlier "request
// steps" (committed on purpose, deleted in afterAll).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext, type SystemContext } from "@/db/context";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const userCtx = (role: "owner" | "branch_manager" | "teacher" | "hr", t = A): RequestContext => {
  const u = t.users.find((x) => x.role === role)!;
  return {
    tenantId: t.id,
    userId: u.id,
    role,
    branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds,
  };
};
const ownerCtx = (t = A) => userCtx("owner", t);
const ownerId = A.users.find((u) => u.role === "owner")!.id;
const systemCtx = (t = A): SystemContext => ({
  actorType: "system",
  tenantId: t.id,
  userId: null,
  role: null,
  branchIds: t.branches.map((b) => b.id),
});
const anon = (t = A) => anonymousContext(t.id);
const HASH = "0".repeat(64);

let app: { db: Db; close: () => Promise<void> };
/** Raw app-role connections for the request steps below (outside the test's transaction). */
let raw: postgres.Sql;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  raw = postgres(process.env.DATABASE_URL!, { max: 8, onnotice: () => {} });
});
afterAll(async () => {
  for (const t of [A, B]) {
    const ids = committedCodes.filter((c) => c.tenantId === t.id).map((c) => c.id);
    if (ids.length === 0) continue;
    await raw.begin(async (c) => {
      await setAnon(c, t.id);
      await c`delete from one_time_code where id = any(${ids}::uuid[])`;
    });
  }
  await raw?.end({ timeout: 5 });
  await app?.close();
});

type Q = ReturnType<typeof sql>;
async function rows<T>(db: Db | Tx, query: Q): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}
async function one<T>(tx: Tx, query: Q): Promise<T> {
  return (await rows<T>(tx, query))[0];
}

async function pgError(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message;
  }
  throw new Error("expected the query to fail");
}

// ---- request steps: code rows written by an EARLIER transaction -------------------------------
// app_portal_open_account accepts only a code row created before the calling transaction
// started (created_at < now()), and one_time_code_guard pins created_at to the inserting
// transaction's now(). So each test opens a few "request step" transactions BEFORE its own
// transaction starts; requestCode() later writes a row in one of them and commits it, as
// requestPortalCode does, and the row is then visible to the (read committed) test.

type Tenant = typeof A;
async function setAnon(c: postgres.Sql | postgres.TransactionSql | postgres.ReservedSql, tenantId: string) {
  await c`select set_config('app.tenant_id', ${tenantId}, true), set_config('app.actor_type', 'anonymous', true),
    set_config('app.user_id', '', true), set_config('app.role', '', true), set_config('app.branch_ids', '', true)`;
}
const committedCodes: { tenantId: string; id: string }[] = [];
let pendingSteps: postgres.ReservedSql[] = [];
const STEPS_PER_TEST = 4;

async function openRequestSteps(): Promise<void> {
  pendingSteps = await Promise.all(
    Array.from({ length: STEPS_PER_TEST }, async () => {
      const c = await raw.reserve();
      await c`begin`;
      await c`select now()`;
      return c;
    }),
  );
}
async function closeRequestSteps(): Promise<void> {
  const left = pendingSteps;
  pendingSteps = [];
  for (const c of left) {
    await c`rollback`;
    c.release();
  }
}

/**
 * A portal_sign_in code row for `phone`, committed by a request step that started before the
 * test's transaction. `expiresIn` is an interval (negative = already expired); `consumed`
 * also counts a guess and consumes it inside that earlier step.
 */
async function requestCode(phone: string, o: { t?: Tenant; expiresIn?: string; consumed?: boolean } = {}): Promise<string> {
  const c = pendingSteps.shift();
  if (!c) throw new Error(`a test may write at most ${STEPS_PER_TEST} earlier codes`);
  const t = o.t ?? A;
  try {
    await setAnon(c, t.id);
    const [r] = await c<{ id: string }[]>`insert into one_time_code (tenant_id, phone, code_hash, channel, expires_at)
      values (${t.id}, ${phone}, ${HASH}, 'sms', now() + ${o.expiresIn ?? "5 minutes"}::interval) returning id`;
    if (o.consumed) {
      await c`update one_time_code set attempts = attempts + 1, consumed_at = now() where id = ${r.id}`;
    }
    await c`commit`;
    committedCodes.push({ tenantId: t.id, id: r.id });
    return r.id;
  } finally {
    c.release();
  }
}

class Rollback extends Error {}
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
  await openRequestSteps();
  try {
    await withTenant(
      c,
      async (tx) => {
        result = await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  } finally {
    await closeRequestSteps();
  }
  return result as T;
}
/** Runs `q` in a savepoint so a failure does not end the surrounding test transaction. */
async function failsInSavepoint(tx: Tx, q: Q): Promise<string> {
  return pgError(tx.transaction(async (sp) => sp.execute(q)));
}

// ---- fixtures (written as the owner of tenant A, in the test's transaction) -------------------

let phoneSeq = Math.floor(Math.random() * 500_000);
/** Fake, normalised phones outside the seed's 0100xxxxxx range. */
const newPhone = () => `0109${String(++phoneSeq).padStart(6, "0")}`;

type StudentOpts = {
  status?: "lead" | "enrolled" | "left";
  phone?: string | null;
  portalAccess?: boolean;
  /** SQL date expression; null = unknown. Default: a 10-year-old. */
  dob?: Q | null;
  branch?: number;
};
async function addStudent(tx: Tx, o: StudentOpts = {}): Promise<string> {
  const id = randomUUID();
  const dob = o.dob === undefined ? sql`(current_date - interval '10 years')::date` : o.dob === null ? sql`null` : o.dob;
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name,
      date_of_birth, phone, portal_access)
    values (${id}, ${A.id}, ${A.branches[o.branch ?? 0].id}, ${"P-" + id.slice(0, 8)}, ${o.status ?? "enrolled"},
      'Học viên mẫu (FAKE)', ${dob}, ${o.phone ?? null}, ${o.portalAccess ?? false})`);
  return id;
}
async function addGuardian(tx: Tx, phone = newPhone()): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`insert into guardian (id, tenant_id, full_name, phone)
    values (${id}, ${A.id}, 'Phụ huynh mẫu (FAKE)', ${phone})`);
  return id;
}
async function link(tx: Tx, studentId: string, guardianId: string): Promise<void> {
  await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship)
    values (${A.id}, ${studentId}, ${guardianId}, 'mother')`);
}
async function unlink(tx: Tx, studentId: string, guardianId: string): Promise<void> {
  await tx.execute(sql`delete from student_guardian
    where tenant_id = ${A.id} and student_id = ${studentId} and guardian_id = ${guardianId}`);
}
async function consent(
  tx: Tx,
  studentId: string,
  guardianId: string | null,
  decision: "granted" | "withdrawn",
  minutesAgo = 0,
): Promise<void> {
  // A staff withdrawal carries a note since 0154 (#175).
  await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source,
      recorded_by_user_id, occurred_at, note)
    values (${A.id}, ${studentId}, ${guardianId}, 'portal', ${decision}, 'staff', ${ownerId},
      now() - make_interval(mins => ${minutesAgo}), ${decision === "withdrawn" ? "Ghi chú mẫu (FAKE)" : null})`);
}
async function addAccount(
  tx: Tx,
  holder: { guardianId?: string; studentId?: string },
  phone: string,
  status: "active" | "disabled" = "active",
): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`insert into portal_account (id, tenant_id, kind, guardian_id, student_id, phone, status)
    values (${id}, ${A.id}, ${holder.guardianId ? "guardian" : "student"}, ${holder.guardianId ?? null},
      ${holder.studentId ?? null}, ${phone}, ${status})`);
  return id;
}
/** A guardian with one enrolled child. */
async function family(tx: Tx, phone = newPhone()) {
  const studentId = await addStudent(tx);
  const guardianId = await addGuardian(tx, phone);
  await link(tx, studentId, guardianId);
  return { studentId, guardianId, phone };
}

// ---- calls in the anonymous context ------------------------------------------------------------

const asAnon = (tx: Tx, t = A) => setRequestContext(tx, anon(t));
const asOwner = (tx: Tx) => setRequestContext(tx, ownerCtx());

async function eligible(tx: Tx, phone: string | null): Promise<boolean> {
  await asAnon(tx);
  const r = await one<{ ok: boolean }>(tx, sql`select app_portal_sign_in_eligible(${phone}) as ok`);
  await asOwner(tx);
  return r.ok;
}

/** The verify step in the test's transaction (anonymous context): count a guess, consume. */
async function guessAndConsume(tx: Tx, codeId: string, o: { guess?: boolean; consume?: boolean } = {}): Promise<void> {
  if (o.guess ?? true) await tx.execute(sql`update one_time_code set attempts = attempts + 1 where id = ${codeId}`);
  if (o.consume ?? true) await tx.execute(sql`update one_time_code set consumed_at = now() where id = ${codeId}`);
}

type Opened = { outcome: string; portal_account_id: string | null; kind: string | null; student_ids: string[] };
type OpenedFull = Opened & {
  phone_moved: boolean;
  previous_phone_masked: string | null;
  detached_account_id: string | null;
};
/** The full sign-in of `phone`: a code from an earlier request, guessed and consumed here. */
async function openFull(tx: Tx, phone: string): Promise<OpenedFull> {
  const codeId = await requestCode(phone);
  await asAnon(tx);
  await guessAndConsume(tx, codeId);
  const r = await one<OpenedFull>(tx, sql`select * from app_portal_open_account(${codeId})`);
  await asOwner(tx);
  return r;
}
/** openFull without the audit columns of 0010. */
async function open(tx: Tx, phone: string): Promise<Opened> {
  const { outcome, portal_account_id, kind, student_ids } = await openFull(tx, phone);
  return { outcome, portal_account_id, kind, student_ids };
}
async function studentIds(tx: Tx, accountId: string): Promise<string[]> {
  await asAnon(tx);
  const r = await one<{ ids: string[] }>(tx, sql`select app_portal_account_student_ids(${accountId}) as ids`);
  await asOwner(tx);
  return r.ids;
}
async function links(tx: Tx, accountId: string): Promise<string[]> {
  const r = await rows<{ student_id: string }>(
    tx,
    sql`select student_id from portal_account_student where portal_account_id = ${accountId} order by student_id`,
  );
  return r.map((x) => x.student_id);
}
const sorted = (ids: string[]) => [...ids].sort();

// =================================================================================================

describe("eligibility: guardians", () => {
  it("a guardian of an enrolled or lead student may sign in; of students who left only, not", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const enrolled = await family(tx);
      const lead = await family(tx);
      await tx.execute(sql`update student set status = 'lead' where id = ${lead.studentId}`);
      const left = await family(tx);
      await tx.execute(sql`update student set status = 'left' where id = ${left.studentId}`);
      return [await eligible(tx, enrolled.phone), await eligible(tx, lead.phone), await eligible(tx, left.phone)];
    });
    expect(r).toEqual([true, true, false]);
  });

  it("follows the latest portal consent of the child: withdrawn blocks, granted again restores, none is fine", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const out = [await eligible(tx, f.phone)];
      await consent(tx, f.studentId, f.guardianId, "granted", 10);
      await consent(tx, f.studentId, f.guardianId, "withdrawn", 5);
      out.push(await eligible(tx, f.phone));
      await consent(tx, f.studentId, f.guardianId, "granted", 1);
      out.push(await eligible(tx, f.phone));
      return out;
    });
    expect(r).toEqual([true, false, true]);
  });

  it("other consent scopes do not count", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source,
          recorded_by_user_id, note)
        values (${A.id}, ${f.studentId}, ${f.guardianId}, 'messages', 'withdrawn', 'staff', ${ownerId}, 'Ghi chú mẫu (FAKE)')`);
      return eligible(tx, f.phone);
    });
    expect(r).toBe(true);
  });

  it("a guardian with no linked student, an unknown phone and a malformed phone are not eligible", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const lonely = newPhone();
      await addGuardian(tx, lonely);
      return [
        await eligible(tx, lonely),
        await eligible(tx, newPhone()),
        await eligible(tx, "100123456"),
        await eligible(tx, "+84109000001"),
        await eligible(tx, ""),
        await eligible(tx, null),
      ];
    });
    expect(r).toEqual([false, false, false, false, false, false]);
  });

  it("phones of another center do not match", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      await setRequestContext(tx, anon(B));
      return one<{ ok: boolean }>(tx, sql`select app_portal_sign_in_eligible(${f.phone}) as ok`);
    });
    expect(r.ok).toBe(false);
  });
});

describe("eligibility: students", () => {
  const adult = sql`((now() at time zone 'Asia/Ho_Chi_Minh')::date - interval '18 years')::date`;
  const almostAdult = sql`((now() at time zone 'Asia/Ho_Chi_Minh')::date - interval '18 years' + interval '1 day')::date`;

  it("an adult (18 today in the tenant's time zone) with portal access may sign in; the day before, not", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const a = newPhone();
      await addStudent(tx, { phone: a, portalAccess: true, dob: adult });
      const b = newPhone();
      await addStudent(tx, { phone: b, portalAccess: true, dob: almostAdult });
      const c = newPhone();
      await addStudent(tx, { phone: c, portalAccess: false, dob: adult });
      const d = newPhone();
      await addStudent(tx, { phone: d, portalAccess: true, dob: adult, status: "left" });
      return [await eligible(tx, a), await eligible(tx, b), await eligible(tx, c), await eligible(tx, d)];
    });
    expect(r).toEqual([true, false, false, false]);
  });

  it("a minor (or unknown birth date) needs the latest portal consent granted by a guardian still linked", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const p = newPhone();
      const s = await addStudent(tx, { phone: p, portalAccess: true, dob: null });
      const g = await addGuardian(tx);
      await link(tx, s, g);
      const out = [await eligible(tx, p)]; // no consent
      await consent(tx, s, g, "granted", 5);
      out.push(await eligible(tx, p)); // granted by a linked guardian
      await consent(tx, s, null, "granted", 4);
      out.push(await eligible(tx, p)); // latest names no guardian
      await consent(tx, s, g, "granted", 3);
      out.push(await eligible(tx, p));
      await unlink(tx, s, g);
      out.push(await eligible(tx, p)); // guardian no longer linked
      await link(tx, s, g);
      await consent(tx, s, g, "withdrawn", 1);
      out.push(await eligible(tx, p));
      return out;
    });
    expect(r).toEqual([false, true, false, true, false, false]);
  });

  it("a guardian wins over a student on the same phone", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const s = await addStudent(tx, { phone: f.phone, portalAccess: true, dob: adult });
      const o = await open(tx, f.phone);
      return { o, s, f };
    });
    expect(r.o.outcome).toBe("signed_in");
    expect(r.o.kind).toBe("guardian");
    expect(r.o.student_ids).toEqual([r.f.studentId]);
  });

  it("two eligible students on one phone with no guardian: not eligible", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const p = newPhone();
      await addStudent(tx, { phone: p, portalAccess: true, dob: adult });
      const out = [await eligible(tx, p)];
      await addStudent(tx, { phone: p, portalAccess: true, dob: adult });
      out.push(await eligible(tx, p));
      return out;
    });
    expect(r).toEqual([true, false]);
  });
});

describe("app_portal_open_account", () => {
  it("creates a guardian account linked to the eligible children and stamps the sign-in", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const sibling = await addStudent(tx, { branch: 1 });
      await link(tx, sibling, f.guardianId);
      const leftChild = await addStudent(tx, { status: "left" });
      await link(tx, leftChild, f.guardianId);
      const o = await open(tx, f.phone);
      const acc = await one<{ kind: string; guardian_id: string; phone: string; status: string; signed: boolean }>(
        tx,
        sql`select kind, guardian_id, phone, status, last_sign_in_at = now() as signed
              from portal_account where id = ${o.portal_account_id}`,
      );
      return { o, acc, f, sibling, links: await links(tx, o.portal_account_id!) };
    });
    expect(r.o.outcome).toBe("signed_in");
    expect(r.o.kind).toBe("guardian");
    expect(r.o.student_ids).toEqual(sorted([r.f.studentId, r.sibling]));
    expect(r.links).toEqual(r.o.student_ids);
    expect(r.acc).toEqual({ kind: "guardian", guardian_id: r.f.guardianId, phone: r.f.phone, status: "active", signed: true });
  });

  it("creates a student account for an eligible student", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const p = newPhone();
      const s = await addStudent(tx, { phone: p, portalAccess: true, dob: sql`'2000-01-01'::date` });
      const o = await open(tx, p);
      const acc = await one<{ kind: string; student_id: string }>(
        tx,
        sql`select kind, student_id from portal_account where id = ${o.portal_account_id}`,
      );
      return { o, s, acc };
    });
    expect(r.o).toMatchObject({ outcome: "signed_in", kind: "student", student_ids: [r.s] });
    expect(r.acc).toEqual({ kind: "student", student_id: r.s });
  });

  it("reuses the account and fully syncs its links on the next sign-in", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const accountId = await addAccount(tx, { guardianId: f.guardianId }, f.phone);
      const stale = await addStudent(tx);
      await link(tx, stale, f.guardianId);
      await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id)
        values (${A.id}, ${accountId}, ${stale})`);
      await tx.execute(sql`update student set status = 'left' where id = ${stale}`);
      const o = await open(tx, f.phone);
      const n = await one<{ n: number }>(tx, sql`select count(*)::int as n from portal_account where guardian_id = ${f.guardianId}`);
      return { o, accountId, f, n: n.n, links: await links(tx, accountId) };
    });
    expect(r.o).toMatchObject({ outcome: "signed_in", portal_account_id: r.accountId, kind: "guardian" });
    expect(r.o.student_ids).toEqual([r.f.studentId]);
    expect(r.links).toEqual([r.f.studentId]);
    expect(r.n).toBe(1);
  });

  it("a disabled account: account_disabled, nothing written", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const accountId = await addAccount(tx, { guardianId: f.guardianId }, f.phone, "disabled");
      const o = await open(tx, f.phone);
      const acc = await one<{ last: string | null }>(tx, sql`select last_sign_in_at as last from portal_account where id = ${accountId}`);
      return { o, accountId, acc, links: await links(tx, accountId) };
    });
    expect(r.o).toEqual({ outcome: "account_disabled", portal_account_id: r.accountId, kind: "guardian", student_ids: [] });
    expect(r.acc.last).toBeNull();
    expect(r.links).toEqual([]);
  });

  it("staff changed the holder's phone: signing in with the new phone moves the account and ends its sessions", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const oldPhone = newPhone();
      const accountId = await addAccount(tx, { guardianId: f.guardianId }, oldPhone);
      await asAnon(tx);
      await tx.execute(sql`insert into session (token_hash, tenant_id, portal_account_id, auth_method, idle_expires_at, expires_at)
        values (${randomUUID().replace(/-/g, "").repeat(2)}, ${A.id}, ${accountId}, 'otp_sms',
          now() + interval '1 day', now() + interval '30 days')`);
      await asOwner(tx);
      const oldPhoneNow = await eligible(tx, oldPhone);
      const o = await open(tx, f.phone);
      const acc = await one<{ phone: string; signed: boolean }>(
        tx,
        sql`select phone, last_sign_in_at = now() as signed from portal_account where id = ${accountId}`,
      );
      await asAnon(tx);
      const sessions = await one<{ n: number }>(
        tx,
        sql`select count(*)::int as n from session where portal_account_id = ${accountId}`,
      );
      await asOwner(tx);
      return { o, accountId, acc, sessions: sessions.n, f, oldPhoneNow, ids: await studentIds(tx, accountId) };
    });
    expect(r.oldPhoneNow).toBe(false);
    expect(r.o).toEqual({ outcome: "signed_in", portal_account_id: r.accountId, kind: "guardian", student_ids: [r.f.studentId] });
    expect(r.acc).toEqual({ phone: r.f.phone, signed: true });
    expect(r.sessions).toBe(0);
    expect(r.ids).toEqual([r.f.studentId]);
  });

  it("a student account follows the student's new phone too", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const p = newPhone();
      const s = await addStudent(tx, { phone: p, portalAccess: true, dob: sql`'2000-01-01'::date` });
      const accountId = await addAccount(tx, { studentId: s }, newPhone());
      const o = await open(tx, p);
      const acc = await one<{ phone: string }>(tx, sql`select phone from portal_account where id = ${accountId}`);
      return { o, accountId, acc, p };
    });
    expect(r.o).toMatchObject({ outcome: "signed_in", portal_account_id: r.accountId, kind: "student" });
    expect(r.acc.phone).toBe(r.p);
  });

  it("phone conflicts: another holder who still has this phone has its account (whether or not the holder has one)", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      // The holder has an account with an older phone, but another account holds the new one,
      // and that account's holder (a student sharing the guardian's phone) still has it on
      // record. (An account whose holder no longer has the phone is detached instead, 0010.)
      const f = await family(tx);
      const oldPhone = newPhone();
      const accountId = await addAccount(tx, { guardianId: f.guardianId }, oldPhone);
      const s1 = await addStudent(tx, { phone: f.phone, portalAccess: true, dob: sql`'2000-01-01'::date` });
      await addAccount(tx, { studentId: s1 }, f.phone);
      const own = await open(tx, f.phone);
      const kept = await one<{ phone: string; last: string | null }>(
        tx,
        sql`select phone, last_sign_in_at as last from portal_account where id = ${accountId}`,
      );

      // The holder has no account and another holder's account has the phone.
      const g = await family(tx);
      const s2 = await addStudent(tx, { phone: g.phone, portalAccess: true, dob: sql`'2000-01-01'::date` });
      await addAccount(tx, { studentId: s2 }, g.phone); // a student's account holds the shared phone
      const other = await open(tx, g.phone);
      const n = await one<{ n: number }>(tx, sql`select count(*)::int as n from portal_account where guardian_id = ${g.guardianId}`);
      return { own, accountId, kept, oldPhone, other, n: n.n };
    });
    expect(r.own).toEqual({ outcome: "phone_conflict", portal_account_id: r.accountId, kind: "guardian", student_ids: [] });
    expect(r.kept).toEqual({ phone: r.oldPhone, last: null });
    expect(r.other).toEqual({ outcome: "phone_conflict", portal_account_id: null, kind: "guardian", student_ids: [] });
    expect(r.n).toBe(0);
  });

  it("only the definer moves an account, and only to its holder's current phone", async () => {
    const owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
    try {
      const r = await inRolledBack(ownerCtx(), async (tx) => {
        const f = await family(tx);
        const accountId = await addAccount(tx, { guardianId: f.guardianId }, newPhone());
        await asAnon(tx);
        const direct = await failsInSavepoint(tx, sql`update portal_account set phone = ${f.phone} where id = ${accountId}`);
        return { direct, f, accountId };
      });
      expect(r.direct).toMatch(/only the last sign-in time/);
      // The owner role (as inside the definer) in the anonymous context: the holder's phone only.
      const asOwnerRole = await (async () => {
        let out: { other: string; holder: number } | undefined;
        try {
          await withTenant(
            ownerCtx(),
            async (tx) => {
              const f = await family(tx);
              const accountId = await addAccount(tx, { guardianId: f.guardianId }, newPhone());
              await asAnon(tx);
              const other = await failsInSavepoint(tx, sql`update portal_account set phone = ${newPhone()} where id = ${accountId}`);
              const holder = await rows(tx, sql`update portal_account set phone = ${f.phone} where id = ${accountId} returning 1`);
              out = { other, holder: holder.length };
              throw new Rollback();
            },
            owner.db,
          );
        } catch (e) {
          if (!(e instanceof Rollback)) throw e;
        }
        return out!;
      })();
      expect(asOwnerRole.other).toMatch(/only the last sign-in time/);
      expect(asOwnerRole.holder).toBe(1);
    } finally {
      await owner.close();
    }
  });

  it("not eligible: no account, no links", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const p = newPhone();
      const o = await open(tx, p);
      const n = await one<{ n: number }>(tx, sql`select count(*)::int as n from portal_account where phone = ${p}`);
      return { o, n: n.n };
    });
    expect(r.o).toEqual({ outcome: "not_eligible", portal_account_id: null, kind: null, student_ids: [] });
    expect(r.n).toBe(0);
  });

  it("needs a portal sign-in code from an earlier request, guessed and consumed by this transaction, not expired", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const notConsumed = await requestCode(f.phone);
      const noGuess = await requestCode(f.phone);
      const consumedEarlier = await requestCode(f.phone, { consumed: true });
      const expired = await requestCode(f.phone, { expiresIn: "-1 second" });
      await asAnon(tx);
      await guessAndConsume(tx, notConsumed, { consume: false });
      await guessAndConsume(tx, noGuess, { guess: false });
      await guessAndConsume(tx, expired);
      // N1: a clean row written by this transaction and consumed at once (no earlier request).
      const sameTx = await one<{ id: string }>(
        tx,
        sql`insert into one_time_code (tenant_id, phone, code_hash, channel, expires_at)
            values (${A.id}, ${f.phone}, ${HASH}, 'sms', now() + interval '5 minutes') returning id`,
      );
      await guessAndConsume(tx, sameTx.id);
      const cases = { notConsumed, noGuess, consumedEarlier, expired, sameTransaction: sameTx.id, unknown: randomUUID() };
      const out: Record<string, string> = {};
      for (const [k, id] of Object.entries(cases)) {
        out[k] = await failsInSavepoint(tx, sql`select * from app_portal_open_account(${id})`);
      }
      const n = await one<{ n: number }>(tx, sql`select count(*)::int as n from portal_account where phone = ${f.phone}`);
      return { out, n: n.n };
    });
    expect(Object.keys(r.out)).toHaveLength(6);
    for (const msg of Object.values(r.out)) expect(msg).toMatch(/guessed and consumed by this transaction/);
    expect(r.n).toBe(0);
  });

  it("a code of another center, consumed now, is refused", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const other = await requestCode(f.phone, { t: B });
      await setRequestContext(tx, anon(B));
      await guessAndConsume(tx, other);
      await asAnon(tx);
      return failsInSavepoint(tx, sql`select * from app_portal_open_account(${other})`);
    });
    expect(r).toMatch(/guessed and consumed by this transaction/);
  });
});

// ---- 0010 (issue #64): phone moves reported, stale accounts detached --------------------------

async function addPortalSession(tx: Tx, accountId: string): Promise<void> {
  await asAnon(tx);
  await tx.execute(sql`insert into session (token_hash, tenant_id, portal_account_id, auth_method, idle_expires_at, expires_at)
    values (${randomUUID().replace(/-/g, "").repeat(2)}, ${A.id}, ${accountId}, 'otp_sms',
      now() + interval '1 day', now() + interval '30 days')`);
  await asOwner(tx);
}
async function sessionCount(tx: Tx, accountId: string): Promise<number> {
  await asAnon(tx);
  const r = await one<{ n: number }>(tx, sql`select count(*)::int as n from session where portal_account_id = ${accountId}`);
  await asOwner(tx);
  return r.n;
}
async function account(tx: Tx, id: string) {
  return one<{ phone: string | null; status: string; guardian_id: string | null }>(
    tx,
    sql`select phone, status, guardian_id from portal_account where id = ${id}`,
  );
}
const masked = (phone: string) => `*******${phone.slice(-3)}`;

describe("app_portal_open_account reports phone moves (0010)", () => {
  it("a new account and a sign-in with the same phone: not moved", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      return [await openFull(tx, f.phone), await openFull(tx, f.phone)];
    });
    for (const o of r) {
      expect(o).toMatchObject({ outcome: "signed_in", phone_moved: false, previous_phone_masked: null, detached_account_id: null });
    }
  });

  it("a move returns the old phone masked like maskPhone()", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const oldPhone = newPhone();
      const accountId = await addAccount(tx, { guardianId: f.guardianId }, oldPhone);
      return { o: await openFull(tx, f.phone), accountId, oldPhone };
    });
    expect(r.o).toMatchObject({
      outcome: "signed_in",
      portal_account_id: r.accountId,
      phone_moved: true,
      previous_phone_masked: masked(r.oldPhone),
      detached_account_id: null,
    });
    expect(r.o.previous_phone_masked).toMatch(/^[*]{7}[0-9]{3}$/);
  });

  it("refused outcomes report nothing", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      await addAccount(tx, { guardianId: f.guardianId }, newPhone(), "disabled");
      return [await openFull(tx, f.phone), await openFull(tx, newPhone())];
    });
    expect(r[0]).toMatchObject({ outcome: "account_disabled", phone_moved: false, previous_phone_masked: null, detached_account_id: null });
    expect(r[1]).toMatchObject({ outcome: "not_eligible", phone_moved: false, previous_phone_masked: null, detached_account_id: null });
  });
});

describe("a phone given to another holder: the stale account is detached (0010)", () => {
  it("staff move phone P from G1 to G2: G2 signs in, G1's account is detached, G1 gets it back with the new phone", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const g1 = await family(tx);
      const P = g1.phone;
      const g1Account = await addAccount(tx, { guardianId: g1.guardianId }, P);
      await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id)
        values (${A.id}, ${g1Account}, ${g1.studentId})`);
      await addPortalSession(tx, g1Account);
      const Q = newPhone();
      await tx.execute(sql`update guardian set phone = ${Q} where id = ${g1.guardianId}`);
      const g2 = await family(tx, P);

      const eligibleBefore = await eligible(tx, P);
      const o2 = await openFull(tx, P);
      const detached = await account(tx, g1Account);
      const g1Sessions = await sessionCount(tx, g1Account);
      const g1Ids = await studentIds(tx, g1Account);
      const g1Links = await links(tx, g1Account);
      const o1 = await openFull(tx, Q);
      return { g1, g2, g1Account, P, Q, eligibleBefore, o2, detached, g1Sessions, g1Ids, g1Links, o1, back: await account(tx, g1Account) };
    });
    expect(r.eligibleBefore).toBe(true);
    expect(r.o2).toMatchObject({
      outcome: "signed_in",
      kind: "guardian",
      student_ids: [r.g2.studentId],
      phone_moved: false,
      previous_phone_masked: null,
      detached_account_id: r.g1Account,
    });
    expect(r.o2.portal_account_id).not.toBe(r.g1Account);
    expect(r.detached).toEqual({ phone: null, status: "active", guardian_id: r.g1.guardianId });
    expect(r.g1Sessions).toBe(0);
    expect(r.g1Ids).toEqual([]);
    expect(r.g1Links).toEqual([r.g1.studentId]); // links stay; resynced at G1's next sign-in
    // G1 signs in with the new phone: the same account, moved from no phone.
    expect(r.o1).toMatchObject({
      outcome: "signed_in",
      portal_account_id: r.g1Account,
      student_ids: [r.g1.studentId],
      phone_moved: true,
      previous_phone_masked: null,
      detached_account_id: null,
    });
    expect(r.back.phone).toBe(r.Q);
  });

  it("works when the old holder has no phone any more, and keeps a disabled account disabled", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      // guardian.phone is required; a student's phone may be removed.
      const P = newPhone();
      const s1 = await addStudent(tx, { phone: P, portalAccess: true, dob: sql`'2000-01-01'::date` });
      const s1Account = await addAccount(tx, { studentId: s1 }, P, "disabled");
      await tx.execute(sql`update student set phone = null where id = ${s1}`);
      await family(tx, P);
      const o2 = await openFull(tx, P);
      const detached = await account(tx, s1Account);
      const Q = newPhone();
      await tx.execute(sql`update student set phone = ${Q} where id = ${s1}`);
      const o1 = await openFull(tx, Q);
      return { s1Account, o2, detached, o1, after: await account(tx, s1Account) };
    });
    expect(r.o2).toMatchObject({ outcome: "signed_in", kind: "guardian", detached_account_id: r.s1Account });
    expect(r.detached).toMatchObject({ phone: null, status: "disabled" });
    expect(r.o1).toMatchObject({ outcome: "account_disabled", portal_account_id: r.s1Account, phone_moved: false });
    expect(r.after.phone).toBeNull();
  });

  it("a stale student account is detached too, and the holder's own move is reported in the same call", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const P = newPhone();
      const s1 = await addStudent(tx, { phone: P, portalAccess: true, dob: sql`'2000-01-01'::date` });
      const s1Account = await addAccount(tx, { studentId: s1 }, P);
      await tx.execute(sql`update student set phone = ${newPhone()} where id = ${s1}`);
      // G2 had an account with an older phone R; staff give G2 phone P.
      const g2 = await family(tx);
      const R = g2.phone;
      const g2Account = await addAccount(tx, { guardianId: g2.guardianId }, R);
      await tx.execute(sql`update guardian set phone = ${P} where id = ${g2.guardianId}`);
      return { o: await openFull(tx, P), s1Account, g2Account, R, s1: await account(tx, s1Account) };
    });
    expect(r.o).toMatchObject({
      outcome: "signed_in",
      portal_account_id: r.g2Account,
      phone_moved: true,
      previous_phone_masked: masked(r.R),
      detached_account_id: r.s1Account,
    });
    expect(r.s1.phone).toBeNull();
  });

  it("only the definer detaches, and only an account whose holder no longer has the phone", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const g1 = await family(tx);
      const acc = await addAccount(tx, { guardianId: g1.guardianId }, g1.phone);
      await asAnon(tx);
      const holderStillHasIt = await failsInSavepoint(tx, sql`update portal_account set phone = null where id = ${acc}`);
      await asOwner(tx);
      await tx.execute(sql`update guardian set phone = ${newPhone()} where id = ${g1.guardianId}`);
      await asAnon(tx);
      // The app role in the anonymous context: never, stale or not.
      const stale = await failsInSavepoint(tx, sql`update portal_account set phone = null where id = ${acc}`);
      return { holderStillHasIt, stale };
    });
    expect(r.holderStillHasIt).toMatch(/only the last sign-in time/);
    expect(r.stale).toMatch(/only the last sign-in time/);

    // The owner role (as inside the definer) in the anonymous context.
    const owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
    try {
      let out: { notStale: string; stale: number } | undefined;
      try {
        await withTenant(
          ownerCtx(),
          async (tx) => {
            const g1 = await family(tx);
            const holds = await addAccount(tx, { guardianId: g1.guardianId }, g1.phone);
            const g3 = await family(tx);
            const staleAcc = await addAccount(tx, { guardianId: g3.guardianId }, g3.phone);
            await tx.execute(sql`update guardian set phone = ${newPhone()} where id = ${g3.guardianId}`);
            await asAnon(tx);
            const notStale = await failsInSavepoint(tx, sql`update portal_account set phone = null where id = ${holds}`);
            const stale = await rows(tx, sql`update portal_account set phone = null where id = ${staleAcc} returning 1`);
            out = { notStale, stale: stale.length };
            throw new Rollback();
          },
          owner.db,
        );
      } catch (e) {
        if (!(e instanceof Rollback)) throw e;
      }
      expect(out!.notStale).toMatch(/only the last sign-in time/);
      expect(out!.stale).toBe(1);
    } finally {
      await owner.close();
    }
  });
});

describe("code_check_failure: failed code checks per IP bucket (0010)", () => {
  const insert = (t: Tenant, ip: string) =>
    sql`insert into code_check_failure (tenant_id, ip) values (${t.id}, ${ip}::inet)`;

  it("the anonymous actor inserts, counts by bucket and deletes rows of its own center only", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      await tx.execute(insert(A, "198.51.100.7/32"));
      await tx.execute(insert(A, "198.51.100.7"));
      await tx.execute(insert(A, "2001:db8:1:2::/64"));
      const count = (bucket: string) =>
        one<{ n: number }>(
          tx,
          sql`select count(*)::int as n from code_check_failure
              where ip = ${bucket}::inet and created_at > now() - interval '15 minutes'`,
        );
      const v4 = (await count("198.51.100.7/32")).n;
      const v6 = (await count("2001:db8:1:2::/64")).n;
      const crossInsert = await failsInSavepoint(tx, insert(B, "198.51.100.7/32"));
      await setRequestContext(tx, anon(B));
      const fromB = (await one<{ n: number }>(tx, sql`select count(*)::int as n from code_check_failure where ip = '198.51.100.7/32'::inet`)).n;
      const deletedByB = (await rows(tx, sql`delete from code_check_failure where ip = '198.51.100.7/32'::inet returning 1`)).length;
      await asAnon(tx);
      const update = await failsInSavepoint(tx, sql`update code_check_failure set created_at = now() - interval '1 day'`);
      const deleted = (await rows(tx, sql`delete from code_check_failure where ip = '198.51.100.7/32'::inet returning 1`)).length;
      return { v4, v6, crossInsert, fromB, deletedByB, update, deleted };
    });
    expect(r).toMatchObject({ v4: 2, v6: 1, fromB: 0, deletedByB: 0, deleted: 2 });
    expect(r.crossInsert).toMatch(/row-level security/);
    expect(r.update).toMatch(/permission denied/);
  });

  it("staff users and system jobs neither read nor write it", async () => {
    for (const c of [ownerCtx(), userCtx("branch_manager"), systemCtx()]) {
      const r = await inRolledBack(c, async (tx) => ({
        insert: await failsInSavepoint(tx, insert(A, "198.51.100.8/32")),
        read: (await one<{ n: number }>(tx, sql`select count(*)::int as n from code_check_failure`)).n,
        deleted: (await rows(tx, sql`delete from code_check_failure returning 1`)).length,
      }));
      expect(r.insert).toMatch(/row-level security/);
      expect(r).toMatchObject({ read: 0, deleted: 0 });
    }
  });

  it("stores IP buckets only, never a full IPv6 address", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const ok: string[] = [];
      for (const ip of ["198.51.100.9", "2001:db8::/64", "::ffff:198.51.100.9"]) {
        await tx.execute(insert(A, ip));
        ok.push(ip);
      }
      const refused: string[] = [];
      for (const ip of ["198.51.100.0/24", "2001:db8::1", "2001:db8::1/64", "2001:db8::/48"]) {
        refused.push(await failsInSavepoint(tx, insert(A, ip)));
      }
      return { ok, refused };
    });
    expect(r.ok).toHaveLength(3);
    for (const m of r.refused) expect(m).toMatch(/code_check_failure_ip_bucket_check/);
  });
});

describe("one_time_code_guard: how a code row may be written", () => {
  it("a new row starts unused: inserting it consumed, guessed or backdated is refused", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const insert = (extra: Q, values: Q) =>
        failsInSavepoint(
          tx,
          sql`insert into one_time_code (tenant_id, phone, code_hash, channel, expires_at${extra})
              values (${A.id}, '0100000000', ${HASH}, 'sms', now() + interval '5 minutes'${values})`,
        );
      return [
        await insert(sql`, consumed_at`, sql`, now()`),
        await insert(sql`, attempts`, sql`, 1`),
        await insert(sql`, created_at`, sql`, now() - interval '1 minute'`),
        await insert(sql`, created_at, attempts, consumed_at`, sql`, now() - interval '1 minute', 1, now()`),
      ];
    });
    for (const m of r) expect(m).toMatch(/a new one-time code starts unused/);
  });

  it("an update may only count attempts, consume now or expire sooner", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const id = await requestCode(newPhone());
      await asAnon(tx);
      const bad = [
        sql`update one_time_code set phone = '0100000009' where id = ${id}`,
        sql`update one_time_code set code_hash = ${"a".repeat(64)} where id = ${id}`,
        sql`update one_time_code set created_at = created_at - interval '1 minute' where id = ${id}`,
        sql`update one_time_code set consumed_at = now() - interval '1 minute' where id = ${id}`,
        sql`update one_time_code set expires_at = expires_at + interval '1 minute' where id = ${id}`,
      ];
      const out: string[] = [];
      for (const q of bad) out.push(await failsInSavepoint(tx, q));
      // the verify step's writes are fine
      await tx.execute(sql`update one_time_code set attempts = attempts + 1 where id = ${id}`);
      await tx.execute(sql`update one_time_code set consumed_at = now() where id = ${id}`);
      await tx.execute(sql`update one_time_code set expires_at = now() - interval '1 second' where id = ${id}`);
      out.push(await failsInSavepoint(tx, sql`update one_time_code set attempts = 0 where id = ${id}`));
      out.push(await failsInSavepoint(tx, sql`update one_time_code set consumed_at = null where id = ${id}`));
      const row = await one<{ attempts: number; consumed: boolean }>(
        tx,
        sql`select attempts, consumed_at = now() as consumed from one_time_code where id = ${id}`,
      );
      return { out, row };
    });
    expect(r.out).toHaveLength(7);
    for (const m of r.out) expect(m).toMatch(/may only count attempts, be consumed now or expire sooner/);
    expect(r.row).toEqual({ attempts: 1, consumed: true });
  });
});

describe("app_portal_account_student_ids", () => {
  it("returns the links that are still eligible, sorted", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const second = await addStudent(tx);
      await link(tx, second, f.guardianId);
      const o = await open(tx, f.phone);
      const before = await studentIds(tx, o.portal_account_id!);
      await tx.execute(sql`update student set status = 'left' where id = ${second}`);
      const afterLeft = await studentIds(tx, o.portal_account_id!);
      await consent(tx, f.studentId, f.guardianId, "withdrawn");
      const afterWithdrawn = await studentIds(tx, o.portal_account_id!);
      return { before, afterLeft, afterWithdrawn, f, second, opened: o.student_ids };
    });
    expect(r.before).toEqual(r.opened);
    expect(r.before).toEqual(sorted([r.f.studentId, r.second]));
    expect(r.afterLeft).toEqual([r.f.studentId]);
    expect(r.afterWithdrawn).toEqual([]);
  });

  it("is empty for a disabled or unknown account and when the holder's phone changed", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const o = await open(tx, f.phone);
      const id = o.portal_account_id!;
      const ok = await studentIds(tx, id);
      await tx.execute(sql`update guardian set phone = ${newPhone()} where id = ${f.guardianId}`);
      const phoneChanged = await studentIds(tx, id);
      await tx.execute(sql`update guardian set phone = ${f.phone} where id = ${f.guardianId}`);
      await tx.execute(sql`update portal_account set status = 'disabled' where id = ${id}`);
      const disabled = await studentIds(tx, id);
      const unknown = await studentIds(tx, randomUUID());
      return { ok, phoneChanged, disabled, unknown, f };
    });
    expect(r.ok).toEqual([r.f.studentId]);
    expect(r).toMatchObject({ phoneChanged: [], disabled: [], unknown: [] });
  });

  it("a student account loses its student when the consent of a minor is withdrawn", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const p = newPhone();
      const s = await addStudent(tx, { phone: p, portalAccess: true });
      const g = await addGuardian(tx);
      await link(tx, s, g);
      await consent(tx, s, g, "granted", 1);
      const o = await open(tx, p);
      const before = await studentIds(tx, o.portal_account_id!);
      await consent(tx, s, g, "withdrawn");
      return { s, before, after: await studentIds(tx, o.portal_account_id!) };
    });
    expect(r.before).toEqual([r.s]);
    expect(r.after).toEqual([]);
  });
});

describe("who may call the portal functions", () => {
  const calls = (id: string) => [
    sql`select app_portal_sign_in_eligible('0100000000')`,
    sql`select * from app_portal_open_account(${id})`,
    sql`select app_portal_account_student_ids(${id})`,
  ];

  it("staff users and system jobs are refused", async () => {
    for (const c of [ownerCtx(), userCtx("branch_manager"), userCtx("teacher"), systemCtx()]) {
      const msgs = await inRolledBack(c, async (tx) => {
        const out: string[] = [];
        for (const q of calls(randomUUID())) out.push(await failsInSavepoint(tx, q));
        return out;
      });
      for (const m of msgs) expect(m).toMatch(/anonymous actor of a tenant only/);
    }
  });

  it("an anonymous context without a tenant, or hand-made with branches, is refused", async () => {
    const msgs = await inRolledBack(anon(), async (tx) => {
      const out: string[] = [];
      await tx.execute(sql`select set_config('app.tenant_id', '', true)`);
      for (const q of calls(randomUUID())) out.push(await failsInSavepoint(tx, q));
      await asAnon(tx);
      await tx.execute(sql`select set_config('app.branch_ids', ${A.branches[0].id}, true)`);
      for (const q of calls(randomUUID())) out.push(await failsInSavepoint(tx, q));
      return out;
    });
    expect(msgs).toHaveLength(6);
    for (const m of msgs) expect(m).toMatch(/anonymous actor of a tenant only/);
  });

  it("the internal helpers are not executable by the app", async () => {
    const msgs = await inRolledBack(anon(), async (tx) => [
      await failsInSavepoint(tx, sql`select * from app_portal_resolve_phone('0100000000')`),
      await failsInSavepoint(tx, sql`select * from app_portal_eligible_students('guardian', ${randomUUID()})`),
    ]);
    for (const m of msgs) expect(m).toMatch(/permission denied for function/);
  });
});

describe("no new direct access for the app's anonymous context", () => {
  it("reads no student, guardian, link or consent row", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const out: Record<string, number> = {};
      for (const t of ["student", "guardian", "student_guardian", "consent_record"]) {
        out[t] = (await one<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(t)}`)).n;
      }
      return out;
    });
    expect(r).toEqual({ student: 0, guardian: 0, student_guardian: 0, consent_record: 0 });
  });

  it("cannot create accounts or links, nor delete links", async () => {
    const pa = A.records.portalAccount;
    const r = await inRolledBack(anon(), async (tx) => {
      const account = await failsInSavepoint(
        tx,
        sql`insert into portal_account (tenant_id, kind, guardian_id, phone)
            values (${A.id}, 'guardian', ${pa.guardianId}, ${newPhone()})`,
      );
      const linkInsert = await failsInSavepoint(
        tx,
        sql`insert into portal_account_student (tenant_id, portal_account_id, student_id)
            values (${A.id}, ${pa.id}, ${A.records.students[1].id})`,
      );
      const deleted = await rows<{ student_id: string }>(
        tx,
        sql`delete from portal_account_student where portal_account_id = ${pa.id} returning student_id`,
      );
      const relink = await failsInSavepoint(
        tx,
        sql`update portal_account set guardian_id = null, student_id = ${A.records.students[1].id}, kind = 'student'
            where id = ${pa.id}`,
      );
      return { account, linkInsert, deleted: deleted.length, relink };
    });
    expect(r.account).toMatch(/row-level security/);
    expect(r.linkInsert).toMatch(/row-level security|permission denied/);
    expect(r.deleted).toBe(0);
    expect(r.relink).toMatch(/only the last sign-in time/);
  });
});

describe("staff policies unchanged", () => {
  it("records roles keep their scoped reads; teachers and HR see no family rows", async () => {
    const counts = async (c: RequestContext) =>
      withTenant(
        c,
        async (tx) => {
          const out: Record<string, number> = {};
          for (const t of ["guardian", "student_guardian", "consent_record", "portal_account", "portal_account_student"]) {
            out[t] = (await one<{ n: number }>(tx, sql`select count(*)::int as n from ${sql.identifier(t)}`)).n;
          }
          return out;
        },
        app.db,
      );
    const owner = await counts(ownerCtx());
    const manager = await counts(userCtx("branch_manager"));
    for (const n of Object.values(owner)) expect(n).toBeGreaterThan(0);
    expect(await counts(userCtx("teacher"))).toEqual({
      guardian: 0,
      student_guardian: 0,
      consent_record: 0,
      portal_account: 0,
      portal_account_student: 0,
    });
    expect(await counts(userCtx("hr"))).toEqual({
      guardian: 0,
      student_guardian: 0,
      consent_record: 0,
      portal_account: 0,
      portal_account_student: 0,
    });
    expect(manager.guardian).toBeLessThanOrEqual(owner.guardian);
  });

  it("the narrowed policies apply to iem_app and the new ones to iem_owner only", async () => {
    const r = await withTenant(
      ownerCtx(),
      (tx) =>
        rows<{ t: string; p: string; roles: string[]; permissive: string; cmd: string }>(
          tx,
          sql`select tablename as t, policyname as p, roles::text[] as roles, permissive, cmd from pg_policies
              where schemaname = 'public'
                and tablename in ('student', 'guardian', 'student_guardian', 'consent_record',
                                  'portal_account', 'portal_account_student')
              order by 1, 2`,
        ),
      app.db,
    );
    const by = Object.fromEntries(r.map((x) => [`${x.t}.${x.p}`, `${x.permissive} ${x.cmd} ${x.roles.join(",")}`]));
    expect(by).toEqual({
      "consent_record.consent_record_insert": "PERMISSIVE INSERT public",
      // 0153 (#171): a merge (owner role, its record_merge row in the transaction) re-points records.
      "consent_record.consent_record_merge_update": "PERMISSIVE UPDATE iem_owner",
      "consent_record.consent_record_owner_insert": "RESTRICTIVE INSERT iem_owner",
      "consent_record.consent_record_owner_select": "RESTRICTIVE SELECT iem_owner",
      "consent_record.consent_record_select": "PERMISSIVE SELECT public",
      "consent_record.consent_record_visible_student": "RESTRICTIVE ALL public",
      "consent_record.restricted_student_records": "RESTRICTIVE ALL iem_app",
      // Migration 0018 (issue #33): only the owner, branch managers and sales write records.
      "consent_record.student_records_insert": "RESTRICTIVE INSERT iem_app",
      "guardian.student_records_delete": "RESTRICTIVE DELETE iem_app",
      "guardian.student_records_insert": "RESTRICTIVE INSERT iem_app",
      "guardian.student_records_update": "RESTRICTIVE UPDATE iem_app",
      "student.student_records_delete": "RESTRICTIVE DELETE iem_app",
      "student.student_records_insert": "RESTRICTIVE INSERT iem_app",
      "student.student_records_update": "RESTRICTIVE UPDATE iem_app",
      "student_guardian.student_records_delete": "RESTRICTIVE DELETE iem_app",
      "student_guardian.student_records_insert": "RESTRICTIVE INSERT iem_app",
      "student_guardian.student_records_update": "RESTRICTIVE UPDATE iem_app",
      "guardian.guardian_owner_delete": "RESTRICTIVE DELETE iem_owner",
      "guardian.guardian_owner_insert": "RESTRICTIVE INSERT iem_owner",
      "guardian.guardian_owner_select": "RESTRICTIVE SELECT iem_owner",
      "guardian.guardian_owner_update": "RESTRICTIVE UPDATE iem_owner",
      "guardian.guardian_via_visible_student": "RESTRICTIVE ALL iem_app",
      "guardian.restricted_student_records": "RESTRICTIVE ALL iem_app",
      "guardian.tenant_isolation": "PERMISSIVE ALL public",
      "portal_account.portal_account_staff_delete": "RESTRICTIVE DELETE public",
      "portal_account.portal_account_staff_insert": "RESTRICTIVE INSERT iem_app",
      // 0033_message_render: the app keeps the rule; the owner role (definers) gets it per
      // command, its SELECT also admitting the system actor (the message worker's link lookup).
      "portal_account.portal_account_owner_delete": "RESTRICTIVE DELETE iem_owner",
      "portal_account.portal_account_owner_insert": "RESTRICTIVE INSERT iem_owner",
      "portal_account.portal_account_owner_select": "RESTRICTIVE SELECT iem_owner",
      "portal_account.portal_account_owner_update": "RESTRICTIVE UPDATE iem_owner",
      "portal_account.restricted_portal_identity": "RESTRICTIVE ALL iem_app",
      "portal_account.tenant_isolation": "PERMISSIVE ALL public",
      "portal_account_student.portal_account_student_owner": "RESTRICTIVE ALL iem_owner",
      "portal_account_student.portal_account_student_staff_delete": "RESTRICTIVE DELETE iem_app",
      "portal_account_student.restricted_portal_identity": "RESTRICTIVE ALL iem_app",
      "portal_account_student.tenant_isolation": "PERMISSIVE ALL public",
      "student.restricted_student_records": "RESTRICTIVE ALL iem_app",
      "student.student_portal_sign_in": "PERMISSIVE SELECT iem_owner",
      "student.tenant_branch_isolation": "PERMISSIVE ALL public",
      "student_guardian.restricted_student_records": "RESTRICTIVE ALL iem_app",
      "student_guardian.student_guardian_owner_delete": "RESTRICTIVE DELETE iem_owner",
      "student_guardian.student_guardian_owner_insert": "RESTRICTIVE INSERT iem_owner",
      "student_guardian.student_guardian_owner_select": "RESTRICTIVE SELECT iem_owner",
      "student_guardian.student_guardian_owner_update": "RESTRICTIVE UPDATE iem_owner",
      "student_guardian.student_guardian_visible_student": "RESTRICTIVE ALL iem_app",
      "student_guardian.tenant_isolation": "PERMISSIVE ALL public",
    });
  });
});

describe("one_time_code.code_hash is a keyed hash in lowercase hex", () => {
  it("refuses anything but 64 lowercase hex characters", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const out: string[] = [];
      for (const h of ["h", "123456", "A".repeat(64), "0".repeat(63), "0".repeat(65)]) {
        out.push(
          await failsInSavepoint(
            tx,
            sql`insert into one_time_code (tenant_id, phone, code_hash, channel, expires_at)
                values (${A.id}, '0100000000', ${h}, 'sms', now() + interval '5 minutes')`,
          ),
        );
      }
      await tx.execute(sql`insert into one_time_code (tenant_id, phone, code_hash, channel, expires_at)
        values (${A.id}, '0100000000', ${"ab".repeat(32)}, 'sms', now() + interval '5 minutes')`);
      return out;
    });
    for (const m of r) expect(m).toMatch(/one_time_code_code_hash_check/);
  });
});

describe("SECURITY DEFINER inventory", () => {
  it("lists exactly the reviewed definer functions, all with a pinned search_path", async () => {
    const r = await withTenant(
      ownerCtx(),
      (tx) =>
        rows<{ name: string; config: string[] | null; owner: string; app: boolean; pub: boolean; volatility: string }>(
          tx,
          sql`select p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' as name,
                     p.proconfig as config, pg_get_userbyid(p.proowner) as owner, p.provolatile as volatility,
                     has_function_privilege('iem_app', p.oid, 'EXECUTE') as app,
                     exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                             where a.grantee = 0 and a.privilege_type = 'EXECUTE') as pub
                from pg_proc p
               where p.prosecdef and p.pronamespace = 'public'::regnamespace
               order by 1`,
        ),
      app.db,
    );
    const pinned = ["search_path=pg_catalog, public, pg_temp"];
    const legacy = ["search_path=public, pg_temp"]; // 0002/0004/0005 helpers, reviewed then
    expect(r.map((f) => f.name)).toEqual([
      // 0188 (#136): trigger; a conversation written by the system actor names a child of its parent and that
      // child's report. Returns nothing. Not executable by the app.
      "absence_conversation_system_links()",
      // 0188 (#136, ADR 0030): the job that reads parents' Zalo messages (system actor only): the children of the
      // parent with name, consent and session times; and the only path that records their report and confirmation.
      "app_absence_candidates(p_guardian_id uuid, p_days integer)",
      "app_absence_conversation_record(p_conversation_id uuid, p_student_id uuid, p_from date, p_to date, p_reason text)",
      // 0191 (#134, ADR 0030 §8): owner, branch managers and sales record an absence from the review queue, under their
      // own row security on student; it opens or completes the parent's conversation. Returns ids and an outcome.
      "app_absence_review_record(p_conversation_id uuid, p_version integer, p_guardian_id uuid, p_message_ids uuid[], p_student_id uuid, p_from date, p_to date, p_reason text)",
      "app_active_tenant_ids()",
      // 0194 (#185, ADR 0027 §11): the support login only (session_user is checked too). Sign-in, second factor and
      // session of a support account; hashes and the encrypted secret only for an account that can sign in.
      "app_admin_session_touch()",
      "app_admin_setup_check(p_token_hash text)",
      "app_admin_setup_complete(p_token_hash text, p_password_hash text, p_totp_secret text, p_step bigint)",
      "app_admin_sign_in_begin(p_email text, p_email_hmac bytea, p_ip_key bytea)",
      "app_admin_sign_in_finish(p_attempt_id uuid, p_verified boolean, p_step bigint, p_token_hash text)",
      "app_admin_sign_out()",
      "app_admin_step_up_begin(p_ip_key bytea)",
      "app_analyze_import_tables()",
      "app_can_see_unlinked_guardian(p_guardian_id uuid)",
      // 0116 (#173 AC1): a class test sheet's roster on the test day with each result, for a
      // signed-in user who reads the sheet (student-records roles, teachers of the class); never
      // who entered a result (a flag for the caller only).
      "app_class_assessment_sheet(p_class_assessment_id uuid)",
      "app_class_roster(p_class_id uuid, p_on date)",
      // 0178 (#172): the center's own student fields marked visible to teachers or HR, for exactly the
      // students of app_class_roster (custom_field_definition's policy decides the fields).
      "app_class_student_custom_fields(p_class_id uuid, p_on date)",
      // 0055_commission_referrals (#117): the accrual job's entry point (system actor only); reads
      // payments, refunds and enrolment money through the tuition owner twins, writes commission
      // lines, returns ids and outcomes only.
      "app_commission_accrue_pending(p_limit integer)",
      // 0041_payment_correct (#86): void + corrected payment in one call; calls app_void_payment.
      "app_correct_payment(p_payment_id uuid, p_reason text, p_amount_vnd bigint, p_method text, p_paid_at timestamp with time zone, p_note text, p_allow_overpayment boolean, p_idempotency_key uuid)",
      "app_course_has_class_outside(p_course_id uuid)",
      // 0050_refunds_transfers_pauses (#114, #121): decides a requested refund (approve with method
      // and date, or reject with a note); the only UPDATE path of refund.
      "app_decide_refund(p_refund_id uuid, p_approve boolean, p_method text, p_paid_at timestamp with time zone, p_note text)",
      // 0151 (#147): may the signed-in user propose a manual discount (discounts.request_roles,
      // through the definer-internal app_payment_roles_setting); returns a boolean.
      "app_discount_request_may_propose()",
      // 0158 (#489): the ids of the requests of these enrolments closed in this transaction (the
      // enrolment ended here, at a branch of the caller), for the discount_request.closed audit entry.
      "app_discount_requests_closed_here(p_enrolment_ids uuid[])",
      // 0054_pause_rosters (#123): active pause dates (no reason) of enrolments in the caller's
      // branches, for any signed-in staff role (pause rows themselves are owner/manager/accountant).
      // 0073_overdue_state (#257): the statement trigger of the money tables; refreshes the stored
      // overdue state of the enrolments a statement touched (owner-role policies), returns nothing.
      // 0151 (#147 AC3): enrolments with a pending manual discount, for the tuition readers of the
      // branch (signed-in staff only, 42501 otherwise); ids and the date, never amount or reason.
      "app_enrolment_discount_pending(p_enrolment_ids uuid[])",
      // 0165 (#429): ends an enrolment by hand; with app_enrolment_end the only writer of its status.
      "app_enrolment_end_manual(p_enrolment_id uuid, p_status text, p_end_date date, p_expected_version integer)",
      "app_enrolment_overdue_state_sync()",
      "app_enrolment_pause_periods(p_enrolment_ids uuid[])",
      "app_find_guardian_by_phone(p_phone text)",
      // 0050 (#118): creates and closes overdue follow-up tasks (system actor, or owner / branch
      // manager / accountant for their branches); reads overdue amounts through the owner policies.
      // 0136 (#119 AC3): escalates long overdue tasks (system actor only): reassigns, stamps and
      // notifies; returns task, enrolment, branch, users and the episode date, never an amount.
      "app_follow_up_overdue_escalate(p_as_of date)",
      "app_follow_up_overdue_sync(p_as_of date)",
      // 0073_overdue_state (#257): the overdue task of the enrolments a payment changed (system actor
      // or a tuition writer of their branches); returns task ids and changes only.
      "app_follow_up_overdue_sync_enrolments(p_enrolment_ids uuid[])",
      "app_guardian_is_unlinked(p_guardian_id uuid)",
      // 0187 (#137, ADR 0029): the only paths to guardian_link_code, and what staff may do with a parent's Zalo
      // links. Staff (owner, branch manager, sales; the state also the accountant) for a child row security
      // shows them; ids, a state and dates only, never a hash or a Zalo id. The use of a code: system only.
      // 0192 (#137): deletes codes older than 30 days; system actor of the center only. Answers a count.
      "app_guardian_link_code_cleanup()",
      "app_guardian_link_code_create(p_student_id uuid, p_guardian_id uuid, p_code_hash text)",
      "app_guardian_link_code_state(p_code_id uuid)",
      "app_guardian_link_code_use(p_code_hash text, p_external_user_id text)",
      "app_guardian_zalo_status(p_student_id uuid)",
      "app_guardian_zalo_unlink(p_student_id uuid, p_guardian_id uuid)",
      // 0144 (#129 AC1, AC2): the homework reminders to file now (system actor only); ids, the due
      // date, the occasion and a count only, never exercise text or another student's data.
      "app_homework_reminders_due(p_at timestamp with time zone)",
      // 0175 (#177): links a teacher of any branch to the import's branch inside the job's own commit
      // (role and branch checked first; the row must say so); fills only empty contact fields; returns
      // the teacher id, two flags and field names, never a contact value.
      "app_import_link_teacher(p_job_id uuid, p_row_number integer, p_phone text, p_email text)",
      "app_import_match_students(p_phones text[])",
      // 0175 (#177): which teachers of the center have one of the caller's own phones or emails, for who
      // may import teachers at the branch; echoes only the values the caller sent.
      "app_import_match_teachers(p_branch_id uuid, p_phones text[], p_emails text[])",
      // 0048_payment_import (#87): the writer of a payment-history import and its undo (the app has
      // no INSERT or DELETE on payment); bound by the tables' policies in the caller's context.
      "app_import_payment(p_import_row_id uuid, p_enrolment_id uuid, p_amount_vnd bigint, p_method text, p_paid_at timestamp with time zone, p_note text, p_external_receipt_number text)",
      "app_import_undo_payments(p_job_id uuid)",
      // 0175 (#177): takes back exactly what app_import_link_teacher recorded, in the job's own undo.
      "app_import_undo_teacher_links(p_job_id uuid)",
      "app_import_used_records(p_job_id uuid)",
      // 0175 (#177): the teacher, room and class part of the function above; not callable by the app.
      "app_import_used_schedule_records(p_tenant uuid, p_job_id uuid, p_kind text, p_branch uuid, p_xact xid8)",
      // 0051_leads_promotions (#75): the only writers of a lead's stage, salesperson, history and
      // round-robin pointer (the app has no UPDATE on those columns, no INSERT on the history or
      // pointer); bound by the tables' policies in the caller's context.
      "app_lead_assign(p_student_id uuid, p_user_id uuid, p_note text)",
      "app_lead_assign_round_robin(p_student_id uuid)",
      "app_lead_move(p_student_id uuid, p_to_stage text, p_lost_reason text, p_note text)",
      // 0086 (#76): writes a leave request and one part per affected branch, also at branches the
      // caller does not hold (leave_request_part_submit_insert, TO iem_owner); reads source_type of
      // teacher_busy_slot (hidden from the app); no RETURNING.
      // 0086 (#76): every part of a request for the teacher, the owner and HR of the home branch
      // (leave_request_part_reader, marker on for that query only); the branch policy for others.
      "app_leave_request_parts(p_leave_request_id uuid)",
      // 0106 (#104 AC1): the sessions a leave request would cover (ids, branch, times), for the
      // teacher or app_can_manage_teacher(home branch) only (app_leave_request_check); reads
      // teacher_busy_slot.source_id (hidden from the app).
      "app_leave_request_sessions(p_teacher_id uuid, p_starts_on date, p_ends_on date, p_starts_time time without time zone, p_ends_time time without time zone)",
      // 0106 (#104): 0086's submit with part-day times; also writes the leave.requested
      // notifications of each part's branch managers (no app INSERT on notification).
      "app_leave_request_submit(p_teacher_id uuid, p_starts_on date, p_ends_on date, p_starts_time time without time zone, p_ends_time time without time zone, p_reason text)",
      // 0027_lesson_report_save: the pre-fill and the re-link trigger (planner context switch, architecture.md §4).
      "app_lesson_report_prefill(p_class_session_id uuid)",
      // 0132 (#126 AC3, AC4): a separate make-up session (room booking). The mark: the booking's
      // teacher in the attendance window, or the owner or a branch manager (refused first); moves one
      // credit booked there to used or back to available as the system actor (context switched and
      // put back); returns ids, kind and the outcome. The roster: the booking's teacher or the
      // student-records roles of its branch (no rows for anyone else); credit ids, student ids and
      // names, status; no phone, guardian or figure.
      "app_makeup_booking_mark(p_room_booking_id uuid, p_credit_id uuid, p_attended boolean)",
      "app_makeup_booking_roster(p_room_booking_id uuid)",
      // 0082 (#125 AC1, AC2): called by saveAttendance (owner, branch manager, or the session's
      // teacher in their window; refuses anyone else first); creates excused make-up credits and
      // withheld decisions as the system actor (context switched for its writes and put back);
      // returns ids and outcomes only, never counts or limits.
      "app_makeup_credit_sync_marks(p_class_session_id uuid, p_student_ids uuid[])",
      // 0132 (#126 AC4): called by saveAttendance after app_makeup_credit_sync_marks (same callers,
      // refused first); moves the credit of a make-up place to used (present, late) or back to
      // available (absent, excused) as the system actor of the session's branch (context switched
      // and put back); returns ids, outcome, kind and the mark only.
      "app_makeup_credit_sync_places(p_class_session_id uuid, p_student_ids uuid[])",
      // 0153 (#171): merging duplicate records, for a signed-in owner or branch manager whose branches
      // hold both records (and, for parents, every child of both; refused first otherwise); re-points
      // the other slices' rows in the caller's transaction under its row security, past the guards
      // only through the record_merge marker of that transaction; returns ids, field names, counts.
      "app_merge_parents(p_keep_id uuid, p_merge_id uuid, p_keep_version integer, p_merge_version integer, p_choices jsonb)",
      // 0153 (#171 review): whether the merged record has rows at a branch the caller does not hold, for
      // the same callers (refused first otherwise); counts them with the 0011 widening (every branch,
      // role owner; context put back) and returns only a boolean, never an id, count or branch.
      "app_merge_rows_elsewhere(p_kind text, p_id uuid)",
      "app_merge_students(p_keep_id uuid, p_merge_id uuid, p_keep_version integer, p_merge_version integer, p_choices jsonb)",
      // 0177 (#159): message costs per branch, course and month for the owner and the roles in
      // reports.teaching_margin_roles (42501 otherwise); sums and counts only; read-only.
      "app_message_cost_months(p_branch_ids uuid[], p_from date, p_to date)",
      // 0033_message_render: the worker's fan-out targets and render values (system actor only).
      "app_message_family_guardians(p_message_id uuid)",
      // 0030_message_queue: recipient resolution and the enqueue checks (architecture.md §4).
      "app_message_recipient(p_message_id uuid)",
      "app_message_recipient_in_branch(p_student_id uuid, p_guardian_id uuid, p_branch_id uuid)",
      // 0045_message_queue_followups (#230): the per-recipient rate check, a count only (system actor only).
      "app_message_recipient_rate(p_message_id uuid, p_at timestamp with time zone)",
      "app_message_related_belongs(p_related_type text, p_related_id uuid, p_student_id uuid, p_branch_id uuid)",
      "app_message_render_values(p_message_id uuid)",
      // 0087_pay_and_waiting_lists (#116 AC3, defaults row 210): a signed-in teacher's own approved
      // pay statements and their lines at every branch, also branches no longer theirs (refuses
      // anyone but a teacher with a linked active profile; reads through the pay owner-role policies).
      "app_my_pay_statement_lines(p_period_id uuid)",
      "app_my_pay_statements()",
      // 0029_next_session_day: the exercise due date default (same gate and switch as the pre-fill).
      "app_next_session_day(p_class_session_id uuid)",
      "app_next_student_codes(p_count integer)",
      // 0114_password_reset (#179, ADR 0004 §9): the only paths to password_reset_token and
      // password_reset_request. Anonymous: the throttled request (files a password_reset
      // staff_message for an active login only), the link check, the redeem (credential, sessions)
      // and the cleanup; system: the worker's minter.
      // 0155 (#161): the owner alerts job's per-branch measures (system actor only, 42501 otherwise);
      // aggregates to the job, never to a signed-in user; read-only.
      "app_owner_alert_measures(p_today date, p_class_days_ahead integer)",
      // 0183 (#162): the weekly summary's center-wide aggregates (system actor only, 42501 otherwise); read-only.
      "app_owner_weekly_summary_measures(p_week_start date)",
      "app_password_reset_check(p_token_hash text)",
      "app_password_reset_cleanup()",
      "app_password_reset_mint(p_staff_message_id uuid, p_token_hash text)",
      "app_password_reset_redeem(p_token_hash text, p_password_hash text)",
      "app_password_reset_request(p_email text, p_email_hmac bytea, p_ip_bucket text, p_max_per_email integer, p_max_per_ip integer, p_window_minutes integer)",
      // 0037_absence_portal_notice_cancel: the portal absence form (#97): the sessions a report covers, and the report with its confirmation.
      "app_portal_absence_sessions(p_portal_account_id uuid, p_student_id uuid, p_from date, p_to date)",
      "app_portal_account_student_ids(p_portal_account_id uuid)",
      // 0154 (#175): a parent (own minor children) or an adult student (self) withdraws or grants
      // again the messages or portal consent; writes one consent_record (anonymous actor only).
      "app_portal_change_consent(p_portal_account_id uuid, p_student_id uuid, p_scope text, p_decision text, p_confirmed boolean, p_wording_version text)",
      "app_portal_children(p_portal_account_id uuid)",
      // 0154 (#175): the consent settings page, read-only: latest decision and date per scope of
      // the holder's own children (or self); never who decided or a note.
      "app_portal_consent_settings(p_portal_account_id uuid)",
      "app_portal_consent_status(p_portal_account_id uuid)",
      // 0040_portal_links (#79): the worker mints a link (system actor only); the portal redeems one (anonymous only).
      "app_portal_link_create(p_message_id uuid, p_token_hash text, p_target_path text)",
      "app_portal_link_redeem(p_token_hash text, p_ip_bucket text, p_max_failures integer, p_window_minutes integer)",
      "app_portal_open_account(p_one_time_code_id uuid)",
      // 0119 (#132 AC2): one receipt of the account's own child for the portal PDF, read-only;
      // never a voided payment, no staff names or reasons.
      "app_portal_receipt_detail(p_portal_account_id uuid, p_receipt_id uuid)",
      "app_portal_record_absence(p_portal_account_id uuid, p_student_id uuid, p_from date, p_to date, p_reason text)",
      "app_portal_record_consent(p_portal_account_id uuid, p_student_ids uuid[], p_scopes text[], p_decisions text[], p_wording_version text)",
      // 0171 (#591, ADR 0021): counts one receipt PDF of a portal account (anonymous only); returns
      // admitted or refused, nothing about the account.
      "app_portal_request_hit(p_portal_account_id uuid, p_class text, p_max integer, p_window_seconds integer)",
      // 0133 (#139 AC4): marks of the account's own child's sessions (original time, added, room
      // changed, substitute) from the schedule change log, through schedule_change_portal_read;
      // read-only, no names, reasons or notes.
      "app_portal_session_changes(p_portal_account_id uuid, p_student_id uuid, p_session_ids uuid[])",
      "app_portal_sign_in_eligible(p_phone text)",
      // 0085_portal_attendance (#133): a child's attendance history and make-up credits, read-only.
      // 0116 (#173, for #174): a child's class test results, read-only; never a placement.
      "app_portal_student_assessments(p_portal_account_id uuid, p_student_id uuid)",
      "app_portal_student_attendance(p_portal_account_id uuid, p_student_id uuid, p_before_starts_at timestamp with time zone, p_before_session_id uuid, p_limit integer)",
      "app_portal_student_classes(p_portal_account_id uuid, p_student_id uuid)",
      // 0146_portal_homework_due (#377): a child's homework due in a date range, read-only.
      "app_portal_student_homework(p_portal_account_id uuid, p_student_id uuid, p_from date, p_to date)",
      // 0031_portal_lessons: lesson detail and list, syllabus progress (read-only, #95).
      // 0050 (#114 AC5): a child's tuition, instalments and payment history, read-only.
      "app_portal_student_instalments(p_portal_account_id uuid, p_student_id uuid)",
      "app_portal_student_lesson(p_portal_account_id uuid, p_student_id uuid, p_class_session_id uuid)",
      "app_portal_student_lessons(p_portal_account_id uuid, p_student_id uuid, p_before_starts_at timestamp with time zone, p_before_session_id uuid, p_limit integer)",
      "app_portal_student_makeup_credits(p_portal_account_id uuid, p_student_id uuid)",
      "app_portal_student_payments(p_portal_account_id uuid, p_student_id uuid)",
      "app_portal_student_sessions(p_portal_account_id uuid, p_student_id uuid, p_limit integer)",
      "app_portal_student_syllabus(p_portal_account_id uuid, p_student_id uuid)",
      "app_portal_student_syllabus_progress(p_portal_account_id uuid, p_student_id uuid)",
      "app_portal_student_tuition(p_portal_account_id uuid, p_student_id uuid)",
      // 0119 (#132 AC3): whether the account may see the child's tuition (the readers' rule), a boolean only.
      "app_portal_tuition_visible(p_portal_account_id uuid, p_student_id uuid)",
      // 0138 (#112): which sibling enrolment and current enrolment qualify a student for a sibling
      // or early-renewal promotion (ids and a date only). The wrapper: owner, branch manager, sales of
      // the student's branch, or the system actor. The core: guard-only (not executable by the app);
      // widens app.branch_ids to the center's branches for its reads and restores the caller's.
      "app_promotion_conditions(p_student_id uuid, p_as_of date)",
      "app_promotion_conditions_core(p_student_id uuid, p_branch_id uuid, p_exclude_enrolment_id uuid, p_as_of date)",
      // 0032_payments: the only writers of payment, receipt, receipt_counter and payment accrual
      // requests (the app has SELECT only on them); bound by the tables' policies in the caller's context.
      // 0038_payment_record (#84): no instalment argument; note and overpayment confirmation.
      "app_record_payment(p_enrolment_id uuid, p_amount_vnd bigint, p_method text, p_paid_at timestamp with time zone, p_note text, p_allow_overpayment boolean, p_idempotency_key uuid)",
      // 0149 (#149 AC2): the referral reward job (system actor only); reads the referred student's
      // first payment to decide, creates the reward voucher, the referral task and a notification;
      // returns ids, the reward kind and value only.
      "app_referral_reward_pending(p_limit integer)",
      // 0159 (#493): trigger on every new row that names a student or a parent; locks that record and
      // refuses it when merged (reads it at every branch, context put back; the error never says which
      // record was kept). Not executable by the app.
      "app_refuse_merged_record()",
      // 0063 (#115): trigger on renewal leaving the open statuses; closes the renewal's open task
      // (sales see only their own tasks), through follow_up_task's owner-role twins that still need
      // a renewal writer of the task's branch. Not executable by the app.
      "app_renewal_close_tasks()",
      // 0180 (#653): the last day of courses as renewals count it, after pauses (sales cannot read
      // pause); dates only, for the student-records roles and the system (42501 otherwise), bound by
      // the enrolment and pause policies in the caller's context.
      "app_renewal_end_dates(p_enrolment_ids uuid[])",
      // 0139 (#128 AC1, AC3): the price inputs of a renewal (next course's list price at the
      // renewal's branch, promotions, early-renewal condition); system worker, or owner, branch
      // manager or sales of the branch (42501 otherwise); bound by renewal_select in the caller's
      // context; reads fees and promotions through their owner-role twins for the system actor.
      "app_renewal_offer_inputs(p_enrolment_id uuid, p_as_of date)",
      // 0125 (#146 AC2): opens a renewal (due reason next_level) and its renewal task early for the
      // students a manager confirmed for a next-level class; owner or branch manager only; bound by
      // the renewal and task policies in the caller's context; returns ids only.
      "app_renewal_open_next_level(p_enrolment_ids uuid[], p_next_course_id uuid)",
      // 0139 (#128 AC1): the renewal reminders to file today (system actor only); ids and
      // occasions only.
      "app_renewal_reminders_due(p_as_of date)",
      // 0063 (#115, #127 AC2): the only INSERT path of renewal; system job or owner/branch manager;
      // bound by the renewal and task policies in the caller's context; returns ids only.
      "app_renewal_sync(p_as_of date)",
      // 0036_payment_schedule_edit: the only writer of payment_schedule (the app has SELECT only);
      // bound by the table's policies in the caller's context.
      "app_replace_payment_schedule(p_enrolment_id uuid, p_expected_stamp text, p_instalments jsonb)",
      // 0050 (#121): the only INSERT path of refund (approves at once when no approval is required).
      "app_request_refund(p_enrolment_id uuid, p_amount_vnd bigint, p_price_released_vnd bigint, p_sessions_returned integer, p_ends_enrolment boolean, p_effective_on date, p_reason text, p_method text, p_paid_at timestamp with time zone, p_idempotency_key uuid)",
      // 0055 (#117 AC5, #164): ranks per branch for a month; revenue for those who read commission,
      // ranks only (no amounts) for sales, through commission_line's owner-role twin.
      "app_sales_leaderboard(p_month date, p_branch_ids uuid[])",
      // 0133 (#139): the schedule notice job's entry point (system actor with every branch only):
      // the only writer of schedule_notice and schedule_notice_change (the app has SELECT only);
      // returns ids only. And the worker's read of a schedule_change message's items (system actor
      // only, read-only): class and room names, times and kinds; never a teacher, reason or note.
      "app_schedule_notice_collect(p_at timestamp with time zone)",
      "app_schedule_notice_message_items(p_message_id uuid)",
      // 0191 (#134): the students of a session with an unclear absence report; ids only (teachers: their sessions).
      "app_session_absence_flags(p_class_session_id uuid)",
      "app_session_absences(p_class_session_id uuid)",
      "app_session_roster(p_class_session_id uuid)",
      // 0178 (#172): the same for the students of app_session_roster.
      "app_session_student_custom_fields(p_class_session_id uuid)",
      // 0124 (#361, ADR 0017): the only paths to the platform table signed_out_ip_hit. Anonymous
      // actor of a center: count one signed-out request of a client IP key across all centers.
      // System without a tenant: delete ended windows.
      "app_signed_out_ip_cleanup()",
      "app_signed_out_ip_hit(p_endpoint text, p_ip_key bytea, p_max integer, p_window_seconds integer)",
      // 0118_staff_invitations (#77, ADR 0004 §10): the only paths to staff_invitation_token.
      // System: the worker's minter (newest invitation to an invited login only). Anonymous: the
      // link check (no personal data), the redeem (credential, status invited -> active, sessions)
      // and the cleanup.
      "app_staff_invitation_check(p_token_hash text)",
      "app_staff_invitation_cleanup()",
      "app_staff_invitation_mint(p_staff_message_id uuid, p_token_hash text)",
      "app_staff_invitation_redeem(p_token_hash text, p_password_hash text)",
      // 0112 (#178) invoker, definer since 0124 (#361): system actor of a tenant only; reads
      // password_reset_token (as the owner role in the system context) so a reset email requested
      // before a reset was used is not delivered. Same reads as before otherwise.
      "app_staff_message_recipient(p_staff_message_id uuid)",
      "app_student_codes_taken(p_codes text[])",
      // 0060_student_former_branch (#167 QA): trigger on student.branch_id; the only writer of
      // student_former_branch (code and name at the branch left; the app has SELECT only), bound by
      // the table's tenant and branch policy in the mover's context. Not executable by the app.
      "app_student_former_branch_track()",
      // 0077 (#169): trigger on student.status / leaving_reason; the only writer of student_leaving
      // (when, where and why a student left; the app has SELECT only). Inserts are bound by the
      // table's tenant and branch policy in the writer's context; closing a leaving or changing its
      // reason reaches the student's open row at any branch of the tenant through the owner-role
      // policies gated on app.student_leaving_writer, which it turns on around its UPDATEs. Not executable by the app.
      "app_student_leaving_track()",
      // 0115 (#106 AC1): the substitute candidates' availability rows at any branch valid on the
      // session's day, for the suggestion list; only for the owner and managers of the session's
      // branch who can read it (teacher_availability_reader, marker on for that query only); a
      // flag "at the session's branch" instead of the branch; times, weekdays and dates only.
      "app_substitute_availability(p_class_session_id uuid, p_teacher_ids uuid[])",
      // 0194 (#185): the first three for the active owner of the center (42501 for anyone else); the rest for the support
      // login only: its own requests and visits, and three views with figures, codes and states, never personal data.
      "app_support_access_cancel_approval(p_id uuid)",
      "app_support_access_decide(p_id uuid, p_decision text)",
      "app_support_access_end(p_id uuid)",
      "app_support_center_find(p_subdomain text)",
      "app_support_read_delivery()",
      "app_support_read_imports()",
      "app_support_read_overview()",
      "app_support_request_create(p_tenant_id uuid, p_reason_code text, p_reason_text text, p_minutes integer)",
      "app_support_request_list()",
      "app_support_request_withdraw(p_id uuid)",
      "app_support_view_open(p_id uuid, p_view_code text)",
      "app_support_visit_end(p_id uuid)",
      "app_support_visit_open(p_id uuid, p_attempt_id uuid, p_verified boolean, p_step bigint)",
      // 0105 (#103): the teacher's `available` ranges at the other branches, for the cross-branch
      // overlap and travel-buffer check of a save; only for app_can_write_availability(teacher,
      // branch) callers (teacher_availability_reader, marker on for that query only); a branch the
      // caller does not hold comes back NULL; times and dates only.
      "app_teacher_availability_elsewhere(p_teacher_id uuid, p_branch_id uuid, p_from date)",
      // 0063 (#115 AC3): true/false only; the signed-in teacher's class and its roster, past the
      // TO iem_app teacher restriction on class_enrolment (tenant and branch policies still apply).
      "app_teacher_class_student(p_class_id uuid, p_student_id uuid)",
      // 0147 (#165 AC3): the signed-in teacher's own placement tests in a window (refuses any other
      // role first), with the lead's code and name only; bound by the tenant and branch policies and
      // by room_booking_teacher_select / placement_test_select (their own bookings).
      "app_teacher_placement_tests(p_from timestamp with time zone, p_to timestamp with time zone)",
      // 0063 (#115 AC3), as app_teacher_class_student above: true/false only.
      "app_teacher_teaches_student(p_student_id uuid)",
      // 0005, a definer since 0086 (#76): reads teacher_busy_slot.source_type/source_id, which the
      // app no longer may (defaults row 35); the class_session policies still decide the details.
      // Signed-in staff (`user` actor) only: the owner role passes class_session_portal_read.
      "app_teacher_timetable(p_teacher_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)",
      // 0186 (#135, ADR 0028): the active center of a Zalo Official Account; the system actor without a
      // tenant only (the signed webhook); one id or NULL.
      "app_tenant_for_channel_account(p_channel text, p_account_id text)",
      // 0040_portal_links (#230 item 3): the tenant's subdomain for the portal address (system actor only).
      "app_tenant_subdomain()",
      // 0050 (#122): the only writer of transfer and transfer_amount; creates the new enrolment.
      "app_transfer_enrolment(p_from_enrolment_id uuid, p_to_course_id uuid, p_to_branch_id uuid, p_transfer_on date, p_start_date date, p_sessions_purchased integer, p_agreed_price_vnd bigint, p_salesperson_user_id uuid, p_amount_carried_vnd bigint, p_price_released_vnd bigint, p_sessions_carried integer, p_reason text, p_idempotency_key uuid)",
      // 0094 (#154 AC4): called by saveAttendance (owner, branch manager, or the session's teacher
      // in their window; refuses anyone else first); moves leads whose trial place on the session
      // is marked present or late from trial to trial_done with their history row, through the
      // lead policies' owner-role twins (app.trial_done_writer on around its writes, put back);
      // returns ids only.
      "app_trial_sync_done(p_class_session_id uuid)",
      // 0136 (#119 AC1, AC2): the tuition reminders to file today (system actor only); ids and
      // occasions only.
      "app_tuition_reminders_due(p_as_of date)",
      // 0121 (#182): the only writer of active_student_count (the app has SELECT only); the usage
      // job's `system` actor with every branch of the center; counts per branch, no student ids.
      "app_usage_recalculate_month(p_month date)",
      // 0170 (#575, ADR 0021): the only paths to user_request_hit. A signed-in user counts one heavy
      // request of their own; the system actor without a tenant deletes ended windows.
      "app_user_request_cleanup()",
      "app_user_request_hit(p_class text, p_max integer, p_window_seconds integer)",
      // 0118 (#77 AC4): trigger on app_user status / email; deletes the login's sessions when it
      // leaves `active` (bound by session's policies: the owner or the anonymous actor) and ends
      // its live invitation link when it is disabled or its email changes. Not executable by the app.
      "app_user_status_effects()",
      // 0032, replaced by 0038, 0041 and 0048 (#87: no payment_voided request for an imported payment).
      "app_void_payment(p_payment_id uuid, p_reason text)",
      // 0187 (#137): the invitation's code, whom to invite, and matching a shared phone; system actor only
      // (jobs and the webhook cannot read guardian). Ids, an outcome and a date only.
      "app_zalo_invite_code_create(p_message_id uuid, p_phone text, p_code_hash text)",
      "app_zalo_invites_due()",
      "app_zalo_link_shared_phone(p_external_user_id text, p_phone text, p_proven boolean)",
      // 0193 (#514): the caller's students with a parent linked to Zalo now, for the owner overview's figure;
      // student ids only, for the roles that see student records (42501 otherwise); read-only.
      "app_zalo_linked_students()",
      "attendance_guard()",
      // 0063 (#115 review), replaced by 0082 (#125): trigger on a status change or delete of an
      // attendance mark; refuses while a booked or used make-up credit stands on it (a delete also
      // for an available one), else cancels the available credit as the system actor (context
      // switched for that one UPDATE and put back); reads makeup_credit through its owner-role twin
      // (teachers correct marks); returns nothing. Not executable by the app.
      "attendance_makeup_credit_guard()",
      "class_session_busy_sync()",
      // 0137 (#450, #422 item 5): trigger on a session moved within the same local day; shifts the
      // session's queued makeup_reminder messages by the move as the system actor of every branch
      // (planners cannot update message; context put back). Not executable by the app.
      "class_session_makeup_reminder_shift()",
      // 0086 (#76): the substitution log row of a session's substitute change (app: SELECT only).
      "class_session_substitution_log()",
      // 0151 (#147 AC1, AC2): trigger on a new or decided discount request; discount_request.*
      // notifications (ids only) to the active owners but the proposer, or to the proposer unless
      // they decided it. Not executable by the app.
      // 0158 (#489): trigger on enrolment leaving 'active'; closes its waiting discount request (the
      // ender may be an accountant or a system job, who cannot write discount_request). Not executable by the app.
      "discount_request_close_on_end()",
      "discount_request_notify()",
      // 0051_leads_promotions (#75): a discount line's checks raise the promotion's usage count
      // (no app grant on times_used), and its removal gives the use back.
      "enrolment_discount_guard()",
      "enrolment_discount_release()",
      // 0186 (#135): trigger on a parent being merged; its Zalo links move to the kept parent (staff
      // cannot read guardian_channel_link). Returns nothing. Not executable by the app.
      "guardian_channel_link_follow_merge()",
      // 0187 (#137): trigger on a parent's new phone number; ends the links and codes that rested on the
      // old one (staff cannot read them). Returns nothing. Not executable by the app.
      "guardian_phone_ends_channel_links()",
      // 0051_leads_promotions (#75): the `created` history row of a new lead.
      "lead_created_event()",
      // 0086 (#76): busy slots of approved leave parts (whole local days, branch of the part, no
      // leave details) and their removal when a request is withdrawn; same shape as
      // class_session_busy_sync (the app cannot write teacher_busy_slot).
      "leave_request_busy_sync()",
      "leave_request_part_busy_sync()",
      // 0113 (#105 AC3): trigger on a decision; one leave.approved / leave.declined notification to
      // the teacher's own active login (never the decider). Not executable by the app.
      "leave_request_part_decision_notify()",
      // 0106 (#104 AC4): trigger on a withdrawal; leave.withdrawn notifications to the managers of
      // every part not declined, parts read through leave_request_part_reader (marker on for that
      // query, put back). Not executable by the app.
      "leave_request_withdraw_notify()",
      "lesson_report_relink()",
      // 0187 (#137): trigger on another or removed Official Account; ends the center's links and codes (the
      // app role cannot delete codes). Not executable by the app.
      "message_channel_account_ends_links()",
      // 0155 (#161): trigger on a new owner alert; owner_alert.opened notifications (ids only) to the
      // owners, the branch managers of the alert's branch and, when allowed, its accountants. Not
      // executable by the app.
      "owner_alert_notify()",
      "resolve_tenant(p_subdomain text)",
      // 0086 (#76): the busy slot of a booked room booking's teacher.
      "room_booking_busy_sync()",
      // 0118 (#77): trigger on a new staff_invitation message; ends the login's live invitation
      // link as `resent` (the owner's request cannot write staff_invitation_token). Not executable by the app.
      "staff_message_invitation_resent()",
      // 0122 (#145 AC2): statement trigger on new waiting entries; when a planned class's waiting
      // list reaches its minimum to open, waiting_list.minimum_reached notifications to the branch
      // managers and sales of the class's branch (owners when it has no manager; never the adder).
      // Not executable by the app.
      "waiting_list_entry_minimum_notify()",
    ]);
    for (const f of r) {
      expect(f.owner, f.name).toBe("iem_owner");
      expect(f.pub, `${f.name} is not executable by PUBLIC`).toBe(false);
      // 0182 (#653): this one also runs without JIT; CREATE OR REPLACE drops the setting, so set it again.
      if (f.name.startsWith("app_promotion_conditions_core(")) expect(f.config, f.name).toEqual([...pinned, "jit=off"]);
      else expect([pinned, legacy], f.name).toContainEqual(f.config);
    }
    const portal = r.filter((f) => f.name.startsWith("app_portal_"));
    expect(portal.map((f) => [f.name.split("(")[0], f.config, f.app, f.volatility])).toEqual([
      // 0037_absence_portal_notice_cancel: read-only list of the sessions a report would cover.
      ["app_portal_absence_sessions", pinned, true, "s"],
      ["app_portal_account_student_ids", pinned, true, "s"],
      // 0154_consent_withdrawal (#175): writes one consent_record.
      ["app_portal_change_consent", pinned, true, "v"],
      ["app_portal_children", pinned, true, "s"],
      // 0154_consent_withdrawal (#175): consent settings, read-only.
      ["app_portal_consent_settings", pinned, true, "s"],
      ["app_portal_consent_status", pinned, true, "s"],
      // 0040_portal_links: writes one portal_link_token (system actor only).
      ["app_portal_link_create", pinned, true, "v"],
      // 0040_portal_links: marks a link used, counts code_check_failure, syncs portal_account_student (anonymous only).
      ["app_portal_link_redeem", pinned, true, "v"],
      ["app_portal_open_account", pinned, true, "v"],
      // 0119_portal_payments: one receipt for the portal PDF, read-only.
      ["app_portal_receipt_detail", pinned, true, "s"],
      // 0037_absence_portal_notice_cancel: writes one portal absence_report and its absence_confirmation message.
      ["app_portal_record_absence", pinned, true, "v"],
      // 0020_portal_consent: writes consent_record.
      ["app_portal_record_consent", pinned, true, "v"],
      // 0171_portal_request_limit (#591): counts one receipt PDF in user_request_hit.
      ["app_portal_request_hit", pinned, true, "v"],
      // 0133_schedule_notices (#139): session change marks, read-only.
      ["app_portal_session_changes", pinned, true, "s"],
      ["app_portal_sign_in_eligible", pinned, true, "s"],
      // 0085_portal_attendance: attendance history and make-up credits, read-only.
      // 0116_class_assessments: class test results, read-only.
      ["app_portal_student_assessments", pinned, true, "s"],
      ["app_portal_student_attendance", pinned, true, "s"],
      ["app_portal_student_classes", pinned, true, "s"],
      // 0146_portal_homework_due: homework due in a date range, read-only (#377).
      ["app_portal_student_homework", pinned, true, "s"],
      // 0031_portal_lessons: lesson reports, exercises and syllabus progress, read-only.
      // 0050_refunds_transfers_pauses: tuition, instalments and payment history, read-only.
      ["app_portal_student_instalments", pinned, true, "s"],
      ["app_portal_student_lesson", pinned, true, "s"],
      ["app_portal_student_lessons", pinned, true, "s"],
      ["app_portal_student_makeup_credits", pinned, true, "s"],
      ["app_portal_student_payments", pinned, true, "s"],
      ["app_portal_student_sessions", pinned, true, "s"],
      // 0022_student_care: a child's course syllabus, read-only.
      ["app_portal_student_syllabus", pinned, true, "s"],
      ["app_portal_student_syllabus_progress", pinned, true, "s"],
      ["app_portal_student_tuition", pinned, true, "s"],
      // 0119_portal_payments: the tuition visibility rule, a boolean.
      ["app_portal_tuition_visible", pinned, true, "s"],
    ]);
    // Added by 0015_schedule_chain: pinned, callable by the app, read-only.
    // ... and app_session_absences by 0022_student_care (excused pre-fill), app_enrolment_pause_periods by 0054.
    for (const f of r.filter((x) => ["app_class_roster", "app_class_assessment_sheet", "app_session_roster", "app_session_absences", "app_enrolment_pause_periods"].some((n) => x.name.startsWith(n)))) {
      expect([f.config, f.app, f.volatility], f.name).toEqual([pinned, true, "s"]);
    }
    // Added by 0030_message_queue, all read-only: the message worker's recipient lookup (system
    // actor only), and the boolean recipient-in-branch and related-record checks of the message
    // INSERT policy.
    expect(r.filter((x) => x.name.startsWith("app_message_re")).map((f) => [f.name.split("(")[0], f.config, f.app, f.volatility])).toEqual([
      ["app_message_recipient", pinned, true, "s"],
      ["app_message_recipient_in_branch", pinned, true, "s"],
      // 0045_message_queue_followups (#230): the per-recipient rate check (system actor only, a count).
      ["app_message_recipient_rate", pinned, true, "s"],
      ["app_message_related_belongs", pinned, true, "s"],
      // 0033_message_render: the worker's render values (system actor only, read-only);
      // 0037 added the `cancelled` column (#98).
      ["app_message_render_values", pinned, true, "s"],
    ]);
    // 0033_message_render: the worker's fan-out targets (system actor only, read-only).
    expect(r.filter((x) => x.name.startsWith("app_message_family")).map((f) => [f.name.split("(")[0], f.config, f.app, f.volatility])).toEqual([
      ["app_message_family_guardians", pinned, true, "s"],
    ]);
    // Added by 0032_payments: pinned, callable by the app, writing (volatile).
    expect(r.filter((x) => /^app_(record|void)_payment\(/.test(x.name)).map((f) => [f.name.split("(")[0], f.config, f.app, f.volatility])).toEqual([
      ["app_record_payment", pinned, true, "v"],
      ["app_void_payment", pinned, true, "v"],
    ]);
    // Added by 0048_payment_import: pinned, callable by the app, writing (volatile).
    expect(r.filter((x) => /^app_import_(payment|undo_payments)\(/.test(x.name)).map((f) => [f.name.split("(")[0], f.config, f.app, f.volatility])).toEqual([
      ["app_import_payment", pinned, true, "v"],
      ["app_import_undo_payments", pinned, true, "v"],
    ]);
    // Added by 0036_payment_schedule_edit: pinned, callable by the app, writing (volatile).
    expect(r.filter((x) => x.name.startsWith("app_replace_payment_schedule(")).map((f) => [f.config, f.app, f.volatility])).toEqual([
      [pinned, true, "v"],
    ]);
    // Added by 0040_portal_links: read-only, system actor only.
    expect(r.filter((x) => x.name.startsWith("app_tenant_subdomain(")).map((f) => [f.config, f.app, f.volatility])).toEqual([
      [pinned, true, "s"],
    ]);
    // Added by 0050_refunds_transfers_pauses: pinned, callable by the app, writing (volatile).
    expect(r.filter((x) => /^app_(request_refund|decide_refund|transfer_enrolment|follow_up_overdue_sync)\(/.test(x.name)).map((f) => [f.name.split("(")[0], f.config, f.app, f.volatility])).toEqual([
      ["app_decide_refund", pinned, true, "v"],
      ["app_follow_up_overdue_sync", pinned, true, "v"],
      ["app_request_refund", pinned, true, "v"],
      ["app_transfer_enrolment", pinned, true, "v"],
    ]);
    // Added by 0055_commission_referrals: pinned, callable by the app; the accrual writes, the
    // leaderboard reads.
    expect(r.filter((x) => /^app_(commission_accrue_pending|sales_leaderboard)\(/.test(x.name)).map((f) => [f.name.split("(")[0], f.config, f.app, f.volatility])).toEqual([
      ["app_commission_accrue_pending", pinned, true, "v"],
      ["app_sales_leaderboard", pinned, true, "s"],
    ]);
    // Added by 0151 (#147): pinned, callable by the app, read-only.
    expect(r.filter((x) => /^app_(discount_request_may_propose|enrolment_discount_pending)\(/.test(x.name)).map((f) => [f.name.split("(")[0], f.config, f.app, f.volatility])).toEqual([
      ["app_discount_request_may_propose", pinned, true, "s"],
      ["app_enrolment_discount_pending", pinned, true, "s"],
    ]);
    // Added by 0158 (#489): pinned, callable by the app, read-only (ids only).
    expect(r.filter((x) => /^app_discount_requests_closed_here\(/.test(x.name)).map((f) => [f.config, f.app, f.volatility])).toEqual([[pinned, true, "s"]]);
    // Added by 0165 (#429): pinned, callable by the app, writing (volatile).
    expect(r.filter((x) => x.name.startsWith("app_enrolment_end_manual(")).map((f) => [f.config, f.app, f.volatility])).toEqual([[pinned, true, "v"]]);
    // Added by 0124 (#361): pinned, callable by the app; the limiter and its cleanup write. The
    // recipient read is volatile since 0130 (#370 AC3): it locks the login's row (FOR SHARE).
    expect(
      r
        .filter((x) => /^app_(signed_out_ip_cleanup|signed_out_ip_hit|staff_message_recipient)\(/.test(x.name))
        .map((f) => [f.name.split("(")[0], f.config, f.app, f.pub, f.volatility]),
    ).toEqual([
      ["app_signed_out_ip_cleanup", pinned, true, false, "v"],
      ["app_signed_out_ip_hit", pinned, true, false, "v"],
      ["app_staff_message_recipient", pinned, true, false, "v"],
    ]);
    // Added by 0170 (#575): pinned, callable by the app only, writing.
    expect(
      r.filter((x) => x.name.startsWith("app_user_request_")).map((f) => [f.name.split("(")[0], f.config, f.app, f.pub, f.volatility]),
    ).toEqual([
      ["app_user_request_cleanup", pinned, true, false, "v"],
      ["app_user_request_hit", pinned, true, false, "v"],
    ]);
    // Added by 0132 (#126): pinned, callable by the app, volatile (they switch the context).
    expect(
      r.filter((x) => /^app_makeup_(booking_mark|booking_roster|credit_sync_places)\(/.test(x.name)).map((f) => [f.name.split("(")[0], f.config, f.app, f.volatility]),
    ).toEqual([
      ["app_makeup_booking_mark", pinned, true, "v"],
      ["app_makeup_booking_roster", pinned, true, "v"],
      ["app_makeup_credit_sync_places", pinned, true, "v"],
    ]);
    // Added by 0094_trial_booking: pinned, callable by the app, writing (volatile).
    expect(r.filter((x) => x.name.startsWith("app_trial_sync_done(")).map((f) => [f.config, f.app, f.volatility])).toEqual([
      [pinned, true, "v"],
    ]);
    // Added by 0149_referral_rewards (#149): pinned, callable by the app (system actor only), writing.
    expect(r.filter((x) => x.name.startsWith("app_referral_reward_pending(")).map((f) => [f.config, f.app, f.volatility])).toEqual([
      [pinned, true, "v"],
    ]);
    // Added by 0153 (#171): pinned, callable by the app, volatile (writing, or switching the context), not by PUBLIC.
    expect(r.filter((x) => x.name.startsWith("app_merge_")).map((f) => [f.name.split("(")[0], f.config, f.app, f.pub, f.volatility])).toEqual([
      ["app_merge_parents", pinned, true, false, "v"],
      ["app_merge_rows_elsewhere", pinned, true, false, "v"],
      ["app_merge_students", pinned, true, false, "v"],
    ]);
    // Added by 0159 (#493): a trigger function, pinned, not callable by the app, volatile (it locks).
    expect(r.filter((x) => x.name === "app_refuse_merged_record()").map((f) => [f.config, f.app, f.pub, f.volatility])).toEqual([
      [pinned, false, false, "v"],
    ]);
    // Added by 0147_placement_tests (#165): pinned, callable by the app, read-only (stable).
    expect(r.filter((x) => x.name.startsWith("app_teacher_placement_tests(")).map((f) => [f.config, f.app, f.volatility])).toEqual([
      [pinned, true, "s"],
    ]);
    // Trigger functions are not callable by the app.
    for (const f of r.filter((x) => x.name.endsWith("_guard()") || x.name.endsWith("_sync()"))) {
      expect(f.app, f.name).toBe(false);
    }
  });
});

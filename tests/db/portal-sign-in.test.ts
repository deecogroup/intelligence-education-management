// Portal sign-in (issue #43, ADR 0010, drizzle/0009_portal_sign_in.sql): eligibility by phone,
// app_portal_open_account() after a consumed code, the account's current students, who may call
// the functions, no new direct access for the app's anonymous context, staff policies unchanged,
// the keyed code-hash CHECK and the SECURITY DEFINER inventory. Runs as the APP role; fixtures
// are written as the seed owner (a `user` context) and every test rolls back.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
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
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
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

class Rollback extends Error {}
async function inRolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let result: T | undefined;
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
  await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source,
      recorded_by_user_id, occurred_at)
    values (${A.id}, ${studentId}, ${guardianId}, 'portal', ${decision}, 'staff', ${ownerId},
      now() - make_interval(mins => ${minutesAgo}))`);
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

/** A sign-in code for `phone`, consumed now (this transaction) unless `consumed` says otherwise. */
async function consumedCode(tx: Tx, phone: string, consumed: Q | null = sql`now()`, expires: Q = sql`now() + interval '5 minutes'`) {
  const r = await one<{ id: string }>(
    tx,
    sql`insert into one_time_code (tenant_id, phone, code_hash, channel, expires_at, consumed_at)
        values (${A.id}, ${phone}, ${HASH}, 'sms', ${expires}, ${consumed}) returning id`,
  );
  return r.id;
}

type Opened = { outcome: string; portal_account_id: string | null; kind: string | null; student_ids: string[] };
async function open(tx: Tx, phone: string): Promise<Opened> {
  await asAnon(tx);
  const codeId = await consumedCode(tx, phone);
  const r = await one<Opened>(tx, sql`select * from app_portal_open_account(${codeId})`);
  await asOwner(tx);
  return r;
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
          recorded_by_user_id)
        values (${A.id}, ${f.studentId}, ${f.guardianId}, 'messages', 'withdrawn', 'staff', ${ownerId})`);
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

  it("phone conflicts: the holder's account has another phone, or another holder's account has this one", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const otherPhone = newPhone();
      const accountId = await addAccount(tx, { guardianId: f.guardianId }, otherPhone);
      const own = await open(tx, f.phone);

      const g = await family(tx);
      const s = await addStudent(tx, { phone: newPhone(), portalAccess: true, dob: sql`'2000-01-01'::date` });
      await addAccount(tx, { studentId: s }, g.phone); // a student's account holds the guardian's phone
      const other = await open(tx, g.phone);
      const n = await one<{ n: number }>(tx, sql`select count(*)::int as n from portal_account where guardian_id = ${g.guardianId}`);
      return { own, accountId, other, n: n.n };
    });
    expect(r.own).toEqual({ outcome: "phone_conflict", portal_account_id: r.accountId, kind: "guardian", student_ids: [] });
    expect(r.other).toEqual({ outcome: "phone_conflict", portal_account_id: null, kind: "guardian", student_ids: [] });
    expect(r.n).toBe(0);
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

  it("needs a portal sign-in code consumed by this transaction and not expired", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      await asAnon(tx);
      const cases = {
        notConsumed: await consumedCode(tx, f.phone, null),
        consumedEarlier: await consumedCode(tx, f.phone, sql`now() - interval '1 minute'`),
        expired: await consumedCode(tx, f.phone, sql`now()`, sql`now() - interval '1 second'`),
        unknown: randomUUID(),
      };
      const out: Record<string, string> = {};
      for (const [k, id] of Object.entries(cases)) {
        out[k] = await failsInSavepoint(tx, sql`select * from app_portal_open_account(${id})`);
      }
      // a code of another center, consumed now
      await setRequestContext(tx, anon(B));
      const other = await one<{ id: string }>(
        tx,
        sql`insert into one_time_code (tenant_id, phone, code_hash, channel, expires_at, consumed_at)
            values (${B.id}, ${f.phone}, ${HASH}, 'sms', now() + interval '5 minutes', now()) returning id`,
      );
      await asAnon(tx);
      out.otherCenter = await failsInSavepoint(tx, sql`select * from app_portal_open_account(${other.id})`);
      return out;
    });
    for (const msg of Object.values(r)) expect(msg).toMatch(/consumed by this transaction/);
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
      "consent_record.consent_record_owner_insert": "RESTRICTIVE INSERT iem_owner",
      "consent_record.consent_record_owner_select": "RESTRICTIVE SELECT iem_owner",
      "consent_record.consent_record_select": "PERMISSIVE SELECT public",
      "consent_record.consent_record_visible_student": "RESTRICTIVE ALL public",
      "consent_record.restricted_student_records": "RESTRICTIVE ALL iem_app",
      "guardian.guardian_owner_delete": "RESTRICTIVE DELETE iem_owner",
      "guardian.guardian_owner_insert": "RESTRICTIVE INSERT iem_owner",
      "guardian.guardian_owner_select": "RESTRICTIVE SELECT iem_owner",
      "guardian.guardian_owner_update": "RESTRICTIVE UPDATE iem_owner",
      "guardian.guardian_via_visible_student": "RESTRICTIVE ALL iem_app",
      "guardian.restricted_student_records": "RESTRICTIVE ALL iem_app",
      "guardian.tenant_isolation": "PERMISSIVE ALL public",
      "portal_account.portal_account_staff_delete": "RESTRICTIVE DELETE public",
      "portal_account.portal_account_staff_insert": "RESTRICTIVE INSERT iem_app",
      "portal_account.restricted_portal_identity": "RESTRICTIVE ALL public",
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
      "app_active_tenant_ids()",
      "app_can_see_unlinked_guardian(p_guardian_id uuid)",
      "app_find_guardian_by_phone(p_phone text)",
      "app_guardian_is_unlinked(p_guardian_id uuid)",
      "app_portal_account_student_ids(p_portal_account_id uuid)",
      "app_portal_open_account(p_one_time_code_id uuid)",
      "app_portal_sign_in_eligible(p_phone text)",
      "app_session_roster(p_class_session_id uuid)",
      "attendance_guard()",
      "class_session_busy_sync()",
      "resolve_tenant(p_subdomain text)",
    ]);
    for (const f of r) {
      expect(f.owner, f.name).toBe("iem_owner");
      expect(f.pub, `${f.name} is not executable by PUBLIC`).toBe(false);
      expect([pinned, legacy], f.name).toContainEqual(f.config);
    }
    const portal = r.filter((f) => f.name.startsWith("app_portal_"));
    expect(portal.map((f) => [f.name.split("(")[0], f.config, f.app, f.volatility])).toEqual([
      ["app_portal_account_student_ids", pinned, true, "s"],
      ["app_portal_open_account", pinned, true, "v"],
      ["app_portal_sign_in_eligible", pinned, true, "s"],
    ]);
    // Trigger functions are not callable by the app.
    for (const f of r.filter((x) => x.name.endsWith("_guard()") || x.name.endsWith("_sync()"))) {
      expect(f.app, f.name).toBe(false);
    }
  });
});

// Migration 0154_consent_withdrawal (issue #175): app_portal_consent_settings() and
// app_portal_change_consent() for a parent (own minor children) or an adult student (self), the
// adult's own withdrawal in app_portal_eligible_students, the owner-role insert rule for a
// student's own portal row, the staff-note trigger and check on consent_record, the
// `consent.withdrawn` audit action, the worker's view of a withdrawal, and the rollback. Runs as
// the APP role; fixtures are written inside rolled-back transactions, so the seed stays intact.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { writeAudit } from "@/lib/audit/write";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { sentMessageSeedId } from "../../scripts/db/seed-lib.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { CLEAR_0154, DOWN_0154, REAPPLY_0154, ROLLBACK_0154, UP_0154 } from "./rollback-0154";
import { REAPPLY_0155 } from "./rollback-0155";

const [A, B] = SEED_TENANTS;
const NOTE = "Ghi chú mẫu (FAKE)";
function ctx(role: StaffRole, t = A): UserContext {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
const anon = (t = A) => anonymousContext(t.id);
const system = (t = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
const portal = A.records.portalAccount;
const guardianId = portal.guardianId;
const child = portal.studentIds[0];
/** A tenant-A student not linked to the portal account's guardian. */
const unlinked = A.records.students.find(
  (s) => !A.records.studentGuardians.some((l) => l.studentId === s.id && l.guardianId === guardianId),
)!;
const otherTenantChild = B.records.portalAccount.studentIds[0];
const MINOR_DOB = "2016-05-01";
const ADULT_DOB = "2000-05-01";

let app: { db: Db; close: () => Promise<void> };
let owner: postgres.Sql;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await app?.close();
  await owner?.end({ timeout: 5 });
});

type Q = ReturnType<typeof sql>;
async function rows<T>(db: Db | Tx, query: Q): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}
type PgErr = { code?: string; message: string; cause?: { code?: string; message?: string; constraint_name?: string } };
type Failure = { code: string; message: string; constraint?: string };
async function pgError(p: Promise<unknown>): Promise<Failure> {
  try {
    await p;
  } catch (e) {
    const err = e as PgErr & { constraint_name?: string };
    return {
      code: err.cause?.code ?? err.code ?? "",
      message: err.cause?.message ?? err.message,
      constraint: err.cause?.constraint_name ?? err.constraint_name,
    };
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
async function failsHere(tx: Tx, q: Q): Promise<Failure> {
  await tx.execute(sql`savepoint s`);
  const err = await pgError(tx.execute(q));
  await tx.execute(sql`rollback to savepoint s`);
  return err;
}

const settings = (accountId: string) => sql`select * from app_portal_consent_settings(${accountId})`;
const change = (accountId: string, studentId: string, scope: string, decision: string, confirmed: boolean | null = null, wording: string | null = "mau-1") =>
  sql`select * from app_portal_change_consent(${accountId}, ${studentId}, ${scope}, ${decision}, ${confirmed}, ${wording})`;
const visibleIds = async (tx: Tx, accountId: string) =>
  (await rows<{ ids: string[] }>(tx, sql`select app_portal_account_student_ids(${accountId}) as ids`))[0].ids;

type SettingsRow = {
  student_id: string;
  full_name: string;
  is_self: boolean;
  is_adult: boolean;
  can_change: boolean;
  visible: boolean;
  messages_decision: string | null;
  messages_decided_at: Date | null;
  portal_decision: string | null;
  portal_decided_at: Date | null;
  data_use_decision: string | null;
  data_use_decided_at: Date | null;
};
type Changed = {
  consent_record_id: string | null;
  student_id: string;
  scope: string;
  decision: string;
  guardian_id: string | null;
  occurred_at: Date | null;
  changed: boolean;
  remaining: number;
};

/** As the owner: a second child of the portal guardian (a minor, enrolled, linked to the account). */
async function addSibling(tx: Tx): Promise<string> {
  await setRequestContext(tx, ctx("owner"));
  const branchId = A.records.students.find((s) => s.id === child)!.branchId;
  const [st] = await rows<{ id: string }>(
    tx,
    sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth)
        values (${A.id}, ${branchId}, ${`CW-${randomUUID().slice(0, 8)}`}, 'enrolled', 'Em Thứ Hai (FAKE)', ${MINOR_DOB}::date) returning id`,
  );
  await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
                       values (${A.id}, ${st.id}, ${guardianId}, 'mother', true)`);
  await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${portal.id}, ${st.id})`);
  return st.id;
}
/** As the owner: dates of birth for the fixture (both seeded children minors unless told otherwise). */
async function ages(tx: Tx, dobs: Record<string, string>): Promise<void> {
  await setRequestContext(tx, ctx("owner"));
  for (const [id, dob] of Object.entries(dobs)) {
    await tx.execute(sql`update student set date_of_birth = ${dob}::date where id = ${id}`);
  }
}
/** As the owner: portal rows of tenant A written by the definer (the anonymous context reads none). */
async function portalRows(tx: Tx, back: RequestContext = anon()) {
  await setRequestContext(tx, ctx("owner"));
  const r = await rows<{ student_id: string; guardian_id: string | null; scope: string; decision: string; recorded_by_portal_account_id: string; note: string | null }>(
    tx,
    sql`select student_id, guardian_id, scope, decision, recorded_by_portal_account_id, note
          from consent_record where source = 'portal' and occurred_at = now() order by id`,
  );
  await setRequestContext(tx, back);
  return r;
}
/** As the owner: an adult (or minor) student account for `studentId` with its own phone. */
async function studentAccount(tx: Tx, studentId: string, dob: string): Promise<string> {
  const phone = `09${String(Date.now()).slice(-6)}${Math.floor(Math.random() * 90 + 10)}`;
  await setRequestContext(tx, ctx("owner"));
  await tx.execute(sql`update student set phone = ${phone}, portal_access = true, date_of_birth = ${dob}::date where id = ${studentId}`);
  const [acc] = await rows<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, student_id, phone) values (${A.id}, 'student', ${studentId}, ${phone}) returning id`,
  );
  await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${acc.id}, ${studentId})`);
  return acc.id;
}

describe("app_portal_consent_settings (#175 AC1)", () => {
  it("lists the guardian's own children with the latest decision and its date per scope", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const sibling = await addSibling(tx);
      await ages(tx, { [child]: MINOR_DOB });
      await setRequestContext(tx, anon());
      await tx.execute(change(portal.id, child, "messages", "withdrawn"));
      return { sibling, list: await rows<SettingsRow>(tx, settings(portal.id)) };
    });
    expect(r.list.map((x) => x.student_id).sort()).toEqual([...portal.studentIds, r.sibling].sort());
    const mine = r.list.find((x) => x.student_id === child)!;
    expect(mine).toMatchObject({ is_self: false, is_adult: false, can_change: true, visible: true, messages_decision: "withdrawn" });
    // Raw rows carry timestamptz as text: a real instant (UTC), shown in the tenant's zone by the app.
    expect(Number.isNaN(new Date(String(mine.messages_decided_at)).getTime())).toBe(false);
    // Nothing about who decided, notes or other families.
    expect(Object.keys(mine).sort()).toEqual(
      [
        "can_change", "data_use_decided_at", "data_use_decision", "full_name", "is_adult", "is_self", "messages_decided_at",
        "messages_decision", "portal_decided_at", "portal_decision", "student_id", "visible",
      ].sort(),
    );
  });

  it("shows an adult child to the parent read-only (the adult decides) and is empty for other accounts", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      await ages(tx, { [child]: ADULT_DOB });
      await setRequestContext(tx, anon());
      const mine = await rows<SettingsRow>(tx, settings(portal.id));
      const other = await rows(tx, settings(B.records.portalAccount.id));
      const unknown = await rows(tx, sql`select * from app_portal_consent_settings(gen_random_uuid())`);
      await setRequestContext(tx, ctx("owner"));
      await tx.execute(sql`update portal_account set status = 'disabled' where id = ${portal.id}`);
      await setRequestContext(tx, anon());
      const disabled = await rows(tx, settings(portal.id));
      return { adult: mine.find((x) => x.student_id === child)!, other, unknown, disabled };
    });
    expect(r.adult).toMatchObject({ is_adult: true, can_change: false });
    expect(r).toMatchObject({ other: [], unknown: [], disabled: [] });
  });

  it("staff contexts cannot call the definers (42501)", async () => {
    for (const role of ["owner", "branch_manager", "sales", "accountant", "teacher"] as const) {
      for (const q of [settings(portal.id), change(portal.id, child, "messages", "withdrawn")]) {
        const err = await pgError(inRolledBack(ctx(role), (tx) => tx.execute(q)));
        expect(err.code, role).toBe("42501");
      }
    }
    const err = await pgError(inRolledBack(system(), (tx) => tx.execute(settings(portal.id))));
    expect(err.code).toBe("42501");
  });
});

describe("app_portal_change_consent: a parent for their own children (#175 AC2-AC4)", () => {
  it("withdrawing messages writes one dated portal row; a repeat writes nothing; portal access stays", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      await ages(tx, { [child]: MINOR_DOB });
      await setRequestContext(tx, anon());
      const [first] = await rows<Changed>(tx, change(portal.id, child, "messages", "withdrawn"));
      const [again] = await rows<Changed>(tx, change(portal.id, child, "messages", "withdrawn"));
      const ids = await visibleIds(tx, portal.id);
      return { first, again, ids, stored: await portalRows(tx) };
    });
    expect(r.first).toMatchObject({ student_id: child, scope: "messages", decision: "withdrawn", guardian_id: guardianId, changed: true });
    expect(r.first.consent_record_id).not.toBeNull();
    expect(r.first.remaining).toBe(portal.studentIds.length);
    expect(r.again).toMatchObject({ consent_record_id: null, changed: false });
    expect(r.ids).toContain(child);
    expect(r.stored).toEqual([
      { student_id: child, guardian_id: guardianId, scope: "messages", decision: "withdrawn", recorded_by_portal_account_id: portal.id, note: null },
    ]);
  });

  it("the worker sees the withdrawal: app_message_recipient reports messages_consent 'withdrawn' (no further messages)", async () => {
    const msgId = sentMessageSeedId(A);
    const r = await inRolledBack(system(), async (tx) => {
      const [m] = await rows<{ student_id: string; guardian_id: string | null }>(tx, sql`select student_id, guardian_id from message where id = ${msgId}`);
      const [before] = await rows<{ messages_consent: string | null }>(tx, sql`select messages_consent from app_message_recipient(${msgId})`);
      // The message's family gets a portal account (or reuses the seeded one) and withdraws.
      await setRequestContext(tx, ctx("owner"));
      const g = m.guardian_id ?? (await rows<{ guardian_id: string }>(tx, sql`select guardian_id from student_guardian where student_id = ${m.student_id} limit 1`))[0].guardian_id;
      await tx.execute(sql`update student set date_of_birth = ${MINOR_DOB}::date where id = ${m.student_id}`);
      let [acc] = await rows<{ id: string }>(tx, sql`select id from portal_account where guardian_id = ${g}`);
      if (!acc) {
        [acc] = await rows<{ id: string }>(
          tx,
          sql`insert into portal_account (tenant_id, kind, guardian_id, phone) select ${A.id}, 'guardian', id, phone from guardian where id = ${g} returning id`,
        );
        await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${acc.id}, ${m.student_id})`);
      }
      await setRequestContext(tx, anon());
      const [w] = await rows<Changed>(tx, change(acc.id, m.student_id, "messages", "withdrawn"));
      await setRequestContext(tx, system());
      const [after] = await rows<{ messages_consent: string | null }>(tx, sql`select messages_consent from app_message_recipient(${msgId})`);
      return { before: before.messages_consent, changed: w.changed, after: after.messages_consent };
    });
    expect(r.changed).toBe(true);
    expect(r.after).toBe("withdrawn");
  });

  it("withdrawing the portal needs confirmation; then the child leaves the account; granting again brings it back (AC2, AC4)", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      await addSibling(tx);
      await ages(tx, { [child]: MINOR_DOB });
      await setRequestContext(tx, anon());
      const unconfirmed = await failsHere(tx, change(portal.id, child, "portal", "withdrawn"));
      const falseConfirm = await failsHere(tx, change(portal.id, child, "portal", "withdrawn", false));
      const [w] = await rows<Changed>(tx, change(portal.id, child, "portal", "withdrawn", true));
      const afterWithdraw = await visibleIds(tx, portal.id);
      const listed = (await rows<SettingsRow>(tx, settings(portal.id))).find((x) => x.student_id === child)!;
      // The #45 gate stays as it was: a withdrawn child is not listed there.
      const gate = (await rows<{ student_id: string }>(tx, sql`select student_id from app_portal_consent_status(${portal.id})`)).map((x) => x.student_id);
      const [g] = await rows<Changed>(tx, change(portal.id, child, "portal", "granted"));
      const afterGrant = await visibleIds(tx, portal.id);
      return { unconfirmed, falseConfirm, w, afterWithdraw, listed, gate, g, afterGrant };
    });
    for (const e of [r.unconfirmed, r.falseConfirm]) {
      expect(e.code).toBe("22023");
      expect(e.constraint).toBe("consent_confirmation_required");
    }
    // The seeded children plus the added sibling, minus the withdrawn child.
    expect(r.w).toMatchObject({ changed: true, remaining: portal.studentIds.length });
    expect(r.afterWithdraw).not.toContain(child);
    expect(r.listed).toMatchObject({ visible: false, can_change: true, portal_decision: "withdrawn" });
    expect(r.gate).not.toContain(child);
    expect(r.g).toMatchObject({ changed: true, decision: "granted", remaining: portal.studentIds.length + 1 });
    expect(r.afterGrant).toContain(child);
  });

  it("withdrawing the portal for every child leaves the account with nothing (remaining 0)", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      await ages(tx, Object.fromEntries(portal.studentIds.map((id) => [id, MINOR_DOB])));
      await setRequestContext(tx, anon());
      const out: Changed[] = [];
      for (const id of portal.studentIds) out.push((await rows<Changed>(tx, change(portal.id, id, "portal", "withdrawn", true)))[0]);
      return { last: out[out.length - 1], ids: await visibleIds(tx, portal.id) };
    });
    expect(r.last.remaining).toBe(0);
    expect(r.ids).toEqual([]);
  });

  it("a minor's own student account loses access when the parent withdraws the portal", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const acc = await studentAccount(tx, child, MINOR_DOB);
      await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id)
                           values (${A.id}, ${child}, ${guardianId}, 'portal', 'granted', 'staff', ${ctx("owner").userId})`);
      await setRequestContext(tx, anon());
      const before = await visibleIds(tx, acc);
      // Ordered after the staff grant (same transaction, same now(): the id decides).
      await tx.execute(change(portal.id, child, "portal", "withdrawn", true));
      return { before, after: await visibleIds(tx, acc) };
    });
    expect(r.before).toEqual([child]);
    expect(r.after).toEqual([]);
  });

  it("refuses other families, other tenants, adult children, unknown and disabled accounts (P0002) and writes nothing", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const sibling = await addSibling(tx);
      await ages(tx, { [child]: ADULT_DOB });
      await setRequestContext(tx, anon());
      const out = [
        await failsHere(tx, change(portal.id, unlinked.id, "messages", "withdrawn")),
        await failsHere(tx, change(portal.id, otherTenantChild, "messages", "withdrawn")),
        await failsHere(tx, change(B.records.portalAccount.id, otherTenantChild, "messages", "withdrawn")),
        await failsHere(tx, change(portal.id, child, "messages", "withdrawn")), // adult: decides for themselves
        await failsHere(tx, sql`select * from app_portal_change_consent(gen_random_uuid(), ${sibling}, 'messages', 'withdrawn', null, null)`),
      ];
      await setRequestContext(tx, ctx("owner"));
      await tx.execute(sql`update portal_account set status = 'disabled' where id = ${portal.id}`);
      await setRequestContext(tx, anon());
      out.push(await failsHere(tx, change(portal.id, sibling, "messages", "withdrawn")));
      return { codes: out.map((e) => e.code), written: await portalRows(tx) };
    });
    expect(r.codes).toEqual(Array(6).fill("P0002"));
    expect(r.written).toEqual([]);
  });

  it("ignores and refuses a merged student record (#171); the merged record cannot be linked back", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const sibling = await addSibling(tx);
      await ages(tx, { [child]: MINOR_DOB });
      // As the owner: the sibling is merged into the seeded child (it becomes status 'merged'; its
      // parent and portal links move to the kept record). Linking it back is refused, so the
      // definers' lead/enrolled rule is a second line of defence.
      const v = async (id: string) => (await rows<{ v: number }>(tx, sql`select version as v from student where id = ${id}`))[0].v;
      await tx.execute(sql`select * from app_merge_students(${child}::uuid, ${sibling}::uuid, ${await v(child)}::int, ${await v(sibling)}::int, '{}'::jsonb)`);
      const relinkParent = await failsHere(tx, sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
                                                   values (${A.id}, ${sibling}, ${guardianId}, 'mother', false)`);
      const relinkAccount = await failsHere(tx, sql`insert into portal_account_student (tenant_id, portal_account_id, student_id)
                                                    values (${A.id}, ${portal.id}, ${sibling})`);
      const [st] = await rows<{ status: string }>(tx, sql`select status from student where id = ${sibling}`);
      await setRequestContext(tx, anon());
      const listed = (await rows<SettingsRow>(tx, settings(portal.id))).map((x) => x.student_id);
      const ids = await visibleIds(tx, portal.id);
      const codes = [
        (await failsHere(tx, change(portal.id, sibling, "messages", "withdrawn"))).code,
        (await failsHere(tx, change(portal.id, sibling, "portal", "granted"))).code,
      ];
      return { sibling, status: st.status, relink: [relinkParent.constraint ?? relinkParent.code, relinkAccount.code], listed, ids, codes, written: await portalRows(tx) };
    });
    expect(r.status).toBe("merged");
    expect(r.relink).toEqual(["student_merged_target", "42501"]);
    // The kept child stays listed and visible; the merged record is neither.
    expect(r.listed).toContain(child);
    expect(r.listed).not.toContain(r.sibling);
    expect(r.ids).toContain(child);
    expect(r.ids).not.toContain(r.sibling);
    expect(r.codes).toEqual(["P0002", "P0002"]);
    expect(r.written).toEqual([]);
  });

  it("rejects data_use, unknown scopes and decisions, and long wording labels (22023)", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const bad = [
        change(portal.id, child, "data_use", "withdrawn"),
        change(portal.id, child, "marketing", "withdrawn"),
        change(portal.id, child, "messages", "maybe"),
        change(portal.id, child, "messages", "granted", null, "x".repeat(65)),
        sql`select * from app_portal_change_consent(${portal.id}, null, 'messages', 'withdrawn', null, null)`,
      ];
      const codes: string[] = [];
      for (const q of bad) codes.push((await failsHere(tx, q)).code);
      return codes;
    });
    expect(r).toEqual(Array(5).fill("22023"));
  });

  it("the app's anonymous context still cannot insert consent rows directly", async () => {
    const err = await pgError(
      inRolledBack(anon(), (tx) =>
        tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_portal_account_id)
                       values (${A.id}, ${child}, ${guardianId}, 'messages', 'withdrawn', 'portal', ${portal.id})`),
      ),
    );
    expect(err.message).toMatch(/row-level security/);
  });
});

describe("app_portal_change_consent: an adult student for themselves (#175)", () => {
  it("withdraws and grants messages for themselves (no guardian on the row); a minor's own account cannot", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      const adultAcc = await studentAccount(tx, unlinked.id, ADULT_DOB);
      await setRequestContext(tx, anon());
      const self = await rows<SettingsRow>(tx, settings(adultAcc));
      const [w] = await rows<Changed>(tx, change(adultAcc, unlinked.id, "messages", "withdrawn"));
      const someoneElse = await failsHere(tx, change(adultAcc, child, "messages", "withdrawn"));
      const stored = await portalRows(tx);
      // A minor with their own account (portal granted by the parent) cannot decide.
      const minorAcc = await studentAccount(tx, child, MINOR_DOB);
      await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id)
                           values (${A.id}, ${child}, ${guardianId}, 'portal', 'granted', 'staff', ${ctx("owner").userId})`);
      await setRequestContext(tx, anon());
      const minorSelf = await rows<SettingsRow>(tx, settings(minorAcc));
      const minor = await failsHere(tx, change(minorAcc, child, "messages", "withdrawn"));
      return { self, w, someoneElse: someoneElse.code, stored, minorSelf, minor: minor.code };
    });
    expect(r.self).toHaveLength(1);
    expect(r.self[0]).toMatchObject({ student_id: unlinked.id, is_self: true, is_adult: true, can_change: true, visible: true });
    expect(r.w).toMatchObject({ changed: true, guardian_id: null, decision: "withdrawn" });
    expect(r.someoneElse).toBe("P0002");
    expect(r.stored).toEqual([
      { student_id: unlinked.id, guardian_id: null, scope: "messages", decision: "withdrawn", recorded_by_portal_account_id: expect.any(String), note: null },
    ]);
    expect(r.minorSelf[0]).toMatchObject({ is_self: true, is_adult: false, can_change: false });
    expect(r.minor).toBe("P0002");
  });

  it("an adult's own portal withdrawal ends their access (and their parents'); a parent's old withdrawal does not lock an adult out", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      // The seeded child, now an adult with their own account; the parent had withdrawn the portal while a minor.
      const acc = await studentAccount(tx, child, ADULT_DOB);
      await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id, occurred_at, note)
                           values (${A.id}, ${child}, ${guardianId}, 'portal', 'withdrawn', 'staff', ${ctx("owner").userId}, now() - interval '1 day', ${NOTE})`);
      await setRequestContext(tx, anon());
      const parentsOld = await visibleIds(tx, acc);
      // The adult grants (parents see the child again), then withdraws.
      await tx.execute(change(acc, child, "portal", "granted"));
      const parentAfterGrant = await visibleIds(tx, portal.id);
      const [w] = await rows<Changed>(tx, change(acc, child, "portal", "withdrawn", true));
      return { parentsOld, parentAfterGrant, w, own: await visibleIds(tx, acc), parent: await visibleIds(tx, portal.id) };
    });
    expect(r.parentsOld).toEqual([child]);
    expect(r.parentAfterGrant).toContain(child);
    expect(r.w).toMatchObject({ changed: true, remaining: 0 });
    expect(r.own).toEqual([]);
    expect(r.parent).not.toContain(child);
  });
});

describe("consent_record: staff notes (#175: staff cannot withdraw for a family without a note)", () => {
  const staffRow = (role: StaffRole, decision: string, note: string | null, scope = "messages", studentId = child) =>
    sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id, note)
        values (${A.id}, ${studentId}, ${guardianId}, ${scope}, ${decision}, 'staff', ${ctx(role).userId}, ${note}) returning id`;

  it("refuses a staff withdrawal without a note and accepts it with one", async () => {
    const r = await inRolledBack(ctx("owner"), async (tx) => {
      const missing = await failsHere(tx, staffRow("owner", "withdrawn", null));
      const blank = await failsHere(tx, staffRow("owner", "withdrawn", "   "));
      const tooLong = await failsHere(tx, staffRow("owner", "withdrawn", "x".repeat(501)));
      const ok = await rows(tx, staffRow("owner", "withdrawn", NOTE));
      // A staff grant after a staff withdrawal needs no note.
      const grant = await rows(tx, staffRow("owner", "granted", null));
      return { missing, blank, tooLong, ok: ok.length, grant: grant.length };
    });
    expect(r.missing).toMatchObject({ code: "23514", constraint: "consent_record_staff_note_required" });
    expect(r.blank).toMatchObject({ code: "23514", constraint: "consent_record_note_check" });
    expect(r.tooLong).toMatchObject({ code: "23514", constraint: "consent_record_note_check" });
    expect(r).toMatchObject({ ok: 1, grant: 1 });
  });

  it("a staff grant that reverses a withdrawal made in the portal needs a note", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      await ages(tx, { [child]: MINOR_DOB });
      await setRequestContext(tx, anon());
      await tx.execute(change(portal.id, child, "messages", "withdrawn"));
      await setRequestContext(tx, ctx("owner"));
      const withoutNote = await failsHere(tx, staffRow("owner", "granted", null));
      const withNote = await rows(tx, staffRow("owner", "granted", NOTE));
      return { withoutNote, withNote: withNote.length };
    });
    expect(r.withoutNote).toMatchObject({ code: "23514", constraint: "consent_record_staff_note_required" });
    expect(r.withNote).toBe(1);
  });

  it("a note is for staff rows only", async () => {
    const err = await pgError(
      owner.begin(async (tx) => {
        await tx`select set_config('app.tenant_id', ${A.id}, true)`;
        await tx`alter table consent_record no force row level security`;
        await tx`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_portal_account_id, note)
                 values (${A.id}, ${child}, ${guardianId}, 'messages', 'withdrawn', 'portal', ${portal.id}, ${NOTE})`;
      }),
    );
    expect(err.message).toMatch(/consent_record_note_check/);
  });

  it("staff of the student's branch read the portal withdrawal; teachers, HR and other centers read nothing", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      await ages(tx, { [child]: MINOR_DOB });
      await setRequestContext(tx, anon());
      await tx.execute(change(portal.id, child, "messages", "withdrawn"));
      const read = async (c: RequestContext) => {
        await setRequestContext(tx, c);
        return (await rows<{ n: number }>(tx, sql`select count(*)::int as n from consent_record where source = 'portal' and student_id = ${child} and occurred_at = now()`))[0].n;
      };
      return { owner: await read(ctx("owner")), teacher: await read(ctx("teacher")), hr: await read(ctx("hr")), other: await read(ctx("owner", B)) };
    });
    expect(r).toEqual({ owner: 1, teacher: 0, hr: 0, other: 0 });
  });
});

describe("audit: consent.withdrawn", () => {
  it("is written by the anonymous actor with ids and flags only (the seeded parent's only child: no access remains)", async () => {
    const r = await inRolledBack(anon(), async (tx) => {
      await ages(tx, { [child]: MINOR_DOB });
      await setRequestContext(tx, anon());
      const [w] = await rows<Changed>(tx, change(portal.id, child, "portal", "withdrawn", true));
      await writeAudit(tx, {
        action: "consent.withdrawn",
        entityType: "student",
        entityId: w.student_id,
        metadata: { scope: "portal", source: "portal", guardianId: w.guardian_id, selfDecided: false, explained: false, accessRemains: w.remaining > 0 },
      });
      return rows<{ actor_type: string; data: Record<string, unknown> }>(
        tx,
        sql`select actor_type, data from audit_log where action = 'consent.withdrawn' and entity_id = ${child} order by id desc limit 1`,
      );
    });
    expect(r).toEqual([
      { actor_type: "anonymous", data: { scope: "portal", source: "portal", guardianId, selfDecided: false, explained: false, accessRemains: false } },
    ]);
  });
});

describe("rollback of 0154 (drizzle/down/0154_consent_withdrawal.sql)", () => {
  async function ownerRolledBack<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T | Error> {
    let out: T | Error = new Error("not run");
    try {
      await owner.begin(async (tx) => {
        await tx`select set_config('app.tenant_id', ${A.id}, true)`;
        try {
          out = await fn(tx);
        } catch (e) {
          out = e as Error;
        }
        throw new Rollback();
      });
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
    return out;
  }
  const state = async (tx: postgres.TransactionSql) => ({
    functions: (await tx`select count(*)::int as n from pg_proc where proname in
                         ('app_portal_consent_settings', 'app_portal_change_consent', 'app_portal_consent_holder', 'consent_record_staff_note')`)[0].n,
    note: (await tx`select count(*)::int as n from information_schema.columns where table_name = 'consent_record' and column_name = 'note'`)[0].n,
    action: ((await tx`select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'audit_log_action_check'`)[0].d as string).includes("consent.withdrawn"),
    adultRule: ((await tx`select prosrc from pg_proc where proname = 'app_portal_eligible_students'`)[0].prosrc as string).includes("0154"),
    policy: ((await tx`select with_check from pg_policies where tablename = 'consent_record' and policyname = 'consent_record_owner_insert'`)[0].with_check as string).includes("'student'"),
  });

  it("refuses while a staff note, a student's own portal row or a consent.withdrawn entry exists", async () => {
    const setup = async (tx: postgres.TransactionSql, what: "note" | "self" | "audit") => {
      await tx`alter table consent_record no force row level security`;
      await tx`alter table audit_log no force row level security`;
      await tx`alter table portal_account no force row level security`;
      if (what === "note") {
        await tx`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, recorded_by_user_id, note)
                 values (${A.id}, ${child}, ${guardianId}, 'messages', 'withdrawn', 'staff', ${ctx("owner").userId}, ${NOTE})`;
      } else if (what === "self") {
        const [acc] = await tx<{ id: string }[]>`insert into portal_account (tenant_id, kind, student_id, phone)
                                                values (${A.id}, 'student', ${unlinked.id}, null) returning id`;
        await tx`insert into consent_record (tenant_id, student_id, scope, decision, source, recorded_by_portal_account_id)
                 values (${A.id}, ${unlinked.id}, 'messages', 'withdrawn', 'portal', ${acc.id})`;
      } else {
        await tx`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id)
                 values (${A.id}, 'anonymous', 'consent.withdrawn', 'student', ${randomUUID()})`;
      }
      await tx`alter table consent_record force row level security`;
      await tx`alter table audit_log force row level security`;
      await tx`alter table portal_account force row level security`;
    };
    const msgs: string[] = [];
    for (const what of ["note", "self", "audit"] as const) {
      const err = await ownerRolledBack(async (tx) => {
        await tx.unsafe(CLEAR_0154);
        await setup(tx, what);
        await tx.unsafe(DOWN_0154);
        return "ran";
      });
      msgs.push((err as Error).message);
    }
    expect(msgs[0]).toMatch(/staff note exist; .* before rolling back 0154/);
    expect(msgs[1]).toMatch(/written by students for themselves exist/);
    expect(msgs[2]).toMatch(/audit_log has consent.withdrawn entries/);
  });

  it("restores 0153's state and the up file re-applies it", async () => {
    const out = await ownerRolledBack(async (tx) => {
      const before = await state(tx);
      await dropAuditRowsOutside(tx, DOWN_0154);
      await tx.unsafe(ROLLBACK_0154);
      const down = await state(tx);
      await tx.unsafe(REAPPLY_0154);
      return { before, down, up: await state(tx) };
    });
    if (out instanceof Error) throw out;
    expect(out.before).toEqual({ functions: 4, note: 1, action: true, adultRule: true, policy: true });
    expect(out.down).toEqual({ functions: 0, note: 0, action: false, adultRule: false, policy: false });
    expect(out.up).toEqual(out.before);
    expect(REAPPLY_0154).toBe(`${UP_0154}\n${REAPPLY_0155}`);
  });
});

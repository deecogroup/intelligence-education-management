// Merged records as targets (issue #493, drizzle/0159_merged_record_targets.sql; defaults row 403):
// no new row may name a merged student or parent. The race: two connections, a merge holds the
// record, a row naming it waits and is refused once the merge commits (and is written when the merge
// rolls back; a row written first is moved by the merge). Each insert path refused outside the race,
// for writers that cannot see the student or parent themselves too (teacher, jobs). The catalog: a new
// table with a foreign key to student or guardian needs the trigger or an exemption here. Rollback.
// The race cases COMMIT fake records and remove them through the owner role afterwards.
import { randomInt, randomUUID } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0157, ROLLBACK_0157 } from "./rollback-0157";
import { REAPPLY_0159, ROLLBACK_0159 } from "./rollback-0159";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const ALL_BRANCHES = A.branches.map((b) => b.id);
const staff = (role: StaffRole): RequestContext => {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? ALL_BRANCHES : u.branchIds };
};
/** The seeded salesperson, working at branch 1 here. */
const sales = (): RequestContext => ({ ...staff("sales"), branchIds: [B1] }) as RequestContext;
const system = (): RequestContext => ({ tenantId: A.id, actorType: "system", userId: null, role: null, branchIds: ALL_BRANCHES });

let app: { db: Db; close: () => Promise<void> };
let owner: ReturnType<typeof postgres>;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
});
afterAll(async () => {
  await app?.close();
  await owner?.end({ timeout: 5 });
});

type PgFailure = { code?: string; constraint?: string; detail?: string };
function failure(e: unknown): PgFailure {
  type E = { code?: string; constraint_name?: string; detail?: string };
  const c = ((e as { cause?: E }).cause ?? e) as E;
  return { code: c.code, constraint: c.constraint_name, detail: c.detail };
}
const rows = async <T,>(tx: Tx, q: SQL) => (await tx.execute(q)) as unknown as T[];
const one = async <T,>(tx: Tx, q: SQL) => (await rows<T>(tx, q))[0];
/** A statement that touched no row proves nothing: fail instead of reporting "ok". */
async function touch(tx: Tx, q: SQL) {
  const res = (await tx.execute(q)) as unknown as { count: number };
  if (res.count === 0) throw new Error("the statement touched no row");
}
/** Runs the statement in a savepoint; its failure, or "ok" (the savepoint is kept). */
async function attempt(tx: Tx, q: SQL, run: (tx: Tx, q: SQL) => Promise<unknown> = touch): Promise<PgFailure | "ok"> {
  try {
    await tx.transaction(async (sp) => {
      await run(sp, q);
    });
    return "ok";
  } catch (e) {
    return failure(e);
  }
}
class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}

const STUDENT_REFUSED = { code: "23514", constraint: "student_merged_target" };
const GUARDIAN_REFUSED = { code: "23514", constraint: "guardian_merged_target" };

const fakePhone = () => `09${String(randomInt(0, 100_000_000)).padStart(8, "0")}`;
async function newStudent(tx: Tx, branchId = B1, status = "enrolled"): Promise<string> {
  const id = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, date_of_birth)
                       values (${id}, ${A.id}, ${branchId}, ${"MT-" + id.slice(0, 8)}, ${status}, 'Học viên gộp (FAKE)', '2016-05-01')`);
  return id;
}
async function newGuardian(tx: Tx): Promise<string> {
  return (await one<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ huynh gộp (FAKE)', ${fakePhone()}) returning id`)).id;
}
const mergeStudentsSql = (keep: string, merge: string) => sql`select * from app_merge_students(${keep}::uuid, ${merge}::uuid, 1, 1, '{}'::jsonb)`;
const mergeParentsSql = (keep: string, merge: string) => sql`select * from app_merge_parents(${keep}::uuid, ${merge}::uuid, 1, 1, '{"phone":"kept"}'::jsonb)`;

const COURSE = A.records.courses.find((c) => c.branchIds.includes(B1))!.id;
const linkSql = (s: string, g: string) =>
  sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${s}, ${g}, 'mother')`;
const enrolSql = (s: string) => sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, status)
                                    values (${A.id}, ${B1}, ${s}, ${COURSE}, '2027-03-01', 24, 'active')`;
const messageSql = (s: string, g: string | null, related = s) =>
  sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
      values (${A.id}, ${B1}, ${g ? "consent_request" : "homework_reminder"}, ${g ? "guardian" : "student"}, ${s}, ${g}, ${g ? "student" : "exercise"}, ${related})`;
const absenceSql = (s: string) => sql`insert into absence_report (tenant_id, branch_id, student_id, from_date, to_date, reason, source)
                                      values (${A.id}, ${B1}, ${s}, '2027-03-01', '2027-03-02', 'Ốm (FAKE)', 'staff')`;
const waitingSql = (s: string) => sql`insert into waiting_list_entry (tenant_id, branch_id, class_id, student_id)
                                      select ${A.id}, ${B1}, c.id, ${s} from class c where c.branch_id = ${B1} order by c.id limit 1`;
const parentAccountSql = (g: string) =>
  sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${g}, ${fakePhone()})`;
const accountLinkSql = (s: string, g: string) => sql`insert into portal_account_student (tenant_id, portal_account_id, student_id)
                                                     select ${A.id}, a.id, ${s} from portal_account a where a.guardian_id = ${g}`;
/** A trial place in the first class of branch 1, and a message about a session of that class (any role may file it). */
const trialSql = (s: string) => sql`insert into class_enrolment (tenant_id, branch_id, class_id, student_id, joined_on, left_on, tag)
                                    select ${A.id}, ${B1}, c.id, ${s}, '2027-03-01', '2027-03-01', 'trial' from class c
                                     where c.branch_id = ${B1} and exists (select 1 from class_session x where x.class_id = c.id) order by c.id limit 1`;
const sessionMessageSql = (s: string, by: string | null) =>
  sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, related_type, related_id, requested_by)
      select ${A.id}, ${B1}, 'makeup_confirmation', 'student', ${s}, 'class_session', cs.id, ${by} from class_session cs
       where cs.class_id = (select c.id from class c where c.branch_id = ${B1} and exists (select 1 from class_session x where x.class_id = c.id) order by c.id limit 1)
       order by cs.id limit 1`;

describe("a row racing a merge (two connections)", () => {
  type Pair = { s1: string; s2: string; g1: string; g2: string; child: string };
  const made: Pair[] = [];

  /** Two students (the second with a trial place, and a parent with a portal login) and two parents of the same child, committed. */
  async function committedPair(): Promise<Pair> {
    const p = await withTenant(
      staff("owner"),
      async (tx) => {
        const child = await newStudent(tx);
        const [s1, s2] = [await newStudent(tx), await newStudent(tx)];
        const [g1, g2] = [await newGuardian(tx), await newGuardian(tx)];
        for (const g of [g1, g2]) await tx.execute(linkSql(child, g));
        await tx.execute(trialSql(s2));
        await tx.execute(linkSql(s2, g1));
        await tx.execute(parentAccountSql(g1));
        return { s1, s2, g1, g2, child };
      },
      app.db,
    );
    made.push(p);
    return p;
  }

  afterEach(async () => {
    const students = made.flatMap((p) => [p.s1, p.s2, p.child]);
    const guardians = made.flatMap((p) => [p.g1, p.g2]);
    made.length = 0;
    await owner.begin(async (tx) => {
      const tables = ["message", "enrolment", "waiting_list_entry", "absence_report", "class_enrolment", "portal_account_student", "student_guardian", "portal_account", "record_merge", "student", "guardian"];
      for (const t of tables) await tx.unsafe(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
      for (const t of ["message", "enrolment", "waiting_list_entry", "absence_report", "class_enrolment", "portal_account_student", "student_guardian"]) {
        await tx.unsafe(`DELETE FROM ${t} WHERE student_id = ANY($1::uuid[])`, [students]);
      }
      await tx`delete from portal_account where guardian_id = any(${guardians}::uuid[])`;
      await tx`delete from record_merge where merged_student_id = any(${students}::uuid[]) or merged_guardian_id = any(${guardians}::uuid[])`;
      await tx`delete from student where merged_into_id = any(${students}::uuid[])`;
      await tx`delete from student where id = any(${students}::uuid[])`;
      await tx`delete from guardian where merged_into_id = any(${guardians}::uuid[])`;
      await tx`delete from guardian where id = any(${guardians}::uuid[])`;
      for (const t of tables) await tx.unsafe(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
    });
  });

  const pid = async (tx: Tx) => (await one<{ pid: number }>(tx, sql`select pg_backend_pid() as pid`)).pid;
  /** Resolves once `blocked` waits for a lock `by` holds; fails the test if it never does. */
  async function waitsFor(blocked: number, by: number) {
    for (let i = 0; i < 200; i++) {
      const [r] = await owner`select ${by} = any(pg_blocking_pids(${blocked})) as waits`;
      if (r.waits) return;
      await new Promise((res) => setTimeout(res, 25));
    }
    throw new Error("the second transaction never waited for the first");
  }

  /** `first` runs in one open transaction, `second` in another; once it waits, the first ends. */
  async function race(first: { ctx: RequestContext; q: SQL; end: "commit" | "rollback" }, second: { ctx: RequestContext; q: SQL }): Promise<PgFailure | "ok"> {
    let result!: Promise<PgFailure | "ok">;
    await withTenant(
      first.ctx,
      async (tx) => {
        const by = await pid(tx);
        await tx.execute(first.q);
        let started!: (p: number) => void;
        const secondPid = new Promise<number>((r) => (started = r));
        result = withTenant(
          second.ctx,
          async (tx2) => {
            started(await pid(tx2));
            await touch(tx2, second.q);
          },
          app.db,
        ).then(
          () => "ok" as const,
          (e) => failure(e),
        );
        await waitsFor(await secondPid, by);
        if (first.end === "rollback") throw new Rollback();
      },
      app.db,
    ).catch((e) => {
      if (!(e instanceof Rollback)) throw e;
    });
    return result;
  }

  const STUDENT_RACES: [string, () => RequestContext, (p: Pair) => SQL][] = [
    ["enrolment (branch manager)", () => staff("branch_manager"), (p) => enrolSql(p.s2)],
    ["parent link (sales)", sales, (p) => linkSql(p.s2, p.g2)],
    ["waiting list entry (sales)", sales, (p) => waitingSql(p.s2)],
    ["absence report (branch manager)", () => staff("branch_manager"), (p) => absenceSql(p.s2)],
    ["queued message (job)", system, (p) => messageSql(p.s2, null)],
    ["portal login's child (branch manager)", () => staff("branch_manager"), (p) => accountLinkSql(p.s2, p.g1)],
    // Reads no student row itself: the check must not pass because the row is hidden.
    ["queued message (teacher)", () => staff("teacher"), (p) => sessionMessageSql(p.s2, staff("teacher").userId)],
  ];
  it.each(STUDENT_RACES)("%s: waits for the student merge and is refused once it commits", async (_n, ctx, q) => {
    const p = await committedPair();
    const r = await race({ ctx: staff("owner"), q: mergeStudentsSql(p.s1, p.s2), end: "commit" }, { ctx: ctx(), q: q(p) });
    expect(r).toMatchObject(STUDENT_REFUSED);
  });

  const GUARDIAN_RACES: [string, () => RequestContext, (p: Pair) => SQL][] = [
    ["parent link (branch manager)", () => staff("branch_manager"), (p) => linkSql(p.s1, p.g2)],
    ["queued message to the parent (job)", system, (p) => messageSql(p.child, p.g2)],
  ];
  it.each(GUARDIAN_RACES)("%s: waits for the parent merge and is refused once it commits", async (_n, ctx, q) => {
    const p = await committedPair();
    const r = await race({ ctx: staff("owner"), q: mergeParentsSql(p.g1, p.g2), end: "commit" }, { ctx: ctx(), q: q(p) });
    expect(r).toMatchObject(GUARDIAN_REFUSED);
  });

  it("the merge rolls back: the waiting enrolment is written", async () => {
    const p = await committedPair();
    const r = await race({ ctx: staff("owner"), q: mergeStudentsSql(p.s1, p.s2), end: "rollback" }, { ctx: staff("branch_manager"), q: enrolSql(p.s2) });
    expect(r).toBe("ok");
  });

  it("the enrolment comes first: the merge waits and moves it to the kept student", async () => {
    const p = await committedPair();
    const r = await race({ ctx: staff("branch_manager"), q: enrolSql(p.s2), end: "commit" }, { ctx: staff("owner"), q: mergeStudentsSql(p.s1, p.s2) });
    expect(r).toBe("ok");
    const on = await inRollback(staff("owner"), (tx) => rows<{ student_id: string }>(tx, sql`select student_id from enrolment where student_id in (${p.s1}, ${p.s2})`));
    expect(on).toEqual([{ student_id: p.s1 }]);
  });
});

describe("each insert path, outside the race", () => {
  /** Merged and kept students (leads, so every path is open to them) and parents, in one transaction. */
  async function merged(tx: Tx) {
    const [s1, s2, child] = [await newStudent(tx, B1, "lead"), await newStudent(tx, B1, "lead"), await newStudent(tx)];
    const [g1, g2] = [await newGuardian(tx), await newGuardian(tx)];
    for (const g of [g1, g2]) await tx.execute(linkSql(child, g));
    await tx.execute(mergeStudentsSql(s1, s2));
    await tx.execute(mergeParentsSql(g1, g2));
    return { kept: s1, merged: s2, keptParent: g1, mergedParent: g2, child };
  }
  type M = Awaited<ReturnType<typeof merged>>;

  const consentSql = (s: string) => sql`insert into consent_record (tenant_id, student_id, scope, decision, source, recorded_by_user_id)
                                        values (${A.id}, ${s}, 'messages', 'granted', 'staff', ${staff("owner").userId})`;
  const leadSql = (s: string) => sql`insert into lead (tenant_id, student_id, branch_id) values (${A.id}, ${s}, ${B1})`;
  const assessmentSql = (s: string) => sql`insert into assessment (tenant_id, branch_id, student_id, kind, assessed_on, level, entered_by)
                                           values (${A.id}, ${B1}, ${s}, 'placement', '2026-01-05', 'A1', ${staff("owner").userId})`;
  const accountSql = (s: string) => sql`insert into portal_account (tenant_id, kind, student_id, phone) values (${A.id}, 'student', ${s}, ${fakePhone()})`;
  const conversationSql = (g: string, s: string | null) => sql`insert into absence_conversation (tenant_id, guardian_id, student_id, channel) values (${A.id}, ${g}, ${s}, 'zalo')`;
  const inboundSql = (g: string) => sql`insert into inbound_message (tenant_id, channel, external_id, sender_phone, matched_guardian_id, body, received_at)
                                        values (${A.id}, 'zalo', ${randomUUID()}, ${fakePhone()}, ${g}, 'Tin nhắn (FAKE)', now())`;

  const STUDENT_PATHS: [string, () => RequestContext, (s: string, m: M) => SQL][] = [
    ["enrolment", () => staff("owner"), (s) => enrolSql(s)],
    ["student_guardian", () => staff("owner"), (s, m) => linkSql(s, m.keptParent)],
    ["class_enrolment (trial)", () => staff("owner"), (s) => trialSql(s)],
    ["waiting_list_entry", sales, (s) => waitingSql(s)],
    ["absence_report", () => staff("branch_manager"), (s) => absenceSql(s)],
    ["message (job)", system, (s) => messageSql(s, null)],
    ["consent_record", () => staff("owner"), (s) => consentSql(s)],
    ["lead", sales, (s) => leadSql(s)],
    ["assessment", () => staff("owner"), (s) => assessmentSql(s)],
    ["portal_account", () => staff("owner"), (s) => accountSql(s)],
    ["absence_conversation (job)", system, (s, m) => conversationSql(m.keptParent, s)],
  ];
  it.each(STUDENT_PATHS)("%s: refused for a merged student, written for the kept one", async (n, ctx, q) => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const m = await merged(tx);
      // The job names children of the parent only (0187).
      if (n.startsWith("absence_conversation")) await tx.execute(linkSql(m.kept, m.keptParent));
      await setRequestContext(tx, ctx());
      return { merged: await attempt(tx, q(m.merged, m)), kept: await attempt(tx, q(m.kept, m)) };
    });
    expect(out.merged).toMatchObject(STUDENT_REFUSED);
    expect(out.kept).toBe("ok");
    // The kept record is not named to the caller.
    expect((out.merged as PgFailure).detail ?? "").toBe("");
  });

  const GUARDIAN_PATHS: [string, () => RequestContext, (g: string, m: M) => SQL][] = [
    ["student_guardian", () => staff("owner"), (g, m) => linkSql(m.kept, g)],
    ["portal_account", () => staff("owner"), (g) => parentAccountSql(g)],
    ["message (job)", system, (g, m) => messageSql(m.child, g)],
    ["absence_conversation (job)", system, (g) => conversationSql(g, null)],
    ["inbound_message (job)", system, (g) => inboundSql(g)],
    [
      "referral",
      () => staff("owner"),
      (g, m) => sql`insert into referral (tenant_id, branch_id, student_id, referring_guardian_id) values (${A.id}, ${B1}, ${m.kept}, ${g})`,
    ],
  ];
  it.each(GUARDIAN_PATHS)("%s: refused for a merged parent, written for the kept one", async (n, ctx, q) => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const m = await merged(tx);
      if (n === "referral") await tx.execute(leadSql(m.kept));
      await setRequestContext(tx, ctx());
      return { merged: await attempt(tx, q(m.mergedParent, m)), kept: await attempt(tx, q(m.keptParent, m)) };
    });
    // A merged parent has no child left, so the message policy refuses it before the trigger does.
    expect(out.merged).toMatchObject(n === "message (job)" ? { code: "42501" } : GUARDIAN_REFUSED);
    expect(out.kept).toBe("ok");
  });

  it("changing a row to name a merged record is refused too; other changes of a row left on it are not", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const [s1, s2] = [await newStudent(tx), await newStudent(tx)];
      const [g1, g2] = [await newGuardian(tx), await newGuardian(tx)];
      const child = await newStudent(tx);
      for (const g of [g1, g2]) await tx.execute(linkSql(child, g));
      await tx.execute(linkSql(s1, g1));
      for (const s of [s1, s2]) await tx.execute(accountSql(s));
      const conv = await (async () => {
        await setRequestContext(tx, system());
        const r = await one<{ id: string }>(tx, sql`${conversationSql(g1, null)} returning id`);
        await setRequestContext(tx, staff("owner"));
        return r.id;
      })();
      await tx.execute(mergeStudentsSql(s1, s2));
      await tx.execute(mergeParentsSql(g1, g2));
      // The AI worker fills in the child (held to the parent's children, like staff).
      await setRequestContext(tx, system());
      const conversation = await attempt(tx, sql`update absence_conversation set student_id = ${s2} where id = ${conv}`);
      const conversationKept = await attempt(tx, sql`update absence_conversation set student_id = ${s1} where id = ${conv}`);
      await setRequestContext(tx, staff("owner"));
      return {
        conversation,
        conversationKept,
        // The merged student's own login was closed and stays on the merged record.
        closedAccount: await attempt(tx, sql`update portal_account set student_id = student_id, version = version + 1 where student_id = ${s2}`),
        closedRows: (await rows(tx, sql`select 1 from portal_account where student_id = ${s2}`)).length,
      };
    });
    expect(out.conversation).toMatchObject(STUDENT_REFUSED);
    expect(out).toMatchObject({ conversationKept: "ok", closedAccount: "ok", closedRows: 1 });
  });

  it.each([
    ["teacher", () => staff("teacher")],
    ["job", system],
  ] as const)("the check puts the writer's own context back (%s)", async (_n, ctx) => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const s = await newStudent(tx);
      await tx.execute(trialSql(s));
      const c = ctx();
      await setRequestContext(tx, c);
      const settings = sql`select current_setting('app.tenant_id') t, current_setting('app.actor_type') a, current_setting('app.user_id') u,
                                  current_setting('app.role') r, current_setting('app.branch_ids') b`;
      const before = await one(tx, settings);
      const write = await attempt(tx, sessionMessageSql(s, c.userId ?? null));
      return { before, write, after: await one(tx, settings) };
    });
    expect(out.write).toBe("ok");
    expect(out.after).toEqual(out.before);
  });

  it("row security answers first: a writer who may not write the row gets 42501, merged or not", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const [k, m] = [await newStudent(tx, B2), await newStudent(tx, B2)];
      await tx.execute(mergeStudentsSql(k, m));
      const own = await merged(tx);
      await setRequestContext(tx, staff("branch_manager"));
      const elsewhere = (s: string) => sql`insert into absence_report (tenant_id, branch_id, student_id, from_date, to_date, reason, source)
                                           values (${A.id}, ${B2}, ${s}, '2027-03-01', '2027-03-02', 'Ốm (FAKE)', 'staff')`;
      const otherBranch = { merged: await attempt(tx, elsewhere(m)), kept: await attempt(tx, elsewhere(k)) };
      await setRequestContext(tx, staff("accountant"));
      const noWrite = { merged: await attempt(tx, absenceSql(own.merged)), kept: await attempt(tx, absenceSql(own.kept)) };
      return { otherBranch, noWrite };
    });
    expect(staff("branch_manager").branchIds).not.toContain(B2);
    for (const r of [out.otherBranch.merged, out.otherBranch.kept, out.noWrite.merged, out.noWrite.kept]) expect(r).toMatchObject({ code: "42501" });
  });

  it("a duplicate message skipped by ON CONFLICT DO NOTHING is not refused", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const [k, m] = [await newStudent(tx), await newStudent(tx)];
      const related = randomUUID();
      await setRequestContext(tx, system());
      // Same occasion for both: the merged student's copy stays on the merged record.
      for (const s of [k, m]) await tx.execute(messageSql(s, null, related));
      await setRequestContext(tx, staff("owner"));
      await tx.execute(mergeStudentsSql(k, m));
      await setRequestContext(tx, system());
      return { again: await attempt(tx, sql`${messageSql(m, null, related)} on conflict do nothing`, (t, q) => t.execute(q)), fresh: await attempt(tx, sql`${messageSql(m, null)} on conflict do nothing`) };
    });
    expect(out.again).toBe("ok");
    expect(out.fresh).toMatchObject(STUDENT_REFUSED);
  });
});

describe("the catalog", () => {
  /** Foreign keys to student or guardian without the trigger, and why. */
  const EXEMPT: Record<string, string> = {
    student: "the merge's own pointer (student_merge_guard)",
    guardian: "the merge's own pointer (guardian_merge_guard)",
    record_merge: "the merge log",
    import_row: "history of the import that made the merged record",
    student_former_branch: "history of the merged record",
    student_leaving: "history of the merged record",
  };

  it("every table with a foreign key to student or guardian refuses merged records, or is exempt", async () => {
    const got = await owner<{ t: string; trg: boolean }[]>`
      select c.conrelid::regclass::text as t,
             exists (select 1 from pg_trigger g where g.tgrelid = c.conrelid and g.tgfoid = 'app_refuse_merged_record'::regproc
                        and g.tgenabled = 'O' and g.tgtype & 4 = 4) as trg
        from pg_constraint c where c.contype = 'f' and c.confrelid in ('student'::regclass, 'guardian'::regclass)
       group by c.conrelid order by 1`;
    expect(got.filter((r) => !r.trg).map((r) => r.t).sort()).toEqual(Object.keys(EXEMPT).sort());
  });

  it("every other table with a student_id reaches the student through a parent row's key", async () => {
    const got = await owner<{ t: string; via: boolean }[]>`
      select a.attrelid::regclass::text as t,
             exists (select 1 from pg_constraint c where c.contype = 'f' and c.conrelid = a.attrelid and a.attnum = any(c.conkey)) as via
        from pg_attribute a join pg_class k on k.oid = a.attrelid and k.relkind = 'r' and k.relnamespace = 'public'::regnamespace
       where a.attname = 'student_id' and not a.attisdropped
         and not exists (select 1 from pg_constraint c where c.contype = 'f' and c.conrelid = a.attrelid and c.confrelid = 'student'::regclass)
       order by 1`;
    expect(got).toEqual(
      ["attendance", "follow_up_task", "lead_stage_event", "makeup_credit", "makeup_credit_withheld", "placement_test", "referral", "renewal"].map((t) => ({ t, via: true })),
    );
  });
});

describe("rollback of 0159", () => {
  it("restores 0153's function and two triggers; the up file and the chain through 0157 bring 0159 back", async () => {
    const state = async (tx: postgres.TransactionSql) => ({
      fn: (await tx`select prosecdef, prosrc like '%FOR KEY SHARE%' as locks from pg_proc where proname = 'app_refuse_merged_record'`)[0],
      triggers: (await tx`select pg_get_triggerdef(oid) as d from pg_trigger where tgfoid = 'app_refuse_merged_record'::regproc order by tgname`).map((r) => r.d as string),
    });
    let out!: Record<"before" | "down" | "up" | "chain", Awaited<ReturnType<typeof state>>>;
    await owner
      .begin(async (tx) => {
        const before = await state(tx);
        await tx.unsafe(ROLLBACK_0159);
        const down = await state(tx);
        await tx.unsafe(REAPPLY_0159);
        const up = await state(tx);
        await tx.unsafe(ROLLBACK_0157);
        await tx.unsafe(REAPPLY_0157);
        out = { before, down, up, chain: await state(tx) };
        throw new Rollback();
      })
      .catch((e) => {
        if (!(e instanceof Rollback)) throw e;
      });
    expect(out.before.fn).toEqual({ prosecdef: true, locks: true });
    expect(out.before.triggers).toHaveLength(16); // 14 of 0159, 1 of 0186, 1 of 0187
    expect(out.down.fn).toEqual({ prosecdef: false, locks: false });
    expect(out.down.triggers).toEqual(
      ["enrolment", "student_guardian"].map(
        (t) => `CREATE TRIGGER ${t}_merged_target BEFORE INSERT ON public.${t} FOR EACH ROW EXECUTE FUNCTION app_refuse_merged_record()`,
      ),
    );
    expect(out.up).toEqual(out.before);
    expect(out.chain).toEqual(out.before);
  });
});

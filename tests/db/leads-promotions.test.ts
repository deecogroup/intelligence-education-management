// Leads, lead sources and promotions, schema v3 part 4 (issue #75, drizzle/0051_leads_promotions.sql;
// defaults rows 6, 7, 36, 56, 58). Runs as the APP role (iem_app) against the seed
// (scripts/db/seed-data.mts): tenant A, the branch manager works at branch 1, sales at branch 2,
// accountant, HR and teacher at both. Seed: one lead per branch (branch 1 moved to placement test
// and unassigned, branch 2 assigned round-robin to the sales user), an active promotion at both
// branches that discounted four price decisions, and a branch-1 draft for the first course.
// Every case rolls back, except the concurrency case, which commits and removes its rows again
// as the owner role (row security lifted for that one transaction).
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext } from "@/db/context";
import { LEAD_SOURCE_KEYS, type StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { getTenantSettings } from "@/lib/settings/read";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { dropAuditRowsOutside } from "./audit-rollback";
import { DOWN_0056, ROLLBACK_0055 } from "./rollback-0055";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const g = A.records.growth;
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!.id;
const ctx = (role: StaffRole, branchIds?: string[]): RequestContext => ({
  tenantId: A.id,
  userId: user(role),
  role,
  branchIds: branchIds ?? (role === "owner" ? [B1, B2] : A.users.find((u) => u.role === role)!.branchIds),
});
const ALL_ROLES: StaffRole[] = ["owner", "branch_manager", "accountant", "hr", "sales", "teacher"];
const LEAD1 = g.leads.find((l) => l.branchId === B1)!.studentId;
const LEAD2 = g.leads.find((l) => l.branchId === B2)!.studentId;
const ACTIVE = g.promotions.find((p) => p.status === "active")!;
const DRAFT = g.promotions.find((p) => p.status === "draft")!;
/** Enrolled students without a lead row, per branch: new leads in these tests. */
const plain = (branchId: string) =>
  A.records.students.filter((s) => s.branchId === branchId && s.status === "enrolled" && s.importJobId === null);
const course0 = A.records.courses[0]; // offered at both branches

let app: { db: Db; close: () => Promise<void> };
let owner: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 3 });
  owner = createDb(process.env.DATABASE_OWNER_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
  await owner?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>, db?: Db): Promise<T> {
  let out: T | undefined;
  await withTenant(
    c,
    async (tx) => {
      out = await fn(tx);
      throw new Rollback();
    },
    db ?? app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}
async function rows<T = Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
type PgFailure = { code?: string; constraint?: string; message: string };
/** Runs `q` inside a savepoint (so the transaction goes on) and returns the Postgres error. */
async function fails(tx: Tx, q: ReturnType<typeof sql>): Promise<PgFailure> {
  try {
    await tx.transaction(async (sp) => {
      await sp.execute(q);
    });
  } catch (e) {
    const err = e as { message: string; code?: string; constraint_name?: string; cause?: { message: string; code?: string; constraint_name?: string } };
    const c = err.cause ?? err;
    return { code: c.code, constraint: c.constraint_name, message: c.message };
  }
  throw new Error("expected the statement to fail");
}
const RLS = { code: "42501", message: expect.stringMatching(/row-level security/) };

const insertLead = (studentId: string, branchId: string, extra: { assignee?: string | null; stage?: string; lostReason?: string } = {}) =>
  sql`insert into lead (tenant_id, student_id, branch_id, assigned_user_id, stage, lost_reason)
      values (${A.id}, ${studentId}, ${branchId}, ${extra.assignee ?? null}, ${extra.stage ?? "enquiry"}, ${extra.lostReason ?? null})`;
const move = (studentId: string, stage: string, reason: string | null = null, note: string | null = null) =>
  sql`select app_lead_move(${studentId}::uuid, ${stage}, ${reason}::text, ${note}::text) as id`;
const assign = (studentId: string, userId: string | null, note: string | null = null) =>
  sql`select app_lead_assign(${studentId}::uuid, ${userId}::uuid, ${note}::text) as id`;
const roundRobin = (studentId: string) => sql`select app_lead_assign_round_robin(${studentId}::uuid) as user_id`;
const events = (tx: Tx, studentId: string) =>
  rows<{ kind: string; from_stage: string | null; to_stage: string | null; lost_reason: string | null; from_user_id: string | null; to_user_id: string | null; by_user_id: string | null; note: string | null }>(
    tx,
    sql`select kind, from_stage, to_stage, lost_reason, from_user_id, to_user_id, by_user_id, note
          from lead_stage_event where student_id = ${studentId} order by occurred_at`,
  );
const count = async (tx: Tx, table: string) =>
  Number((await rows<{ n: string }>(tx, sql`select count(*) as n from ${sql.identifier(table)}`))[0].n);

// ===== Lead sources ================================================================================

describe("lead_source (defaults row 58)", () => {
  it("every center has the built-in sources, also a center created later (trigger)", async () => {
    const seeded = await inRollback(ctx("owner"), (tx) =>
      rows<{ system_key: string }>(tx, sql`select system_key from lead_source order by sort_order`),
    );
    expect(seeded.map((r) => r.system_key)).toEqual([...LEAD_SOURCE_KEYS]);
    const fresh = "00000000-0000-4000-8000-0000000f7500";
    const created = await inRollback(
      anonymousContext(fresh),
      async (tx) => {
        await tx.execute(sql`insert into tenant (id, name) values (${fresh}, 'Trung tâm thử (Mẫu)')`);
        await tx.execute(sql`alter table lead_source no force row level security`);
        return rows<{ system_key: string; name: string | null }>(
          tx,
          sql`select system_key, name from lead_source where tenant_id = ${fresh} order by sort_order`,
        );
      },
      owner.db,
    );
    expect(created).toEqual(LEAD_SOURCE_KEYS.map((k) => ({ system_key: k, name: null })));
  });

  it("the student-records roles read the list; HR and teachers read nothing", async () => {
    for (const role of ALL_ROLES) {
      const n = await inRollback(ctx(role), (tx) => count(tx, "lead_source"));
      expect(n, role).toBe(["hr", "teacher"].includes(role) ? 0 : LEAD_SOURCE_KEYS.length);
    }
  });

  it("only the owner adds, renames and retires; built-in rows are never deleted, unused custom ones are", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [c] = await rows<{ id: string }>(tx, sql`insert into lead_source (tenant_id, name) values (${A.id}, 'Tờ rơi (mẫu)') returning id`);
      expect(await fails(tx, sql`insert into lead_source (tenant_id, system_key) values (${A.id}, 'zalo')`)).toMatchObject(RLS);
      expect(await fails(tx, sql`insert into lead_source (tenant_id, name) values (${A.id}, 'TỜ RƠI (MẪU)')`)).toMatchObject({
        code: "23505",
      });
      await tx.execute(sql`update lead_source set name = 'Đi ngang qua (mẫu)', version = version + 1 where system_key = 'walk_in'`);
      expect(await fails(tx, sql`update lead_source set system_key = 'zalo' where id = ${c.id}`)).toMatchObject({ code: "42501" });
      expect(await rows(tx, sql`delete from lead_source where system_key = 'phone' returning 1`)).toHaveLength(0);
      expect(await rows(tx, sql`delete from lead_source where id = ${c.id} returning 1`)).toHaveLength(1);
      // A custom source a lead points at stays (foreign key).
      const [d] = await rows<{ id: string }>(tx, sql`insert into lead_source (tenant_id, name) values (${A.id}, 'Hội chợ (mẫu)') returning id`);
      await tx.execute(sql`update lead set lead_source_id = ${d.id}, version = version + 1 where student_id = ${LEAD1}`);
      expect(await fails(tx, sql`delete from lead_source where id = ${d.id}`)).toMatchObject({ code: "23503" });
    });
    for (const role of ["branch_manager", "sales", "accountant"] as const) {
      await inRollback(ctx(role), async (tx) => {
        expect(await fails(tx, sql`insert into lead_source (tenant_id, name) values (${A.id}, 'Khác (mẫu)')`), role).toMatchObject(RLS);
        expect(await rows(tx, sql`update lead_source set sort_order = 9 returning 1`), role).toHaveLength(0);
      });
    }
  });
});

// ===== Leads ======================================================================================

describe("lead and lead_stage_event: who reads", () => {
  it("owner, branch manager, accountant and sales of the branch read leads and history; HR and teachers nothing", async () => {
    const want: Record<StaffRole, string[]> = {
      owner: [LEAD1, LEAD2],
      branch_manager: [LEAD1],
      accountant: [LEAD1, LEAD2],
      sales: [LEAD2],
      hr: [],
      teacher: [],
    };
    for (const role of ALL_ROLES) {
      const out = await inRollback(ctx(role), async (tx) => ({
        leads: (await rows<{ student_id: string }>(tx, sql`select student_id from lead order by student_id`)).map((r) => r.student_id),
        history: (await rows<{ student_id: string }>(tx, sql`select distinct student_id from lead_stage_event order by 1`)).map((r) => r.student_id),
        pointers: await count(tx, "lead_assignment_pointer"),
      }));
      expect(out.leads, role).toEqual([...want[role]].sort());
      expect(out.history, role).toEqual([...want[role]].sort());
      expect(out.pointers, role).toBe(want[role].length);
    }
  });

  it("history follows the lead: moved to another branch with its student, it is read there", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      // A student changes branch only by a branch transfer (0067, #273): the lead's student enrols
      // at branch 2 and is transferred to branch 1 (the app then moves the lead, below).
      expect(await fails(tx, sql`update student set branch_id = ${B1} where id = ${LEAD2}`)).toMatchObject({ constraint: "student_branch_transfer_only" });
      const [e] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
            values (${A.id}, ${B2}, ${LEAD2}, ${course0.id}, '2026-11-02', 10) returning id`,
      );
      await tx.execute(sql`select * from app_transfer_enrolment(${e.id}::uuid, ${course0.id}::uuid, ${B1}::uuid, '2026-11-09'::date, '2026-11-09'::date,
                             null::integer, 1000000::bigint, null::uuid, 0::bigint, 0::bigint, 0::integer, 'Chuyển cơ sở (mẫu)', ${crypto.randomUUID()}::uuid)`);
      // Its salesperson does not work at branch 1: the lead cannot follow until it is unassigned.
      expect(await fails(tx, sql`update lead set branch_id = ${B1} where student_id = ${LEAD2}`)).toMatchObject({ constraint: "lead_assignee" });
      await tx.execute(assign(LEAD2, null));
      await tx.execute(sql`update lead set branch_id = ${B1} where student_id = ${LEAD2}`);
      await setRequestContext(tx, ctx("branch_manager"));
      expect((await events(tx, LEAD2)).length).toBeGreaterThan(0);
      await setRequestContext(tx, ctx("sales"));
      expect(await events(tx, LEAD2)).toEqual([]);
    });
  });

  it("the other center's leads are invisible and cannot be referenced", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const other = B.records.growth.leads[0].studentId;
      expect(await rows(tx, sql`select 1 from lead where student_id = ${other}`)).toEqual([]);
      const bSource = "00000000-0000-4000-8000-0000000fb0b0";
      // A's lead with a source id that exists only in B: the composite foreign key refuses it.
      const f = await fails(
        tx,
        sql`insert into lead (tenant_id, student_id, branch_id, lead_source_id) values (${A.id}, ${plain(B1)[0].id}, ${B1}, ${bSource})`,
      );
      expect(f.code).toBe("23503");
      expect(await fails(tx, sql`select app_lead_move(${other}::uuid, 'lost', 'price', null)`)).toMatchObject({ code: "P0002" });
    });
  });
});

describe("lead writes (#108)", () => {
  it("a new lead records its creation; created_by is the user's whatever the statement says", async () => {
    const s = plain(B2)[0].id;
    await inRollback(ctx("sales"), async (tx) => {
      await tx.execute(sql`insert into lead (tenant_id, student_id, branch_id, assigned_user_id, created_by)
                           values (${A.id}, ${s}, ${B2}, ${user("sales")}, ${user("owner")})`);
      const [l] = await rows<{ created_by: string; stage: string }>(tx, sql`select created_by, stage from lead where student_id = ${s}`);
      expect(l).toEqual({ created_by: user("sales"), stage: "enquiry" });
      expect(await events(tx, s)).toEqual([
        { kind: "created", from_stage: null, to_stage: "enquiry", lost_reason: null, from_user_id: null, to_user_id: user("sales"), by_user_id: user("sales"), note: null },
      ]);
      expect(await fails(tx, insertLead(s, B2))).toMatchObject({ code: "23505" });
    });
  });

  it("refuses: other roles, another branch, the student's other branch, sales naming someone else, a bad assignee, a retired source", async () => {
    const s1 = plain(B1)[0].id;
    const s2 = plain(B2)[0].id;
    for (const role of ["accountant", "hr", "teacher"] as const) {
      await inRollback(ctx(role), async (tx) => {
        expect(await fails(tx, insertLead(s2, B2)), role).toMatchObject({ code: "42501" });
      });
    }
    await inRollback(ctx("branch_manager"), async (tx) => {
      expect(await fails(tx, insertLead(s2, B2))).toMatchObject(RLS);
    });
    await inRollback(ctx("owner"), async (tx) => {
      expect(await fails(tx, insertLead(s1, B2))).toMatchObject({ code: "23514", constraint: "lead_student_branch" });
      expect(await fails(tx, insertLead(s1, B1, { assignee: user("hr") }))).toMatchObject({ constraint: "lead_assignee" });
      // The sales user works at branch 2 only.
      expect(await fails(tx, insertLead(s1, B1, { assignee: user("sales") }))).toMatchObject({ constraint: "lead_assignee" });
      expect(await fails(tx, insertLead(s1, B1, { stage: "lost" }))).toMatchObject({ constraint: "lead_lost_reason_check" });
      // A new lead starts in the first stage; later ones only through app_lead_move (review #250).
      for (const [stage, lostReason] of [["placement_test", undefined], ["trial", undefined], ["enrolled", undefined], ["lost", "price"]] as const) {
        expect(await fails(tx, insertLead(s1, B1, { stage, lostReason })), stage).toMatchObject({
          code: "23514",
          constraint: "lead_initial_stage",
        });
      }
      await tx.execute(sql`update lead_source set status = 'retired' where system_key = 'zalo'`);
      expect(
        await fails(tx, sql`insert into lead (tenant_id, student_id, branch_id, lead_source_id)
                            select ${A.id}, ${s1}, ${B1}, id from lead_source where system_key = 'zalo'`),
      ).toMatchObject({ constraint: "lead_source_retired" });
      await tx.execute(insertLead(s1, B1, { assignee: user("branch_manager") }));
    });
    await inRollback(ctx("sales"), async (tx) => {
      expect(await fails(tx, insertLead(s2, B2, { assignee: user("owner") }))).toMatchObject({
        code: "42501",
        constraint: "lead_assign_self_only",
      });
    });
  });

  it("the app never writes stage, lost reason, salesperson or history directly, and never deletes", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      for (const col of ["stage", "lost_reason", "assigned_user_id", "created_by", "stage_changed_at"]) {
        expect(await fails(tx, sql`update lead set ${sql.identifier(col)} = ${sql.identifier(col)} where student_id = ${LEAD1}`), col).toMatchObject({ code: "42501" });
      }
      await tx.execute(sql`update lead set next_follow_up_date = '2026-12-20', version = version + 1 where student_id = ${LEAD1}`);
      expect(await fails(tx, sql`delete from lead where student_id = ${LEAD1}`)).toMatchObject({ code: "42501" });
      expect(
        await fails(tx, sql`insert into lead_stage_event (tenant_id, student_id, kind, to_stage) values (${A.id}, ${LEAD1}, 'created', 'lost')`),
      ).toMatchObject({ code: "42501" });
      expect(await fails(tx, sql`update lead_stage_event set note = 'x'`)).toMatchObject({ code: "42501" });
      expect(await fails(tx, sql`delete from lead_stage_event`)).toMatchObject({ code: "42501" });
      expect(await fails(tx, sql`update lead_assignment_pointer set last_user_id = null`)).toMatchObject({ code: "42501" });
      expect(
        await fails(tx, sql`insert into lead_assignment_pointer (tenant_id, branch_id) values (${A.id}, ${B1}) on conflict do nothing`),
      ).toMatchObject({ code: "42501" });
    });
  });

  it("the owner role (definers) cannot rewrite or delete history either", async () => {
    await inRollback(
      ctx("owner"),
      async (tx) => {
        expect(await rows(tx, sql`update lead_stage_event set note = 'x' returning 1`)).toEqual([]);
        expect(await rows(tx, sql`delete from lead_stage_event returning 1`)).toEqual([]);
        expect(await rows(tx, sql`delete from lead returning 1`)).toEqual([]);
      },
      owner.db,
    );
  });
});

describe("app_lead_move (#108 AC3, AC4)", () => {
  it("moves with history; lost needs a reason; the same stage is refused; the history survives enrolment", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      expect(await fails(tx, move(LEAD1, "lost"))).toMatchObject({ code: "23514", constraint: "lead_lost_reason_check" });
      expect(await fails(tx, move(LEAD1, "trial", "price"))).toMatchObject({ constraint: "lead_lost_reason_check" });
      expect(await fails(tx, move(LEAD1, "placement_test"))).toMatchObject({ constraint: "lead_stage_unchanged" });
      expect(await fails(tx, move(LEAD1, "won"))).toMatchObject({ constraint: "lead_stage_check" });
      expect(await fails(tx, move(LEAD1, "lost", "bored"))).toMatchObject({ constraint: "lead_lost_reason_check" });
      await tx.execute(move(LEAD1, "lost", "schedule", "  Không hợp lịch (mẫu)  "));
      expect((await rows(tx, sql`select stage, lost_reason, version from lead where student_id = ${LEAD1}`))[0]).toEqual({
        stage: "lost",
        lost_reason: "schedule",
        version: 3, // the seed's move to placement test was 2
      });
      // Enrolled only once the student has an active enrolment (slice A enrols, then moves the lead).
      expect(await fails(tx, move(LEAD1, "enrolled"))).toMatchObject({ code: "23514", constraint: "lead_enrolled_needs_enrolment" });
      const [e] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
            values (${A.id}, ${B1}, ${LEAD1}, ${course0.id}, '2026-12-20', 24) returning id`,
      );
      await tx.execute(sql`update enrolment set status = 'cancelled', version = version + 1 where id = ${e.id}`);
      expect(await fails(tx, move(LEAD1, "enrolled"))).toMatchObject({ constraint: "lead_enrolled_needs_enrolment" });
      await tx.execute(sql`update enrolment set status = 'active', version = version + 1 where id = ${e.id}`);
      await tx.execute(move(LEAD1, "enrolled", null, ""));
      // Slice A enrols the student: the student row changes status, the pipeline keeps its history.
      await tx.execute(sql`update student set status = 'enrolled', version = version + 1 where id = ${LEAD1}`);
      const h = await events(tx, LEAD1);
      expect(h.map((e) => [e.kind, e.from_stage, e.to_stage, e.lost_reason, e.note])).toEqual([
        ["created", null, "enquiry", null, null],
        ["stage", "enquiry", "placement_test", null, "Hẹn kiểm tra đầu vào (mẫu)"],
        ["stage", "placement_test", "lost", "schedule", "Không hợp lịch (mẫu)"],
        ["stage", "lost", "enrolled", null, null],
      ]);
      expect(h.slice(2).every((e) => e.by_user_id === user("branch_manager"))).toBe(true);
      expect((await rows(tx, sql`select lost_reason from lead where student_id = ${LEAD1}`))[0]).toEqual({ lost_reason: null });
    });
    // A student with a pipeline history is never deleted (it is a used record).
    await inRollback(ctx("owner"), async (tx) => {
      expect(await fails(tx, sql`delete from student where id = ${LEAD1}`)).toMatchObject({ code: "23503" });
    });
  });

  it("only lead writers of the lead's branch move it", async () => {
    for (const role of ["accountant", "hr", "teacher"] as const) {
      await inRollback(ctx(role), async (tx) => {
        expect(await fails(tx, move(LEAD2, "trial")), role).toMatchObject({ code: "42501" });
      });
    }
    await inRollback(ctx("branch_manager"), async (tx) => {
      expect(await fails(tx, move(LEAD2, "trial"))).toMatchObject({ code: "P0002" });
    });
    await inRollback(ctx("sales"), async (tx) => {
      expect(await fails(tx, move(LEAD1, "trial"))).toMatchObject({ code: "P0002" });
      await tx.execute(move(LEAD2, "trial"));
    });
  });
});

describe("app_lead_assign (#109 AC3, AC6)", () => {
  it("managers reassign with history; sales only take an unassigned lead themselves", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      // Branch 2's lead is the sales user's (seeded round-robin).
      await tx.execute(assign(LEAD2, user("owner"), "Chuyển cho chủ trung tâm (mẫu)"));
      await tx.execute(assign(LEAD2, null));
      expect(await fails(tx, assign(LEAD2, null))).toMatchObject({ constraint: "lead_assignee_unchanged" });
      expect(await fails(tx, assign(LEAD2, user("hr")))).toMatchObject({ constraint: "lead_assignee" });
      expect(await fails(tx, assign(LEAD2, user("branch_manager")))).toMatchObject({ constraint: "lead_assignee" });
      const h = (await events(tx, LEAD2)).filter((e) => e.kind === "assignment");
      expect(h.map((e) => [e.from_user_id, e.to_user_id])).toEqual([
        [null, user("sales")],
        [user("sales"), user("owner")],
        [user("owner"), null],
      ]);
      await setRequestContext(tx, ctx("sales"));
      expect(await fails(tx, assign(LEAD2, user("owner")))).toMatchObject({ code: "42501", constraint: "lead_assign_self_only" });
      await tx.execute(assign(LEAD2, user("sales")));
      expect(await fails(tx, assign(LEAD2, null))).toMatchObject({ code: "42501" });
      expect(await fails(tx, roundRobin(LEAD2))).toMatchObject({ code: "42501" });
    });
    await inRollback(ctx("branch_manager"), async (tx) => {
      await tx.execute(assign(LEAD1, user("branch_manager")));
      expect(await fails(tx, assign(LEAD2, user("branch_manager")))).toMatchObject({ code: "P0002" });
    });
    for (const role of ["accountant", "hr", "teacher"] as const) {
      await inRollback(ctx(role), async (tx) => {
        expect(await fails(tx, assign(LEAD1, user("owner"))), role).toMatchObject({ code: "42501" });
      });
    }
  });
});

/** As the owner, in tx: a second (and third, disabled) sales user at branch 2. */
async function moreSales(tx: Tx, n = 2): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = `00000000-0000-4000-8000-0000000f75${String(10 + i)}`;
    await tx.execute(sql`insert into app_user (id, tenant_id, email, full_name, role, status)
                         values (${id}, ${A.id}, ${`sales${i}.rr@mau-a.example`}, ${`Tư vấn ${i} (Mẫu)`}, 'sales', 'active')`);
    await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${id}, ${B2})`);
    ids.push(id);
  }
  return ids;
}

describe("app_lead_assign_round_robin (defaults row 7, #109 AC1, AC4)", () => {
  it("takes the branch's active sales users in turn, skipping disabled ones and other branches' users", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [x, y] = await moreSales(tx);
      const pool = [user("sales"), x, y].sort();
      const students = plain(B2).slice(0, 4).map((s) => s.id);
      for (const s of students) await tx.execute(insertLead(s, B2));
      const got: string[] = [];
      for (const s of students.slice(0, 3)) got.push((await rows<{ user_id: string }>(tx, roundRobin(s)))[0].user_id);
      // Seeded pointer: the sales user had the last turn.
      const after = (id: string) => pool[(pool.indexOf(id) + 1) % pool.length];
      expect(got).toEqual([after(user("sales")), after(after(user("sales"))), after(after(after(user("sales"))))]);
      // Disabled: skipped.
      const next = after(got[2]);
      await tx.execute(sql`update app_user set status = 'disabled' where id = ${next}`);
      const [r] = await rows<{ user_id: string }>(tx, roundRobin(students[3]));
      expect(r.user_id).toBe(after(next));
      const h = await events(tx, students[3]);
      expect(h.at(-1)).toMatchObject({ kind: "assignment", from_user_id: null, to_user_id: after(next), by_user_id: user("owner") });
      // Branch 1 has no sales user: nobody, nothing written.
      const s1 = plain(B1)[0].id;
      await tx.execute(insertLead(s1, B1));
      expect((await rows<{ user_id: string | null }>(tx, roundRobin(s1)))[0].user_id).toBeNull();
      expect((await events(tx, s1)).map((e) => e.kind)).toEqual(["created"]);
    });
  });

  it("sales may auto-assign the unassigned lead they just created", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const s = plain(B2)[0].id;
      await tx.execute(insertLead(s, B2));
      expect((await rows<{ user_id: string }>(tx, roundRobin(s)))[0].user_id).toBe(user("sales"));
    });
  });

  it("two leads assigned at the same time get different turns (two connections)", async () => {
    const students = plain(B2).slice(0, 2).map((s) => s.id);
    let extra: string[] = [];
    const [{ last }] = await withTenant(ctx("owner"), (tx) =>
      rows<{ last: string | null }>(tx, sql`select last_user_id as last from lead_assignment_pointer where branch_id = ${B2}`),
    app.db);
    try {
      await withTenant(ctx("owner"), async (tx) => {
        extra = await moreSales(tx, 1);
        for (const s of students) await tx.execute(insertLead(s, B2));
      }, app.db);
      let releaseFirst!: () => void;
      const gate = new Promise<void>((r) => (releaseFirst = r));
      let firstHolds!: () => void;
      const holding = new Promise<void>((r) => (firstHolds = r));
      const order: string[] = [];
      const first = withTenant(ctx("owner"), async (tx) => {
        const [r] = await rows<{ user_id: string }>(tx, roundRobin(students[0]));
        firstHolds();
        await gate;
        order.push("first commits");
        return r.user_id;
      }, app.db);
      await holding;
      const second = withTenant(ctx("sales"), async (tx) => {
        const [r] = await rows<{ user_id: string }>(tx, roundRobin(students[1]));
        order.push("second assigned");
        return r.user_id;
      }, app.db);
      await new Promise((r) => setTimeout(r, 300));
      expect(order).toEqual([]); // the second waits for the pointer row
      releaseFirst();
      const [u1, u2] = await Promise.all([first, second]);
      expect(order).toEqual(["first commits", "second assigned"]);
      expect(u1).not.toBe(u2);
      expect([u1, u2].sort()).toEqual([user("sales"), extra[0]].sort());
    } finally {
      // Remove the committed rows as the owner role (row security lifted in this transaction).
      const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
      try {
        await s.begin(async (tx) => {
          await tx.unsafe(`ALTER TABLE lead_stage_event NO FORCE ROW LEVEL SECURITY;
                           ALTER TABLE lead NO FORCE ROW LEVEL SECURITY;
                           ALTER TABLE lead_assignment_pointer NO FORCE ROW LEVEL SECURITY;
                           ALTER TABLE user_branch NO FORCE ROW LEVEL SECURITY;
                           ALTER TABLE app_user NO FORCE ROW LEVEL SECURITY;`);
          await tx.unsafe(`ALTER TABLE lead_stage_event DISABLE TRIGGER USER`);
          await tx`delete from lead_stage_event where tenant_id = ${A.id} and student_id in ${tx(students)}`;
          await tx.unsafe(`ALTER TABLE lead_stage_event ENABLE TRIGGER USER`);
          await tx`delete from lead where tenant_id = ${A.id} and student_id in ${tx(students)}`;
          await tx`update lead_assignment_pointer set last_user_id = ${last} where tenant_id = ${A.id} and branch_id = ${B2}`;
          if (extra.length > 0) {
            await tx`delete from user_branch where tenant_id = ${A.id} and user_id in ${tx(extra)}`;
            await tx`delete from app_user where tenant_id = ${A.id} and id in ${tx(extra)}`;
          }
          await tx.unsafe(`ALTER TABLE lead_stage_event FORCE ROW LEVEL SECURITY;
                           ALTER TABLE lead FORCE ROW LEVEL SECURITY;
                           ALTER TABLE lead_assignment_pointer FORCE ROW LEVEL SECURITY;
                           ALTER TABLE user_branch FORCE ROW LEVEL SECURITY;
                           ALTER TABLE app_user FORCE ROW LEVEL SECURITY;`);
        });
      } finally {
        await s.end({ timeout: 5 });
      }
    }
  });
});

// ===== Settings =====================================================================================

describe("lead settings (defaults rows 6, 7; ADR 0013)", () => {
  it("are registered and read through getTenantSettings with their defaults", async () => {
    const v = await inRollback(ctx("sales"), (tx) =>
      getTenantSettings(tx, ["leads.placement_test_stage", "leads.trial_stages", "leads.assignment_mode"]),
    );
    expect(v).toEqual({ "leads.placement_test_stage": true, "leads.trial_stages": true, "leads.assignment_mode": "round_robin" });
  });
});

// ===== Promotions =====================================================================================

describe("promotion family (defaults row 36): who reads", () => {
  it("owner, branch manager, accountant and sales of an offered branch; sales never drafts; HR and teachers nothing", async () => {
    const cases: [string, RequestContext, string[]][] = [
      ["owner", ctx("owner"), [ACTIVE.id, DRAFT.id]],
      ["branch manager (branch 1)", ctx("branch_manager"), [ACTIVE.id, DRAFT.id]],
      ["branch manager (branch 2 only)", ctx("branch_manager", [B2]), [ACTIVE.id]],
      ["accountant", ctx("accountant"), [ACTIVE.id, DRAFT.id]],
      ["sales (both branches)", ctx("sales", [B1, B2]), [ACTIVE.id]],
      ["hr", ctx("hr"), []],
      ["teacher", ctx("teacher"), []],
    ];
    for (const [label, c, want] of cases) {
      const out = await inRollback(c, async (tx) => ({
        promotions: (await rows<{ id: string }>(tx, sql`select id from promotion order by id`)).map((r) => r.id),
        courses: await count(tx, "promotion_course"),
        branches: await count(tx, "promotion_branch"),
      }));
      expect(out.promotions, label).toEqual([...want].sort());
      expect(out.courses, label).toBe(want.includes(DRAFT.id) ? DRAFT.courseIds.length : 0);
      expect(out.branches, label).toBe(want.length === 0 ? 0 : ACTIVE.branchIds.length + DRAFT.branchIds.length);
    }
  });

  it("the system and anonymous contexts read nothing; the other center's promotions are invisible", async () => {
    await inRollback(anonymousContext(A.id), async (tx) => {
      expect(await count(tx, "promotion")).toBe(0);
      expect(await count(tx, "promotion_branch")).toBe(0);
    });
    await inRollback(ctx("owner"), async (tx) => {
      const other = B.records.growth.promotions[0].id;
      expect(await rows(tx, sql`select 1 from promotion where id = ${other}`)).toEqual([]);
      expect(
        (await fails(tx, sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${other}, ${B1})`)).code,
      ).toBe("23503");
    });
  });
});

const insertPromotion = (status: string, opts: { name?: string; combinable?: boolean; limit?: number | null; percent?: number } = {}) =>
  opts.percent
    ? sql`insert into promotion (tenant_id, name, discount_type, percent_bp, valid_from, combinable, usage_limit, status)
          values (${A.id}, ${opts.name ?? "Ưu đãi thử (mẫu)"}, 'percent', ${opts.percent}, '2026-01-01', ${opts.combinable ?? false}, ${opts.limit ?? null}, ${status})
          returning id, times_used, created_by`
    : sql`insert into promotion (tenant_id, name, discount_type, amount_vnd, valid_from, combinable, usage_limit, status, times_used)
          values (${A.id}, ${opts.name ?? "Ưu đãi thử (mẫu)"}, 'amount', 100000, '2026-01-01', ${opts.combinable ?? false}, ${opts.limit ?? null}, ${status}, 7)
          returning id, times_used, created_by`;

describe("promotion writes (#110 AC4)", () => {
  it("the owner creates and activates; times_used starts at 0 and is never the app's to change", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [p] = await rows<{ id: string; times_used: number; created_by: string }>(tx, insertPromotion("active"));
      expect(p).toMatchObject({ times_used: 0, created_by: user("owner") });
      expect(await fails(tx, sql`update promotion set times_used = 3 where id = ${p.id}`)).toMatchObject({ code: "42501" });
      expect(await fails(tx, sql`update promotion set created_by = null where id = ${p.id}`)).toMatchObject({ code: "42501" });
      await tx.execute(sql`update promotion set usage_limit = 5, valid_to = '2026-12-31', version = version + 1 where id = ${p.id}`);
      expect(await fails(tx, sql`update promotion set percent_bp = 20000 where id = ${p.id}`)).toMatchObject({ code: "23514" });
    });
  });

  it("a branch manager drafts for their own branches only and never activates", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      expect(await fails(tx, insertPromotion("active"))).toMatchObject(RLS);
      const [p] = await rows<{ id: string }>(tx, insertPromotion("draft"));
      await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${B1})`);
      await tx.execute(sql`insert into promotion_course (tenant_id, promotion_id, course_id) values (${A.id}, ${p.id}, ${course0.id})`);
      expect(
        await fails(tx, sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${B2})`),
      ).toMatchObject(RLS);
      await tx.execute(sql`update promotion set name = 'Ưu đãi hè (mẫu)', version = version + 1 where id = ${p.id}`);
      expect(await fails(tx, sql`update promotion set status = 'active' where id = ${p.id}`)).toMatchObject(RLS);
      // The seeded draft (branch 1) is theirs to edit; the active promotion (both branches) is not.
      expect(await rows(tx, sql`update promotion set combinable = false where id = ${DRAFT.id} returning 1`)).toHaveLength(1);
      expect(await rows(tx, sql`update promotion set combinable = true where id = ${ACTIVE.id} returning 1`)).toHaveLength(0);
      expect(await rows(tx, sql`delete from promotion_branch where promotion_id = ${ACTIVE.id} returning 1`)).toHaveLength(0);
      expect(await rows(tx, sql`delete from promotion where id = ${p.id} returning 1`)).toHaveLength(1);
    });
    // A draft spanning another branch is not theirs, even at their own branch.
    await inRollback(ctx("owner"), async (tx) => {
      await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${DRAFT.id}, ${B2})`);
      await setRequestContext(tx, ctx("branch_manager"));
      expect(await rows(tx, sql`update promotion set combinable = false where id = ${DRAFT.id} returning 1`)).toHaveLength(0);
      expect(await rows(tx, sql`delete from promotion_branch where promotion_id = ${DRAFT.id} returning 1`)).toHaveLength(0);
    });
  });

  it("accountant, sales, HR and teachers write no promotion", async () => {
    for (const role of ["accountant", "sales", "hr", "teacher"] as const) {
      await inRollback(ctx(role, [B1, B2]), async (tx) => {
        expect(await fails(tx, insertPromotion("draft")), role).toMatchObject({ code: "42501" });
        expect(await rows(tx, sql`update promotion set name = 'x' returning 1`), role).toEqual([]);
        expect(await rows(tx, sql`delete from promotion_course returning 1`), role).toEqual([]);
        expect(
          await fails(tx, sql`insert into promotion_course (tenant_id, promotion_id, course_id) values (${A.id}, ${DRAFT.id}, ${course0.id})`),
          role,
        ).toMatchObject({ code: "42501" });
      });
    }
  });
});

// ===== Enrolment discounts =============================================================================

const discountRow = (e: { id: string; branchId: string }, promotionId: string, amount: number, revision = 1) =>
  sql`insert into enrolment_discount (tenant_id, branch_id, enrolment_id, price_revision, promotion_id, amount_vnd)
      values (${A.id}, ${e.branchId}, ${e.id}, ${revision}, ${promotionId}, ${amount})`;
/**
 * A new manual enrolment at branch 2 (course 0 and its fee unless given) with its revision-1
 * price; `student` picks one of the branch's plain students.
 */
async function newEnrolment(
  tx: Tx,
  o: { courseId?: string; list?: number | null; agreed?: number; student?: number } = {},
): Promise<{ id: string; branchId: string }> {
  const s = plain(B2)[o.student ?? 0];
  const list = o.list === undefined ? course0.feeVnd : o.list;
  const [e] = await rows<{ id: string }>(
    tx,
    sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
        values (${A.id}, ${B2}, ${s.id}, ${o.courseId ?? course0.id}, '2026-12-20', 24) returning id`,
  );
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                       values (${A.id}, ${B2}, ${e.id}, 1, ${list}, ${o.agreed ?? list ?? 0})`);
  return { id: e.id, branchId: B2 };
}
/** As the owner: a course offered at `branchId` with this fee there (none when null). */
async function courseAt(tx: Tx, branchId: string, fee: number | null): Promise<string> {
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes)
        values (${A.id}, ${`Khoá thử ${fee ?? "chưa có học phí"} (Mẫu)`}, 'sessions', 24, 90) returning id`,
  );
  await tx.execute(sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${c.id}, ${branchId})`);
  if (fee !== null) {
    await tx.execute(sql`insert into course_fee (tenant_id, course_id, branch_id, fee_vnd, updated_by)
                         values (${A.id}, ${c.id}, ${branchId}, ${fee}, ${user("owner")})`);
  }
  return c.id;
}
const timesUsed = async (tx: Tx, id: string) =>
  Number((await rows<{ n: number }>(tx, sql`select times_used as n from promotion where id = ${id}`))[0].n);

describe("enrolment_discount (AC4, #111)", () => {
  it("tuition roles of the branch read discounts; HR and teachers nothing; the seed counted its uses", async () => {
    const want: Record<StaffRole, number> = {
      owner: g.discounts.length,
      branch_manager: g.discounts.filter((d) => d.branchId === B1).length,
      accountant: g.discounts.length,
      sales: g.discounts.filter((d) => d.branchId === B2).length,
      hr: 0,
      teacher: 0,
    };
    for (const role of ALL_ROLES) {
      expect(await inRollback(ctx(role), (tx) => count(tx, "enrolment_discount")), role).toBe(want[role]);
    }
    expect(await inRollback(ctx("owner"), (tx) => timesUsed(tx, ACTIVE.id))).toBe(g.discounts.length);
  });

  it("is written only with its price decision, and raises the usage count", async () => {
    const seeded = A.records.enrolments.find((e) => e.id === g.discounts[0].enrolmentId)!;
    await inRollback(ctx("sales"), async (tx) => {
      // An existing price: not this transaction's decision.
      expect(await fails(tx, discountRow(seeded, DRAFT.id, 100_000))).toMatchObject({
        code: "23514",
        constraint: "enrolment_discount_price_decision",
      });
      const e = await newEnrolment(tx);
      await tx.execute(discountRow(e, ACTIVE.id, 200_000));
      expect(await timesUsed(tx, ACTIVE.id)).toBe(g.discounts.length + 1);
      const [d] = await rows<{ created_by: string }>(tx, sql`select created_by from enrolment_discount where enrolment_id = ${e.id}`);
      expect(d.created_by).toBe(user("sales"));
      expect(await fails(tx, sql`update enrolment_discount set amount_vnd = 1 where enrolment_id = ${e.id}`)).toMatchObject({ code: "42501" });
      expect(await fails(tx, sql`delete from enrolment_discount where enrolment_id = ${e.id}`)).toMatchObject({ code: "42501" });
    });
  });

  it("refuses unavailable promotions, combinations, the usage limit and more than the list price", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const e = await newEnrolment(tx);
      // Draft, and offered at branch 1 only.
      expect(await fails(tx, discountRow(e, DRAFT.id, 1000))).toMatchObject({ constraint: "enrolment_discount_promotion_unavailable" });
      const [p] = await rows<{ id: string }>(tx, insertPromotion("active", { combinable: true, limit: 1, percent: 500 }));
      expect(await fails(tx, discountRow(e, p.id, 1000))).toMatchObject({ constraint: "enrolment_discount_promotion_unavailable" });
      await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${B2})`);
      // Not for this course, until it is.
      expect(await fails(tx, discountRow(e, p.id, 1000))).toMatchObject({ constraint: "enrolment_discount_promotion_unavailable" });
      await tx.execute(sql`insert into promotion_course (tenant_id, promotion_id, course_id) values (${A.id}, ${p.id}, ${course0.id})`);
      // Expired yesterday, or starting tomorrow (tenant time zone).
      await tx.execute(sql`update promotion set valid_to = (now() at time zone 'Asia/Ho_Chi_Minh')::date - 1, valid_from = '2026-01-01' where id = ${p.id}`);
      expect(await fails(tx, discountRow(e, p.id, 1000))).toMatchObject({ constraint: "enrolment_discount_promotion_unavailable" });
      await tx.execute(sql`update promotion set valid_to = null, valid_from = (now() at time zone 'Asia/Ho_Chi_Minh')::date + 1 where id = ${p.id}`);
      expect(await fails(tx, discountRow(e, p.id, 1000))).toMatchObject({ constraint: "enrolment_discount_promotion_unavailable" });
      await tx.execute(sql`update promotion set valid_from = (now() at time zone 'Asia/Ho_Chi_Minh')::date where id = ${p.id}`);
      // More than the promotion gives (5% of the list price) is refused before the list price check.
      expect(await fails(tx, discountRow(e, p.id, course0.feeVnd + 1))).toMatchObject({ constraint: "enrolment_discount_over_promotion_value" });
      await tx.execute(discountRow(e, p.id, 1000));
      // ACTIVE is not combinable.
      expect(await fails(tx, discountRow(e, ACTIVE.id, 1000))).toMatchObject({ constraint: "enrolment_discount_not_combinable" });
      // The limit (1) is reached for another enrolment.
      const e2 = await (async () => {
        const s = plain(B2)[1];
        const [r] = await rows<{ id: string }>(tx, sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
            values (${A.id}, ${B2}, ${s.id}, ${course0.id}, '2026-12-20', 24) returning id`);
        await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                             values (${A.id}, ${B2}, ${r.id}, 1, ${course0.feeVnd}, ${course0.feeVnd})`);
        return { id: r.id, branchId: B2 };
      })();
      expect(await fails(tx, discountRow(e2, p.id, 1000))).toMatchObject({ constraint: "enrolment_discount_usage_limit" });
      // Deleting the enrolment (owner, made by mistake) gives the use back.
      expect(await timesUsed(tx, p.id)).toBe(1);
      await tx.execute(sql`delete from enrolment where id = ${e.id}`);
      expect(await timesUsed(tx, p.id)).toBe(0);
      await tx.execute(discountRow(e2, p.id, 1000));
      // Two combinable promotions on one price revision are fine; the sum stays within the list price.
      const [q] = await rows<{ id: string }>(tx, insertPromotion("active", { name: "Ưu đãi kèm (mẫu)", combinable: true, percent: 100 }));
      await tx.execute(sql`update promotion set all_courses = true where id = ${q.id}`);
      await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${q.id}, ${B2})`);
      await tx.execute(discountRow(e2, q.id, 2000));
      expect(await fails(tx, discountRow(e2, ACTIVE.id, 1000))).toMatchObject({ constraint: "enrolment_discount_not_combinable" });
      // Each line within its promotion, but together more than the list price.
      const [all] = await rows<{ id: string }>(tx, insertPromotion("active", { name: "Miễn học phí (mẫu)", combinable: true, percent: 10000 }));
      await tx.execute(sql`update promotion set all_courses = true where id = ${all.id}`);
      await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${all.id}, ${B2})`);
      expect(await fails(tx, discountRow(e2, all.id, course0.feeVnd))).toMatchObject({ constraint: "enrolment_discount_over_list_price" });
    });
  });

  it("caps each line at what its promotion gives on the list price (review #250)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      // The reproduction: 5,000,000 for a fixed 200,000 promotion.
      const e = await newEnrolment(tx, { agreed: course0.feeVnd - 200_000 });
      for (const amount of [5_000_000, 200_001]) {
        expect(await fails(tx, discountRow(e, ACTIVE.id, amount)), String(amount)).toMatchObject({
          code: "23514",
          constraint: "enrolment_discount_over_promotion_value",
        });
      }
      await tx.execute(discountRow(e, ACTIVE.id, 200_000));
      // Percent (0084): list × bp / 10000 rounded UP to the next 1,000 đồng (the coarsest
      // money.rounding_unit_vnd, defaults row 33), on a list price that does not divide:
      // 1,234,567 × 3.33% = 41,111.08 → at most 42,000 (under 0051, 41,112).
      const list = 1_234_567;
      const c = await courseAt(tx, B2, list);
      const e2 = await newEnrolment(tx, { courseId: c, list, agreed: list - 42_000, student: 1 });
      const [p] = await rows<{ id: string }>(tx, insertPromotion("active", { percent: 333 }));
      await tx.execute(sql`update promotion set all_courses = true where id = ${p.id}`);
      await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${B2})`);
      const over = await fails(tx, discountRow(e2, p.id, 42_001));
      expect(over).toMatchObject({ constraint: "enrolment_discount_over_promotion_value" });
      await tx.execute(discountRow(e2, p.id, 42_000));
      await tx.execute(sql`set constraints enrolment_discount_agreed_price immediate`);
      await tx.execute(sql`set constraints enrolment_discount_agreed_price deferred`);
      // An amount promotion larger than the list price gives at most the list price.
      const small = await courseAt(tx, B2, 150_000);
      const e3 = await newEnrolment(tx, { courseId: small, list: 150_000, agreed: 0, student: 2 });
      expect(await fails(tx, discountRow(e3, ACTIVE.id, 150_001))).toMatchObject({ constraint: "enrolment_discount_over_promotion_value" });
      await tx.execute(discountRow(e3, ACTIVE.id, 150_000));
      // A revision without a list price (a course without a fee, priced by the owner) takes no discount.
      const nofee = await courseAt(tx, B2, null);
      const e4 = await newEnrolment(tx, { courseId: nofee, list: null, agreed: 1_000_000, student: 3 });
      expect(await fails(tx, discountRow(e4, ACTIVE.id, 1000))).toMatchObject({ constraint: "enrolment_discount_no_list_price" });
    });
  });

  it("at commit, a revision with discount lines has agreed price = list price - its lines (review #250)", async () => {
    const immediate = sql`set constraints enrolment_discount_agreed_price immediate`;
    // Agreed price left at the fee: refused when the check runs (commit, or here on demand).
    await inRollback(ctx("owner"), async (tx) => {
      const e = await newEnrolment(tx);
      await tx.execute(discountRow(e, ACTIVE.id, 200_000));
      const f = await fails(tx, immediate);
      expect(f).toMatchObject({ code: "23514", constraint: "enrolment_discount_agreed_price" });
    });
    // Too low an agreed price too; the matching one passes.
    for (const [agreed, ok] of [
      [course0.feeVnd - 300_000, false],
      [course0.feeVnd - 200_000, true],
    ] as const) {
      await inRollback(ctx("owner"), async (tx) => {
        const e = await newEnrolment(tx, { agreed });
        await tx.execute(discountRow(e, ACTIVE.id, 200_000));
        if (ok) await tx.execute(immediate);
        else expect(await fails(tx, immediate)).toMatchObject({ constraint: "enrolment_discount_agreed_price" });
      });
    }
    // A revision without lines is not checked (the owner's override).
    await inRollback(ctx("owner"), async (tx) => {
      await newEnrolment(tx, { agreed: course0.feeVnd - 500_000 });
      await tx.execute(immediate);
    });
  });

  it("a percent line on a small list price: the 1,000-đồng rounding stops at the list price (0084)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      // 1% of 1,500 = 15 → rounded up to 1,000; 100% of 1,500 → 1,500 (never above the list).
      const c = await courseAt(tx, B2, 1_500);
      const [p1] = await rows<{ id: string }>(tx, insertPromotion("active", { percent: 100, combinable: true }));
      const [p100] = await rows<{ id: string }>(tx, insertPromotion("active", { name: "Miễn học phí (mẫu)", percent: 10000 }));
      for (const id of [p1.id, p100.id]) {
        await tx.execute(sql`update promotion set all_courses = true where id = ${id}`);
        await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${id}, ${B2})`);
      }
      const e = await newEnrolment(tx, { courseId: c, list: 1_500, agreed: 500, student: 1 });
      expect(await fails(tx, discountRow(e, p1.id, 1_001))).toMatchObject({ constraint: "enrolment_discount_over_promotion_value" });
      await tx.execute(discountRow(e, p1.id, 1_000));
      const e2 = await newEnrolment(tx, { courseId: c, list: 1_500, agreed: 0, student: 2 });
      const f = await fails(tx, discountRow(e2, p100.id, 2_000));
      expect(f).toMatchObject({ constraint: "enrolment_discount_over_promotion_value" });
      await tx.execute(discountRow(e2, p100.id, 1_500));
      await tx.execute(sql`set constraints enrolment_discount_agreed_price immediate`);
    });
  });

  it("since #111 (0084), branch managers and sales record discount lines: a non-owner's price is fee - lines", async () => {
    const atCommit = sql`set constraints enrolment_price_agreed_fee, enrolment_discount_agreed_price immediate`;
    for (const role of ["sales", "branch_manager"] as const) {
      const c = ctx(role, [B2]);
      // agreed = list - line: accepted, and the commit checks pass.
      await inRollback(c, async (tx) => {
        const e = await newEnrolment(tx, { agreed: course0.feeVnd - 200_000 });
        await tx.execute(discountRow(e, ACTIVE.id, 200_000));
        await tx.execute(atCommit);
      });
      // agreed = fee with a line: refused at commit (0051).
      await inRollback(c, async (tx) => {
        const e = await newEnrolment(tx);
        await tx.execute(discountRow(e, ACTIVE.id, 200_000));
        expect(await fails(tx, atCommit), role).toMatchObject({ constraint: "enrolment_discount_agreed_price" });
      });
      // agreed below the fee without a line: refused at commit (0084).
      await inRollback(c, async (tx) => {
        await newEnrolment(tx, { agreed: course0.feeVnd - 200_000 });
        expect(await fails(tx, atCommit), role).toMatchObject({ code: "42501", constraint: "enrolment_price_owner_override" });
      });
      // agreed above the fee: refused at the insert (0021, kept by 0084).
      await inRollback(c, async (tx) => {
        const [e0] = await rows<{ id: string }>(
          tx,
          sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased)
              values (${A.id}, ${B2}, ${plain(B2)[1].id}, ${course0.id}, '2026-12-20', 24) returning id`,
        );
        expect(
          await fails(
            tx,
            sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
                values (${A.id}, ${B2}, ${e0.id}, 1, ${course0.feeVnd}, ${course0.feeVnd + 1})`,
          ),
          role,
        ).toMatchObject({ code: "42501", constraint: "enrolment_price_owner_override" });
      });
    }
  });

  it("sibling and early-renewal promotions without their condition are refused for every role, the owner included (0084, review of #111; 0138, #112)", async () => {
    // Since 0084 non-owners record lines, so without this check a tuition writer could apply one
    // straight through SQL (reproduced in review). Since 0138 a line must name the enrolment that
    // meets the condition (tests/db/sibling-early-renewal.test.ts); one without is refused.
    await inRollback(ctx("owner"), async (tx) => {
      const made: Record<string, string> = {};
      for (const kind of ["sibling", "early_renewal"] as const) {
        const [p] = await rows<{ id: string }>(
          tx,
          sql`insert into promotion (tenant_id, name, kind, renewal_window_days, discount_type, amount_vnd, valid_from, combinable, status, all_courses)
              values (${A.id}, ${`Ưu đãi ${kind} (mẫu)`}, ${kind}, ${kind === "early_renewal" ? 30 : null}, 'amount', 100000, '2026-01-01', true, 'active', true)
              returning id`,
        );
        await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${B2})`);
        made[kind] = p.id;
      }
      const roles = ["owner", "sales", "branch_manager"] as const;
      for (const [i, role] of roles.entries()) {
        await setRequestContext(tx, ctx(role, role === "owner" ? undefined : [B2]));
        const e = await newEnrolment(tx, { agreed: course0.feeVnd - 100_000, student: i });
        for (const [kind, id] of Object.entries(made)) {
          expect(await fails(tx, discountRow(e, id, 100_000)), `${role} ${kind}`).toMatchObject({
            code: "23514",
            constraint: "enrolment_discount_condition_not_met",
          });
        }
        // A standard promotion on the same enrolment still goes through.
        await tx.execute(discountRow(e, ACTIVE.id, 100_000));
      }
      await setRequestContext(tx, ctx("owner"));
      for (const id of Object.values(made)) expect(await timesUsed(tx, id)).toBe(0);
      await tx.execute(sql`set constraints enrolment_price_agreed_fee, enrolment_discount_agreed_price immediate`);
    });
  });

  it("two salespeople racing for the last use: one gets it, the other is refused (two connections, 0084)", async () => {
    let promo = "";
    const made: string[] = [];
    try {
      await withTenant(ctx("owner"), async (tx) => {
        const [p] = await rows<{ id: string }>(tx, insertPromotion("active", { name: "Suất cuối (mẫu)", limit: 1 }));
        promo = p.id;
        await tx.execute(sql`update promotion set all_courses = true where id = ${p.id}`);
        await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${A.id}, ${p.id}, ${B2})`);
      }, app.db);
      let releaseFirst!: () => void;
      const gate = new Promise<void>((r) => (releaseFirst = r));
      let firstHolds!: () => void;
      const holding = new Promise<void>((r) => (firstHolds = r));
      const order: string[] = [];
      // Both as sales (branch 2): since 0084 a non-owner's fee - line price commits.
      const first = withTenant(ctx("sales"), async (tx) => {
        const e = await newEnrolment(tx, { agreed: course0.feeVnd - 100_000, student: 0 });
        made.push(e.id);
        await tx.execute(discountRow(e, promo, 100_000));
        firstHolds();
        await gate;
        order.push("first commits");
      }, app.db);
      await holding;
      const second = withTenant(ctx("sales"), async (tx) => {
        const e = await newEnrolment(tx, { agreed: course0.feeVnd - 100_000, student: 1 });
        await tx.execute(discountRow(e, promo, 100_000));
        order.push("second applied");
      }, app.db).then(
        () => null,
        (e: { cause?: { constraint_name?: string }; constraint_name?: string }) => (e.cause ?? e).constraint_name ?? "other",
      );
      await new Promise((r) => setTimeout(r, 300));
      expect(order).toEqual([]); // the second waits for the promotion row
      releaseFirst();
      await first;
      expect(await second).toBe("enrolment_discount_usage_limit");
      expect(order).toEqual(["first commits"]);
      expect(await withTenant(ctx("owner"), (tx) => timesUsed(tx, promo), app.db)).toBe(1);
    } finally {
      // The owner deletes the committed enrolment (gives the use back) and the promotion.
      await withTenant(ctx("owner"), async (tx) => {
        for (const id of made) await tx.execute(sql`delete from enrolment where id = ${id}`);
        if (promo) {
          expect(await timesUsed(tx, promo)).toBe(0);
          await tx.execute(sql`delete from promotion where id = ${promo}`);
        }
      }, app.db);
    }
  });

  it("a line removed where the promotion cannot be read (offboarding) gives nothing back and does not fail", async () => {
    const d = g.discounts[0];
    const out = await inRollback(
      anonymousContext(A.id),
      async (tx) => {
        await tx.execute(sql`alter table enrolment_discount no force row level security`);
        const deleted = await rows(tx, sql`delete from enrolment_discount where enrolment_id = ${d.enrolmentId} returning 1`);
        await tx.execute(sql`alter table promotion no force row level security`);
        return { deleted: deleted.length, used: await timesUsed(tx, d.promotionId) };
      },
      owner.db,
    );
    expect(out).toEqual({ deleted: 1, used: g.discounts.length });
  });

  it("HR and teachers write none; a manager of the other branch neither", async () => {
    for (const [label, c] of [
      ["hr", ctx("hr")],
      ["teacher", ctx("teacher")],
      ["branch manager (branch 1)", ctx("branch_manager")],
    ] as const) {
      await inRollback(ctx("owner"), async (tx) => {
        const e = await newEnrolment(tx);
        await setRequestContext(tx, c);
        expect(await fails(tx, discountRow(e, ACTIVE.id, 1000)), label).toMatchObject({ code: "42501" });
      });
    }
  });
});

// ===== Rollback ===========================================================================================

describe("rollback of 0051 (drizzle/down/0051_leads_promotions.sql)", () => {
  const downSql = readFileSync(path.resolve(import.meta.dirname, "../../drizzle/down/0051_leads_promotions.sql"), "utf8");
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

  it("refuses while leads, promotions or discounts exist", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(downSql);
      return "ran";
    });
    expect((err as Error).message).toMatch(/remove them by hand before rolling back 0051/);
  });

  it("refuses while a center changed its sources, and drops everything once they are gone", async () => {
    const out = await ownerRolledBack(async (tx) => {
      await dropAuditRowsOutside(tx, DOWN_0056); // 0056's down refuses while override entries exist
      await tx.unsafe(ROLLBACK_0055); // 0055 references lead and promotion: newest first (0084, 0083, 0082, 0079, 0077, 0075, 0073, 0072, 0070, 0068, 0067, 0064, 0063, 0061, 0060, 0059, 0057, 0056, then 0055)
      await tx.unsafe(`ALTER TABLE lead_stage_event NO FORCE ROW LEVEL SECURITY; ALTER TABLE lead_stage_event DISABLE TRIGGER USER;
        ALTER TABLE enrolment_discount NO FORCE ROW LEVEL SECURITY; ALTER TABLE enrolment_discount DISABLE TRIGGER USER;
        ALTER TABLE lead NO FORCE ROW LEVEL SECURITY; ALTER TABLE promotion NO FORCE ROW LEVEL SECURITY;
        ALTER TABLE lead_source NO FORCE ROW LEVEL SECURITY;
        DELETE FROM lead_stage_event; DELETE FROM enrolment_discount; DELETE FROM lead; DELETE FROM promotion;
        UPDATE lead_source SET status = 'retired' WHERE system_key = 'zalo';
        ALTER TABLE lead_stage_event ENABLE TRIGGER USER; ALTER TABLE enrolment_discount ENABLE TRIGGER USER;`);
      const changed = await tx.savepoint((sp) => sp.unsafe(downSql)).then(
        () => "ran",
        (e: Error) => e.message,
      );
      await tx.unsafe(`UPDATE lead_source SET status = 'active' WHERE system_key = 'zalo'`);
      await tx.unsafe(downSql);
      const [left] = await tx<{ n: number }[]>`select count(*)::int as n from pg_class
        where relname in ('lead', 'lead_source', 'lead_stage_event', 'lead_assignment_pointer', 'promotion',
                          'promotion_branch', 'promotion_course', 'enrolment_discount') and relnamespace = 'public'::regnamespace`;
      const [fns] = await tx<{ n: number }[]>`select count(*)::int as n from pg_proc
        where proname like any (array['app_lead%', 'lead_%', 'promotion_%', 'enrolment_discount_%', 'app_can_%promotion', 'app_tenant_default_lead_sources'])`;
      return { changed, tables: left.n, functions: fns.n };
    });
    expect(out).toEqual({
      changed: expect.stringMatching(/changed its lead sources/),
      tables: 0,
      functions: 0,
    });
  });
});

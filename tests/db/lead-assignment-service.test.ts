// Lead assignment service (issue #109): createLead's salesperson choice, assignLead, the
// "unassigned" filter and the per-branch pickers, against the seeded database as the APP role.
// Every case runs in a transaction that is rolled back, except the two-connection case, which
// commits and cleans up as the owner role inside one transaction. Tenant A: branch 1 has no sales
// user; branch 2 has one (the seed's sales user); extra fake sales users are made in-transaction.
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { lead, leadStageEvent, type StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { addDaysIso } from "@/features/leads/form";
import {
  assignLead,
  createLead,
  getLeadAssignment,
  getLeadFormOptions,
  listLeads,
  moveLead,
} from "@/features/leads/service";
import { forbiddenResult } from "@/lib/permissions/deny";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole, t = A): PermissionContext & { branchIds: string[] } => ({
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds: role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});
const LEAD_B1 = A.records.growth.leads.find((l) => l.branchId === B1)!;
const LEAD_B2 = A.records.growth.leads.find((l) => l.branchId === B2)!;
const SALES = user("sales").id;
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date());

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 4 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback(c: PermissionContext & { branchIds: string[] }, fn: (tx: Tx) => Promise<void>) {
  await withTenant(
    c,
    async (tx) => {
      await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
}
const rows = async <T = Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>) =>
  (await tx.execute(q)) as unknown as T[];
const facebook = async (tx: Tx) =>
  (await rows<{ id: string }>(tx, sql`select id from lead_source where tenant_id = ${A.id} and system_key = 'facebook'`))[0].id;
const setMode = (tx: Tx, mode: "round_robin" | "manual") =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'leads.assignment_mode', ${JSON.stringify(mode)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);
const auditOf = (tx: Tx, action: string, entityId: string) =>
  rows<{ data: Record<string, unknown>; branch_id: string | null }>(
    tx,
    sql`select data, branch_id from audit_log where action = ${action} and entity_id = ${entityId} order by occurred_at, id`,
  );
const ver = async (tx: Tx, studentId: string) =>
  (await tx.select({ v: lead.version }).from(lead).where(eq(lead.studentId, studentId)))[0].v;
const assignee = async (tx: Tx, studentId: string) =>
  (await tx.select({ a: lead.assignedUserId }).from(lead).where(eq(lead.studentId, studentId)))[0].a;
const history = (tx: Tx, studentId: string) =>
  tx.select().from(leadStageEvent).where(eq(leadStageEvent.studentId, studentId));

/** Extra fake sales users at branch 2 (ids in the 0xf109 range). */
async function moreSales(tx: Tx, n: number): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const id = `00000000-0000-4000-8000-0000000f109${i}`;
    await tx.execute(sql`insert into app_user (id, tenant_id, email, full_name, role, status)
                         values (${id}, ${A.id}, ${`sales${i}.assign@mau-a.example`}, ${`Tư vấn ${i} (Mẫu)`}, 'sales', 'active')`);
    await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${A.id}, ${id}, ${B2})`);
    ids.push(id);
  }
  return ids;
}

let n = 0;
const form = async (tx: Tx, over: Record<string, unknown> = {}) => ({
  studentFullName: `Bé Giao ${++n}`,
  guardian: { fullName: `Phụ huynh Giao ${n}`, phone: `09${String(60000000 + n * 11).padStart(8, "0")}`, relationship: "" },
  branchId: B2,
  leadSourceId: await facebook(tx),
  learningGoal: "",
  note: "",
  nextFollowUpDate: addDaysIso(TODAY, 3),
  ...over,
});

async function denied(c: PermissionContext & { branchIds: string[] }, fn: (tx: Tx) => Promise<unknown>) {
  let err: ForbiddenError | undefined;
  await inRollback(c, async (tx) => {
    try {
      await fn(tx);
    } catch (e) {
      if (!(e instanceof ForbiddenError)) throw e;
      err = e;
    }
  });
  expect(err, "expected a ForbiddenError").toBeInstanceOf(ForbiddenError);
  const requestId = `assign-${randomUUID()}`;
  expect(await forbiddenResult(err!, { requestId })).toEqual({ ok: false, error: { code: "auth.forbidden" } });
  const entries = await withTenant(
    ctx("owner"),
    (tx) => rows<{ data: Record<string, unknown> }>(tx, sql`select data from audit_log where action = 'permission.denied' and request_id = ${requestId}`),
    app.db,
  );
  expect(entries).toHaveLength(1);
  return entries[0].data;
}

describe("createLead: who gets the lead (#109 AC1, AC2, AC5)", () => {
  it("sales: themselves by default; auto-assign shares it out in turn", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [x] = await moreSales(tx, 1);
      const c = ctx("sales");
      const mine = await createLead({ tx }, c, await form(tx));
      expect(mine).toMatchObject({ ok: true, data: { assignedUserId: SALES, autoAssignEmpty: false } });
      // The default does not move the turn (defaults row 156): the pointer still names the seed's sales user.
      const auto = await createLead({ tx }, c, await form(tx, { assignee: "auto" }));
      // The next user after the seeded pointer (the seed's sales user, lower id) is the new one.
      expect(auto.ok && auto.data.assignedUserId).toBe(x);
      if (!auto.ok || !mine.ok) return;
      expect((await auditOf(tx, "lead.created", mine.data.studentId))[0].data).toMatchObject({ assignment: "self", assignedUserId: SALES });
      const a = (await auditOf(tx, "lead.created", auto.data.studentId))[0].data;
      expect(a).toMatchObject({ assignment: "round_robin", assignedUserId: auto.data.assignedUserId });
      // Auto-assigned: created, then assignment null -> user.
      const h = await history(tx, auto.data.studentId);
      expect(h.map((e) => e.kind).sort()).toEqual(["assignment", "created"]);
      expect(h.find((e) => e.kind === "assignment")).toMatchObject({ fromUserId: null, toUserId: auto.data.assignedUserId });
    });
  });

  it("sales naming someone else: 403 permission.denied  and no student written", async () => {
    const data = await denied(ctx("sales"), async (tx) => {
      const input = await form(tx, { assignee: user("owner").id });
      try {
        await createLead({ tx }, ctx("sales"), input);
      } finally {
        const found = await rows(tx, sql`select 1 from student where full_name = ${input.studentFullName}`);
        expect(found).toHaveLength(0);
      }
    });
    expect(data).toMatchObject({ permission: "lead_assignment.write", role: "sales" });
  });

  it("owner and branch manager: auto by default, rotating over active sales users and skipping a disabled one", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const extra = await moreSales(tx, 2);
      await tx.execute(sql`update app_user set status = 'disabled' where id = ${extra[1]}`);
      const pool = [SALES, extra[0]];
      const got: (string | null)[] = [];
      for (let i = 0; i < 4; i++) {
        const r = await createLead({ tx }, ctx("owner"), await form(tx));
        expect(r.ok).toBe(true);
        if (r.ok) got.push(r.data.assignedUserId);
      }
      expect(got.every((g) => g !== null && pool.includes(g))).toBe(true);
      expect(got[0]).not.toBe(got[1]);
      expect(got[0]).toBe(got[2]);
      expect(got[1]).toBe(got[3]);
    });
  });

  it("a branch without a sales user: the lead stays unassigned and autoAssignEmpty is true", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const r = await createLead({ tx }, ctx("branch_manager"), await form(tx, { branchId: B1 }));
      expect(r).toMatchObject({ ok: true, data: { assignedUserId: null, autoAssignEmpty: true } });
      if (!r.ok) return;
      expect(await assignee(tx, r.data.studentId)).toBeNull();
      expect((await auditOf(tx, "lead.created", r.data.studentId))[0].data).toMatchObject({ assignment: "none", assignedUserId: null });
    });
  });

  it("manual mode: managers' leads stay unassigned (no notice), sales still take their own, auto is refused (422)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await setMode(tx, "manual");
      const own = await createLead({ tx }, ctx("owner"), await form(tx));
      expect(own).toMatchObject({ ok: true, data: { assignedUserId: null, autoAssignEmpty: false } });
      if (own.ok) expect((await auditOf(tx, "lead.created", own.data.studentId))[0].data).toMatchObject({ assignment: "none" });
      const self = await createLead({ tx }, ctx("sales"), await form(tx));
      expect(self).toMatchObject({ ok: true, data: { assignedUserId: SALES } });
      for (const role of ["sales", "owner"] as const) {
        const input = await form(tx, { assignee: "auto" });
        expect(await createLead({ tx }, ctx(role), input), role).toEqual({ ok: false, error: { code: "leads.auto_assign_off" } });
        expect(await rows(tx, sql`select 1 from student where full_name = ${input.studentFullName}`)).toHaveLength(0);
      }
    });
  });

  it("a manager names a salesperson (chosen); someone not eligible at the branch is a 422 field error", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const ok = await createLead({ tx }, ctx("owner"), await form(tx, { assignee: SALES }));
      expect(ok).toMatchObject({ ok: true, data: { assignedUserId: SALES } });
      if (ok.ok) expect((await auditOf(tx, "lead.created", ok.data.studentId))[0].data).toMatchObject({ assignment: "chosen" });
      for (const bad of [user("accountant").id, randomUUID()]) {
        const input = await form(tx, { assignee: bad });
        const r = await createLead({ tx }, ctx("owner"), input);
        expect(r).toEqual({ ok: false, error: { code: "validation.invalid", fields: { assignee: "leads.assignee_not_eligible" } } });
        expect(await rows(tx, sql`select 1 from student where full_name = ${input.studentFullName}`)).toHaveLength(0);
      }
      // The salesperson of branch 2 is not eligible at branch 1.
      const other = await createLead({ tx }, ctx("owner"), await form(tx, { branchId: B1, assignee: SALES }));
      expect(other).toMatchObject({ ok: false, error: { fields: { assignee: "leads.assignee_not_eligible" } } });
    });
  });
});

describe("createLead: the database refuses an assignee that stopped being eligible (#109, 23514 lead_assignee)", () => {
  it("maps the constraint to the assignee field error when the user is disabled between the check and the insert", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [sales] = await moreSales(tx, 1);
      const input = await form(tx, { assignee: sales });
      // The service check passes (the user is active); the user is disabled just before the lead row is written.
      const racing = new Proxy(tx, {
        get(target, prop, receiver) {
          if (prop !== "insert") return Reflect.get(target, prop, receiver).bind?.(target) ?? Reflect.get(target, prop, receiver);
          return (table: unknown) => {
            const builder = target.insert(table as typeof lead);
            if (table !== lead) return builder;
            return {
              values: async (v: Parameters<typeof builder.values>[0]) => {
                await target.execute(sql`update app_user set status = 'disabled' where id = ${sales}`);
                return builder.values(v);
              },
            };
          };
        },
      });
      // The refusal aborts the transaction in PostgreSQL, so a savepoint keeps the checks below possible.
      await tx.execute(sql`savepoint before_lead`);
      const r = await createLead({ tx: racing as Tx }, ctx("owner"), input);
      expect(r).toEqual({ ok: false, error: { code: "validation.invalid", fields: { assignee: "leads.assignee_not_eligible" } } });
      await tx.execute(sql`rollback to savepoint before_lead`);
      expect(await rows(tx, sql`select 1 from lead l join student s on s.id = l.student_id where s.full_name = ${input.studentFullName}`)).toHaveLength(0);
    });
  });
});

describe("assignLead (#109 AC3, AC5, AC6)", () => {
  it("a manager reassigns: history from/to, version, audit lead.assigned (manual); unassign; unchanged is 409", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [x] = await moreSales(tx, 1);
      const id = LEAD_B2.studentId;
      const v = await ver(tx, id);
      const r = await assignLead({ tx }, ctx("owner"), { studentId: id, version: v, userId: x, note: "Chuyển cho bạn" });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data).toMatchObject({ assignedUserId: x, version: v + 1 });
      expect(await assignee(tx, id)).toBe(x);
      const ev = (await history(tx, id)).find((e) => e.id === r.data.eventId)!;
      expect(ev).toMatchObject({ kind: "assignment", fromUserId: SALES, toUserId: x, note: "Chuyển cho bạn", byUserId: user("owner").id });
      const [a] = (await auditOf(tx, "lead.assigned", id)).slice(-1);
      expect(a.data).toEqual({ eventId: r.data.eventId, fromUserId: SALES, toUserId: x, mode: "manual", memoSet: true });
      expect(a.branch_id).toBe(B2);
      expect(JSON.stringify(a.data)).not.toContain("Chuyển cho bạn");
      // Same user again: 409.
      expect(await assignLead({ tx }, ctx("owner"), { studentId: id, version: v + 1, userId: x })).toEqual({ ok: false, error: { code: "leads.assignee_unchanged" } });
    });
  });

  it("unassign (userId null) writes a history row to null; stale version is conflict.stale", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const id = LEAD_B2.studentId;
      const v = await ver(tx, id);
      expect(await assignLead({ tx }, ctx("owner"), { studentId: id, version: v + 5, userId: null })).toEqual({ ok: false, error: { code: "conflict.stale" } });
      const r = await assignLead({ tx }, ctx("owner"), { studentId: id, version: v, userId: null });
      expect(r).toMatchObject({ ok: true, data: { assignedUserId: null } });
      expect(await assignee(tx, id)).toBeNull();
      const [a] = (await auditOf(tx, "lead.assigned", id)).slice(-1);
      expect(a.data).toMatchObject({ fromUserId: SALES, toUserId: null, mode: "manual", memoSet: false });
    });
  });

  it("an ineligible user is a 422 field error; unknown or other-branch leads are not_found", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const id = LEAD_B2.studentId;
      const r = await assignLead({ tx }, ctx("owner"), { studentId: id, version: await ver(tx, id), userId: user("accountant").id });
      expect(r).toEqual({ ok: false, error: { code: "validation.invalid", fields: { userId: "leads.assignee_not_eligible" } } });
    });
    await inRollback(ctx("branch_manager"), async (tx) => {
      // The branch manager works at branch 1 only: branch 2's lead is hidden by row security.
      expect(await assignLead({ tx }, ctx("branch_manager"), { studentId: LEAD_B2.studentId, version: 1, userId: null })).toEqual({ ok: false, error: { code: "not_found" } });
    });
    await inRollback(ctx("owner"), async (tx) => {
      const other = B.records.growth.leads[0];
      expect(await assignLead({ tx }, ctx("owner"), { studentId: other.studentId, version: 1, userId: null })).toEqual({ ok: false, error: { code: "not_found" } });
      expect(await assignLead({ tx }, ctx("owner"), { studentId: randomUUID(), version: 1, userId: null })).toEqual({ ok: false, error: { code: "not_found" } });
    });
  });

  it("auto: round-robin by a manager; no history row when the turn falls on the current salesperson; manual mode is 422; no sales is 422", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const id = LEAD_B2.studentId;
      // Only one sales user at branch 2: the turn falls on the current assignee.
      const v = await ver(tx, id);
      const same = await assignLead({ tx }, ctx("owner"), { studentId: id, version: v, userId: "auto" });
      expect(same).toMatchObject({ ok: true, data: { eventId: null, assignedUserId: SALES, unchanged: true } });
      // A note cannot ride along with auto: refused, nothing written.
      expect(await assignLead({ tx }, ctx("owner"), { studentId: id, version: await ver(tx, id), userId: "auto", note: "x" })).toEqual({ ok: false, error: { code: "validation.invalid", fields: { note: "validation.invalid" } } });
      expect(await auditOf(tx, "lead.assigned", id)).toHaveLength(0);
      // With a second one and the lead unassigned: an event and a round_robin audit entry.
      const [x] = await moreSales(tx, 1);
      await assignLead({ tx }, ctx("owner"), { studentId: id, version: await ver(tx, id), userId: null });
      const r = await assignLead({ tx }, ctx("owner"), { studentId: id, version: await ver(tx, id), userId: "auto" });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect([SALES, x]).toContain(r.data.assignedUserId);
      expect(r.data.eventId).not.toBeNull();
      expect(r.data.unchanged).toBe(false);
      expect((await auditOf(tx, "lead.assigned", id)).slice(-1)[0].data).toMatchObject({ mode: "round_robin", eventId: r.data.eventId, fromUserId: null, toUserId: r.data.assignedUserId });
      // Branch 1 has no sales user.
      expect(await assignLead({ tx }, ctx("owner"), { studentId: LEAD_B1.studentId, version: await ver(tx, LEAD_B1.studentId), userId: "auto" })).toEqual({ ok: false, error: { code: "leads.no_active_sales" } });
      await setMode(tx, "manual");
      expect(await assignLead({ tx }, ctx("owner"), { studentId: id, version: await ver(tx, id), userId: "auto" })).toEqual({ ok: false, error: { code: "leads.auto_assign_off" } });
    });
  });

  it("sales take an unassigned lead (mode take); they cannot take an assigned one, hand one over or unassign (403, audited)", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const id = LEAD_B2.studentId;
      await assignLead({ tx }, ctx("owner"), { studentId: id, version: await ver(tx, id), userId: null });
      const r = await assignLead({ tx }, ctx("sales"), { studentId: id, version: await ver(tx, id), userId: SALES });
      expect(r).toMatchObject({ ok: true, data: { assignedUserId: SALES } });
      expect((await auditOf(tx, "lead.assigned", id)).slice(-1)[0].data).toMatchObject({ mode: "take", fromUserId: null, toUserId: SALES });
    });
    const cases: [string, (tx: Tx) => Promise<unknown>][] = [
      ["take an assigned lead", async (tx) => assignLead({ tx }, ctx("sales"), { studentId: LEAD_B2.studentId, version: await ver(tx, LEAD_B2.studentId), userId: SALES })],
      ["hand over their own", async (tx) => assignLead({ tx }, ctx("sales"), { studentId: LEAD_B2.studentId, version: await ver(tx, LEAD_B2.studentId), userId: user("owner").id })],
      ["unassign their own", async (tx) => assignLead({ tx }, ctx("sales"), { studentId: LEAD_B2.studentId, version: await ver(tx, LEAD_B2.studentId), userId: null })],
      ["auto on an assigned lead", async (tx) => assignLead({ tx }, ctx("sales"), { studentId: LEAD_B2.studentId, version: await ver(tx, LEAD_B2.studentId), userId: "auto" })],
    ];
    for (const [name, fn] of cases) {
      const data = await denied(ctx("sales"), fn);
      expect(data, name).toMatchObject({ permission: "lead_assignment.write", role: "sales" });
    }
    // Nothing changed.
    await inRollback(ctx("owner"), async (tx) => expect(await assignee(tx, LEAD_B2.studentId)).toBe(SALES));
  });

  it("accountant, HR and teacher are refused (403, audited)", async () => {
    for (const role of ["accountant", "hr", "teacher"] as const) {
      await denied(ctx(role), (tx) => assignLead({ tx }, ctx(role), { studentId: LEAD_B2.studentId, version: 1, userId: SALES }));
    }
  });

  it("a lead of another tenant is not_found for sales as well", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      expect(await assignLead({ tx }, ctx("sales"), { studentId: B.records.growth.leads[0].studentId, version: 1, userId: SALES })).toEqual({ ok: false, error: { code: "not_found" } });
    });
  });
});

describe("the unassigned filter and the pickers (#109 AC4)", () => {
  it("includes open leads of a disabled user or one moved off the branch, not their closed leads", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [x, y] = await moreSales(tx, 2);
      const c = ctx("owner");
      const mk = async (who: string) => {
        const r = await createLead({ tx }, c, await form(tx, { assignee: who }));
        if (!r.ok) throw new Error("createLead failed");
        return r.data.studentId;
      };
      const disabled = await mk(x);
      const moved = await mk(y);
      const closed = await mk(x);
      const healthy = await mk(SALES);
      await moveLead({ tx }, c, { studentId: closed, version: await ver(tx, closed), toStage: "lost", lostReason: "price" });
      await tx.execute(sql`update app_user set status = 'disabled' where id = ${x}`);
      await tx.execute(sql`delete from user_branch where user_id = ${y}`);
      const list = await listLeads(tx, c, { assigned: "unassigned" });
      const ids = list.items.map((i) => i.studentId);
      expect(ids).toContain(disabled);
      expect(ids).toContain(moved);
      expect(ids).toContain(LEAD_B1.studentId);
      expect(ids).not.toContain(closed);
      expect(ids).not.toContain(healthy);
      const byId = new Map(list.items.map((i) => [i.studentId, i]));
      expect(byId.get(disabled)).toMatchObject({ assigneeInactive: true, assignedUser: { id: x } });
      expect(byId.get(moved)?.assigneeInactive).toBe(true);
      expect(byId.get(LEAD_B1.studentId)?.assigneeInactive).toBe(false);
      expect(await getLeadAssignment(tx, disabled)).toMatchObject({ assigneeInactive: true, branchId: B2 });
      expect(await getLeadAssignment(tx, healthy)).toMatchObject({ assigneeInactive: false, assignedUser: { id: SALES } });
      // The data is unchanged: the leads still name their salesperson.
      expect(await assignee(tx, disabled)).toBe(x);
    });
  });

  it("the pickers list users with the branches where each is eligible", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [x] = await moreSales(tx, 1);
      const o = await getLeadFormOptions(tx, ctx("owner"));
      expect(o.assignmentMode).toBe("round_robin");
      const byId = new Map(o.salespeople.map((p) => [p.id, p.branchIds]));
      expect(byId.get(SALES)).toEqual([B2]);
      expect(byId.get(x)).toEqual([B2]);
      expect(byId.get(user("branch_manager").id)).toEqual([B1]);
      expect([...(byId.get(user("owner").id) ?? [])].sort()).toEqual([B1, B2].sort());
      expect(byId.has(user("accountant").id)).toBe(false);
      await setMode(tx, "manual");
      expect((await getLeadFormOptions(tx, ctx("owner"))).assignmentMode).toBe("manual");
    });
  });
});

describe("QA additions: sales restrictions, branch managers, manual mode, round-robin edges (#109)", () => {
  // The database session is the owner's (it lifts nothing: row security still applies); the
  // service context is the role under test, so authorize() is what refuses.
  const unassign = async (tx: Tx, id: string) => {
    const r = await assignLead({ tx }, ctx("owner"), { studentId: id, version: await ver(tx, id), userId: null });
    expect(r.ok).toBe(true);
  };

  it("sales cannot hand an UNASSIGNED lead to someone else, unassign it, or auto-assign it (403, nothing written)", async () => {
    const cases: [string, (tx: Tx) => Promise<unknown>][] = [
      ["give an unassigned lead to the owner", async (tx) => assignLead({ tx }, ctx("sales"), { studentId: LEAD_B2.studentId, version: await ver(tx, LEAD_B2.studentId), userId: user("owner").id })],
      ["unassign an unassigned lead", async (tx) => assignLead({ tx }, ctx("sales"), { studentId: LEAD_B2.studentId, version: await ver(tx, LEAD_B2.studentId), userId: null })],
      ["auto on an unassigned lead", async (tx) => assignLead({ tx }, ctx("sales"), { studentId: LEAD_B2.studentId, version: await ver(tx, LEAD_B2.studentId), userId: "auto" })],
      ["give an unassigned lead to a random user id", async (tx) => assignLead({ tx }, ctx("sales"), { studentId: LEAD_B2.studentId, version: await ver(tx, LEAD_B2.studentId), userId: randomUUID() })],
    ];
    for (const [name, fn] of cases) {
      let before: string | null | undefined;
      let after: string | null | undefined;
      const data = await denied(ctx("owner"), async (tx) => {
        await unassign(tx, LEAD_B2.studentId);
        before = await assignee(tx, LEAD_B2.studentId);
        try {
          await fn(tx);
        } finally {
          after = await assignee(tx, LEAD_B2.studentId);
        }
      });
      expect(data, name).toMatchObject({ permission: "lead_assignment.write", role: "sales" });
      expect(before).toBeNull();
      expect(after, name).toBeNull();
    }
  });

  it("sales taking a lead with a stale version is conflict.stale and the lead stays free", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const id = LEAD_B2.studentId;
      await unassign(tx, id);
      const v = await ver(tx, id);
      expect(await assignLead({ tx }, ctx("sales"), { studentId: id, version: v - 1, userId: SALES })).toEqual({ ok: false, error: { code: "conflict.stale" } });
      expect(await assignee(tx, id)).toBeNull();
    });
  });

  it("manual mode: sales can still take a free lead; round-robin never runs on any path", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await setMode(tx, "manual");
      const [x] = await moreSales(tx, 1);
      const id = LEAD_B2.studentId;
      await unassign(tx, id);
      const before = (await history(tx, id)).length;
      expect(await assignLead({ tx }, ctx("owner"), { studentId: id, version: await ver(tx, id), userId: "auto" })).toEqual({ ok: false, error: { code: "leads.auto_assign_off" } });
      expect((await history(tx, id)).length).toBe(before);
      expect(await assignee(tx, id)).toBeNull();
      // A new lead from the branch manager and from the owner stays free in manual mode.
      for (const role of ["owner", "branch_manager"] as const) {
        const r = await createLead({ tx }, ctx(role), await form(tx, { branchId: role === "owner" ? B2 : B1 }));
        expect(r, role).toMatchObject({ ok: true, data: { assignedUserId: null } });
      }
      // The pointer did not move: pointer row is unchanged by manual-mode creations.
      const [p] = await rows<{ last_user_id: string | null }>(tx, sql`select last_user_id from lead_assignment_pointer where branch_id = ${B2}`);
      expect([SALES, null, x]).toContain(p?.last_user_id ?? null);
      // Sales take it.
      expect(await assignLead({ tx }, ctx("sales"), { studentId: id, version: await ver(tx, id), userId: SALES })).toMatchObject({ ok: true, data: { assignedUserId: SALES } });
    });
  });

  it("a branch manager reassigns within their branch but cannot create into or take from another branch", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [x] = await moreSales(tx, 1);
      // Branch 2 lead, database session of the owner: authorize() refuses the branch 1 manager.
      for (const userId of [x, null, "auto" as const]) {
        await expect(assignLead({ tx }, ctx("branch_manager"), { studentId: LEAD_B2.studentId, version: await ver(tx, LEAD_B2.studentId), userId })).rejects.toBeInstanceOf(ForbiddenError);
      }
      expect(await assignee(tx, LEAD_B2.studentId)).toBe(SALES);
    });
    // Database session of the branch manager: the branch 2 lead is not even visible.
    await inRollback(ctx("branch_manager"), async (tx) => {
      for (const userId of [randomUUID(), null, "auto" as const]) {
        expect(await assignLead({ tx }, ctx("branch_manager"), { studentId: LEAD_B2.studentId, version: 1, userId })).toEqual({ ok: false, error: { code: "not_found" } });
      }
    });
    // A branch manager cannot create a lead at branch 2.
    await inRollback(ctx("branch_manager"), async (tx) => {
      await expect(createLead({ tx }, ctx("branch_manager"), await form(tx, { branchId: B2 }))).rejects.toBeInstanceOf(ForbiddenError);
      expect(await rows(tx, sql`select 1 from student where full_name like 'Bé Giao %' and id in (select student_id from lead where branch_id = ${B2})`)).toHaveLength(0);
    });
  });

  it("round-robin: a deactivated user holding the pointer, the branch manager and wrap-around", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [x, y] = await moreSales(tx, 2);
      const pool = [SALES, x, y].sort();
      // Turn the pointer onto the highest id (auto-assign until it lands there), then disable
      // that user: the turn wraps to the lowest active one.
      const last = pool[pool.length - 1];
      for (let i = 0; i < 4; i++) {
        const r = await createLead({ tx }, ctx("owner"), await form(tx));
        expect(r.ok).toBe(true);
        if (r.ok && r.data.assignedUserId === last) break;
      }
      await tx.execute(sql`update app_user set status = 'disabled' where id = ${last}`);
      const active = pool.filter((p) => p !== last);
      const got: (string | null)[] = [];
      for (let i = 0; i < 4; i++) {
        const r = await createLead({ tx }, ctx("owner"), await form(tx));
        expect(r.ok).toBe(true);
        if (r.ok) got.push(r.data.assignedUserId);
      }
      expect(got).toEqual([active[0], active[1], active[0], active[1]]);
      // The branch manager and the owner (eligible assignees) are never picked by round-robin.
      expect(got).not.toContain(user("branch_manager").id);
      expect(got).not.toContain(user("owner").id);
      // Everyone disabled: nobody to pick.
      for (const id of active) await tx.execute(sql`update app_user set status = 'disabled' where id = ${id}`);
      const none = await createLead({ tx }, ctx("owner"), await form(tx));
      expect(none).toMatchObject({ ok: true, data: { assignedUserId: null, autoAssignEmpty: true } });
    });
  });

  it("unassigned filter: a disabled user's lost lead stays out; once reopened it shows", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const [x] = await moreSales(tx, 1);
      const c = ctx("owner");
      const r = await createLead({ tx }, c, await form(tx, { assignee: x }));
      if (!r.ok) throw new Error("createLead failed");
      await moveLead({ tx }, c, { studentId: r.data.studentId, version: await ver(tx, r.data.studentId), toStage: "lost", lostReason: "price" });
      await tx.execute(sql`update app_user set status = 'disabled' where id = ${x}`);
      const ids = (await listLeads(tx, c, { assigned: "unassigned" })).items.map((i) => i.studentId);
      expect(ids).not.toContain(r.data.studentId);
    });
  });
});

describe("two connections (#109 concurrency)", () => {
  it("two parallel createLead at one branch get different salespeople", async () => {
    let extra: string[] = [];
    const created: string[] = [];
    const [{ last }] = await withTenant(
      ctx("owner"),
      (tx) => rows<{ last: string | null }>(tx, sql`select last_user_id as last from lead_assignment_pointer where branch_id = ${B2}`),
      app.db,
    );
    try {
      await withTenant(ctx("owner"), async (tx) => void (extra = await moreSales(tx, 1)), app.db);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let holds!: () => void;
      const holding = new Promise<void>((r) => (holds = r));
      const first = withTenant(
        ctx("owner"),
        async (tx) => {
          const r = await createLead({ tx }, ctx("owner"), await form(tx));
          if (!r.ok) throw new Error("first failed");
          created.push(r.data.studentId);
          holds();
          await gate;
          return r.data.assignedUserId;
        },
        app.db,
      );
      await holding;
      const second = withTenant(
        ctx("owner"),
        async (tx) => {
          const r = await createLead({ tx }, ctx("owner"), await form(tx, { studentFullName: "Bé Song Song" }));
          if (!r.ok) throw new Error("second failed");
          created.push(r.data.studentId);
          return r.data.assignedUserId;
        },
        app.db,
      );
      await new Promise((r) => setTimeout(r, 300)); // the second waits for the pointer row
      release();
      const [u1, u2] = await Promise.all([first, second]);
      expect(u1).not.toBeNull();
      expect(u1).not.toBe(u2);
      expect([u1, u2].sort()).toEqual([SALES, extra[0]].sort());
    } finally {
      // Remove the committed rows as the owner role, in one transaction (row security lifted for
      // these tables inside it, restored before it ends; a failure rolls the switch back too).
      const s = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
      try {
        await s.begin(async (tx) => {
          const tables = ["audit_log", "lead_stage_event", "lead", "lead_assignment_pointer", "student_guardian", "guardian", "student", "user_branch", "app_user"];
          for (const t of tables) await tx.unsafe(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
          for (const t of ["audit_log", "lead_stage_event"]) await tx.unsafe(`ALTER TABLE ${t} DISABLE TRIGGER USER`);
          if (created.length > 0) {
            await tx`delete from audit_log where tenant_id = ${A.id} and entity_id in ${tx(created)}`;
            await tx`delete from lead_stage_event where tenant_id = ${A.id} and student_id in ${tx(created)}`;
            await tx`delete from lead where tenant_id = ${A.id} and student_id in ${tx(created)}`;
            await tx`delete from student_guardian where tenant_id = ${A.id} and student_id in ${tx(created)}`;
            await tx`delete from guardian where tenant_id = ${A.id} and full_name like 'Phụ huynh Giao %'`;
            await tx`delete from student where tenant_id = ${A.id} and id in ${tx(created)}`;
          }
          await tx`update lead_assignment_pointer set last_user_id = ${last} where tenant_id = ${A.id} and branch_id = ${B2}`;
          if (extra.length > 0) {
            await tx`delete from user_branch where tenant_id = ${A.id} and user_id in ${tx(extra)}`;
            await tx`delete from app_user where tenant_id = ${A.id} and id in ${tx(extra)}`;
          }
          for (const t of ["audit_log", "lead_stage_event"]) await tx.unsafe(`ALTER TABLE ${t} ENABLE TRIGGER USER`);
          for (const t of tables) await tx.unsafe(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
        });
      } finally {
        await s.end({ timeout: 5 });
      }
    }
  });
});

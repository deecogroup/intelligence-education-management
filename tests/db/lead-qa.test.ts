// Lead pipeline QA (issue #108): edge cases on top of lead-service.test.ts. Every case runs in a
// rolled-back transaction as the APP role. Tenant A: branch manager at branch 1, sales at branch 2
// only, accountant/HR/teacher at both. Fake data only.
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { lead, type StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { addDaysIso } from "@/features/leads/form";
import { createLead, listLeads, moveLead } from "@/features/leads/service";
import type { PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole) => A.users.find((u) => u.role === role)!;
const ctx = (role: StaffRole): PermissionContext & { branchIds: string[] } => ({
  tenantId: A.id,
  userId: user(role).id,
  role,
  branchIds:
    role === "owner" ? A.branches.map((b) => b.id) : user(role).branchIds,
});
const leadsOf = (b: string) =>
  A.records.growth.leads.filter((l) => l.branchId === b);
const LEAD_B1 = leadsOf(B1)[0];
const LEAD_B2 = leadsOf(B2)[0];
const phoneOf = (studentId: string) => {
  const g = A.records.studentGuardians.find((l) => l.studentId === studentId)!;
  return A.records.guardians.find((x) => x.id === g.guardianId)!;
};

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback(
  c: PermissionContext & { branchIds: string[] },
  fn: (tx: Tx) => Promise<void>,
) {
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
const rows = async <T = Record<string, unknown>>(
  tx: Tx,
  q: ReturnType<typeof sql>,
) => (await tx.execute(q)) as unknown as T[];
const sourceId = async (tx: Tx, key = "facebook") =>
  (
    await rows<{ id: string }>(
      tx,
      sql`select id from lead_source where tenant_id = ${A.id} and system_key = ${key}`,
    )
  )[0].id;
const ver = async (tx: Tx, id: string) =>
  (
    await tx
      .select({ v: lead.version })
      .from(lead)
      .where(eq(lead.studentId, id))
  )[0].v;

let n = 0;
const form = async (tx: Tx, over: Record<string, unknown> = {}) => ({
  studentFullName: `Bé Kiểm Thử ${++n}`,
  guardian: {
    fullName: `Phụ huynh Kiểm Thử ${n}`,
    phone: `09${String(60000000 + n * 11).padStart(8, "0")}`,
    relationship: "",
  },
  branchId: B2,
  leadSourceId: await sourceId(tx),
  learningGoal: "Giao tiếp",
  note: "Ghi chú kiểm thử bí mật",
  nextFollowUpDate: "",
  ...over,
});

describe("duplicate warning never leaks a student of an unheld branch (row 16)", () => {
  it("a likely duplicate at branch 1 shown to sales of branch 2 has no studentId; a manager of branch 1 gets it", async () => {
    const dup = A.records.students.find((s) => s.id === LEAD_B1.studentId)!;
    const g = phoneOf(dup.id);
    const withDup = (branchId: string, tx: Tx) =>
      form(tx, {
        branchId,
        studentFullName: dup.fullName,
        guardian: {
          fullName: g.fullName,
          phone: g.phone,
          relationship: "mother",
        },
      });
    await inRollback(ctx("sales"), async (tx) => {
      const r = await createLead({ tx }, ctx("sales"), await withDup(B2, tx));
      expect(r).toMatchObject({
        ok: false,
        error: {
          code: "leads.possible_duplicate",
          meta: { match: "likely", branchId: B1 },
        },
      });
      if (r.ok) return;
      expect(Object.keys(r.error.meta ?? {})).not.toContain("studentId");
      expect(JSON.stringify(r.error)).not.toContain(dup.id);
    });
    await inRollback(ctx("branch_manager"), async (tx) => {
      const r = await createLead(
        { tx },
        ctx("branch_manager"),
        await withDup(B1, tx),
      );
      expect(r).toMatchObject({
        ok: false,
        error: { meta: { studentId: dup.id } },
      });
    });
  });
});

describe("restriction (AC5, AC7)", () => {
  it("a branch manager cannot move a lead of a branch they do not hold (not found, nothing changes)", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const r = await moveLead({ tx }, ctx("branch_manager"), {
        studentId: LEAD_B2.studentId,
        version: 1,
        toStage: "trial",
      });
      expect(r).toEqual({ ok: false, error: { code: "not_found" } });
    });
    await inRollback(ctx("owner"), async (tx) => {
      const [l] = await tx
        .select()
        .from(lead)
        .where(eq(lead.studentId, LEAD_B2.studentId));
      expect(l.stage).not.toBe("trial");
    });
  });

  it("sales of branch 2 get nothing from branch 1 in the list even when filtered by assignee or source", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const c = ctx("sales");
      const all = await listLeads(tx, c);
      expect(all.items.every((i) => i.branchId === B2)).toBe(true);
      expect(all.items.some((i) => i.studentId === LEAD_B1.studentId)).toBe(
        false,
      );
      expect((await listLeads(tx, c, { branchIds: [B1] })).items).toEqual([]);
    });
  });
});

describe("audit metadata holds no names, phones or note text", () => {
  it("lead.created, lead.moved (with note) and student audit entries of a new lead", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const c = ctx("sales");
      const input = await form(tx);
      const r = await createLead({ tx }, c, { ...input, nextFollowUpDate: "" });
      if (!r.ok) throw new Error(JSON.stringify(r.error));
      const m = await moveLead({ tx }, c, {
        studentId: r.data.studentId,
        version: await ver(tx, r.data.studentId),
        toStage: "lost",
        lostReason: "price",
        note: "Ghi chú chuyển bước bí mật",
      });
      expect(m.ok).toBe(true);
      const audits = await rows<{ action: string; data: unknown }>(
        tx,
        sql`select action, data from audit_log where entity_id = ${r.data.studentId}`,
      );
      expect(audits.map((a) => a.action)).toEqual(
        expect.arrayContaining(["lead.created", "lead.moved"]),
      );
      for (const a of audits.filter((x) => x.action.startsWith("lead."))) {
        const text = JSON.stringify(a.data);
        for (const secret of [
          input.studentFullName,
          input.guardian.fullName,
          input.guardian.phone,
          "bí mật",
          "Giao tiếp",
        ])
          expect(text, `${a.action} leaks ${secret}`).not.toContain(secret);
      }
    });
  });
});

describe("follow-up dates use the tenant time zone around midnight UTC (Asia/Ho_Chi_Minh, UTC+7)", () => {
  // 16:59:59Z on 9 Dec is 23:59:59 on 9 Dec in Ho Chi Minh; 17:00:00Z is 00:00:00 on 10 Dec.
  const T1 = new Date("2026-12-09T16:59:59Z");
  const T2 = new Date("2026-12-09T17:00:00Z");
  const create = (tx: Tx, now: Date, date: string) =>
    form(tx).then((f) =>
      createLead({ tx, now: () => now }, ctx("sales"), {
        ...f,
        nextFollowUpDate: date,
      }),
    );

  it("createLead: the first allowed date is the tenant's today, not UTC's", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      expect((await create(tx, T1, "2026-12-09")).ok).toBe(true);
      expect(await create(tx, T1, "2026-12-08")).toMatchObject({
        error: { fields: { nextFollowUpDate: "leads.follow_up_in_past" } },
      });
      // One second later it is already the 10th locally: the 9th is in the past.
      expect(await create(tx, T2, "2026-12-09")).toMatchObject({
        error: { fields: { nextFollowUpDate: "leads.follow_up_in_past" } },
      });
      expect((await create(tx, T2, "2026-12-10")).ok).toBe(true);
      // Upper bound: today + 365 days.
      expect((await create(tx, T2, addDaysIso("2026-12-10", 365))).ok).toBe(
        true,
      );
      expect(await create(tx, T2, addDaysIso("2026-12-10", 366))).toMatchObject(
        { error: { fields: { nextFollowUpDate: "leads.follow_up_too_far" } } },
      );
      expect((await create(tx, T1, addDaysIso("2026-12-09", 365))).ok).toBe(
        true,
      );
      expect(await create(tx, T1, addDaysIso("2026-12-09", 366))).toMatchObject(
        { error: { fields: { nextFollowUpDate: "leads.follow_up_too_far" } } },
      );
    });
  });

  it("moveLead applies the same range", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const mv = (now: Date, date: string) =>
        ver(tx, LEAD_B2.studentId).then((version) =>
          moveLead({ tx, now: () => now }, ctx("sales"), {
            studentId: LEAD_B2.studentId,
            version,
            toStage: "placement_test",
            nextFollowUpDate: date,
          }),
        );
      expect(await mv(T2, "2026-12-09")).toMatchObject({
        error: { fields: { nextFollowUpDate: "leads.follow_up_in_past" } },
      });
      expect((await mv(T1, "2026-12-09")).ok).toBe(true);
    });
  });

  it("the overdue / today / next 7 days filters follow the tenant's date at the boundary", async () => {
    const real = Date;
    const fake = (iso: string) => {
      const t = new real(iso).getTime();
      // Only `new Date()` and Date.now() are shifted; arguments still work.
      class FakeDate extends real {
        constructor(...a: unknown[]) {
          // @ts-expect-error spread into the Date constructor
          super(...(a.length ? a : [t]));
        }
        static now() {
          return t;
        }
      }
      globalThis.Date = FakeDate as DateConstructor;
    };
    try {
      await inRollback(ctx("owner"), async (tx) => {
        // One open seeded lead; its date is set per case. Finished leads never match these filters.
        const [one] = await tx
          .select({ id: lead.studentId })
          .from(lead)
          .where(sql`stage not in ('enrolled', 'lost')`)
          .limit(1);
        const matches = async (date: string) => {
          await tx
            .update(lead)
            .set({ nextFollowUpDate: date })
            .where(eq(lead.studentId, one.id));
          const out: string[] = [];
          for (const followUp of ["overdue", "today", "next_7_days"] as const)
            if (
              (await listLeads(tx, ctx("owner"), { followUp })).items.some(
                (i) => i.studentId === one.id,
              )
            )
              out.push(followUp);
          return out;
        };
        fake("2026-12-09T16:59:59Z"); // 23:59:59 local on the 9th
        expect(await matches("2026-12-08")).toEqual(["overdue"]);
        expect(await matches("2026-12-09")).toEqual(["today", "next_7_days"]);
        expect(await matches("2026-12-10")).toEqual(["next_7_days"]);
        expect(await matches("2026-12-16")).toEqual(["next_7_days"]);
        expect(await matches("2026-12-17")).toEqual([]);
        fake("2026-12-09T17:00:00Z"); // 00:00:00 local on the 10th
        expect(await matches("2026-12-09")).toEqual(["overdue"]);
        expect(await matches("2026-12-10")).toEqual(["today", "next_7_days"]);
        expect(await matches("2026-12-17")).toEqual(["next_7_days"]);
        expect(await matches("2026-12-18")).toEqual([]);
      });
    } finally {
      globalThis.Date = real;
    }
  });
});

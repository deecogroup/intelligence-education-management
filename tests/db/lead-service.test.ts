// Lead pipeline service (issue #108): createLead, moveLead, markLeadEnrolled (through
// createEnrolment), the reads, and the restriction tests (AC5-AC7) against the seeded database as
// the APP role. Every case runs in a transaction that is rolled back. Tenant A: the branch manager
// works at branch 1, sales at branch 2 only, the accountant, HR and teacher at both.
import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import {
  enrolment,
  guardian,
  lead,
  leadStageEvent,
  student,
  studentGuardian,
  type StaffRole,
} from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { createEnrolment } from "@/features/enrolments/service";
import {
  createLead,
  enabledStages,
  getLeadBoard,
  getLeadFormOptions,
  getLeadHistory,
  getLeadNote,
  listLeads,
  markLeadEnrolled,
  moveLead,
} from "@/features/leads/service";
import { addDaysIso } from "@/features/leads/form";
import { forbiddenResult } from "@/lib/permissions/deny";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const user = (role: StaffRole, t = A) => t.users.find((u) => u.role === role)!;
const ctx = (
  role: StaffRole,
  t = A,
): PermissionContext & { branchIds: string[] } => ({
  tenantId: t.id,
  userId: user(role, t).id,
  role,
  branchIds:
    role === "owner" ? t.branches.map((b) => b.id) : user(role, t).branchIds,
});
const leadsOf = (t: typeof A, branchId: string) =>
  t.records.growth.leads.filter((l) => l.branchId === branchId);
const LEAD_B1 = leadsOf(A, B1)[0];
const LEAD_B2 = leadsOf(A, B2)[0];
const studentOf = (id: string) => A.records.students.find((s) => s.id === id)!;
const phoneOf = (studentId: string) => {
  const g = A.records.studentGuardians.find((l) => l.studentId === studentId)!;
  return A.records.guardians.find((x) => x.id === g.guardianId)!;
};
const SHARED = A.records.courses.find((c) => c.branchIds.length === 2)!;
const TODAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Ho_Chi_Minh",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).format(new Date());
const SOURCE_KEYS = [
  "walk_in",
  "phone",
  "facebook",
  "zalo",
  "website",
  "referral",
  "other",
];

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
): Promise<void> {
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
type Q = ReturnType<typeof sql>;
const rows = async <T = Record<string, unknown>>(tx: Tx, q: Q) =>
  (await tx.execute(q)) as unknown as T[];
const sourceId = async (tx: Tx, key: string) =>
  (
    await rows<{ id: string }>(
      tx,
      sql`select id from lead_source where tenant_id = ${A.id} and system_key = ${key}`,
    )
  )[0].id;
const auditOf = (tx: Tx, action: string, entityId: string) =>
  rows<{ data: Record<string, unknown>; branch_id: string | null }>(
    tx,
    sql`select data, branch_id from audit_log where action = ${action} and entity_id = ${entityId} order by occurred_at, id`,
  );
const setSetting = (tx: Tx, key: string, value: boolean) =>
  tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, ${key}, ${JSON.stringify(value)}::jsonb)
                 on conflict (tenant_id, key) do update set value = excluded.value`);

/** The lead's current version (the seed's round-robin assignment already bumped it). */
const ver = async (tx: Tx, studentId: string) =>
  (
    await tx
      .select({ v: lead.version })
      .from(lead)
      .where(eq(lead.studentId, studentId))
  )[0].v;

let n = 0;
const form = async (tx: Tx, over: Record<string, unknown> = {}) => ({
  studentFullName: `Bé Mẫu ${++n}`,
  guardian: {
    fullName: `Phụ huynh Mẫu ${n}`,
    phone: `09${String(70000000 + n * 7).padStart(8, "0")}`,
    relationship: "",
  },
  branchId: B2,
  leadSourceId: over.leadSourceId ?? (await sourceId(tx, "facebook")),
  learningGoal: "Giao tiếp",
  note: "Hỏi lớp buổi tối",
  nextFollowUpDate: addDaysIso(TODAY, 3),
  ...over,
});

/** The refusal as the entry point answers it: `auth.forbidden` plus exactly one permission.denied entry. */
async function denied(
  c: PermissionContext & { branchIds: string[] },
  fn: (tx: Tx) => Promise<unknown>,
) {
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
  const requestId = `lead-${randomUUID()}`;
  expect(await forbiddenResult(err!, { requestId })).toEqual({
    ok: false,
    error: { code: "auth.forbidden" },
  });
  const entries = await withTenant(
    ctx("owner"),
    (tx) =>
      rows<{ data: Record<string, unknown> }>(
        tx,
        sql`select data from audit_log where action = 'permission.denied' and request_id = ${requestId}`,
      ),
    app.db,
  );
  expect(entries).toHaveLength(1);
  return entries[0].data;
}

describe("createLead (AC1)", () => {
  it("sales adds a lead: student in status lead, parent, lead row in the first stage, history and audit", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const input = await form(tx);
      const r = await createLead({ tx }, ctx("sales"), input);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const id = r.data.studentId;
      const [s] = await tx.select().from(student).where(eq(student.id, id));
      expect(s).toMatchObject({
        status: "lead",
        branchId: B2,
        fullName: input.studentFullName,
        learningGoal: "Giao tiếp",
        leadSource: null,
      });
      expect(s.dateOfBirth).toBeNull();
      const [l] = await tx.select().from(lead).where(eq(lead.studentId, id));
      expect(l).toMatchObject({
        stage: "enquiry",
        branchId: B2,
        assignedUserId: user("sales").id,
        nextFollowUpDate: addDaysIso(TODAY, 3),
        note: "Hỏi lớp buổi tối",
        leadSourceId: input.leadSourceId,
        version: 1,
      });
      // The note is on the read models and the profile read.
      expect(await getLeadNote(tx, id)).toBe("Hỏi lớp buổi tối");
      const listed = await listLeads(tx, ctx("sales"));
      expect(listed.items.find((r) => r.studentId === id)?.note).toBe(
        "Hỏi lớp buổi tối",
      );
      const links = await tx
        .select()
        .from(studentGuardian)
        .where(eq(studentGuardian.studentId, id));
      expect(links).toHaveLength(1);
      // Relationship left blank is saved as "other" (defaults row 149).
      expect(links[0]).toMatchObject({
        relationship: "other",
        isPrimary: true,
      });
      const events = await tx
        .select()
        .from(leadStageEvent)
        .where(eq(leadStageEvent.studentId, id));
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        kind: "created",
        toStage: "enquiry",
        byUserId: user("sales").id,
      });
      const [a] = await auditOf(tx, "lead.created", id);
      expect(a.data).toEqual({
        stage: "enquiry",
        sourceId: input.leadSourceId,
        assignedUserId: user("sales").id,
        followUpSet: true,
        memoSet: true,
        assignment: "self",
      });
      expect(a.branch_id).toBe(B2);
      expect(JSON.stringify(a.data)).not.toContain("Hỏi lớp");
      expect(await auditOf(tx, "student.created", id)).toHaveLength(1);
      expect(await auditOf(tx, "student.guardian_linked", id)).toHaveLength(1);
    });
  });

  it("a branch manager's lead at a branch without sales stays unassigned (round-robin finds nobody); optional fields may be left empty", async () => {
    await inRollback(ctx("branch_manager"), async (tx) => {
      const r = await createLead(
        { tx },
        ctx("branch_manager"),
        await form(tx, {
          branchId: B1,
          learningGoal: "",
          note: "",
          nextFollowUpDate: "",
          guardian: {
            fullName: "Phụ huynh Mẫu",
            phone: "0971112223",
            relationship: "father",
          },
        }),
      );
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const [l] = await tx
        .select()
        .from(lead)
        .where(eq(lead.studentId, r.data.studentId));
      expect(l).toMatchObject({
        assignedUserId: null,
        note: null,
        nextFollowUpDate: null,
      });
      const [a] = await auditOf(tx, "lead.created", r.data.studentId);
      expect(a.data).toMatchObject({
        assignedUserId: null,
        followUpSet: false,
        memoSet: false,
      });
    });
  });

  it("a phone of an existing parent links the lead as a sibling (defaults row 38)", async () => {
    const existing = phoneOf(LEAD_B2.studentId);
    await inRollback(ctx("sales"), async (tx) => {
      const before = await tx.select({ id: guardian.id }).from(guardian);
      const r = await createLead(
        { tx },
        ctx("sales"),
        await form(tx, {
          studentFullName: "Bé Khác Hẳn",
          guardian: {
            fullName: "Tên khác",
            phone: existing.phone,
            relationship: "mother",
          },
        }),
      );
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(await tx.select({ id: guardian.id }).from(guardian)).toHaveLength(
        before.length,
      );
      const links = await tx
        .select()
        .from(studentGuardian)
        .where(eq(studentGuardian.studentId, r.data.studentId));
      expect(links.map((l) => l.guardianId)).toEqual([existing.id]);
      const [a] = await auditOf(tx, "student.created", r.data.studentId);
      expect(a.data).toMatchObject({
        familyReused: true,
        duplicateOverridden: false,
      });
    });
  });

  it("the same name and phone is a likely duplicate; the override saves it (defaults row 16)", async () => {
    const dup = studentOf(LEAD_B2.studentId);
    const g = phoneOf(dup.id);
    await inRollback(ctx("sales"), async (tx) => {
      const input = await form(tx, {
        studentFullName: dup.fullName,
        guardian: {
          fullName: g.fullName,
          phone: g.phone,
          relationship: "mother",
        },
      });
      const r = await createLead({ tx }, ctx("sales"), input);
      expect(r).toMatchObject({
        ok: false,
        error: {
          code: "leads.possible_duplicate",
          meta: {
            match: "likely",
            studentCode: dup.studentCode,
            branchId: B2,
            studentId: dup.id,
          },
        },
      });
    });
    await inRollback(ctx("sales"), async (tx) => {
      const input = await form(tx, {
        studentFullName: dup.fullName,
        guardian: {
          fullName: g.fullName,
          phone: g.phone,
          relationship: "mother",
        },
        overrideDuplicate: true,
      });
      const r = await createLead({ tx }, ctx("sales"), input);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const [a] = await auditOf(tx, "student.created", r.data.studentId);
      expect(a.data).toMatchObject({
        familyReused: true,
        duplicateOverridden: true,
      });
    });
  });

  it("a similar name with the same phone is a possible duplicate; the student's id is withheld from another branch's staff", async () => {
    const dup = studentOf(LEAD_B1.studentId);
    const g = phoneOf(dup.id);
    // Same words in another order = similar.
    const words = dup.fullName.split(" ");
    const similar = [words[0], ...words.slice(1).reverse()].join(" ");
    expect(similar).not.toBe(dup.fullName);
    await inRollback(ctx("sales"), async (tx) => {
      const r = await createLead(
        { tx },
        ctx("sales"),
        await form(tx, {
          studentFullName: similar,
          guardian: {
            fullName: g.fullName,
            phone: g.phone,
            relationship: "mother",
          },
        }),
      );
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.error.code).toBe("leads.possible_duplicate");
      expect(r.error.meta).toMatchObject({
        match: "possible",
        studentCode: dup.studentCode,
        branchId: B1,
      });
      expect(r.error.meta).not.toHaveProperty("studentId");
    });
  });

  it("validates input: required fields, source, follow-up range and retired source", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const base = await form(tx);
      const bad = await createLead({ tx }, ctx("sales"), {
        ...base,
        studentFullName: " ",
        leadSourceId: "",
        guardian: { fullName: "", phone: "123", relationship: "" },
      });
      expect(bad).toMatchObject({
        ok: false,
        error: {
          code: "validation.invalid",
          fields: {
            studentFullName: "validation.required",
            leadSourceId: "validation.required",
            "guardian.fullName": "validation.required",
            "guardian.phone": "students.invalid_phone",
          },
        },
      });
      expect(
        await createLead({ tx }, ctx("sales"), {
          ...base,
          nextFollowUpDate: addDaysIso(TODAY, -1),
        }),
      ).toMatchObject({
        error: { fields: { nextFollowUpDate: "leads.follow_up_in_past" } },
      });
      expect(
        await createLead({ tx }, ctx("sales"), {
          ...base,
          nextFollowUpDate: addDaysIso(TODAY, 366),
        }),
      ).toMatchObject({
        error: { fields: { nextFollowUpDate: "leads.follow_up_too_far" } },
      });
      expect(
        (
          await createLead({ tx }, ctx("sales"), {
            ...base,
            nextFollowUpDate: addDaysIso(TODAY, 365),
          })
        ).ok,
      ).toBe(true);
      expect(
        await createLead({ tx }, ctx("sales"), {
          ...(await form(tx)),
          note: "x".repeat(1001),
        }),
      ).toMatchObject({ error: { fields: { note: "validation.too_long" } } });
      expect(
        await createLead({ tx }, ctx("sales"), {
          ...(await form(tx)),
          unknown: 1,
        }),
      ).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
    });
    await inRollback(ctx("owner"), async (tx) => {
      const input = await form(tx);
      await tx.execute(
        sql`update lead_source set status = 'retired' where id = ${input.leadSourceId}`,
      );
      expect(await createLead({ tx }, ctx("owner"), input)).toMatchObject({
        ok: false,
        error: { fields: { leadSourceId: "leads.source_retired" } },
      });
    });
  });
});

describe("moveLead (AC2, AC3)", () => {
  const move = async (
    tx: Tx,
    c: PermissionContext,
    over: Record<string, unknown> = {},
  ) => {
    const studentId =
      (over.studentId as string | undefined) ?? LEAD_B2.studentId;
    return moveLead({ tx }, c, {
      studentId,
      toStage: "placement_test",
      ...over,
      version: over.version ?? (await ver(tx, studentId)),
    });
  };

  it("moves a lead with a note and a follow-up date: history row, new version, audit", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const date = addDaysIso(TODAY, 5);
      const v0 = await ver(tx, LEAD_B2.studentId);
      const r = await move(tx, ctx("sales"), {
        note: "Hẹn kiểm tra thứ bảy",
        nextFollowUpDate: date,
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.data.version).toBe(v0 + 1);
      const [l] = await tx
        .select()
        .from(lead)
        .where(eq(lead.studentId, LEAD_B2.studentId));
      expect(l).toMatchObject({
        stage: "placement_test",
        version: v0 + 1,
        nextFollowUpDate: date,
      });
      const [e] = await tx
        .select()
        .from(leadStageEvent)
        .where(eq(leadStageEvent.id, r.data.eventId));
      expect(e).toMatchObject({
        kind: "stage",
        fromStage: "enquiry",
        toStage: "placement_test",
        note: "Hẹn kiểm tra thứ bảy",
        byUserId: user("sales").id,
        lostReason: null,
      });
      const [a] = await auditOf(tx, "lead.moved", LEAD_B2.studentId);
      expect(a.data).toEqual({
        eventId: r.data.eventId,
        fromStage: "enquiry",
        toStage: "placement_test",
        lostReason: null,
        automatic: false,
        memoSet: true,
        followUpChanged: true,
      });
      expect(JSON.stringify(a.data)).not.toContain("kiểm tra thứ bảy");
    });
  });

  it("the follow-up date is unchanged when not given and cleared with an empty value", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const [before] = await tx
        .select()
        .from(lead)
        .where(eq(lead.studentId, LEAD_B2.studentId));
      const r = await move(tx, ctx("sales"));
      expect(r.ok).toBe(true);
      const [kept] = await tx
        .select()
        .from(lead)
        .where(eq(lead.studentId, LEAD_B2.studentId));
      expect(kept.nextFollowUpDate).toBe(before.nextFollowUpDate);
      const cleared = await move(tx, ctx("sales"), {
        toStage: "trial",
        nextFollowUpDate: "",
      });
      expect(cleared.ok).toBe(true);
      const [after] = await tx
        .select()
        .from(lead)
        .where(eq(lead.studentId, LEAD_B2.studentId));
      expect(after.nextFollowUpDate).toBeNull();
      const [a] = (await auditOf(tx, "lead.moved", LEAD_B2.studentId)).slice(
        -1,
      );
      expect(a.data).toMatchObject({ followUpChanged: true, memoSet: false });
    });
  });

  it("lost needs a reason and a reason is only for lost (AC3)", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      expect(await move(tx, ctx("sales"), { toStage: "lost" })).toMatchObject({
        ok: false,
        error: { fields: { lostReason: "leads.lost_reason_required" } },
      });
      expect(
        await move(tx, ctx("sales"), { toStage: "lost", lostReason: "" }),
      ).toMatchObject({
        ok: false,
        error: { fields: { lostReason: "leads.lost_reason_required" } },
      });
      expect(
        await move(tx, ctx("sales"), { toStage: "trial", lostReason: "price" }),
      ).toMatchObject({
        ok: false,
        error: {
          code: "validation.invalid",
          fields: { lostReason: "validation.invalid" },
        },
      });
      expect(
        await move(tx, ctx("sales"), {
          toStage: "lost",
          lostReason: "nonsense",
        }),
      ).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      const r = await move(tx, ctx("sales"), {
        toStage: "lost",
        lostReason: "price",
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const [l] = await tx
        .select()
        .from(lead)
        .where(eq(lead.studentId, LEAD_B2.studentId));
      expect(l).toMatchObject({ stage: "lost", lostReason: "price" });
      const [e] = await tx
        .select()
        .from(leadStageEvent)
        .where(eq(leadStageEvent.id, r.data.eventId));
      expect(e).toMatchObject({ toStage: "lost", lostReason: "price" });
      // The student stays "lead" (defaults row 148).
      const [s] = await tx
        .select()
        .from(student)
        .where(eq(student.id, LEAD_B2.studentId));
      expect(s.status).toBe("lead");
      const [a] = await auditOf(tx, "lead.moved", LEAD_B2.studentId);
      expect(a.data).toMatchObject({ toStage: "lost", lostReason: "price" });
      // Reopening clears the reason.
      const back = await move(tx, ctx("sales"), { toStage: "enquiry" });
      expect(back.ok).toBe(true);
      const [l2] = await tx
        .select()
        .from(lead)
        .where(eq(lead.studentId, LEAD_B2.studentId));
      expect(l2).toMatchObject({ stage: "enquiry", lostReason: null });
    });
  });

  it("a stale version, the same stage and a move to enrolled are refused", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      expect(await move(tx, ctx("sales"), { version: 7 })).toEqual({
        ok: false,
        error: { code: "conflict.stale" },
      });
      expect(await move(tx, ctx("sales"), { toStage: "enquiry" })).toEqual({
        ok: false,
        error: { code: "leads.stage_unchanged" },
      });
      expect(await move(tx, ctx("sales"), { toStage: "enrolled" })).toEqual({
        ok: false,
        error: { code: "leads.enrolled_automatic" },
      });
      expect(
        await move(tx, ctx("sales"), { toStage: "nowhere" }),
      ).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      expect(
        await move(tx, ctx("sales"), {
          nextFollowUpDate: addDaysIso(TODAY, -2),
        }),
      ).toMatchObject({
        error: { fields: { nextFollowUpDate: "leads.follow_up_in_past" } },
      });
    });
  });

  it("a stage the center does not use cannot be moved into, but can be left", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await setSetting(tx, "leads.placement_test_stage", false);
      expect(await enabledStages(tx)).toEqual([
        "enquiry",
        "trial",
        "trial_done",
        "enrolled",
        "lost",
      ]);
      expect(
        await moveLead({ tx }, ctx("owner"), {
          studentId: LEAD_B2.studentId,
          version: await ver(tx, LEAD_B2.studentId),
          toStage: "placement_test",
        }),
      ).toEqual({ ok: false, error: { code: "leads.stage_not_used" } });
      await setSetting(tx, "leads.placement_test_stage", true);
      await setSetting(tx, "leads.trial_stages", false);
      expect(
        await moveLead({ tx }, ctx("owner"), {
          studentId: LEAD_B2.studentId,
          version: await ver(tx, LEAD_B2.studentId),
          toStage: "trial_done",
        }),
      ).toEqual({ ok: false, error: { code: "leads.stage_not_used" } });
      // The seed's branch-1 lead sits in the placement test: with that stage off it can still leave it.
      await setSetting(tx, "leads.placement_test_stage", false);
      const out = await moveLead({ tx }, ctx("owner"), {
        studentId: LEAD_B1.studentId,
        version: await ver(tx, LEAD_B1.studentId),
        toStage: "enquiry",
      });
      expect(out.ok).toBe(true);
    });
  });

  it("a lead of another branch or tenant is not found (AC7)", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      expect(
        await move(tx, ctx("sales"), {
          studentId: LEAD_B1.studentId,
          version: 3,
        }),
      ).toEqual({ ok: false, error: { code: "not_found" } });
      expect(
        await move(tx, ctx("sales"), {
          studentId: leadsOf(B, B.branches[0].id)[0].studentId,
          version: 1,
        }),
      ).toEqual({ ok: false, error: { code: "not_found" } });
      expect(
        await move(tx, ctx("sales"), { studentId: randomUUID(), version: 1 }),
      ).toEqual({ ok: false, error: { code: "not_found" } });
      // Control: the own-branch lead moves.
      expect((await move(tx, ctx("sales"))).ok).toBe(true);
    });
  });
});

describe("markLeadEnrolled through createEnrolment (AC4)", () => {
  const enrol = (
    tx: Tx,
    c: PermissionContext,
    studentId: string,
    over: Record<string, unknown> = {},
  ) =>
    createEnrolment({ tx }, c, {
      studentId,
      courseId: SHARED.id,
      startDate: addDaysIso(TODAY, 7),
      salespersonUserId: c.role === "sales" ? c.userId : "",
      ...over,
    });

  it("enrolling a lead moves it to enrolled with a history row and a lead.moved audit (automatic)", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const v0 = await ver(tx, LEAD_B2.studentId);
      const r = await enrol(tx, ctx("sales"), LEAD_B2.studentId);
      expect(r.ok).toBe(true);
      const [l] = await tx
        .select()
        .from(lead)
        .where(eq(lead.studentId, LEAD_B2.studentId));
      expect(l).toMatchObject({
        stage: "enrolled",
        lostReason: null,
        version: v0 + 1,
      });
      const events = await tx
        .select()
        .from(leadStageEvent)
        .where(eq(leadStageEvent.studentId, LEAD_B2.studentId));
      const ev = events.find((e) => e.toStage === "enrolled")!;
      expect(ev).toMatchObject({
        kind: "stage",
        fromStage: "enquiry",
        byUserId: user("sales").id,
      });
      const [a] = await auditOf(tx, "lead.moved", LEAD_B2.studentId);
      expect(a.data).toEqual({
        eventId: ev.id,
        fromStage: "enquiry",
        toStage: "enrolled",
        lostReason: null,
        automatic: true,
        memoSet: false,
        followUpChanged: false,
      });
      // The history stays readable for the student profile.
      const history = await getLeadHistory(tx, LEAD_B2.studentId);
      expect(history.map((h) => h.kind).sort()).toEqual([
        "assignment",
        "created",
        "stage",
      ]);
      expect(history.find((h) => h.kind === "stage")).toMatchObject({
        toStage: "enrolled",
        fromStage: "enquiry",
      });
      expect(history.find((h) => h.kind === "assignment")).toMatchObject({
        toUser: { id: user("sales").id },
      });
    });
  });

  it("a lost lead that enrols loses its reason", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      expect(
        (
          await moveLead({ tx }, ctx("sales"), {
            studentId: LEAD_B2.studentId,
            version: await ver(tx, LEAD_B2.studentId),
            toStage: "lost",
            lostReason: "price",
          })
        ).ok,
      ).toBe(true);
      expect((await enrol(tx, ctx("sales"), LEAD_B2.studentId)).ok).toBe(true);
      const [l] = await tx
        .select()
        .from(lead)
        .where(eq(lead.studentId, LEAD_B2.studentId));
      expect(l).toMatchObject({ stage: "enrolled", lostReason: null });
    });
  });

  it("an enrolled lead cannot go back while the enrolment is active", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      expect((await enrol(tx, ctx("sales"), LEAD_B2.studentId)).ok).toBe(true);
      expect(
        await moveLead({ tx }, ctx("sales"), {
          studentId: LEAD_B2.studentId,
          version: await ver(tx, LEAD_B2.studentId),
          toStage: "enquiry",
        }),
      ).toEqual({ ok: false, error: { code: "leads.has_active_enrolment" } });
    });
  });

  it("a student without a lead row, or a lead already enrolled, moves nothing", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await setSetting(tx, "payments.overdue_blocks_enrolment", false);
      const plain = A.records.students.find(
        (s) =>
          s.branchId === B2 &&
          s.status === "enrolled" &&
          s.importJobId === null &&
          !A.records.growth.leads.some((l) => l.studentId === s.id),
      )!;
      const before = (
        await rows(
          tx,
          sql`select count(*)::int as n from audit_log where action = 'lead.moved'`,
        )
      )[0];
      const r = await enrol(tx, ctx("owner"), plain.id, {
        overrideDuplicate: true,
      });
      expect(r.ok).toBe(true);
      expect(await markLeadEnrolled({ tx }, plain.id)).toEqual({
        moved: false,
      });
      expect(
        (
          await rows(
            tx,
            sql`select count(*)::int as n from audit_log where action = 'lead.moved'`,
          )
        )[0],
      ).toEqual(before);
      // Already enrolled: a second enrolment does not move it again.
      expect((await enrol(tx, ctx("owner"), LEAD_B2.studentId)).ok).toBe(true);
      expect(
        (
          await enrol(tx, ctx("owner"), LEAD_B2.studentId, {
            overrideDuplicate: true,
          })
        ).ok,
      ).toBe(true);
      expect(await auditOf(tx, "lead.moved", LEAD_B2.studentId)).toHaveLength(
        1,
      );
      expect(
        await markLeadEnrolled({ tx }, LEAD_B2.studentId),
      ).toEqual({ moved: false });
    });
  });

  it("the enrolment row stays when the lead moves (same transaction)", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const r = await enrol(tx, ctx("sales"), LEAD_B2.studentId);
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(
        await tx.select().from(enrolment).where(eq(enrolment.id, r.data.id)),
      ).toHaveLength(1);
    });
  });
});

describe("reads (AC2, AC5)", () => {
  it("lists a branch's leads with source, parent, own flag and a link-ready student id", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const list = await listLeads(tx, ctx("sales"));
      expect(list.total).toBe(leadsOf(A, B2).length);
      const row = list.items.find((i) => i.studentId === LEAD_B2.studentId)!;
      const g = phoneOf(LEAD_B2.studentId);
      expect(row).toMatchObject({
        studentCode: studentOf(LEAD_B2.studentId).studentCode,
        guardianFullName: g.fullName,
        guardianPhone: g.phone,
        branchId: B2,
        stage: "enquiry",
        lostReason: null,
      });
      expect(row.source).toMatchObject({
        systemKey: LEAD_B2.sourceKey,
        name: null,
      });
      expect(row.nextFollowUpDate).toBe(LEAD_B2.nextFollowUpDate);
      expect(row.stageChangedAt).toMatch(/^\d{4}-\d\d-\d\dT/);
      // Round-robin gave branch 2's lead to its only salesperson: own, highlighted (AC5).
      expect(row.assignedUser).toEqual({
        id: user("sales").id,
        fullName: user("sales").fullName,
      });
      expect(row.isOwn).toBe(true);
      expect(list.items.every((i) => i.branchId === B2)).toBe(true);
    });
  });

  it("sales see their own branch only; the manager and owner see their branches (AC5)", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      expect(
        (await listLeads(tx, ctx("sales"))).items.map((i) => i.branchId),
      ).not.toContain(B1);
    });
    await inRollback(ctx("branch_manager"), async (tx) => {
      const list = await listLeads(tx, ctx("branch_manager"));
      expect(list.items.every((i) => i.branchId === B1)).toBe(true);
      expect(list.items.some((i) => i.isOwn)).toBe(false);
      expect(list.total).toBe(leadsOf(A, B1).length);
    });
    await inRollback(ctx("owner"), async (tx) => {
      expect((await listLeads(tx, ctx("owner"))).total).toBe(
        A.records.growth.leads.length,
      );
      expect(
        (await listLeads(tx, ctx("owner"), { branchId: B1 })).items.every(
          (i) => i.branchId === B1,
        ),
      ).toBe(true);
      expect(
        (await listLeads(tx, ctx("owner"), { branchIds: [B2] })).items.every(
          (i) => i.branchId === B2,
        ),
      ).toBe(true);
    });
  });

  it("filters by salesperson, source and next follow-up date", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const c = ctx("sales");
      const mk = async (over: Record<string, unknown>) => {
        const r = await createLead({ tx }, c, await form(tx, over));
        if (!r.ok) throw new Error(JSON.stringify(r.error));
        return r.data.studentId;
      };
      const today = await mk({
        nextFollowUpDate: TODAY,
        leadSourceId: await sourceId(tx, "zalo"),
      });
      const soon = await mk({ nextFollowUpDate: addDaysIso(TODAY, 6) });
      const later = await mk({ nextFollowUpDate: addDaysIso(TODAY, 20) });
      const none = await mk({ nextFollowUpDate: "" });
      await tx
        .update(lead)
        .set({ nextFollowUpDate: addDaysIso(TODAY, -4) })
        .where(eq(lead.studentId, none));
      const mine = [today, soon, later, none];
      // The seed's own lead (a fixed date) is left out: only the leads made here are compared.
      const ids = async (f: Parameters<typeof listLeads>[2]) =>
        (await listLeads(tx, c, f)).items
          .map((i) => i.studentId)
          .filter((id) => mine.includes(id));
      expect(await ids({ followUp: "today" })).toEqual([today]);
      expect((await ids({ followUp: "next_7_days" })).sort()).toEqual(
        [today, soon].sort(),
      );
      expect(await ids({ followUp: "overdue" })).toEqual([none]);
      expect(await ids({ followUp: "not_set" })).toEqual([]);
      expect(await ids({ sourceId: await sourceId(tx, "zalo") })).toEqual([
        today,
      ]);
      expect((await ids({ assigned: "me" })).length).toBe(4);
      expect(await ids({ assigned: "unassigned" })).toEqual([]);
      expect((await ids({ assigned: user("sales").id })).length).toBe(4);
      expect(await ids({ assigned: randomUUID() })).toEqual([]);
      expect(await ids({ stage: "trial" })).toEqual([]);
      expect(await ids({ stage: "enquiry" })).toHaveLength(4);
      expect(
        await ids({ followUp: "today", sourceId: await sourceId(tx, "phone") }),
      ).toEqual([]);
      // A finished lead's date is not "to do".
      await moveLead({ tx }, c, {
        studentId: none,
        version: await ver(tx, none),
        toStage: "lost",
        lostReason: "price",
      });
      expect(await ids({ followUp: "overdue" })).toEqual([]);
    });
    await inRollback(ctx("branch_manager"), async (tx) => {
      // Branch 1's lead is unassigned (no salesperson there).
      expect(
        (await listLeads(tx, ctx("branch_manager"), { assigned: "unassigned" }))
          .total,
      ).toBe(leadsOf(A, B1).length);
      expect(
        (await listLeads(tx, ctx("branch_manager"), { assigned: "me" })).total,
      ).toBe(0);
    });
  });

  it("the list pages by 50, most recently moved first", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      for (let i = 0; i < 52; i++) {
        const r = await createLead(
          { tx },
          c,
          await form(tx, { branchId: B1, nextFollowUpDate: "" }),
        );
        expect(r.ok).toBe(true);
      }
      const total = A.records.growth.leads.length + 52;
      const p1 = await listLeads(tx, c, { page: 1 });
      const p2 = await listLeads(tx, c, { page: 2 });
      expect(p1.total).toBe(total);
      expect(p1.items).toHaveLength(50);
      expect(p2.items).toHaveLength(total - 50);
      const times = p1.items.map((i) => i.stageChangedAt);
      expect([...times].sort().reverse()).toEqual(times);
    });
  });

  it("the board has a column per enabled stage with counts, and shows a disabled stage while it holds leads", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      const board = await getLeadBoard(tx, c);
      expect(board.columns.map((x) => x.stage)).toEqual([
        "enquiry",
        "placement_test",
        "trial",
        "trial_done",
        "enrolled",
        "lost",
      ]);
      const byStage = Object.fromEntries(
        board.columns.map((x) => [x.stage, x]),
      );
      // Seed: branch 1's lead is in the placement test, branch 2's in the first stage.
      expect(byStage.placement_test.count).toBe(leadsOf(A, B1).length);
      expect(byStage.enquiry.count).toBe(leadsOf(A, B2).length);
      expect(byStage.enquiry.items[0]).toMatchObject({ stage: "enquiry" });
      expect(byStage.trial.count).toBe(0);
      await setSetting(tx, "leads.placement_test_stage", false);
      await setSetting(tx, "leads.trial_stages", false);
      const off = await getLeadBoard(tx, c);
      expect(off.columns.map((x) => [x.stage, x.enabled])).toEqual([
        ["enquiry", true],
        ["placement_test", false], // still holds a lead
        ["enrolled", true],
        ["lost", true],
      ]);
      const filtered = await getLeadBoard(tx, c, { branchId: B2 });
      expect(
        filtered.columns.find((x) => x.stage === "placement_test"),
      ).toBeUndefined();
      // Finished leads show on their column.
      await moveLead({ tx }, c, {
        studentId: LEAD_B2.studentId,
        version: await ver(tx, LEAD_B2.studentId),
        toStage: "lost",
        lostReason: "schedule",
      });
      const lost = (await getLeadBoard(tx, c)).columns.find(
        (x) => x.stage === "lost",
      )!;
      expect(lost.count).toBe(1);
      expect(lost.items[0]).toMatchObject({
        studentId: LEAD_B2.studentId,
        lostReason: "schedule",
      });
    });
  });

  it("offers the form its branches, active sources, stages and salespeople", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const o = await getLeadFormOptions(tx, ctx("sales"));
      expect(o.branches.map((b) => b.id)).toEqual([B2]);
      expect(o.sources.map((s) => s.systemKey)).toEqual(SOURCE_KEYS);
      expect(o.stages).toHaveLength(6);
      expect(o.salespeople.map((p) => p.id)).toContain(user("sales").id);
    });
    await inRollback(ctx("owner"), async (tx) => {
      const o = await getLeadFormOptions(tx, ctx("owner"));
      expect(o.branches.map((b) => b.id).sort()).toEqual([B1, B2].sort());
    });
    await inRollback(ctx("accountant"), async (tx) => {
      expect(
        (await getLeadFormOptions(tx, ctx("accountant"))).branches,
      ).toEqual([]);
    });
  });

  it("the history of a lead, newest first", async () => {
    await inRollback(ctx("sales"), async (tx) => {
      const h = await getLeadHistory(tx, LEAD_B2.studentId);
      // The seed made the lead and assigned it round-robin.
      expect(h.map((e) => e.kind).sort()).toEqual(["assignment", "created"]);
      expect(h.find((e) => e.kind === "created")).toMatchObject({
        toStage: "enquiry",
        fromStage: null,
      });
      await moveLead({ tx }, ctx("sales"), {
        studentId: LEAD_B2.studentId,
        version: await ver(tx, LEAD_B2.studentId),
        toStage: "trial",
        note: "Đã hẹn học thử",
      });
      const after = await getLeadHistory(tx, LEAD_B2.studentId);
      expect(after.map((e) => e.kind)).toHaveLength(3);
      expect(after[0].kind).toBe("stage");
      expect(after[0]).toMatchObject({
        fromStage: "enquiry",
        toStage: "trial",
        note: "Đã hẹn học thử",
        byUser: { id: user("sales").id, fullName: user("sales").fullName },
      });
    });
  });
});

describe("restrictions (AC5, AC6, AC7)", () => {
  const anyInput = async (tx: Tx) => form(tx, { branchId: B1 });

  it("HR and teachers are forbidden on every call (AC6), with one permission.denied entry each", async () => {
    for (const role of ["hr", "teacher"] as const) {
      const c = ctx(role);
      const checks: [string, (tx: Tx) => Promise<unknown>][] = [
        [
          "create",
          async (tx) =>
            createLead(
              { tx },
              c,
              await form(tx, {
                branchId: c.branchIds[0],
                leadSourceId: randomUUID(),
              }),
            ),
        ],
        [
          "move",
          (tx) =>
            moveLead({ tx }, c, {
              studentId: LEAD_B1.studentId,
              version: 3,
              toStage: "trial",
            }),
        ],
        ["list", (tx) => listLeads(tx, c)],
        ["board", (tx) => getLeadBoard(tx, c)],
        ["options", (tx) => getLeadFormOptions(tx, c)],
      ];
      for (const [name, fn] of checks) {
        const data = await denied(c, fn);
        expect({ role, name, role_: data.role }).toEqual({
          role,
          name,
          role_: role,
        });
        expect(String(data.permission)).toMatch(/^leads\.(read|write)$/);
      }
      // Row security shows them no history either.
      await inRollback(c, async (tx) => {
        expect(await getLeadHistory(tx, LEAD_B1.studentId)).toEqual([]);
        expect(await getLeadNote(tx, LEAD_B1.studentId)).toBeNull();
      });
    }
  });

  it("the accountant reads but cannot add or move", async () => {
    const c = ctx("accountant");
    await inRollback(c, async (tx) => {
      expect((await listLeads(tx, c)).total).toBe(
        A.records.growth.leads.length,
      );
      expect((await getLeadBoard(tx, c)).columns.length).toBeGreaterThan(0);
      expect(
        (await getLeadHistory(tx, LEAD_B1.studentId)).length,
      ).toBeGreaterThan(0);
    });
    expect(
      String(
        (
          await denied(c, async (tx) =>
            createLead({ tx }, c, await anyInput(tx)),
          )
        ).permission,
      ),
    ).toBe("leads.write");
    expect(
      String(
        (
          await denied(c, (tx) =>
            moveLead({ tx }, c, {
              studentId: LEAD_B1.studentId,
              version: 3,
              toStage: "trial",
            }),
          )
        ).permission,
      ),
    ).toBe("leads.write");
  });

  it("another tenant's ids are not found, never leaked (AC7)", async () => {
    const foreign = leadsOf(B, B.branches[0].id)[0];
    await inRollback(ctx("owner"), async (tx) => {
      expect(
        await moveLead({ tx }, ctx("owner"), {
          studentId: foreign.studentId,
          version: await ver(tx, LEAD_B2.studentId),
          toStage: "trial",
        }),
      ).toEqual({ ok: false, error: { code: "not_found" } });
      expect(await getLeadHistory(tx, foreign.studentId)).toEqual([]);
      const list = await listLeads(tx, ctx("owner"));
      expect(list.items.some((i) => i.studentId === foreign.studentId)).toBe(
        false,
      );
      // Another tenant's source id is not a source of this center.
      const [foreignSource] = await withTenant(
        ctx("owner", B),
        (t2) =>
          rows<{ id: string }>(
            t2,
            sql`select id from lead_source where tenant_id = ${B.id} limit 1`,
          ),
        app.db,
      );
      const r = await createLead(
        { tx },
        ctx("owner"),
        await form(tx, { leadSourceId: foreignSource.id }),
      );
      expect(r).toMatchObject({
        ok: false,
        error: { fields: { leadSourceId: "validation.invalid" } },
      });
    });
  });

  it("a branch the user does not hold: 403 with one permission.denied entry; the own branch works (AC7)", async () => {
    const sales = ctx("sales");
    // Naming an unheld branch (sales work at branch 2 only).
    const data = await denied(sales, async (tx) =>
      createLead({ tx }, sales, await form(tx, { branchId: B1 })),
    );
    expect(data).toMatchObject({ permission: "leads.write", role: "sales" });
    await denied(sales, (tx) => listLeads(tx, sales, { branchId: B1 }));
    await denied(sales, (tx) => getLeadBoard(tx, sales, { branchId: B1 }));
    // A branch of another tenant is refused the same way.
    await denied(sales, async (tx) =>
      createLead({ tx }, sales, await form(tx, { branchId: B.branches[0].id })),
    );
    // A lead of the unheld branch is hidden by row security: not found, not forbidden.
    await inRollback(sales, async (tx) => {
      expect(
        await moveLead({ tx }, sales, {
          studentId: LEAD_B1.studentId,
          version: 3,
          toStage: "trial",
        }),
      ).toEqual({ ok: false, error: { code: "not_found" } });
      // Controls: the own branch.
      expect(
        (await createLead({ tx }, sales, await form(tx, { branchId: B2 }))).ok,
      ).toBe(true);
      expect((await listLeads(tx, sales, { branchId: B2 })).total).toBe(
        leadsOf(A, B2).length + 1,
      );
      expect(
        (await getLeadBoard(tx, sales, { branchId: B2 })).columns.length,
      ).toBeGreaterThan(0);
    });
    // The branch manager's branch 1 mirrors it.
    const bm = ctx("branch_manager");
    await denied(bm, async (tx) =>
      createLead({ tx }, bm, await form(tx, { branchId: B2 })),
    );
    await inRollback(bm, async (tx) => {
      expect(
        (await createLead({ tx }, bm, await form(tx, { branchId: B1 }))).ok,
      ).toBe(true);
      // A lead at another branch shows the single-branch manager no note either.
      expect(await getLeadNote(tx, LEAD_B2.studentId)).toBeNull();
    });
  });
});

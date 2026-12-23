// Enrolment import and the lead pipeline (issue #271, defaults row 147), through the service and
// DbImportRepository as the APP role under row-level security: the commit moves the student's
// lead to enrolled (history row, lead.moved audit with automatic and importJobId), the undo moves
// it back with its stage and lost reason, and leaves it alone when a person moved it since or the
// student still has another active enrolment. Every test is rolled back, so the seed stays as is.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { strToU8 } from "fflate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { commitImport } from "@/features/import/commit";
import { DbImportRepository } from "@/features/import/repository";
import { runImportCheck, saveImportMapping, uploadImportFile, type ImportDeps } from "@/features/import/service";
import { undoImport } from "@/features/import/undo";
import { writeAudit } from "@/lib/audit/write";
import type { StaffContext } from "@/lib/auth/session";
import { MemoryFileStorage } from "@/lib/storage";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [, B2] = A.branches.map((b) => b.id);
const rec = A.records;
const [both, , monthly] = rec.courses;
// A branch-2 student with a lead row (stage enquiry in the seed).
const seedLead = rec.growth.leads.find((l) => l.branchId === B2)!;
const labels = { guardianFallbackName: (name: string) => name };

const owner: StaffContext = (() => {
  const u = A.users.find((x) => x.role === ("owner" as StaffRole))!;
  return { actorType: "user", tenantId: A.id, userId: u.id, role: "owner", branchIds: A.branches.map((b) => b.id) };
})();

let app: { db: Db; close: () => Promise<void> };
const storage = new MemoryFileStorage();
const depsFor = (tx: Tx): ImportDeps => ({
  storage,
  repo: new DbImportRepository(tx),
  newId: randomUUID,
  now: () => new Date(),
  audit: async (e) => {
    const student = e.action === "import.student_filled" || e.action === "import.student_enrolled";
    await writeAudit(tx, { action: e.action, entityType: student ? "student" : "import_job", entityId: student ? e.studentId : e.jobId, branchId: e.branchId, metadata: e.metadata });
  },
});

class Rollback extends Error {}
async function rolledBack<T>(fn: (d: ImportDeps, q: <R>(s: ReturnType<typeof sql>) => Promise<R[]>) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    owner,
    async (tx) => {
      // The seeded student has overdue tuition; the #120 block is not what is tested here.
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.overdue_blocks_enrolment', 'false'::jsonb)`);
      out = await fn(depsFor(tx), <R>(s: ReturnType<typeof sql>) => tx.execute(s) as unknown as Promise<R[]>);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
  return out as T;
}

async function commitEnrolment(d: ImportDeps, course = both) {
  const lines = ["Mã HV,Khóa học,Ngày bắt đầu,Trạng thái", `${studentCode},${course.name},01/11/2026,đang học`];
  const up = await uploadImportFile(d, owner, { branchId: B2, kind: "enrolments", fileName: "e.csv", contentType: "text/csv", bytes: strToU8(lines.join("\n")) });
  if (!up.ok) throw new Error("upload failed");
  await saveImportMapping(d, owner, { jobId: up.jobId, mapping: ["studentCode", "courseName", "startDate", "enrolmentStatus"] });
  const checked = await runImportCheck(d, owner, { jobId: up.jobId });
  if (!checked.ok) throw new Error(JSON.stringify(checked));
  const r = await commitImport(d, owner, { jobId: up.jobId }, labels);
  if (!r.ok) throw new Error(JSON.stringify(r));
  return { jobId: up.jobId, counts: r.counts };
}

const studentCode = rec.students.find((s) => s.id === seedLead.studentId)!.studentCode;

type Q = <R>(s: ReturnType<typeof sql>) => Promise<R[]>;
const leadRow = async (q: Q) => (await q<{ stage: string; lost_reason: string | null }>(sql`select stage, lost_reason from lead where student_id = ${seedLead.studentId}`))[0];
const stageEvents = (q: Q) =>
  q<{ id: string; from_stage: string | null; to_stage: string | null; lost_reason: string | null; by_user_id: string | null }>(
    sql`select id, from_stage, to_stage, lost_reason, by_user_id from lead_stage_event where student_id = ${seedLead.studentId} and kind = 'stage' order by occurred_at, id`,
  );
const moveAudits = (q: Q) => q<{ data: Record<string, unknown> }>(sql`select data from audit_log where action = 'lead.moved' and entity_id = ${seedLead.studentId} order by id`);

beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

describe("enrolment import moves leads (#271)", () => {
  it("AC1: the commit moves the lead to enrolled with a history row and an automatic lead.moved audit", async () => {
    const seen = await rolledBack(async (d, q) => {
      const before = await leadRow(q);
      const { jobId, counts } = await commitEnrolment(d);
      return {
        before,
        jobId,
        counts,
        after: await leadRow(q),
        events: await stageEvents(q),
        audits: await moveAudits(q),
        undoData: await q<{ undo_data: { lead?: Record<string, unknown> } }>(sql`select undo_data from import_row where import_job_id = ${jobId} and status = 'imported'`),
        committed: await q<{ data: Record<string, unknown> }>(sql`select data from audit_log where action = 'import.committed' and entity_id = ${jobId}`),
      };
    });
    expect(seen.after).toEqual({ stage: "enrolled", lost_reason: null });
    expect(seen.counts.leadsEnrolled).toBe(1);
    const moved = seen.events.at(-1)!;
    expect(moved).toMatchObject({ from_stage: seen.before.stage, to_stage: "enrolled", by_user_id: owner.userId });
    expect(seen.audits.at(-1)!.data).toEqual({
      eventId: moved.id,
      fromStage: seen.before.stage,
      toStage: "enrolled",
      lostReason: null,
      automatic: true,
      memoSet: false,
      followUpChanged: false,
      importJobId: seen.jobId,
    });
    expect(seen.undoData[0].undo_data.lead).toEqual({ eventId: moved.id, fromStage: seen.before.stage, lostReason: null });
    expect(seen.committed[0].data).toMatchObject({ enquiriesEnrolled: 1 });
  });

  it("a lost lead moves too, and the undo restores its stage and lost reason with a history row (AC2)", async () => {
    const seen = await rolledBack(async (d, q) => {
      await q(sql`select app_lead_move(${seedLead.studentId}::uuid, 'lost'::text, 'price'::text, null::text)`);
      const { jobId } = await commitEnrolment(d);
      const enrolled = await leadRow(q);
      const result = await undoImport(d, owner, { jobId });
      return {
        enrolled,
        result,
        after: await leadRow(q),
        events: await stageEvents(q),
        audits: await moveAudits(q),
        job: await q<{ summary: { undone: Record<string, number> } }>(sql`select summary from import_job where id = ${jobId}`),
        jobId,
      };
    });
    expect(seen.enrolled).toEqual({ stage: "enrolled", lost_reason: null });
    expect(seen.result).toMatchObject({ ok: true, counts: { leadsRestored: 1, leadsKept: 0 } });
    expect(seen.after).toEqual({ stage: "lost", lost_reason: "price" });
    const back = seen.events.at(-1)!;
    expect(back).toMatchObject({ from_stage: "enrolled", to_stage: "lost", lost_reason: "price", by_user_id: owner.userId });
    expect(seen.audits.at(-1)!.data).toEqual({
      eventId: back.id,
      fromStage: "enrolled",
      toStage: "lost",
      lostReason: "price",
      automatic: true,
      memoSet: false,
      followUpChanged: false,
      importJobId: seen.jobId,
    });
    expect(seen.job[0].summary.undone).toMatchObject({ leadsRestored: 1, leadsKept: 0 });
  });

  it("AC3: a lead a person moved after the import is left as it is, and the undo still succeeds", async () => {
    const seen = await rolledBack(async (d, q) => {
      const { jobId } = await commitEnrolment(d);
      // A person ends the enrolment, then moves the lead to another stage.
      await q(sql`select app_enrolment_end_manual(id, 'finished') from enrolment where import_job_id = ${jobId}`);
      await q(sql`select app_lead_move(${seedLead.studentId}::uuid, 'lost'::text, 'other'::text, null::text)`);
      const eventsBefore = (await stageEvents(q)).length;
      const result = await undoImport(d, owner, { jobId });
      return { result, after: await leadRow(q), eventsBefore, eventsAfter: (await stageEvents(q)).length };
    });
    expect(seen.result).toMatchObject({ ok: true, counts: { leadsRestored: 0, leadsKept: 1 } });
    expect(seen.after).toEqual({ stage: "lost", lost_reason: "other" });
    expect(seen.eventsAfter).toBe(seen.eventsBefore);
  });

  it("a lead whose student still has another active enrolment is left as it is", async () => {
    const seen = await rolledBack(async (d, q) => {
      // The student is already enrolled (no status to restore, so the undo is not blocked) and keeps
      // an active enrolment from before the import, while its lead is still at its first stage.
      await q(sql`update student set status = 'enrolled' where id = ${seedLead.studentId}`);
      await q(
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date) values (${A.id}, ${B2}, ${seedLead.studentId}, ${monthly.id}, '2026-10-01')`,
      );
      const { jobId } = await commitEnrolment(d);
      const result = await undoImport(d, owner, { jobId });
      return { result, after: await leadRow(q) };
    });
    expect(seen.result).toMatchObject({ ok: true, counts: { leadsRestored: 0, leadsKept: 1 } });
    expect(seen.after.stage).toBe("enrolled");
  });
});

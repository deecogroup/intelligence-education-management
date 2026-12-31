// Migration 0195_lesson_report_ai_assisted (issue #699 item 5, ADR 0031 §9): lesson_report.ai_assisted. The default, the
// check (no mark without a note), the app role's column grant under the unchanged write rule, and the rollback. What the
// portal functions return: portal-lessons.test.ts and portal-attendance.test.ts. Everything runs in a rolled-back
// transaction: a committed marked note would make the rollback tests of older migrations refuse.
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { UserContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0195, ROLLBACK_0195 } from "./rollback-0195";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const COURSE = A.records.courses.find((c) => c.branchIds.length === 2)!;
const ME = sc.teachers.find((t) => t.appUserId === A.users.find((u) => u.role === "teacher")!.id)!;
const ctx = (role: StaffRole): UserContext => {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
};

let app: { db: Db; close: () => Promise<void> };
let owner: postgres.Sql;
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
  owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {}, connection: { lock_timeout: 12_000 } });
});
afterAll(async () => {
  await app?.close();
  await owner?.end({ timeout: 5 });
});

class Rollback extends Error {}
const swallow = (e: unknown) => {
  if (!(e instanceof Rollback)) throw e;
};
type Row = { id: string; ai_assisted: boolean; teacher_note: string | null };
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
/** A report on a session of the teacher login that ended an hour ago (inside the teacher's window). */
async function withReport(note: string | null, fn: (tx: Tx, report: Row) => Promise<void>) {
  await withTenant(
    ctx("owner"),
    async (tx) => {
      const [c] = await rows<{ id: string }>(
        tx,
        sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
            values (${A.id}, ${B1}, ${COURSE.id}, ${`AI-${Date.now().toString(36)}`}, 'Lớp mẫu', '2020-01-01', 12, 'open') returning id`,
      );
      const [s] = await rows<{ id: string }>(
        tx,
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, status)
            values (${A.id}, ${B1}, ${c.id}, 1, now() - interval '2 hours', now() - interval '1 hour', ${ME.id}, 'taught') returning id`,
      );
      const [r] = await rows<Row>(
        tx,
        sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, coverage, topic, teacher_note)
            values (${A.id}, ${B1}, ${s.id}, ${c.id}, 'full', 'Bài mẫu', ${note}) returning id, ai_assisted, teacher_note`,
      );
      await fn(tx, r);
      throw new Rollback();
    },
    app.db,
  ).catch(swallow);
}
/** The constraint one statement breaks, or "ok". */
async function refusal(tx: Tx, q: ReturnType<typeof sql>): Promise<string> {
  await tx.execute(sql`savepoint s`);
  try {
    await tx.execute(q);
    await tx.execute(sql`release savepoint s`);
    return "ok";
  } catch (e) {
    await tx.execute(sql`rollback to savepoint s`);
    const err = ((e as { cause?: unknown }).cause ?? e) as { code?: string; constraint_name?: string };
    return err.constraint_name ?? err.code ?? "unknown";
  }
}

describe("lesson_report.ai_assisted (0195)", () => {
  it("is false unless set; the teacher sets it on their own report; a role that may not write the report cannot", async () => {
    await withReport("Cả lớp học tốt (mẫu)", async (tx, r) => {
      expect(r.ai_assisted).toBe(false);
      const mark = sql`update lesson_report set ai_assisted = true where id = ${r.id} returning ai_assisted`;
      await setRequestContext(tx, ctx("sales"));
      expect(await rows(tx, mark)).toEqual([]);
      await setRequestContext(tx, ctx("teacher"));
      expect(await rows(tx, mark)).toEqual([{ ai_assisted: true }]);
    });
  });

  it("cannot be set without a note, and a marked note cannot be cleared without clearing the mark", async () => {
    const CHECK = "lesson_report_ai_assisted_check";
    await withReport(null, async (tx, r) => {
      expect(await refusal(tx, sql`update lesson_report set ai_assisted = true where id = ${r.id}`)).toBe(CHECK);
      expect(await refusal(tx, sql`update lesson_report set ai_assisted = true, teacher_note = '  ' where id = ${r.id}`)).toBe(CHECK);
      expect(await refusal(tx, sql`update lesson_report set ai_assisted = true, teacher_note = 'Mẫu' where id = ${r.id}`)).toBe("ok");
      expect(await refusal(tx, sql`update lesson_report set teacher_note = null where id = ${r.id}`)).toBe(CHECK);
      expect(await refusal(tx, sql`update lesson_report set teacher_note = null, ai_assisted = false where id = ${r.id}`)).toBe("ok");
    });
  });
});

describe("rollback of 0195", () => {
  const PORTAL = ["app_portal_student_attendance", "app_portal_student_lesson"];

  it("refuses while a marked note exists", async () => {
    await owner
      .begin(async (q) => {
        await q.unsafe("ALTER TABLE lesson_report NO FORCE ROW LEVEL SECURITY; ALTER TABLE lesson_report DISABLE TRIGGER USER");
        const marked = await q`update lesson_report set teacher_note = 'Mẫu', ai_assisted = true where id = (select id from lesson_report limit 1) returning id`;
        expect(marked).toHaveLength(1);
        await q.unsafe("ALTER TABLE lesson_report ENABLE TRIGGER USER; ALTER TABLE lesson_report FORCE ROW LEVEL SECURITY");
        await expect(q.savepoint((sp) => sp.unsafe(ROLLBACK_0195))).rejects.toThrow(/written with AI help exist/);
        throw new Rollback();
      })
      .catch(swallow);
  });

  it("drops the column and restores both functions with their grants; re-applying ends where it started", async () => {
    await owner
      .begin(async (q) => {
        const state = async () => ({
          columns: (await q`select column_name from information_schema.columns where table_name = 'lesson_report' and table_schema = 'public' order by 1`).map((r) => r.column_name),
          checks: (await q`select conname, pg_get_constraintdef(oid) as d from pg_constraint where conrelid = 'lesson_report'::regclass order by 1`).map((r) => ({ ...r })),
          functions: (await q`select proname, pg_get_functiondef(oid) as body, proacl::text as acl from pg_proc where proname in ${q(PORTAL)} order by 1`).map((r) => ({ ...r })),
          forced: (await q`select relforcerowsecurity as f from pg_class where oid = 'lesson_report'::regclass`)[0].f,
        });
        const before = await state();
        await q.unsafe(ROLLBACK_0195);
        const down = await state();
        expect(down.columns).toEqual(before.columns.filter((c) => c !== "ai_assisted"));
        expect(down.functions.map((f) => f.acl)).toEqual(before.functions.map((f) => f.acl));
        expect(JSON.stringify(down.functions)).not.toContain("ai_assisted");
        expect(down.forced).toBe(true);
        await q.unsafe(REAPPLY_0195);
        expect(await state()).toEqual(before);
        throw new Rollback();
      })
      .catch(swallow);
  });
});

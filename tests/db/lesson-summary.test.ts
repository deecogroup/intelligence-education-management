// AI lesson summary draft (issue #138, ADR 0031 section 7), against the real policies and functions: a draft writes
// nothing (no lesson_report, message or audit_log row), another teacher's, branch's or center's session is not found,
// the roles of section 5, and `canSummarize` by flag, setting, provider and role. Every fixture runs inside a
// rolled-back transaction. The provider is the fake: no network.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import type { UserContext } from "@/db/context";
import { getLessonReport } from "@/features/lesson-reports/service";
import { draftLessonSummary, type LessonSummaryDeps } from "@/features/lesson-reports/summary";
import { createFakeLessonSummaryAi } from "@/lib/ai/lesson-summary/fake";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, TB] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;

function ctx(role: StaffRole, t = A): UserContext {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
const COURSE = A.records.courses.find((c) => c.branchIds.length === 2)!;
const ME = sc.teachers.find((t) => t.appUserId === A.users.find((u) => u.role === "teacher")!.id)!;
const OTHER = sc.classes.find((c) => c.code === "GT-B1")!.teacherId;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function rolledBack(fn: (tx: Tx) => Promise<void>): Promise<void> {
  try {
    await withTenant(ctx("owner"), async (tx) => {
      await fn(tx);
      throw new Rollback();
    }, app.db);
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}
async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}

type Spec = { teacher?: string; substitute?: string | null; status?: "scheduled" | "taught" | "cancelled" };
let n = 0;
async function makeSession(tx: Tx, spec: Spec = {}): Promise<string> {
  await setRequestContext(tx, ctx("owner"));
  const code = `LSM-${++n}-${Date.now().toString(36)}`;
  const [c] = await rows<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, start_date, max_students, status)
        values (${A.id}, ${B1}, ${COURSE.id}, ${code}, ${`Lớp ${code} (Mẫu)`}, ${ME.id}, '2020-01-01', 12, 'open') returning id`,
  );
  const [s] = await rows<{ id: string }>(
    tx,
    sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id,
                                   substitute_teacher_id, status)
        values (${A.id}, ${B1}, ${c.id}, 1, now() - interval '60 minutes', now() + interval '30 minutes',
                ${spec.teacher ?? ME.id}, ${spec.substitute ?? null}, ${spec.status ?? "taught"}) returning id`,
  );
  return s.id;
}

async function setting(tx: Tx, on: boolean | null) {
  await setRequestContext(tx, ctx("owner"));
  await tx.execute(sql`delete from tenant_setting where key = 'lesson_summary.ai_enabled'`);
  if (on !== null) {
    await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'lesson_summary.ai_enabled', ${JSON.stringify(on)}::jsonb)`);
  }
}

async function counts(tx: Tx) {
  await setRequestContext(tx, ctx("owner"));
  const [r] = await rows<{ lr: string; m: string; a: string }>(
    tx,
    sql`select (select count(*) from lesson_report) lr, (select count(*) from message) m, (select count(*) from audit_log) a`,
  );
  return { lessonReport: Number(r.lr), message: Number(r.m), auditLog: Number(r.a) };
}

const body = (over: Record<string, unknown> = {}) => ({
  topic: "Chủ đề (mẫu)",
  content: { vocabulary: "từ mới (mẫu)", grammar: "", skills: "" },
  coverage: "full",
  notCovered: [],
  teacherNote: "Cả lớp làm tốt (mẫu).",
  ...over,
});

function draft(tx: Tx, c: UserContext, sessionId: string, over: Partial<LessonSummaryDeps> = {}, raw: unknown = body()) {
  const deps: LessonSummaryDeps = {
    run: async (fn) => {
      await setRequestContext(tx, c);
      return fn(tx);
    },
    featureOn: true,
    provider: createFakeLessonSummaryAi(),
    ...over,
  };
  return draftLessonSummary(deps, c, sessionId, raw);
}
const view = async (tx: Tx, c: UserContext, id: string, availability = { featureOn: true, providerAvailable: true }) => {
  await setRequestContext(tx, c);
  return getLessonReport(tx, c, id, availability);
};

describe("names on the roster", () => {
  it("a roster student stored with a suffix never reaches the provider, nor does the teacher's name", async () => {
    await rolledBack(async (tx) => {
      await setting(tx, true);
      const sessionId = await makeSession(tx);
      await setRequestContext(tx, ctx("owner"));
      const [cls] = await rows<{ class_id: string }>(tx, sql`select class_id from class_session where id = ${sessionId}`);
      const [st] = await rows<{ id: string }>(
        tx,
        sql`insert into student (tenant_id, branch_id, student_code, full_name)
            values (${A.id}, ${B1}, ${`LSN-${Date.now().toString(36)}`}, 'Trần Thị Mai (Mẫu)') returning id`,
      );
      const [e] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
            values (${A.id}, ${B1}, ${st.id}, ${COURSE.id}, (now() - interval '10 days')::date) returning id`,
      );
      await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
        values (${A.id}, ${B1}, ${cls.class_id}, ${e.id}, ${st.id}, (now() - interval '10 days')::date)`);
      const [st2] = await rows<{ id: string }>(
        tx,
        sql`insert into student (tenant_id, branch_id, student_code, full_name)
            values (${A.id}, ${B1}, ${`LSM-${Date.now().toString(36)}`}, 'Lớp 3A - Lê Văn Nam') returning id`,
      );
      const [e2] = await rows<{ id: string }>(
        tx,
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
            values (${A.id}, ${B1}, ${st2.id}, ${COURSE.id}, (now() - interval '10 days')::date) returning id`,
      );
      await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
        values (${A.id}, ${B1}, ${cls.class_id}, ${e2.id}, ${st2.id}, (now() - interval '10 days')::date)`);
      const seen: unknown[] = [];
      const provider = {
        async summarize(input: unknown) {
          seen.push(input);
          return { summary: "Bản tóm tắt (mẫu)." };
        },
      } as unknown as LessonSummaryDeps["provider"];
      const r = await draft(tx, ctx("teacher"), sessionId, { provider }, body({ teacherNote: "Hôm nay Trần Thị Mai đọc to, bé Mai làm tốt, Mai nhớ làm bài. Lê Văn Nam và Nam cũng nhớ." }));
      expect(r).toMatchObject({ ok: true, data: { namesRemoved: true } });
      expect(seen).toHaveLength(1);
      const sent = JSON.stringify(seen[0]);
      expect(sent).not.toContain("Mai");
      expect(sent).not.toContain("Mẫu");
      expect(sent).not.toContain("Nam");
      expect((seen[0] as { note: string }).note).toBe("Hôm nay học viên đọc to, học viên làm tốt, học viên nhớ làm bài. học viên và học viên cũng nhớ.");
    });
  });
});

describe("a draft changes nothing", () => {
  it("leaves lesson_report, message and audit_log as they were, for the teacher and the substitute", async () => {
    await rolledBack(async (tx) => {
      await setting(tx, true);
      const own = await makeSession(tx);
      const covering = await makeSession(tx, { teacher: OTHER, substitute: ME.id });
      const before = await counts(tx);
      for (const id of [own, covering]) {
        const r = await draft(tx, ctx("teacher"), id);
        expect(r).toMatchObject({ ok: true, data: { summary: expect.any(String), namesRemoved: expect.any(Boolean) } });
      }
      expect(await counts(tx)).toEqual(before);
    });
  });

  it("writes nothing on refusals either (setting off, no provider, bad input)", async () => {
    await rolledBack(async (tx) => {
      const id = await makeSession(tx);
      const t = ctx("teacher");
      await setting(tx, false);
      const before = await counts(tx);
      expect(await draft(tx, t, id)).toMatchObject({ ok: false, error: { code: "lesson_summary.off" } });
      await setting(tx, true);
      expect(await draft(tx, t, id, { provider: null })).toMatchObject({ ok: false, error: { code: "lesson_summary.unavailable" } });
      expect(await draft(tx, t, id, {}, body({ topic: "" }))).toMatchObject({ ok: false, error: { code: "validation.invalid" } });
      expect(await draft(tx, t, id, { featureOn: false })).toMatchObject({ ok: false, error: { code: "not_found" } });
      expect(await counts(tx)).toEqual(before);
    });
  });
});

describe("who may draft (ADR 0031 section 5)", () => {
  it("another teacher's session is not found", async () => {
    await rolledBack(async (tx) => {
      await setting(tx, true);
      const id = await makeSession(tx, { teacher: OTHER });
      expect(await draft(tx, ctx("teacher"), id)).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });

  it("another branch's session is not found", async () => {
    await rolledBack(async (tx) => {
      await setting(tx, true);
      const id = await makeSession(tx);
      const elsewhere = { ...ctx("teacher"), branchIds: [B2] };
      expect(await draft(tx, elsewhere, id)).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });

  it("another center's teacher does not find it, and a made-up id is not found", async () => {
    await rolledBack(async (tx) => {
      await setting(tx, true);
      const id = await makeSession(tx);
      const foreign = ctx("teacher", TB);
      expect(await draft(tx, foreign, id)).toMatchObject({ ok: false, error: { code: "not_found" } });
      expect(await draft(tx, ctx("teacher"), "00000000-0000-4000-8000-00000000dead")).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });

  it("the covered class teacher, owner, manager, accountant, sales and HR get 403", async () => {
    await rolledBack(async (tx) => {
      await setting(tx, true);
      const covered = await makeSession(tx, { teacher: ME.id, substitute: OTHER });
      await expect(draft(tx, ctx("teacher"), covered)).rejects.toBeInstanceOf(ForbiddenError);
      const own = await makeSession(tx);
      for (const role of ["owner", "branch_manager", "accountant", "sales", "hr"] as const) {
        await expect(draft(tx, ctx(role), own)).rejects.toBeInstanceOf(ForbiddenError);
      }
    });
  });

  it("a cancelled session is refused", async () => {
    await rolledBack(async (tx) => {
      await setting(tx, true);
      const id = await makeSession(tx, { status: "cancelled" });
      expect(await draft(tx, ctx("teacher"), id)).toMatchObject({ ok: false, error: { code: "lesson_report.session_cancelled" } });
    });
  });
});

describe("canSummarize", () => {
  it("is true only with the flag, the setting, a provider and the writing teacher", async () => {
    await rolledBack(async (tx) => {
      const own = await makeSession(tx);
      const t = ctx("teacher");
      await setting(tx, true);
      expect((await view(tx, t, own))!.canSummarize).toBe(true);
      expect((await view(tx, t, own, { featureOn: false, providerAvailable: true }))!.canSummarize).toBe(false);
      expect((await view(tx, t, own, { featureOn: true, providerAvailable: false }))!.canSummarize).toBe(false);
      await setting(tx, false);
      expect((await view(tx, t, own))!.canSummarize).toBe(false);
      await setting(tx, null);
      expect((await view(tx, t, own))!.canSummarize).toBe(false);
    });
  });

  it("is true for the substitute, false for the covered class teacher, owner, manager and accountant", async () => {
    await rolledBack(async (tx) => {
      await setting(tx, true);
      const covering = await makeSession(tx, { teacher: OTHER, substitute: ME.id });
      const covered = await makeSession(tx, { teacher: ME.id, substitute: OTHER });
      expect((await view(tx, ctx("teacher"), covering))!.canSummarize).toBe(true);
      expect((await view(tx, ctx("teacher"), covered))!.canSummarize).toBe(false);
      for (const role of ["owner", "branch_manager", "accountant"] as const) {
        expect((await view(tx, ctx(role), covering))!.canSummarize).toBe(false);
      }
    });
  });
});

// Syllabus import schema (issue #91, drizzle/0025_syllabus_import.sql): the 'syllabus' import
// kind with import_job.course_id / syllabus_mode / undo_data, import_row.syllabus_lesson_id,
// the syllabus and lesson "written by" stamps, import_job_syllabus_guard (#91 AC5),
// import_row_result_guard for syllabus rows, app_import_used_records() for kind 'syllabus', the
// undo order of architecture.md §4 ("Migrated: syllabus import") and the rollback of 0025.
// Runs as the APP role against the seed (tenant A; the branch manager works at branch 1, sales
// at branch 2). One replace job is committed for real in beforeAll by the branch manager on a
// course created for this file (an undo check needs a commit made by an earlier transaction);
// everything else rolls back, and afterAll removes what beforeAll wrote, as the owner.
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const SCHED = A.records.schedule;
/** Seeded: offered only at branch 1, with a class whose first sessions are taught and linked. */
const B1_COURSE = A.records.courses.find((c) => c.branchIds.length === 1 && c.branchIds[0] === B1 && c.billingUnit === "sessions")!;
const B1_CLASS = SCHED.classes.find((k) => k.courseId === B1_COURSE.id)!;
/** Offered at both branches: only the owner edits its syllabus (row 30). */
const SHARED = A.records.courses.find((c) => c.branchIds.length === 2)!;

const userId = (role: StaffRole) => A.users.find((x) => x.role === role)!.id;
function ctx(role: StaffRole, branchIds?: string[]): RequestContext {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: branchIds ?? (role === "owner" ? [B1, B2] : u.branchIds) };
}

let app: { db: Db; close: () => Promise<void> };

async function rows<T = Record<string, unknown>>(tx: Db | Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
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

async function pgError(p: Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { message: string; code?: string; cause?: { message?: string; code?: string } };
    return { code: err.cause?.code ?? err.code, message: err.cause?.message ?? err.message };
  }
  throw new Error("expected the query to fail");
}
/** Runs fn in a transaction (rolled back) and returns its error. */
const failsIn = (c: RequestContext, fn: (tx: Tx) => Promise<unknown>) =>
  pgError(
    withTenant(
      c,
      async (tx) => {
        await fn(tx);
        throw new Error("no error");
      },
      app.db,
    ),
  );

const newJob = (role: StaffRole, branchId: string, courseId: string | null, kind = "syllabus") =>
  sql`insert into import_job (tenant_id, branch_id, created_by, kind, course_id, file_key, file_name, headers, total_rows, status)
      values (${A.id}, ${branchId}, ${userId(role)}, ${kind}, ${courseId}, 'imports/syllabus.xlsx', 'giao-trinh.xlsx', '{a}', 1, 'validated')
      returning id`;

const lessonsOf = (tx: Tx, courseId: string) =>
  rows<{ id: string; sequence_no: number; title: string }>(
    tx,
    sql`select l.id, l.sequence_no, l.title from syllabus_lesson l where l.course_id = ${courseId} order by l.sequence_no`,
  );

/**
 * The commit of a syllabus job in the caller's transaction (architecture.md §4, "Migrated:
 * syllabus import"): job committed with its mode, syllabus row bumped (or created), replace
 * parks and later removes the existing lessons (their snapshot in import_job.undo_data), the
 * file's lessons inserted, import_row results written.
 */
async function commitSyllabus(tx: Tx, role: StaffRole, branchId: string, courseId: string, mode: "append" | "replace", titles: string[]) {
  const [job] = await rows<{ id: string }>(tx, newJob(role, branchId, courseId));
  for (const [i] of titles.entries()) {
    await tx.execute(sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, action)
        values (${A.id}, ${branchId}, ${job.id}, ${i + 2}, '{}', 'valid', 'create')`);
  }
  await tx.execute(sql`update import_job set syllabus_mode = ${mode} where id = ${job.id}`);
  await tx.execute(sql`update import_job set status = 'committed' where id = ${job.id} and status = 'validated'`);

  let [s] = await rows<{ id: string }>(tx, sql`select id from syllabus where course_id = ${courseId} for update`);
  if (s) await tx.execute(sql`update syllabus set version = version + 1 where id = ${s.id}`);
  else [s] = await rows<{ id: string }>(tx, sql`insert into syllabus (tenant_id, course_id) values (${A.id}, ${courseId}) returning id`);

  const existing = await rows<Record<string, unknown> & { id: string; sequence_no: number }>(
    tx,
    sql`select id, sequence_no, title, vocabulary, grammar, skills, materials, planned_exercises, extra_content, version, created_at
          from syllabus_lesson where syllabus_id = ${s.id} order by sequence_no`,
  );
  let first = 1;
  if (mode === "replace") {
    await tx.execute(sql`update import_job set undo_data = ${JSON.stringify({ removedLessons: existing })}::jsonb where id = ${job.id}`);
    await tx.execute(sql`update syllabus_lesson set sequence_no = sequence_no + 10000 where syllabus_id = ${s.id}`);
  } else {
    first = (existing.at(-1)?.sequence_no ?? 0) + 1;
  }
  const created: string[] = [];
  for (const [i, title] of titles.entries()) {
    const [l] = await rows<{ id: string }>(
      tx,
      sql`insert into syllabus_lesson (tenant_id, syllabus_id, course_id, sequence_no, title)
          values (${A.id}, ${s.id}, ${courseId}, ${first + i}, ${title}) returning id`,
    );
    created.push(l.id);
    await tx.execute(sql`update import_row set status = 'imported', syllabus_lesson_id = ${l.id}
        where import_job_id = ${job.id} and row_number = ${i + 2}`);
  }
  if (mode === "replace") {
    // Sessions not yet taught follow the new lessons by number (the editor's relink), then the old ones go.
    await tx.execute(sql`
      with target as (
        select cs.id, l.id as lesson_id
          from class_session cs
          join class k on k.tenant_id = cs.tenant_id and k.id = cs.class_id and k.course_id = ${courseId}
          left join syllabus_lesson l on l.tenant_id = cs.tenant_id and l.syllabus_id = ${s.id} and l.sequence_no = cs.sequence_no
         where cs.status <> 'taught')
      update class_session cs set syllabus_lesson_id = target.lesson_id from target where cs.id = target.id`);
    if (existing.length) {
      await tx.execute(sql`delete from syllabus_lesson where id in ${sql.raw(`(${existing.map((e) => `'${e.id}'`).join(",")})`)}`);
    }
  }
  return { jobId: job.id, syllabusId: s.id, created, removed: existing };
}

const used = (tx: Tx, jobId: string) =>
  rows<{ record_kind: string; record_id: string | null; student_id: string | null; reason: string }>(
    tx,
    sql`select * from app_import_used_records(${jobId})`,
  );

/** The course and the job committed for real in beforeAll. */
let C = "";
let committed: { jobId: string; syllabusId: string; created: string[]; removed: { id: string; sequence_no: number }[] };

beforeAll(async () => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  // A branch-1 course with a syllabus of two lessons (owner), then a replace import of three
  // lessons by the branch-1 manager, each in its own (committed) transaction.
  await withTenant(
    ctx("owner"),
    async (tx) => {
      const [c] = await rows<{ id: string }>(
        tx,
        sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes)
            values (${A.id}, 'Khoá nhập giáo trình (dữ liệu mẫu)', 'sessions', 12, 90) returning id`,
      );
      C = c.id;
      await tx.execute(sql`insert into course_branch (tenant_id, course_id, branch_id) values (${A.id}, ${C}, ${B1})`);
      const [s] = await rows<{ id: string }>(tx, sql`insert into syllabus (tenant_id, course_id) values (${A.id}, ${C}) returning id`);
      await tx.execute(sql`insert into syllabus_lesson (tenant_id, syllabus_id, course_id, sequence_no, title, vocabulary)
          values (${A.id}, ${s.id}, ${C}, 1, 'Bài cũ 1 (mẫu)', 'cũ'), (${A.id}, ${s.id}, ${C}, 2, 'Bài cũ 2 (mẫu)', null)`);
    },
    app.db,
  );
  committed = await withTenant(
    ctx("branch_manager"),
    (tx) => commitSyllabus(tx, "branch_manager", B1, C, "replace", ["Bài 1 (mẫu)", "Bài 2 (mẫu)", "Bài 3 (mẫu)"]),
    app.db,
  );
});

afterAll(async () => {
  if (C) {
    await withTenant(
      ctx("owner"),
      async (tx) => {
        await tx.execute(sql`delete from import_job where course_id = ${C}`);
        await tx.execute(sql`delete from syllabus where course_id = ${C}`);
        await tx.execute(sql`delete from course_branch where course_id = ${C}`);
        await tx.execute(sql`delete from course where id = ${C}`);
      },
      app.db,
    );
  }
  await app?.close();
});

describe("import_job columns and checks (0025)", () => {
  it("course_id is set for syllabus jobs only, and syllabus_mode only on them, append or replace", async () => {
    expect(await failsIn(ctx("owner"), (tx) => tx.execute(newJob("owner", B1, null)))).toMatchObject({
      code: "23514",
      message: expect.stringContaining("import_job_course_check"),
    });
    expect(await failsIn(ctx("owner"), (tx) => tx.execute(newJob("owner", B1, C, "students")))).toMatchObject({
      code: "23514",
      message: expect.stringContaining("import_job_course_check"),
    });
    expect(
      await failsIn(ctx("owner"), async (tx) => {
        const [j] = await rows<{ id: string }>(tx, newJob("owner", B1, null, "students"));
        await tx.execute(sql`update import_job set syllabus_mode = 'append' where id = ${j.id}`);
      }),
    ).toMatchObject({ code: "23514", message: expect.stringContaining("import_job_syllabus_mode_check") });
    expect(
      await failsIn(ctx("owner"), async (tx) => {
        const [j] = await rows<{ id: string }>(tx, newJob("owner", B1, C));
        await tx.execute(sql`update import_job set syllabus_mode = 'merge' where id = ${j.id}`);
      }),
    ).toMatchObject({ code: "23514", message: expect.stringContaining("import_job_syllabus_mode_check") });
  });

  it("a syllabus job is committed only with a mode", async () => {
    expect(
      await failsIn(ctx("owner"), async (tx) => {
        const [j] = await rows<{ id: string }>(tx, newJob("owner", B1, C));
        await tx.execute(sql`update import_job set status = 'committed' where id = ${j.id}`);
      }),
    ).toMatchObject({ code: "23514", message: expect.stringContaining("import_job_syllabus_mode_committed_check") });
  });

  it("the app may change the mode before the commit but never the course; the mode is frozen once committed", async () => {
    await inRolledBack(ctx("owner"), async (tx) => {
      const [j] = await rows<{ id: string }>(tx, newJob("owner", B1, C));
      await tx.execute(sql`update import_job set syllabus_mode = 'replace' where id = ${j.id}`);
      await tx.execute(sql`update import_job set syllabus_mode = 'append' where id = ${j.id}`);
      const [r] = await rows<{ syllabus_mode: string }>(tx, sql`select syllabus_mode from import_job where id = ${j.id}`);
      expect(r.syllabus_mode).toBe("append");
    });
    expect(
      await failsIn(ctx("owner"), (tx) => tx.execute(sql`update import_job set course_id = ${SHARED.id} where id = ${committed.jobId}`)),
    ).toMatchObject({ code: "42501" });
    expect(
      await failsIn(ctx("owner"), (tx) => tx.execute(sql`update import_job set syllabus_mode = 'append' where id = ${committed.jobId}`)),
    ).toMatchObject({ code: "23514", message: expect.stringContaining("a committed import job can only be undone") });
  });

  it("undo_data is a JSON object written only by the committing transaction, and frozen afterwards", async () => {
    expect(
      await failsIn(ctx("owner"), async (tx) => {
        const [j] = await rows<{ id: string }>(tx, newJob("owner", B1, C));
        await tx.execute(sql`update import_job set undo_data = '{"removedLessons": []}' where id = ${j.id}`);
      }),
    ).toMatchObject({ code: "23514", message: expect.stringContaining("undo data is written only by the transaction that commits it") });
    expect(
      await failsIn(ctx("owner"), (tx) =>
        tx.execute(sql`insert into import_job (tenant_id, branch_id, created_by, kind, course_id, file_key, file_name, headers, undo_data)
            values (${A.id}, ${B1}, ${userId("owner")}, 'syllabus', ${C}, 'k', 'f.xlsx', '{a}', '{}')`),
      ),
    ).toMatchObject({ code: "23514", message: expect.stringContaining("undo data is written only") });
    expect(
      await failsIn(ctx("owner"), async (tx) => {
        const [j] = await rows<{ id: string }>(tx, newJob("owner", B1, C));
        await tx.execute(sql`update import_job set syllabus_mode = 'replace', status = 'committed' where id = ${j.id}`);
        await tx.execute(sql`update import_job set undo_data = '[]' where id = ${j.id}`);
      }),
    ).toMatchObject({ code: "23514", message: expect.stringContaining("import_job_undo_data_check") });
    await inRolledBack(ctx("owner"), async (tx) => {
      const [j] = await rows<{ id: string }>(tx, newJob("owner", B1, C));
      await tx.execute(sql`update import_job set syllabus_mode = 'replace', status = 'committed' where id = ${j.id}`);
      await tx.execute(sql`update import_job set undo_data = '{"removedLessons": []}' where id = ${j.id}`);
      const [r] = await rows<{ undo_data: unknown }>(tx, sql`select undo_data from import_job where id = ${j.id}`);
      expect(r.undo_data).toEqual({ removedLessons: [] });
    });
    // The real job (committed earlier): frozen, also for the owner and also at the undo.
    expect(
      await failsIn(ctx("owner"), (tx) => tx.execute(sql`update import_job set undo_data = '{}' where id = ${committed.jobId}`)),
    ).toMatchObject({ code: "23514" });
    expect(
      await failsIn(ctx("owner"), (tx) =>
        tx.execute(sql`update import_job set status = 'undone', undo_data = '{}' where id = ${committed.jobId}`),
      ),
    ).toMatchObject({ code: "23514", message: expect.stringContaining("undoing an import changes only its status") });
  });

  it("import_mapping accepts the syllabus kind", async () => {
    await inRolledBack(ctx("branch_manager"), async (tx) => {
      await tx.execute(sql`insert into import_mapping (tenant_id, branch_id, kind, header_signature, headers, mapping, updated_by)
          values (${A.id}, ${B1}, 'syllabus', 'sig-syllabus', '{Bài,Tên bài}', '{}', ${userId("branch_manager")})`);
    });
  });
});

describe("who may write a syllabus job (#91 AC5, import_job_syllabus_guard)", () => {
  it("the owner (any course) and the branch manager (a course offered only at their branches) create one", async () => {
    await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(newJob("owner", B2, SHARED.id));
    });
    await inRolledBack(ctx("branch_manager"), async (tx) => {
      await tx.execute(newJob("branch_manager", B1, C));
    });
  });

  it("refuses the branch manager for a course offered at another branch too", async () => {
    expect(await failsIn(ctx("branch_manager"), (tx) => tx.execute(newJob("branch_manager", B1, SHARED.id)))).toMatchObject({
      code: "42501",
      message: expect.stringContaining("may edit the course's syllabus"),
    });
  });

  it.each(["sales", "accountant"] as const)("refuses %s (they may import students)", async (role) => {
    const c = ctx(role, [B1, B2]);
    expect(await failsIn(c, (tx) => tx.execute(newJob(role, B1, C)))).toMatchObject({ code: "42501" });
    // A students job is still theirs to create.
    await inRolledBack(c, async (tx) => {
      await tx.execute(newJob(role, B1, null, "students"));
    });
  });

  it("refuses sales on a syllabus job an editor created: update, commit, undo, and its rows", async () => {
    const salesB1 = ctx("sales", [B1]);
    const asSales = async (tx: Tx, q: ReturnType<typeof sql>) => {
      await setRequestContext(tx, salesB1);
      await tx.execute(q);
    };
    let job = "";
    const setup = async (tx: Tx) => {
      const [j] = await rows<{ id: string }>(tx, newJob("owner", B1, C));
      job = j.id;
    };
    expect(
      await failsIn(ctx("owner"), async (tx) => {
        await setup(tx);
        await asSales(tx, sql`update import_job set syllabus_mode = 'append' where id = ${job}`);
      }),
    ).toMatchObject({ code: "42501" });
    expect(
      await failsIn(ctx("owner"), async (tx) => {
        await setup(tx);
        await tx.execute(sql`update import_job set syllabus_mode = 'append' where id = ${job}`);
        await asSales(tx, sql`update import_job set status = 'committed' where id = ${job}`);
      }),
    ).toMatchObject({ code: "42501" });
    expect(
      await failsIn(ctx("owner"), async (tx) => {
        await setup(tx);
        await asSales(tx, sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data)
            values (${A.id}, ${B1}, ${job}, 2, '{}')`);
      }),
    ).toMatchObject({ code: "42501", message: expect.stringContaining("rows of a syllabus import") });
    expect(
      await failsIn(ctx("owner"), (tx) => asSales(tx, sql`update import_job set status = 'undone' where id = ${committed.jobId}`)),
    ).toMatchObject({ code: "42501" });
    expect(
      await failsIn(ctx("owner"), (tx) => asSales(tx, sql`select * from app_import_used_records(${committed.jobId})`)),
    ).toMatchObject({ code: "42501", message: expect.stringContaining("syllabus import is undone only") });
  });
});

describe("import_row.syllabus_lesson_id (import_row_result_guard)", () => {
  it("is written only by the committing transaction, only on a syllabus job, and only with a lesson of its course", async () => {
    const otherLesson = async (tx: Tx) =>
      (await rows<{ id: string }>(tx, sql`select id from syllabus_lesson where course_id = ${B1_COURSE.id} limit 1`))[0].id;
    // Before the commit.
    expect(
      await failsIn(ctx("owner"), async (tx) => {
        const [j] = await rows<{ id: string }>(tx, newJob("owner", B1, C));
        await tx.execute(sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, syllabus_lesson_id)
            values (${A.id}, ${B1}, ${j.id}, 2, '{}', ${committed.created[0]})`);
      }),
    ).toMatchObject({ code: "23514", message: expect.stringContaining("written only by the transaction that commits") });
    // Another course's lesson.
    expect(
      await failsIn(ctx("owner"), async (tx) => {
        const [j] = await rows<{ id: string }>(tx, newJob("owner", B1, C));
        await tx.execute(sql`update import_job set syllabus_mode = 'append', status = 'committed' where id = ${j.id}`);
        await tx.execute(sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, syllabus_lesson_id)
            values (${A.id}, ${B1}, ${j.id}, 2, '{}', 'imported', ${await otherLesson(tx)})`);
      }),
    ).toMatchObject({ code: "23514", message: expect.stringContaining("only a lesson of its syllabus import's course") });
    // A students job.
    expect(
      await failsIn(ctx("owner"), async (tx) => {
        const [j] = await rows<{ id: string }>(tx, newJob("owner", B1, null, "students"));
        await tx.execute(sql`update import_job set status = 'committed' where id = ${j.id}`);
        await tx.execute(sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, syllabus_lesson_id)
            values (${A.id}, ${B1}, ${j.id}, 2, '{}', 'imported', ${committed.created[0]})`);
      }),
    ).toMatchObject({ code: "23514", message: expect.stringContaining("only a lesson of its syllabus import's course") });
  });

  it("is frozen after the commit, but cleared when its lesson is deleted (ON DELETE SET NULL)", async () => {
    expect(
      await failsIn(ctx("owner"), (tx) =>
        tx.execute(sql`update import_row set syllabus_lesson_id = ${committed.created[1]}
            where import_job_id = ${committed.jobId} and syllabus_lesson_id = ${committed.created[0]}`),
      ),
    ).toMatchObject({ code: "23514", message: expect.stringContaining("rows of a committed or undone import job") });
    await inRolledBack(ctx("branch_manager"), async (tx) => {
      await tx.execute(sql`delete from syllabus_lesson where id = ${committed.created[2]}`);
      const r = await rows<{ n: number }>(
        tx,
        sql`select count(*)::int as n from import_row where import_job_id = ${committed.jobId} and syllabus_lesson_id is null`,
      );
      expect(r[0].n).toBe(1);
      expect(await used(tx, committed.jobId)).toEqual([
        { record_kind: "syllabus", record_id: committed.syllabusId, student_id: null, reason: "edited" },
      ]);
    });
  });
});

describe("syllabus and lesson stamps (0025 §1)", () => {
  it("every lesson write stamps the lesson and its syllabus, whatever the statement says", async () => {
    await inRolledBack(ctx("branch_manager"), async (tx) => {
      const stamp = () =>
        rows<{ s: boolean; l: boolean }>(
          tx,
          sql`select (select last_write_xact = pg_current_xact_id() from syllabus where id = ${committed.syllabusId}) as s,
                     (select last_write_xact = pg_current_xact_id() from syllabus_lesson where id = ${committed.created[0]}) as l`,
        );
      expect(await stamp()).toEqual([{ s: false, l: false }]);
      await tx.execute(sql`update syllabus_lesson set title = 'Bài 1 đã sửa (mẫu)' where id = ${committed.created[0]}`);
      expect(await stamp()).toEqual([{ s: true, l: true }]);
      const [ins] = await rows<{ mine: boolean }>(
        tx,
        sql`insert into syllabus_lesson (tenant_id, syllabus_id, course_id, sequence_no, title, last_write_xact)
            values (${A.id}, ${committed.syllabusId}, ${C}, 4, 'Bài 4 (mẫu)', '1') returning last_write_xact = pg_current_xact_id() as mine`,
      );
      expect(ins.mine).toBe(true);
    });
    // A delete stamps the syllabus too (the lesson leaves no row).
    await inRolledBack(ctx("branch_manager"), async (tx) => {
      await tx.execute(sql`delete from syllabus_lesson where id = ${committed.created[2]}`);
      const [r] = await rows<{ s: boolean }>(
        tx,
        sql`select last_write_xact = pg_current_xact_id() as s from syllabus where id = ${committed.syllabusId}`,
      );
      expect(r.s).toBe(true);
    });
  });

  it("the app cannot write a stamp of its own", async () => {
    await inRolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`update syllabus set last_write_xact = '1' where id = ${committed.syllabusId}`);
      const [r] = await rows<{ s: boolean }>(
        tx,
        sql`select last_write_xact = pg_current_xact_id() as s from syllabus where id = ${committed.syllabusId}`,
      );
      expect(r.s).toBe(true);
    });
    expect(
      await failsIn(ctx("owner"), (tx) => tx.execute(sql`update syllabus_lesson set last_write_xact = '1' where id = ${committed.created[0]}`)),
    ).toMatchObject({ code: "42501" });
  });
});

describe("app_import_used_records() for kind 'syllabus'", () => {
  it("returns nothing for an untouched job, for the branch manager and the owner", async () => {
    expect(await inRolledBack(ctx("branch_manager"), (tx) => used(tx, committed.jobId))).toEqual([]);
    expect(await inRolledBack(ctx("owner"), (tx) => used(tx, committed.jobId))).toEqual([]);
  });

  it("an edited lesson or syllabus blocks the undo", async () => {
    expect(
      await inRolledBack(ctx("branch_manager"), async (tx) => {
        await tx.execute(sql`update syllabus_lesson set grammar = 'Ngữ pháp (mẫu)' where id = ${committed.created[1]}`);
        return used(tx, committed.jobId);
      }),
    ).toEqual([
      { record_kind: "syllabus", record_id: committed.syllabusId, student_id: null, reason: "edited" },
      { record_kind: "syllabus_lesson", record_id: committed.created[1], student_id: null, reason: "edited" },
    ]);
    // An editor save that only bumps the version (e.g. a reorder writes every lesson anyway).
    expect(
      await inRolledBack(ctx("owner"), async (tx) => {
        await tx.execute(sql`update syllabus set version = version + 1 where id = ${committed.syllabusId}`);
        return used(tx, committed.jobId);
      }),
    ).toEqual([{ record_kind: "syllabus", record_id: committed.syllabusId, student_id: null, reason: "edited" }]);
  });

  it("a taught session or a lesson report on a created lesson blocks the undo", async () => {
    const r = await inRolledBack(ctx("branch_manager"), async (tx) => {
      const job = await commitSyllabus(tx, "branch_manager", B1, B1_COURSE.id, "append", ["Bài thêm (mẫu)", "Bài thêm 2 (mẫu)"]);
      expect(await used(tx, job.jobId)).toEqual([]);
      const [s1, s2] = await rows<{ id: string }>(
        tx,
        sql`select id from class_session where class_id = ${B1_CLASS.id} and status = 'scheduled' order by sequence_no limit 2`,
      );
      await tx.execute(sql`update class_session set syllabus_lesson_id = ${job.created[0]}, status = 'taught' where id = ${s1.id}`);
      // A report needs a taught session (0027): teach s2, report, then set it back so only the report counts.
      await tx.execute(sql`update class_session set syllabus_lesson_id = ${job.created[1]}, status = 'taught' where id = ${s2.id}`);
      await tx.execute(sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, syllabus_lesson_id, topic)
          values (${A.id}, ${B1}, ${s2.id}, ${B1_CLASS.id}, ${job.created[1]}, 'Chủ đề (mẫu)')`);
      await tx.execute(sql`update class_session set status = 'scheduled' where id = ${s2.id}`);
      return { job, used: await used(tx, job.jobId) };
    });
    expect(r.used).toEqual(
      [
        { record_kind: "syllabus_lesson", record_id: r.job.created[0], student_id: null, reason: "taught" },
        { record_kind: "syllabus_lesson", record_id: r.job.created[1], student_id: null, reason: "lesson_report" },
      ].sort((a, b) => (a.record_id < b.record_id ? -1 : 1)),
    );
  });

  it("replace is refused by the database while a taught session points at an existing lesson", async () => {
    expect(
      await failsIn(ctx("branch_manager"), (tx) => commitSyllabus(tx, "branch_manager", B1, B1_COURSE.id, "replace", ["Bài mới (mẫu)"])),
    ).toMatchObject({ code: "23503" });
  });
});

describe("the undo of a replace import (architecture.md §4 order)", () => {
  it("restores the removed lessons with their ids and removes the created ones, under the editor's rules", async () => {
    const r = await inRolledBack(ctx("branch_manager"), async (tx) => {
      expect(await used(tx, committed.jobId)).toEqual([]);
      await tx.execute(sql`update import_job set status = 'undone' where id = ${committed.jobId} and status = 'committed'`);
      await tx.execute(sql`update syllabus set version = version + 1 where id = ${committed.syllabusId}`);
      const created = committed.created;
      // Park the created lessons, restore the removed ones from undo_data, (relink sessions), delete the created.
      await tx.execute(sql`update syllabus_lesson set sequence_no = sequence_no + 10000 where id in ${sql.raw(`(${created.map((id) => `'${id}'`).join(",")})`)}`);
      await tx.execute(sql`
        insert into syllabus_lesson (id, tenant_id, syllabus_id, course_id, sequence_no, title, vocabulary, grammar, skills,
                                     materials, planned_exercises, extra_content, version, created_at)
        select x.id, ${A.id}, ${committed.syllabusId}, ${C}, x.sequence_no, x.title, x.vocabulary, x.grammar, x.skills,
               x.materials, x.planned_exercises, x.extra_content, x.version, x.created_at
          from import_job j,
               jsonb_to_recordset(j.undo_data -> 'removedLessons') as x(id uuid, sequence_no smallint, title text, vocabulary text,
                 grammar text, skills text, materials jsonb, planned_exercises jsonb, extra_content jsonb, version int, created_at timestamptz)
         where j.id = ${committed.jobId}`);
      await tx.execute(sql`delete from syllabus_lesson where id in ${sql.raw(`(${created.map((id) => `'${id}'`).join(",")})`)}`);
      await tx.execute(sql`update import_row set status = 'undone' where import_job_id = ${committed.jobId}`);
      return {
        lessons: await lessonsOf(tx, C),
        rows: await rows<{ status: string; syllabus_lesson_id: string | null }>(
          tx,
          sql`select status, syllabus_lesson_id from import_row where import_job_id = ${committed.jobId}`,
        ),
      };
    });
    expect(r.lessons).toEqual(committed.removed.map((l) => ({ id: l.id, sequence_no: l.sequence_no, title: expect.stringMatching(/^Bài cũ/) })));
    expect(r.rows).toEqual(Array.from({ length: 3 }, () => ({ status: "undone", syllabus_lesson_id: null })));
  });
});

describe("rollback of 0025 (drizzle/down/0025_syllabus_import.sql)", () => {
  const DIR = path.resolve(import.meta.dirname, "../../drizzle");
  const upSql = readFileSync(path.join(DIR, "0025_syllabus_import.sql"), "utf8");
  const downSql = readFileSync(path.join(DIR, "down", "0025_syllabus_import.sql"), "utf8");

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

  it("refuses while a syllabus job exists", async () => {
    const err = await ownerRolledBack(async (tx) => {
      await tx.unsafe(downSql);
      return "ran";
    });
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toMatch(/syllabus import jobs or saved mappings exist/);
  });

  it("runs down and up again once the syllabus jobs are gone", async () => {
    const state = async (tx: postgres.TransactionSql) => ({
      cols: (await tx`select count(*)::int as n from information_schema.columns
                      where (table_name = 'import_job' and column_name in ('course_id', 'syllabus_mode', 'undo_data'))
                         or (table_name = 'import_row' and column_name = 'syllabus_lesson_id')
                         or (table_name in ('syllabus', 'syllabus_lesson') and column_name = 'last_write_xact')`)[0].n,
      functions: (await tx`select count(*)::int as n from pg_proc
                           where proname in ('import_job_syllabus_guard', 'syllabus_lesson_stamp_syllabus')`)[0].n,
      kind: (await tx`select pg_get_constraintdef(oid) as d from pg_constraint where conname = 'import_job_kind_check'`)[0].d as string,
      usedHasSyllabus: (await tx`select prosrc like '%syllabus%' as b from pg_proc where proname = 'app_import_used_records'`)[0].b,
    });
    const r = await ownerRolledBack(async (tx) => {
      await tx.unsafe(`ALTER TABLE import_job NO FORCE ROW LEVEL SECURITY; DELETE FROM import_job WHERE kind = 'syllabus';`);
      await tx.unsafe(downSql);
      const down = await state(tx);
      await tx.unsafe(upSql);
      return { down, up: await state(tx) };
    });
    if (r instanceof Error) throw r;
    expect(r.down).toEqual({ cols: 0, functions: 0, kind: expect.not.stringContaining("syllabus"), usedHasSyllabus: false });
    expect(r.up).toEqual({ cols: 6, functions: 2, kind: expect.stringContaining("syllabus"), usedHasSyllabus: true });
  });
});

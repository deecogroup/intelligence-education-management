// Import of teachers, rooms and classes, the database part (issue #177, ADR 0022,
// drizzle/0175_import_teachers_rooms_classes.sql). Runs as the APP role against the seed: tenant A,
// the branch manager works at branch 1, sales at branch 2, accountant, HR and teacher at both.
// Every case rolls back, except one job per kind committed for real in beforeAll (an undo runs in
// another transaction than its commit); afterAll undoes them and removes the jobs as the owner.
import { randomInt } from "node:crypto";
import postgres from "postgres";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { REAPPLY_0175, ROLLBACK_0175 } from "./rollback-0175";
import { DOWN_0174, REAPPLY_0174, ROLLBACK_0174, UP_0174 } from "./rollback-0174";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sched = A.records.schedule;
/** At branches 1 and 2, with a login. */
const T_BOTH = sched.teachers[0];
/** Home branch 1 only, no login. */
const T_B1 = sched.teachers[1];
const starters = sched.classes.find((c) => c.branchId === B2 && c.code === "TN1-B")!.courseId;
/** An active enrolment at branch 2 in no class, for the roster row. */
const enrolment = A.records.enrolments.find((e) => e.id.endsWith("a0002"))!;

type Kind = "teachers" | "rooms" | "classes";
function ctx(role: StaffRole, branchIds?: string[]): RequestContext {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: branchIds ?? (role === "owner" ? [B1, B2] : u.branchIds) };
}
const HR2 = ctx("hr", [B2]);
const userId = (role: StaffRole) => A.users.find((x) => x.role === role)!.id;

let app: { db: Db; close: () => Promise<void> };
async function rows<T = Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
const one = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await rows<T>(tx, q))[0];
class Rollback extends Error {}
async function rolledBack<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
type PgErr = { code?: string; constraint_name?: string };
/** The error of one statement, in a savepoint so the transaction goes on. */
async function refused(tx: Tx, fn: (sp: Tx) => Promise<unknown>): Promise<PgErr> {
  try {
    await tx.transaction(fn);
  } catch (e) {
    const err = e as PgErr & { cause?: PgErr };
    const c = err.cause ?? err;
    return { code: c.code, constraint_name: c.constraint_name };
  }
  throw new Error("expected the statement to be refused");
}
const phone = () => `09${String(randomInt(0, 100_000_000)).padStart(8, "0")}`;

async function newJob(tx: Tx, role: StaffRole, branchId: string, kind: string) {
  return (
    await one<{ id: string }>(
      tx,
      sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
          values (${A.id}, ${branchId}, ${userId(role)}, ${kind}, 'imports/x', 'x.xlsx', '{a}', 1, 'validated') returning id`,
    )
  ).id;
}
const addRow = (tx: Tx, jobId: string, branchId: string, n: number, action: string, teacherId: string | null = null) =>
  tx.execute(sql`insert into import_row (tenant_id, branch_id, import_job_id, row_number, data, status, action, teacher_id)
                 values (${A.id}, ${branchId}, ${jobId}, ${n}, '{}', 'valid', ${action}, ${teacherId})`);
const commit = (tx: Tx, id: string) => tx.execute(sql`update import_job set status = 'committed' where id = ${id}`);
const undo = (tx: Tx, id: string) => tx.execute(sql`update import_job set status = 'undone' where id = ${id}`);
const link = (tx: Tx, id: string, n: number, p: string | null, e: string | null) =>
  one<{ teacher_id: string; branch_added: boolean; login_branch_added: boolean; filled: string[] }>(tx, sql`select * from app_import_link_teacher(${id}, ${n}, ${p}, ${e})`);
const used = async (tx: Tx, id: string) =>
  (await rows<{ record_kind: string; record_id: string; reason: string }>(tx, sql`select record_kind, record_id, reason from app_import_used_records(${id})`)).map(
    (u) => `${u.record_kind}:${u.reason}`,
  );

/** The commit of a teachers job with one created teacher and T_B1 linked, as the service does it. */
async function commitTeachers(tx: Tx, role: StaffRole, email: string) {
  const id = await newJob(tx, role, B2, "teachers");
  await addRow(tx, id, B2, 2, "create");
  await addRow(tx, id, B2, 3, "link", T_B1.id);
  await commit(tx, id);
  const p = phone();
  const t = await one<{ id: string }>(
    tx,
    sql`insert into teacher (tenant_id, full_name, home_branch_id, employment_type, import_job_id)
        values (${A.id}, 'Giáo viên nhập (dữ liệu mẫu)', ${B2}, 'part_time', ${id}) returning id`,
  );
  await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${A.id}, ${t.id}, ${B2})`);
  await tx.execute(sql`insert into teacher_contact (tenant_id, teacher_id, phone) values (${A.id}, ${t.id}, ${p})`);
  await tx.execute(sql`update import_row set status = 'imported', teacher_id = ${t.id}, undo_data = '{"createdTeacher": true}' where import_job_id = ${id} and row_number = 2`);
  const linked = await link(tx, id, 3, null, email);
  return { id, teacherId: t.id, phone: p, linked };
}
async function commitRooms(tx: Tx) {
  const id = await newJob(tx, "owner", B2, "rooms");
  await addRow(tx, id, B2, 2, "create");
  await commit(tx, id);
  const r = await one<{ id: string }>(
    tx,
    sql`insert into room (tenant_id, branch_id, name, capacity, import_job_id) values (${A.id}, ${B2}, ${`Phòng nhập ${randomInt(1e9)}`}, 20, ${id}) returning id`,
  );
  await tx.execute(sql`update import_row set status = 'imported', room_id = ${r.id}, undo_data = '{"createdRoom": true}' where import_job_id = ${id}`);
  return { id, roomId: r.id };
}
/** A running class with 5 lessons held before; three coming sessions and, when asked, one student. */
async function commitClass(tx: Tx, placed?: typeof enrolment) {
  const id = await newJob(tx, "sales", B2, "classes");
  await addRow(tx, id, B2, 2, "create");
  await commit(tx, id);
  const c = await one<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status, import_job_id, prior_session_count, sessions_from)
        values (${A.id}, ${B2}, ${placed?.courseId ?? starters}, ${`NHAP-${randomInt(1e9)}`}, 'Lớp nhập (mẫu)', current_date - 20, 12, 'open', ${id}, 5, current_date + 1) returning id`,
  );
  await tx.execute(sql`insert into class_pattern (tenant_id, branch_id, class_id, weekday, start_time, end_time, time_zone)
                       values (${A.id}, ${B2}, ${c.id}, 1, '18:00', '19:30', 'Asia/Ho_Chi_Minh')`);
  await tx.execute(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at)
                       select ${A.id}, ${B2}, ${c.id}, 5 + n, now() + n * interval '7 days', now() + n * interval '7 days' + interval '90 minutes' from generate_series(1, 3) n`);
  let placeId: string | null = null;
  if (placed) {
    placeId = (
      await one<{ id: string }>(
        tx,
        sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
            values (${A.id}, ${B2}, ${c.id}, ${placed.id}, ${placed.studentId}, current_date + 1) returning id`,
      )
    ).id;
  }
  await tx.execute(sql`update import_row set status = 'imported', class_id = ${c.id}, class_enrolment_id = ${placeId},
                       undo_data = ${JSON.stringify({ createdClass: true, placed: placeId !== null })}::jsonb where import_job_id = ${id}`);
  return { id, classId: c.id, placeId };
}

let real: { t: Awaited<ReturnType<typeof commitTeachers>>; r: Awaited<ReturnType<typeof commitRooms>>; c: Awaited<ReturnType<typeof commitClass>> };
const REAL_EMAIL = "gv.nhap@example.test";

async function undoTeachers(tx: Tx) {
  await undo(tx, real.t.id);
  const { n } = await one<{ n: number }>(tx, sql`select app_import_undo_teacher_links(${real.t.id}) as n`);
  await tx.execute(sql`delete from teacher_branch where teacher_id = ${real.t.teacherId}`);
  await tx.execute(sql`delete from teacher where import_job_id = ${real.t.id}`);
  return n;
}
async function undoRooms(tx: Tx) {
  await undo(tx, real.r.id);
  await tx.execute(sql`delete from room where import_job_id = ${real.r.id}`);
}
async function undoClass(tx: Tx) {
  await undo(tx, real.c.id);
  await tx.execute(sql`delete from class_enrolment where id in (select class_enrolment_id from import_row where import_job_id = ${real.c.id})`);
  return rows(tx, sql`delete from class where import_job_id = ${real.c.id} returning id`);
}

beforeAll(async () => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
  real = {
    t: await withTenant(HR2, (tx) => commitTeachers(tx, "hr", REAL_EMAIL), app.db),
    r: await withTenant(ctx("owner"), commitRooms, app.db),
    c: await withTenant(ctx("sales"), (tx) => commitClass(tx, enrolment), app.db),
  };
});
afterAll(async () => {
  if (real) {
    await withTenant(HR2, undoTeachers, app.db);
    await withTenant(ctx("owner"), undoRooms, app.db);
    await withTenant(ctx("sales"), undoClass, app.db);
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    try {
      await pg.begin(async (tx) => {
        for (const t of ["import_job", "import_row", "teacher_contact"]) await tx.unsafe(`alter table ${t} no force row level security`);
        await tx`delete from teacher_contact where tenant_id = ${A.id}`;
        await tx`delete from import_job where id in ${tx([real.t.id, real.r.id, real.c.id])}`;
        for (const t of ["import_job", "import_row", "teacher_contact"]) await tx.unsafe(`alter table ${t} force row level security`);
      });
    } finally {
      await pg.end();
    }
  }
  await app?.close();
});

describe("who uses each import kind (AC5)", () => {
  const allowed: Record<Kind, StaffRole[]> = {
    teachers: ["owner", "branch_manager", "hr"],
    rooms: ["owner", "branch_manager"],
    classes: ["owner", "branch_manager", "sales"],
  };
  const cases = (Object.keys(allowed) as Kind[]).flatMap((k) => (["owner", "branch_manager", "hr", "sales", "accountant", "teacher"] as StaffRole[]).map((r) => [k, r] as const));
  it.each(cases)("%s by %s", async (kind, role) => {
    const c = ctx(role, role === "owner" ? undefined : [B2]);
    const out = await rolledBack(c, async (tx) => {
      const make = async (sp: Tx) => {
        const id = await newJob(sp, role, B2, kind);
        await addRow(sp, id, B2, 2, "skip");
        await commit(sp, id);
      };
      if (!allowed[kind].includes(role)) return (await refused(tx, make)).code;
      await make(tx);
      return "saved";
    });
    expect(out).toBe(allowed[kind].includes(role) ? "saved" : "42501");
  });

  it("a teacher file's rows are hidden from sales and the accountant; HR sees teacher jobs only", async () => {
    const count = (c: RequestContext) =>
      rolledBack(c, async (tx) => ({
        jobs: (await rows<{ kind: string }>(tx, sql`select kind from import_job where id in (${real.t.id}, ${real.r.id}, ${real.c.id}) order by kind`)).map((r) => r.kind),
        rows: (await one<{ n: number }>(tx, sql`select count(*)::int as n from import_row where import_job_id = ${real.t.id}`)).n,
        others: (await one<{ n: number }>(tx, sql`select count(*)::int as n from import_job where kind not in ('teachers', 'rooms', 'classes')`)).n,
      }));
    expect(await count(HR2)).toEqual({ jobs: ["teachers"], rows: 2, others: 0 });
    expect(await count(ctx("sales"))).toMatchObject({ jobs: ["classes"], rows: 0 });
    expect(await count(ctx("accountant"))).toMatchObject({ jobs: [], rows: 0 });
    expect(await count(ctx("owner"))).toMatchObject({ jobs: ["classes", "rooms", "teachers"], rows: 2 });
    // Another branch, another center: nothing.
    expect(await count(ctx("branch_manager"))).toMatchObject({ jobs: [], rows: 0 });
    const o = B.users.find((x) => x.role === "owner")!;
    expect(await count({ tenantId: B.id, userId: o.id, role: "owner", branchIds: B.branches.map((b) => b.id) })).toMatchObject({ jobs: [], rows: 0 });
  });
});

describe("teacher contacts and matching (AC2)", () => {
  it("contacts are read by who manages one of the teacher's branches, written by the home branch only", async () => {
    const seen = (c: RequestContext) => rolledBack(c, async (tx) => (await rows(tx, sql`select 1 from teacher_contact where teacher_id = ${T_B1.id}`)).length);
    expect(await seen(ctx("branch_manager"))).toBe(1); // home branch 1
    expect(await seen(HR2)).toBe(1); // linked to branch 2 by the import
    expect(await seen(ctx("sales"))).toBe(0);
    expect(await seen(ctx("accountant"))).toBe(0);
    expect(await seen(ctx("teacher"))).toBe(0);
    const r = await rolledBack(HR2, async (tx) => ({
      update: (await rows(tx, sql`update teacher_contact set phone = null where teacher_id = ${T_B1.id} returning teacher_id`)).length,
      insert: (await refused(tx, (sp) => sp.execute(sql`insert into teacher_contact (tenant_id, teacher_id) values (${A.id}, ${T_BOTH.id})`))).code,
      del: (await refused(tx, (sp) => sp.execute(sql`delete from teacher_contact`))).code,
    }));
    expect(r).toEqual({ update: 0, insert: "42501", del: "42501" });
  });

  it("finds a teacher of any branch by contact or login email, and echoes only the caller's values", async () => {
    const login = A.users.find((u) => u.id === T_BOTH.appUserId)!.email;
    const found = await rolledBack(HR2, async (tx) => ({
      hits: await rows(tx, sql`select * from app_import_match_teachers(${B2}, array[${real.t.phone}, '0900000001'], array[${REAL_EMAIL}, ${login}])`),
      branches: (await one<{ b: string }>(tx, sql`select current_setting('app.branch_ids') as b`)).b,
    }));
    expect(found.hits).toHaveLength(3);
    expect(found.hits).toEqual(
      expect.arrayContaining([
        { teacher_id: real.t.teacherId, matched_phone: real.t.phone, matched_email: null },
        { teacher_id: T_B1.id, matched_phone: null, matched_email: REAL_EMAIL },
        { teacher_id: T_BOTH.id, matched_phone: null, matched_email: login },
      ]),
    );
    expect(found.branches).toBe(B2); // the caller's branches are back
  });

  it("refuses other roles, another branch and too many values", async () => {
    const q = (b: string) => sql`select * from app_import_match_teachers(${b}, array['0900000001'], null)`;
    for (const role of ["sales", "accountant", "teacher"] as StaffRole[]) {
      expect((await rolledBack(ctx(role), (tx) => refused(tx, (sp) => sp.execute(q(B2))))).code).toBe("42501");
    }
    expect((await rolledBack(HR2, (tx) => refused(tx, (sp) => sp.execute(q(B1))))).code).toBe("42501");
    const many = sql`select * from app_import_match_teachers(${B2}, array(select n::text from generate_series(1, 1001) n), null)`;
    expect((await rolledBack(HR2, (tx) => refused(tx, (sp) => sp.execute(many)))).code).toBe("54000");
  });
});

describe("linking a row to an existing teacher (AC2, AC4)", () => {
  it("adds the job's branch and fills empty contact fields of a teacher whose home is another branch", async () => {
    expect(real.t.linked).toEqual({ teacher_id: T_B1.id, branch_added: true, login_branch_added: false, filled: ["email"] });
    const row = await rolledBack(HR2, (tx) => one(tx, sql`select status, undo_data from import_row where import_job_id = ${real.t.id} and row_number = 3`));
    expect(row).toEqual({ status: "imported", undo_data: { linked: true, branchAdded: true, loginBranchAdded: false, filled: ["email"] } });
  });

  it("never overwrites a contact value, and changes nothing for a teacher already at the branch", async () => {
    const r = await rolledBack(HR2, async (tx) => {
      const id = await newJob(tx, "hr", B2, "teachers");
      await addRow(tx, id, B2, 2, "link", real.t.teacherId);
      await commit(tx, id);
      const res = await link(tx, id, 2, "0900000002", null);
      return { res, contact: await one(tx, sql`select phone from teacher_contact where teacher_id = ${real.t.teacherId}`) };
    });
    expect(r.res).toMatchObject({ branch_added: false, filled: [] });
    expect(r.contact).toEqual({ phone: real.t.phone });
  });

  it("gives the teacher's login the branch it adds, and the undo takes exactly that back", async () => {
    const T = T_BOTH;
    const r = await rolledBack(ctx("owner"), async (tx) => {
      // The seeded login teacher works at both branches; take branch 2 away first.
      await tx.execute(sql`update class set teacher_id = null where teacher_id = ${T.id} and branch_id = ${B2}`);
      await tx.execute(sql`update class_session set teacher_id = null where teacher_id = ${T.id} and branch_id = ${B2} and status = 'scheduled'`);
      await tx.execute(sql`delete from teacher_branch where teacher_id = ${T.id} and branch_id = ${B2}`);
      await tx.execute(sql`delete from user_branch where user_id = ${T.appUserId} and branch_id = ${B2}`);
      const access = async () => (await rows(tx, sql`select 1 from user_branch where user_id = ${T.appUserId}`)).length;
      const id = await newJob(tx, "owner", B2, "teachers");
      await addRow(tx, id, B2, 2, "link", T.id);
      await commit(tx, id);
      const res = await link(tx, id, 2, null, null);
      const during = await access();
      await undo(tx, id);
      await tx.execute(sql`select app_import_undo_teacher_links(${id})`);
      return { res, during, after: await access(), branches: (await rows(tx, sql`select 1 from teacher_branch where teacher_id = ${T.id}`)).length };
    });
    expect(r).toMatchObject({ res: { branch_added: true, login_branch_added: true }, during: 2, after: 1, branches: 1 });
  });

  it("only inside the commit, only for a row staff set to link, only an active teacher", async () => {
    const r = await rolledBack(HR2, async (tx) => {
      const later = await refused(tx, (sp) => link(sp, real.t.id, 3, null, null));
      const id = await newJob(tx, "hr", B2, "teachers");
      await addRow(tx, id, B2, 2, "link", T_B1.id);
      await addRow(tx, id, B2, 3, "create", T_B1.id);
      const early = await refused(tx, (sp) => link(sp, id, 2, null, null));
      await commit(tx, id);
      const notLink = await refused(tx, (sp) => link(sp, id, 3, null, null));
      return [later, early, notLink].map((e) => e.constraint_name);
    });
    expect(r).toEqual(["import_link_teacher", "import_link_teacher", "import_link_teacher"]);
    const inactive = await rolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`update teacher set is_active = false where id = ${T_B1.id}`);
      const id = await newJob(tx, "owner", B2, "teachers");
      await addRow(tx, id, B2, 2, "link", T_B1.id);
      await commit(tx, id);
      return refused(tx, (sp) => link(sp, id, 2, null, null));
    });
    expect(inactive.constraint_name).toBe("import_link_teacher_inactive");
  });
});

describe("labels and row results", () => {
  it("only the committing job labels a record, of its own kind and branch; nobody relabels", async () => {
    const r = await rolledBack(ctx("owner"), async (tx) => {
      const room = (job: string | null, b = B2) =>
        refused(tx, (sp) => sp.execute(sql`insert into room (tenant_id, branch_id, name, capacity, import_job_id) values (${A.id}, ${b}, 'Phòng thử', 5, ${job})`));
      const rooms = await newJob(tx, "owner", B2, "rooms");
      const before = await room(rooms);
      await commit(tx, rooms);
      const otherBranch = await room(rooms, B1);
      const teachers = await newJob(tx, "owner", B2, "teachers");
      await commit(tx, teachers);
      const otherKind = await room(teachers);
      const earlier = await room(real.r.id);
      const relabel = await refused(tx, (sp) => sp.execute(sql`update room set import_job_id = null where id = ${real.r.roomId}`));
      const cls = await refused(tx, (sp) => sp.execute(sql`update class set prior_session_count = 1 where id = ${sched.classes[0].id}`));
      return [before, otherBranch, otherKind, earlier, relabel, cls].map((e) => e.constraint_name);
    });
    expect(r).toEqual(Array(6).fill("import_label"));
  });

  it("a row cannot claim another job's room, an older class place, or results before the commit", async () => {
    const r = await rolledBack(ctx("owner"), async (tx) => {
      const rooms = await newJob(tx, "owner", B2, "rooms");
      await addRow(tx, rooms, B2, 2, "create");
      await commit(tx, rooms);
      const room = await refused(tx, (sp) => sp.execute(sql`update import_row set room_id = ${real.r.roomId} where import_job_id = ${rooms}`));
      const classes = await newJob(tx, "owner", B2, "classes");
      await addRow(tx, classes, B2, 2, "create");
      const early = await refused(tx, (sp) => sp.execute(sql`update import_row set class_id = ${real.c.classId} where import_job_id = ${classes}`));
      const teacher = await refused(tx, (sp) => sp.execute(sql`update import_row set teacher_id = ${T_B1.id} where import_job_id = ${classes}`));
      await commit(tx, classes);
      const seeded = sched.classEnrolments.find((ce) => ce.branchId === B2)!;
      const place = await refused(tx, (sp) =>
        sp.execute(sql`update import_row set class_id = ${seeded.classId}, class_enrolment_id = (select id from class_enrolment where class_id = ${seeded.classId} limit 1) where import_job_id = ${classes}`),
      );
      return [room, early, teacher, place].map((e) => e.code);
    });
    expect(r).toEqual(["23514", "23514", "23514", "23514"]);
  });

  it("corrections are kept before the commit and frozen after it", async () => {
    const r = await rolledBack(ctx("sales"), async (tx) => {
      const id = await newJob(tx, "sales", B2, "classes");
      await addRow(tx, id, B2, 2, "create");
      await tx.execute(sql`update import_row set corrections = '{"slots": []}' where import_job_id = ${id}`);
      return refused(tx, (sp) => sp.execute(sql`update import_row set corrections = '{}' where import_job_id = ${real.c.id}`));
    });
    expect(r.code).toBe("23514");
  });
});

describe("undo (AC4)", () => {
  it("nothing blocks an unused job of each kind; the undo removes exactly what it created", async () => {
    const t = await rolledBack(HR2, async (tx) => {
      const before = await used(tx, real.t.id);
      const links = await undoTeachers(tx);
      return {
        before,
        links,
        branches: (await rows(tx, sql`select 1 from teacher_branch where teacher_id = ${T_B1.id}`)).length,
        created: (await rows(tx, sql`select 1 from teacher where id = ${real.t.teacherId}`)).length,
        row: await one(tx, sql`select teacher_id from import_row where import_job_id = ${real.t.id} and row_number = 2`),
      };
    });
    expect(t).toEqual({ before: [], links: 1, branches: 1, created: 0, row: { teacher_id: null } });
    const r = await rolledBack(ctx("owner"), async (tx) => {
      const before = await used(tx, real.r.id);
      await undoRooms(tx);
      return { before, left: (await rows(tx, sql`select 1 from room where id = ${real.r.roomId}`)).length };
    });
    expect(r).toEqual({ before: [], left: 0 });
    const c = await rolledBack(ctx("sales"), async (tx) => {
      const before = await used(tx, real.c.id);
      const removed = await undoClass(tx);
      return { before, removed: removed.length, sessions: (await rows(tx, sql`select 1 from class_session where class_id = ${real.c.classId}`)).length };
    });
    expect(c).toEqual({ before: [], removed: 1, sessions: 0 });
  });

  it("names what was used since: teacher", async () => {
    const r = await rolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`update teacher set display_name = 'Cô Mẫu' where id = ${real.t.teacherId}`);
      await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${A.id}, ${real.t.teacherId}, ${B1})`);
      await tx.execute(sql`update class set teacher_id = ${T_B1.id} where id = ${real.c.classId}`);
      return used(tx, real.t.id);
    });
    expect(r.sort()).toEqual(["teacher:class", "teacher:edited", "teacher:other_branch"]);
  });

  it("names what was used since: room", async () => {
    const r = await rolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`update class set room_id = ${real.r.roomId} where id = ${real.c.classId}`);
      return used(tx, real.r.id);
    });
    expect(r).toEqual(["room:class"]);
  });

  it("names what was used since: class", async () => {
    const r = await rolledBack(ctx("owner"), async (tx) => {
      await tx.execute(sql`update class set name = 'Đổi tên' where id = ${real.c.classId}`);
      await tx.execute(sql`update class_session set status = 'cancelled' where class_id = ${real.c.classId} and sequence_no = 6`);
      await tx.execute(sql`update class_enrolment set left_on = joined_on where id = ${real.c.placeId}`);
      return used(tx, real.c.id);
    });
    expect(r.sort()).toEqual(["class:edited", "class:schedule_changed", "class_enrolment:edited"]);
  });

  it("is refused to roles that cannot save the kind, and the inner function is not callable", async () => {
    expect((await rolledBack(ctx("accountant"), (tx) => refused(tx, (sp) => used(sp, real.c.id)))).code).toBe("P0002");
    expect((await rolledBack(HR2, (tx) => refused(tx, (sp) => used(sp, real.c.id)))).code).toBe("P0002");
    expect((await rolledBack(ctx("teacher"), (tx) => refused(tx, (sp) => used(sp, real.t.id)))).code).toBe("42501");
    const inner = sql`select * from app_import_used_schedule_records(${A.id}, ${real.t.id}, 'teachers', ${B2}, pg_current_xact_id())`;
    expect((await rolledBack(ctx("owner"), (tx) => refused(tx, (sp) => sp.execute(inner)))).code).toBe("42501");
  });
});

describe("lessons of a class that was already running", () => {
  it("the first coming session gets the lesson after those held before the import", async () => {
    const r = await rolledBack(ctx("sales"), async (tx) => {
      const { classId } = await commitClass(tx);
      await tx.execute(sql`select app_relink_class_lessons(${classId})`);
      return rows<{ seq: number; lesson: number }>(
        tx,
        sql`select s.sequence_no as seq, l.sequence_no as lesson from class_session s join syllabus_lesson l on l.id = s.syllabus_lesson_id
            where s.class_id = ${classId} order by s.starts_at`,
      );
    });
    expect(r).toEqual([6, 7, 8].map((n) => ({ seq: n, lesson: n })));
  });
});

describe("rollback of 0175", () => {
  const owner = () => postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
  it("refuses while jobs of the new kinds exist", async () => {
    const pg = owner();
    try {
      await expect(pg.begin((tx) => tx.unsafe(ROLLBACK_0175))).rejects.toThrow(/before rolling back 0175/);
    } finally {
      await pg.end();
    }
  });
  it("chain: 0175's runs 0176's first (tests/db/early-renewal-real-end.test.ts), 0174's chain runs it first and re-applies it last", () => {
    expect(ROLLBACK_0174).toBe(`${ROLLBACK_0175}\n${DOWN_0174}`);
    expect(REAPPLY_0174).toBe(`${UP_0174}\n${REAPPLY_0175}`);
  });
});

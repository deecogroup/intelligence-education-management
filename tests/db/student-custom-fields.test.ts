// The center's own student fields, the database part (issue #172, ADR 0025,
// drizzle/0178_student_custom_fields.sql). Runs as the APP role against the seed; every case rolls back.
// Tenant A: the branch manager works at branch 1, sales at branch 2, accountant, HR and teacher at both.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { CUSTOM_FIELD_LIMITS, type StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";
import { DOWN_0176, REAPPLY_0176, ROLLBACK_0176, UP_0176 } from "./rollback-0176";
import { DOWN_0177, REAPPLY_0177, ROLLBACK_0177, UP_0177 } from "./rollback-0177";
import { DOWN_0178, REAPPLY_0178, ROLLBACK_0178, UP_0178 } from "./rollback-0178";
import { REAPPLY_0179, ROLLBACK_0179 } from "./rollback-0179";

const [A, B] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const cls = (code: string) => sc.classes.find((c) => c.code === code)!;
/** Branch 1, the teacher login's class; branch 1, another teacher's, one session covered; branch 2, another teacher's. */
const [C1, C2, C3] = [cls("TN1-A"), cls("GT-B1"), cls("LT-T")];
const T1 = sc.teachers[0];
const sessionsOf = (c: { id: string }) => sc.sessions.filter((s) => s.classId === c.id);
const studentOf = (c: { id: string }) => sc.classEnrolments.find((ce) => ce.classId === c.id && ce.leftOn === null)!.studentId;
const [S1, S2, S3] = [studentOf(C1), studentOf(C2), studentOf(C3)];
const ownSession = sessionsOf(C1).find((s) => s.status === "scheduled")!;
const covered = sessionsOf(C2).find((s) => s.substituteTeacherId === T1.id)!;
const notCovered = sessionsOf(C2).find((s) => s.substituteTeacherId === null && s.status === "scheduled")!;
const branch2Session = sessionsOf(C3).find((s) => s.status === "scheduled")!;

function ctx(role: StaffRole, branchIds?: string[]): RequestContext {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: branchIds ?? (role === "owner" ? [B1, B2] : u.branchIds) };
}
const OWNER = ctx("owner");

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(() => app?.close());

async function rows<T = Record<string, unknown>>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
class Rollback extends Error {}
/** Runs as the owner (switch with `as`) and rolls back. */
async function rolledBack<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  let out: T | undefined;
  await withTenant(
    OWNER,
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
const as = (tx: Tx, c: RequestContext) => setRequestContext(tx, c);
type PgErr = { code?: string; constraint_name?: string; detail?: string };
/** Constraint name (or SQLSTATE) of a refused statement, in a savepoint; "ok" when it ran. */
async function outcome(tx: Tx, q: ReturnType<typeof sql>): Promise<string> {
  try {
    await tx.transaction((sp) => sp.execute(q));
    return "ok";
  } catch (e) {
    const err = e as PgErr & { cause?: PgErr };
    const c = err.cause ?? err;
    return c.constraint_name ?? c.code ?? "?";
  }
}

type Def = { id: string; key: string };
type NewField = { label: string; type?: string; options?: unknown; required?: boolean; teachers?: boolean; hr?: boolean };
const insertField = (f: NewField, tenantId = A.id) => sql`
  insert into custom_field_definition (tenant_id, label, field_type, options, required, visible_to_teachers, visible_to_hr)
  values (${tenantId}, ${f.label}, ${f.type ?? "text"}, ${JSON.stringify(f.options ?? [])}::jsonb, ${f.required ?? false},
          ${f.teachers ?? false}, ${f.hr ?? false}) returning id::text, key`;
const field = async (tx: Tx, f: NewField) => (await rows<Def>(tx, insertField(f)))[0];
const setValues = (studentId: string, values: unknown, remove: string[] = []) => sql`
  update student set custom_fields = (custom_fields - ${sql.param(`{${remove.join(",")}}`)}::text[]) || ${JSON.stringify(values)}::jsonb where id = ${studentId}`;
const archive = (id: string, status = "archived") => sql`update custom_field_definition set status = ${status}, version = version + 1 where id = ${id}`;
const opt = (id: string, label: string, archived = false) => ({ id, label, archived });
const labels = async (tx: Tx) => (await rows<{ label: string }>(tx, sql`select label from custom_field_definition order by label`)).map((r) => r.label);

describe("custom_field_definition: who sees and changes fields", () => {
  it("no field exists until the owner adds one", async () => {
    expect(await rolledBack(labels)).toEqual([]);
  });

  it("only the owner adds and changes fields; nobody deletes one; key and type never change", async () => {
    await rolledBack(async (tx) => {
      const f = await field(tx, { label: "Ca học ở trường" });
      expect(f.key).toMatch(/^f_[0-9a-f]{16}$/);
      expect(await outcome(tx, sql`update custom_field_definition set field_type = 'number' where id = ${f.id}`)).toBe("42501");
      expect(await outcome(tx, sql`update custom_field_definition set key = 'f_0000000000000000' where id = ${f.id}`)).toBe("42501");
      expect(await outcome(tx, sql`delete from custom_field_definition where id = ${f.id}`)).toBe("42501");
      for (const role of ["branch_manager", "accountant", "sales", "hr", "teacher"] as const) {
        await as(tx, ctx(role));
        expect(await outcome(tx, insertField({ label: `X ${role}` })), role).toBe("42501");
        expect(await rows(tx, sql`update custom_field_definition set label = 'Khác' where id = ${f.id} returning id`), role).toEqual([]);
      }
    });
  });

  it("each role reads only its fields; removed ones only the owner; signed-out and system contexts none", async () => {
    await rolledBack(async (tx) => {
      await field(tx, { label: "a riêng" });
      await field(tx, { label: "b giáo viên", teachers: true });
      await field(tx, { label: "c nhân sự", hr: true });
      const gone = await field(tx, { label: "d đã gỡ", teachers: true, hr: true });
      await tx.execute(archive(gone.id));
      expect(await labels(tx)).toHaveLength(4);
      for (const role of ["branch_manager", "accountant", "sales"] as const) {
        await as(tx, ctx(role));
        expect(await labels(tx), role).toEqual(["a riêng", "b giáo viên", "c nhân sự"]);
      }
      await as(tx, ctx("teacher"));
      expect(await labels(tx)).toEqual(["b giáo viên"]);
      await as(tx, ctx("hr"));
      expect(await labels(tx)).toEqual(["c nhân sự"]);
      await as(tx, { actorType: "anonymous", tenantId: A.id, userId: null, role: null, branchIds: [] });
      expect(await labels(tx)).toEqual([]);
      await as(tx, { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });
      expect(await labels(tx)).toEqual([]);
    });
  });

  it("another center's fields are invisible, cannot be written and do not validate values", async () => {
    await rolledBack(async (tx) => {
      const f = await field(tx, { label: "Của A" });
      expect(await outcome(tx, insertField({ label: "Lạc" }, B.id))).toBe("42501");
      const owner = B.users.find((u) => u.role === "owner")!;
      await as(tx, { tenantId: B.id, userId: owner.id, role: "owner", branchIds: B.branches.map((b) => b.id) });
      expect(await labels(tx)).toEqual([]);
      expect(await rows(tx, sql`update custom_field_definition set label = 'x' where id = ${f.id} returning id`)).toEqual([]);
      expect(await outcome(tx, setValues(B.records.students[0].id, { [f.key]: "x" }))).toBe("student_custom_field_inactive");
      expect(await outcome(tx, insertField({ label: "Của A" }, B.id))).toBe("ok");
    });
  });

  it("labels, options, the active limit and archived_at are checked", async () => {
    await rolledBack(async (tx) => {
      const f = await field(tx, { label: "Màu", type: "list", options: [opt("a", "Đỏ"), opt("b", "Xanh")] });
      const bad: [NewField, string][] = [
        [{ label: "màu" }, "custom_field_definition_tenant_active_label_key"],
        [{ label: " x" }, "custom_field_definition_label_check"],
        [{ label: "x".repeat(CUSTOM_FIELD_LIMITS.labelLength + 1) }, "custom_field_definition_label_check"],
        [{ label: "x", type: "money" }, "custom_field_definition_field_type_check"],
        [{ label: "x", type: "text", options: [opt("a", "A")] }, "custom_field_options"],
        [{ label: "x", type: "list" }, "custom_field_options"],
        [{ label: "x", type: "list", options: {} }, "custom_field_options"],
        [{ label: "x", type: "list", options: ["A"] }, "custom_field_options"],
        [{ label: "x", type: "list", options: [{ id: "a", label: "A" }] }, "custom_field_options"],
        [{ label: "x", type: "list", options: [opt("a", "A"), opt("a", "B")] }, "custom_field_options"],
        [{ label: "x", type: "list", options: [opt("a", "A"), opt("b", "a")] }, "custom_field_options"],
        [{ label: "x", type: "list", options: [opt("a", "A", true)] }, "custom_field_options"],
        [{ label: "x", type: "list", options: Array.from({ length: CUSTOM_FIELD_LIMITS.options + 1 }, (_, i) => opt(`o${i}`, `L${i}`)) }, "custom_field_options"],
      ];
      for (const [n, want] of bad) expect(await outcome(tx, insertField(n)), JSON.stringify(n).slice(0, 80)).toBe(want);

      const options = (o: unknown) => sql`update custom_field_definition set options = ${JSON.stringify(o)}::jsonb where id = ${f.id}`;
      expect(await outcome(tx, options([opt("a", "Đỏ")]))).toBe("custom_field_option_removed");
      expect(await outcome(tx, options([opt("a", "Đỏ tươi"), opt("b", "Xanh", true), opt("c", "Xanh")]))).toBe("ok");

      await tx.execute(archive(f.id));
      expect((await rows<{ at: Date | null }>(tx, sql`select archived_at as at from custom_field_definition where id = ${f.id}`))[0].at).not.toBeNull();
      // The label is free again; putting the old field back then clashes.
      const again = await field(tx, { label: "Màu" });
      expect(await outcome(tx, archive(f.id, "active"))).toBe("custom_field_definition_tenant_active_label_key");
      await tx.execute(archive(again.id));
      expect(await outcome(tx, archive(f.id, "active"))).toBe("ok");
      expect((await rows<{ at: Date | null }>(tx, sql`select archived_at as at from custom_field_definition where id = ${f.id}`))[0].at).toBeNull();

      for (let i = 1; i < CUSTOM_FIELD_LIMITS.activeFields; i++) await field(tx, { label: `Trường ${i}` });
      expect(await outcome(tx, insertField({ label: "Thừa" }))).toBe("custom_field_limit");
      expect(await outcome(tx, archive(again.id, "active"))).toBe("custom_field_limit");
    });
  });
});

describe("student.custom_fields: values", () => {
  it("checks a value against the field's type", async () => {
    await rolledBack(async (tx) => {
      const t = await field(tx, { label: "T" });
      const n = await field(tx, { label: "N", type: "number" });
      const d = await field(tx, { label: "D", type: "date" });
      const l = await field(tx, { label: "L", type: "list", options: [opt("a", "A"), opt("b", "B", true)] });
      const cases: [Def, unknown, boolean][] = [
        [t, "Sáng", true], [t, "x".repeat(CUSTOM_FIELD_LIMITS.textLength), true],
        [t, "x".repeat(CUSTOM_FIELD_LIMITS.textLength + 1), false], [t, "", false], [t, " x", false], [t, 1, false], [t, null, false], [t, ["x"], false],
        [n, 0, true], [n, -2.5, true], [n, 1.23456, false], [n, CUSTOM_FIELD_LIMITS.numberAbs, true], [n, CUSTOM_FIELD_LIMITS.numberAbs + 1, false], [n, "5", false],
        [d, "2024-02-29", true], [d, "2023-02-29", false], [d, "2024-13-01", false], [d, "1899-12-31", false], [d, "2101-01-01", false], [d, "29/02/2024", false], [d, 20240229, false],
        [l, "a", true], [l, "b", false], [l, "A", false], [l, 1, false],
      ];
      for (const [f, v, okay] of cases) {
        expect(await outcome(tx, setValues(S1, { [f.key]: v })), JSON.stringify(v)?.slice(0, 40)).toBe(okay ? "ok" : "student_custom_field_value");
      }
      expect(await outcome(tx, setValues(S1, { f_0000000000000000: "x" }))).toBe("student_custom_field_inactive");
      const insert = (values: unknown) => sql`insert into student (tenant_id, branch_id, student_code, full_name, custom_fields)
        values (${A.id}, ${B1}, 'CF-TEST-1', 'Học viên (FAKE)', ${JSON.stringify(values)}::jsonb)`;
      expect(await outcome(tx, insert({ [n.key]: "x" }))).toBe("student_custom_field_value");
      expect(await outcome(tx, insert({ [n.key]: 3 }))).toBe("ok");
    });
  });

  it("only who may write the student's record writes values: role and branch", async () => {
    await rolledBack(async (tx) => {
      const f = await field(tx, { label: "T", teachers: true, hr: true });
      const write = (id: string) => rows(tx, sql`${setValues(id, { [f.key]: "x" })} returning id`);
      const tried: [StaffRole, string, number][] = [
        ["branch_manager", S1, 1], ["branch_manager", S3, 0], ["sales", S3, 1], ["sales", S1, 0],
        ["accountant", S1, 0], ["hr", S1, 0], ["teacher", S1, 0],
      ];
      for (const [role, id, n] of tried) {
        await as(tx, ctx(role));
        expect(await write(id), `${role} ${id}`).toHaveLength(n);
      }
    });
  });

  it("a removed field keeps its values, takes no new ones, and comes back with them", async () => {
    await rolledBack(async (tx) => {
      const old = await field(tx, { label: "Cũ" });
      const live = await field(tx, { label: "Mới" });
      await tx.execute(setValues(S1, { [old.key]: "giữ lại", [live.key]: "1" }));
      await tx.execute(archive(old.id));
      await as(tx, ctx("branch_manager"));
      expect(await outcome(tx, setValues(S1, { [live.key]: "2" }))).toBe("ok");
      expect(await outcome(tx, setValues(S1, { [old.key]: "đổi" }))).toBe("student_custom_field_inactive");
      expect(await outcome(tx, setValues(S1, {}, [old.key]))).toBe("student_custom_field_inactive");
      const read = () => rows<{ field_id: string; value: unknown }>(tx, sql`select field_id::text, value from app_session_student_custom_fields(${ownSession.id}) where student_id = ${S1}`);
      expect(await read()).toEqual([{ field_id: live.id, value: "2" }]);
      await as(tx, OWNER);
      await tx.execute(archive(old.id, "active"));
      expect(new Set((await read()).map((r) => r.value))).toEqual(new Set(["giữ lại", "2"]));
    });
  });

  it("an option no longer in use stays on students who have it", async () => {
    await rolledBack(async (tx) => {
      const l = await field(tx, { label: "L", type: "list", options: [opt("a", "A"), opt("b", "B")] });
      const t = await field(tx, { label: "T" });
      await tx.execute(setValues(S1, { [l.key]: "a" }));
      await tx.execute(sql`update custom_field_definition set options = ${JSON.stringify([opt("a", "A", true), opt("b", "B")])}::jsonb where id = ${l.id}`);
      expect(await outcome(tx, setValues(S1, { [t.key]: "x" }))).toBe("ok");
      expect(await outcome(tx, setValues(S2, { [l.key]: "a" }))).toBe("student_custom_field_value");
    });
  });

  it("a required value is replaced, never emptied; a student without one can still be saved", async () => {
    await rolledBack(async (tx) => {
      const f = await field(tx, { label: "Bắt buộc", required: true });
      expect(await outcome(tx, sql`update student set school = 'Trường Mẫu' where id = ${S1}`)).toBe("ok");
      await tx.execute(setValues(S1, { [f.key]: "x" }));
      expect(await outcome(tx, setValues(S1, { [f.key]: "y" }))).toBe("ok");
      expect(await outcome(tx, setValues(S1, {}, [f.key]))).toBe("student_custom_field_required");
      await tx.execute(sql`update custom_field_definition set required = false where id = ${f.id}`);
      expect(await outcome(tx, setValues(S1, {}, [f.key]))).toBe("ok");
    });
  });

  it("the undo of a student import may take back what it filled, required or removed since", async () => {
    await rolledBack(async (tx) => {
      const req = await field(tx, { label: "Bắt buộc", required: true });
      const gone = await field(tx, { label: "Gỡ" });
      await tx.execute(setValues(S1, { [req.key]: "x", [gone.key]: "y" }));
      await tx.execute(archive(gone.id));
      const [job] = await rows<{ id: string }>(
        tx,
        sql`insert into import_job (tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows, status)
            values (${A.id}, ${B1}, ${OWNER.userId}, 'students', 'imports/cf.xlsx', 'cf.xlsx', '{a}', 1, 'validated') returning id`,
      );
      expect(await outcome(tx, setValues(S1, {}, [req.key]))).toBe("student_custom_field_required");
      await tx.execute(sql`update import_job set status = 'committed' where id = ${job.id}`);
      expect(await outcome(tx, setValues(S1, {}, [req.key]))).toBe("student_custom_field_required");
      await tx.execute(sql`update import_job set status = 'undone' where id = ${job.id}`);
      expect(await outcome(tx, setValues(S1, {}, [req.key, gone.key]))).toBe("ok");
    });
  });

  describe("merging duplicates combines the values key by key (#645)", () => {
    const make = async (tx: Tx, code: string, v: Record<string, unknown>, branch = B1) =>
      (await rows<{ id: string }>(tx, sql`insert into student (tenant_id, branch_id, student_code, full_name, custom_fields)
        values (${A.id}, ${branch}, ${code}, 'Học viên (FAKE)', ${JSON.stringify(v)}::jsonb) returning id`))[0].id;
    const merge = (keep: string, gone: string, choices: { custom_fields?: string }) =>
      sql`select * from app_merge_students(${keep}::uuid, ${gone}::uuid, 1, 1, ${JSON.stringify(choices)}::jsonb)`;
    const valuesOf = async (tx: Tx, id: string) => (await rows<{ v: unknown }>(tx, sql`select custom_fields as v from student where id = ${id}`))[0].v;

    it.each([
      { pick: "merged", choices: { custom_fields: "merged" }, both: "m", taken: ["custom_fields"] },
      { pick: "kept", choices: { custom_fields: "kept" }, both: "k", taken: [] },
      { pick: "nothing", choices: {}, both: "k", taken: [] },
    ])("picking $pick: a value only one record has stays, also of a removed field; a value both have follows the pick, but never in a removed field", async ({ choices, both, taken }) => {
      await rolledBack(async (tx) => {
        const f = {} as Record<"live" | "liveK" | "liveM" | "old" | "oldK" | "oldM", { id: string; key: string }>;
        for (const name of ["live", "liveK", "liveM", "old", "oldK", "oldM"] as const) f[name] = await field(tx, { label: name });
        const keep = await make(tx, "CF-K", { [f.live.key]: "k", [f.liveK.key]: "k", [f.old.key]: "k", [f.oldK.key]: "k" });
        const goneValues = { [f.live.key]: "m", [f.liveM.key]: "m", [f.old.key]: "m", [f.oldM.key]: "m" };
        const gone = await make(tx, "CF-M", goneValues);
        for (const x of [f.old, f.oldK, f.oldM]) await tx.execute(archive(x.id));
        // The branch manager cannot see the removed fields; their values survive all the same.
        await as(tx, ctx("branch_manager"));
        expect((await rows<{ t: string[] }>(tx, sql`select fields_from_merged as t from (${merge(keep, gone, choices)}) x`))[0].t).toEqual(taken);
        expect(await valuesOf(tx, keep)).toEqual({
          [f.live.key]: both,
          [f.liveK.key]: "k",
          [f.liveM.key]: "m",
          [f.old.key]: "k", // not shown before the merge, so the kept record's value is never replaced
          [f.oldK.key]: "k",
          [f.oldM.key]: "m",
        });
        // The merged record is archived with its own values.
        expect(await valuesOf(tx, gone)).toEqual(goneValues);
      });
    });

    it("another center's or another branch's student is still refused, and no value moves", async () => {
      await rolledBack(async (tx) => {
        const f = await field(tx, { label: "T" });
        const keep = await make(tx, "CF-K", { [f.key]: "k" });
        const gone = await make(tx, "CF-M", { [f.key]: "m" });
        const far = await make(tx, "CF-F", { [f.key]: "f" }, B2);
        const other = B.users.find((u) => u.role === "owner")!;
        await as(tx, { tenantId: B.id, userId: other.id, role: "owner", branchIds: B.branches.map((b) => b.id) });
        expect(await outcome(tx, merge(keep, gone, { custom_fields: "merged" }))).toBe("record_merge_forbidden");
        await as(tx, ctx("branch_manager"));
        expect(await outcome(tx, merge(keep, far, { custom_fields: "merged" }))).toBe("record_merge_forbidden");
        await as(tx, OWNER);
        expect([await valuesOf(tx, keep), await valuesOf(tx, gone), await valuesOf(tx, far)]).toEqual([{ [f.key]: "k" }, { [f.key]: "m" }, { [f.key]: "f" }]);
      });
    });
  });
});

describe("values for teachers and HR", () => {
  type Row = { student_id: string; field_id: string; value: unknown };
  const session = (tx: Tx, id: string) => rows<Row>(tx, sql`select student_id::text, field_id::text, value from app_session_student_custom_fields(${id}::uuid)`);
  const klass = (tx: Tx, id: string) => rows<Row>(tx, sql`select student_id::text, field_id::text, value from app_class_student_custom_fields(${id}::uuid, null)`);

  it("each sees only the fields marked visible to them, for students they already see", async () => {
    await rolledBack(async (tx) => {
      const secret = await field(tx, { label: "Riêng" });
      const teach = await field(tx, { label: "Giáo viên", teachers: true });
      const hr = await field(tx, { label: "Nhân sự", hr: true });
      for (const s of new Set([S1, S2, S3])) await tx.execute(setValues(s, { [secret.key]: "s", [teach.key]: "t", [hr.key]: "h" }));

      const fieldsOf = (r: Row[]) => [...new Set(r.map((x) => x.field_id))];
      await as(tx, ctx("teacher"));
      expect(await rows(tx, sql`select custom_fields from student`)).toEqual([]);
      const own = await session(tx, ownSession.id);
      expect(own).toContainEqual({ student_id: S1, field_id: teach.id, value: "t" });
      expect(fieldsOf(own)).toEqual([teach.id]);
      expect(fieldsOf(await session(tx, covered.id))).toEqual([teach.id]);
      expect(fieldsOf(await klass(tx, C1.id))).toEqual([teach.id]);
      expect(await session(tx, notCovered.id)).toEqual([]);
      expect(await session(tx, branch2Session.id)).toEqual([]);
      expect(await klass(tx, C3.id)).toEqual([]);

      await as(tx, ctx("hr", [B1]));
      expect(await rows(tx, sql`select custom_fields from student`)).toEqual([]);
      expect(fieldsOf(await session(tx, ownSession.id))).toEqual([hr.id]);
      expect(await session(tx, branch2Session.id)).toEqual([]);
      expect(await klass(tx, C1.id)).toEqual([]);

      await as(tx, ctx("branch_manager"));
      expect(fieldsOf(await klass(tx, C1.id)).sort()).toEqual([secret.id, teach.id, hr.id].sort());
      expect(await klass(tx, C3.id)).toEqual([]);

      await as(tx, { actorType: "system", tenantId: A.id, userId: null, role: null, branchIds: [B1, B2] });
      expect(await session(tx, ownSession.id)).toEqual([]);
      const owner = B.users.find((u) => u.role === "owner")!;
      await as(tx, { tenantId: B.id, userId: owner.id, role: "owner", branchIds: B.branches.map((b) => b.id) });
      expect(await session(tx, ownSession.id)).toEqual([]);
      expect(await klass(tx, C1.id)).toEqual([]);
    });
  });
});

describe("rollback of 0178", () => {
  it("refuses while a field or a student_field entry exists; else runs and re-applies", async () => {
    const pg = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const attempt = (before: string) =>
      pg
        .begin(async (tx) => {
          if (before) await tx.unsafe(before);
          await tx.unsafe(ROLLBACK_0178);
          await tx.unsafe(REAPPLY_0178);
          throw new Rollback();
        })
        .catch((e: Error) => (e instanceof Rollback ? "ran" : e.message));
    const lift = (t: string, q: string) => `alter table ${t} no force row level security; ${q}; alter table ${t} force row level security;`;
    try {
      expect(await attempt("")).toBe("ran");
      expect(await attempt(lift("custom_field_definition", `insert into custom_field_definition (tenant_id, label, field_type) values ('${A.id}', 'x', 'text')`))).toMatch(/custom student fields exist/);
      expect(await attempt(lift("audit_log", `insert into audit_log (tenant_id, actor_type, action, entity_type) values ('${A.id}', 'system', 'student_field.created', 'custom_field_definition')`))).toMatch(/student_field entries/);
    } finally {
      await pg.end();
    }
  });

  it("chain: 0177 (journalled after 0178) runs first, then 0178, then 0176; re-applied in reverse", () => {
    expect(ROLLBACK_0178).toBe(`${ROLLBACK_0177}\n${DOWN_0178}`);
    expect(REAPPLY_0178).toBe(`${UP_0178}\n${REAPPLY_0177}`);
    expect(ROLLBACK_0176).toBe(`${ROLLBACK_0178}\n${DOWN_0176}`);
    expect(REAPPLY_0176).toBe(`${UP_0176}\n${REAPPLY_0178}`);
  });

  it("0179 (#645) down puts back 0153's app_merge_students and its grants; up restores the combining one; 0177's chain goes through it", async () => {
    const owner = postgres(process.env.DATABASE_OWNER_URL!, { max: 1, onnotice: () => {} });
    const seen: Record<string, unknown>[] = [];
    class Done extends Error {}
    try {
      await owner.begin(async (tx) => {
        const state = async () =>
          seen.push({
            ...(await tx.unsafe(`select md5(prosrc) as body, prosrc like '%m.custom_fields || s.custom_fields%' as combines, prosecdef as definer,
                                        proconfig::text as config, proacl::text as acl
                                   from pg_proc where oid = 'public.app_merge_students(uuid, uuid, integer, integer, jsonb)'::regprocedure`))[0],
          });
        await state();
        for (const step of [ROLLBACK_0179, REAPPLY_0179, ROLLBACK_0177, REAPPLY_0177]) {
          await tx.unsafe(step);
          await state();
        }
        throw new Done();
      });
    } catch (err) {
      if (!(err instanceof Done)) throw err;
    } finally {
      await owner.end({ timeout: 5 });
    }
    const [now, down, up, chainDown, chainUp] = seen;
    expect(now).toMatchObject({ combines: true, definer: true });
    expect(down).toEqual({ ...now, combines: false, body: down.body });
    const src0153 = readFileSync(path.resolve(import.meta.dirname, "../../drizzle/0153_record_merge.sql"), "utf8");
    const from = src0153.indexOf("AS $$", src0153.indexOf("CREATE FUNCTION app_merge_students(")) + "AS $$".length;
    expect(down.body).toBe(createHash("md5").update(src0153.slice(from, src0153.indexOf("$$;", from))).digest("hex"));
    expect([up, chainUp]).toEqual([now, now]);
    expect(chainDown).toEqual(down);
    expect(ROLLBACK_0177).toBe(`${ROLLBACK_0179}\n${DOWN_0177}`);
    expect(REAPPLY_0177).toBe(`${UP_0177}\n${REAPPLY_0179}`);
  });
});

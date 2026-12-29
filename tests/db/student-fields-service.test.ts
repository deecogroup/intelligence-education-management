// The center's own student fields, the service layer (issue #172, ADR 0025; src/features/student-fields and the
// student form, record merge and import that use it) against the seeded database as the APP role. Every case rolls back.
// Tenant A: the branch manager works at branch 1, sales at branch 2, accountant, HR and teacher at both.
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { previewStudentMerge } from "@/features/record-merge/service";
import {
  archiveStudentField,
  classStudentFieldValues,
  createStudentField,
  listStudentFields,
  reorderStudentFields,
  restoreStudentField,
  sessionStudentFieldValues,
  studentFieldValues,
  studentFormFields,
  updateStudentField,
} from "@/features/student-fields/service";
import { createStudent, updateStudent } from "@/features/students/service";
import { ForbiddenError, type PermissionContext } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const sc = A.records.schedule;
const cls = (code: string) => sc.classes.find((c) => c.code === code)!;
const [C1, C2] = [cls("TN1-A"), cls("GT-B1")];
const sessionsOf = (c: { id: string }) => sc.sessions.filter((s) => s.classId === c.id);
const studentOf = (c: { id: string }) => sc.classEnrolments.find((ce) => ce.classId === c.id && ce.leftOn === null)!.studentId;
const S1 = studentOf(C1);
const ownSession = sessionsOf(C1).find((s) => s.status === "scheduled")!;

function ctx(role: StaffRole, t = A): RequestContext & PermissionContext {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
}
const OWNER = ctx("owner");

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(() => app?.close());

class Rollback extends Error {}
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
const as = (tx: Tx, role: StaffRole) => setRequestContext(tx, ctx(role));
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];

const ownerDeps = (tx: Tx) => ({ tx });
async function add(tx: Tx, input: Record<string, unknown>) {
  const r = await createStudentField(ownerDeps(tx), OWNER, { required: false, visibleToTeachers: false, visibleToHr: false, ...input });
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.data.id;
}
const defOf = async (tx: Tx, id: string) => (await listStudentFields(ownerDeps(tx), OWNER)).find((f) => f.id === id)!;
const keyOf = async (tx: Tx, id: string) => (await rows<{ key: string }>(tx, sql`select key from custom_field_definition where id = ${id}`))[0].key;
const customOf = async (tx: Tx, studentId: string) => (await rows<{ v: Record<string, unknown> }>(tx, sql`select custom_fields as v from student where id = ${studentId}`))[0].v;
const auditsOf = (tx: Tx, like: string) =>
  rows<{ action: string; entity_id: string; data: Record<string, unknown> }>(tx, sql`select action, entity_id::text, data from audit_log where action like ${like} order by id`);
const refused = async (p: Promise<unknown>) => expect(await p.then(() => null, (e: unknown) => e)).toBeInstanceOf(ForbiddenError);

const studentForm = (over: Record<string, unknown> = {}) => ({
  fullName: "Học Viên Trường Tùy Chỉnh (Mẫu)",
  dateOfBirth: "2016-05-04",
  school: "",
  grade: "",
  level: "",
  learningGoal: "",
  leadSource: "",
  messageRecipient: "parent",
  phone: "",
  branchId: B1,
  guardian: { fullName: "Phụ Huynh Thử (Mẫu)", phone: "0100 999 077", relationship: "mother" },
  ...over,
});

describe("field management: owner only", () => {
  it("the settings list says how many students hold a value and when a field was removed; the value stays after the removal", async () => {
    await rolledBack(async (tx) => {
      const note = await add(tx, { label: "Ghi chú riêng", type: "text" });
      const form = await studentFormFields(tx);
      const created = await createStudent(
        { tx },
        ctx("owner"),
        studentForm({ fullName: "Học Viên Đếm Giá Trị (Mẫu)", guardian: { fullName: "Phụ Huynh Đếm (Mẫu)", phone: "0100 999 078", relationship: "mother" }, customFields: { [form.find((f) => f.label === "Ghi chú riêng")!.id]: "xin chào" } }),
      );
      expect(created).toMatchObject({ ok: true });
      // A duplicate with a value counts until it is merged into another record.
      const twin = await createStudent(
        { tx },
        ctx("owner"),
        studentForm({ fullName: "Học Viên Đếm Trùng (Mẫu)", guardian: { fullName: "Phụ Huynh Đếm Hai (Mẫu)", phone: "0100 999 079", relationship: "mother" }, customFields: { [form.find((f) => f.label === "Ghi chú riêng")!.id]: "trùng" } }),
      );
      if (!created.ok || !twin.ok) throw new Error("not created");
      expect((await defOf(tx, note)).valueCount).toBe(2);
      await tx.execute(sql`select * from app_merge_students(${created.data.id}::uuid, ${twin.data.id}::uuid, 1, 1, '{}'::jsonb)`);
      let def = await defOf(tx, note);
      expect(def).toMatchObject({ valueCount: 1, archivedAt: null, status: "active" });
      expect(await archiveStudentField(ownerDeps(tx), OWNER, { id: note, version: def.version })).toMatchObject({ ok: true });
      def = await defOf(tx, note);
      expect(def.status).toBe("archived");
      expect(def.valueCount).toBe(1);
      expect(typeof def.archivedAt).toBe("string");
    });
  });

  it("the owner adds, changes, orders, removes and restores; the audit holds types and counts, never a label", async () => {
    await rolledBack(async (tx) => {
      const shift = await add(tx, { label: "  Ca   học ", type: "list", options: ["Sáng", "Chiều"], visibleToTeachers: true });
      const note = await add(tx, { label: "Ghi chú riêng", type: "text" });
      let list = await listStudentFields(ownerDeps(tx), OWNER);
      expect(list.map((f) => [f.label, f.sortOrder, f.status])).toEqual([["Ca học", 0, "active"], ["Ghi chú riêng", 1, "active"]]);
      expect(list[0].options.map((o) => [o.label, o.archived])).toEqual([["Sáng", false], ["Chiều", false]]);

      const def = list[0];
      // Reword "Sáng", keep nothing else: "Chiều" is archived, "Tối" is new.
      const upd = await updateStudentField(ownerDeps(tx), OWNER, {
        id: shift,
        version: def.version,
        label: "Ca học",
        options: [{ id: def.options[0].id, label: "Buổi sáng" }, { label: "Tối" }],
        required: true,
        visibleToTeachers: false,
        visibleToHr: true,
      });
      expect(upd).toMatchObject({ ok: true });
      list = await listStudentFields(ownerDeps(tx), OWNER);
      expect(list[0]).toMatchObject({ required: true, visibleToTeachers: false, visibleToHr: true, version: def.version + 1 });
      expect(list[0].options.map((o) => [o.label, o.archived])).toEqual([["Buổi sáng", false], ["Tối", false], ["Chiều", true]]);

      expect(await reorderStudentFields(ownerDeps(tx), OWNER, { ids: [note, shift] })).toMatchObject({ ok: true });
      expect((await listStudentFields(ownerDeps(tx), OWNER)).map((f) => f.id)).toEqual([note, shift]);

      const n = await defOf(tx, note);
      expect(await archiveStudentField(ownerDeps(tx), OWNER, { id: note, version: n.version })).toMatchObject({ ok: true });
      list = await listStudentFields(ownerDeps(tx), OWNER);
      expect(list.map((f) => [f.id === note ? "note" : "shift", f.status])).toEqual([["shift", "active"], ["note", "archived"]]);
      const archived = await defOf(tx, note);
      expect(await restoreStudentField(ownerDeps(tx), OWNER, { id: note, version: archived.version })).toMatchObject({ ok: true });
      expect((await defOf(tx, note)).status).toBe("active");

      const log = await auditsOf(tx, "student_field.%");
      expect(log.map((a) => a.action)).toEqual([
        "student_field.created",
        "student_field.created",
        "student_field.updated",
        "student_field.updated",
        "student_field.updated",
        "student_field.archived",
        "student_field.restored",
      ]);
      expect(log[0].data).toMatchObject({ fieldType: "list", required: false, visibleTo: ["teacher"], optionCount: 2 });
      expect(log[2].data).toMatchObject({ fields: ["options", "required", "visibleToTeachers", "visibleToHr"], visibleTo: ["hr"] });
      expect(JSON.stringify(log)).not.toMatch(/Ca học|Sáng|Chiều|Ghi chú riêng|Buổi sáng/);
    });
  });

  it("every other role is refused before anything is read", async () => {
    await rolledBack(async (tx) => {
      const id = await add(tx, { label: "Một trường", type: "text" });
      const v = (await defOf(tx, id)).version;
      for (const role of ["branch_manager", "accountant", "sales", "hr", "teacher"] as const) {
        await as(tx, role);
        const c = ctx(role);
        const d = ownerDeps(tx);
        await refused(listStudentFields(d, c));
        await refused(createStudentField(d, c, { label: "X", type: "text", required: false, visibleToTeachers: false, visibleToHr: false }));
        await refused(updateStudentField(d, c, { id, version: v, label: "Y", required: false, visibleToTeachers: false, visibleToHr: false }));
        await refused(reorderStudentFields(d, c, { ids: [id] }));
        await refused(archiveStudentField(d, c, { id, version: v }));
        await refused(restoreStudentField(d, c, { id, version: v }));
      }
      await as(tx, "owner");
      expect((await defOf(tx, id)).label).toBe("Một trường");
    });
  });

  it("refuses a list without options, equal options, a long label and a stale version", async () => {
    await rolledBack(async (tx) => {
      const base = { required: false, visibleToTeachers: false, visibleToHr: false };
      expect(await createStudentField(ownerDeps(tx), OWNER, { ...base, label: "Danh sách", type: "list" })).toMatchObject({
        ok: false,
        error: { code: "validation.invalid", fields: { options: "student_fields.options_required" } },
      });
      expect(await createStudentField(ownerDeps(tx), OWNER, { ...base, label: "Danh sách", type: "list", options: ["A", "a"] })).toMatchObject({
        ok: false,
        error: { fields: { options: "student_fields.option_duplicate" } },
      });
      expect(await createStudentField(ownerDeps(tx), OWNER, { ...base, label: "Văn bản", type: "text", options: ["A"] })).toMatchObject({ ok: false });
      const id = await add(tx, { label: "Một", type: "text" });
      const v = (await defOf(tx, id)).version;
      const upd = (version: number) => updateStudentField(ownerDeps(tx), OWNER, { id, version, label: "Hai", ...base });
      expect(await upd(v)).toMatchObject({ ok: true });
      expect(await upd(v)).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
      expect(await createStudentField(ownerDeps(tx), OWNER, { ...base, label: "x".repeat(61), type: "text" })).toMatchObject({ ok: false, error: { fields: { label: "validation.too_long" } } });
    });
  });

  it("the 21st field in use is refused with student_fields.limit_reached", async () => {
    const out = await rolledBack(async (tx) => {
      for (let i = 1; i <= 20; i++) await add(tx, { label: `Trường ${i}`, type: "text" });
      return createStudentField(ownerDeps(tx), OWNER, { label: "Trường 21", type: "text", required: false, visibleToTeachers: false, visibleToHr: false });
    });
    expect(out).toMatchObject({ ok: false, error: { code: "student_fields.limit_reached" } });
  });

  it("a duplicate label is student_fields.label_taken", async () => {
    const out = await rolledBack(async (tx) => {
      await add(tx, { label: "Trường học", type: "text" });
      return createStudentField(ownerDeps(tx), OWNER, { label: "TRƯỜNG HỌC", type: "text", required: false, visibleToTeachers: false, visibleToHr: false });
    });
    expect(out).toMatchObject({ ok: false, error: { code: "student_fields.label_taken" } });
  });

  it("another center's fields are not found", async () => {
    await rolledBack(async (tx) => {
      const id = await add(tx, { label: "Của trung tâm A", type: "text" });
      await setRequestContext(tx, ctx("owner", B));
      const other = ctx("owner", B);
      expect(await listStudentFields(ownerDeps(tx), other)).toEqual([]);
      expect(await archiveStudentField(ownerDeps(tx), other, { id, version: 1 })).toMatchObject({ ok: false, error: { code: "not_found" } });
    });
  });
});

describe("student values: saved as a patch, read without removed fields", () => {
  it("updateStudent changes only the keys sent: a removed field's value survives, a stale form is conflict.stale", async () => {
    await rolledBack(async (tx) => {
      const grade = await add(tx, { label: "Khối", type: "text" });
      const old = await add(tx, { label: "Cũ", type: "text" });
      const shift = await add(tx, { label: "Ca học", type: "list", options: ["Sáng", "Chiều"] });
      const [kGrade, kOld, kShift] = [await keyOf(tx, grade), await keyOf(tx, old), await keyOf(tx, shift)];
      const options = (await defOf(tx, shift)).options;
      const [stu] = await rows<{ id: string; version: number; branch_id: string }>(tx, sql`select id::text, version, branch_id::text from student where branch_id = ${B1} limit 1`);
      const base = { id: stu.id, version: stu.version, status: "lead" };
      const full = await rows<Record<string, unknown>>(tx, sql`select full_name, date_of_birth::text, school, grade, level, learning_goal, lead_source, phone, message_recipient, status from student where id = ${stu.id}`);
      const f = full[0];
      const same = {
        fullName: f.full_name,
        dateOfBirth: f.date_of_birth ?? "",
        school: f.school ?? "",
        grade: f.grade ?? "",
        level: f.level ?? "",
        learningGoal: f.learning_goal ?? "",
        leadSource: f.lead_source ?? "",
        phone: f.phone ?? "",
        messageRecipient: f.message_recipient,
      };
      Object.assign(base, same, { status: f.status });
      const first = await updateStudent({ tx }, OWNER, { ...base, customFields: { [grade]: "Lớp 4", [old]: "để lại", [shift]: options[0].id } });
      expect(first).toMatchObject({ ok: true });
      expect(await customOf(tx, stu.id)).toEqual({ [kGrade]: "Lớp 4", [kOld]: "để lại", [kShift]: options[0].id });

      // Remove "Cũ", then save the student with a new grade only: the old value is not lost.
      await archiveStudentField(ownerDeps(tx), OWNER, { id: old, version: (await defOf(tx, old)).version });
      const v2 = (await rows<{ version: number }>(tx, sql`select version from student where id = ${stu.id}`))[0].version;
      const second = await updateStudent({ tx }, OWNER, { ...base, version: v2, customFields: { [grade]: "Lớp 5" } });
      expect(second).toMatchObject({ ok: true });
      expect(await customOf(tx, stu.id)).toEqual({ [kGrade]: "Lớp 5", [kOld]: "để lại", [kShift]: options[0].id });

      // Emptying an optional field removes its key; an archived option already on the student can be re-sent.
      await updateStudentField(ownerDeps(tx), OWNER, { id: shift, version: (await defOf(tx, shift)).version, label: "Ca học", options: [{ id: options[1].id, label: "Chiều" }], required: false, visibleToTeachers: false, visibleToHr: false });
      const v3 = (await rows<{ version: number }>(tx, sql`select version from student where id = ${stu.id}`))[0].version;
      const third = await updateStudent({ tx }, OWNER, { ...base, version: v3, customFields: { [grade]: "", [shift]: options[0].id } });
      expect(third).toMatchObject({ ok: true });
      expect(await customOf(tx, stu.id)).toEqual({ [kOld]: "để lại", [kShift]: options[0].id });

      // The audit names the changed fields by id, never a label or a value.
      const log = (await auditsOf(tx, "student.updated")).filter((a) => a.entity_id === stu.id);
      expect(log).toHaveLength(3);
      expect(log[1].data).toMatchObject({ fields: ["customFields"], customFieldIds: [grade] });
      expect(JSON.stringify(log)).not.toMatch(/Lớp 4|Lớp 5|để lại/);

      // Nothing changed: no write, no audit entry, the version stays.
      const v4 = (await rows<{ version: number }>(tx, sql`select version from student where id = ${stu.id}`))[0].version;
      expect(await updateStudent({ tx }, OWNER, { ...base, version: v4, customFields: { [grade]: "" } })).toMatchObject({ ok: true });
      expect((await rows<{ version: number }>(tx, sql`select version from student where id = ${stu.id}`))[0].version).toBe(v4);

      // A form that still carries a field removed meanwhile is stale.
      expect(await updateStudent({ tx }, OWNER, { ...base, version: v4, customFields: { [old]: "x" } })).toMatchObject({ ok: false, error: { code: "conflict.stale" } });
    });
  });

  it("createStudent checks required fields and types, and saves the values", async () => {
    await rolledBack(async (tx) => {
      const need = await add(tx, { label: "Bắt buộc", type: "text", required: true });
      const born = await add(tx, { label: "Ngày", type: "date" });
      const age = await add(tx, { label: "Số", type: "number" });
      const missing = await createStudent({ tx }, OWNER, studentForm({ customFields: {} }));
      expect(missing).toMatchObject({ ok: false, error: { code: "validation.invalid", fields: { [`customFields.${need}`]: "validation.required" } } });
      const bad = await createStudent({ tx }, OWNER, studentForm({ customFields: { [need]: "ok", [born]: "2020-02-30", [age]: "1.000.000" } }));
      expect(bad).toMatchObject({
        ok: false,
        error: { fields: { [`customFields.${born}`]: "students.invalid_date", [`customFields.${age}`]: "student_fields.invalid_number" } },
      });
      const good = await createStudent({ tx }, OWNER, studentForm({ customFields: { [need]: "  Có  ", [born]: "2020-02-29", [age]: "12,5" } }));
      if (!good.ok) throw new Error(JSON.stringify(good));
      expect(await customOf(tx, good.data.id)).toEqual({ [await keyOf(tx, need)]: "Có", [await keyOf(tx, born)]: "2020-02-29", [await keyOf(tx, age)]: 12.5 });
      // Without `customFields` (feature off) nothing about the fields is checked.
      expect(await createStudent({ tx }, OWNER, studentForm({ guardian: { fullName: "Phụ Huynh Khác (Mẫu)", phone: "0100 999 078", relationship: "father" } }))).toMatchObject({ ok: true });
    });
  });

  it("studentFieldValues drops removed fields; the raw column keeps them", async () => {
    await rolledBack(async (tx) => {
      const a = await add(tx, { label: "Còn dùng", type: "text" });
      const b = await add(tx, { label: "Bị gỡ", type: "text" });
      const l = await add(tx, { label: "Chọn", type: "list", options: ["Một", "Hai"] });
      const opts = (await defOf(tx, l)).options;
      await tx.execute(sql`update student set custom_fields = ${JSON.stringify({ [await keyOf(tx, a)]: "giá trị a", [await keyOf(tx, b)]: "giá trị b", [await keyOf(tx, l)]: opts[1].id })}::jsonb where id = ${S1}`);
      await archiveStudentField(ownerDeps(tx), OWNER, { id: b, version: (await defOf(tx, b)).version });
      await updateStudentField(ownerDeps(tx), OWNER, { id: l, version: (await defOf(tx, l)).version, label: "Chọn", options: [{ id: opts[0].id, label: "Một" }], required: false, visibleToTeachers: false, visibleToHr: false });
      const values = await studentFieldValues(tx, S1);
      expect(values.map((v) => [v.label, v.value])).toEqual([["Còn dùng", "giá trị a"], ["Chọn", "Hai"]]);
      expect(Object.keys(await customOf(tx, S1))).toHaveLength(3);
      expect((await studentFormFields(tx)).map((f) => f.label)).toEqual(["Còn dùng", "Chọn"]);
    });
  });
});

describe("teachers and HR see only the fields marked visible to them", () => {
  it("by session and class, per role; removed fields hidden, their values kept", async () => {
    await rolledBack(async (tx) => {
      const open = await add(tx, { label: "Cho giáo viên", type: "text", visibleToTeachers: true });
      const hrOnly = await add(tx, { label: "Cho nhân sự", type: "text", visibleToHr: true });
      const office = await add(tx, { label: "Chỉ văn phòng", type: "text" });
      const gone = await add(tx, { label: "Đã gỡ", type: "text", visibleToTeachers: true, visibleToHr: true });
      const keys = { [await keyOf(tx, open)]: "a", [await keyOf(tx, hrOnly)]: "b", [await keyOf(tx, office)]: "c", [await keyOf(tx, gone)]: "d" };
      await tx.execute(sql`update student set custom_fields = ${JSON.stringify(keys)}::jsonb where id = ${S1}`);
      await archiveStudentField(ownerDeps(tx), OWNER, { id: gone, version: (await defOf(tx, gone)).version });

      const seen = async (role: StaffRole, what: "session" | "class") => {
        await as(tx, role);
        const m = what === "session" ? await sessionStudentFieldValues(tx, ownSession.id) : await classStudentFieldValues(tx, C1.id, ownSession.startsAt.slice(0, 10));
        return (m.get(S1) ?? []).map((v) => [v.label, v.value]);
      };
      expect(await seen("teacher", "session")).toEqual([["Cho giáo viên", "a"]]);
      expect(await seen("teacher", "class")).toEqual([["Cho giáo viên", "a"]]);
      expect(await seen("hr", "session")).toEqual([["Cho nhân sự", "b"]]);
      expect(await seen("hr", "class")).toEqual([]);
      expect(await seen("owner", "session")).toEqual([["Cho giáo viên", "a"], ["Cho nhân sự", "b"], ["Chỉ văn phòng", "c"]]);
      // Labels of fields they may not see never reach them.
      await as(tx, "teacher");
      expect((await rows<{ label: string }>(tx, sql`select label from custom_field_definition`)).map((r) => r.label)).toEqual(["Cho giáo viên"]);
      await as(tx, "owner");
      expect(Object.keys(await customOf(tx, S1))).toHaveLength(4);
    });
  });

  it("a teacher gets nothing for a class or session that is not theirs", async () => {
    await rolledBack(async (tx) => {
      const open = await add(tx, { label: "Cho giáo viên", type: "text", visibleToTeachers: true });
      const other = studentOf(C2);
      await tx.execute(sql`update student set custom_fields = ${JSON.stringify({ [await keyOf(tx, open)]: "x" })}::jsonb where id = ${other}`);
      await as(tx, "teacher");
      const otherSession = sessionsOf(C2).find((s) => s.substituteTeacherId === null && s.status === "scheduled")!;
      expect((await sessionStudentFieldValues(tx, otherSession.id)).size).toBe(0);
      expect((await classStudentFieldValues(tx, C2.id, otherSession.startsAt.slice(0, 10))).size).toBe(0);
    });
  });
});

describe("record merge preview", () => {
  it("shows labels and values of fields in use, never raw keys or removed fields", async () => {
    await rolledBack(async (tx) => {
      const live = await add(tx, { label: "Ca học", type: "text" });
      const gone = await add(tx, { label: "Đã gỡ", type: "text" });
      const [k1, k2] = [await keyOf(tx, live), await keyOf(tx, gone)];
      const [kept, merged] = await rows<{ id: string }>(tx, sql`select id::text from student where branch_id = ${B1} and status <> 'merged' order by id limit 2`);
      await tx.execute(sql`update student set custom_fields = ${JSON.stringify({ [k1]: "Sáng", [k2]: "bí mật" })}::jsonb where id = ${kept.id}`);
      await archiveStudentField(ownerDeps(tx), OWNER, { id: gone, version: (await defOf(tx, gone)).version });
      const r = await previewStudentMerge({ tx }, OWNER, { keptId: kept.id, mergedId: merged.id });
      if (!r.ok) throw new Error(JSON.stringify(r));
      const row = r.data.fields.find((f) => f.field === "custom_fields")!;
      expect(row).toMatchObject({ kept: "Ca học: Sáng", merged: null, same: false });
      expect(JSON.stringify(r.data)).not.toMatch(/f_[0-9a-f]{16}|bí mật/);
    });
  });
});

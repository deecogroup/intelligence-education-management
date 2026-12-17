// Merging duplicate records (issue #171): the service layer (src/features/record-merge) against the seeded
// database as the APP role: the side-by-side previews, mergeStudents / mergeGuardians with versions and per-field
// choices, the audit entries (both ids, field names only), the error mapping and who may merge (sales,
// accountants, HR and teachers get 403 before any lookup; branch managers only inside their branches).
// Every test runs in a transaction that is rolled back; records are generated and obviously fake.
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext, withTenant } from "@/db/tenant";
import { listMergesInto, mergeGuardians, mergeStudents, previewGuardianMerge, previewStudentMerge, searchGuardianCandidates, searchStudentCandidates } from "@/features/record-merge/service";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1, B2] = A.branches.map((b) => b.id);
type Tenant = (typeof SEED_TENANTS)[number];
const staff = (role: StaffRole, t: Tenant = A): RequestContext & { userId: string; role: StaffRole; branchIds: string[] } => {
  const u = t.users.find((x) => x.role === role)!;
  return { tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds };
};
// The seeded branch manager works at the first branch only.
const MANAGER_BRANCH = staff("branch_manager").branchIds[0];
const OTHER_BRANCH = [B1, B2].find((b) => !staff("branch_manager").branchIds.includes(b))!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback<T>(c: RequestContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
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
const rows = async <T,>(tx: Tx, q: ReturnType<typeof sql>) => (await tx.execute(q)) as unknown as T[];
const as = (tx: Tx, role: StaffRole) => setRequestContext(tx, staff(role));
const refused = async (p: Promise<unknown>) => {
  const e = await p.then(
    () => null,
    (x: unknown) => x,
  );
  expect(e).toBeInstanceOf(ForbiddenError);
  return e as ForbiddenError;
};

const fakePhone = () => `0100${String(randomInt(0, 1_000_000)).padStart(6, "0")}`;
async function newStudent(tx: Tx, branchId: string, o: { name?: string; school?: string | null } = {}) {
  const id = randomUUID();
  await tx.execute(sql`insert into student (id, tenant_id, branch_id, student_code, status, full_name, school, date_of_birth)
    values (${id}, ${A.id}, ${branchId}, ${"RS-" + id.slice(0, 8)}, 'enrolled', ${o.name ?? "Học viên gộp (FAKE)"}, ${o.school ?? null}, '2016-05-01')`);
  return id;
}
async function newGuardian(tx: Tx, studentId: string, name = "Phụ huynh gộp (FAKE)", primary = true) {
  const phone = fakePhone();
  const [g] = await rows<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, ${name}, ${phone}) returning id`);
  await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary) values (${A.id}, ${studentId}, ${g.id}, 'mother', ${primary})`);
  return { id: g.id, phone };
}
const versionOf = async (tx: Tx, table: "student" | "guardian", id: string) => (await rows<{ v: number }>(tx, sql`select version::int as v from ${sql.raw(table)} where id = ${id}`))[0].v;
const audits = (tx: Tx, action: string, entityId: string) => rows<{ data: Record<string, unknown>; branch_id: string | null }>(tx, sql`select data, branch_id::text from audit_log where action = ${action} and entity_id = ${entityId}`);
const unwrap = <T,>(r: { ok: true; data: T } | { ok: false; error: { code: string } }): T => {
  if (!r.ok) throw new Error(r.error.code);
  return r.data;
};

describe("previewStudentMerge (AC1)", () => {
  it("lists every field with both values, the counts of what moves and no blocking conflict; audits one view per record", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const k = await newStudent(tx, B1, { school: "Trường mẫu A" });
      const m = await newStudent(tx, B1, { school: "Trường mẫu B" });
      await as(tx, "branch_manager");
      const r = await previewStudentMerge({ tx }, staff("branch_manager"), { keptId: k, mergedId: m });
      return { k, m, data: unwrap(r), viewed: await audits(tx, "student.viewed", k) };
    });
    const school = out.data.fields.find((f) => f.field === "school")!;
    expect(school).toEqual({ field: "school", kept: "Trường mẫu A", merged: "Trường mẫu B", same: false });
    expect(out.data.fields.find((f) => f.field === "full_name")!.same).toBe(true);
    expect(out.data.fields.map((f) => f.field)).toHaveLength(12);
    expect(out.data.kept).toMatchObject({ id: out.k, status: "enrolled", branchId: B1 });
    expect(out.data.merged.id).toBe(out.m);
    expect(out.data.counts.merged).toEqual({ enrolments: 0, classPlaces: 0, attendance: 0, messages: 0, parents: 0, consents: 0 });
    expect(out.data.conflicts.filter((c) => c.severity === "block")).toEqual([]);
    expect(out.data.canConfirm).toBe(true);
    expect(out.viewed).toHaveLength(1);
  });

  it("students of two branches: a blocking conflict, the button stays off", async () => {
    const r = await inRollback(staff("owner"), async (tx) => {
      const k = await newStudent(tx, B1);
      const m = await newStudent(tx, B2);
      return unwrap(await previewStudentMerge({ tx }, staff("owner"), { keptId: k, mergedId: m }));
    });
    expect(r.conflicts).toContainEqual({ code: "branch_mismatch", severity: "block", refId: expect.any(String) });
    expect(r.canConfirm).toBe(false);
  });

  it("the same record twice or a malformed id is validation.invalid", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const k = await newStudent(tx, B1);
      const same = await previewStudentMerge({ tx }, staff("owner"), { keptId: k, mergedId: k });
      expect(same).toEqual({ ok: false, error: { code: "validation.invalid" } });
      const bad = await previewStudentMerge({ tx }, staff("owner"), { keptId: "nope", mergedId: k });
      expect(bad).toEqual({ ok: false, error: { code: "validation.invalid" } });
    });
  });
});

describe("mergeStudents (AC2)", () => {
  it("merges with per-field choices and audits student.merged with both ids and the field names (no values)", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const k = await newStudent(tx, MANAGER_BRANCH, { school: "Trường mẫu A" });
      const m = await newStudent(tx, MANAGER_BRANCH, { school: "Trường mẫu B" });
      await as(tx, "branch_manager");
      const data = unwrap(
        await mergeStudents({ tx }, staff("branch_manager"), {
          keptId: k,
          mergedId: m,
          keptVersion: await versionOf(tx, "student", k),
          mergedVersion: await versionOf(tx, "student", m),
          choices: { school: "merged", full_name: "kept" },
        }),
      );
      const [row] = await rows<{ status: string; merged_into_id: string }>(tx, sql`select status, merged_into_id::text from student where id = ${m}`);
      const [kept] = await rows<{ school: string }>(tx, sql`select school from student where id = ${k}`);
      return { k, m, data, row, kept, entries: await audits(tx, "student.merged", k) };
    });
    expect(out.data.fieldsFromMerged).toEqual(["school"]);
    expect(out.data.keptId).toBe(out.k);
    expect(out.row).toEqual({ status: "merged", merged_into_id: out.k });
    expect(out.kept.school).toBe("Trường mẫu B");
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0].data).toEqual({ mergeId: out.data.mergeId, mergedStudentId: out.m, fieldsFromMerged: ["school"] });
    expect(out.entries[0].branch_id).toBe(MANAGER_BRANCH);
    expect(JSON.stringify(out.entries[0].data)).not.toContain("Trường");
  });

  it("a stale version is conflict.stale; students of two branches are record_merge.branch_mismatch; a merged one is already_merged", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const k = await newStudent(tx, B1);
      const m = await newStudent(tx, B1);
      const other = await newStudent(tx, B2);
      const input = async (a: string, b: string) => ({ keptId: a, mergedId: b, keptVersion: await versionOf(tx, "student", a), mergedVersion: await versionOf(tx, "student", b), choices: {} });
      const stale = await mergeStudents({ tx }, staff("owner"), { ...(await input(k, m)), keptVersion: 99 });
      expect(stale).toEqual({ ok: false, error: { code: "conflict.stale" } });
      const mismatch = await mergeStudents({ tx }, staff("owner"), await input(k, other));
      expect(mismatch).toEqual({ ok: false, error: { code: "record_merge.branch_mismatch" } });
      unwrap(await mergeStudents({ tx }, staff("owner"), await input(k, m)));
      const again = await mergeStudents({ tx }, staff("owner"), await input(k, m));
      expect(again).toEqual({ ok: false, error: { code: "record_merge.already_merged" } });
      // Nothing was audited for the refused ones: one entry, from the merge that worked.
      expect(await audits(tx, "student.merged", k)).toHaveLength(1);
    });
  });

  it("an unknown field in the choices is validation.invalid", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const k = await newStudent(tx, B1);
      const m = await newStudent(tx, B1);
      const r = await mergeStudents({ tx }, staff("owner"), { keptId: k, mergedId: m, keptVersion: 1, mergedVersion: 1, choices: { student_code: "merged" } });
      expect(r).toEqual({ ok: false, error: { code: "validation.invalid" } });
    });
  });
});

describe("parents (AC3)", () => {
  it("different phones: a `choose` conflict is shown before confirming; the merge needs the phone chosen", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      const s1 = await newStudent(tx, MANAGER_BRANCH);
      const s2 = await newStudent(tx, MANAGER_BRANCH);
      const k = await newGuardian(tx, s1);
      const m = await newGuardian(tx, s2);
      await as(tx, "branch_manager");
      const ctx = staff("branch_manager");
      const preview = unwrap(await previewGuardianMerge({ tx }, ctx, { keptId: k.id, mergedId: m.id }));
      const base = { keptId: k.id, mergedId: m.id, keptVersion: preview.kept.version, mergedVersion: preview.merged.version };
      const noPhone = await mergeGuardians({ tx }, ctx, { ...base, choices: {} });
      const done = unwrap(await mergeGuardians({ tx }, ctx, { ...base, choices: { phone: "merged" } }));
      const [kept] = await rows<{ phone: string }>(tx, sql`select phone from guardian where id = ${k.id}`);
      const [link] = await rows<{ n: number }>(tx, sql`select count(*)::int as n from student_guardian where guardian_id = ${k.id}`);
      return { k, m, s2, preview, noPhone, done, kept, link, entries: await audits(tx, "guardian.merged", k.id) };
    });
    expect(out.preview.conflicts).toContainEqual({ code: "phone", severity: "choose", refId: null });
    expect(out.preview.fields.find((f) => f.field === "phone")).toMatchObject({ kept: out.k.phone, merged: out.m.phone, same: false });
    expect(out.preview.children.merged).toEqual([{ studentId: out.s2, name: "Học viên gộp (FAKE)" }]);
    expect(out.noPhone).toEqual({ ok: false, error: { code: "validation.invalid", fields: { phone: "record_merge.phone_required" } } });
    expect(out.done.fieldsFromMerged).toEqual(["phone"]);
    expect(out.kept.phone).toBe(out.m.phone);
    expect(out.link.n).toBe(2);
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0].data).toEqual({ mergeId: out.done.mergeId, mergedGuardianId: out.m.id, fieldsFromMerged: ["phone"] });
    expect(out.entries[0].branch_id).toBeNull();
  });
});

describe("candidates and history", () => {
  it("students: same branch, by name, never the record itself or a merged one", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const name = `Trùng ${randomUUID().slice(0, 8)} (FAKE)`;
      const k = await newStudent(tx, B1, { name });
      const m = await newStudent(tx, B1, { name });
      const far = await newStudent(tx, B2, { name });
      const found = unwrap(await searchStudentCandidates({ tx }, staff("owner"), { id: k, q: name }));
      expect(found.map((c) => c.id)).toEqual([m]);
      expect(found.map((c) => c.id)).not.toContain(far);
      unwrap(await mergeStudents({ tx }, staff("owner"), { keptId: k, mergedId: m, keptVersion: 1, mergedVersion: 1, choices: {} }));
      expect(unwrap(await searchStudentCandidates({ tx }, staff("owner"), { id: k, q: name }))).toEqual([]);
    });
  });

  it("parents: the other parents of the same children, then the phone typed; the history lists the merge", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const s = await newStudent(tx, B1);
      const k = await newGuardian(tx, s);
      const sib = await newGuardian(tx, s, "Phụ huynh khác (FAKE)", false);
      const lone = await newGuardian(tx, await newStudent(tx, B1));
      const base = unwrap(await searchGuardianCandidates({ tx }, staff("owner"), { id: k.id, q: "" }));
      expect(base).toEqual([{ id: sib.id, fullName: "Phụ huynh khác (FAKE)", phone: sib.phone, sharedChild: true }]);
      const byPhone = unwrap(await searchGuardianCandidates({ tx }, staff("owner"), { id: k.id, q: lone.phone }));
      expect(byPhone.map((c) => c.id).sort()).toEqual([lone.id, sib.id].sort());
      const bad = await searchGuardianCandidates({ tx }, staff("owner"), { id: k.id, q: "abc" });
      expect(bad.ok).toBe(false);

      const s2 = await newStudent(tx, B1);
      const s3 = await newStudent(tx, B1);
      unwrap(await mergeStudents({ tx }, staff("owner"), { keptId: s2, mergedId: s3, keptVersion: 1, mergedVersion: 1, choices: {} }));
      const history = unwrap(await listMergesInto({ tx }, staff("owner"), { kind: "student", id: s2 }));
      expect(history).toHaveLength(1);
      expect(history[0]).toMatchObject({ mergedId: s3, mergedBy: { id: staff("owner").userId } });
      expect(history[0].mergedCode).toMatch(/^RS-/);
    });
  });
});

describe("who may merge (AC4)", () => {
  it("sales, accountants, HR and teachers get 403 before any record is looked up (an id that does not exist)", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const ids = { keptId: randomUUID(), mergedId: randomUUID() };
      const body = { ...ids, keptVersion: 1, mergedVersion: 1, choices: {} };
      for (const role of ["sales", "accountant", "hr", "teacher"] as const) {
        await as(tx, role);
        const ctx = staff(role);
        const deps = { tx };
        for (const call of [
          () => previewStudentMerge(deps, ctx, ids),
          () => previewGuardianMerge(deps, ctx, ids),
          () => mergeStudents(deps, ctx, body),
          () => mergeGuardians(deps, ctx, body),
          () => searchStudentCandidates(deps, ctx, { id: ids.keptId, q: "a" }),
          () => searchGuardianCandidates(deps, ctx, { id: ids.keptId, q: "" }),
          () => listMergesInto(deps, ctx, { kind: "student", id: ids.keptId }),
        ]) {
          const e = await refused(call());
          expect(e.permission, role).toMatch(/^record_merge\.(read|write)$/);
        }
      }
    });
  });

  it("a branch manager cannot preview or merge students of a branch they do not manage, nor search from one", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const k = await newStudent(tx, OTHER_BRANCH);
      const m = await newStudent(tx, OTHER_BRANCH);
      const mine = await newStudent(tx, MANAGER_BRANCH);
      await as(tx, "branch_manager");
      const ctx = staff("branch_manager");
      await refused(previewStudentMerge({ tx }, ctx, { keptId: k, mergedId: m }));
      await refused(mergeStudents({ tx }, ctx, { keptId: k, mergedId: m, keptVersion: 1, mergedVersion: 1, choices: {} }));
      await refused(previewStudentMerge({ tx }, ctx, { keptId: mine, mergedId: m }));
      await refused(searchStudentCandidates({ tx }, ctx, { id: k, q: "a" }));
      await as(tx, "owner");
      expect(await audits(tx, "student.merged", k)).toEqual([]);
    });
  });

  it("a branch manager sees a blocking other_branch_rows conflict and gets record_merge.other_branch_rows for a student with an enrolment and a message left at another branch; the owner merges it", async () => {
    const out = await inRollback(staff("owner"), async (tx) => {
      // A seeded student of the other branch with one active enrolment, sent a message there, then moved to
      // the manager's branch by a branch transfer: the old enrolment and the message stay at the other branch.
      const [e] = await rows<{ id: string; course_id: string; student_id: string }>(
        tx,
        sql`select e.id, e.course_id, e.student_id from enrolment e join student s on s.tenant_id = e.tenant_id and s.id = e.student_id
             where s.branch_id = ${OTHER_BRANCH} and s.status = 'enrolled' and e.branch_id = ${OTHER_BRANCH} and e.status = 'active'
               and exists (select 1 from course_branch cb where cb.tenant_id = e.tenant_id and cb.course_id = e.course_id and cb.branch_id = ${MANAGER_BRANCH})
               and not exists (select 1 from enrolment o where o.tenant_id = e.tenant_id and o.student_id = e.student_id and o.id <> e.id)
             order by e.id limit 1`,
      );
      expect(e, "a seeded student to transfer").toBeTruthy();
      const g = await newGuardian(tx, e.student_id, "Phụ huynh gộp (FAKE)", false);
      await setRequestContext(tx, { tenantId: A.id, actorType: "system", userId: null, role: null, branchIds: A.branches.map((b) => b.id) });
      await tx.execute(sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id)
                           values (${A.id}, ${OTHER_BRANCH}, 'consent_request', 'guardian', ${e.student_id}, ${g.id}, 'student', ${e.student_id})`);
      await as(tx, "owner");
      await tx.execute(sql`select * from app_transfer_enrolment(${e.id}::uuid, ${e.course_id}::uuid, ${MANAGER_BRANCH}::uuid, current_date, current_date,
                             null::integer, 1000000::bigint, null::uuid, 0::bigint, 0::bigint, 0::integer, 'Chuyển cơ sở (mẫu)', ${randomUUID()}::uuid)`);
      const k = await newStudent(tx, MANAGER_BRANCH);
      const m = e.student_id;
      await as(tx, "branch_manager");
      const ctx = staff("branch_manager");
      const preview = unwrap(await previewStudentMerge({ tx }, ctx, { keptId: k, mergedId: m }));
      const input = { keptId: k, mergedId: m, keptVersion: await versionOf(tx, "student", k), mergedVersion: await versionOf(tx, "student", m), choices: {} };
      const merge = await mergeStudents({ tx }, ctx, input);
      await as(tx, "owner");
      const stillThere = (await rows<{ n: number }>(tx, sql`select count(*)::int as n from enrolment where student_id = ${m}`))[0].n;
      const audited = await audits(tx, "student.merged", k);
      const ownerPreview = unwrap(await previewStudentMerge({ tx }, staff("owner"), { keptId: k, mergedId: m }));
      const byOwner = await mergeStudents({ tx }, staff("owner"), input);
      return { preview, merge, stillThere, audited, ownerPreview, byOwner };
    });
    expect(out.preview.conflicts).toContainEqual({ code: "other_branch_rows", severity: "block", refId: null });
    expect(out.preview.canConfirm).toBe(false);
    expect(out.merge).toEqual({ ok: false, error: { code: "record_merge.other_branch_rows" } });
    expect(out.stillThere).toBe(2);
    expect(out.audited).toEqual([]);
    expect(out.ownerPreview.canConfirm).toBe(true);
    expect(out.byOwner.ok && out.byOwner.data.moved.enrolment).toBe(2);
  });

  it("a branch manager cannot merge parents whose children are in another branch; another center's records look the same", async () => {
    await inRollback(staff("owner"), async (tx) => {
      const s1 = await newStudent(tx, OTHER_BRANCH);
      const s2 = await newStudent(tx, OTHER_BRANCH);
      const k = await newGuardian(tx, s1);
      const m = await newGuardian(tx, s2);
      await as(tx, "branch_manager");
      const ctx = staff("branch_manager");
      await refused(previewGuardianMerge({ tx }, ctx, { keptId: k.id, mergedId: m.id }));
      await refused(mergeGuardians({ tx }, ctx, { keptId: k.id, mergedId: m.id, keptVersion: 1, mergedVersion: 1, choices: { phone: "kept" } }));
    });
    // Another center's owner asking about ids it cannot see.
    const [, B] = SEED_TENANTS;
    await inRollback(staff("owner", B), async (tx) => {
      await refused(previewStudentMerge({ tx }, staff("owner", B), { keptId: randomUUID(), mergedId: randomUUID() }));
    });
  });
});

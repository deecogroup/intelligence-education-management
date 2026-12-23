// Student form, parents and consent (issue #33) against the seeded database, as the APP role.
// Every test runs in a transaction that is rolled back, so the seed stays as other suites expect.
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import { consentRecord, guardian, student, studentGuardian, type StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import {
  addGuardian,
  createStudent,
  listConsentHistory,
  lookupParentPhone,
  recordConsent,
  removeGuardian,
  updateGuardian,
  updateGuardianLink,
  updateStudent,
} from "@/features/students/service";
import { ForbiddenError } from "@/lib/permissions/map";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
type T = typeof A;
const [B1, B2] = A.branches.map((b) => b.id);
const userOf = (t: T, role: StaffRole) => t.users.find((u) => u.role === role)!;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

const ctx = (role: StaffRole, branchIds = [B1, B2], t: T = A): RequestContext & { userId: string; role: StaffRole; branchIds: string[] } => ({
  tenantId: t.id,
  userId: userOf(t, role).id,
  role,
  branchIds,
});

class Rollback extends Error {}

/** Runs `fn` in a transaction with the context, then rolls it back. */
async function inRollback<R>(c: RequestContext, fn: (tx: Tx) => Promise<R>): Promise<R> {
  let out: R | undefined;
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
  return out as R;
}

const audits = (tx: Tx) =>
  tx.execute(sql`select action, entity_type, entity_id, data from audit_log
    where occurred_at >= now() order by id`) as unknown as Promise<
    { action: string; entity_type: string; entity_id: string; data: Record<string, unknown> }[]
  >;

const NEW_PHONE = "0100999001";
/** A fixed "now" so consent dates in December 2026 are never in the future. */
const NOW = () => new Date("2026-12-07T03:00:00Z");
const form = (over: Record<string, unknown> = {}) => ({
  fullName: "Học Viên Thử Nghiệm (Mẫu)",
  dateOfBirth: "2016-05-04",
  school: "",
  grade: "Lớp 4",
  level: "",
  learningGoal: "",
  leadSource: "Facebook",
  messageRecipient: "parent",
  phone: "",
  branchId: B1,
  guardian: { fullName: "Phụ Huynh Thử (Mẫu)", phone: "0100 999 001", relationship: "mother" },
  ...over,
});

const seedStudentIn = (branchId: string) => A.records.students.find((s) => s.branchId === branchId && s.status === "enrolled")!;
const guardianOf = (studentId: string) =>
  A.records.guardians.find((g) => g.id === A.records.studentGuardians.find((l) => l.studentId === studentId)!.guardianId)!;

describe("createStudent", () => {
  it("adds a student with a generated code, a new primary parent and audit entries", async () => {
    const out = await inRollback(ctx("sales", [B2]), async (tx) => {
      const r = await createStudent({ tx }, ctx("sales", [B2]), form({ branchId: B2 }));
      expect(r.ok).toBe(true);
      const id = (r as { data: { id: string } }).data.id;
      const [s] = await tx.select().from(student).where(eq(student.id, id));
      const links = await tx.select().from(studentGuardian).where(eq(studentGuardian.studentId, id));
      const [g] = await tx.select().from(guardian).where(eq(guardian.id, links[0].guardianId));
      return { s, links, g, log: await audits(tx) };
    });
    expect(out.s.studentCode).toMatch(/^HV\d{6}$/);
    expect(out.s.leadSource).toBe("Facebook");
    expect(out.s.status).toBe("lead");
    expect(out.links).toHaveLength(1);
    expect(out.links[0].isPrimary).toBe(true);
    expect(out.g.phone).toBe(NEW_PHONE);
    expect(out.log.map((e) => e.action)).toEqual(["student.created", "student.guardian_linked"]);
    expect(out.log[0].data).toEqual({ familyReused: false, duplicateOverridden: false });
    // Never names, dates or phones in the audit data.
    expect(JSON.stringify(out.log.map((e) => e.data))).not.toMatch(/Thử|2016|0100999001/);
  });

  it("links an existing parent by phone (siblings) and warns about a likely duplicate", async () => {
    const sibling = seedStudentIn(B1);
    const parent = guardianOf(sibling.id);
    await inRollback(ctx("branch_manager", [B1]), async (tx) => {
      const c = ctx("branch_manager", [B1]);
      const lookup = await lookupParentPhone({ tx }, c, parent.phone);
      expect(lookup.guardian?.id).toBe(parent.id);
      expect(lookup.children.map((ch) => ch.id)).toContain(sibling.id);

      // Same name, accents and case aside: warned, with a link because the student is visible.
      const plain = sibling.fullName.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/g, "d").toUpperCase();
      const dup = await createStudent({ tx }, c, form({ fullName: plain, guardian: { fullName: "X", phone: parent.phone, relationship: "father" } }));
      expect(dup).toEqual({ ok: false, error: { code: "students.likely_duplicate", meta: { studentCode: sibling.studentCode, branchId: B1, studentId: sibling.id } } });

      const r = await createStudent({ tx }, c, form({ guardian: { fullName: "X", phone: parent.phone, relationship: "father" } }));
      expect(r.ok).toBe(true);
      const id = (r as { data: { id: string } }).data.id;
      const links = await tx.select().from(studentGuardian).where(eq(studentGuardian.studentId, id));
      expect(links.map((l) => l.guardianId)).toEqual([parent.id]);

      const forced = await createStudent({ tx }, c, form({ fullName: plain, overrideDuplicate: true, guardian: { fullName: "X", phone: parent.phone, relationship: "father" } }));
      expect(forced.ok).toBe(true);
    });
  });

  it("hides the names of a parent's children at other branches", async () => {
    // A family across both branches exists in the seed.
    const byGuardian = new Map<string, string[]>();
    for (const l of A.records.studentGuardians) byGuardian.set(l.guardianId, [...(byGuardian.get(l.guardianId) ?? []), l.studentId]);
    const branchOf = (id: string) => A.records.students.find((s) => s.id === id)!.branchId;
    const [gid] = [...byGuardian.entries()].find(([, ids]) => new Set(ids.map(branchOf)).size === 2)!;
    const phone = A.records.guardians.find((g) => g.id === gid)!.phone;
    const lookup = await inRollback(ctx("branch_manager", [B1]), (tx) => lookupParentPhone({ tx }, ctx("branch_manager", [B1]), phone));
    const other = lookup.children.filter((c) => c.branchId === B2);
    expect(other.length).toBeGreaterThan(0);
    for (const c of other) expect(c).toMatchObject({ id: null, fullName: null });
  });

  it("logs each lookup with counts only, and only the owner edits a parent shared with another branch", async () => {
    const byGuardian = new Map<string, string[]>();
    for (const l of A.records.studentGuardians) byGuardian.set(l.guardianId, [...(byGuardian.get(l.guardianId) ?? []), l.studentId]);
    const branchOf = (id: string) => A.records.students.find((s) => s.id === id)!.branchId;
    const [gid, ids] = [...byGuardian.entries()].find(([, ids]) => new Set(ids.map(branchOf)).size === 2)!;
    const g = A.records.guardians.find((x) => x.id === gid)!;
    const mine = ids.find((id) => branchOf(id) === B1)!;
    const c = ctx("branch_manager", [B1]);
    await inRollback(c, async (tx) => {
      await lookupParentPhone({ tx }, c, g.phone);
      const log = await audits(tx);
      expect(log.at(-1)).toMatchObject({ action: "student.parent_looked_up", entity_type: "tenant", data: { matched: true } });
      expect(JSON.stringify(log.at(-1))).not.toContain(g.phone);
      const [row] = await tx.select().from(guardian).where(eq(guardian.id, gid));
      const edit = { studentId: mine, guardianId: gid, version: row.version, fullName: row.fullName, phone: NEW_PHONE, email: "" };
      expect(await updateGuardian({ tx }, c, edit)).toMatchObject({ ok: false, error: { code: "students.guardian_shared_other_branch" } });
      expect((await updateGuardian({ tx }, ctx("owner"), edit)).ok).toBe(true);
    });
  });

  it("validates fields with codes", async () => {
    const r = await inRollback(ctx("owner"), (tx) =>
      createStudent({ tx }, ctx("owner"), form({ fullName: " ", dateOfBirth: "2016-02-30", phone: "12345", guardian: { fullName: "P", phone: "abc", relationship: "mother" } })),
    );
    expect(r).toMatchObject({
      ok: false,
      error: {
        code: "validation.invalid",
        fields: { fullName: "validation.required", dateOfBirth: "students.invalid_date", phone: "students.invalid_phone", "guardian.phone": "students.invalid_phone" },
      },
    });
    const future = await inRollback(ctx("owner"), (tx) => createStudent({ tx }, ctx("owner"), form({ dateOfBirth: "2999-01-01" })));
    expect(future).toMatchObject({ error: { fields: { dateOfBirth: "students.date_in_future" } } });
  });

  it("refuses the accountant, HR, teachers and branches the user does not have (AC8)", async () => {
    for (const role of ["accountant", "hr", "teacher"] as const) {
      await expect(inRollback(ctx(role), (tx) => createStudent({ tx }, ctx(role), form()))).rejects.toBeInstanceOf(ForbiddenError);
    }
    await expect(inRollback(ctx("branch_manager", [B1]), (tx) => createStudent({ tx }, ctx("branch_manager", [B1]), form({ branchId: B2 })))).rejects.toBeInstanceOf(
      ForbiddenError,
    );
  });
});

describe("database write rule (migration 0018)", () => {
  it("refuses the accountant's writes even without the application check", async () => {
    const s = seedStudentIn(B1);
    const c = ctx("accountant");
    const update = inRollback(c, (tx) => tx.update(student).set({ school: "x" }).where(eq(student.id, s.id)).returning({ id: student.id }));
    expect(await update).toEqual([]);
    await expect(
      inRollback(c, (tx) =>
        tx.insert(consentRecord).values({ tenantId: A.id, studentId: s.id, scope: "portal", decision: "granted", source: "staff", recordedByUserId: c.userId }),
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
    // The accountant still reads.
    expect(await inRollback(c, (tx) => tx.select({ id: student.id }).from(student).where(eq(student.id, s.id)))).toHaveLength(1);
  });

  it("refuses every accountant write on students, parents and links (ADR 0006 test item 4)", async () => {
    const s = seedStudentIn(B1);
    const g = guardianOf(s.id);
    const c = ctx("accountant");
    const writes = {
      updateGuardian: (tx: Tx) => tx.update(guardian).set({ email: "x@example.com" }).where(eq(guardian.id, g.id)).returning({ id: guardian.id }),
      updateLink: (tx: Tx) =>
        tx.update(studentGuardian).set({ relationship: "other" }).where(eq(studentGuardian.studentId, s.id)).returning({ id: studentGuardian.guardianId }),
      deleteLink: (tx: Tx) => tx.delete(studentGuardian).where(eq(studentGuardian.studentId, s.id)).returning({ id: studentGuardian.guardianId }),
      deleteGuardian: (tx: Tx) => tx.delete(guardian).where(eq(guardian.id, g.id)).returning({ id: guardian.id }),
      deleteStudent: (tx: Tx) => tx.delete(student).where(eq(student.id, s.id)).returning({ id: student.id }),
    };
    for (const [name, write] of Object.entries(writes)) {
      expect([name, await inRollback(c, write)]).toEqual([name, []]);
    }
    for (const insert of [
      (tx: Tx) => tx.insert(guardian).values({ tenantId: A.id, fullName: "Phụ Huynh (Mẫu)", phone: "0100999555" }),
      (tx: Tx) => tx.insert(student).values({ tenantId: A.id, branchId: B1, studentCode: "HV-ACC-1", fullName: "Học Viên (Mẫu)" }),
    ]) {
      await expect(inRollback(c, insert)).rejects.toMatchObject({ cause: { code: "42501" } });
    }
  });
});

describe("updateStudent", () => {
  it("saves changes with the version, audits field names and masked phones, and detects stale edits", async () => {
    const s = seedStudentIn(B1);
    const out = await inRollback(ctx("owner"), async (tx) => {
      const [row] = await tx.select().from(student).where(eq(student.id, s.id));
      const base = {
        id: s.id,
        version: row.version,
        fullName: row.fullName,
        dateOfBirth: row.dateOfBirth ?? "",
        school: row.school ?? "",
        grade: row.grade ?? "",
        level: row.level ?? "",
        learningGoal: row.learningGoal ?? "",
        leadSource: "",
        messageRecipient: row.messageRecipient,
        phone: "0100 888 777",
        status: row.status,
      };
      const r = await updateStudent({ tx }, ctx("owner"), { ...base, school: "Trường Khác (Mẫu)" });
      const stale = await updateStudent({ tx }, ctx("owner"), base);
      return { r, stale, log: await audits(tx) };
    });
    expect(out.r.ok).toBe(true);
    expect(out.stale).toEqual({ ok: false, error: { code: "conflict.stale" } });
    expect(out.log).toHaveLength(1);
    expect(out.log[0].data).toEqual({ fields: ["school", "phone"], previousMasked: null, currentMasked: "*******777" });
  });

  it("is not_found for another branch's student and another tenant's id (AC8)", async () => {
    const other = seedStudentIn(B2);
    const r = await inRollback(ctx("branch_manager", [B1]), (tx) =>
      updateStudent({ tx }, ctx("branch_manager", [B1]), { id: other.id, version: 1, fullName: "x", dateOfBirth: "", school: "", grade: "", level: "", learningGoal: "", leadSource: "", messageRecipient: "parent", phone: "", status: "lead" }),
    );
    expect(r).toEqual({ ok: false, error: { code: "not_found" } });
    const foreign = await inRollback(ctx("owner", B.branches.map((b) => b.id), B), (tx) =>
      updateStudent({ tx }, ctx("owner", B.branches.map((b) => b.id), B), { id: seedStudentIn(B1).id, version: 1, fullName: "x", dateOfBirth: "", school: "", grade: "", level: "", learningGoal: "", leadSource: "", messageRecipient: "parent", phone: "", status: "lead" }),
    );
    expect(foreign).toEqual({ ok: false, error: { code: "not_found" } });
  });
});

describe("parents", () => {
  it("adds a second parent as primary, then keeps the last parent of a minor", async () => {
    const s = seedStudentIn(B1);
    const first = guardianOf(s.id);
    await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      const added = await addGuardian({ tx }, c, { studentId: s.id, fullName: "Ông Bà (Mẫu)", phone: NEW_PHONE, relationship: "grandmother", primary: true });
      expect(added.ok).toBe(true);
      const gid = (added as { data: { guardianId: string } }).data.guardianId;
      const again = await addGuardian({ tx }, c, { studentId: s.id, fullName: "x", phone: NEW_PHONE, relationship: "other", primary: false });
      expect(again).toMatchObject({ error: { fields: { phone: "students.guardian_already_linked" } } });
      let links = await tx.select().from(studentGuardian).where(eq(studentGuardian.studentId, s.id));
      expect(links.filter((l) => l.isPrimary).map((l) => l.guardianId)).toEqual([gid]);

      // Relationship and primary back to the first parent.
      expect((await updateGuardianLink({ tx }, c, { studentId: s.id, guardianId: first.id, relationship: "father", primary: true })).ok).toBe(true);
      links = await tx.select().from(studentGuardian).where(eq(studentGuardian.studentId, s.id));
      expect(links.find((l) => l.guardianId === first.id)).toMatchObject({ isPrimary: true, relationship: "father" });

      // Remove the primary: the other becomes primary. Then the last one stays (minor).
      expect((await removeGuardian({ tx }, c, { studentId: s.id, guardianId: first.id })).ok).toBe(true);
      links = await tx.select().from(studentGuardian).where(eq(studentGuardian.studentId, s.id));
      expect(links).toHaveLength(1);
      expect(links[0]).toMatchObject({ guardianId: gid, isPrimary: true });
      expect(await removeGuardian({ tx }, c, { studentId: s.id, guardianId: gid })).toEqual({ ok: false, error: { code: "students.last_guardian" } });
      const log = await audits(tx);
      expect(log.map((e) => e.action)).toEqual([
        "student.guardian_linked",
        "student.guardian_changed",
        "student.guardian_unlinked",
        "student.guardian_changed",
      ]);
    });
  });

  it("an adult may be left without a parent", async () => {
    const s = seedStudentIn(B1);
    await inRollback(ctx("owner"), async (tx) => {
      await tx.update(student).set({ dateOfBirth: "1990-01-01" }).where(eq(student.id, s.id));
      expect((await removeGuardian({ tx }, ctx("owner"), { studentId: s.id, guardianId: guardianOf(s.id).id })).ok).toBe(true);
    });
  });

  it("corrects a parent's details; a phone held by another parent is refused", async () => {
    const s = seedStudentIn(B1);
    const g = guardianOf(s.id);
    const otherPhone = A.records.guardians.find((x) => x.id !== g.id)!.phone;
    await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      const [row] = await tx.select().from(guardian).where(eq(guardian.id, g.id));
      const taken = await updateGuardian({ tx }, c, { studentId: s.id, guardianId: g.id, version: row.version, fullName: row.fullName, phone: otherPhone, email: "" });
      expect(taken).toMatchObject({ error: { fields: { phone: "students.guardian_phone_taken" } } });
      const r = await updateGuardian({ tx }, c, { studentId: s.id, guardianId: g.id, version: row.version, fullName: row.fullName, phone: NEW_PHONE, email: "a@example.com" });
      expect(r.ok).toBe(true);
      const log = await audits(tx);
      expect(log.at(-1)).toMatchObject({ action: "guardian.updated", entity_type: "guardian", data: { fields: ["phone", "email"], currentMasked: "*******001" } });
    });
  });
});

describe("consent", () => {
  it("appends records per scope, never overwrites, and shows the history", async () => {
    const s = seedStudentIn(B1);
    const g = guardianOf(s.id);
    await inRollback(ctx("sales", [B1]), async (tx) => {
      const c = ctx("sales", [B1]);
      const r1 = await recordConsent({ tx, now: NOW }, c, { studentId: s.id, guardianId: g.id, scopes: ["portal", "messages"], decision: "granted", date: "2026-12-01" });
      expect(r1.ok).toBe(true);
      const r2 = await recordConsent({ tx, now: NOW }, c, { studentId: s.id, guardianId: g.id, scopes: ["messages"], decision: "withdrawn", date: "2026-12-02", note: "Ghi chú mẫu (FAKE)" });
      expect(r2.ok).toBe(true);
      const history = await listConsentHistory(tx, s.id);
      const mine = history.filter((h) => h.source === "staff" && h.recordedByName !== null && h.occurredAt.toISOString().startsWith("2026-12-0"));
      expect(mine.map((h) => [h.scope, h.decision])).toEqual(expect.arrayContaining([["messages", "withdrawn"], ["portal", "granted"], ["messages", "granted"]]));
      // Noon in the tenant's zone keeps the calendar day.
      expect(mine.find((h) => h.decision === "withdrawn")!.occurredAt.toISOString()).toBe("2026-12-02T05:00:00.000Z");
      const log = await audits(tx);
      expect(log.map((e) => [e.action, e.data.scope, e.data.decision])).toEqual([
        ["consent.recorded", "portal", "granted"],
        ["consent.recorded", "messages", "granted"],
        ["consent.withdrawn", "messages", undefined],
      ]);
    });
  });

  it("requires a parent for a minor, refuses future dates and unlinked parents", async () => {
    const s = seedStudentIn(B1);
    const stranger = A.records.guardians.find((x) => x.id !== guardianOf(s.id).id)!;
    await inRollback(ctx("owner"), async (tx) => {
      const c = ctx("owner");
      expect(await recordConsent({ tx, now: NOW }, c, { studentId: s.id, guardianId: null, scopes: ["portal"], decision: "granted", date: "2026-12-01" })).toMatchObject({
        error: { fields: { guardianId: "students.consent_guardian_required" } },
      });
      expect(await recordConsent({ tx, now: NOW }, c, { studentId: s.id, guardianId: guardianOf(s.id).id, scopes: ["portal"], decision: "granted", date: "2999-01-01" })).toMatchObject({
        error: { fields: { date: "students.date_in_future" } },
      });
      expect(await recordConsent({ tx, now: NOW }, c, { studentId: s.id, guardianId: stranger.id, scopes: ["portal"], decision: "granted", date: "2026-12-01" })).toMatchObject({
        error: { fields: { guardianId: "students.guardian_not_linked" } },
      });
      expect(await recordConsent({ tx, now: NOW }, c, { studentId: s.id, guardianId: guardianOf(s.id).id, scopes: [], decision: "granted", date: "2026-12-01" })).toMatchObject({
        error: { fields: { scopes: "students.consent_scope_required" } },
      });
    });
  });
});

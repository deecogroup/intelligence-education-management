// Portal home timetable (issue #44) through its service (src/features/portal-timetable), in the
// anonymous context of a portal request, as the APP role: a parent sees their linked children
// only, a student account itself only; an unlinked student (this center or another) gives
// not_found (404); staff contexts are refused (42501); cancelled sessions are listed and marked;
// at most the next 10 sessions; no staff name other than the teacher's display name, and none
// at all for a teacher without one (#218: never the full name). Fixtures
// are written as the seed owner (a `user` context) inside rolled-back transactions.
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import { setRequestContext, withTenant } from "@/db/tenant";
import { loadPortalTimetable, portalChildren, portalStudentClasses, portalStudentSessions, portalTimeZone } from "@/features/portal-timetable/service";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A, B] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const ownerCtx = (t = A): UserContext => {
  const u = t.users.find((x) => x.role === "owner")!;
  return { tenantId: t.id, userId: u.id, role: "owner", branchIds: t.branches.map((b) => b.id) };
};
const anon = (t = A) => anonymousContext(t.id);
const course = A.records.courses.find((c) => c.branchIds.includes(B1))!;
/** A seed student of tenant A not in the fixture family. */
const seedStranger = A.records.students[0];
const otherTenantChild = B.records.portalAccount.studentIds[0];
const TZ = "Asia/Ho_Chi_Minh";

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

type Q = ReturnType<typeof sql>;
async function rows<T>(tx: Tx, q: Q): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
async function one<T>(tx: Tx, q: Q): Promise<T> {
  return (await rows<T>(tx, q))[0];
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
async function sqlState(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    const err = e as { code?: string; cause?: { code?: string } };
    return err.cause?.code ?? err.code ?? "";
  }
  throw new Error("expected the call to fail");
}

let phoneSeq = Math.floor(Math.random() * 400_000);
const newPhone = () => `0108${String(++phoneSeq).padStart(6, "0")}`;

type Family = {
  guardianAccount: string;
  studentAccount: string;
  an: string;
  binh: string;
  adult: string;
  classId: string;
  cancelledId: string;
  sessionIds: string[];
};

/**
 * One class at branch 1 (fresh teacher with display name `displayName`, default "Cô Lan", or
 * none when null; fresh room), 12 upcoming sessions
 * (the 2nd cancelled) and one already over; a parent with two children in it, a third child
 * of another family in it too, and an adult student with their own portal account.
 */
async function family(tx: Tx, displayName: string | null = "Cô Lan"): Promise<Family> {
  // Digits only: a random hex tag can spell "fee", which the money check below looks for.
  const id = String(randomInt(10_000_000, 100_000_000));
  const teacher = await one<{ id: string }>(
    tx,
    sql`insert into teacher (tenant_id, full_name, display_name, home_branch_id, employment_type)
        values (${A.id}, 'Trần Thị Họ Tên Đầy Đủ (Mẫu)', ${displayName}, ${B1}, 'part_time') returning id`,
  );
  await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${A.id}, ${teacher.id}, ${B1})`);
  const room = await one<{ id: string }>(
    tx,
    sql`insert into room (tenant_id, branch_id, name, capacity) values (${A.id}, ${B1}, ${`Phòng P-${id}`}, 12) returning id`,
  );
  const cls = await one<{ id: string }>(
    tx,
    sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, status)
        values (${A.id}, ${B1}, ${course.id}, ${`PT-${id}`}, ${`Lớp cổng ${id} (Mẫu)`}, ${teacher.id}, ${room.id},
                current_date - 7, 12, 'open') returning id`,
  );
  const student = async (name: string, extra: { phone?: string; adult?: boolean } = {}) => {
    const s = await one<{ id: string }>(
      tx,
      sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth, phone, portal_access)
          values (${A.id}, ${B1}, ${`PT-${randomInt(10_000_000, 100_000_000)}`}, 'enrolled', ${name},
                  ${extra.adult ? sql`'2000-01-01'::date` : sql`(current_date - interval '10 years')::date`},
                  ${extra.phone ?? null}, ${extra.phone ? true : false}) returning id`,
    );
    const e = await one<{ id: string }>(
      tx,
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
          values (${A.id}, ${B1}, ${s.id}, ${course.id}, current_date - 7) returning id`,
    );
    await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
                         values (${A.id}, ${B1}, ${cls.id}, ${e.id}, ${s.id}, current_date - 7)`);
    return s.id;
  };
  const an = await student("Nguyễn Văn An (Mẫu)");
  const binh = await student("Nguyễn Thị Bình (Mẫu)");
  await student("Lê Văn Bạn Cùng Lớp (Mẫu)");
  const adultPhone = newPhone();
  const adult = await student("Phạm Học Viên Lớn (Mẫu)", { phone: adultPhone, adult: true });

  const guardianPhone = newPhone();
  const guardian = await one<{ id: string }>(
    tx,
    sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh Cổng (Mẫu)', ${guardianPhone}) returning id`,
  );
  for (const s of [an, binh]) {
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship)
                         values (${A.id}, ${s}, ${guardian.id}, 'mother')`);
  }
  const ga = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${guardian.id}, ${guardianPhone}) returning id`,
  );
  const sa = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, student_id, phone) values (${A.id}, 'student', ${adult}, ${adultPhone}) returning id`,
  );
  for (const s of [an, binh]) {
    await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${ga.id}, ${s})`);
  }
  await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${sa.id}, ${adult})`);

  // One session already over, then 12 upcoming, one a day at the same time; the 2nd is cancelled.
  const sessionIds: string[] = [];
  for (let i = 0; i <= 12; i++) {
    const s = await one<{ id: string }>(
      tx,
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, status)
          values (${A.id}, ${B1}, ${cls.id}, ${i + 1},
                  date_trunc('minute', now()) + make_interval(days => ${i}, hours => ${i === 0 ? -3 : 1}),
                  date_trunc('minute', now()) + make_interval(days => ${i}, hours => ${i === 0 ? -2 : 2}, mins => 30),
                  ${room.id}, ${teacher.id}, ${i === 2 ? "cancelled" : "scheduled"}) returning id`,
    );
    sessionIds.push(s.id);
  }
  await setRequestContext(tx, anon());
  return { guardianAccount: ga.id, studentAccount: sa.id, an, binh, adult, classId: cls.id, cancelledId: sessionIds[2], sessionIds };
}

describe("portal timetable service (#44)", () => {
  it("a parent sees their linked children only, ordered by name (AC1)", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      return { f, children: await portalChildren(tx, f.guardianAccount) };
    });
    expect(r.children).toEqual([
      { studentId: r.f.an, fullName: "Nguyễn Văn An (Mẫu)" },
      { studentId: r.f.binh, fullName: "Nguyễn Thị Bình (Mẫu)" },
    ].sort((x, y) => (x.fullName < y.fullName ? -1 : 1)));
  });

  it("loads the selected child's classes and the next 10 sessions, cancelled ones marked (AC2, AC5)", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const first = await loadPortalTimetable(tx, { portalAccountId: f.guardianAccount, kind: "guardian" }, undefined);
      const binh = await loadPortalTimetable(tx, { portalAccountId: f.guardianAccount, kind: "guardian" }, f.binh);
      return { f, first, binh, tz: await portalTimeZone(tx) };
    });
    expect(r.tz).toBe(TZ);
    expect(r.first.status).toBe("ok");
    if (r.first.status !== "ok" || r.binh.status !== "ok") throw new Error("expected ok");
    expect(r.first.showSwitcher).toBe(true);
    expect(r.first.child).toEqual(r.first.children[0]);
    expect(r.binh.child?.studentId).toBe(r.f.binh);
    expect(r.binh.classes).toEqual([
      expect.objectContaining({ classId: r.f.classId, courseName: course.name, roomName: expect.stringMatching(/^Phòng P-/), teacherName: "Cô Lan" }),
    ]);
    // The session already over is not listed; the next 10 of the 12 upcoming are, in order.
    expect(r.binh.sessions.map((s) => s.id)).toEqual(r.f.sessionIds.slice(1, 11));
    expect(r.binh.sessions.filter((s) => s.cancelled).map((s) => s.id)).toEqual([r.f.cancelledId]);
    for (const s of r.binh.sessions) {
      expect(s.date).toMatch(/^\d{2}\/\d{2}\/\d{4}$/);
      expect(s.startTime).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
      expect(s.weekday).toBeGreaterThanOrEqual(1);
      expect(s.weekday).toBeLessThanOrEqual(7);
      expect(s.teacherName).toBe("Cô Lan");
    }
    // AC5: nothing about other students, other staff or money anywhere in what the page gets.
    const text = JSON.stringify(r.binh);
    expect(text).not.toContain("Bạn Cùng Lớp");
    expect(text).not.toContain("Họ Tên Đầy Đủ");
    // Ids are random hex (e.g. "6afeeeac-..."): only the rest is checked for tuition words.
    expect(text.replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, "")).not.toMatch(/price|fee|vnd|amount/i);
  });

  it("never shows a teacher's full name: no display name gives a null teacher (#218)", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const nameless = await family(tx, null);
      // family() leaves the anonymous context set: fixtures are written as the owner.
      await setRequestContext(tx, ownerCtx());
      const named = await family(tx);
      // A substitute without a display name on the named class's first upcoming session.
      await setRequestContext(tx, ownerCtx());
      const sub = await one<{ id: string }>(
        tx,
        sql`insert into teacher (tenant_id, full_name, home_branch_id, employment_type)
            values (${A.id}, 'Lê Văn Dạy Thay Đầy Đủ (Mẫu)', ${B1}, 'part_time') returning id`,
      );
      await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${A.id}, ${sub.id}, ${B1})`);
      await tx.execute(sql`update class_session set substitute_teacher_id = ${sub.id} where id = ${named.sessionIds[1]}`);
      await setRequestContext(tx, anon());
      return {
        named,
        nameless: await loadPortalTimetable(tx, { portalAccountId: nameless.guardianAccount, kind: "guardian" }, nameless.an),
        substituted: await loadPortalTimetable(tx, { portalAccountId: named.guardianAccount, kind: "guardian" }, named.an),
      };
    });
    if (r.nameless.status !== "ok" || r.substituted.status !== "ok") throw new Error("expected ok");
    expect(r.nameless.classes).toEqual([expect.objectContaining({ teacherName: null })]);
    expect(r.nameless.sessions).toHaveLength(10);
    for (const s of r.nameless.sessions) expect(s.teacherName).toBeNull();
    expect(JSON.stringify(r.nameless)).not.toContain("Họ Tên Đầy Đủ");
    // The class teacher keeps their display name; the nameless substitute's session has none.
    const sessions = r.substituted.sessions.filter((s) => r.named.sessionIds.includes(s.id));
    expect(sessions.find((s) => s.id === r.named.sessionIds[1])?.teacherName).toBeNull();
    expect(sessions.filter((s) => s.id !== r.named.sessionIds[1]).every((s) => s.teacherName === "Cô Lan")).toBe(true);
    expect(JSON.stringify(r.substituted)).not.toContain("Dạy Thay Đầy Đủ");
  });

  it("a student account sees only itself, without a switcher (AC3)", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const self = await loadPortalTimetable(tx, { portalAccountId: f.studentAccount, kind: "student" }, undefined);
      const sibling = await loadPortalTimetable(tx, { portalAccountId: f.studentAccount, kind: "student" }, f.an);
      return { f, self, sibling, children: await portalChildren(tx, f.studentAccount) };
    });
    expect(r.children).toEqual([{ studentId: r.f.adult, fullName: "Phạm Học Viên Lớn (Mẫu)" }]);
    if (r.self.status !== "ok") throw new Error("expected ok");
    expect(r.self.showSwitcher).toBe(false);
    expect(r.self.child?.studentId).toBe(r.f.adult);
    expect(r.self.sessions).toHaveLength(10);
    expect(r.sibling).toEqual({ status: "not_found" });
  });

  it("an unlinked student of this center or another center is not_found, and the functions give nothing (AC4)", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const acc = { portalAccountId: f.guardianAccount, kind: "guardian" as const };
      const out: Record<string, unknown> = {};
      for (const [k, id] of [
        ["sameTenant", seedStranger.id],
        ["otherTenant", otherTenantChild],
        ["unknown", randomUUID()],
        ["adultOfOtherAccount", f.adult],
      ] as const) {
        out[k] = await loadPortalTimetable(tx, acc, id);
        out[`${k}Classes`] = (await portalStudentClasses(tx, f.guardianAccount, id)).length;
        out[`${k}Sessions`] = (await portalStudentSessions(tx, f.guardianAccount, id, TZ)).length;
      }
      // Another center's account, asked in this center: nothing at all.
      out.otherAccount = await portalChildren(tx, B.records.portalAccount.id);
      return out;
    });
    for (const k of ["sameTenant", "otherTenant", "unknown", "adultOfOtherAccount"]) {
      expect(r[k]).toEqual({ status: "not_found" });
      expect(r[`${k}Classes`]).toBe(0);
      expect(r[`${k}Sessions`]).toBe(0);
    }
    expect(r.otherAccount).toEqual([]);
  });

  it("a child unlinked after sign-in disappears on the next request", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      await setRequestContext(tx, ownerCtx());
      await tx.execute(sql`delete from student_guardian where tenant_id = ${A.id} and student_id = ${f.binh}`);
      await setRequestContext(tx, anon());
      const acc = { portalAccountId: f.guardianAccount, kind: "guardian" as const };
      return { f, binh: await loadPortalTimetable(tx, acc, f.binh), home: await loadPortalTimetable(tx, acc, undefined) };
    });
    expect(r.binh).toEqual({ status: "not_found" });
    if (r.home.status !== "ok") throw new Error("expected ok");
    expect(r.home.children.map((c) => c.studentId)).toEqual([r.f.an]);
    expect(r.home.showSwitcher).toBe(false);
  });

  it("the session limit is enforced by the database (1–50)", async () => {
    const r = await inRolledBack(ownerCtx(), async (tx) => {
      const f = await family(tx);
      const twelve = (await portalStudentSessions(tx, f.guardianAccount, f.an, TZ, 50)).length;
      // In a savepoint, so the refusal does not abort the test's transaction.
      const tooMany = await sqlState(tx.transaction((sp) => portalStudentSessions(sp, f.guardianAccount, f.an, TZ, 51)));
      return { twelve, tooMany };
    });
    expect(r.twelve).toBe(12);
    expect(r.tooMany).toBe("54000");
  });

  it("refuses staff contexts (42501)", async () => {
    const calls: ((tx: Tx) => Promise<unknown>)[] = [
      (tx: Tx) => portalChildren(tx, A.records.portalAccount.id),
      (tx: Tx) => portalStudentClasses(tx, A.records.portalAccount.id, A.records.portalAccount.studentIds[0]),
      (tx: Tx) => portalStudentSessions(tx, A.records.portalAccount.id, A.records.portalAccount.studentIds[0], TZ),
      (tx: Tx) => loadPortalTimetable(tx, { portalAccountId: A.records.portalAccount.id, kind: "guardian" }, undefined),
    ];
    for (const call of calls) {
      expect(await sqlState(inRolledBack(ownerCtx(), call))).toBe("42501");
    }
  });
});

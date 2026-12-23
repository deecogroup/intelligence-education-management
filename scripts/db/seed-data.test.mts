import { describe, expect, it } from "vitest";
import { STAFF_ROLES } from "../../src/db/schema";
import { isFakePhone, normalizeVnPhone } from "../../src/lib/phone";
import { buildSeedTenants, FAKE_MARK, generateSeedSessions, SEED_TENANTS, type SeedClass } from "./seed-data.mts";

describe("seed tenants", () => {
  it("has two tenants, two branches each and one staff user per role (plus a second sales user for the seeded statements)", () => {
    expect(SEED_TENANTS).toHaveLength(2);
    for (const t of SEED_TENANTS) {
      expect(t.branches).toHaveLength(2);
      expect(t.users.map((u) => u.role).sort()).toEqual([...STAFF_ROLES, "sales"].sort());
    }
  });

  it("marks every person and center as fake", () => {
    for (const t of SEED_TENANTS) {
      expect(t.name).toContain("Mẫu");
      for (const b of t.branches) expect(b.name).toContain("Mẫu");
      for (const u of t.users) {
        expect(u.fullName.endsWith(` ${FAKE_MARK}`)).toBe(true);
        expect(u.fullName.split(" ").length).toBeGreaterThanOrEqual(4);
        expect(u.email.endsWith(".example")).toBe(true);
      }
    }
  });

  it("is deterministic, and only names change with the seed", () => {
    expect(buildSeedTenants()).toEqual(SEED_TENANTS);
    const other = buildSeedTenants(99);
    expect(other.map((t) => t.users.map((u) => u.fullName))).not.toEqual(SEED_TENANTS.map((t) => t.users.map((u) => u.fullName)));
    // Sample records are generated from the seed too; ids of users, branches and tenants are not.
    const stable = (ts: typeof SEED_TENANTS) =>
      ts.map((t) => ({ ...t, records: null, users: t.users.map((u) => ({ ...u, fullName: "" })) }));
    expect(stable(other)).toEqual(stable(SEED_TENANTS));
  });

  it("has fake students, guardians, courses and enrolments in both branches of each tenant", () => {
    for (const t of SEED_TENANTS) {
      const r = t.records;
      for (const b of t.branches) {
        expect(r.students.some((s) => s.branchId === b.id)).toBe(true);
        expect(r.enrolments.some((e) => e.branchId === b.id)).toBe(true);
      }
      for (const p of [...r.students, ...r.guardians]) expect(p.fullName.endsWith(` ${FAKE_MARK}`)).toBe(true);
      for (const g of r.guardians) {
        expect(isFakePhone(g.phone)).toBe(true);
        expect(normalizeVnPhone(g.phone)).toBe(g.phone);
      }
      expect(new Set(r.guardians.map((g) => g.phone)).size).toBe(r.guardians.length);
      expect(new Set(r.students.map((s) => s.studentCode)).size).toBe(r.students.length);
      for (const c of r.courses) {
        expect(c.name).toContain("Mẫu");
        expect(Number.isInteger(c.feeVnd)).toBe(true);
      }
      // Courses sold by months have no sessions purchased (defaults row 29).
      for (const e of r.enrolments) {
        const c = r.courses.find((x) => x.id === e.courseId)!;
        expect(e.sessionsPurchased).toBe(c.billingUnit === "months" ? null : c.sessionCount);
        expect(c.branchIds).toContain(e.branchId);
      }
      expect(r.importJob.rows.length).toBeGreaterThan(0);
    }
  });

  it("has fake rooms, teachers, classes, sessions, rosters and attendance in both branches (#26)", () => {
    for (const t of SEED_TENANTS) {
      const sc = t.records.schedule;
      for (const b of t.branches) {
        for (const list of [sc.rooms, sc.classes, sc.sessions, sc.classEnrolments, sc.attendance]) {
          expect(list.some((x) => x.branchId === b.id)).toBe(true);
        }
      }
      for (const x of sc.teachers) expect(x.fullName.endsWith(` ${FAKE_MARK}`)).toBe(true);
      for (const c of sc.classes) expect(c.name).toContain("Mẫu");
      // Teacher 1 is the seed teacher login and substitutes exactly one session of another class.
      const teacherUser = t.users.find((u) => u.role === "teacher")!;
      expect(sc.teachers[0].appUserId).toBe(teacherUser.id);
      expect(sc.teachers.slice(1).every((x) => x.appUserId === null)).toBe(true);
      expect(sc.sessions.filter((s) => s.substituteTeacherId === sc.teachers[0].id)).toHaveLength(1);
      // Attendance only for taught sessions and students on that roster.
      for (const a of sc.attendance) {
        expect(sc.sessions.find((s) => s.id === a.classSessionId)!.status).toBe("taught");
        expect(sc.classEnrolments.find((ce) => ce.id === a.classEnrolmentId)!.classId).toBe(a.classId);
      }
    }
  });

  it("the seed session generator pushes closed days to the end and stores UTC", () => {
    const c = {
      id: "c",
      branchId: "b1",
      startDate: "2026-11-02", // a Monday
      roomId: "r",
      teacherId: "t",
      patterns: [
        { weekday: 1, startTime: "18:00", endTime: "19:30" },
        { weekday: 3, startTime: "18:00", endTime: "19:30" },
      ],
    } as SeedClass;
    const holidays = [
      { id: "h1", branchId: null, name: "x", startDate: "2026-11-04", endDate: "2026-11-04" },
      { id: "h2", branchId: "other", name: "y", startDate: "2026-11-09", endDate: "2026-11-09" },
    ];
    const s = generateSeedSessions(c, 4, holidays, (n) => `s${n}`);
    expect(s.map((x) => x.startsAt)).toEqual([
      "2026-11-02T11:00:00.000Z",
      "2026-11-09T11:00:00.000Z", // another branch's closure does not apply
      "2026-11-11T11:00:00.000Z",
      "2026-11-16T11:00:00.000Z",
    ]);
    expect(s.map((x) => x.sequenceNo)).toEqual([1, 2, 3, 4]);
  });
});

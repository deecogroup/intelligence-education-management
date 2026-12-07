import { describe, expect, it } from "vitest";
import { STAFF_ROLES } from "../../src/db/schema";
import { isFakePhone, normalizeVnPhone } from "../../src/lib/phone";
import { buildSeedTenants, FAKE_MARK, SEED_TENANTS } from "./seed-data.mts";

describe("seed tenants", () => {
  it("has two tenants, two branches each and one staff user per role", () => {
    expect(SEED_TENANTS).toHaveLength(2);
    for (const t of SEED_TENANTS) {
      expect(t.branches).toHaveLength(2);
      expect(t.users.map((u) => u.role).sort()).toEqual([...STAFF_ROLES].sort());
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
});

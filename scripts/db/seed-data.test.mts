import { describe, expect, it } from "vitest";
import { STAFF_ROLES } from "../../src/db/schema";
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
    const stable = (ts: typeof SEED_TENANTS) =>
      ts.map((t) => ({ ...t, users: t.users.map((u) => ({ ...u, fullName: "" })) }));
    expect(stable(other)).toEqual(stable(SEED_TENANTS));
  });
});

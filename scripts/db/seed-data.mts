// Deterministic, obviously fake seed data for local development and the DB test suite.
// Never put real centers, people, phone numbers or prices here (public repository).
import type { StaffRole } from "../../src/db/schema";
import { fakeName } from "../../src/lib/fake/names";
import { createRng, DEFAULT_SEED, deriveSeed, type Rng } from "../../src/lib/fake/random";

/** Marks every generated person as fake wherever their name is shown. */
export const FAKE_MARK = "(Mẫu)";

const id = (tenant: "a" | "b", n: string) => `00000000-0000-4000-8000-00000000${tenant}${n}`;

export type SeedUser = { id: string; role: StaffRole; email: string; fullName: string; branchIds: string[] };
export type SeedTenant = {
  id: string;
  subdomain: string;
  name: string;
  primaryColor: string;
  branches: { id: string; code: string; name: string }[];
  users: SeedUser[];
};

function makeTenant(rng: Rng, t: "a" | "b", color: string): SeedTenant {
  const T = t.toUpperCase();
  const b1 = id(t, "011");
  const b2 = id(t, "012");
  // IDs, emails and branches stay fixed whatever the seed, so tests and sign-in can rely on
  // them; only the generated names change with the seed.
  const user = (n: string, role: StaffRole, branchIds: string[]): SeedUser => ({
    id: id(t, n),
    role,
    email: `${role.replace("_", ".")}@mau-${t}.example`,
    fullName: `${fakeName(rng).fullName} ${FAKE_MARK}`,
    branchIds,
  });
  return {
    id: id(t, "000"),
    subdomain: `mau-${t}`,
    name: `Trung tâm Mẫu ${T}`,
    primaryColor: color,
    branches: [
      { id: b1, code: "CS1", name: `Cơ sở 1 (Mẫu ${T})` },
      { id: b2, code: "CS2", name: `Cơ sở 2 (Mẫu ${T})` },
    ],
    users: [
      // Owners see all branches implicitly; no user_branch rows.
      user("101", "owner", []),
      user("102", "branch_manager", [b1]),
      user("103", "accountant", [b1, b2]),
      user("104", "hr", [b1, b2]),
      user("105", "sales", [b2]),
      user("106", "teacher", [b1, b2]),
    ],
  };
}

/** The two seed tenants for a seed value. Same seed, same data. */
export function buildSeedTenants(seed = DEFAULT_SEED): [SeedTenant, SeedTenant] {
  return [
    makeTenant(createRng(deriveSeed(seed, "tenant-a")), "a", "#1d4ed8"),
    makeTenant(createRng(deriveSeed(seed, "tenant-b")), "b", "#047857"),
  ];
}

export const SEED_TENANTS = buildSeedTenants();

/**
 * Sign-in password of every seeded staff user in the two fake centers (mau-a, mau-b), for
 * local development and e2e tests only. Obviously fake and public; never used for a real
 * center (real accounts get no password from the seed). Because it is public, the seed refuses
 * to run against a non-local database unless ALLOW_FAKE_SEED=1 (seed-guard.mts).
 */
export const SEED_PASSWORD = "MatKhauMau#2026";

/** Example tenant settings (non-commercial defaults from docs/decisions/defaults.md). */
export const SEED_SETTINGS: Record<string, unknown> = {
  "schedule.travel_buffer_minutes": 30,
  "care.quiet_hours": { start: "21:00", end: "07:00" },
};

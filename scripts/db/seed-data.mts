// Deterministic, obviously fake seed data for local development and the DB test suite.
// Never put real centers, people, phone numbers or prices here (public repository).
import type { StaffRole } from "../../src/db/schema";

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

function makeTenant(t: "a" | "b", color: string): SeedTenant {
  const T = t.toUpperCase();
  const b1 = id(t, "011");
  const b2 = id(t, "012");
  const user = (n: string, role: StaffRole, label: string, branchIds: string[]): SeedUser => ({
    id: id(t, n),
    role,
    email: `${role.replace("_", ".")}@mau-${t}.example`,
    fullName: `${label} Mẫu ${T}`,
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
      user("101", "owner", "Chủ trung tâm", []),
      user("102", "branch_manager", "Quản lý cơ sở", [b1]),
      user("103", "accountant", "Kế toán", [b1, b2]),
      user("104", "hr", "Nhân sự", [b1, b2]),
      user("105", "sales", "Tư vấn", [b2]),
      user("106", "teacher", "Giáo viên", [b1, b2]),
    ],
  };
}

export const SEED_TENANTS: [SeedTenant, SeedTenant] = [
  makeTenant("a", "#1d4ed8"),
  makeTenant("b", "#047857"),
];

/** Example tenant settings (non-commercial defaults from docs/decisions/defaults.md). */
export const SEED_SETTINGS: Record<string, unknown> = {
  "schedule.travel_buffer_minutes": 30,
  "care.quiet_hours": { start: "21:00", end: "07:00" },
};

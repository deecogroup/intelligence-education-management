// Shared by perf-seed.mts and perf-measure.mts (issue #501): the fake tenant's ids, the data sizes and the local-only guard.
import { FAKE_MARK } from "./seed-data.mts";
import { databaseHost, LOCAL_SEED_HOSTS } from "./seed-guard.mts";

export const PERF_TENANT = {
  id: "00000000-0000-4000-8000-00000000f501",
  subdomain: "perf-mau",
  name: "Trung tâm Hiệu năng (Mẫu)",
  branches: [
    { id: "00000000-0000-4000-8000-00000000f5b1", code: "PF1", name: "Cơ sở 1 (Mẫu)" },
    { id: "00000000-0000-4000-8000-00000000f5b2", code: "PF2", name: "Cơ sở 2 (Mẫu)" },
    { id: "00000000-0000-4000-8000-00000000f5b3", code: "PF3", name: "Cơ sở 3 (Mẫu)" },
  ],
  owner: { id: "00000000-0000-4000-8000-00000000f5a1", email: "chu.so.huu@perf-mau.example.test", fullName: `Chủ trung tâm ${FAKE_MARK}` },
  manager: { id: "00000000-0000-4000-8000-00000000f5a2", email: "quan.ly.cs1@perf-mau.example.test", fullName: `Quản lý cơ sở 1 ${FAKE_MARK}` },
} as const;

/** Sizes of the data set (pilot size, issue #501). */
export const PERF_SIZES = { leads: 5000, legacyStudents: 1000, leadConversion: 0.2, renewalShare: 0.75, leavers: 300 } as const;

/** Refuses anything but a local, non-production database. Names the host, never the URL (it holds a password). */
export function assertLocalOnly(url: string, env: Record<string, string | undefined> = process.env): void {
  if (env.NODE_ENV === "production") throw new Error("Refusing to run the performance seed with NODE_ENV=production.");
  let host: string;
  try {
    host = databaseHost(url, env.PGHOST);
  } catch {
    throw new Error("Refusing to run the performance seed: the database URL cannot be parsed.");
  }
  if (!(LOCAL_SEED_HOSTS as readonly string[]).includes(host)) {
    throw new Error(`Refusing to run the performance seed on database host "${host}": local databases only (${LOCAL_SEED_HOSTS.join(", ")} or a Unix socket). ALLOW_FAKE_SEED does not override this.`);
  }
}

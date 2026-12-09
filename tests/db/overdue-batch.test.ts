// getStudentsOverdue agrees with getStudentOverdue for every seed student of tenant A under each
// role, rejects more than 1000 unique ids, and the import repository chunks long lists (#267).
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { withTenant } from "@/db/tenant";
import { DbImportRepository } from "@/features/import/repository";
import { getStudentOverdue, getStudentsOverdue } from "@/modules/records/overdue";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const ROLES: StaffRole[] = ["owner", "branch_manager", "sales", "accountant", "teacher"];
const ctx = (role: StaffRole): RequestContext => {
  const u = A.users.find((x) => x.role === role)!;
  return { tenantId: A.id, userId: u.id, role, branchIds: role === "owner" ? A.branches.map((b) => b.id) : u.branchIds };
};
const ids = A.records.students.map((s) => s.id);

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 2 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
async function inRollback(c: RequestContext, fn: (tx: Tx) => Promise<void>): Promise<void> {
  await withTenant(
    c,
    async (tx) => {
      await fn(tx);
      throw new Rollback();
    },
    app.db,
  ).catch((e) => {
    if (!(e instanceof Rollback)) throw e;
  });
}

describe("getStudentsOverdue", () => {
  it("has students to compare", () => expect(ids.length).toBeGreaterThan(0));

  for (const role of ROLES) {
    it(`matches getStudentOverdue for every seed student as ${role}`, async () => {
      await inRollback(ctx(role), async (tx) => {
        const batch = await getStudentsOverdue(tx, [...ids, ...ids]);
        const diffs: string[] = [];
        for (const id of ids) {
          const one = await getStudentOverdue(tx, id);
          if (JSON.stringify(one ?? null) !== JSON.stringify(batch.get(id) ?? null)) diffs.push(id);
        }
        expect(diffs).toEqual([]);
      });
    });
  }

  it("counts duplicated ids once and rejects more than 1000 unique ids", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      const dup = Array.from({ length: 1500 }, () => ids[0]);
      await expect(getStudentsOverdue(tx, dup)).resolves.toBeInstanceOf(Map);
      const many = Array.from({ length: 1001 }, () => randomUUID());
      await expect(getStudentsOverdue(tx, many)).rejects.toBeInstanceOf(RangeError);
    });
  });

  it("DbImportRepository.overdueBlocking chunks a list of more than 1000 ids", async () => {
    await inRollback(ctx("owner"), async (tx) => {
      await tx.execute(sql`insert into tenant_setting (tenant_id, key, value) values (${A.id}, 'payments.overdue_blocks_enrolment', 'true'::jsonb)
                           on conflict (tenant_id, key) do update set value = excluded.value`);
      const many = [...ids, ...Array.from({ length: 2100 }, () => randomUUID())];
      const got = await new DbImportRepository(tx).overdueBlocking(A.id, many);
      const expected = await getStudentsOverdue(tx, ids);
      expect(new Map(got)).toEqual(new Map([...expected].map(([k, v]) => [k, v.overdueVnd])));
    });
  });
});

// Portal results service (issue #174, src/features/portal-results/service.ts) against the real
// database: a parent sees each own child's class tests newest first with decimal-comma scores,
// never a placement, never another family's child (not_found), a student account sees itself
// only, and nothing about who entered a result is in the view. Runs as the APP role in the
// anonymous context of a portal request, as the page does. Fixtures are written as the seed owner
// inside a rolled-back transaction.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type RequestContext, type UserContext } from "@/db/context";
import { setRequestContext, withTenant } from "@/db/tenant";
import { loadPortalResults } from "@/features/portal-results/service";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const ownerCtx = (): UserContext => {
  const u = A.users.find((x) => x.role === "owner")!;
  return { tenantId: A.id, userId: u.id, role: "owner", branchIds: A.branches.map((b) => b.id) };
};
const COURSE = A.records.courses.find((c) => c.branchIds.includes(B1))!;
const OWNER_ID = A.users.find((x) => x.role === "owner")!.id;

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

type Q = ReturnType<typeof sql>;
async function one<T>(tx: Tx, q: Q): Promise<T> {
  return ((await tx.execute(q)) as unknown as T[])[0];
}
class Rollback extends Error {}
async function inRolledBack(fn: (tx: Tx) => Promise<void>): Promise<void> {
  try {
    await withTenant(
      ownerCtx() as RequestContext,
      async (tx) => {
        await fn(tx);
        throw new Rollback();
      },
      app.db,
    );
  } catch (e) {
    if (!(e instanceof Rollback)) throw e;
  }
}
let phoneSeq = Math.floor(Math.random() * 400_000);
const newPhone = () => `0108${String(++phoneSeq).padStart(6, "0")}`;

async function fixture(tx: Tx) {
  await setRequestContext(tx, ownerCtx());
  const tag = `PRS-${randomUUID().slice(0, 6)}`;
  const cls = (
    await one<{ id: string }>(
      tx,
      sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
          values (${A.id}, ${B1}, ${COURSE.id}, ${tag}, ${`Lớp ${tag} (Mẫu)`}, '2020-01-01', 12, 'open') returning id`,
    )
  ).id;
  const student = async (name: string, phone?: string) =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth, phone, portal_access)
            values (${A.id}, ${B1}, ${`PRS-${randomUUID().slice(0, 8)}`}, 'enrolled', ${name},
                    ${phone ? sql`'2000-01-01'::date` : sql`(current_date - interval '10 years')::date`}, ${phone ?? null}, ${!!phone})
            returning id`,
      )
    ).id;
  const an = await student("Trần Văn An (Mẫu)");
  const binh = await student("Trần Thị Bình (Mẫu)");
  const cuong = await student("Đỗ Văn Cường Nhà Khác (Mẫu)");
  const dungPhone = newPhone();
  const dung = await student("Vũ Học Viên Dũng (Mẫu)", dungPhone);

  const guardianPhone = newPhone();
  const g = await one<{ id: string }>(
    tx,
    sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh Kết Quả (Mẫu)', ${guardianPhone}) returning id`,
  );
  for (const s of [an, binh]) {
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${s}, ${g.id}, 'father')`);
  }
  const ga = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${g.id}, ${guardianPhone}) returning id`,
  );
  for (const s of [an, binh]) {
    await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${ga.id}, ${s})`);
  }
  const sa = await one<{ id: string }>(
    tx,
    sql`insert into portal_account (tenant_id, kind, student_id, phone) values (${A.id}, 'student', ${dung}, ${dungPhone}) returning id`,
  );
  await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${sa.id}, ${dung})`);

  const sheet = async (kind: string, day: string, max: string, scale: string) =>
    (
      await one<{ id: string }>(
        tx,
        sql`insert into class_assessment (tenant_id, branch_id, class_id, kind, assessed_on, max_score, scale)
            values (${A.id}, ${B1}, ${cls}, ${kind}, ${day}::date, ${max}::numeric, ${scale}) returning id`,
      )
    ).id;
  const result = async (sheetId: string, studentId: string, score: string | null, level: string | null, comment: string | null) =>
    tx.execute(
      sql`insert into assessment (tenant_id, branch_id, student_id, kind, class_id, class_assessment_id, assessed_on, score, max_score, scale, level, teacher_comment, entered_by)
          select ca.tenant_id, ca.branch_id, ${studentId}, ca.kind, ca.class_id, ca.id, ca.assessed_on, ${score}::numeric, ca.max_score, ca.scale, ${level}, ${comment}, ${OWNER_ID}
            from class_assessment ca where ca.id = ${sheetId}`,
    );
  const mid = await sheet("mid_course", "2026-10-15", "10", "Thang điểm 10 (mẫu)");
  const end = await sheet("end_of_course", "2026-12-01", "100", "Thang điểm 100 (mẫu)");
  await result(mid, an, "7.5", null, "Tiến bộ đều (mẫu)");
  await result(end, an, "88.25", "Trung cấp 1", null);
  await result(mid, binh, "9", null, null);
  await result(mid, cuong, "5", null, "Nhận xét nhà khác (mẫu)");
  await result(mid, dung, "6.5", "Sơ cấp", "Bạn làm tốt (mẫu)");
  // A placement result: never shown to a family.
  await tx.execute(
    sql`insert into assessment (tenant_id, branch_id, student_id, kind, assessed_on, score, max_score, scale, level, teacher_comment, entered_by)
        values (${A.id}, ${B1}, ${an}, 'placement', '2026-09-01', 42.5, 60, 'Thang đầu vào (mẫu)', 'Đầu vào (mẫu)', 'Nhận xét đầu vào (mẫu)', ${OWNER_ID})`,
  );
  await setRequestContext(tx, anonymousContext(A.id));
  return { ga: ga.id, sa: sa.id, an, binh, cuong, dung };
}

const guardian = (f: { ga: string }) => ({ portalAccountId: f.ga, kind: "guardian" as const });

describe("loadPortalResults (#174)", () => {
  it("lists a child's class tests newest first, scores with the decimal comma, never a placement", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await loadPortalResults(tx, guardian(f), f.an);
      if (r.status !== "ok") throw new Error("not ok");
      expect(r.showSwitcher).toBe(true);
      expect(r.child?.studentId).toBe(f.an);
      expect(r.items).toHaveLength(2);
      expect(r.items[0]).toMatchObject({
        kind: "end_of_course",
        date: "2026-12-01",
        score: "88,25",
        maxScore: "100",
        scale: "Thang điểm 100 (mẫu)",
        level: "Trung cấp 1",
        comment: null,
      });
      expect(r.items[1]).toMatchObject({ kind: "mid_course", date: "2026-10-15", score: "7,5", maxScore: "10", comment: "Tiến bộ đều (mẫu)" });
      const text = JSON.stringify(r);
      expect(text).not.toContain("đầu vào");
      expect(text).not.toContain("nhà khác");
      expect(text).not.toContain(OWNER_ID);
    });
  });

  it("defaults to the first child and switches by ?child=", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const first = await loadPortalResults(tx, guardian(f), undefined);
      const second = await loadPortalResults(tx, guardian(f), f.binh);
      if (first.status !== "ok" || second.status !== "ok") throw new Error("not ok");
      // Children are ordered by name: Bình before An? "Trần Thị Bình" < "Trần Văn An".
      expect(first.child?.studentId).toBe(f.binh);
      expect(first.items).toHaveLength(1);
      expect(second.items[0]).toMatchObject({ score: "9", comment: null });
    });
  });

  it("another family's child, an unknown id and a malformed id are not_found", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      for (const id of [f.cuong, f.dung, randomUUID(), "khong-phai-ma"]) {
        expect(await loadPortalResults(tx, guardian(f), id)).toEqual({ status: "not_found" });
      }
      expect(await loadPortalResults(tx, guardian(f), [f.an, f.binh])).toEqual({ status: "not_found" });
    });
  });

  it("a student account sees its own results only", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      const r = await loadPortalResults(tx, { portalAccountId: f.sa, kind: "student" }, undefined);
      if (r.status !== "ok") throw new Error("not ok");
      expect(r.showSwitcher).toBe(false);
      expect(r.items).toHaveLength(1);
      expect(r.items[0]).toMatchObject({ score: "6,5", level: "Sơ cấp", comment: "Bạn làm tốt (mẫu)" });
      expect(await loadPortalResults(tx, { portalAccountId: f.sa, kind: "student" }, f.an)).toEqual({ status: "not_found" });
    });
  });

  it("a child with no class test has an empty list", async () => {
    await inRolledBack(async (tx) => {
      const f = await fixture(tx);
      await setRequestContext(tx, ownerCtx());
      await tx.execute(sql`delete from assessment where student_id = ${f.binh}`);
      await setRequestContext(tx, anonymousContext(A.id));
      const r = await loadPortalResults(tx, guardian(f), f.binh);
      if (r.status !== "ok") throw new Error("not ok");
      expect(r.items).toEqual([]);
    });
  });
});

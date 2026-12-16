// portalHomeworkDue (#377 item 1): the service reader behind the portal home's homework card. An
// exercise of a lesson older than the six newest, due this week, is listed (the old per-lesson
// lookup missed it); due_date is read as text; rows keep the database order. Fixtures are written
// as the seed owner inside a rolled-back transaction. The SQL rule itself is in portal-homework.test.ts.
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDb, type Db, type Tx } from "@/db/client";
import { anonymousContext, type UserContext } from "@/db/context";
import { setRequestContext, withTenant } from "@/db/tenant";
import { homeworkDueFromRows, weekEnd } from "@/features/portal-home/format";
import { portalHomeworkDue } from "@/features/portal-lessons/service";
import { todayIn } from "@/lib/format/date";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

const [A] = SEED_TENANTS;
const [B1] = A.branches.map((b) => b.id);
const COURSE = A.records.courses.find((c) => c.branchIds.includes(B1))!;
const owner = A.users.find((x) => x.role === "owner")!;
const ownerCtx: UserContext = { tenantId: A.id, userId: owner.id, role: "owner", branchIds: A.branches.map((b) => b.id) };
const TODAY = todayIn("Asia/Ho_Chi_Minh");
const day = (n: number) => new Date(Date.parse(`${TODAY}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

let app: { db: Db; close: () => Promise<void> };
beforeAll(() => {
  app = createDb(process.env.DATABASE_URL!, { max: 1 });
});
afterAll(async () => {
  await app?.close();
});

class Rollback extends Error {}
const one = async <T>(tx: Tx, q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];

describe("portalHomeworkDue", () => {
  it("lists an exercise of an older lesson due this week as text dates, in database order, for the family only", async () => {
    try {
      await withTenant(
        ownerCtx,
        async (tx) => {
          const tag = `PHS-${randomUUID().slice(0, 6)}`;
          const phone = `0109${String(Math.floor(Math.random() * 1_000_000)).padStart(6, "0")}`;
          const cls = await one<{ id: string }>(
            tx,
            sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
                values (${A.id}, ${B1}, ${COURSE.id}, ${tag}, ${`Lớp ${tag} (Mẫu)`}, ${day(-30)}::date, 12, 'open') returning id`,
          );
          const mk = async (name: string) =>
            (
              await one<{ id: string }>(
                tx,
                sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth)
                    values (${A.id}, ${B1}, ${`PHS-${randomUUID().slice(0, 8)}`}, 'enrolled', ${name}, (current_date - interval '10 years')::date) returning id`,
              )
            ).id;
          const child = await mk("Học viên Một (Mẫu)");
          const other = await mk("Học viên Hai (Mẫu)");
          for (const s of [child, other]) {
            const e = await one<{ id: string }>(
              tx,
              sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date) values (${A.id}, ${B1}, ${s}, ${COURSE.id}, ${day(-30)}::date) returning id`,
            );
            await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, tag)
                                 values (${A.id}, ${B1}, ${cls.id}, ${e.id}, ${s}, ${day(-30)}::date, 'regular')`);
          }
          const g = await one<{ id: string }>(tx, sql`insert into guardian (tenant_id, full_name, phone) values (${A.id}, 'Phụ Huynh (Mẫu)', ${phone}) returning id`);
          const acc = await one<{ id: string }>(tx, sql`insert into portal_account (tenant_id, kind, guardian_id, phone) values (${A.id}, 'guardian', ${g.id}, ${phone}) returning id`);
          await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${A.id}, ${child}, ${g.id}, 'mother')`);
          await tx.execute(sql`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${A.id}, ${acc.id}, ${child})`);
          // Eight lessons with reports; only the oldest and the newest have homework due this week.
          for (let i = 0; i < 8; i++) {
            const d = day(i - 8);
            const s = await one<{ id: string }>(
              tx,
              sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
                  values (${A.id}, ${B1}, ${cls.id}, ${i + 1}, ${`${d}T10:00:00+07:00`}::timestamptz, ${`${d}T10:30:00+07:00`}::timestamptz, 'taught') returning id`,
            );
            const r = await one<{ id: string }>(
              tx,
              sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, topic) values (${A.id}, ${B1}, ${s.id}, ${cls.id}, 'Chủ đề (mẫu)') returning id`,
            );
            const due = i === 0 ? day(5) : i === 7 ? day(2) : null;
            if (due)
              await tx.execute(sql`insert into exercise (tenant_id, branch_id, class_session_id, lesson_report_id, title, sort_order, due_date)
                                   values (${A.id}, ${B1}, ${s.id}, ${r.id}, ${i === 0 ? "Bài cũ (mẫu)" : "Bài mới (mẫu)"}, 1, ${due}::date)`);
          }
          await setRequestContext(tx, anonymousContext(A.id));
          const account = { portalAccountId: acc.id, kind: "guardian" as const };
          const rows = await portalHomeworkDue(tx, account, child, TODAY, weekEnd(TODAY));
          expect(rows.map((r) => [r.title, r.dueDate])).toEqual([
            ["Bài mới (mẫu)", day(2)],
            ["Bài cũ (mẫu)", day(5)],
          ]);
          expect(homeworkDueFromRows(rows, TODAY).map((h) => h.inDays)).toEqual([2, 5]);
          // A child of another family: nothing.
          expect(await portalHomeworkDue(tx, account, other, TODAY, weekEnd(TODAY))).toEqual([]);
          throw new Rollback();
        },
        app.db,
      );
    } catch (e) {
      if (!(e instanceof Rollback)) throw e;
    }
  });
});

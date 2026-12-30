// A made-up family of center A or B for the absence tests (#136): two parents, an enrolled child on a class roster
// with sessions today (begun), in 1 and in 3 days, a sibling who left and a classmate of another family.
import { randomInt, randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import type { RequestContext } from "@/db/context";
import type { StaffRole } from "@/db/schema";
import { setRequestContext } from "@/db/tenant";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

export type SeedTenant = (typeof SEED_TENANTS)[number];
export const [A, B] = SEED_TENANTS;
export const system = (t: SeedTenant = A): RequestContext => ({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) });
export const staff = (role: StaffRole, t: SeedTenant = A): RequestContext => ({
  tenantId: t.id,
  userId: t.users.find((u) => u.role === role)!.id,
  role,
  branchIds: t.branches.map((b) => b.id),
});

export async function rows<T>(tx: Tx, q: ReturnType<typeof sql>): Promise<T[]> {
  return (await tx.execute(q)) as unknown as T[];
}
export type Family = {
  /** The parent who writes, and the other parent of `an`. */
  guardian: string;
  other: string;
  /** Enrolled, on the class roster; and a sibling who left the center. */
  an: string;
  left: string;
  /** A classmate of another family. */
  stranger: string;
  branch: string;
  classId: string;
  today: string;
  sToday: string;
  s1: string;
  s3: string;
  roster: string;
};
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
let no = 0;

/** A family with sessions today (begun), in 1 and in 3 days. Leaves the system context. */
export async function family(tx: Tx, t: SeedTenant = A): Promise<Family> {
  await setRequestContext(tx, staff("owner", t));
  const id = async (q: ReturnType<typeof sql>) => (await rows<{ id: string }>(tx, q))[0].id;
  const [{ today, tz }] = await rows<{ today: string; tz: string }>(tx, sql`select (now() at time zone time_zone)::date::text as today, time_zone as tz from tenant`);
  const course = t.records.courses[0].id;
  const [{ branch }] = await rows<{ branch: string }>(tx, sql`select branch_id as branch from course_branch where course_id = ${course} order by 1 limit 1`);
  const tag = `AC-${++no}-${randomUUID().slice(0, 6)}`;
  const classId = await id(sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, status)
                               values (${t.id}, ${branch}, ${course}, ${tag}, ${`Lớp ${tag} (Mẫu)`}, '2020-01-01', 12, 'open') returning id`);
  const student = (name: string, status: string) =>
    id(sql`insert into student (tenant_id, branch_id, student_code, status, full_name, leaving_reason)
           values (${t.id}, ${branch}, ${`AC-${randomUUID().slice(0, 8)}`}, ${status}, ${name}, ${status === "left" ? "other" : null}) returning id`);
  const [an, left, stranger] = [await student("Nguyễn Văn An (Mẫu)", "enrolled"), await student("Nguyễn Thị Bình (Mẫu)", "left"), await student("Lê Văn Cường (Mẫu)", "enrolled")];
  let roster = "";
  for (const s of [stranger, an]) {
    const e = await id(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date) values (${t.id}, ${branch}, ${s}, ${course}, '2020-01-01') returning id`);
    roster = await id(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on) values (${t.id}, ${branch}, ${classId}, ${e}, ${s}, '2020-01-01') returning id`);
  }
  const parent = () => id(sql`insert into guardian (tenant_id, full_name, phone) values (${t.id}, 'Phụ huynh (Mẫu)', ${`0000${randomInt(100_000, 999_999)}`}) returning id`);
  const [guardian, other] = [await parent(), await parent()];
  for (const [s, g] of [[an, guardian], [an, other], [left, guardian]]) {
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship) values (${t.id}, ${s}, ${g}, 'mother')`);
  }
  const session = (seq: number, starts: ReturnType<typeof sql>) =>
    id(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, status)
           select ${t.id}, ${branch}, ${classId}, ${seq}, x.at, x.at + interval '90 minutes', 'scheduled' from (select ${starts} as at) x returning id`);
  const at10 = (n: number) => sql`(${addDays(today, n)}::date + time '10:00') at time zone ${tz}`;
  const sToday = await session(1, sql`greatest((${today}::date + time '00:00') at time zone ${tz}, now() - interval '1 minute')`);
  const [s1, s3] = [await session(2, at10(1)), await session(3, at10(3))];
  await setRequestContext(tx, system(t));
  return { guardian, other, an, left, stranger, branch, classId, today, sToday, s1, s3, roster };
}

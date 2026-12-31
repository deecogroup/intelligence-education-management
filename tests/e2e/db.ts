// Database access for end-to-end checks (audit entries) and clean-up of test data, as the APP
// role with the owner's context of a seed center: RLS applies as in the app. Uses DATABASE_URL from the
// environment or .env.local (playwright.config.ts loads it).
import { randomUUID } from "node:crypto";
import { hash } from "@node-rs/argon2";
import { sql } from "drizzle-orm";
import postgres from "postgres";
import { createDb } from "../../src/db/client";
import { anonymousContext } from "../../src/db/context";
import { generatePortalLinkToken, hashPortalLinkToken } from "../../src/lib/auth/portal/link-contract";
import { withTenant } from "../../src/db/tenant";
import { rewardReferralsTenant } from "../../src/jobs/referral-reward";
import { processInboundMessages, sweepAbsenceConversations } from "../../src/features/absence-messages/service";
import { createFakeAbsenceAi } from "../../src/lib/ai/absence/fake";
import { createFakeQueueChannel } from "../../src/lib/messaging/queue/channels";
import { deliverMessage } from "../../src/lib/messaging/queue/deliver";
import { enqueueMessage } from "../../src/lib/messaging/queue/enqueue";
import { auditEscalatedTasks, auditSyncedTasks, escalateOverdueFollowUps, syncOverdueFollowUpsFor } from "../../src/modules/records/overdue-sync";
import { SEED_TENANTS } from "../../scripts/db/seed-data.mts";

export const SEED = { A: SEED_TENANTS[0], B: SEED_TENANTS[1] };
export type SeedCenter = (typeof SEED_TENANTS)[number];

export const seedUser = (t: SeedCenter, role: string) => t.users.find((u) => u.role === role)!;

type Tx = Parameters<Parameters<typeof withTenant>[1]>[0];

/** Runs `fn` in the owner's context of a seed center, as the APP role (RLS applies). */
async function asOwner<T>(t: SeedCenter, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return asRole(t, "owner", fn);
}

/** Runs `fn` in the context of the seed center's first user of `role`, as the APP role (RLS applies). */
async function asRole<T>(t: SeedCenter, role: "owner" | "sales" | "accountant" | "branch_manager", fn: (tx: Tx) => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    const u = seedUser(t, role);
    return await withTenant({ tenantId: t.id, userId: u.id, role, branchIds: role === "owner" ? t.branches.map((b) => b.id) : u.branchIds }, fn, db);
  } finally {
    await close();
  }
}

/**
 * Runs `fn` as the database owner in one transaction with FORCE row-level security lifted on
 * `tables` (the app role may not delete money or audit rows, and the owner is subject to FORCE
 * RLS; no policy admits the delete). ALTER TABLE takes ACCESS EXCLUSIVE locks, so cleanups used
 * to deadlock with each other and with requests of the running app (issue #248: the victim was
 * sometimes the app's request, which then answered 500 to the test). Now the transaction never
 * WAITS for a table lock while holding another: it takes the advisory lock that serialises every
 * lifting transaction, then all its tables in one LOCK ... NOWAIT statement. When the app
 * is using any of them the statement fails at once, the transaction rolls back and is retried
 * after a short random pause. Holding every lock and waiting for none, it cannot be part of a
 * deadlock cycle; requests of the app that meet its locks just wait for its commit.
 *
 * Exception: with `options.renewalSyncOf` the transaction first WAITS (pg_advisory_xact_lock, not a
 * try-lock) for the renewal_sync advisory lock of that tenant (RENEWAL_SYNC_LOCK), so it does not
 * overlap a running renewal sync. That wait comes before any table lock, so it holds nothing a
 * sync needs while it waits; a sync that holds the lock and wants the renewal table is waited
 * for, never deadlocked with. lock_timeout (5 s) still bounds every wait.
 *
 * What prevents the race with the app and other workers is the pair of table locks (LOCK ... NOWAIT on every lifted
 * table, held to commit) and the single transaction: nothing else can write those tables between the deletes.
 *
 * `options.moneyLocksOf` additionally follows the money-lock protocol of the app: it waits for the per-enrolment
 * advisory locks 'payment_schedule:<tenant>:<enrolment>' (before any table lock, in id order). The daily overdue sync
 * try-locks each enrolment it would give a task to and skips a locked one, so it never opens a task for an
 * enrolment this transaction is removing (#595, follow_up_task_enrolment_fk).
 */
async function withRlsLifted<T>(
  ownerUrl: string,
  tables: string[],
  fn: (q: postgres.TransactionSql) => Promise<T>,
  options: { renewalSyncOf?: string; moneyLocksOf?: { tenantId: string; enrolmentIds: string[] } } = {},
): Promise<T> {
  const ordered = [...new Set(tables)].sort();
  const s = postgres(ownerUrl, { max: 1, onnotice: () => {} });
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        return (await s.begin(async (q) => {
          // Row locks (another transaction updating a row being removed) are the only thing left to wait for.
          await q.unsafe("set local lock_timeout = '5s'");
          await q`select pg_advisory_xact_lock(hashtext('iem-e2e-rls-lift'))`;
          // Before any table lock (a sync holding this lock needs the renewal table: taking it after
          // `lock table` would deadlock). See RENEWAL_SYNC_LOCK.
          if (options.renewalSyncOf) await q`select pg_advisory_xact_lock(hashtextextended(${RENEWAL_SYNC_LOCK + options.renewalSyncOf}, 0))`;
          // Same rule for the money locks (#595): waited for before any table lock, in id order, so the overdue sync
          // (which only try-locks them and skips a locked enrolment) cannot open a task for an enrolment being removed.
          if (options.moneyLocksOf) {
            for (const id of [...new Set(options.moneyLocksOf.enrolmentIds.map((e) => e.toLowerCase()))].sort()) {
              await q`select pg_advisory_xact_lock(hashtextextended(${`payment_schedule:${options.moneyLocksOf.tenantId}:${id}`}, 0))`;
            }
          }
          if (ordered.length > 0) await q.unsafe(`lock table ${ordered.join(", ")} in access exclusive mode nowait`);
          for (const table of ordered) await q.unsafe(`alter table ${table} no force row level security`);
          const result = await fn(q);
          for (const table of ordered) await q.unsafe(`alter table ${table} force row level security`);
          return result;
        })) as T;
      } catch (e) {
        const code = (e as { code?: string }).code;
        // 55P03: a table (or row) is in use; 40P01: deadlock on a row. Try again.
        if ((code === "40P01" || code === "55P03") && attempt < 60) {
          await new Promise((r) => setTimeout(r, 30 + Math.floor(Math.random() * 120)));
          continue;
        }
        throw e;
      }
    }
  } finally {
    await s.end();
  }
}

/**
 * A class test sheet of `classId` made as the owner (no audit entry: plain insert), for the isolation suite (#173).
 * Idempotent: one sheet with a fixed scale label per class, found again by later runs. Returns its id.
 */
export async function ensureAssessmentSheetFixture(t: SeedCenter, classId: string): Promise<string> {
  const label = "Thang điểm cô lập (mẫu)";
  return asOwner(t, async (tx) => {
    const found = (await tx.execute(sql`select id from class_assessment where tenant_id = ${t.id} and class_id = ${classId} and scale = ${label} limit 1`)) as unknown as { id: string }[];
    if (found[0]) return found[0].id;
    const [row] = (await tx.execute(
      sql`insert into class_assessment (tenant_id, branch_id, class_id, kind, assessed_on, max_score, scale)
          select ${t.id}, c.branch_id, c.id, 'mid_course', '2026-11-20', 10, ${label} from class c where c.tenant_id = ${t.id} and c.id = ${classId} returning id`,
    )) as unknown as { id: string }[];
    return row.id;
  });
}

/** A class test sheet of `classId` made as the owner, with its own label (#173 end-to-end tests). Removed with deleteRosterFixture. */
export async function insertAssessmentSheet(t: SeedCenter, classId: string, input: { scale: string; kind?: "mid_course" | "end_of_course"; day: string; maxScore?: number }): Promise<string> {
  return asOwner(t, async (tx) => {
    const [row] = (await tx.execute(
      sql`insert into class_assessment (tenant_id, branch_id, class_id, kind, assessed_on, max_score, scale)
          select ${t.id}, c.branch_id, c.id, ${input.kind ?? "mid_course"}, ${input.day}::date, ${input.maxScore ?? 10}, ${input.scale} from class c where c.tenant_id = ${t.id} and c.id = ${classId} returning id`,
    )) as unknown as { id: string }[];
    return row.id;
  });
}

/** A result on a sheet, as the owner (copies the sheet's class, branch, kind, day, top score and scale), for end-to-end checks (#173). */
export async function insertAssessmentResult(t: SeedCenter, sheetId: string, studentId: string, input: { score: string; level?: string; comment?: string }): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(
      sql`insert into assessment (tenant_id, branch_id, student_id, kind, class_id, class_assessment_id, assessed_on, score, max_score, scale, level, teacher_comment)
          select ca.tenant_id, ca.branch_id, ${studentId}, ca.kind, ca.class_id, ca.id, ca.assessed_on, ${input.score}::numeric, ca.max_score, ca.scale, ${input.level ?? null}, ${input.comment ?? null}
            from class_assessment ca where ca.tenant_id = ${t.id} and ca.id = ${sheetId}`,
    );
  });
}

/** What the database holds for a sheet: its row and its results, as the owner (#173 end-to-end checks). */
export async function assessmentSheetOf(t: SeedCenter, sheetId: string): Promise<{ kind: string; assessedOn: string; maxScore: string; scale: string; results: { studentId: string; score: string | null; level: string | null; comment: string | null }[] } | null> {
  return asOwner(t, async (tx) => {
    const [s] = (await tx.execute(
      sql`select kind, assessed_on::text as "assessedOn", max_score::text as "maxScore", scale from class_assessment where tenant_id = ${t.id} and id = ${sheetId}`,
    )) as unknown as { kind: string; assessedOn: string; maxScore: string; scale: string }[];
    if (!s) return null;
    const results = (await tx.execute(
      sql`select student_id as "studentId", score::text as score, level, teacher_comment as comment from assessment where tenant_id = ${t.id} and class_assessment_id = ${sheetId} order by student_id`,
    )) as unknown as { studentId: string; score: string | null; level: string | null; comment: string | null }[];
    return { ...s, results };
  });
}

/** The sheets of a class, newest first (#173 end-to-end checks). */
export async function assessmentSheetsOfClass(t: SeedCenter, classId: string): Promise<{ id: string; kind: string; scale: string }[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select id, kind, scale from class_assessment where tenant_id = ${t.id} and class_id = ${classId} order by created_at desc`)) as unknown as { id: string; kind: string; scale: string }[],
  );
}

export type DeniedEntry = {
  branch_id: string | null;
  actor_user_id: string | null;
  entity_type: string;
  data: { permission?: string; role?: string } | null;
};

/** `permission.denied` entries of a user since `since`, newest first. */
export async function deniedEntriesOf(t: SeedCenter, userId: string, since: Date): Promise<DeniedEntry[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select branch_id, actor_user_id, entity_type, data from audit_log
      where action = 'permission.denied' and actor_user_id = ${userId} and occurred_at >= ${since.toISOString()}::timestamptz
      order by occurred_at desc`)) as unknown as DeniedEntry[],
  );
}

/**
 * A user agent unique to one test or one request. The app stores the user agent on every
 * audit entry, so entries can be attributed to exactly the requests that sent it: parallel
 * tests (phone and desktop projects, other specs signing in as the same seed user) can never
 * satisfy each other's audit checks. Letters only, so the audit's personal-data filter keeps it.
 */
export function auditMarker(): string {
  const letters = Array.from({ length: 16 }, () => String.fromCharCode(97 + Math.floor(Math.random() * 26))).join("");
  return `iem-e2e-audit-${letters}`;
}

export type TaggedDeniedEntry = DeniedEntry & { id: string; user_agent: string | null };

/** `permission.denied` entries of `userId` sent with user agent `userAgent` (auditMarker()), oldest first. */
export async function deniedEntriesTagged(t: SeedCenter, userId: string, userAgent: string): Promise<TaggedDeniedEntry[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select id::text, branch_id, actor_user_id, entity_type, data, user_agent from audit_log
      where action = 'permission.denied' and actor_user_id = ${userId} and user_agent = ${userAgent}
      order by id`)) as unknown as TaggedDeniedEntry[],
  );
}

/** Entries in `after` whose id is not in `before`. */
export function newEntries<T extends { id: string }>(before: T[], after: T[]): T[] {
  const seen = new Set(before.map((e) => e.id));
  return after.filter((e) => !seen.has(e.id));
}

/** The id of the center's seeded data export (#181; a failed one, see scripts/db/seed-lib.mts), read as its owner. */
export async function seedDataExportId(t: SeedCenter): Promise<string> {
  const rows = await asOwner(t, async (tx) => (await tx.execute(sql`select id from data_export where tenant_id = ${t.id} order by created_at, id limit 1`)) as unknown as { id: string }[]);
  if (rows.length !== 1) throw new Error(`no seeded data export for ${t.name}`);
  return rows[0].id;
}

/** Removes courses an end-to-end test created (exact names), with their offers and fees, as the owner. */
export async function deleteCoursesNamed(t: SeedCenter, names: string[]): Promise<void> {
  if (names.length === 0) return;
  await asOwner(t, async (tx) => {
    for (const name of names) {
      const ids = sql`(select id from course where tenant_id = ${t.id} and name = ${name})`;
      await tx.execute(sql`delete from course_fee where course_id in ${ids}`);
      await tx.execute(sql`delete from course_branch where course_id in ${ids}`);
      await tx.execute(sql`delete from course where tenant_id = ${t.id} and name = ${name}`);
    }
  });
}

/** Removes enrolments an end-to-end import created (one student, one start date), with their prices, as the owner. */
export async function deleteEnrolmentsOf(t: SeedCenter, studentId: string, startDate: string): Promise<void> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for clean-up (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    const owner = seedUser(t, "owner");
    await withTenant({ tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) }, async (tx) => {
      // Prices go with their enrolment (cascade); import rows keep their history (enrolment_id set to null).
      await tx.execute(sql`delete from enrolment where tenant_id = ${t.id} and student_id = ${studentId} and start_date = ${startDate}::date`);
    }, db);
  } finally {
    await close();
  }
}

export type AuditEntry = { action: string; entity_type: string; entity_id: string | null; branch_id: string | null; data: Record<string, unknown> | null };

/** Audit entries with `action` written by a user since `since`, newest first. */
export async function auditEntriesOf(t: SeedCenter, userId: string, action: string, since: Date): Promise<AuditEntry[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select action, entity_type, entity_id, branch_id, data from audit_log
      where action = ${action} and actor_user_id = ${userId} and occurred_at >= ${since.toISOString()}::timestamptz
      order by occurred_at desc`)) as unknown as AuditEntry[],
  );
}

/** Adds a room of a branch (fixture; use an "E2E-" name so the tests that pick the first free room skip it; remove with deleteRoomsNamed once nothing uses it). Returns its id. */
export async function insertRoomFixture(t: SeedCenter, input: { branchId: string; name: string; capacity?: number }): Promise<string> {
  return asOwner(t, async (tx) => {
    const [row] = (await tx.execute(
      sql`insert into room (tenant_id, branch_id, name, capacity) values (${t.id}, ${input.branchId}, ${input.name}, ${input.capacity ?? 12}) returning id::text`,
    )) as unknown as { id: string }[];
    return row.id;
  });
}

/** Removes rooms an end-to-end test created (exact names; unused rooms only). */
export async function deleteRoomsNamed(t: SeedCenter, names: string[]): Promise<void> {
  if (names.length === 0) return;
  await asOwner(t, async (tx) => {
    for (const name of names) await tx.execute(sql`delete from room where tenant_id = ${t.id} and name = ${name}`);
  });
}

/** Removes closures an end-to-end test created: by exact name, or EVERY closure (center-wide and branch) starting in `years`; pass only far-future test years. */
export async function deleteHolidays(t: SeedCenter, opts: { names?: string[]; years?: number[] }): Promise<void> {
  await asOwner(t, async (tx) => {
    for (const name of opts.names ?? []) await tx.execute(sql`delete from holiday where tenant_id = ${t.id} and name = ${name}`);
    for (const y of opts.years ?? []) {
      await tx.execute(sql`delete from holiday where tenant_id = ${t.id} and start_date between ${`${y}-01-01`}::date and ${`${y}-12-31`}::date`);
    }
  });
}

/** Adds a closure (fixture for an end-to-end test; remove with deleteHolidays, far-future years only). */
export async function insertHoliday(t: SeedCenter, input: { name: string; branchId: string | null; startDate: string; endDate?: string }): Promise<void> {
  await asOwner(t, (tx) =>
    tx.execute(sql`insert into holiday (tenant_id, branch_id, name, start_date, end_date)
      values (${t.id}, ${input.branchId}, ${input.name}, ${input.startDate}, ${input.endDate ?? input.startDate})`),
  );
}

/** Adds a teacher profile without a login (fixture for an end-to-end test; remove with deleteTeachersNamed). */
export async function insertTeacher(t: SeedCenter, input: { fullName: string; homeBranchId: string; branchIds: string[] }): Promise<void> {
  await asOwner(t, async (tx) => {
    const [row] = (await tx.execute(
      sql`insert into teacher (tenant_id, full_name, home_branch_id, employment_type) values (${t.id}, ${input.fullName}, ${input.homeBranchId}, 'part_time') returning id`,
    )) as unknown as { id: string }[];
    for (const b of new Set([input.homeBranchId, ...input.branchIds])) {
      await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${t.id}, ${row.id}, ${b})`);
    }
  });
}

/** Removes teacher profiles an end-to-end test created (exact names; profiles without classes). */
export async function deleteTeachersNamed(t: SeedCenter, names: string[]): Promise<void> {
  if (names.length === 0) return;
  await asOwner(t, async (tx) => {
    for (const name of names) {
      const ids = sql`(select id from teacher where tenant_id = ${t.id} and full_name = ${name})`;
      await tx.execute(sql`delete from teacher_branch where teacher_id in ${ids}`);
      await tx.execute(sql`delete from teacher where tenant_id = ${t.id} and full_name = ${name}`);
    }
  });
}

/** Sets the phone and email of a teacher profile made by insertTeacher (#177; teacher_contact, removed with the profile). */
export async function insertTeacherContact(t: SeedCenter, fullName: string, contact: { phone?: string | null; email?: string | null }): Promise<void> {
  await asOwner(t, (tx) =>
    tx.execute(sql`insert into teacher_contact (tenant_id, teacher_id, phone, email)
      select ${t.id}, id, ${contact.phone ?? null}, ${contact.email ?? null} from teacher where tenant_id = ${t.id} and full_name = ${fullName}`),
  );
}

/** What is stored for a teacher by name: the contact and the names of the branches they teach at (#177). */
export async function teacherRecordOf(t: SeedCenter, fullName: string): Promise<{ phone: string | null; email: string | null; branches: string[]; count: number }> {
  return asOwner(t, async (tx) => {
    const rows = (await tx.execute(
      sql`select tc.phone, tc.email, coalesce(array_agg(b.name order by b.name) filter (where b.name is not null), '{}') as branches
          from teacher te
          left join teacher_contact tc on tc.tenant_id = te.tenant_id and tc.teacher_id = te.id
          left join teacher_branch tb on tb.tenant_id = te.tenant_id and tb.teacher_id = te.id
          left join branch b on b.tenant_id = tb.tenant_id and b.id = tb.branch_id
          where te.tenant_id = ${t.id} and te.full_name = ${fullName}
          group by te.id, tc.phone, tc.email`,
    )) as unknown as { phone: string | null; email: string | null; branches: string[] }[];
    return { phone: rows[0]?.phone ?? null, email: rows[0]?.email ?? null, branches: rows[0]?.branches ?? [], count: rows.length };
  });
}

/** The id of the room with this exact name (fixture lookup). */
export async function roomIdNamed(t: SeedCenter, name: string): Promise<string> {
  return asOwner(t, async (tx) => {
    const rows = (await tx.execute(sql`select id::text from room where tenant_id = ${t.id} and name = ${name}`)) as unknown as { id: string }[];
    if (rows.length !== 1) throw new Error(`expected one room named ${name}, found ${rows.length}`);
    return rows[0].id;
  });
}

/** Books a room for an hour on the given day (fixture: "something used the room since the import"; remove with deleteRoomBookings). */
export async function insertRoomBooking(t: SeedCenter, input: { roomId: string; branchId: string; startsAt: string }): Promise<void> {
  await asOwner(t, (tx) =>
    tx.execute(sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count, status)
      values (${t.id}, ${input.branchId}, ${input.roomId}, ${input.startsAt}::timestamptz, ${input.startsAt}::timestamptz + interval '1 hour', 'meeting', 1, 'booked')`),
  );
}

/** Removes the bookings of rooms with these exact names (fixture clean-up). */
export async function deleteRoomBookings(t: SeedCenter, roomNames: string[]): Promise<void> {
  if (roomNames.length === 0) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove room bookings (see .env.example)");
  await withRlsLifted(ownerUrl, ["room", "room_booking"], async (q) => {
    for (const name of roomNames) await q`delete from room_booking where tenant_id = ${t.id} and room_id in (select id from room where tenant_id = ${t.id} and name = ${name})`;
  });
}

/** Removes classes an end-to-end test created (exact codes; their patterns go with them). */
export async function deleteClassesCoded(t: SeedCenter, codes: string[]): Promise<void> {
  if (codes.length === 0) return;
  await asOwner(t, async (tx) => {
    for (const code of codes) await tx.execute(sql`delete from class where tenant_id = ${t.id} and code = ${code}`);
  });
}

/** Removes classes whose code starts with `prefix` (leftovers of a killed run; the prefix must not contain % or _). */
export async function deleteClassesCodedLike(t: SeedCenter, prefix: string): Promise<void> {
  if (!/^[A-Za-z0-9-]+$/.test(prefix)) throw new Error("deleteClassesCodedLike: the prefix may hold only letters, digits and hyphens");
  await asOwner(t, async (tx) => {
    await tx.execute(sql`delete from class where tenant_id = ${t.id} and code like ${`${prefix}%`}`);
  });
}

export type RosterFixture = { classId: string; roomId: string; students: { id: string; enrolmentId: string; fullName: string; code: string }[] };

/**
 * Class roster fixture (issue #39): a room and an open class of `courseId` at `branchId`
 * (class teacher `teacherId`, started on `startDate`), and fake students with an active
 * enrolment in that course; the first `placed` of them already on the roster from the start
 * date. Remove with deleteRosterFixture.
 */
export async function insertRosterFixture(
  t: SeedCenter,
  input: { code: string; branchId: string; courseId: string; teacherId: string; startDate: string; max: number; roomCapacity: number; names: string[]; placed?: number },
): Promise<RosterFixture> {
  return asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    const room = await one<{ id: string }>(
      sql`insert into room (tenant_id, branch_id, name, capacity) values (${t.id}, ${input.branchId}, ${`Phòng ${input.code}`}, ${input.roomCapacity}) returning id`,
    );
    const cls = await one<{ id: string }>(
      sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, status)
          values (${t.id}, ${input.branchId}, ${input.courseId}, ${input.code}, ${`Lớp ${input.code} (Mẫu)`}, ${input.teacherId}, ${room.id},
                  ${input.startDate}, ${input.max}, 'open') returning id`,
    );
    const students: RosterFixture["students"] = [];
    for (const [i, fullName] of input.names.entries()) {
      const code = `${input.code}-${i + 1}`.slice(0, 40);
      const s = await one<{ id: string }>(
        sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${t.id}, ${input.branchId}, ${code}, ${fullName}) returning id`,
      );
      const e = await one<{ id: string }>(
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date) values (${t.id}, ${input.branchId}, ${s.id}, ${input.courseId}, ${input.startDate}) returning id`,
      );
      if (i < (input.placed ?? 0)) {
        await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
          values (${t.id}, ${input.branchId}, ${cls.id}, ${e.id}, ${s.id}, ${input.startDate})`);
      }
      students.push({ id: s.id, enrolmentId: e.id, fullName, code });
    }
    return { classId: cls.id, roomId: room.id, students };
  });
}

/**
 * Removes a roster fixture: its roster rows, class, room, enrolments and students, and the
 * class.student_* audit entries the flows wrote for it (committed entries would block the
 * migration rollback tests). The audit entries are removed as the database owner with FORCE
 * RLS lifted inside one transaction (as the DB race test and session generation do), scoped
 * by tenant, action and class.
 */
export async function deleteRosterFixture(t: SeedCenter, f: RosterFixture | undefined): Promise<void> {
  if (!f) return;
  await deleteMessagesOf(t, f.students.map((s) => s.id));
  await deleteMakeupRowsOf(t, f.classId, f.students.map((s) => s.id));
  await asOwner(t, async (tx) => {
    // Attendance taken in the tests (#41) blocks deleting the roster rows and sessions, and so
    // do lesson reports (#92).
    await tx.execute(sql`delete from exercise where class_session_id in (select id from class_session where class_id = ${f.classId})`);
    await tx.execute(sql`delete from lesson_report where class_id = ${f.classId}`);
    await tx.execute(sql`delete from attendance where class_id = ${f.classId}`);
    // Class tests (#173): the results, then the sheets (a sheet with results cannot be deleted).
    await tx.execute(sql`delete from assessment where class_id = ${f.classId}`);
    await tx.execute(sql`delete from class_assessment where class_id = ${f.classId}`);
    await tx.execute(sql`delete from class_enrolment where class_id = ${f.classId}`);
    await tx.execute(sql`delete from class where id = ${f.classId}`);
    await tx.execute(sql`delete from room where id = ${f.roomId}`);
    for (const s of f.students) {
      await tx.execute(sql`delete from enrolment where id = ${s.enrolmentId}`);
      await tx.execute(sql`delete from student where id = ${s.id}`);
    }
  });
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove the roster fixture's audit entries (see .env.example)");
  await withRlsLifted(ownerUrl, ["audit_log"], async (q) => {
      await q`delete from audit_log where tenant_id = ${t.id} and action in ('class.student_added', 'class.student_updated', 'class.student_removed')
        and entity_type = 'class_enrolment' and data->>'classId' = ${f.classId}`;
      // Clash overrides when students are added (#604) are about the class.
      await q`delete from audit_log where tenant_id = ${t.id} and action = 'class.clash_overridden' and entity_id = ${f.classId}`;
      // Moves of a student between classes (#144) name both classes.
      await q`delete from audit_log where tenant_id = ${t.id} and action = 'class.student_moved'
        and (data->>'fromClassId' = ${f.classId} or data->>'toClassId' = ${f.classId})`;
      await q`delete from audit_log where tenant_id = ${t.id} and action in ('attendance.recorded', 'attendance.corrected')
        and data->>'classId' = ${f.classId}`;
      await q`delete from audit_log where tenant_id = ${t.id} and action in ('lesson_report.saved', 'lesson_report.corrected')
        and data->>'classId' = ${f.classId}`;
      // Class tests (#173): the migration rollback test refuses while a class_assessment.* entry exists.
      await q`delete from audit_log where tenant_id = ${t.id} and action like 'class_assessment.%' and data->>'classId' = ${f.classId}`;
  });
}

/**
 * Clash fixture for adding students (#604): `target` gets two sessions on local `day` and 7 days later
 * (`from`-`to`, default 18:00-19:30), and `other` (a roster fixture of another course, no students of
 * its own) gets a session overlapping the first, with `student` placed in it through a second
 * enrolment. Returns `other` with that enrolment listed as a pseudo student (random id, so the real
 * student is left to the target's fixture), so deleteRosterFixture(other) removes it; delete `other`
 * before `target`.
 */
export async function insertRosterClashFixture(
  t: SeedCenter,
  input: { target: RosterFixture; other: RosterFixture; student: RosterFixture["students"][number]; otherCourseId: string; day: string; from?: string; to?: string; otherFrom?: string; otherTo?: string },
): Promise<RosterFixture> {
  return asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    const session = (classId: string, no: number, day: string, from: string, to: string) =>
      tx.execute(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at)
        select ${t.id}, c.branch_id, c.id, ${no}, (${day}::date + ${from}::time) at time zone 'Asia/Ho_Chi_Minh', (${day}::date + ${to}::time) at time zone 'Asia/Ho_Chi_Minh'
          from class c where c.id = ${classId}`);
    const later = new Date(`${input.day}T12:00:00Z`);
    later.setUTCDate(later.getUTCDate() + 7);
    await session(input.target.classId, 1, input.day, input.from ?? "18:00", input.to ?? "19:30");
    await session(input.target.classId, 2, later.toISOString().slice(0, 10), input.from ?? "18:00", input.to ?? "19:30");
    await session(input.other.classId, 1, input.day, input.otherFrom ?? "18:30", input.otherTo ?? "20:00");
    const e2 = await one<{ id: string }>(
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date) values (${t.id}, (select branch_id from class where id = ${input.other.classId}), ${input.student.id}, ${input.otherCourseId}, '2026-11-01') returning id`,
    );
    await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
      values (${t.id}, (select branch_id from class where id = ${input.other.classId}), ${input.other.classId}, ${e2.id}, ${input.student.id}, '2026-11-02')`);
    return { ...input.other, students: [{ id: randomUUID(), enrolmentId: e2.id, fullName: input.student.fullName, code: input.student.code }] };
  });
}

export type WaitingFixture = { classId: string; roomId: string; code: string; students: { id: string; fullName: string; code: string }[] };

/**
 * Waiting list fixture (issue #145): a planned class without teacher, room or sessions (weekly
 * pattern on the weekday of `startDate`, 18:00-19:30 unless given), a spare room at the branch for the opening, and
 * fake leads (status lead, no enrolment). Remove with deleteWaitingFixture.
 */
export async function insertWaitingFixture(
  t: SeedCenter,
  input: { code: string; branchId: string; courseId: string; startDate: string; startTime?: string; endTime?: string; min: number | null; max: number; names: string[] },
): Promise<WaitingFixture> {
  return asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    const room = await one<{ id: string }>(sql`insert into room (tenant_id, branch_id, name, capacity) values (${t.id}, ${input.branchId}, ${`Phòng ${input.code}`}, 12) returning id`);
    const cls = await one<{ id: string }>(
      sql`insert into class (tenant_id, branch_id, course_id, code, name, start_date, max_students, min_students, status)
          values (${t.id}, ${input.branchId}, ${input.courseId}, ${input.code}, ${`Lớp ${input.code} (Mẫu)`}, ${input.startDate}, ${input.max}, ${input.min}, 'planned') returning id`,
    );
    const weekday = new Date(`${input.startDate}T12:00:00Z`).getUTCDay() || 7;
    await tx.execute(sql`insert into class_pattern (tenant_id, branch_id, class_id, weekday, start_time, end_time, time_zone)
      values (${t.id}, ${input.branchId}, ${cls.id}, ${weekday}, ${input.startTime ?? "18:00"}, ${input.endTime ?? "19:30"}, 'Asia/Ho_Chi_Minh')`);
    const students: WaitingFixture["students"] = [];
    for (const [i, fullName] of input.names.entries()) {
      const code = `${input.code}-${i + 1}`.slice(0, 40);
      const s = await one<{ id: string }>(sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${t.id}, ${input.branchId}, ${code}, ${fullName}) returning id`);
      students.push({ id: s.id, fullName, code });
    }
    return { classId: cls.id, roomId: room.id, code: input.code, students };
  });
}

/**
 * Removes a waiting list fixture: entries, roster rows, sessions, class, room and students, and the
 * notifications and audit entries the flows wrote for the class (committed entries would block the
 * migration rollback tests): as the database owner with FORCE RLS lifted, scoped by tenant and class.
 */
export async function deleteWaitingFixture(t: SeedCenter, f: WaitingFixture | undefined): Promise<void> {
  if (!f) return;
  await asOwner(t, async (tx) => {
    await tx.execute(sql`delete from waiting_list_entry where class_id = ${f.classId}`);
    await tx.execute(sql`delete from class_enrolment where class_id = ${f.classId}`);
    await tx.execute(sql`delete from class where id = ${f.classId}`);
    await tx.execute(sql`delete from room where id = ${f.roomId}`);
    for (const s of f.students) await tx.execute(sql`delete from student where id = ${s.id}`);
  });
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove the waiting list fixture's audit entries (see .env.example)");
  await withRlsLifted(ownerUrl, ["audit_log", "notification"], async (q) => {
    await q`delete from notification where tenant_id = ${t.id} and entity_type = 'class' and entity_id = ${f.classId}`;
    await q`delete from audit_log where tenant_id = ${t.id} and action like 'waiting_list.%' and data->>'classId' = ${f.classId}`;
    await q`delete from audit_log where tenant_id = ${t.id} and action in ('class.opening_confirmed', 'class.sessions_generated', 'class.clash_overridden') and entity_id = ${f.classId}`;
  });
}

/** Adds a course offered at one branch, with no syllabus, for a syllabus import test (#91). Returns its id. */
export async function insertCourse(t: SeedCenter, input: { name: string; branchId: string }): Promise<string> {
  return asOwner(t, async (tx) => {
    const [c] = (await tx.execute(
      sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes)
          values (${t.id}, ${input.name}, 'sessions', 12, 90) returning id`,
    )) as unknown as { id: string }[];
    await tx.execute(sql`insert into course_branch (tenant_id, course_id, branch_id) values (${t.id}, ${c.id}, ${input.branchId})`);
    return c.id;
  });
}

/** Removes a course made by insertCourse() with its syllabus, its import jobs and the saved syllabus mappings. */
export async function deleteSyllabusImportCourse(t: SeedCenter, courseId: string | undefined): Promise<void> {
  if (!courseId) return;
  await asOwner(t, async (tx) => {
    await tx.execute(sql`delete from import_job where tenant_id = ${t.id} and course_id = ${courseId}`);
    await tx.execute(sql`delete from import_mapping where tenant_id = ${t.id} and kind = 'syllabus'`);
    await tx.execute(sql`delete from syllabus where tenant_id = ${t.id} and course_id = ${courseId}`);
    await tx.execute(sql`delete from course_branch where course_id = ${courseId}`);
    await tx.execute(sql`delete from course where tenant_id = ${t.id} and id = ${courseId}`);
  });
}

/**
 * Teacher timetable fixture (issue #40): a roster fixture (see insertRosterFixture, every student
 * placed) whose class has the given sessions (UTC instants, numbered in order). Remove with
 * deleteRosterFixture (the sessions go with the class).
 */
export async function insertTimetableFixture(
  t: SeedCenter,
  input: { code: string; branchId: string; courseId: string; teacherId: string; startDate: string; names: string[]; sessions: { startsAt: Date; endsAt: Date; status?: "scheduled" | "cancelled" }[] },
): Promise<RosterFixture & { sessionIds: string[] }> {
  const f = await insertRosterFixture(t, { ...input, max: 12, roomCapacity: 12, placed: input.names.length });
  const sessionIds = await asOwner(t, async (tx) => {
    const ids: string[] = [];
    for (const [i, s] of input.sessions.entries()) {
      const [row] = (await tx.execute(
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, status)
            values (${t.id}, ${input.branchId}, ${f.classId}, ${i + 1}, ${s.startsAt.toISOString()}, ${s.endsAt.toISOString()}, ${f.roomId},
                    ${input.teacherId}, ${s.status ?? "scheduled"}) returning id`,
      )) as unknown as { id: string }[];
      ids.push(row.id);
    }
    return ids;
  });
  return { ...f, sessionIds };
}

/**
 * Sessions for a roster fixture's class (#144): `day` is a local date, the session meets at 18:00 to 19:30
 * (UTC+7) and is linked to the syllabus lesson `lessonNo` of the class's course (null: not linked).
 * Numbered in order. The sessions go with the class (deleteRosterFixture).
 */
export async function insertClassSessions(t: SeedCenter, classId: string, sessions: { day: string; lessonNo: number | null }[]): Promise<void> {
  await asOwner(t, async (tx) => {
    for (const [i, s] of sessions.entries()) {
      await tx.execute(
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, syllabus_lesson_id)
            select c.tenant_id, c.branch_id, c.id, ${i + 1}, (${s.day}::date + time '11:00') at time zone 'UTC', (${s.day}::date + time '12:30') at time zone 'UTC', c.room_id, c.teacher_id,
                   (select l.id from syllabus_lesson l where l.tenant_id = c.tenant_id and l.course_id = c.course_id and l.sequence_no = ${s.lessonNo})
              from class c where c.id = ${classId}`,
      );
    }
  });
}

/** Attendance saved for a fixture session, as the owner (who may write at any time). */
export async function insertAttendance(t: SeedCenter, sessionId: string, marks: { studentId: string; status: string; note?: string | null }[]): Promise<void> {
  await asOwner(t, async (tx) => {
    for (const m of marks) {
      await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status, note)
        select s.tenant_id, s.branch_id, s.id, s.class_id, ce.id, ce.student_id, ${m.status}, ${m.note ?? null}
          from class_session s join class_enrolment ce on ce.tenant_id = s.tenant_id and ce.class_id = s.class_id
         where s.id = ${sessionId} and ce.student_id = ${m.studentId}`);
    }
  });
}

/** Someone else changes a stored mark (status, version + 1), as the owner. */
export async function changeAttendance(t: SeedCenter, sessionId: string, studentId: string, status: string): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`update attendance set status = ${status}, version = version + 1 where class_session_id = ${sessionId} and student_id = ${studentId}`);
  });
}

/** Stored marks of a session (student id → status and note). */
export async function attendanceOf(t: SeedCenter, sessionId: string): Promise<Map<string, { status: string; note: string | null }>> {
  return asOwner(t, async (tx) => {
    const rows = (await tx.execute(sql`select student_id, status, note from attendance where class_session_id = ${sessionId}`)) as unknown as {
      student_id: string;
      status: string;
      note: string | null;
    }[];
    return new Map(rows.map((r) => [r.student_id, { status: r.status, note: r.note }]));
  });
}

/** A session's status. */
export async function sessionStatusOf(t: SeedCenter, sessionId: string): Promise<string> {
  return asOwner(t, async (tx) => {
    const [row] = (await tx.execute(sql`select status from class_session where id = ${sessionId}`)) as unknown as { status: string }[];
    return row.status;
  });
}

/** Links a fixture session to a syllabus lesson of its class's course (or none) and sets its status, as the owner. */
export async function setSessionLesson(t: SeedCenter, sessionId: string, lessonId: string | null, status: "scheduled" | "taught"): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`update class_session set syllabus_lesson_id = ${lessonId}, status = ${status} where id = ${sessionId}`);
  });
}

export type StoredLessonReport = {
  coverage: string;
  topic: string;
  covered_content: Record<string, string>;
  carry_over: Record<string, string> | null;
  materials: { label: string; url: string }[];
  teacher_note: string | null;
  saved_by: string | null;
};

/** A session's stored lesson report (#92), or null. */
export async function lessonReportOf(t: SeedCenter, sessionId: string): Promise<StoredLessonReport | null> {
  return asOwner(t, async (tx) => {
    const [row] = (await tx.execute(
      sql`select coverage, topic, covered_content, carry_over, materials, teacher_note, saved_by from lesson_report where class_session_id = ${sessionId}`,
    )) as unknown as StoredLessonReport[];
    return row ?? null;
  });
}

/** A session's stored exercises (#93), in order. */
export async function exercisesOf(t: SeedCenter, sessionId: string): Promise<{ title: string; due_date: string; instructions: string | null }[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(
      sql`select title, due_date::text, instructions from exercise where class_session_id = ${sessionId} order by sort_order`,
    )) as unknown as { title: string; due_date: string; instructions: string | null }[],
  );
}

export type TeacherLoginFixture = { userId: string; teacherId: string; email: string };

/**
 * A fake teacher login (role teacher, signs in with `password`) whose only teacher profile is
 * deactivated (issue #40 AC8: a login without an active profile). Its own email, so it never
 * shares a session with other tests. Remove with deleteTeacherLoginFixture.
 */
export async function insertTeacherLoginFixture(
  t: SeedCenter,
  input: { email: string; fullName: string; branchId: string; password: string; isActive?: boolean; extraBranchIds?: string[] },
): Promise<TeacherLoginFixture> {
  const ids = await asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    const user = await one<{ id: string }>(
      sql`insert into app_user (tenant_id, email, full_name, role) values (${t.id}, ${input.email}, ${input.fullName}, 'teacher') returning id`,
    );
    await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${t.id}, ${user.id}, ${input.branchId})`);
    const profile = await one<{ id: string }>(
      sql`insert into teacher (tenant_id, full_name, home_branch_id, employment_type, app_user_id, is_active)
          values (${t.id}, ${input.fullName}, ${input.branchId}, 'part_time', ${user.id}, ${input.isActive ?? false}) returning id`,
    );
    for (const b of input.extraBranchIds ?? []) {
      await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${t.id}, ${user.id}, ${b})`);
    }
    for (const b of new Set([input.branchId, ...(input.extraBranchIds ?? [])])) {
      await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${t.id}, ${profile.id}, ${b})`);
    }
    return { userId: user.id, teacherId: profile.id };
  });
  // Credentials are written by the anonymous actor, as the invite flow does (drizzle/0008).
  const url = process.env.DATABASE_URL!;
  const { db, close } = createDb(url, { max: 1 });
  try {
    const passwordHash = await hash(input.password, { memoryCost: 19456, timeCost: 2, parallelism: 1 });
    await withTenant(
      anonymousContext(t.id),
      (tx) => tx.execute(sql`insert into user_credential (tenant_id, user_id, password_hash) values (${t.id}, ${ids.userId}, ${passwordHash})`),
      db,
    );
  } finally {
    await close();
  }
  return { ...ids, email: input.email };
}

/** Removes a teacher login fixture: the profile, then the login (credential, sessions and branches go with it). */
export async function deleteTeacherLoginFixture(t: SeedCenter, f: TeacherLoginFixture | undefined): Promise<void> {
  if (!f) return;
  await asOwner(t, async (tx) => {
    await tx.execute(sql`delete from teacher_branch where tenant_id = ${t.id} and teacher_id = ${f.teacherId}`);
    await tx.execute(sql`delete from teacher where tenant_id = ${t.id} and id = ${f.teacherId}`);
    await tx.execute(sql`delete from app_user where tenant_id = ${t.id} and id = ${f.userId}`);
  });
}

export type PortalFamilyFixture = {
  classId: string;
  roomId: string;
  teacherId: string;
  courseName: string;
  roomName: string;
  className: string;
  /** The parent of `children` (both placed in the class), with this fake phone. */
  guardianPhone: string;
  children: { id: string; fullName: string }[];
  /** Placed in the class too, of another family: the parent never sees this name. */
  classmate: { id: string; fullName: string };
  /** An adult student with their own phone and portal access, placed in the class. */
  adult: { id: string; fullName: string; phone: string };
  /** A parent of one child who is in no class (empty states). */
  emptyGuardianPhone: string;
  emptyChild: { id: string; fullName: string };
  /** UTC instants of the sessions, in order; `cancelledIndex` is cancelled. */
  sessions: { id: string; startsAt: Date; endsAt: Date }[];
  cancelledIndex: number;
  studentIds: string[];
  enrolmentIds: string[];
};

/**
 * Portal timetable fixture (issue #44): a fresh teacher (display name `teacherDisplayName`,
 * full name never shown to families), room and open class at branch 1 with 12 daily sessions
 * from tomorrow (the 2nd cancelled); a parent with two children in the class, a classmate of
 * another family, an adult student with their own portal phone, and a parent of one child in no
 * class. Phones are fresh fake numbers (0100 1-9xx xxx). Remove with deletePortalFamilyFixture.
 */
export async function insertPortalFamilyFixture(
  t: SeedCenter,
  input: { tag: string; branchId: string; courseId: string; teacherDisplayName: string; phones: [string, string, string] },
): Promise<PortalFamilyFixture> {
  return asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    const { tag, branchId, courseId } = input;
    const teacher = await one<{ id: string }>(
      sql`insert into teacher (tenant_id, full_name, display_name, home_branch_id, employment_type)
          values (${t.id}, ${`Giáo Viên Họ Tên Đầy Đủ ${tag} (Mẫu)`}, ${input.teacherDisplayName}, ${branchId}, 'part_time') returning id`,
    );
    await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${t.id}, ${teacher.id}, ${branchId})`);
    const roomName = `Phòng ${tag}`;
    const room = await one<{ id: string }>(
      sql`insert into room (tenant_id, branch_id, name, capacity) values (${t.id}, ${branchId}, ${roomName}, 12) returning id`,
    );
    const className = `Lớp ${tag} (Mẫu)`;
    const cls = await one<{ id: string }>(
      sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, status)
          values (${t.id}, ${branchId}, ${courseId}, ${tag}, ${className}, ${teacher.id}, ${room.id}, current_date, 12, 'open') returning id`,
    );
    const course = await one<{ name: string }>(sql`select name from course where id = ${courseId}`);
    const studentIds: string[] = [];
    const enrolmentIds: string[] = [];
    const student = async (fullName: string, o: { phone?: string; adult?: boolean; placed?: boolean } = {}) => {
      const s = await one<{ id: string }>(
        sql`insert into student (tenant_id, branch_id, student_code, status, full_name, date_of_birth, phone, portal_access)
            values (${t.id}, ${branchId}, ${`${tag}-${studentIds.length + 1}`.slice(0, 40)}, 'enrolled', ${fullName},
                    ${o.adult ? sql`'2000-01-01'::date` : sql`(current_date - interval '10 years')::date`},
                    ${o.phone ?? null}, ${!!o.phone}) returning id`,
      );
      studentIds.push(s.id);
      const e = await one<{ id: string }>(
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date)
            values (${t.id}, ${branchId}, ${s.id}, ${courseId}, current_date) returning id`,
      );
      enrolmentIds.push(e.id);
      if (o.placed ?? true) {
        await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
                             values (${t.id}, ${branchId}, ${cls.id}, ${e.id}, ${s.id}, current_date)`);
      }
      return { id: s.id, fullName };
    };
    const guardian = async (phone: string, children: { id: string }[]) => {
      const g = await one<{ id: string }>(
        sql`insert into guardian (tenant_id, full_name, phone) values (${t.id}, ${`Phụ Huynh ${tag} (Mẫu)`}, ${phone}) returning id`,
      );
      for (const c of children) {
        await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
                             values (${t.id}, ${c.id}, ${g.id}, 'mother', true)`);
      }
    };
    // Surname "Vương" sorts these after the seeded students, so they never push a seeded one off the
    // first page of the staff student list (students.spec.ts). "Hai" sorts before "Một" (children are ordered by name).
    const children = [await student(`Vương Học Viên Hai ${tag} (Mẫu)`), await student(`Vương Học Viên Một ${tag} (Mẫu)`)];
    await guardian(input.phones[0], children);
    const classmate = await student(`Vương Bạn Cùng Lớp ${tag} (Mẫu)`);
    const adult = { ...(await student(`Vương Học Viên Lớn ${tag} (Mẫu)`, { phone: input.phones[1], adult: true })), phone: input.phones[1] };
    const emptyChild = await student(`Vương Học Viên Chờ Lớp ${tag} (Mẫu)`, { placed: false });
    await guardian(input.phones[2], [emptyChild]);

    // 12 daily sessions from tomorrow at 11:00 UTC (18:00 in Ho Chi Minh City), 90 minutes.
    const cancelledIndex = 1;
    const sessions: PortalFamilyFixture["sessions"] = [];
    // "Tomorrow" is the center's local day (Asia/Ho_Chi_Minh, UTC+7, no DST), not the UTC day: between
    // 17:00 and 24:00 UTC the two differ, and the portal absence form uses the local day.
    const localToday = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    const tomorrow = new Date(Date.parse(`${localToday}T11:00:00Z`) + 86_400_000);
    for (let i = 0; i < 12; i++) {
      const startsAt = new Date(tomorrow.getTime() + i * 86_400_000);
      const endsAt = new Date(startsAt.getTime() + 90 * 60_000);
      const row = await one<{ id: string }>(
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, status)
            values (${t.id}, ${branchId}, ${cls.id}, ${i + 1}, ${startsAt.toISOString()}, ${endsAt.toISOString()}, ${room.id}, ${teacher.id},
                    ${i === cancelledIndex ? "cancelled" : "scheduled"}) returning id`,
      );
      sessions.push({ id: row.id, startsAt, endsAt });
    }
    return {
      classId: cls.id,
      roomId: room.id,
      teacherId: teacher.id,
      courseName: course.name,
      roomName,
      className,
      guardianPhone: input.phones[0],
      children,
      classmate,
      adult,
      emptyGuardianPhone: input.phones[2],
      emptyChild,
      sessions,
      cancelledIndex,
      studentIds,
      enrolmentIds,
    };
  });
}

export type PortalLessonFixture = { sessionId: string; startsAt: Date; topic: string; note: string; exercise: string; dueDate: string };

/**
 * A taught lesson for a portal family fixture (#95): the roster joined a week ago, one session
 * yesterday (taught, linked to lesson `lessonNo` of the course), a fully covered report with a
 * teacher's note, one exercise due in three days, attendance for every student on the roster
 * (`absentId` absent, with a staff note families never see), all as the owner.
 */
export async function insertPortalLessonFixture(
  t: SeedCenter,
  f: PortalFamilyFixture,
  input: { courseId: string; lessonNo: number; absentId: string; tag: string },
): Promise<PortalLessonFixture> {
  const lesson = t.records.schedule.syllabusLessons.find((l) => l.courseId === input.courseId && l.sequenceNo === input.lessonNo)!;
  const startsAt = new Date(Date.now() - 24 * 60 * 60_000);
  const topic = `Chủ đề ${input.tag} (mẫu)`;
  const note = `Nhận xét ${input.tag} (mẫu)`;
  const exercise = `Bài tập ${input.tag} (mẫu)`;
  return asOwner(t, async (tx) => {
    await tx.execute(sql`update class_enrolment set joined_on = current_date - 7 where class_id = ${f.classId}`);
    const [s] = (await tx.execute(
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id,
                                     syllabus_lesson_id, status, taught_at)
          select c.tenant_id, c.branch_id, c.id, 100, ${startsAt.toISOString()}::timestamptz, ${startsAt.toISOString()}::timestamptz + interval '90 minutes',
                 ${f.roomId}, ${f.teacherId}, ${lesson.id}, 'taught', ${startsAt.toISOString()}::timestamptz
            from class c where c.id = ${f.classId}
          returning id, (starts_at at time zone 'Asia/Ho_Chi_Minh')::date::text as day`,
    )) as unknown as { id: string; day: string }[];
    await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status, note)
      select ce.tenant_id, ce.branch_id, ${s.id}, ce.class_id, ce.id, ce.student_id,
             case when ce.student_id = ${input.absentId}::uuid then 'absent' else 'present' end,
             case when ce.student_id = ${input.absentId}::uuid then 'Ghi chú nội bộ (mẫu)' else null end
        from class_enrolment ce where ce.class_id = ${f.classId}`);
    const [r] = (await tx.execute(
      sql`insert into lesson_report (tenant_id, branch_id, class_session_id, class_id, syllabus_lesson_id, coverage, topic, covered_content, materials, teacher_note)
          select c.tenant_id, c.branch_id, ${s.id}, c.id, ${lesson.id}, 'full', ${topic},
                 ${JSON.stringify({ vocabulary: lesson.vocabulary, grammar: lesson.grammar })}::jsonb,
                 ${JSON.stringify(lesson.materials)}::jsonb, ${note}
            from class c where c.id = ${f.classId} returning id`,
    )) as unknown as { id: string }[];
    const dueDate = (await tx.execute(sql`select (${s.day}::date + 3)::text as d`)) as unknown as { d: string }[];
    await tx.execute(sql`insert into exercise (tenant_id, branch_id, lesson_report_id, class_session_id, title, instructions, link, due_date)
      select c.tenant_id, c.branch_id, ${r.id}, ${s.id}, ${exercise}, 'Làm trong vở (mẫu)', 'https://example.com/bai-tap', ${dueDate[0].d}::date
        from class c where c.id = ${f.classId}`);
    return { sessionId: s.id, startsAt, topic, note, exercise, dueDate: dueDate[0].d };
  });
}

/**
 * A taught session of a portal family fixture's class that `teacherId` (a seeded teacher with a login) can write the
 * report of: it started 20 minutes ago, has no report and no room (#699). Removed with the fixture's class.
 */
export async function insertPortalSessionForTeacher(t: SeedCenter, f: PortalFamilyFixture, teacherId: string): Promise<{ sessionId: string }> {
  return asOwner(t, async (tx) => {
    const [s] = (await tx.execute(
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, teacher_id, status, taught_at)
          select c.tenant_id, c.branch_id, c.id, 200, now() - interval '20 minutes', now() + interval '70 minutes', ${teacherId}, 'taught', now() - interval '20 minutes'
            from class c where c.id = ${f.classId} returning id`,
    )) as unknown as { id: string }[];
    return { sessionId: s.id };
  });
}

export type PortalAttendanceFixture = {
  /** Taught two days ago: the child was excused (with a staff note families never see). */
  excusedSessionId: string;
  /** Taught three days ago, and later cancelled by the center: no mark. */
  cancelledSessionId: string;
  /** The exception reason families never see. */
  reason: string;
  /** The staff note on the excused mark (families never see it). */
  staffNote: string;
};

/**
 * Attendance history for a portal family fixture (#133), on top of the #95 lesson fixture: an
 * excused mark (with a staff note) two days ago, a cancelled session three days ago, an available make-up credit for the
 * absent session of the lesson fixture (expires in 30 days, with a private reason), and a
 * scheduled make-up credit for the excused session booked into the fixture's next regular session.
 */
export async function insertPortalAttendanceFixture(
  t: SeedCenter,
  f: PortalFamilyFixture,
  lessonSessionId: string,
  childId: string,
  tag: string,
): Promise<PortalAttendanceFixture & { makeupSessionId: string }> {
  const reason = `Lý do riêng ${tag} (mẫu)`;
  const staffNote = `Ghi chú nhân viên ${tag} (mẫu)`;
  return asOwner(t, async (tx) => {
    const mk = async (seq: number, daysAgo: number, status: string) => {
      const [s] = (await tx.execute(
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, status)
            select c.tenant_id, c.branch_id, c.id, ${seq}, now() - make_interval(days => ${daysAgo}),
                   now() - make_interval(days => ${daysAgo}) + interval '90 minutes', ${f.roomId}, ${f.teacherId}, ${status}
              from class c where c.id = ${f.classId} returning id`,
      )) as unknown as { id: string }[];
      return s.id;
    };
    const excusedSessionId = await mk(101, 2, "taught");
    const cancelledSessionId = await mk(102, 3, "cancelled");
    await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status, note)
      select ce.tenant_id, ce.branch_id, ${excusedSessionId}, ce.class_id, ce.id, ce.student_id, 'excused', ${staffNote}
        from class_enrolment ce where ce.class_id = ${f.classId} and ce.student_id = ${childId}`);
    const enrolment = (await tx.execute(
      sql`select enrolment_id as id from class_enrolment where class_id = ${f.classId} and student_id = ${childId}`,
    )) as unknown as { id: string }[];
    // Available: the absent lesson session. An exception credit needs an absent mark.
    await tx.execute(sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, exception_reason, expires_at)
      select c.tenant_id, c.branch_id, ${enrolment[0].id}, ${childId}, ${lessonSessionId}, 'exception', ${reason}, now() + interval '30 days'
        from class c where c.id = ${f.classId}`);
    // Scheduled: an excused credit for the excused session, booked into the next regular session.
    const makeupSessionId = f.sessions.find((_, i) => i !== f.cancelledIndex)!.id;
    const [credit] = (await tx.execute(
      sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, expires_at)
          select c.tenant_id, c.branch_id, ${enrolment[0].id}, ${childId}, ${excusedSessionId}, 'excused', now() + interval '30 days'
            from class c where c.id = ${f.classId} returning id`,
    )) as unknown as { id: string }[];
    await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${makeupSessionId} where id = ${credit.id}`);
    return { excusedSessionId, cancelledSessionId, reason, staffNote, makeupSessionId };
  });
}

export type PortalAttendanceExtras = {
  /** A past session (4 days ago) the center moved. */
  movedPastSessionId: string;
  /** An upcoming regular session of the fixture marked moved (for the home timetable). */
  movedUpcomingSessionId: string;
};

/**
 * More portal attendance rows for the #133 follow-up tests: a past moved session, a taught session
 * nobody marked, a late mark, a used and an expired make-up credit (both with a past valid-until
 * date for the expired one), and `olderSessions` taught past sessions 10+ days ago (paging).
 * Removed with the family fixture.
 */
export async function insertPortalAttendanceExtras(
  t: SeedCenter,
  f: PortalFamilyFixture,
  childId: string,
  opts: { olderSessions?: number; credits?: boolean; moved?: boolean } = {},
): Promise<PortalAttendanceExtras> {
  return asOwner(t, async (tx) => {
    const mk = async (seq: number, daysAgo: number, status: string) => {
      const [s] = (await tx.execute(
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, status)
            select c.tenant_id, c.branch_id, c.id, ${seq}, now() - make_interval(days => ${daysAgo}),
                   now() - make_interval(days => ${daysAgo}) + interval '90 minutes', ${f.roomId}, ${f.teacherId}, ${status}
              from class c where c.id = ${f.classId} returning id`,
      )) as unknown as { id: string }[];
      return s.id;
    };
    const mark = (sessionId: string, status: string) =>
      tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
        select ce.tenant_id, ce.branch_id, ${sessionId}, ce.class_id, ce.id, ce.student_id, ${status}
          from class_enrolment ce where ce.class_id = ${f.classId} and ce.student_id = ${childId}`);
    // The roster row covers the older sessions too.
    await tx.execute(sql`update class_enrolment set joined_on = current_date - 90 where class_id = ${f.classId} and student_id = ${childId}`);
    const out = { movedPastSessionId: "", movedUpcomingSessionId: "" };
    if (opts.moved) {
      out.movedPastSessionId = await mk(103, 4, "moved");
      const upcoming = f.sessions.filter((_, i) => i !== f.cancelledIndex)[2];
      out.movedUpcomingSessionId = upcoming.id;
      await tx.execute(sql`update class_session set status = 'moved' where id = ${upcoming.id}`);
      await mark(await mk(104, 5, "taught"), "late");
      await mk(105, 6, "taught"); // taught, nobody marked
    }
    if (opts.credits) {
      const enrolment = (await tx.execute(
        sql`select enrolment_id as id from class_enrolment where class_id = ${f.classId} and student_id = ${childId}`,
      )) as unknown as { id: string }[];
      const usedMissed = await mk(106, 7, "taught");
      const expiredMissed = await mk(107, 8, "taught");
      await mark(usedMissed, "absent");
      await mark(expiredMissed, "absent");
      const credit = async (missed: string, expires: string) => {
        const [c] = (await tx.execute(
          sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, exception_reason, expires_at)
              select c.tenant_id, c.branch_id, ${enrolment[0].id}, ${childId}, ${missed}, 'exception', 'Lý do mẫu', now() + ${expires}::interval
                from class c where c.id = ${f.classId} returning id`,
        )) as unknown as { id: string }[];
        return c.id;
      };
      const used = await credit(usedMissed, "30 days");
      const makeupSession = f.sessions.filter((_, i) => i !== f.cancelledIndex)[1].id;
      await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${makeupSession} where id = ${used}`);
      await tx.execute(sql`update makeup_credit set status = 'used' where id = ${used}`);
      const expired = await credit(expiredMissed, "-2 days");
      await tx.execute(sql`update makeup_credit set status = 'expired' where id = ${expired}`);
    }
    for (let i = 0; i < (opts.olderSessions ?? 0); i++) {
      await mk(300 + i, 20 + i, "taught");
    }
    return out;
  });
}

/**
 * Removes the schedule part of a portal family fixture (sessions, roster, class, room, teacher),
 * the enrolments, the parent-student links and the portal accounts that recorded nothing, and
 * marks its students as left so they leave the portal and every list of active students. The
 * students and parents themselves stay, and so does a portal account that recorded a consent or
 * an absence report: consent records written through the portal are kept by design (as in
 * portal-consent.spec.ts) and reference them.
 */
export async function deletePortalFamilyFixture(t: SeedCenter, f: PortalFamilyFixture | undefined): Promise<void> {
  if (!f) return;
  // Make-up credits written for the portal attendance test (#133) block deleting the marks.
  await deleteMakeupRowsOf(t, f.classId, f.studentIds);
  await asOwner(t, async (tx) => {
    // Lessons written for the portal lessons test (#95) block deleting the sessions.
    await tx.execute(sql`delete from exercise where class_session_id in (select id from class_session where class_id = ${f.classId})`);
    await tx.execute(sql`delete from lesson_report where class_id = ${f.classId}`);
    await tx.execute(sql`delete from attendance where class_id = ${f.classId}`);
    // Class tests written for the portal results test (#174): results first, then their sheets.
    await tx.execute(sql`delete from assessment where class_id = ${f.classId}`);
    await tx.execute(sql`delete from class_assessment where class_id = ${f.classId}`);
    await tx.execute(sql`delete from class_session where class_id = ${f.classId}`);
    await tx.execute(sql`delete from class_enrolment where class_id = ${f.classId}`);
    await tx.execute(sql`delete from class where id = ${f.classId}`);
    await tx.execute(sql`delete from room where id = ${f.roomId}`);
    await tx.execute(sql`delete from teacher_branch where teacher_id = ${f.teacherId}`);
    await tx.execute(sql`delete from teacher where id = ${f.teacherId}`);
    for (const id of f.enrolmentIds) await tx.execute(sql`delete from enrolment where id = ${id}`);
    const students = sql.join(f.studentIds.map((id) => sql`${id}::uuid`), sql`, `);
    await tx.execute(sql`delete from portal_account pa
                         where (pa.student_id in (${students})
                                or pa.guardian_id in (select guardian_id from student_guardian where student_id in (${students})))
                           and not exists (select 1 from consent_record c where c.recorded_by_portal_account_id = pa.id)
                           and not exists (select 1 from absence_report r where r.portal_account_id = pa.id)`);
    await tx.execute(sql`delete from student_guardian where student_id in (${students})`);
    for (const id of f.studentIds) {
      await tx.execute(sql`update student set status = 'left', leaving_reason = 'other' where id = ${id}`);
    }
  });
}

/**
 * A session of a portal family fixture's class today that has already started (one minute ago,
 * or at the center's midnight just after it), for the portal absence form's refusal (#97 AC4).
 * Removed with the fixture's other sessions.
 */
export async function insertStartedSession(t: SeedCenter, f: PortalFamilyFixture): Promise<string> {
  return asOwner(t, async (tx) => {
    const [s] = (await tx.execute(
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, status)
          select c.tenant_id, c.branch_id, c.id, 200, x.at, x.at + interval '90 minutes', ${f.roomId}, ${f.teacherId}, 'scheduled'
            from class c join tenant tn on tn.id = c.tenant_id
            cross join lateral (select greatest(((now() at time zone tn.time_zone)::date + time '00:00') at time zone tn.time_zone,
                                                now() - interval '1 minute') as at) x
           where c.id = ${f.classId}
          returning id`,
    )) as unknown as { id: string }[];
    return s.id;
  });
}

export type PortalAbsenceWritten = {
  reports: { id: string; from_date: string; to_date: string; reason: string; source: string; status: string }[];
  /** Confirmations of those reports, with whether a delivery job was sent for each. */
  messages: { id: string; recipient_kind: string; status: string; job: boolean }[];
  audits: { actor_type: string; data: Record<string, unknown> | null }[];
};

/** What the portal absence form (#97) wrote for a student, read as the owner. */
export async function portalAbsenceOf(t: SeedCenter, studentId: string): Promise<PortalAbsenceWritten> {
  return asOwner(t, async (tx) => {
    const reports = (await tx.execute(
      sql`select id, from_date::text, to_date::text, reason, source, status from absence_report
           where student_id = ${studentId} order by created_at, id`,
    )) as unknown as PortalAbsenceWritten["reports"];
    const messages = (await tx.execute(
      sql`select m.id, m.recipient_kind, m.status,
                 exists (select 1 from pgboss.job j where j.name = 'message.deliver' and j.data->>'messageId' = m.id::text) as job
            from message m
           where m.student_id = ${studentId} and m.message_type = 'absence_confirmation' and m.related_type = 'absence_report'
           order by m.created_at, m.id`,
    )) as unknown as PortalAbsenceWritten["messages"];
    const audits = (await tx.execute(
      sql`select actor_type, data from audit_log where action = 'absence.recorded' and data->>'studentId' = ${studentId}
           order by occurred_at, id`,
    )) as unknown as PortalAbsenceWritten["audits"];
    return { reports, messages, audits };
  });
}

export type ScheduleFixture = { studentId: string; enrolmentId: string; priceVnd: number; startDate: string };

/**
 * Payment schedule fixture (issue #83): a fake student of `branchId` with a manual enrolment in
 * `courseId` (offered there, with a fee) priced at `priceVnd` (revision 1, set by the owner), no
 * schedule and no payments. With `instalments`, the schedule is saved through
 * app_replace_payment_schedule() as the owner. Remove with deleteScheduleFixture.
 */
export async function insertScheduleFixture(
  t: SeedCenter,
  input: { code: string; fullName: string; branchId: string; courseId: string; startDate: string; priceVnd: number; instalments?: { dueDate: string; amountVnd: number }[]; salespersonUserId?: string | null; endDate?: string | null },
): Promise<ScheduleFixture> {
  return asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    const s = await one<{ id: string }>(
      sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${t.id}, ${input.branchId}, ${input.code}, ${input.fullName}) returning id`,
    );
    const e = await one<{ id: string }>(
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, source, salesperson_user_id)
          values (${t.id}, ${input.branchId}, ${s.id}, ${input.courseId}, ${input.startDate}, ${input.endDate ?? null}::date, 'manual', ${input.salespersonUserId ?? null}) returning id`,
    );
    await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
      values (${t.id}, ${input.branchId}, ${e.id}, 1,
              (select fee_vnd from course_fee where course_id = ${input.courseId} and branch_id = ${input.branchId}), ${input.priceVnd})`);
    if (input.instalments) {
      const { stamp } = await one<{ stamp: string }>(sql`select schedule_stamp as stamp from app_payment_schedule_status(array[${e.id}]::uuid[])`);
      await tx.execute(sql`select * from app_replace_payment_schedule(${e.id}::uuid, ${stamp}, ${JSON.stringify(input.instalments)}::jsonb)`);
    }
    return { studentId: s.id, enrolmentId: e.id, priceVnd: input.priceVnd, startDate: input.startDate };
  });
}

/**
 * A fake student with an enrolment that has no price at all (no enrolment_price row): the earned-tuition rule
 * lists it as "no price", not counted (#323 AC6). Remove with deletePaymentFixture.
 */
export async function insertNoPriceEnrolmentFixture(t: SeedCenter, input: { code: string; fullName: string; branchId: string; courseId: string; startDate: string }): Promise<ScheduleFixture> {
  return asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    const s = await one<{ id: string }>(sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${t.id}, ${input.branchId}, ${input.code}, ${input.fullName}) returning id`);
    const e = await one<{ id: string }>(
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, source) values (${t.id}, ${input.branchId}, ${s.id}, ${input.courseId}, ${input.startDate}, 'manual') returning id`,
    );
    return { studentId: s.id, enrolmentId: e.id, priceVnd: 0, startDate: input.startDate };
  });
}

/**
 * Fixtures a crashed run left behind: the students whose code matches the LIKE pattern, with their enrolments
 * (oldest first: the first is the main fixture, the rest are second enrolments). Remove the others with
 * deleteSecondEnrolmentFixture, then the first with deletePaymentFixture.
 */
export async function findScheduleFixtures(t: SeedCenter, codeLike: string): Promise<{ main: ScheduleFixture; others: ScheduleFixture[] }[]> {
  return asOwner(t, async (tx) => {
    const students = (await tx.execute(sql`select id from student where tenant_id = ${t.id} and student_code like ${codeLike} order by id`)) as unknown as { id: string }[];
    const found: { main: ScheduleFixture; others: ScheduleFixture[] }[] = [];
    for (const s of students) {
      const rows = (await tx.execute(
        sql`select e.id, e.start_date::text as start_date, coalesce((select agreed_price_vnd from enrolment_price p where p.enrolment_id = e.id order by revision desc limit 1), 0)::bigint as price
              from enrolment e where e.tenant_id = ${t.id} and e.student_id = ${s.id} order by e.created_at, e.id`,
      )) as unknown as { id: string; start_date: string; price: string }[];
      const all = rows.map((r) => ({ studentId: s.id, enrolmentId: r.id, priceVnd: Number(r.price), startDate: r.start_date }));
      if (all.length > 0) found.push({ main: all[0], others: all.slice(1) });
      else found.push({ main: { studentId: s.id, enrolmentId: "00000000-0000-4000-8000-000000000000", priceVnd: 0, startDate: "2025-01-06" }, others: [] });
    }
    return found;
  });
}

/** A new agreed price for an enrolment (the next revision, as the owner): an approved discount (#83 AC4). */
export async function changeAgreedPrice(t: SeedCenter, enrolmentId: string, priceVnd: number): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
      select tenant_id, branch_id, enrolment_id, max(revision) + 1, null, ${priceVnd}
        from enrolment_price where enrolment_id = ${enrolmentId} group by tenant_id, branch_id, enrolment_id`);
  });
}

/** Instalments of an enrolment as stored (`due` ones, in order). */
export async function instalmentsOf(t: SeedCenter, enrolmentId: string): Promise<{ due_date: string; amount_vnd: string }[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select due_date::text, amount_vnd::text from payment_schedule
      where enrolment_id = ${enrolmentId} and status = 'due' order by sequence`)) as unknown as { due_date: string; amount_vnd: string }[],
  );
}

/**
 * Removes a schedule fixture: its enrolment (prices and instalments cascade) and student, and the
 * audit entries written about them (payment_schedule.changed would block rolling back 0036),
 * removed as the database owner with FORCE RLS lifted inside one transaction.
 */
export async function deleteScheduleFixture(t: SeedCenter, f: ScheduleFixture | undefined): Promise<void> {
  if (!f) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove the schedule fixture (see .env.example)");
  await withRlsLifted(ownerUrl, SCHEDULE_FIXTURE_TABLES, (q) => removeScheduleRows(q, t, f), { moneyLocksOf: { tenantId: t.id, enrolmentIds: [f.enrolmentId] } });
}

/**
 * Tables lifted to remove a schedule fixture as the owner in ONE transaction (#595). "promotion" because deleting
 * an enrolment cascades to enrolment_discount, whose release trigger updates promotion.times_used.
 */
const SCHEDULE_FIXTURE_TABLES = ["follow_up_task", "audit_log", "enrolment", "student", "promotion"];

/**
 * The delete of a schedule fixture, inside a withRlsLifted transaction that holds the enrolment's money lock
 * (#595): its follow-up tasks (the overdue sync may have opened one, or the test's action did) with the audit entries
 * about them, then the enrolment (prices and instalments cascade), the student and the audit entries about both.
 * Tasks and enrolment go in one locked transaction, so no sync can add a task in between.
 */
async function removeScheduleRows(q: postgres.TransactionSql, t: SeedCenter, f: ScheduleFixture): Promise<void> {
  const taskIds = ((await q`select id from follow_up_task where tenant_id = ${t.id} and enrolment_id = ${f.enrolmentId}`) as unknown as { id: string }[]).map((r) => r.id);
  if (taskIds.length > 0) {
    await q`delete from audit_log where tenant_id = ${t.id} and entity_id in ${q(taskIds)}`;
    await q`delete from follow_up_task where tenant_id = ${t.id} and id in ${q(taskIds)}`;
  }
  await q`delete from audit_log where tenant_id = ${t.id} and data->>'enrolmentId' = ${f.enrolmentId}`;
  await q`delete from enrolment where tenant_id = ${t.id} and id = ${f.enrolmentId}`;
  await q`delete from student where tenant_id = ${t.id} and id = ${f.studentId}`;
  await q`delete from audit_log where tenant_id = ${t.id} and entity_id in (${f.enrolmentId}, ${f.studentId})`;
}

export type AbsentNoticeRow = { student_id: string; status: string; recipient_kind: string; requested_by: string | null };

/** The absent-notice messages filed for a session, read as the database owner (staff cannot read messages). */
export async function absentNoticesOf(t: SeedCenter, sessionId: string): Promise<AbsentNoticeRow[]> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to read messages (see .env.example)");
  // message has FORCE RLS: lifted inside one transaction, as the audit clean-up does.
  return withRlsLifted(ownerUrl, ["message"], async (tx) =>
    [...(await tx<AbsentNoticeRow[]>`select student_id, status, recipient_kind, requested_by from message
      where tenant_id = ${t.id} and related_id = ${sessionId} and message_type = 'absent_notice' order by created_at`)],
  );
}

export type LessonReportMessageRow = { student_id: string; status: string; recipient_kind: string; requested_by: string | null };

/** The lesson_report_ready messages filed for a session's report (#94), read as the database owner. */
export async function lessonReportMessagesOf(t: SeedCenter, sessionId: string): Promise<LessonReportMessageRow[]> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to read messages (see .env.example)");
  // The report's id first (lesson_report is read under the tenant context), then its messages.
  const [report] = await asOwner(t, async (tx) => (await tx.execute(sql`select id from lesson_report where class_session_id = ${sessionId}`)) as unknown as { id: string }[]);
  if (!report) return [];
  return withRlsLifted(ownerUrl, ["message"], async (tx) =>
    [...(await tx<LessonReportMessageRow[]>`select student_id, status, recipient_kind, requested_by from message
      where tenant_id = ${t.id} and related_id = ${report.id} and message_type = 'lesson_report_ready' order by created_at`)],
  );
}

/** The class_change messages filed for fake students (#378), read as the database owner (staff cannot read messages). */
export async function classChangeMessagesOf(t: SeedCenter, studentId: string): Promise<{ related_id: string; recipient_kind: string; status: string }[]> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to read messages (see .env.example)");
  return withRlsLifted(ownerUrl, ["message"], async (tx) => [
    ...(await tx<{ related_id: string; recipient_kind: string; status: string }[]>`select related_id, recipient_kind, status from message
      where tenant_id = ${t.id} and student_id = ${studentId} and message_type = 'class_change'`),
  ]);
}

/** Removes the messages of fake students (a message references its student), as the database owner. */
export async function deleteMessagesOf(t: SeedCenter, studentIds: string[]): Promise<void> {
  if (studentIds.length === 0) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove test messages (see .env.example)");
  await withRlsLifted(ownerUrl, ["message"], async (tx) => {
    await tx`delete from message where tenant_id = ${t.id} and student_id in ${tx(studentIds)}`;
  });
}

/** Payments of an enrolment as stored (issue #84), oldest first. */
export async function paymentsOf(
  t: SeedCenter,
  enrolmentId: string,
): Promise<{ id: string; amount_vnd: string; method: string; note: string | null; paid_on: string; voided: boolean }[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select p.id, p.amount_vnd::text, p.method, p.note,
                                 to_char(p.paid_at at time zone tn.time_zone, 'YYYY-MM-DD') as paid_on, p.voided_at is not null as voided
                            from payment p join tenant tn on tn.id = p.tenant_id
                           where p.enrolment_id = ${enrolmentId} order by p.created_at, p.id`)) as unknown as {
      id: string;
      amount_vnd: string;
      method: string;
      note: string | null;
      paid_on: string;
      voided: boolean;
    }[],
  );
}

/**
 * Removes a schedule fixture that has payments (issue #84): its payments with their receipts,
 * commission accrual requests and audit entries, as the database owner with FORCE RLS lifted
 * inside one transaction (the app role may not delete money rows), then the fixture itself. The
 * receipt counters of the fixture's branch go back to the highest number still issued, so the
 * database tests that expect the seed's next receipt number keep passing.
 */
export async function deletePaymentFixture(t: SeedCenter, f: ScheduleFixture | undefined): Promise<void> {
  if (!f) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove the payment fixture (see .env.example)");
  await deleteAttendedClassOf(t, f);
  const extras = extraEnrolments.get(f.enrolmentId) ?? [];
  // One transaction for the money rows, the tasks and the enrolment, holding the enrolment's money lock (#595): with the
  // enrolment removed in a later transaction the overdue sync could open a task (no payments left = overdue again) in between.
  const tables = ["commission_line", "commission_accrual_job", "receipt", "payment", "receipt_counter", "audit_log", "refund", ...SCHEDULE_FIXTURE_TABLES];
  await withRlsLifted(ownerUrl, tables, async (q) => {
      // Refunds of the enrolment (issue #121): their commission requests and audit entries go first.
      const refundIds = ((await q`select id from refund where tenant_id = ${t.id} and enrolment_id = ${f.enrolmentId}`) as unknown as { id: string }[]).map((r) => r.id);
      if (refundIds.length > 0) {
        // Commission lines the accrual job (#117) may have written reference the refund and its request.
        await q`delete from commission_line where tenant_id = ${t.id} and refund_id in ${q(refundIds)}`;
        await q`delete from commission_accrual_job where tenant_id = ${t.id} and refund_id in ${q(refundIds)}`;
        await q`delete from audit_log where tenant_id = ${t.id} and entity_id in ${q(refundIds)}`;
        await q`delete from refund where tenant_id = ${t.id} and id in ${q(refundIds)}`;
      }
      const ids = (await q`select id, branch_id from payment where tenant_id = ${t.id} and enrolment_id = ${f.enrolmentId}`) as unknown as { id: string; branch_id: string }[];
      const paymentIds = ids.map((r) => r.id);
      if (paymentIds.length > 0) {
        await q`delete from commission_line where tenant_id = ${t.id} and payment_id in ${q(paymentIds)}`;
        await q`delete from commission_accrual_job where tenant_id = ${t.id} and payment_id in ${q(paymentIds)}`;
        await q`delete from receipt where tenant_id = ${t.id} and payment_id in ${q(paymentIds)}`;
        await q`delete from audit_log where tenant_id = ${t.id} and entity_id in ${q(paymentIds)}`;
        await q`delete from payment where tenant_id = ${t.id} and id in ${q(paymentIds)}`;
        for (const branchId of new Set(ids.map((r) => r.branch_id))) {
          await q`update receipt_counter c
                     set next_number = 1 + coalesce((
                       select max(substring(r.receipt_number from '(\\d+)$')::bigint) from receipt r join tenant tn on tn.id = r.tenant_id
                        where r.tenant_id = c.tenant_id and r.branch_id = c.branch_id
                          and (c.year = 0 or extract(year from r.issued_at at time zone tn.time_zone) = c.year)), 0)
                   where c.tenant_id = ${t.id} and c.branch_id = ${branchId}`;
        }
      }
      // Other enrolments of the student (addActiveEnrolment) go in the same locked transaction, before the student.
      if (extras.length > 0) await q`delete from enrolment where tenant_id = ${t.id} and id in ${q(extras)}`;
      await removeScheduleRows(q, t, f);
  }, { moneyLocksOf: { tenantId: t.id, enrolmentIds: [f.enrolmentId, ...extras] } });
  extraEnrolments.delete(f.enrolmentId);
}

/** The seeded leave request of teacher 1 (first day 2027-01-11, submitted by the seed, issue #104), as stored. */
export async function seededLeaveRequestId(t: SeedCenter): Promise<string> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select id::text from leave_request where tenant_id = ${t.id} and starts_on = '2027-01-11' order by created_at, id limit 1`)) as unknown as { id: string }[];
    if (!r) throw new Error("no seeded leave request");
    return r.id;
  });
}

/**
 * Submits a whole-day leave request as the teacher login of `f` (the app's own definer, so the managers are told as
 * in the app), for the issue #105 end-to-end fixtures. `branchIds` are the login's branches. Returns the request and
 * its parts by branch. Remove with deleteLeaveFixtures.
 */
export async function submitLeaveFixture(
  t: SeedCenter,
  f: { userId: string; teacherId: string },
  branchIds: string[],
  input: { startsOn: string; endsOn: string; reason: string },
): Promise<{ requestId: string; parts: Record<string, string> }> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    const rows = await withTenant(
      { tenantId: t.id, userId: f.userId, role: "teacher", branchIds },
      async (tx) =>
        (await tx.execute(sql`
          select leave_request_id::text, leave_request_part_id::text, branch_id::text
            from app_leave_request_submit(${f.teacherId}::uuid, ${input.startsOn}::date, ${input.endsOn}::date, null::time, null::time, ${input.reason})`)) as unknown as {
          leave_request_id: string;
          leave_request_part_id: string;
          branch_id: string;
        }[],
      db,
    );
    return { requestId: rows[0].leave_request_id, parts: Object.fromEntries(rows.map((r) => [r.branch_id, r.leave_request_part_id])) };
  } finally {
    await close();
  }
}

/** The seeded leave request's part at one branch (pending, issue #105 isolation entries), as stored. */
export async function seededLeavePartId(t: SeedCenter, branchId: string): Promise<string> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`
      select p.id::text from leave_request_part p join leave_request r on r.id = p.leave_request_id
       where p.tenant_id = ${t.id} and p.branch_id = ${branchId} and r.starts_on = '2027-01-11' order by r.created_at, p.id limit 1`)) as unknown as { id: string }[];
    if (!r) throw new Error("no seeded leave part");
    return r.id;
  });
}

/**
 * Removes the audit entries a substitute assignment fixture wrote (issue #106: `substitute.*` for the sessions and
 * `class.clash_overridden` for the classes; committed entries would block the migration rollback tests). The
 * `substitution` and `schedule_change` rows go with the class when the roster fixture is removed.
 */
export async function deleteSubstituteAuditEntries(t: SeedCenter, input: { sessionIds: string[]; classIds: string[] }): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove substitute audit entries (see .env.example)");
  await withRlsLifted(ownerUrl, ["audit_log"], async (q) => {
    await q`delete from audit_log where tenant_id = ${t.id} and action in ('substitute.assigned', 'substitute.removed') and entity_id = any(${input.sessionIds}::text[])`;
    await q`delete from audit_log where tenant_id = ${t.id} and action = 'class.clash_overridden' and entity_id = any(${input.classIds}::text[])`;
  });
}

/**
 * Removes every leave request of one teacher with its parts, notifications and audit entries (issue #104 fixtures;
 * the app role cannot delete them, so row-level security is lifted for these tables like the payroll fixtures do).
 */
export async function deleteLeaveFixtures(t: SeedCenter, teacherId: string | undefined): Promise<void> {
  if (!teacherId) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove leave fixtures (see .env.example)");
  await withRlsLifted(ownerUrl, ["leave_request", "leave_request_part", "notification", "audit_log", "teacher_busy_slot"], async (q) => {
    const parts = await q<{ id: string }[]>`select id::text from leave_request_part where tenant_id = ${t.id} and teacher_id = ${teacherId}`;
    const requests = await q<{ id: string }[]>`select id::text from leave_request where tenant_id = ${t.id} and teacher_id = ${teacherId}`;
    await q`delete from notification where tenant_id = ${t.id} and entity_id = any(${parts.map((p) => p.id)}::uuid[])`;
    await q`delete from audit_log where tenant_id = ${t.id} and action like 'leave.%' and entity_id = any(${[...requests.map((r) => r.id), ...parts.map((p) => p.id)]}::text[])`;
    await q`delete from teacher_busy_slot where tenant_id = ${t.id} and teacher_id = ${teacherId} and source_type = 'leave_request_part'`;
    await q`delete from leave_request_part where tenant_id = ${t.id} and teacher_id = ${teacherId}`;
    await q`delete from leave_request where tenant_id = ${t.id} and teacher_id = ${teacherId}`;
  });
}

/** The receipt of the first payment of an enrolment (issue #85), as stored. */
export async function receiptOfEnrolment(t: SeedCenter, enrolmentId: string): Promise<{ id: string; number: string; paymentId: string }> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select r.id, r.receipt_number as number, r.payment_id as "paymentId"
        from receipt r join payment p on p.id = r.payment_id where p.enrolment_id = ${enrolmentId} order by p.created_at, p.id limit 1`)) as unknown as {
      id: string;
      number: string;
      paymentId: string;
    }[];
    if (!r) throw new Error(`no receipt for enrolment ${enrolmentId}`);
    return r;
  });
}

/** Records a payment as the owner through app_record_payment() (the only write path), issue #85 fixtures. */
export async function recordPaymentFixture(
  t: SeedCenter,
  enrolmentId: string,
  input: { amountVnd: number; method?: "cash" | "bank_transfer" | "card"; role?: "owner" | "sales" | "accountant"; paidAt?: string },
): Promise<{ id: string; number: string; paymentId: string }> {
  await asRole(t, input.role ?? "owner", async (tx) => {
    // `paidAt` (ISO) backdates the payment: a late entry needs a note and the "late" flag (issue #153 fixtures).
    if (input.paidAt) {
      await tx.execute(
        sql`select * from app_record_payment(${enrolmentId}::uuid, ${input.amountVnd}::bigint, ${input.method ?? "cash"},
                                             ${input.paidAt}::timestamptz, 'Thu muộn (mẫu)'::text, true, gen_random_uuid())`,
      );
      return;
    }
    await tx.execute(
      sql`select * from app_record_payment(${enrolmentId}::uuid, ${input.amountVnd}::bigint, ${input.method ?? "cash"},
                                           (select greatest(((now() at time zone tn.time_zone)::date + time '00:00') at time zone tn.time_zone, now() - interval '1 hour')
                                              from tenant tn where tn.id = ${t.id}),
                                           null::text, false, gen_random_uuid())`,
    );
  });
  // The receipt of the payment just recorded (the newest of the enrolment).
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select r.id, r.receipt_number as number, r.payment_id as "paymentId"
        from receipt r join payment p on p.id = r.payment_id where p.enrolment_id = ${enrolmentId} order by p.created_at desc, p.id limit 1`)) as unknown as {
      id: string;
      number: string;
      paymentId: string;
    }[];
    return r;
  });
}

/** Voids a payment as the owner through app_void_payment() (issue #85 fixtures). */
export async function voidPaymentFixture(t: SeedCenter, paymentId: string, reason: string): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`select * from app_void_payment(${paymentId}::uuid, ${reason})`);
  });
}

/**
 * A signed portal link as the message worker would mint it (issue #79): a queued message to the
 * guardian with `guardianPhone` about `studentId`, then app_portal_link_create as the system
 * actor. Returns the token (the path is `/l/<token>`) or null when the database mints none (no
 * portal account for that phone yet: the parent must have signed in once). The message stays; it
 * goes with the family fixture's student.
 */
export async function mintPortalLink(
  t: SeedCenter,
  input: { guardianPhone: string; studentId: string; targetPath: string },
): Promise<string | null> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    const owner = seedUser(t, "owner");
    const branchIds = t.branches.map((b) => b.id);
    const found = await withTenant({ tenantId: t.id, userId: owner.id, role: "owner", branchIds }, async (tx) => {
      const [row] = (await tx.execute(
        sql`select s.branch_id::text as branch_id, g.id::text as guardian_id
              from student s, guardian g
             where s.id = ${input.studentId} and g.phone = ${input.guardianPhone} and g.tenant_id = ${t.id}`,
      )) as unknown as { branch_id: string; guardian_id: string }[];
      return row;
    }, db);
    const token = generatePortalLinkToken();
    const occasion = `e2e_${Math.random().toString(36).slice(2, 12)}`;
    const created = await withTenant({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds }, async (tx) => {
      const [m] = (await tx.execute(
        sql`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, occasion)
            values (${t.id}, ${found.branch_id}, 'consent_request', 'guardian', ${input.studentId}, ${found.guardian_id}, 'student', ${input.studentId}, ${occasion})
            returning id::text as id`,
      )) as unknown as { id: string }[];
      return (await tx.execute(
        sql`select portal_account_id from app_portal_link_create(${m.id}, ${hashPortalLinkToken(token)}, ${input.targetPath})`,
      )) as unknown as unknown[];
    }, db);
    return created.length > 0 ? token : null;
  } finally {
    await close();
  }
}

/** Audit entries with `action` since `since` whose request carried user agent `userAgent` (auditMarker()), oldest first. */
export async function auditEntriesTagged(t: SeedCenter, action: string, userAgent: string, since: Date): Promise<AuditEntry[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select action, entity_type, entity_id, branch_id, data from audit_log
      where action = ${action} and user_agent = ${userAgent} and occurred_at >= ${since.toISOString()}::timestamptz
      order by id`)) as unknown as AuditEntry[],
  );
}

/** The students leave the center (portal access ends for their parents, defaults row 43). */
export async function markStudentsLeft(t: SeedCenter, studentIds: string[]): Promise<void> {
  await asOwner(t, async (tx) => {
    for (const id of studentIds) await tx.execute(sql`update student set status = 'left', leaving_reason = 'other' where id = ${id}`);
  });
}

/**
 * Makes a payment look recorded two days ago (issue #86 sales rule), as the database owner with
 * the guard trigger and FORCE RLS lifted inside one transaction: created_at and paid_at move back.
 */
export async function makePaymentOlder(t: SeedCenter, paymentId: string): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to age a payment (see .env.example)");
  await withRlsLifted(ownerUrl, ["payment"], async (q) => {
      await q.unsafe("alter table payment disable trigger payment_guard");
      await q`update payment set created_at = now() - interval '2 days', paid_at = now() - interval '2 days 1 hour' where tenant_id = ${t.id} and id = ${paymentId}`;
      await q.unsafe("alter table payment enable trigger payment_guard");
  });
}

/** Payments of an enrolment with their import marks (issue #87), oldest first; `receipts` counts receipt rows of the payment. */
export async function importedPaymentsOf(
  t: SeedCenter,
  enrolmentId: string,
): Promise<{ id: string; amount_vnd: string; method: string; external_receipt_number: string | null; import_job_id: string | null; receipts: number; voided: boolean }[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select p.id, p.amount_vnd::text, p.method, p.external_receipt_number, p.import_job_id,
                                 (select count(*)::int from receipt r where r.payment_id = p.id) as receipts, p.voided_at is not null as voided
                            from payment p where p.enrolment_id = ${enrolmentId} order by p.paid_at, p.id`)) as unknown as {
      id: string;
      amount_vnd: string;
      method: string;
      external_receipt_number: string | null;
      import_job_id: string | null;
      receipts: number;
      voided: boolean;
    }[],
  );
}

/** Commission accrual requests queued for the payments of an enrolment (issue #87 AC5: none for imported ones). */
export async function commissionJobsOf(t: SeedCenter, enrolmentId: string): Promise<number> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select count(*)::int as n from commission_accrual_job j join payment p on p.id = j.payment_id where p.enrolment_id = ${enrolmentId}`)) as unknown as { n: number }[];
    return r.n;
  });
}

/** Commission reversal requests (`refund_recorded`) queued for the refunds of an enrolment (issue #121 AC3). */
export async function refundCommissionJobsOf(t: SeedCenter, enrolmentId: string): Promise<number> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select count(*)::int as n from commission_accrual_job j join refund r on r.id = j.refund_id
                                       where r.enrolment_id = ${enrolmentId} and j.event = 'refund_recorded'`)) as unknown as { n: number }[];
    return r.n;
  });
}

/**
 * How far the branch's receipt counters are ahead of the receipts issued: the largest value of
 * (next number - 1 - highest issued sequence) over the counters, 0 when there is none. A number
 * consumed without a receipt raises it (issue #87 AC4: imported payments take none). Compare two
 * readings rather than expecting 0: other specs reset counters when they remove their payments.
 */
export async function receiptCounterSlack(t: SeedCenter, branchId: string): Promise<number> {
  return asOwner(t, async (tx) => {
    const rows = (await tx.execute(sql`select
        (c.next_number - 1 - coalesce((select max(substring(r.receipt_number from '(\\d+)$')::bigint)
                                         from receipt r join tenant tn on tn.id = r.tenant_id
                                        where r.tenant_id = c.tenant_id and r.branch_id = c.branch_id
                                          and (c.year = 0 or extract(year from r.issued_at at time zone tn.time_zone) = c.year)), 0))::int as slack
      from receipt_counter c where c.branch_id = ${branchId}`)) as unknown as { slack: number }[];
    return Math.max(0, ...rows.map((r) => r.slack));
  });
}

/** The id of the student's enrolment starting on `startDate` (YYYY-MM-DD), as the owner. */
export async function enrolmentIdStartingOn(t: SeedCenter, studentId: string, startDate: string): Promise<string> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select id::text from enrolment where student_id = ${studentId} and start_date = ${startDate}`)) as unknown as { id: string }[];
    if (!r) throw new Error(`no enrolment of ${studentId} starting ${startDate}`);
    return r.id;
  });
}

export type StoredSettingRow = { key: string; value: unknown; version: number };

/** Stored `tenant_setting` rows of the seed center for `keys` (the owner's context, RLS applies). */
export async function settingRowsOf(t: SeedCenter, keys: string[]): Promise<StoredSettingRow[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select key, value, version from tenant_setting
      where tenant_id = ${t.id} and key in ${keys} order by key`)) as unknown as StoredSettingRow[],
  );
}

/** Removes the stored rows of `keys`: the center follows the defaults again (end-to-end clean-up). */
export async function clearSettings(t: SeedCenter, keys: string[]): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`delete from tenant_setting where tenant_id = ${t.id} and key in ${keys}`);
  });
}

/** Stores a value as another user would have (fixture for the stale-version test). */
export async function putSetting(t: SeedCenter, key: string, value: unknown): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`insert into tenant_setting (tenant_id, key, value, updated_by)
      values (${t.id}, ${key}, ${JSON.stringify(value)}::jsonb, ${seedUser(t, "owner").id})
      on conflict (tenant_id, key) do update set value = excluded.value, version = tenant_setting.version + 1`);
  });
}

/**
 * Guardians of a fixture student (registration form, issue #88): fake parents with the given fake
 * phones (0100xxxxxx). Remove with removeGuardiansOf BEFORE deleteScheduleFixture.
 */
export async function addGuardiansTo(
  t: SeedCenter,
  studentId: string,
  guardians: { fullName: string; phone: string; relationship: "mother" | "father" | "grandmother" | "grandfather" | "guardian" | "other"; isPrimary: boolean }[],
): Promise<void> {
  await asOwner(t, async (tx) => {
    for (const g of guardians) {
      const row = ((await tx.execute(sql`insert into guardian (tenant_id, full_name, phone) values (${t.id}, ${g.fullName}, ${g.phone}) returning id`)) as unknown as { id: string }[])[0];
      await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
        values (${t.id}, ${studentId}, ${row.id}, ${g.relationship}, ${g.isPrimary})`);
    }
  });
}

/** Removes the guardians linked to a fixture student (and their links). */
export async function removeGuardiansOf(t: SeedCenter, studentId: string): Promise<void> {
  await asOwner(t, async (tx) => {
    const ids = ((await tx.execute(sql`select guardian_id as id from student_guardian where student_id = ${studentId}`)) as unknown as { id: string }[]).map((r) => r.id);
    await tx.execute(sql`delete from student_guardian where student_id = ${studentId}`);
    for (const id of ids) await tx.execute(sql`delete from guardian where id = ${id}`);
  });
}

/** A fake student with an enrolment that has NO agreed price (registration form blocked state). Remove with deleteScheduleFixture. */
export async function insertUnpricedEnrolment(
  t: SeedCenter,
  input: { code: string; fullName: string; branchId: string; courseId: string; startDate: string },
): Promise<ScheduleFixture> {
  return asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    const s = await one<{ id: string }>(
      sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${t.id}, ${input.branchId}, ${input.code}, ${input.fullName}) returning id`,
    );
    const e = await one<{ id: string }>(
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, source)
          values (${t.id}, ${input.branchId}, ${s.id}, ${input.courseId}, ${input.startDate}, 'manual') returning id`,
    );
    return { studentId: s.id, enrolmentId: e.id, priceVnd: 0, startDate: input.startDate };
  });
}

// ===== Overdue follow-up tasks (issue #118) ======================================================

/**
 * Runs the daily overdue job's database call for a seed center as the `system` actor (what
 * src/jobs/overdue-sync.ts does), so tasks exist without waiting for the schedule. Returns how
 * many tasks it opened and closed (no audit entries: the job's own audit is tested in tests/db).
 */
export async function runOverdueSync(t: SeedCenter): Promise<{ created: number; closed: number }> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    const rows = await withTenant({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) }, async (tx) =>
      (await tx.execute(sql`select change from app_follow_up_overdue_sync(null::date)`)) as unknown as { change: string }[], db);
    return { created: rows.filter((r) => r.change === "created").length, closed: rows.filter((r) => r.change === "closed").length };
  } finally {
    await close();
  }
}

export type FollowUpTaskRow = { id: string; status: string; assigned_user_id: string | null; outcome: string | null; kind: string };

/** Follow-up tasks of an enrolment (as the owner). */
export async function followUpTasksOf(t: SeedCenter, enrolmentId: string): Promise<FollowUpTaskRow[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select id, status, assigned_user_id, outcome, kind from follow_up_task where enrolment_id = ${enrolmentId} order by created_at, id`)) as unknown as FollowUpTaskRow[],
  );
}

/** Removes the follow-up tasks of fixture enrolments and the audit entries about them (before deleting the enrolment). */
export async function deleteFollowUpTasksOf(t: SeedCenter, enrolmentIds: string[]): Promise<void> {
  if (enrolmentIds.length === 0) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove follow-up task fixtures (see .env.example)");
  await withRlsLifted(ownerUrl, ["follow_up_task", "audit_log"], async (q) => {
      const ids = ((await q`select id from follow_up_task where tenant_id = ${t.id} and enrolment_id in ${q(enrolmentIds)}`) as unknown as { id: string }[]).map((r) => r.id);
      if (ids.length > 0) {
        await q`delete from audit_log where tenant_id = ${t.id} and entity_id in ${q(ids)}`;
        await q`delete from follow_up_task where tenant_id = ${t.id} and id in ${q(ids)}`;
      }
      await q`delete from audit_log where tenant_id = ${t.id} and data->>'enrolmentId' in ${q(enrolmentIds)}`;
  });
}

/**
 * Removes open overdue follow-up tasks of a branch that earlier specs of a run left behind (the
 * branch list is paged by 50, oldest first, so they can push a fixture's task off page one),
 * with the audit entries about them. Spares the tasks of enrolments whose student code starts
 * with `keepCodePrefix` (the calling spec's own fixtures, which another Playwright project may be
 * using right now) and any task created in the last `graceSeconds`, which a spec running in
 * parallel may still be about to read.
 */
export async function deleteStaleOpenFollowUpTasksIn(t: SeedCenter, branchId: string, keepCodePrefix: string, graceSeconds = 120): Promise<number> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove follow-up task fixtures (see .env.example)");
  let removed = 0;
  await withRlsLifted(ownerUrl, ["follow_up_task", "audit_log"], async (q) => {
    const ids = (
      (await q`select ft.id from follow_up_task ft join student s on s.tenant_id = ft.tenant_id and s.id = ft.student_id
        where ft.tenant_id = ${t.id} and ft.branch_id = ${branchId} and ft.status = 'open' and ft.kind = 'overdue'
          and s.student_code not like ${`${keepCodePrefix}%`} and ft.created_at < now() - make_interval(secs => ${graceSeconds})`) as unknown as { id: string }[]
    ).map((r) => r.id);
    if (ids.length === 0) return;
    await q`delete from audit_log where tenant_id = ${t.id} and entity_id in ${q(ids)}`;
    await q`delete from follow_up_task where tenant_id = ${t.id} and id in ${q(ids)}`;
    removed = ids.length;
  });
  return removed;
}

/**
 * The advisory lock app_renewal_sync takes (per tenant, transaction scoped): `'renewal_sync:' || tenant_id`.
 *
 * Root cause of the fixture race (#127): the sync is tenant-wide, not per fixture. It reads every
 * active enrolment of the tenant that has a rule and then inserts renewals in a later statement
 * (READ COMMITTED), so a fixture that another Playwright worker (phone and desktop run the same
 * spec at once on one database) deletes in between made the INSERT fail with renewal_enrolment_fk;
 * the reverse also happens (the sync gives a renewal to an enrolment a cleanup is deleting, then the
 * enrolment delete fails). Every renewal fixture cleanup therefore takes this lock, so a delete
 * and a sync never overlap, however many workers or shards share a database.
 */
export const RENEWAL_SYNC_LOCK = "renewal_sync:";

export type RenewalFixture = { studentId: string; enrolmentId: string; renewalId: string };

/**
 * Renewal fixture (issue #127): a fake student of `branchId` with a manual enrolment of `courseId`
 * (3 sessions bought, credited to `salespersonUserId`, starting today in the tenant's time zone), the
 * course's rule at the branch (the seed's: 3 sessions left, no next course; created if missing, never
 * overwritten, because the rule test edits that row at the same time and any threshold from 3 up fits a
 * fixture with 3 sessions left), then the daily sync as the
 * system actor, so the enrolment is due and has its follow-up task. `nextCourseId`, when given, is
 * then set on the renewal itself. Remove with deleteRenewalFixture.
 */
export async function insertRenewalFixture(
  t: SeedCenter,
  input: { code: string; fullName: string; branchId: string; courseId: string; salespersonUserId: string; nextCourseId?: string },
): Promise<RenewalFixture> {
  const created = await asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    await tx.execute(sql`insert into renewal_rule (tenant_id, branch_id, course_id, sessions_left_threshold)
      values (${t.id}, ${input.branchId}, ${input.courseId}, 3)
      on conflict (tenant_id, course_id, branch_id) do nothing`);
    const s = await one<{ id: string }>(
      sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${t.id}, ${input.branchId}, ${input.code}, ${input.fullName}) returning id`,
    );
    const e = await one<{ id: string }>(
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id, source)
          values (${t.id}, ${input.branchId}, ${s.id}, ${input.courseId}, (now() at time zone (select time_zone from tenant where id = ${t.id}))::date, 3, ${input.salespersonUserId}, 'manual') returning id`,
    );
    await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
      values (${t.id}, ${input.branchId}, ${e.id}, 1,
              (select fee_vnd from course_fee where course_id = ${input.courseId} and branch_id = ${input.branchId}),
              (select fee_vnd from course_fee where course_id = ${input.courseId} and branch_id = ${input.branchId}))`);
    return { studentId: s.id, enrolmentId: e.id };
  });
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    const renewalId = await withTenant({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) }, async (tx) => {
      await tx.execute(sql`select * from app_renewal_sync(null::date)`);
      return ((await tx.execute(sql`select id from renewal where enrolment_id = ${created.enrolmentId}`)) as unknown as { id: string }[])[0].id;
    }, db);
    // The next course is set on the renewal itself (as staff do), not through the shared rule row:
    // another worker's fixture resets the rule's next course, which would race with this one.
    if (input.nextCourseId) await asOwner(t, (tx) => tx.execute(sql`update renewal set next_course_id = ${input.nextCourseId} where id = ${renewalId}`));
    return { ...created, renewalId };
  } finally {
    await close();
  }
}

export type RenewalState = { status: string; last_contact_note: string | null; lost_reason: string | null; lost_note: string | null; version: number };

/** A renewal as stored (as the owner). */
export async function renewalStateOf(t: SeedCenter, renewalId: string): Promise<RenewalState> {
  return asOwner(t, async (tx) =>
    ((await tx.execute(sql`select status, last_contact_note, lost_reason, lost_note, version from renewal where id = ${renewalId}`)) as unknown as RenewalState[])[0],
  );
}

/** The sessions-left threshold of a course's rule at a branch (as the owner), or null. */
export async function renewalRuleOf(t: SeedCenter, courseId: string, branchId: string): Promise<{ sessions_left_threshold: number | null; days_before_end: number | null } | null> {
  return asOwner(t, async (tx) =>
    ((await tx.execute(sql`select sessions_left_threshold, days_before_end from renewal_rule where course_id = ${courseId} and branch_id = ${branchId}`)) as unknown as { sessions_left_threshold: number | null; days_before_end: number | null }[])[0] ?? null,
  );
}

/** Puts a course's rule back to 14 days / 3 sessions (the seed's) and removes the rule audit entries a test wrote. */
export async function restoreSeedRenewalRule(t: SeedCenter, courseId: string, branchIds: string[]): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to restore renewal rules (see .env.example)");
  await withRlsLifted(ownerUrl, ["audit_log", "renewal_rule"], async (q) => {
    await q`update renewal_rule set sessions_left_threshold = 3, days_before_end = 14, next_course_id = null where tenant_id = ${t.id} and course_id = ${courseId} and branch_id in ${q(branchIds)}`;
    // Only this course and these branches' rule entries (other tests' entries stay).
    await q`delete from audit_log where tenant_id = ${t.id} and action like 'renewal\_rule.%'
      and branch_id in ${q(branchIds)} and data->>'courseId' = ${courseId}`;
  });
}

/**
 * Removes a renewal fixture: audit entries, task, renewal (found by enrolment, so a renewal a
 * concurrent sync made is removed too), then the enrolment (price cascades) and student. Both steps
 * hold the sync's advisory lock (RENEWAL_SYNC_LOCK) so no sync runs against a half-deleted
 * fixture; if a sync made a renewal between the two steps the enrolment delete fails on the
 * foreign key and the whole removal runs again.
 */
export async function deleteRenewalFixture(t: SeedCenter, f: RenewalFixture | undefined): Promise<void> {
  if (!f) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove renewal fixtures (see .env.example)");
  for (let attempt = 1; ; attempt++) {
    await withRlsLifted(
      ownerUrl,
      ["follow_up_task", "audit_log", "renewal"],
      async (q) => {
        const renewals = ((await q`select id from renewal where tenant_id = ${t.id} and enrolment_id = ${f.enrolmentId}`) as unknown as { id: string }[]).map((r) => r.id);
        const tasks = ((await q`select id from follow_up_task where tenant_id = ${t.id} and enrolment_id = ${f.enrolmentId} and kind = 'renewal'`) as unknown as { id: string }[]).map((r) => r.id);
        const ids = [...renewals, ...tasks];
        await q`delete from audit_log where tenant_id = ${t.id} and (data->>'enrolmentId' = ${f.enrolmentId} ${ids.length ? q`or entity_id in ${q(ids)}` : q``})`;
        await q`delete from follow_up_task where tenant_id = ${t.id} and enrolment_id = ${f.enrolmentId} and kind = 'renewal'`;
        await q`delete from renewal where tenant_id = ${t.id} and enrolment_id = ${f.enrolmentId}`;
      },
      { renewalSyncOf: t.id },
    );
    try {
      await asOwner(t, async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${RENEWAL_SYNC_LOCK + t.id}, 0))`);
        // Every enrolment of the fixture student (a test may have enrolled them again), then the student.
        await tx.execute(sql`delete from enrolment where student_id = ${f.studentId}`);
        await tx.execute(sql`delete from student where id = ${f.studentId}`);
      });
      return;
    } catch (e) {
      const code = (e as { code?: string; cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code;
      if (code !== "23503" || attempt >= 5) throw e;
    }
  }
}

const extraEnrolments = new Map<string, string[]>();
const attendedClasses = new Map<string, { classId: string; roomId: string }>();

/**
 * Gives a schedule fixture's enrolment a class place and `count` past sessions with attendance
 * (issue #121: sessions used and left). One open class of the enrolment's course in `branchId`,
 * its sessions on the days before today (one a day, 08:00 local), every mark `present`; the
 * place opens before the first session. Removed by deletePaymentFixture (and deleteScheduleFixture
 * callers must remove it first with deleteAttendedClassOf).
 */
export async function attendFixture(
  t: SeedCenter,
  f: ScheduleFixture,
  input: { code: string; branchId: string; courseId: string; teacherId: string; count: number; extraEnrolment?: boolean },
): Promise<{ classId: string; roomId: string }> {
  const created = await asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    const today = (await one<{ d: string }>(sql`select (now() at time zone tn.time_zone)::date::text as d from tenant tn where tn.id = ${t.id}`)).d;
    const room = await one<{ id: string }>(sql`insert into room (tenant_id, branch_id, name, capacity) values (${t.id}, ${input.branchId}, ${`Phòng ${input.code}`}, 12) returning id`);
    const cls = await one<{ id: string }>(
      sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, status)
          values (${t.id}, ${input.branchId}, ${input.courseId}, ${input.code}, ${`Lớp ${input.code} (Mẫu)`}, ${input.teacherId}, ${room.id},
                  (${today}::date - (${input.count + 1})::int), 12, 'open') returning id`,
    );
    const ce = await one<{ id: string }>(
      sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on)
          values (${t.id}, ${input.branchId}, ${cls.id}, ${f.enrolmentId}, ${f.studentId}, (${today}::date - (${input.count + 1})::int)) returning id`,
    );
    for (let i = 1; i <= input.count; i++) {
      const day = input.count - i + 1; // session 1 is the oldest
      const ss = await one<{ id: string }>(
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, status)
            values (${t.id}, ${input.branchId}, ${cls.id}, ${i},
                    ((${today}::date - (${day})::int)::timestamp + interval '8 hours') at time zone (select time_zone from tenant where id = ${t.id}),
                    ((${today}::date - (${day})::int)::timestamp + interval '9 hours 30 minutes') at time zone (select time_zone from tenant where id = ${t.id}),
                    ${room.id}, ${input.teacherId}, 'taught') returning id`,
      );
      await tx.execute(sql`insert into attendance (tenant_id, branch_id, class_session_id, class_id, class_enrolment_id, student_id, status)
        values (${t.id}, ${input.branchId}, ${ss.id}, ${cls.id}, ${ce.id}, ${f.studentId}, 'present')`);
    }
    return { classId: cls.id, roomId: room.id };
  });
  attendedClasses.set(f.enrolmentId, created);
  return created;
}

/** Removes the class made by attendFixture() for a fixture (its marks, place, sessions, class and room). */
export async function deleteAttendedClassOf(t: SeedCenter, f: ScheduleFixture): Promise<void> {
  const c = attendedClasses.get(f.enrolmentId);
  if (!c) return;
  await asOwner(t, async (tx) => {
    await tx.execute(sql`delete from attendance where class_id = ${c.classId}`);
    await tx.execute(sql`delete from class_enrolment where class_id = ${c.classId}`);
    await tx.execute(sql`delete from class where id = ${c.classId}`);
    await tx.execute(sql`delete from room where id = ${c.roomId}`);
  });
  attendedClasses.delete(f.enrolmentId);
}

/** The class places of an enrolment (issue #121: a full refund closes them), oldest first. */
export async function classPlacesOf(t: SeedCenter, enrolmentId: string): Promise<{ joined_on: string; left_on: string | null }[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select joined_on::text, left_on::text from class_enrolment where enrolment_id = ${enrolmentId} order by joined_on`)) as unknown as { joined_on: string; left_on: string | null }[],
  );
}

/** An enrolment's status and the student's status and leaving reason, as stored. */
export async function enrolmentAndStudentOf(
  t: SeedCenter,
  f: ScheduleFixture,
): Promise<{ enrolment_status: string; student_status: string; leaving_reason: string | null }> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select e.status as enrolment_status, s.status as student_status, s.leaving_reason
        from enrolment e join student s on s.id = e.student_id where e.id = ${f.enrolmentId}`)) as unknown as {
      enrolment_status: string;
      student_status: string;
      leaving_reason: string | null;
    }[];
    return r;
  });
}

/** Another active enrolment for the fixture's student (a second course), so the leaving question is not asked (#121 AC4). */
export async function addActiveEnrolment(t: SeedCenter, f: ScheduleFixture, input: { branchId: string; courseId: string; startDate: string }): Promise<string> {
  const id = await asOwner(t, async (tx) => {
    const [e] = (await tx.execute(
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, source)
          values (${t.id}, ${input.branchId}, ${f.studentId}, ${input.courseId}, ${input.startDate}, 'manual') returning id`,
    )) as unknown as { id: string }[];
    return e.id;
  });
  extraEnrolments.set(f.enrolmentId, [...(extraEnrolments.get(f.enrolmentId) ?? []), id]);
  return id;
}

/** Audit entries with `action` about one enrolment (`data.enrolmentId`), oldest first: exact, whatever else runs in parallel. */
export async function auditEntriesOfEnrolment(t: SeedCenter, action: string, enrolmentId: string): Promise<(AuditEntry & { actor_user_id: string | null })[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select action, entity_type, entity_id, branch_id, data, actor_user_id from audit_log
      where action = ${action} and data->>'enrolmentId' = ${enrolmentId} order by id`)) as unknown as (AuditEntry & { actor_user_id: string | null })[],
  );
}

/** Audit entries with `action` about one entity id, oldest first. */
export async function auditEntriesOfEntity(t: SeedCenter, action: string, entityId: string): Promise<AuditEntry[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select action, entity_type, entity_id, branch_id, data from audit_log where action = ${action} and entity_id = ${entityId} order by id`)) as unknown as AuditEntry[],
  );
}

/** Refund rows of an enrolment as stored, oldest first. */
export async function refundsOf(t: SeedCenter, enrolmentId: string): Promise<{ id: string; status: string; amount_vnd: string; sessions_returned: number | null; ends_enrolment: boolean }[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select id, status, amount_vnd::text, sessions_returned, ends_enrolment from refund where enrolment_id = ${enrolmentId} order by created_at, id`)) as unknown as {
      id: string;
      status: string;
      amount_vnd: string;
      sessions_returned: number | null;
      ends_enrolment: boolean;
    }[],
  );
}

type RefundFixtureInput = { amountVnd: number; priceReleasedVnd: number; sessionsReturned: number | null; endsEnrolment: boolean; effectiveOn: string; reason: string };

/** Requests a refund as the accountant through app_request_refund() and leaves it pending (issue #121 fixtures). Returns the refund id. */
export async function requestRefundFixture(t: SeedCenter, enrolmentId: string, input: RefundFixtureInput): Promise<string> {
  return asRole(t, "accountant", async (tx) => {
    const [r] = (await tx.execute(
      sql`select refund_id from app_request_refund(${enrolmentId}::uuid, ${input.amountVnd}::bigint, ${input.priceReleasedVnd}::bigint,
            ${input.sessionsReturned}::integer, ${input.endsEnrolment}::boolean, ${input.effectiveOn}::date, ${input.reason}::text, null::text, null::timestamptz, gen_random_uuid())`,
    )) as unknown as { refund_id: string }[];
    return r.refund_id;
  });
}

/**
 * Records a refund through the database functions: requested by the accountant, approved by the
 * branch manager (a second person, defaults row 122), as RLS-bound app-role calls. Returns the
 * refund id. For fixtures of tests about something else (e.g. the void warning).
 */
export async function recordRefundFixture(t: SeedCenter, enrolmentId: string, input: RefundFixtureInput): Promise<string> {
  const refundId = await requestRefundFixture(t, enrolmentId, input);
  await asRole(t, "branch_manager", async (tx) => {
    await tx.execute(sql`select * from app_decide_refund(${refundId}::uuid, true, 'cash', now() - interval '1 minute', null::text)`);
  });
  return refundId;
}

/** The transfer of an enrolment (issue #122) and the new enrolment, as stored; null when it was not transferred. */
export async function transferOf(
  t: SeedCenter,
  fromEnrolmentId: string,
): Promise<{ id: string; kind: string; to_enrolment_id: string; to_branch_id: string; transfer_on: string; carried_vnd: string; released_vnd: string; new_status: string; student_branch_id: string; old_status: string } | null> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select tr.id, tr.kind, tr.to_enrolment_id, tr.to_branch_id, tr.transfer_on::text as transfer_on,
        (select amount_vnd::text from transfer_amount a where a.transfer_id = tr.id and a.direction = 'out') as carried_vnd,
        (select price_released_vnd::text from transfer_amount a where a.transfer_id = tr.id and a.direction = 'out') as released_vnd,
        ne.status as new_status, s.branch_id as student_branch_id, oe.status as old_status
      from transfer tr join enrolment ne on ne.id = tr.to_enrolment_id join enrolment oe on oe.id = tr.from_enrolment_id join student s on s.id = oe.student_id
     where tr.from_enrolment_id = ${fromEnrolmentId}`)) as unknown as {
      id: string; kind: string; to_enrolment_id: string; to_branch_id: string; transfer_on: string; carried_vnd: string; released_vnd: string; new_status: string; student_branch_id: string; old_status: string;
    }[];
    return r ?? null;
  });
}

/**
 * Removes the transfers made from an enrolment (issue #122), the enrolments they created, their
 * amounts and audit entries, so deleteScheduleFixture can delete the fixture. Run before it. The
 * student may have moved to another branch: the student row is only removed by the caller's
 * clean-up (deleteScheduleFixture deletes it by id).
 */
export async function deleteTransfersFrom(t: SeedCenter, f: ScheduleFixture | undefined): Promise<void> {
  if (!f) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove transfer fixtures (see .env.example)");
  await withRlsLifted(ownerUrl, ["transfer", "transfer_amount", "audit_log", "enrolment", "enrolment_price", "class_enrolment", "commission_accrual_job"], async (q) => {
    const made = (await q`select id, to_enrolment_id from transfer where tenant_id = ${t.id} and from_enrolment_id = ${f.enrolmentId}`) as unknown as { id: string; to_enrolment_id: string }[];
    for (const m of made) {
      await q`delete from audit_log where tenant_id = ${t.id} and entity_id in (${m.to_enrolment_id}, ${f.enrolmentId}) and action = 'enrolment.transferred'`;
      await q`delete from audit_log where tenant_id = ${t.id} and action = 'class.student_added' and data->>'enrolmentId' = ${m.to_enrolment_id}`;
      await q`delete from transfer_amount where tenant_id = ${t.id} and transfer_id = ${m.id}`;
      await q`delete from transfer where tenant_id = ${t.id} and id = ${m.id}`;
      await q`delete from class_enrolment where tenant_id = ${t.id} and enrolment_id = ${m.to_enrolment_id}`;
      await q`delete from enrolment_price where tenant_id = ${t.id} and enrolment_id = ${m.to_enrolment_id}`;
      await q`delete from enrolment where tenant_id = ${t.id} and id = ${m.to_enrolment_id}`;
    }
  });
}

/** An enrolment as stored (issue #122 QA): where it is, what it costs, since when, and its price revisions. */
export async function enrolmentRowOf(
  t: SeedCenter,
  enrolmentId: string,
): Promise<{ branch_id: string; course_id: string; start_date: string; status: string; agreed_price_vnd: string | null; list_price_vnd: string | null; fee_vnd: string | null }> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select e.branch_id, e.course_id, e.start_date::text as start_date, e.status,
        (select agreed_price_vnd::text from enrolment_price p where p.enrolment_id = e.id order by revision desc limit 1) as agreed_price_vnd,
        (select list_price_vnd::text from enrolment_price p where p.enrolment_id = e.id order by revision desc limit 1) as list_price_vnd,
        (select fee_vnd::text from course_fee f where f.course_id = e.course_id and f.branch_id = e.branch_id) as fee_vnd
      from enrolment e where e.id = ${enrolmentId}`)) as unknown as {
      branch_id: string; course_id: string; start_date: string; status: string; agreed_price_vnd: string | null; list_price_vnd: string | null; fee_vnd: string | null;
    }[];
    return r;
  });
}

const openClasses: { classId: string; roomId: string }[] = [];

/** An open class of `courseId` at `branchId` with no sessions and no students (placement target, issue #122). Remove with deleteOpenClasses(). */
export async function insertOpenClass(t: SeedCenter, input: { code: string; branchId: string; courseId: string; teacherId: string }): Promise<{ classId: string; name: string }> {
  const r = await asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    const room = await one<{ id: string }>(sql`insert into room (tenant_id, branch_id, name, capacity) values (${t.id}, ${input.branchId}, ${`Phòng ${input.code}`}, 12) returning id`);
    const name = `Lớp ${input.code} (Mẫu)`;
    const cls = await one<{ id: string }>(
      sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, status)
          values (${t.id}, ${input.branchId}, ${input.courseId}, ${input.code}, ${name}, ${input.teacherId}, ${room.id},
                  (now() at time zone (select time_zone from tenant where id = ${t.id}))::date - 1, 12, 'open') returning id`,
    );
    return { classId: cls.id, roomId: room.id, name };
  });
  openClasses.push({ classId: r.classId, roomId: r.roomId });
  return { classId: r.classId, name: r.name };
}

/** Removes the classes made by insertOpenClass (run after deleteTransfersFrom, which removes the roster places). */
export async function deleteOpenClasses(t: SeedCenter): Promise<void> {
  const mine = openClasses.splice(0);
  if (mine.length === 0) return;
  await asOwner(t, async (tx) => {
    for (const c of mine) {
      await tx.execute(sql`delete from class_enrolment where class_id = ${c.classId}`);
      await tx.execute(sql`delete from class where id = ${c.classId}`);
      await tx.execute(sql`delete from room where id = ${c.roomId}`);
    }
  });
}

/** Number of active class places of an enrolment (left_on null), issue #122. */
export async function activePlacesOf(t: SeedCenter, enrolmentId: string): Promise<number> {
  return asOwner(t, async (tx) => ((await tx.execute(sql`select count(*)::int as n from class_enrolment where enrolment_id = ${enrolmentId} and left_on is null`)) as unknown as { n: number }[])[0].n);
}

/** Issue #123: a pause as the owner (an active one the page can show), for tests that do not click through the dialog. */
export async function insertPauseFixture(t: SeedCenter, input: { enrolmentId: string; branchId: string; startsOn: string; endsOn: string; reason?: string }): Promise<string> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(
      sql`insert into pause (tenant_id, branch_id, enrolment_id, starts_on, ends_on, reason)
          values (${t.id}, ${input.branchId}, ${input.enrolmentId}, ${input.startsOn}, ${input.endsOn}, ${input.reason ?? "Gia đình đi xa (mẫu)"}) returning id`,
    )) as unknown as { id: string }[];
    return r.id;
  });
}

/** Issue #123: the pauses of an enrolment as stored, newest first, with the audit entries about them. */
export async function pausesOf(
  t: SeedCenter,
  enrolmentId: string,
): Promise<{ id: string; starts_on: string; ends_on: string; reason: string; sessions_frozen: number | null; status: string; version: number }[]> {
  return asOwner(
    t,
    async (tx) =>
      (await tx.execute(sql`select id, starts_on::text, ends_on::text, reason, sessions_frozen, status, version from pause where enrolment_id = ${enrolmentId} order by starts_on desc`)) as unknown as {
        id: string;
        starts_on: string;
        ends_on: string;
        reason: string;
        sessions_frozen: number | null;
        status: string;
        version: number;
      }[],
  );
}

/** Issue #123: removes the pauses of an enrolment and their audit entries (before the enrolment fixture goes). */
export async function deletePausesOf(t: SeedCenter, enrolmentId: string | undefined): Promise<void> {
  if (!enrolmentId) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove pause fixtures (see .env.example)");
  await withRlsLifted(ownerUrl, ["pause", "audit_log"], async (q) => {
    await q`delete from audit_log where tenant_id = ${t.id} and action in ('enrolment.paused', 'enrolment.pause_changed') and data->>'enrolmentId' = ${enrolmentId}`;
    await q`delete from pause where tenant_id = ${t.id} and enrolment_id = ${enrolmentId}`;
  });
}

// ---- Commission rules (issue #151) ----

/** Removes the unused commission rules an end-to-end test created, by branch and exact percent (basis points). */
export async function deleteCommissionRulesWithPercent(t: SeedCenter, percentBps: number[]): Promise<void> {
  if (percentBps.length === 0) return;
  await asOwner(t, async (tx) => {
    for (const bp of percentBps) await tx.execute(sql`delete from commission_rule where tenant_id = ${t.id} and kind = 'percent' and percent_bp = ${bp}`);
  });
}

/** Commission rules with this exact percent (basis points), as stored. */
export async function commissionRulesWithPercent(
  t: SeedCenter,
  bp: number,
): Promise<{ id: string; branch_id: string; course_id: string | null; enrolment_kind: string; from_month: string; to_month: string | null }[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select id, branch_id, course_id, enrolment_kind, from_month::text, to_month::text from commission_rule
      where tenant_id = ${t.id} and kind = 'percent' and percent_bp = ${bp} order by branch_id`)) as unknown as {
      id: string;
      branch_id: string;
      course_id: string | null;
      enrolment_kind: string;
      from_month: string;
      to_month: string | null;
    }[],
  );
}

/** A percent rule at one branch (fixture for the end and delete flows). Returns its id. */
export async function insertCommissionRuleFixture(t: SeedCenter, v: { branchId: string; enrolmentKind: string; percentBp: number; fromMonth: string }): Promise<string> {
  return asOwner(t, async (tx) => {
    const [row] = (await tx.execute(sql`insert into commission_rule (tenant_id, branch_id, kind, enrolment_kind, percent_bp, from_month)
      values (${t.id}, ${v.branchId}, 'percent', ${v.enrolmentKind}, ${v.percentBp}, ${v.fromMonth}) returning id`)) as unknown as { id: string }[];
    return row.id;
  });
}

// ----- Lead assignment (issue #109) ---------------------------------------------------------------

/** An extra fake sales user at a branch (so the round-robin and the pickers have someone to offer). */
export async function insertSalesUserFixture(t: SeedCenter, input: { id: string; fullName: string; branchId: string }): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`insert into app_user (id, tenant_id, email, full_name, role, status)
      values (${input.id}, ${t.id}, ${`${input.id}@mau-a.example`}, ${input.fullName}, 'sales', 'active')`);
    await tx.execute(sql`insert into user_branch (tenant_id, user_id, branch_id) values (${t.id}, ${input.id}, ${input.branchId})`);
  });
}

/** Deactivates a user (the "has left" case). */
export async function disableUser(t: SeedCenter, userId: string): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`update app_user set status = 'disabled' where tenant_id = ${t.id} and id = ${userId}`);
  });
}

/** Adds a lead (a student in status `lead` and its pipeline row) as the owner; `assignee` null = unassigned. */
export async function insertLeadFixture(t: SeedCenter, input: { name: string; branchId: string; assignee: string | null }): Promise<string> {
  return asOwner(t, async (tx) => {
    const [{ codes }] = (await tx.execute(sql`select app_next_student_codes(1) as codes`)) as unknown as { codes: string[] }[];
    const [s] = (await tx.execute(sql`insert into student (tenant_id, branch_id, student_code, full_name, status)
      values (${t.id}, ${input.branchId}, ${codes[0]}, ${input.name}, 'lead') returning id`)) as unknown as { id: string }[];
    await tx.execute(sql`insert into lead (tenant_id, student_id, branch_id, assigned_user_id, lead_source_id)
      values (${t.id}, ${s.id}, ${input.branchId}, ${input.assignee},
              (select id from lead_source where tenant_id = ${t.id} and system_key = 'facebook'))`);
    return s.id;
  });
}

export async function leadAssigneeOf(t: SeedCenter, studentId: string): Promise<string | null> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select assigned_user_id as id from lead where tenant_id = ${t.id} and student_id = ${studentId}`)) as unknown as { id: string | null }[];
    return r?.id ?? null;
  });
}

/**
 * Removes what lead-assignment tests made: the named students (and their leads, history, parents
 * and audit entries) and the extra sales users, and puts the branch's round-robin pointer back.
 * As the database owner with row-level security lifted on those tables (withRlsLifted).
 */
export async function deleteLeadAssignmentFixtures(
  t: SeedCenter,
  f: { studentNames: string[]; userIds: string[]; pointer?: { branchId: string; lastUserId: string | null } },
): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed for clean-up (see .env.example)");
  const tables = ["audit_log", "lead_stage_event", "lead", "lead_assignment_pointer", "student_guardian", "guardian", "student", "user_branch", "app_user"];
  await withRlsLifted(ownerUrl, tables, async (q) => {
    for (const table of ["audit_log", "lead_stage_event"]) await q.unsafe(`alter table ${table} disable trigger user`);
    const students = f.studentNames.length === 0 ? [] : await q<{ id: string }[]>`select id from student where tenant_id = ${t.id} and full_name in ${q(f.studentNames)}`;
    const ids = students.map((s) => s.id);
    if (ids.length > 0) {
      await q`delete from audit_log where tenant_id = ${t.id} and entity_id in ${q(ids)}`;
      await q`delete from lead_stage_event where tenant_id = ${t.id} and student_id in ${q(ids)}`;
      await q`delete from lead where tenant_id = ${t.id} and student_id in ${q(ids)}`;
      const guardians = await q<{ guardian_id: string }[]>`select guardian_id from student_guardian where tenant_id = ${t.id} and student_id in ${q(ids)}`;
      await q`delete from student_guardian where tenant_id = ${t.id} and student_id in ${q(ids)}`;
      if (guardians.length > 0) await q`delete from guardian where tenant_id = ${t.id} and id in ${q(guardians.map((g) => g.guardian_id))}`;
      await q`delete from student where tenant_id = ${t.id} and id in ${q(ids)}`;
    }
    if (f.pointer) await q`update lead_assignment_pointer set last_user_id = ${f.pointer.lastUserId} where tenant_id = ${t.id} and branch_id = ${f.pointer.branchId}`;
    if (f.userIds.length > 0) {
      await q`delete from audit_log where tenant_id = ${t.id} and actor_user_id in ${q(f.userIds)}`;
      await q`delete from user_branch where tenant_id = ${t.id} and user_id in ${q(f.userIds)}`;
      await q`delete from app_user where tenant_id = ${t.id} and id in ${q(f.userIds)}`;
    }
    for (const table of ["audit_log", "lead_stage_event"]) await q.unsafe(`alter table ${table} enable trigger user`);
  });
}

/** The round-robin pointer of a branch (to put it back after a test). */
export async function leadPointerOf(t: SeedCenter, branchId: string): Promise<string | null> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select last_user_id as id from lead_assignment_pointer where tenant_id = ${t.id} and branch_id = ${branchId}`)) as unknown as { id: string | null }[];
    return r?.id ?? null;
  });
}

// ----- Commission read side (issue #152) ----------------------------------------------------------

/**
 * Runs the commission accrual job for a seed center as the `system` actor (what
 * src/jobs/commission-accrual.ts does), so lines exist without waiting for the schedule. The app role
 * cannot run the job's function as a user. Returns how many requests it handled.
 */
export async function runCommissionAccrual(t: SeedCenter): Promise<number> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    const rows = await withTenant({ actorType: "system", tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) }, async (tx) =>
      (await tx.execute(sql`select outcome from app_commission_accrue_pending(200::integer)`)) as unknown as { outcome: string }[], db);
    return rows.length;
  } finally {
    await close();
  }
}

/**
 * An approved, empty commission statement (issue #153) of a far-past month at `branchId`, for the isolation
 * suites: a statement id that exists in each seed branch. Idempotent and left in place (an approved
 * statement is locked, and unlike a draft it never blocks building a later month). Credited to the seed's
 * salesperson where they work at the branch, else to the owner.
 */
export async function ensureStatementFixture(t: SeedCenter, branchId: string): Promise<string> {
  return asOwner(t, async (tx) => {
    const sales = seedUser(t, "sales");
    const who = sales.branchIds.includes(branchId) ? sales.id : seedUser(t, "owner").id;
    await tx.execute(
      sql`insert into commission_statement (tenant_id, branch_id, sales_user_id, period_month)
          values (${t.id}, ${branchId}, ${who}, '2020-01-01') on conflict do nothing`,
    );
    await tx.execute(
      sql`update commission_statement set status = 'approved', version = version + 1
           where tenant_id = ${t.id} and branch_id = ${branchId} and sales_user_id = ${who} and period_month = '2020-01-01' and status = 'draft'`,
    );
    const [r] = (await tx.execute(
      sql`select id from commission_statement where tenant_id = ${t.id} and branch_id = ${branchId} and sales_user_id = ${who} and period_month = '2020-01-01'`,
    )) as unknown as { id: string }[];
    return r.id;
  });
}

/**
 * Removes the statements of `branchId` and `month` (`YYYY-MM`) that hold no lines, with their audit entries, after
 * deletePaymentFixture removed the fixture's lines (issue #153 end-to-end tests). The far-past isolation fixture
 * (ensureStatementFixture) is another month and stays.
 */
export async function deleteStatementsOf(t: SeedCenter, branchId: string, month: string): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove statements (see .env.example)");
  await withRlsLifted(ownerUrl, ["commission_statement", "commission_line", "audit_log"], async (q) => {
    const ids = (await q`select s.id from commission_statement s
                          where s.tenant_id = ${t.id} and s.branch_id = ${branchId} and s.period_month = ${`${month}-01`}::date
                            and not exists (select 1 from commission_line l where l.tenant_id = s.tenant_id and l.statement_id = s.id)`) as unknown as { id: string }[];
    if (ids.length === 0) return;
    const list = ids.map((r) => r.id);
    await q`delete from audit_log where tenant_id = ${t.id} and entity_id in ${q(list)}`;
    await q`delete from commission_statement where tenant_id = ${t.id} and id in ${q(list)}`;
  });
}

/**
 * An empty draft commission statement (issue #153) of `month` (`YYYY-MM`) at `branchId`, credited to the owner, for
 * tests that need a draft in a branch other than the one the main flow builds. Idempotent. Remove it with
 * deleteStatementsOf(t, branchId, month).
 */
export async function ensureDraftStatement(t: SeedCenter, branchId: string, month: string): Promise<string> {
  return asOwner(t, async (tx) => {
    const owner = seedUser(t, "owner");
    await tx.execute(
      sql`insert into commission_statement (tenant_id, branch_id, sales_user_id, period_month)
          values (${t.id}, ${branchId}, ${owner.id}, ${`${month}-01`}::date) on conflict do nothing`,
    );
    const [r] = (await tx.execute(
      sql`select id from commission_statement where tenant_id = ${t.id} and branch_id = ${branchId} and sales_user_id = ${owner.id} and period_month = ${`${month}-01`}::date`,
    )) as unknown as { id: string }[];
    return r.id;
  });
}

/** The id and student code of a student by exact full name (as the owner; RLS applies), for import files that name students by code. */
export async function studentByName(t: SeedCenter, fullName: string): Promise<{ id: string; code: string }> {
  const rows = await asOwner(t, async (tx) =>
    (await tx.execute(sql`select id, student_code from student where tenant_id = ${t.id} and full_name = ${fullName}`)) as unknown as { id: string; student_code: string }[],
  );
  if (rows.length !== 1) throw new Error(`expected one student named ${fullName}, found ${rows.length}`);
  return { id: rows[0].id, code: rows[0].student_code };
}

/** Moves a lead to a stage as the owner through app_lead_move (a stage change by a person, as the board writes it). */
export async function moveLeadAsOwner(t: SeedCenter, studentId: string, stage: string): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`select app_lead_move(${studentId}::uuid, ${stage}::text, null::text, null::text)`);
  });
}

/**
 * Removes the sales targets of `month` (`YYYY-MM`) at the seed center, and the audit entries that
 * wrote them (issue #150 end-to-end tests set targets in a month the seed leaves empty).
 */
export async function deleteSalesTargetsOf(t: SeedCenter, month: string): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove sales targets (see .env.example)");
  await withRlsLifted(ownerUrl, ["sales_target", "audit_log"], async (q) => {
    const ids = (await q`select id from sales_target where tenant_id = ${t.id} and month = ${`${month}-01`}::date`) as unknown as { id: string }[];
    await q`delete from audit_log where tenant_id = ${t.id} and entity_type = 'sales_target' and data->>'month' = ${`${month}-01`}`;
    if (ids.length > 0) await q`delete from sales_target where tenant_id = ${t.id} and id in ${q(ids.map((r) => r.id))}`;
  });
}

/** The sales targets of `month` at `branchId` as the audit log sees them: the action of each entry, oldest first. */
export async function salesTargetAuditActions(t: SeedCenter, branchId: string, month: string): Promise<string[]> {
  return asOwner(t, async (tx) => {
    const rows = (await tx.execute(
      sql`select action from audit_log where entity_type = 'sales_target' and branch_id = ${branchId} and data->>'month' = ${`${month}-01`} order by occurred_at, id`,
    )) as unknown as { action: string }[];
    return rows.map((r) => r.action);
  });
}

/** The sales target rows of `month` at `branchId` as the owner reads them (RLS applies). */
export async function salesTargetRowsOf(
  t: SeedCenter,
  branchId: string,
  month: string,
): Promise<
  {
    id: string;
    sales_user_id: string | null;
    revenue_target_vnd: string | null;
    enrolment_target: number | null;
    version: number;
  }[]
> {
  return asOwner(
    t,
    async (tx) =>
      (await tx.execute(
        sql`select id::text, sales_user_id::text, revenue_target_vnd::text, enrolment_target, version from sales_target
          where branch_id = ${branchId} and month = ${`${month}-01`}::date order by sales_user_id nulls first`,
      )) as unknown as {
        id: string;
        sales_user_id: string | null;
        revenue_target_vnd: string | null;
        enrolment_target: number | null;
        version: number;
      }[],
  );
}

/** Changes a person's target as a second user would (fixture for the stale-version test): new figure, version + 1. */
export async function changeSalesTargetBehindTheScreen(
  t: SeedCenter,
  branchId: string,
  month: string,
  personId: string | null,
  revenueVnd: number,
): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(
      sql`update sales_target set revenue_target_vnd = ${revenueVnd}, version = version + 1, updated_at = now()
        where branch_id = ${branchId} and month = ${`${month}-01`}::date and sales_user_id is not distinct from ${personId}::uuid`,
    );
  });
}

/**
 * Serialises tests that turn `sales.targets_branch_manager_edit` on (exclusive) against tests that rely on its
 * default (shared): the setting is tenant-wide and the phone and desktop projects run in parallel. A session
 * advisory lock on a dedicated connection, held while `fn` runs.
 */
export async function withTargetSettingLock<T>(
  mode: "shared" | "exclusive",
  fn: () => Promise<T>,
): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url)
    throw new Error(
      "DATABASE_URL is needed for end-to-end database checks (see .env.example)",
    );
  const s = postgres(url, { max: 1, onnotice: () => {} });
  const KEY = 150150;
  try {
    if (mode === "shared") await s`select pg_advisory_lock_shared(${KEY})`;
    else await s`select pg_advisory_lock(${KEY})`;
    return await fn();
  } finally {
    await s.end();
  }
}

/**
 * Holds a session advisory lock (on its own connection) from a spec's `beforeAll` to its `afterAll`, so repeats of
 * the same spec and project (`--repeat-each`) run one after the other and never share fixture months. Returns the
 * release function. A crashed worker drops the connection, which drops the lock.
 */
export async function holdFixtureLock(key: number): Promise<() => Promise<void>> {
  const url = process.env.DATABASE_URL;
  if (!url)
    throw new Error(
      "DATABASE_URL is needed for end-to-end database checks (see .env.example)",
    );
  const s = postgres(url, { max: 1, onnotice: () => {} });
  await s`select pg_advisory_lock(${key})`;
  return async () => {
    await s.end();
  };
}

/** Sets a target as the owner would (fixture): `personId` null = the branch row. Remove with deleteSalesTargetsOf. */
export async function insertSalesTargetFixture(
  t: SeedCenter,
  input: {
    branchId: string;
    month: string;
    personId: string | null;
    revenueVnd: number | null;
    enrolments: number | null;
  },
): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(
      sql`insert into sales_target (tenant_id, branch_id, month, sales_user_id, revenue_target_vnd, enrolment_target, updated_by)
        values (${t.id}, ${input.branchId}, ${`${input.month}-01`}::date, ${input.personId}, ${input.revenueVnd}, ${input.enrolments}, ${seedUser(t, "owner").id})`,
    );
  });
}


// ----- Sales dashboard (issue #164) ---------------------------------------------------------------

/**
 * Serialises the test that turns `sales.enrolment_target_counts` to "new only" (exclusive) against tests that
 * read the enrolment figures with the default (shared): the setting is tenant-wide and the phone and desktop
 * projects run in parallel. A session advisory lock on a dedicated connection, held while `fn` runs.
 */
export async function withEnrolmentSettingLock<T>(mode: "shared" | "exclusive", fn: () => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const s = postgres(url, { max: 1, onnotice: () => {} });
  const KEY = 164164;
  try {
    if (mode === "shared") await s`select pg_advisory_lock_shared(${KEY})`;
    else await s`select pg_advisory_lock(${KEY})`;
    return await fn();
  } finally {
    await s.end();
  }
}

/**
 * A second enrolment of the fixture's student (so it counts as a renewal), priced and credited to
 * `salespersonUserId`. Remove with deleteSecondEnrolmentFixture, before the first fixture.
 */
export async function insertSecondEnrolmentFixture(
  t: SeedCenter,
  f: ScheduleFixture,
  input: { branchId: string; courseId: string; startDate: string; priceVnd: number; salespersonUserId: string | null },
): Promise<ScheduleFixture> {
  return asOwner(t, async (tx) => {
    const [e] = (await tx.execute(
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, source, salesperson_user_id)
          values (${t.id}, ${input.branchId}, ${f.studentId}, ${input.courseId}, ${input.startDate}, 'manual', ${input.salespersonUserId}) returning id`,
    )) as unknown as { id: string }[];
    await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
      values (${t.id}, ${input.branchId}, ${e.id}, 1,
              (select fee_vnd from course_fee where course_id = ${input.courseId} and branch_id = ${input.branchId}), ${input.priceVnd})`);
    return { studentId: f.studentId, enrolmentId: e.id, priceVnd: input.priceVnd, startDate: input.startDate };
  });
}

/** Removes a second enrolment (and its payments, lines and audit entries) but not the student, which the first fixture owns. */
export async function deleteSecondEnrolmentFixture(t: SeedCenter, f: ScheduleFixture | undefined): Promise<void> {
  if (!f) return;
  await deletePaymentFixture(t, { ...f, studentId: "00000000-0000-4000-8000-000000000000" });
}

/**
 * A lead (a student in status `lead` and its pipeline row) created and moved at `at` (ISO): the database stamps
 * `created_at` and `stage_changed_at` with now() and only lets a lead start in the first stage, so the row is
 * written as the database owner with the lead's triggers off, in one transaction. Remove with
 * deleteLeadAssignmentFixtures (by student name).
 */
export async function insertLeadAtFixture(
  t: SeedCenter,
  input: { name: string; branchId: string; assignee: string | null; sourceKey: string; stage: "enquiry" | "trial" | "enrolled" | "lost"; at: string },
): Promise<string> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed for lead fixtures (see .env.example)");
  const { studentId, sourceId } = await asOwner(t, async (tx) => {
    const [{ codes }] = (await tx.execute(sql`select app_next_student_codes(1) as codes`)) as unknown as { codes: string[] }[];
    const [s] = (await tx.execute(sql`insert into student (tenant_id, branch_id, student_code, full_name, status)
      values (${t.id}, ${input.branchId}, ${codes[0]}, ${input.name}, 'lead') returning id`)) as unknown as { id: string }[];
    const [src] = (await tx.execute(sql`select id from lead_source where tenant_id = ${t.id} and system_key = ${input.sourceKey}`)) as unknown as { id: string }[];
    return { studentId: s.id, sourceId: src.id };
  });
  await withRlsLifted(ownerUrl, ["lead"], async (q) => {
    await q.unsafe("alter table lead disable trigger user");
    await q`insert into lead (tenant_id, student_id, branch_id, stage, lost_reason, assigned_user_id, lead_source_id, created_at, stage_changed_at)
      values (${t.id}, ${studentId}, ${input.branchId}, ${input.stage}, ${input.stage === "lost" ? "price" : null}, ${input.assignee},
              ${sourceId}, ${input.at}::timestamptz, ${input.at}::timestamptz)`;
    await q.unsafe("alter table lead enable trigger user");
  });
  return studentId;
}

export type StudentReportFixture = {
  /** Full names, by what the Students report (issue #169) must count them as. */
  names: { new: string; returning: string; renewal: string; left: string };
  studentIds: string[];
  renewal: RenewalFixture;
  branchId: string;
};

/** The current month (YYYY-MM) and day (YYYY-MM-DD) in the tenant's time zone, from the database clock. */
export async function tenantToday(t: SeedCenter): Promise<{ month: string; date: string }> {
  return asOwner(t, async (tx) => {
    const r = (await tx.execute(sql`select to_char(now() at time zone time_zone, 'YYYY-MM-DD') as d from tenant where id = ${t.id}`)) as unknown as { d: string }[];
    return { month: r[0].d.slice(0, 7), date: r[0].d };
  });
}

/**
 * Students report fixture (issue #169) at one branch, all dated today in the tenant's calendar:
 * a new student, a returning student (an older enrolment 400 days ago, a second today), a student
 * whose renewal is renewed by a second enrolment today (counts as one "new" and one "renewal"),
 * and a leaver with reason `price` (the database writes the student_leaving row). `courseId` must
 * be offered at the branch; `otherCourseId` is the course of the later enrolments. Fake names only.
 * Remove with deleteStudentReportFixture.
 */
export async function insertStudentReportFixture(
  t: SeedCenter,
  input: { tag: string; branchId: string; courseId: string; otherCourseId: string; salespersonUserId: string },
): Promise<StudentReportFixture> {
  const names = {
    new: `Học Viên Ghi Danh Mới ${input.tag} (mẫu)`,
    returning: `Học Viên Quay Lại ${input.tag} (mẫu)`,
    renewal: `Học Viên Gia Hạn ${input.tag} (mẫu)`,
    left: `Học Viên Nghỉ Học ${input.tag} (mẫu)`,
  };
  const today = sql`(now() at time zone (select time_zone from tenant where id = ${t.id}))::date`;
  const studentIds: string[] = [];
  await asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    const student = async (code: string, fullName: string) => {
      const s = await one<{ id: string }>(sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${t.id}, ${input.branchId}, ${code}, ${fullName}) returning id`);
      studentIds.push(s.id);
      return s.id;
    };
    const enrol = async (studentId: string, courseId: string, start: ReturnType<typeof sql>) => {
      const e = await one<{ id: string }>(
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, salesperson_user_id, source)
            values (${t.id}, ${input.branchId}, ${studentId}, ${courseId}, ${start}, ${input.salespersonUserId}, 'manual') returning id`,
      );
      return e.id;
    };
    await enrol(await student(`E2E-SR-${input.tag}-N`.slice(0, 40), names.new), input.courseId, today);
    const r = await student(`E2E-SR-${input.tag}-R`.slice(0, 40), names.returning);
    await enrol(r, input.courseId, sql`${today} - 400`);
    await enrol(r, input.otherCourseId, today);
    const l = await student(`E2E-SR-${input.tag}-L`.slice(0, 40), names.left);
    await tx.execute(sql`update student set status = 'left', leaving_reason = 'price' where id = ${l}`);
  });
  // The renewal student: the renewal fixture's enrolment is due (today), a second enrolment renews it.
  const renewal = await insertRenewalFixture(t, { code: `E2E-SR-${input.tag}-W`.slice(0, 40), fullName: names.renewal, branchId: input.branchId, courseId: input.courseId, salespersonUserId: input.salespersonUserId, nextCourseId: input.otherCourseId });
  await asOwner(t, async (tx) => {
    await tx.execute(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, salesperson_user_id, source)
      values (${t.id}, ${input.branchId}, ${renewal.studentId}, ${input.otherCourseId}, ${today}, ${input.salespersonUserId}, 'manual')`);
  });
  return { names, studentIds, renewal, branchId: input.branchId };
}

/** Removes a Students report fixture: the renewal student first (renewal, task, audit), then the others and their leaving rows. */
export async function deleteStudentReportFixture(t: SeedCenter, f: StudentReportFixture | undefined): Promise<void> {
  if (!f) return;
  await deleteRenewalFixture(t, f.renewal);
  await asOwner(t, async (tx) => {
    for (const id of f.studentIds) {
      await tx.execute(sql`delete from enrolment where student_id = ${id}`);
      await tx.execute(sql`delete from student where id = ${id}`);
    }
  });
}

// --- Promotions (#110) -------------------------------------------------------------------------

/** Removes promotions an end-to-end test made (exact names; unused ones), with their branch and course rows, as the owner. */
export async function deletePromotionsNamed(t: SeedCenter, names: string[]): Promise<void> {
  if (names.length === 0) return;
  await asOwner(t, async (tx) => {
    for (const name of names) await tx.execute(sql`delete from promotion where tenant_id = ${t.id} and name = ${name} and times_used = 0`);
  });
}

/**
 * A fake promotion at the given branches, written as the owner (the app role, row security applies). Dates are inclusive days.
 * Percent by default; `amountVnd` makes it an amount-off promotion. Not combinable unless `combinable` (the column default).
 */
export async function insertPromotionFixture(
  t: SeedCenter,
  input: {
    name: string;
    status: "draft" | "active";
    branchIds: string[];
    validFrom: string;
    validTo?: string | null;
    percentBp?: number;
    amountVnd?: number;
    combinable?: boolean;
    usageLimit?: number | null;
    /** #112: `sibling` or `early_renewal` (with `renewalWindowDays`); standard by default. */
    kind?: "standard" | "sibling" | "early_renewal";
    renewalWindowDays?: number;
    /** Restricts the promotion to these courses (all courses by default). */
    courseIds?: string[];
  },
): Promise<string> {
  return asOwner(t, async (tx) => {
    const amount = input.amountVnd !== undefined;
    const [row] = (await tx.execute(sql`insert into promotion (tenant_id, name, kind, renewal_window_days, discount_type, percent_bp, amount_vnd, all_courses, valid_from, valid_to, status, combinable, usage_limit)
      values (${t.id}, ${input.name}, ${input.kind ?? "standard"}, ${input.kind === "early_renewal" ? (input.renewalWindowDays ?? 14) : null}, ${amount ? "amount" : "percent"}, ${amount ? null : (input.percentBp ?? 500)}, ${amount ? input.amountVnd! : null}, ${input.courseIds === undefined}, ${input.validFrom}::date, ${input.validTo ?? null}::date, ${input.status}, ${input.combinable ?? false}, ${input.usageLimit ?? null}) returning id`)) as unknown as { id: string }[];
    for (const b of input.branchIds) await tx.execute(sql`insert into promotion_branch (tenant_id, promotion_id, branch_id) values (${t.id}, ${row.id}, ${b})`);
    for (const c of input.courseIds ?? []) await tx.execute(sql`insert into promotion_course (tenant_id, promotion_id, course_id) values (${t.id}, ${row.id}, ${c})`);
    return row.id;
  });
}

/** Ends a fake promotion yesterday (tenant zone) as the owner: it stops being offered; a used one cannot be deleted (money rows). */
export async function expirePromotion(t: SeedCenter, id: string): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`update promotion set valid_to = (now() at time zone 'Asia/Ho_Chi_Minh')::date - 1, version = version + 1 where id = ${id}`);
  });
}

/** Changes a fake percent promotion's value (basis points) as the owner. */
export async function setPromotionPercent(t: SeedCenter, id: string, percentBp: number): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`update promotion set percent_bp = ${percentBp}, version = version + 1 where id = ${id}`);
  });
}

/** What an enrolment of a student in a promotion's name stored: the usage count and the discount lines (as the owner). */
export async function promotionUse(t: SeedCenter, promotionId: string): Promise<{ timesUsed: number; lines: { enrolmentId: string; amountVnd: number; agreedPriceVnd: number; listPriceVnd: number }[] }> {
  return asOwner(t, async (tx) => {
    const [p] = (await tx.execute(sql`select times_used from promotion where id = ${promotionId}`)) as unknown as { times_used: number }[];
    const lines = (await tx.execute(sql`select d.enrolment_id, d.amount_vnd, ep.agreed_price_vnd, ep.list_price_vnd
      from enrolment_discount d join enrolment_price ep on ep.enrolment_id = d.enrolment_id and ep.revision = d.price_revision
      where d.promotion_id = ${promotionId} order by d.created_at`)) as unknown as { enrolment_id: string; amount_vnd: string; agreed_price_vnd: string; list_price_vnd: string }[];
    return {
      timesUsed: Number(p.times_used),
      lines: lines.map((l) => ({ enrolmentId: l.enrolment_id, amountVnd: Number(l.amount_vnd), agreedPriceVnd: Number(l.agreed_price_vnd), listPriceVnd: Number(l.list_price_vnd) })),
    };
  });
}

/** The stored row of a promotion by exact name (status, percent, amount, dates, limit), as the owner; null when none. */
export async function promotionNamed(
  t: SeedCenter,
  name: string,
): Promise<{ id: string; status: string; percent_bp: number | null; amount_vnd: string | null; valid_to: string | null; usage_limit: number | null; branch_ids: string[] } | null> {
  return asOwner(t, async (tx) => {
    const rows = (await tx.execute(sql`select p.id, p.status, p.percent_bp, p.amount_vnd, p.valid_to::text as valid_to, p.usage_limit,
        coalesce((select json_agg(pb.branch_id order by pb.branch_id) from promotion_branch pb where pb.promotion_id = p.id), '[]'::json) as branch_ids
      from promotion p where p.tenant_id = ${t.id} and p.name = ${name}`)) as unknown as {
      id: string; status: string; percent_bp: number | null; amount_vnd: string | null; valid_to: string | null; usage_limit: number | null; branch_ids: string[];
    }[];
    return rows[0] ?? null;
  });
}

/** Another session saved the promotion first: bumps its version (and nothing else), as the owner. */
export async function bumpPromotionVersion(t: SeedCenter, id: string): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`update promotion set version = version + 1 where id = ${id}`);
  });
}

// ---- Make-up credits (issue #125) ----

export type MakeupCreditRowOf = { id: string; status: string; kind: string; exception_reason: string | null; expires_at: Date | null; missed_class_session_id: string };

/** The make-up credits of a student (the owner's context, RLS applies), oldest first. */
export async function makeupCreditsOf(t: SeedCenter, studentId: string): Promise<MakeupCreditRowOf[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select id, status, kind, exception_reason, expires_at, missed_class_session_id from makeup_credit
      where tenant_id = ${t.id} and student_id = ${studentId} order by created_at, id`)) as unknown as MakeupCreditRowOf[],
  );
}

/** What the attendance save does for newly excused marks, called as the owner (no audit entry; for read-side fixtures). */
export async function syncMakeupMarks(t: SeedCenter, sessionId: string, studentIds: string[]): Promise<{ outcome: string }[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select outcome from app_makeup_credit_sync_marks(${sessionId}::uuid, ${sql.raw(`ARRAY[${studentIds.map((i) => `'${i}'`).join(",")}]`)}::uuid[])`)) as unknown as { outcome: string }[],
  );
}

/** An exception credit on an absent mark, as the owner would grant it (fixture for the read-side screens). */
export async function insertMakeupException(t: SeedCenter, sessionId: string, studentId: string, reason: string): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`insert into makeup_credit (tenant_id, branch_id, enrolment_id, student_id, missed_class_session_id, kind, exception_reason, expires_at)
      select a.tenant_id, a.branch_id, ce.enrolment_id, a.student_id, a.class_session_id, 'exception', ${reason}, app_makeup_credit_expires_at(a.class_session_id)
        from attendance a join class_enrolment ce on ce.id = a.class_enrolment_id
       where a.class_session_id = ${sessionId} and a.student_id = ${studentId}`);
  });
}

/**
 * Removes the make-up rows of a roster fixture's students: credits (they block deleting marks), the
 * withheld decisions and the makeup_credit.* audit entries (committed entries would block the 0082
 * rollback test). Owner with FORCE RLS lifted, like the other clean-ups; does nothing when there are none.
 */
async function deleteMakeupRowsOf(t: SeedCenter, classId: string, studentIds: string[]): Promise<void> {
  if (studentIds.length === 0) return;
  const any = await asOwner(t, async (tx) => {
    const [c] = (await tx.execute(sql`select count(*)::int as n from makeup_credit where student_id in ${studentIds}`)) as unknown as { n: number }[];
    const [w] = (await tx.execute(sql`select count(*)::int as n from makeup_credit_withheld where student_id in ${studentIds}`)) as unknown as { n: number }[];
    return c.n + w.n;
  });
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove make-up fixture rows (see .env.example)");
  if (any > 0) {
    await withRlsLifted(ownerUrl, ["makeup_credit", "makeup_credit_withheld"], async (q) => {
      await q`delete from makeup_credit_withheld where tenant_id = ${t.id} and student_id in ${q(studentIds)}`;
      await q`delete from makeup_credit where tenant_id = ${t.id} and student_id in ${q(studentIds)}`;
    });
  }
  // The audit entries of the fixture's class (written by the attendance save and the exception form).
  await withRlsLifted(ownerUrl, ["audit_log"], async (q) => {
    await q`delete from audit_log where tenant_id = ${t.id} and action like 'makeup_credit.%' and data->>'classId' = ${classId}`;
  });
}

/**
 * Removes what make-up scheduling (issue #126) made for these students: the one-day places in classes, the
 * credits, the separate-lesson bookings the credits pointed at, their audit entries and messages. Call it
 * before deleteRosterFixture of the home and target classes (a place references its credit, a mark its credit).
 */
export async function deleteMakeupSchedulingOf(t: SeedCenter, studentIds: string[]): Promise<void> {
  if (studentIds.length === 0) return;
  await deleteMessagesOf(t, studentIds);
  await asOwner(t, (tx) => tx.execute(sql`delete from class_enrolment where student_id in ${studentIds} and makeup_credit_id is not null`));
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove make-up fixture rows (see .env.example)");
  await withRlsLifted(ownerUrl, ["audit_log", "makeup_credit", "makeup_credit_withheld", "room_booking"], async (q) => {
    const credits = (await q`select id::text, scheduled_room_booking_id::text as booking from makeup_credit where tenant_id = ${t.id} and student_id in ${q(studentIds)}`) as unknown as { id: string; booking: string | null }[];
    const ids = credits.map((c) => c.id);
    const bookings = credits.map((c) => c.booking).filter((b): b is string => b !== null);
    if (ids.length > 0) await q`delete from audit_log where tenant_id = ${t.id} and action like 'makeup_credit.%' and entity_id in ${q(ids)}`;
    await q`delete from makeup_credit_withheld where tenant_id = ${t.id} and student_id in ${q(studentIds)}`;
    await q`delete from makeup_credit where tenant_id = ${t.id} and student_id in ${q(studentIds)}`;
    if (bookings.length > 0) {
      await q`delete from audit_log where tenant_id = ${t.id} and entity_type = 'room_booking' and entity_id in ${q(bookings)}`;
      await q`delete from room_booking where tenant_id = ${t.id} and id in ${q(bookings)}`;
    }
  });
}

/** Removes the attendance marks of a class (the owner's context): a make-up mark blocks removing its one-day place. */
export async function deleteAttendanceOfClass(t: SeedCenter, classId: string): Promise<void> {
  await asOwner(t, (tx) => tx.execute(sql`delete from attendance where class_id = ${classId}`));
}

/**
 * Moves a booking `minutes` earlier (the owner's context): a lesson that is already under way, which the screens cannot book.
 * The earlier window can overlap a class session or another booking in the same room (what is on at that hour depends on the
 * time of day the test runs: #582), and the room guard refuses that. So the booking keeps its room only when the room is free
 * for the whole new window; otherwise it moves to another active, non-fixture room of the branch that is (the tests that call
 * this do not look at the room).
 */
export async function moveBookingEarlier(t: SeedCenter, bookingId: string, minutes: number): Promise<void> {
  await asOwner(t, async (tx) => {
    const free = (room: ReturnType<typeof sql>) => sql`
      not exists (select 1 from class_session s where s.tenant_id = b.tenant_id and s.room_id = ${room} and s.status <> 'cancelled'
                    and s.starts_at < b.ends_at - make_interval(mins => ${minutes}) and s.ends_at > b.starts_at - make_interval(mins => ${minutes}))
      and not exists (select 1 from room_booking o where o.tenant_id = b.tenant_id and o.room_id = ${room} and o.status = 'booked' and o.id <> b.id
                    and o.starts_at < b.ends_at - make_interval(mins => ${minutes}) and o.ends_at > b.starts_at - make_interval(mins => ${minutes}))`;
    const [pick] = (await tx.execute(sql`
      select r.id::text as id from room_booking b join room r on r.tenant_id = b.tenant_id and r.branch_id = b.branch_id
       where b.id = ${bookingId} and r.is_active and (r.id = b.room_id or r.name not like '%E2E-%') and ${free(sql`r.id`)}
       order by (r.id = b.room_id) desc, r.name limit 1`)) as unknown as { id: string }[];
    if (!pick) throw new Error(`moveBookingEarlier: no room of the branch is free ${minutes} minutes earlier`);
    await tx.execute(sql`update room_booking set room_id = ${pick.id}, starts_at = starts_at - make_interval(mins => ${minutes}), ends_at = ends_at - make_interval(mins => ${minutes}) where id = ${bookingId}`);
  });
}

/** The credit's status and what it points at (the owner's context). */
export async function makeupCreditPlace(t: SeedCenter, creditId: string): Promise<{ status: string; classSessionId: string | null; roomBookingId: string | null }> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select status, scheduled_class_session_id::text as "classSessionId", scheduled_room_booking_id::text as "roomBookingId" from makeup_credit where id = ${creditId}`)) as unknown as {
      status: string;
      classSessionId: string | null;
      roomBookingId: string | null;
    }[];
    return r;
  });
}

/**
 * Serialises tests that change the tenant-wide make-up settings (exclusive) against tests that rely on
 * their defaults (shared): the phone and desktop projects run in parallel. A session advisory lock on a
 * dedicated connection, held while `fn` runs.
 */
export async function withMakeupSettingLock<T>(mode: "shared" | "exclusive", fn: () => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const s = postgres(url, { max: 1, onnotice: () => {} });
  const KEY = 150125;
  try {
    if (mode === "shared") await s`select pg_advisory_lock_shared(${KEY})`;
    else await s`select pg_advisory_lock(${KEY})`;
    return await fn();
  } finally {
    await s.end();
  }
}

export type PayRateRow = { id: string; branch_id: string; unit: string; amount_vnd: string; course_id: string | null; level: string | null; effective_from: string };

/** Adds a pay rate for a fixture teacher (issue #141 end-to-end tests). Remove with deletePayRatesOf. */
export async function insertPayRateFixture(
  t: SeedCenter,
  input: { teacherId: string; branchId: string; unit: "per_session" | "per_hour"; amountVnd: number; courseId?: string | null; level?: string | null; effectiveFrom: string },
): Promise<void> {
  await asOwner(t, (tx) =>
    tx.execute(sql`insert into pay_rate (tenant_id, branch_id, teacher_id, unit, amount_vnd, course_id, level, effective_from)
      values (${t.id}, ${input.branchId}, ${input.teacherId}, ${input.unit}, ${input.amountVnd}, ${input.courseId ?? null}, ${input.level ?? null}, ${input.effectiveFrom})`),
  );
}

/**
 * Last day of the latest approved pay period of the center (what the pay-rate screen warns about), or
 * null when none. Approved periods can never be deleted, so other specs leave far-future ones behind.
 */
export async function lastApprovedPayrollEnd(t: SeedCenter): Promise<string | null> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select max(ends_on)::text as last from payroll_period where tenant_id = ${t.id} and status = 'approved'`)) as unknown as { last: string | null }[];
    return r?.last ?? null;
  });
}

/** The stored pay rates of a teacher, oldest start first. */
export async function payRatesOf(t: SeedCenter, teacherId: string): Promise<PayRateRow[]> {
  return asOwner(
    t,
    async (tx) =>
      (await tx.execute(
        sql`select id, branch_id, unit, amount_vnd::text as amount_vnd, course_id, level, effective_from::text as effective_from
              from pay_rate where tenant_id = ${t.id} and teacher_id = ${teacherId} order by effective_from, amount_vnd`,
      )) as unknown as PayRateRow[],
  );
}

/** Removes every pay rate of a fixture teacher (before the teacher itself goes). */
export async function deletePayRatesOf(t: SeedCenter, teacherId: string | undefined): Promise<void> {
  if (!teacherId) return;
  await asOwner(t, (tx) => tx.execute(sql`delete from pay_rate where tenant_id = ${t.id} and teacher_id = ${teacherId}`));
}

// ---------------------------------------------------------------------------------------------
// Room calendar and bookings (issue #107)

/** Adds a room booking (fixture for an end-to-end test; remove with deleteRoomBookingFixtures). The note marks it. */
export async function insertRoomBookingFixture(
  t: SeedCenter,
  input: { branchId: string; roomId: string; startsAt: string; endsAt: string; purpose: string; peopleCount: number; teacherId?: string | null; note: string },
): Promise<string> {
  return asOwner(t, async (tx) => {
    const [row] = (await tx.execute(
      sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count, teacher_id, note)
          values (${t.id}, ${input.branchId}, ${input.roomId}, ${input.startsAt}::timestamptz, ${input.endsAt}::timestamptz, ${input.purpose},
                  ${input.peopleCount}, ${input.teacherId ?? null}, ${input.note}) returning id::text`,
    )) as unknown as { id: string }[];
    return row.id;
  });
}

/** Adds a class session in a room (fixture; sequence numbers far above the generated ones; remove with deleteRoomBookingFixtures). */
export async function insertRoomSessionFixture(
  t: SeedCenter,
  input: { classId: string; branchId: string; roomId: string; teacherId: string; sequenceNo: number; startsAt: string; endsAt: string },
): Promise<string> {
  return asOwner(t, async (tx) => {
    const [row] = (await tx.execute(
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id)
          values (${t.id}, ${input.branchId}, ${input.classId}, ${input.sequenceNo}, ${input.startsAt}::timestamptz, ${input.endsAt}::timestamptz, ${input.roomId}, ${input.teacherId})
          returning id::text`,
    )) as unknown as { id: string }[];
    return row.id;
  });
}

/** Booking fields as stored, by note prefix (the end-to-end tests mark every booking they make or add). */
export async function roomBookingsNoted(t: SeedCenter, notePrefix: string): Promise<{ id: string; status: string; room_id: string; starts_at: Date; ends_at: Date; people_count: number; version: number }[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(
      sql`select id::text, status, room_id::text, starts_at, ends_at, people_count, version from room_booking
          where tenant_id = ${t.id} and note like ${`${notePrefix}%`} order by starts_at`,
    )) as unknown as { id: string; status: string; room_id: string; starts_at: Date; ends_at: Date; people_count: number; version: number }[],
  );
}

// ---- Payroll (issue #142) ----------------------------------------------------------------------------------------

export type PaySessionFixture = { classId: string; sessionIds: string[] };
export type PaySessionInput = { startsAt: Date; endsAt: Date; status: "taught" | "scheduled" | "cancelled"; substituteTeacherId?: string };

/**
 * A class (own room) at `branchId` taught by `teacherId` with the given sessions, no students (issue #142). `taught`
 * sessions get taught_at = their start. Remove with deletePayrollFixtures (it removes the pay rows first).
 */
export async function insertPaySessionsFixture(
  t: SeedCenter,
  input: { code: string; branchId: string; courseId: string; teacherId: string; startDate: string; sessions: PaySessionInput[] },
): Promise<PaySessionFixture & { roomId: string }> {
  const f = await insertRosterFixture(t, { code: input.code, branchId: input.branchId, courseId: input.courseId, teacherId: input.teacherId, startDate: input.startDate, max: 12, roomCapacity: 12, names: [] });
  const sessionIds = await asOwner(t, async (tx) => {
    const ids: string[] = [];
    for (const [i, s] of input.sessions.entries()) {
      const [row] = (await tx.execute(
        sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, status, taught_at)
            values (${t.id}, ${input.branchId}, ${f.classId}, ${i + 1}, ${s.startsAt.toISOString()}, ${s.endsAt.toISOString()}, ${f.roomId},
                    ${input.teacherId}, ${s.status}, ${s.status === "taught" ? s.startsAt.toISOString() : null}) returning id`,
      )) as unknown as { id: string }[];
      if (s.substituteTeacherId) await tx.execute(sql`update class_session set substitute_teacher_id = ${s.substituteTeacherId} where id = ${row.id}`);
      ids.push(row.id);
    }
    return ids;
  });
  return { classId: f.classId, roomId: f.roomId, sessionIds };
}

/** Opens a payroll period (open status) as the owner and returns its id. */
export async function insertPayrollPeriod(t: SeedCenter, startsOn: string, endsOn: string): Promise<string> {
  return asOwner(t, async (tx) => {
    const [p] = (await tx.execute(sql`insert into payroll_period (tenant_id, starts_on, ends_on) values (${t.id}, ${startsOn}, ${endsOn}) returning id`)) as unknown as { id: string }[];
    return p.id;
  });
}

/**
 * Opens a payroll period of `days` days at a random free place between `from` and `to` (ISO dates) and returns it
 * (issue #143). Approved periods can never be deleted, so tests that approve cannot reuse a fixed month: a rerun on the
 * same database picks another free place (an overlapping place is refused by the database and tried again).
 */
export async function insertFreePayrollPeriod(t: SeedCenter, from: string, to: string, days = 7): Promise<{ id: string; startsOn: string; endsOn: string }> {
  const day = 86_400_000;
  const span = Math.floor((Date.parse(to) - Date.parse(from)) / day) - days;
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  for (let attempt = 0; attempt < 50; attempt++) {
    const startsOn = iso(Date.parse(from) + Math.floor(Math.random() * span) * day);
    const endsOn = iso(Date.parse(startsOn) + (days - 1) * day);
    // Free of other periods AND of any session (the seed's taught sessions of the last weeks, or another spec's): a period
    // statement prices every taught session of its days, so a spec's expected figures only hold in a week nobody teaches in.
    const taken = await asOwner(t, async (tx) => ((await tx.execute(sql`select 1 from payroll_period where tenant_id = ${t.id} and starts_on <= ${endsOn} and ends_on >= ${startsOn}
      union all select 1 from class_session where tenant_id = ${t.id} and starts_at >= (${startsOn}::date - 1)::timestamptz and starts_at < (${endsOn}::date + 2)::timestamptz`)) as unknown as unknown[]).length > 0);
    if (taken) continue;
    try {
      return { id: await insertPayrollPeriod(t, startsOn, endsOn), startsOn, endsOn };
    } catch {
      // Another worker took the place meanwhile: try another.
    }
  }
  throw new Error("no free payroll period place left in the test range");
}

export async function payrollPeriodIdStarting(t: SeedCenter, startsOn: string): Promise<string | null> {
  return asOwner(t, async (tx) => {
    const rows = (await tx.execute(sql`select id from payroll_period where tenant_id = ${t.id} and starts_on = ${startsOn}`)) as unknown as { id: string }[];
    return rows[0]?.id ?? null;
  });
}

/** Calculates the drafts of a period as the owner (what "Tính lương" does). */
export async function buildPayStatements(t: SeedCenter, periodId: string): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`select * from app_pay_build_statements(${periodId}::uuid)`);
  });
}

/** Pay lines of a teacher in a period: kind session, amount (null = unpriced) and the session's id. */
export async function payLinesOf(t: SeedCenter, periodId: string, teacherId: string): Promise<{ branch_id: string; class_session_id: string | null; amount_vnd: string | null; unit: string | null }[]> {
  return asOwner(
    t,
    async (tx) =>
      (await tx.execute(
        sql`select s.branch_id, l.class_session_id, l.amount_vnd::text as amount_vnd, l.unit
              from pay_statement_line l join pay_statement s on s.id = l.statement_id
             where s.tenant_id = ${t.id} and s.period_id = ${periodId} and s.teacher_id = ${teacherId} and l.kind = 'session'
             order by s.branch_id, l.class_session_id`,
      )) as unknown as { branch_id: string; class_session_id: string | null; amount_vnd: string | null; unit: string | null }[],
  );
}

/**
 * Removes the bookings whose note starts with `notePrefix` and their audit entries (the app may
 * not delete either), and the sessions of `sessions` (class id and sequence numbers added by
 * insertRoomSessionFixture).
 */
export async function deleteRoomBookingFixtures(t: SeedCenter, input: { notePrefix: string; sessions?: { classId: string; sequenceNos: number[] } }): Promise<void> {
  if (input.sessions) {
    const { classId, sequenceNos } = input.sessions;
    await asOwner(t, async (tx) => {
      for (const n of sequenceNos) await tx.execute(sql`delete from class_session where tenant_id = ${t.id} and class_id = ${classId} and sequence_no = ${n}`);
    });
  }
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove room booking fixtures (see .env.example)");
  await withRlsLifted(ownerUrl, ["audit_log", "room_booking"], async (q) => {
    await q`delete from audit_log where tenant_id = ${t.id} and entity_type = 'room_booking'
            and entity_id in (select id::text from room_booking where tenant_id = ${t.id} and note like ${`${input.notePrefix}%`})`;
    await q`delete from room_booking where tenant_id = ${t.id} and note like ${`${input.notePrefix}%`}`;
  });
}

/**
 * Removes what a payroll test made: the draft statements and lines of the periods starting on `periodStarts`, the periods,
 * their audit entries, then the classes with their sessions and rooms and the rates of the teachers. Never approve a
 * statement in a test: approved statements cannot be deleted.
 */
export async function deletePayrollFixtures(t: SeedCenter, input: { periodStarts: string[]; fixtures: (PaySessionFixture & { roomId: string })[]; teacherIds: string[] }): Promise<void> {
  const ids = await asOwner(t, async (tx) => {
    const periods = (await tx.execute(sql`select id from payroll_period where tenant_id = ${t.id} and starts_on = any(${sql.raw(`array[${input.periodStarts.map((d) => `'${d}'::date`).join(",") || "null::date"}]`)})`)) as unknown as { id: string }[];
    const periodIds = periods.map((p) => p.id);
    const statements = periodIds.length
      ? ((await tx.execute(sql`select id from pay_statement where tenant_id = ${t.id} and period_id = any(${sql.raw(`array[${periodIds.map((i) => `'${i}'::uuid`).join(",")}]`)})`)) as unknown as { id: string }[]).map((s) => s.id)
      : [];
    for (const s of statements) {
      await tx.execute(sql`delete from pay_statement_line where tenant_id = ${t.id} and statement_id = ${s}`);
      await tx.execute(sql`delete from pay_statement where tenant_id = ${t.id} and id = ${s}`);
    }
    for (const p of periodIds) await tx.execute(sql`delete from payroll_period where tenant_id = ${t.id} and id = ${p}`);
    return [...periodIds, ...statements];
  });
  if (ids.length > 0) {
    const ownerUrl = process.env.DATABASE_OWNER_URL;
    if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove payroll audit entries (see .env.example)");
    await withRlsLifted(ownerUrl, ["audit_log"], async (q) => {
      await q`delete from audit_log where tenant_id = ${t.id} and entity_id = any(${ids}::text[]) and (action like 'payroll_period.%' or action like 'pay_statement.%')`;
    });
  }
  for (const f of input.fixtures) {
    await asOwner(t, async (tx) => {
      await tx.execute(sql`delete from class where id = ${f.classId}`);
      await tx.execute(sql`delete from room where id = ${f.roomId}`);
    });
  }
  for (const id of input.teacherIds) await deletePayRatesOf(t, id);
}

// ----- Trial lessons (issue #154) ------------------------------------------------------------------

/** The lead's stage as stored. */
export async function leadStageOf(t: SeedCenter, studentId: string): Promise<string | null> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select stage from lead where tenant_id = ${t.id} and student_id = ${studentId}`)) as unknown as { stage: string }[];
    return r?.stage ?? null;
  });
}

/** The lead's trial places (tag trial), with the class and the day they cover. */
export async function trialPlacesOf(t: SeedCenter, studentId: string): Promise<{ id: string; class_id: string; joined_on: string; left_on: string }[]> {
  return asOwner(
    t,
    async (tx) =>
      (await tx.execute(sql`select id::text, class_id::text, joined_on::text, left_on::text from class_enrolment
        where tenant_id = ${t.id} and student_id = ${studentId} and tag = 'trial' order by joined_on`)) as unknown as { id: string; class_id: string; joined_on: string; left_on: string }[],
  );
}

/** Audit entries of an action about a student (entity or metadata.studentId), oldest first. */
export async function auditEntriesAboutStudent(t: SeedCenter, action: string, studentId: string): Promise<AuditEntry[]> {
  return asOwner(
    t,
    async (tx) =>
      (await tx.execute(sql`select action, entity_type, entity_id::text, branch_id::text, data from audit_log
        where tenant_id = ${t.id} and action = ${action} and (entity_id::text = ${studentId} or data->>'studentId' = ${studentId}) order by id`)) as unknown as AuditEntry[],
  );
}

/**
 * Removes what trial tests made: the roster fixtures (classes, trial places, attendance), the trial
 * confirmations and trial.* audit entries of the named leads, then the leads themselves (with their
 * history and audit entries). Committed trial.* audit entries would block the 0094 rollback tests.
 */
export async function deleteTrialFixtures(t: SeedCenter, f: { leadNames: string[]; classes: RosterFixture[] }): Promise<void> {
  const ids =
    f.leadNames.length === 0
      ? []
      : await asOwner(t, async (tx) => ((await tx.execute(sql`select id::text from student where tenant_id = ${t.id} and full_name in ${f.leadNames}`)) as unknown as { id: string }[]).map((r) => r.id));
  for (const c of f.classes) await deleteRosterFixture(t, c);
  await deleteMessagesOf(t, ids);
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove trial audit entries (see .env.example)");
  if (ids.length > 0) {
    await withRlsLifted(ownerUrl, ["audit_log"], async (q) => {
      await q`delete from audit_log where tenant_id = ${t.id} and action in ('trial.booked', 'trial.cancelled') and data->>'studentId' in ${q(ids)}`;
    });
  }
  await deleteLeadAssignmentFixtures(t, { studentNames: f.leadNames, userIds: [] });
}

export type MessageLogRowInput = {
  branchId: string;
  studentId: string;
  /** The enrolment the message is about (payment, overdue and renewal reminders). */
  enrolmentId: string;
  messageType: "payment_reminder" | "overdue_reminder" | "renewal_reminder";
  status: "sent" | "failed" | "skipped_no_consent";
  /** Days before now (the row's created_at). */
  daysAgo?: number;
  costVnd?: number | null;
  text?: string | null;
  lastErrorCode?: string | null;
  phone?: string;
};

/**
 * Message log fixture (issue #131): messages of a fixture student (it needs one guardian, see addGuardiansTo),
 * inserted as the database owner with FORCE RLS lifted on `message` (the app role cannot insert them). Returns
 * the new ids in input order. Remove with deleteMessageLogRows.
 */
export async function insertMessageLogRows(t: SeedCenter, rows: MessageLogRowInput[]): Promise<string[]> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to insert test messages (see .env.example)");
  return withRlsLifted(ownerUrl, ["message", "student_guardian"], async (q) => {
    const ids: string[] = [];
    for (const r of rows) {
      const [g] = await q`select guardian_id as id from student_guardian where student_id = ${r.studentId} and tenant_id = ${t.id} limit 1`;
      const sent = r.status === "sent";
      const masked = r.phone ? `*******${r.phone.slice(-3)}` : null;
      const [m] = await q`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id,
          status, channel, rendered_text, attempts, last_error_code, last_attempt_at, cost_vnd, sent_at, recipient_phone_masked, created_at)
        values (${t.id}, ${r.branchId}, ${r.messageType}, 'guardian', ${r.studentId}, ${g.id}, 'enrolment', ${r.enrolmentId},
          ${r.status}, ${r.status === "skipped_no_consent" ? null : "sms"}, ${r.text ?? null}, ${r.status === "skipped_no_consent" ? 0 : 1},
          ${r.status === "failed" ? (r.lastErrorCode ?? "send_failed") : null}, ${r.status === "skipped_no_consent" ? null : new Date()},
          ${r.costVnd ?? null}, ${sent ? new Date() : null}, ${masked}, ${new Date(Date.now() - (r.daysAgo ?? 0) * 86_400_000)})
        returning id`;
      ids.push(m.id as string);
    }
    return ids;
  });
}

/** Removes fixture messages (retried ones too) and the message.* audit entries written about them. */
export async function deleteMessageLogRows(t: SeedCenter, studentIds: string[]): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove test messages (see .env.example)");
  if (studentIds.length === 0) return;
  await withRlsLifted(ownerUrl, ["message", "audit_log"], async (q) => {
    const ids = (await q`select id from message where tenant_id = ${t.id} and student_id in ${q(studentIds)}`).map((r) => r.id as string);
    if (ids.length > 0) {
      await q`delete from audit_log where tenant_id = ${t.id} and action like 'message.%' and entity_id in ${q(ids)}`;
      await q`delete from message where id in ${q(ids)}`;
    }
  });
}

/** The status and retry columns of a message as stored. */
export async function messageStateOf(t: SeedCenter, id: string): Promise<{ status: string; retried_at: Date | null; retry_error_code: string | null }> {
  return asOwner(t, async (tx) => ((await tx.execute(sql`select status, retried_at, retry_error_code from message where id = ${id}`)) as unknown as { status: string; retried_at: Date | null; retry_error_code: string | null }[])[0]);
}

/**
 * Audit log viewer fixture (issue #180): fake entries of a staff login, platform support and the system,
 * with old and new values, inserted as the APP role in the owner's context (audit_log takes inserts from
 * it), except the platform one: no login may insert it (0185), so the owner role does, RLS lifted. Every entry carries `entityId` (a fixed fake uuid per test project) so deleteAuditFixture can find it.
 * Returns the owner and branch manager ids used.
 */
export async function insertAuditFixture(t: SeedCenter, entityId: string, branchId: string): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to insert the audit log fixture (see .env.example)");
  const bm = seedUser(t, "branch_manager");
  await asOwner(t, async (tx) => {
    const put = (o: { actor: "user" | "system"; userId: string | null; action: string; entityType: string; branch: string | null; data: object | null; daysAgo?: number }) =>
      tx.execute(sql`insert into audit_log (tenant_id, branch_id, actor_type, actor_user_id, action, entity_type, entity_id, data, occurred_at)
        values (app_current_tenant_id(), ${o.branch}, ${o.actor}, ${o.userId}, ${o.action}, ${o.entityType}, ${entityId},
                ${o.data === null ? null : JSON.stringify(o.data)}::jsonb, now() - make_interval(days => ${o.daysAgo ?? 0}))`);
    await put({ actor: "user", userId: seedUser(t, "owner").id, action: "course.fee_changed", entityType: "course", branch: null, data: { oldFeeVnd: 1_000_000, newFeeVnd: 1_200_000 } });
    await put({ actor: "user", userId: bm.id, action: "setting.changed", entityType: "tenant_setting", branch: null, data: { setting: "schedule.travel_buffer_minutes", oldValue: 30, newValue: 45, wasDefault: true, isDefault: false }, daysAgo: 10 });
    await put({ actor: "user", userId: bm.id, action: "class_session.moved", entityType: "class_session", branch: branchId, daysAgo: 1,
      data: { previousStartsAt: "2026-12-08T03:00:00.000Z", startsAt: "2026-12-09T05:30:00.000Z", previousEndsAt: "2026-12-08T04:30:00.000Z", endsAt: "2026-12-09T07:00:00.000Z",
              previousRoomId: "a1801803-0000-4000-8000-0000000000aa", roomId: "a1801803-0000-4000-8000-0000000000bb" } });
    await put({ actor: "system", userId: null, action: "renewal.created", entityType: "renewal", branch: branchId, data: null });
  });
  await withRlsLifted(ownerUrl, ["audit_log"], async (q) => {
    await q`insert into audit_log (tenant_id, branch_id, actor_type, action, entity_type, entity_id)
            values (${t.id}, ${branchId}, 'platform', 'room.updated', 'room', ${entityId})`;
  });
}

/** Removes insertAuditFixture's entries (the app role may not delete audit rows: owner, RLS lifted). */
export async function deleteAuditFixture(t: SeedCenter, entityId: string): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove the audit log fixture (see .env.example)");
  await withRlsLifted(ownerUrl, ["audit_log"], async (q) => {
    await q`delete from audit_log where tenant_id = ${t.id} and entity_id = ${entityId}`;
  });
}

/**
 * Removes the `audit_log.viewed` entries written since `since` by requests sent with one of
 * `userAgents` (auditMarker()), so another spec running in parallel keeps its own entries.
 */
export async function deleteAuditViewedSince(t: SeedCenter, since: Date, userAgents: string[]): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove audit_log.viewed entries (see .env.example)");
  await withRlsLifted(ownerUrl, ["audit_log"], async (q) => {
    await q`delete from audit_log where tenant_id = ${t.id} and action = 'audit_log.viewed' and user_agent in ${q(userAgents)}
      and occurred_at >= ${since.toISOString()}::timestamptz`;
  });
}

export type PortalPaymentsFixture = {
  /** First child: agreed 3 000 000, an instalment of 1 000 000 due 30 days ago and one of 2 000 000 in 30 days, 400 000 paid (overdue 600 000), plus a voided payment of 100 000. */
  overdue: { enrolmentId: string; studentId: string; receiptId: string; receiptNumber: string; paymentId: string; voidedReceiptId: string };
  /** Second child: agreed 1 000 000, paid in full with one payment. */
  paid: { enrolmentId: string; studentId: string; receiptId: string; receiptNumber: string; paymentId: string };
};

const localDay = (offsetDays: number) =>
  new Date(Date.parse(`${new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Ho_Chi_Minh" }).format(new Date())}T00:00:00Z`) + offsetDays * 86_400_000).toISOString().slice(0, 10);

/**
 * Tuition for the two children of a portal family fixture (issue #132): prices, instalments and payments written through
 * the app's own definers as the owner (see PortalPaymentsFixture). Remove with deletePortalPaymentsFixture BEFORE deletePortalFamilyFixture.
 */
export async function insertPortalPaymentsFixture(t: SeedCenter, f: PortalFamilyFixture): Promise<PortalPaymentsFixture> {
  const [c1, c2] = f.children;
  const [e1, e2] = f.enrolmentIds;
  await asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    for (const [enrolmentId, price, items] of [
      [e1, 3_000_000, [{ dueDate: localDay(-30), amountVnd: 1_000_000 }, { dueDate: localDay(30), amountVnd: 2_000_000 }]],
      [e2, 1_000_000, [{ dueDate: localDay(15), amountVnd: 1_000_000 }]],
    ] as const) {
      await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
        select e.tenant_id, e.branch_id, e.id, 1,
               (select fee_vnd from course_fee where course_id = e.course_id and branch_id = e.branch_id), ${price}
          from enrolment e where e.id = ${enrolmentId}`);
      const { stamp } = await one<{ stamp: string }>(sql`select schedule_stamp as stamp from app_payment_schedule_status(array[${enrolmentId}]::uuid[])`);
      await tx.execute(sql`select * from app_replace_payment_schedule(${enrolmentId}::uuid, ${stamp}, ${JSON.stringify(items)}::jsonb)`);
    }
  });
  const p1 = await recordPaymentFixture(t, e1, { amountVnd: 400_000 });
  const voided = await recordPaymentFixture(t, e1, { amountVnd: 100_000, method: "bank_transfer" });
  await voidPaymentFixture(t, voided.paymentId, "Ghi nhầm số tiền (mẫu)");
  const p2 = await recordPaymentFixture(t, e2, { amountVnd: 1_000_000 });
  return {
    overdue: { enrolmentId: e1, studentId: c1.id, receiptId: p1.id, receiptNumber: p1.number, paymentId: p1.paymentId, voidedReceiptId: voided.id },
    paid: { enrolmentId: e2, studentId: c2.id, receiptId: p2.id, receiptNumber: p2.number, paymentId: p2.paymentId },
  };
}

/** Removes what insertPortalPaymentsFixture wrote (payments, receipts, their audit entries and requests), as the database owner. */
export async function deletePortalPaymentsFixture(t: SeedCenter, f: PortalFamilyFixture | undefined): Promise<void> {
  if (!f) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove the portal payments fixture (see .env.example)");
  const tables = ["commission_line", "commission_accrual_job", "receipt", "payment", "receipt_counter", "audit_log", "refund"];
  await withRlsLifted(ownerUrl, tables, async (q) => {
    const enrolments = f.enrolmentIds;
    const pays = (await q`select p.id, p.branch_id, r.id as receipt_id from payment p left join receipt r on r.payment_id = p.id
                           where p.tenant_id = ${t.id} and p.enrolment_id in ${q(enrolments)}`) as unknown as { id: string; branch_id: string; receipt_id: string | null }[];
    if (pays.length > 0) {
      const paymentIds = pays.map((p) => p.id);
      const entityIds = [...paymentIds, ...pays.flatMap((p) => (p.receipt_id ? [p.receipt_id] : []))];
      await q`delete from commission_line where tenant_id = ${t.id} and payment_id in ${q(paymentIds)}`;
      await q`delete from commission_accrual_job where tenant_id = ${t.id} and payment_id in ${q(paymentIds)}`;
      await q`delete from receipt where tenant_id = ${t.id} and payment_id in ${q(paymentIds)}`;
      await q`delete from audit_log where tenant_id = ${t.id} and entity_id in ${q(entityIds)}`;
      await q`delete from payment where tenant_id = ${t.id} and id in ${q(paymentIds)}`;
      for (const branchId of new Set(pays.map((p) => p.branch_id))) {
        await q`update receipt_counter c
                   set next_number = 1 + coalesce((
                     select max(substring(r.receipt_number from '(\\d+)$')::bigint) from receipt r join tenant tn on tn.id = r.tenant_id
                      where r.tenant_id = c.tenant_id and r.branch_id = c.branch_id
                        and (c.year = 0 or extract(year from r.issued_at at time zone tn.time_zone) = c.year)), 0)
                 where c.tenant_id = ${t.id} and c.branch_id = ${branchId}`;
      }
    }
    await q`delete from audit_log where tenant_id = ${t.id} and entity_id in ${q(enrolments)}`;
  });
}

/** `receipt.downloaded` entries of a receipt, as the owner reads them (issue #132 AC2). */
export async function receiptDownloadsOf(t: SeedCenter, receiptId: string): Promise<{ actor_type: string; branch_id: string | null; data: Record<string, unknown> }[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select actor_type, branch_id, data from audit_log where action = 'receipt.downloaded' and entity_id = ${receiptId} order by id`)) as unknown as {
      actor_type: string;
      branch_id: string | null;
      data: Record<string, unknown>;
    }[],
  );
}

/**
 * Serialises the tests that turn `portal.students_see_payments` off (exclusive) against those that need the default (shared) in
 * issue #132: the setting is tenant-wide and the phone and desktop projects run in parallel. A session advisory lock on a dedicated
 * connection, held while `fn` runs.
 */
export async function withStudentPaymentsSettingLock<T>(mode: "shared" | "exclusive", fn: () => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const s = postgres(url, { max: 1, onnotice: () => {} });
  const KEY = 132132;
  try {
    if (mode === "shared") await s`select pg_advisory_lock_shared(${KEY})`;
    else await s`select pg_advisory_lock(${KEY})`;
    return await fn();
  } finally {
    await s.end();
  }
}

export type ScheduleMarksFixture = {
  /** The session each mark sits on (indexes into `PortalFamilyFixture.sessions`). */
  moved: { index: number; originalStartsAt: Date };
  cancelled: number;
  added: number;
  replacement: number;
  roomChanged: number;
  substitute: number;
  /** Removed by deleteScheduleMarksFixture, after the class is gone. */
  substituteTeacherId: string;
};

/**
 * Schedule change marks for a portal family fixture (#139 AC4): the log rows (and the session writes the
 * `schedule_change_guard` wants) for a moved session (+2 hours, from its own plan), the already cancelled
 * one, an added one, a replacement for the cancelled one, a room change (the previous room is a
 * snapshot id) and a substitute (a fresh teacher at the branch). Sessions 0 to 5 of the fixture; times
 * come from the fixture, so they are on the center's local days. Remove the class first (the log goes
 * with it), then call deleteScheduleMarksFixture.
 */
export async function insertScheduleMarksFixture(t: SeedCenter, f: PortalFamilyFixture, input: { tag: string; branchId: string }): Promise<ScheduleMarksFixture> {
  return asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    const s = f.sessions;
    const log = (i: number, kind: string, cols: ReturnType<typeof sql>, vals: ReturnType<typeof sql>) =>
      one<{ id: string }>(
        sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, ${cols})
            values (${t.id}, ${input.branchId}, ${f.classId}, ${s[i].id}, ${kind}, ${vals}) returning id`,
      );
    const iso = (d: Date) => d.toISOString();
    // 0: moved two hours later.
    const movedStart = new Date(s[0].startsAt.getTime() + 2 * 3_600_000);
    const movedEnd = new Date(s[0].endsAt.getTime() + 2 * 3_600_000);
    await tx.execute(sql`update class_session set status = 'moved', starts_at = ${iso(movedStart)}, ends_at = ${iso(movedEnd)} where id = ${s[0].id}`);
    await log(
      0,
      "moved",
      sql`previous_starts_at, previous_ends_at, previous_room_id, previous_teacher_id, starts_at, ends_at, room_id, teacher_id`,
      sql`${iso(s[0].startsAt)}, ${iso(s[0].endsAt)}, ${f.roomId}, ${f.teacherId}, ${iso(movedStart)}, ${iso(movedEnd)}, ${f.roomId}, ${f.teacherId}`,
    );
    // 1: the fixture's cancelled session.
    const cancelled = await log(1, "cancelled", sql`previous_starts_at, previous_ends_at, previous_room_id, previous_teacher_id, reason_code`, sql`${iso(s[1].startsAt)}, ${iso(s[1].endsAt)}, ${f.roomId}, ${f.teacherId}, 'other'`);
    // 2: added; 3: the replacement of 1.
    const after = (i: number) => sql`${iso(s[i].startsAt)}, ${iso(s[i].endsAt)}, ${f.roomId}, ${f.teacherId}`;
    await log(2, "added", sql`starts_at, ends_at, room_id, teacher_id`, after(2));
    await tx.execute(sql`insert into schedule_change (tenant_id, branch_id, class_id, class_session_id, kind, starts_at, ends_at, room_id, teacher_id, replaces_change_id)
                         values (${t.id}, ${input.branchId}, ${f.classId}, ${s[3].id}, 'replacement', ${iso(s[3].startsAt)}, ${iso(s[3].endsAt)}, ${f.roomId}, ${f.teacherId}, ${cancelled.id})`);
    // 4: same time, another room than the plan's (a snapshot id: no foreign key).
    await tx.execute(sql`update class_session set status = 'moved' where id = ${s[4].id}`);
    const otherRoom = await one<{ id: string }>(sql`select gen_random_uuid() as id`);
    await log(
      4,
      "moved",
      sql`previous_starts_at, previous_ends_at, previous_room_id, previous_teacher_id, starts_at, ends_at, room_id, teacher_id`,
      sql`${iso(s[4].startsAt)}, ${iso(s[4].endsAt)}, ${otherRoom.id}, ${f.teacherId}, ${iso(s[4].startsAt)}, ${iso(s[4].endsAt)}, ${f.roomId}, ${f.teacherId}`,
    );
    // 5: a substitute teaches it (a plain session with a log row; the plan is the log's first row).
    const sub = await one<{ id: string }>(
      sql`insert into teacher (tenant_id, full_name, display_name, home_branch_id, employment_type)
          values (${t.id}, ${`Giáo Viên Dạy Thay ${input.tag} (Mẫu)`}, ${`Thầy Thay ${input.tag}`}, ${input.branchId}, 'part_time') returning id`,
    );
    await tx.execute(sql`insert into teacher_branch (tenant_id, teacher_id, branch_id) values (${t.id}, ${sub.id}, ${input.branchId})`);
    await tx.execute(sql`update class_session set substitute_teacher_id = ${sub.id} where id = ${s[5].id}`);
    await log(
      5,
      "substitute",
      sql`starts_at, ends_at, room_id, teacher_id`,
      sql`${iso(s[5].startsAt)}, ${iso(s[5].endsAt)}, ${f.roomId}, ${sub.id}`,
    );
    return { moved: { index: 0, originalStartsAt: s[0].startsAt }, cancelled: 1, added: 2, replacement: 3, roomChanged: 4, substitute: 5, substituteTeacherId: sub.id };
  });
}

/** Removes the substitute teacher of insertScheduleMarksFixture; call after deletePortalFamilyFixture. */
export async function deleteScheduleMarksFixture(t: SeedCenter, m: ScheduleMarksFixture | undefined): Promise<void> {
  if (!m) return;
  await asOwner(t, async (tx) => {
    await tx.execute(sql`delete from teacher_branch where teacher_id = ${m.substituteTeacherId}`);
    await tx.execute(sql`delete from teacher where id = ${m.substituteTeacherId}`);
  });
}

export type NextLevelFixture = {
  classId: string;
  roomId: string;
  courseId: string;
  code: string;
  /** The Sunday of the class's last lesson (tenant-local date). */
  lastDate: string;
  /** A second room of the branch, and the room's name (the proposal form lists rooms by name). */
  spareRoomId: string;
  roomName: string;
  spareRoomName: string;
  /** With `busyRoom`: another class that has the room on the proposed first day of the next class. */
  otherClassId: string | null;
  students: { id: string; enrolmentId: string; fullName: string; code: string }[];
};

/**
 * Next-level fixture (issue #146): an own course offered at `branchId` with a renewal rule naming
 * `nextCourseId` (offered at the branch) as next course, an open class of it with teacher, room, weekly
 * lessons on the weekday of `lastDate` (the last lesson is that day), and fake students with an active
 * enrolment in the course and a place on the roster. Everything is the fixture's own (course, rule, room),
 * so parallel projects and other specs share nothing. Remove with deleteNextLevelFixture.
 */
export async function insertNextLevelFixture(
  t: SeedCenter,
  input: { code: string; branchId: string; nextCourseId: string; teacherId: string; lastDate: string; startTime: string; endTime: string; names: string[]; busyRoom?: boolean },
): Promise<NextLevelFixture> {
  return asOwner(t, async (tx) => {
    const one = async <T,>(q: ReturnType<typeof sql>) => ((await tx.execute(q)) as unknown as T[])[0];
    const day = (offset: number) => {
      const [y, m, d] = input.lastDate.split("-").map(Number);
      return new Date(Date.UTC(y, m - 1, d + offset)).toISOString().slice(0, 10);
    };
    const at = (date: string, time: string) => sql`((${date}::date + ${time}::time) at time zone 'Asia/Ho_Chi_Minh')`;
    const course = await one<{ id: string }>(
      sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes) values (${t.id}, ${`Khóa ${input.code} (Mẫu)`}, 'sessions', 12, 90) returning id`,
    );
    await tx.execute(sql`insert into course_branch (tenant_id, course_id, branch_id) values (${t.id}, ${course.id}, ${input.branchId})`);
    await tx.execute(sql`insert into renewal_rule (tenant_id, branch_id, course_id, days_before_end, next_course_id) values (${t.id}, ${input.branchId}, ${course.id}, 14, ${input.nextCourseId})`);
    const roomName = `Phòng ${input.code}`;
    const spareRoomName = `Phòng ${input.code} B`;
    const room = await one<{ id: string }>(sql`insert into room (tenant_id, branch_id, name, capacity) values (${t.id}, ${input.branchId}, ${roomName}, 12) returning id`);
    const spare = await one<{ id: string }>(sql`insert into room (tenant_id, branch_id, name, capacity) values (${t.id}, ${input.branchId}, ${spareRoomName}, 12) returning id`);
    const cls = await one<{ id: string }>(
      sql`insert into class (tenant_id, branch_id, course_id, code, name, teacher_id, room_id, start_date, max_students, min_students, status)
          values (${t.id}, ${input.branchId}, ${course.id}, ${input.code}, ${`Lớp ${input.code} (Mẫu)`}, ${input.teacherId}, ${room.id}, ${day(-14)}, 10, 3, 'open') returning id`,
    );
    let otherClassId: string | null = null;
    if (input.busyRoom) {
      // Another class has the room, with no teacher, on the day the next class would start.
      const other = await one<{ id: string }>(
        sql`insert into class (tenant_id, branch_id, course_id, code, name, room_id, start_date, max_students, status)
            values (${t.id}, ${input.branchId}, ${course.id}, ${`${input.code}-X`.slice(0, 30)}, ${`Lớp ${input.code}-X (Mẫu)`}, ${room.id}, ${day(7)}, 10, 'open') returning id`,
      );
      await tx.execute(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id)
        values (${t.id}, ${input.branchId}, ${other.id}, 1, ${at(day(7), input.startTime)}, ${at(day(7), input.endTime)}, ${room.id})`);
      otherClassId = other.id;
    }
    const weekday = new Date(`${input.lastDate}T12:00:00Z`).getUTCDay() || 7;
    await tx.execute(sql`insert into class_pattern (tenant_id, branch_id, class_id, weekday, start_time, end_time, time_zone)
      values (${t.id}, ${input.branchId}, ${cls.id}, ${weekday}, ${input.startTime}, ${input.endTime}, 'Asia/Ho_Chi_Minh')`);
    for (const [i, offset] of [-14, -7, 0].entries()) {
      await tx.execute(sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id)
        values (${t.id}, ${input.branchId}, ${cls.id}, ${i + 1}, ${at(day(offset), input.startTime)}, ${at(day(offset), input.endTime)}, ${room.id}, ${input.teacherId})`);
    }
    const students: NextLevelFixture["students"] = [];
    for (const [i, fullName] of input.names.entries()) {
      const code = `${input.code}-${i + 1}`.slice(0, 40);
      const s = await one<{ id: string }>(sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${t.id}, ${input.branchId}, ${code}, ${fullName}) returning id`);
      const e = await one<{ id: string }>(
        sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${t.id}, ${input.branchId}, ${s.id}, ${course.id}, ${day(-14)}, 12) returning id`,
      );
      await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on) values (${t.id}, ${input.branchId}, ${cls.id}, ${e.id}, ${s.id}, ${day(-14)})`);
      students.push({ id: s.id, enrolmentId: e.id, fullName, code });
    }
    return { classId: cls.id, roomId: room.id, courseId: course.id, code: input.code, lastDate: input.lastDate, spareRoomId: spare.id, roomName, spareRoomName, otherClassId, students };
  });
}

/** An active enrolment of the fixture's student `index` in `courseId` (the next course), for "Xếp lớp". */
export async function enrolFixtureStudent(t: SeedCenter, f: NextLevelFixture, index: number, input: { branchId: string; courseId: string; startDate: string }): Promise<string> {
  return asOwner(t, async (tx) => {
    const [e] = (await tx.execute(
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased) values (${t.id}, ${input.branchId}, ${f.students[index].id}, ${input.courseId}, ${input.startDate}, 24) returning id`,
    )) as unknown as { id: string }[];
    return e.id;
  });
}

/**
 * Removes a next-level fixture with everything the flows wrote for it: the renewals and renewal tasks
 * the confirmation opened (as the owner role with FORCE RLS lifted, holding the renewal sync's advisory
 * lock), the audit entries and notifications, then the next-level class (the successor) with its
 * waiting list, roster and sessions, the class, room, enrolments, students, rule and course.
 */
export async function deleteNextLevelFixture(t: SeedCenter, f: NextLevelFixture | undefined): Promise<void> {
  if (!f) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove next-level fixtures (see .env.example)");
  const enrolmentIds = f.students.map((s) => s.enrolmentId);
  const studentIds = f.students.map((s) => s.id);
  const successors = async (q: postgres.TransactionSql | Tx) =>
    ((await (q as postgres.TransactionSql)`select id::text from class where tenant_id = ${t.id} and preceding_class_id = ${f.classId}`) as unknown as { id: string }[]).map((r) => r.id);
  for (let attempt = 1; ; attempt++) {
    await withRlsLifted(
      ownerUrl,
      ["follow_up_task", "audit_log", "renewal", "notification"],
      async (q) => {
        const classIds = [f.classId, ...(await successors(q))];
        const renewals = ((await q`select id::text from renewal where tenant_id = ${t.id} and enrolment_id in ${q(enrolmentIds)}`) as unknown as { id: string }[]).map((r) => r.id);
        const tasks = ((await q`select id::text from follow_up_task where tenant_id = ${t.id} and enrolment_id in ${q(enrolmentIds)} and kind = 'renewal'`) as unknown as { id: string }[]).map((r) => r.id);
        const waiting = ((await q`select id::text from waiting_list_entry where tenant_id = ${t.id} and class_id in ${q(classIds)}`) as unknown as { id: string }[]).map((r) => r.id);
        const entityIds = [...classIds, ...renewals, ...tasks, ...waiting];
        await q`delete from audit_log where tenant_id = ${t.id} and (entity_id in ${q(entityIds)} or data->>'classId' in ${q(classIds)} or data->>'precedingClassId' = ${f.classId}
          or data->>'enrolmentId' in ${q(enrolmentIds)})`;
        await q`delete from notification where tenant_id = ${t.id} and entity_type = 'class' and entity_id in ${q(classIds)}`;
        await q`delete from follow_up_task where tenant_id = ${t.id} and enrolment_id in ${q(enrolmentIds)} and kind = 'renewal'`;
        await q`delete from renewal where tenant_id = ${t.id} and enrolment_id in ${q(enrolmentIds)}`;
      },
      { renewalSyncOf: t.id },
    );
    try {
      await asOwner(t, async (tx) => {
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${RENEWAL_SYNC_LOCK + t.id}, 0))`);
        const succ = ((await tx.execute(sql`select id::text from class where preceding_class_id = ${f.classId}`)) as unknown as { id: string }[]).map((r) => r.id);
        for (const id of succ) {
          await tx.execute(sql`delete from waiting_list_entry where class_id = ${id}`);
          await tx.execute(sql`delete from class_enrolment where class_id = ${id}`);
          await tx.execute(sql`delete from class where id = ${id}`);
        }
        if (f.otherClassId) await tx.execute(sql`delete from class where id = ${f.otherClassId}`);
        await tx.execute(sql`delete from class_enrolment where class_id = ${f.classId}`);
        await tx.execute(sql`delete from class where id = ${f.classId}`);
        await tx.execute(sql`delete from room where id in (${f.roomId}, ${f.spareRoomId})`);
        for (const s of studentIds) await tx.execute(sql`delete from enrolment where student_id = ${s}`);
        for (const s of studentIds) await tx.execute(sql`delete from student where id = ${s}`);
        await tx.execute(sql`delete from renewal_rule where course_id = ${f.courseId}`);
        await tx.execute(sql`delete from course_branch where course_id = ${f.courseId}`);
        await tx.execute(sql`delete from course where id = ${f.courseId}`);
      });
      return;
    } catch (e) {
      const code = (e as { code?: string; cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code;
      if (code !== "23503" || attempt >= 5) throw e;
    }
  }
}

// ---- Week-3 end-to-end journeys (issue #113) ----

/**
 * The enrolment a UI flow made for a student (the newest), shaped as a schedule fixture so the
 * flow's money rows go with deletePaymentFixture. Throws when the student has none.
 */
export async function enrolmentFixtureOfStudent(t: SeedCenter, studentId: string): Promise<ScheduleFixture> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select e.id::text as id, e.start_date::text as start_date, ep.agreed_price_vnd::bigint as price
        from enrolment e left join enrolment_price ep on ep.enrolment_id = e.id
       where e.student_id = ${studentId} order by e.created_at desc, ep.revision desc limit 1`)) as unknown as { id: string; start_date: string; price: string | null }[];
    if (!r) throw new Error(`no enrolment for student ${studentId}`);
    return { studentId, enrolmentId: r.id, priceVnd: Number(r.price ?? 0), startDate: r.start_date };
  });
}

/**
 * A session of a portal family fixture's class today, `minutesFromNow` from now (negative: started),
 * linked to syllabus lesson `lessonNo` of the course and taught by `teacherId`; the roster joined a
 * week ago so every student is on it. Removed with deletePortalFamilyFixture. Returns the session and
 * the local day it falls on.
 */
export async function insertSoonSession(
  t: SeedCenter,
  f: PortalFamilyFixture,
  input: { teacherId: string; courseId: string; lessonNo: number; minutesFromNow: number },
): Promise<{ sessionId: string; day: string }> {
  const lesson = t.records.schedule.syllabusLessons.find((l) => l.courseId === input.courseId && l.sequenceNo === input.lessonNo)!;
  const startsAt = new Date(Date.now() + input.minutesFromNow * 60_000);
  return asOwner(t, async (tx) => {
    await tx.execute(sql`update class_enrolment set joined_on = current_date - 7 where class_id = ${f.classId}`);
    const [s] = (await tx.execute(
      sql`insert into class_session (tenant_id, branch_id, class_id, sequence_no, starts_at, ends_at, room_id, teacher_id, syllabus_lesson_id, status)
          select c.tenant_id, c.branch_id, c.id, 300, ${startsAt.toISOString()}::timestamptz, ${startsAt.toISOString()}::timestamptz + interval '90 minutes',
                 ${f.roomId}, ${input.teacherId}, ${lesson.id}, 'scheduled'
            from class c where c.id = ${f.classId}
          returning id, (starts_at at time zone 'Asia/Ho_Chi_Minh')::date::text as day`,
    )) as unknown as { id: string; day: string }[];
    return { sessionId: s.id, day: s.day };
  });
}

/** Grants the messages consent of a fake student, as the owner (a staff-recorded consent). Remove with deleteMessageConsentOf. */
export async function grantMessageConsent(t: SeedCenter, studentId: string): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(
      sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id)
          values (${t.id}, ${studentId}, 'messages', 'granted', 'staff', 'test-113', ${seedUser(t, "owner").id})`,
    );
  });
}

/** Removes the consent records of fake students (append-only: the owner's RLS lifted for one transaction). */
export async function deleteMessageConsentOf(t: SeedCenter, studentIds: string[]): Promise<void> {
  if (studentIds.length === 0) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove test consent records (see .env.example)");
  await withRlsLifted(ownerUrl, ["consent_record"], async (q) => {
    await q`delete from consent_record where tenant_id = ${t.id} and student_id in ${q(studentIds)} and wording_version = 'test-113'`;
  });
}

/**
 * Removes the announced absences of fixture students (#438): the reports, their audit entries
 * (entity absence_report, data.studentId) and the messages filed for them. Run before
 * deleteRosterFixture (a student with a report cannot be deleted).
 */
export async function deleteAbsencesOf(t: SeedCenter, studentIds: string[]): Promise<void> {
  if (studentIds.length === 0) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove test absences (see .env.example)");
  await deleteMessagesOf(t, studentIds);
  await withRlsLifted(ownerUrl, ["absence_report", "audit_log"], async (q) => {
    await q`delete from audit_log where tenant_id = ${t.id} and action like 'absence.%' and data->>'studentId' in ${q(studentIds)}`;
    await q`delete from absence_report where tenant_id = ${t.id} and student_id in ${q(studentIds)}`;
  });
}

/** Removes the attendance/lesson-report audit entries of a fixture class (messages and rows go with their fixture). */
export async function deleteClassAuditEntries(t: SeedCenter, classId: string): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove test audit entries (see .env.example)");
  await withRlsLifted(ownerUrl, ["audit_log"], async (q) => {
    await q`delete from audit_log where tenant_id = ${t.id} and action in ('attendance.recorded', 'attendance.corrected', 'lesson_report.saved', 'lesson_report.corrected')
      and data->>'classId' = ${classId}`;
  });
}

/**
 * Runs the delivery worker's job for the queued and held messages of fake students through the fake
 * channel, as the worker does (deliverMessage), with the clock faked to `now`. Fan-out rows
 * (a student request forwarded to its guardians) are delivered in later rounds. Returns every outcome.
 */
export async function deliverMessagesOf(t: SeedCenter, studentIds: string[], now: Date): Promise<string[]> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to read messages (see .env.example)");
  const appUrl = process.env.DATABASE_URL;
  if (!appUrl) throw new Error("DATABASE_URL is needed to deliver messages (see .env.example)");
  const outcomes: string[] = [];
  const { db, close } = createDb(appUrl, { max: 1 });
  try {
  for (let round = 0; round < 4; round++) {
    const due = await withRlsLifted(ownerUrl, ["message"], async (q) =>
      [...(await q<{ id: string; status: string }[]>`select id, status from message where tenant_id = ${t.id} and student_id in ${q(studentIds)}
        and status in ('queued', 'held_quiet_hours') order by created_at`)],
    );
    if (due.length === 0) break;
    const roundOutcomes: string[] = [];
    for (const m of due) {
      roundOutcomes.push(
        await deliverMessage(
          { tenantId: t.id, messageId: m.id },
          { channels: [createFakeQueueChannel("zalo"), createFakeQueueChannel("sms")], jobs: { async sendDeliver() {} }, now: () => now, db },
        ),
      );
    }
    outcomes.push(...roundOutcomes);
    // Everything held (the clock is inside quiet hours): trying again changes nothing.
    if (roundOutcomes.every((o) => o === "held_quiet_hours")) break;
  }
  } finally {
    await close();
  }
  return outcomes;
}

// ===== Absence messages (issue #136) =============================================================

/** The parent of a portal family fixture, with `messages` and `data_use` consent for both children. */
export async function prepareAbsenceChat(t: SeedCenter, f: PortalFamilyFixture): Promise<string> {
  return asOwner(t, async (tx) => {
    const [g] = (await tx.execute(sql`select id::text as id from guardian where phone = ${f.guardianPhone}`)) as unknown as { id: string }[];
    for (const child of f.children) {
      for (const scope of ["messages", "data_use"]) {
        await tx.execute(sql`insert into consent_record (tenant_id, student_id, guardian_id, scope, decision, source, wording_version, recorded_by_user_id)
                             values (${t.id}, ${child.id}, ${g.id}, ${scope}, 'granted', 'staff', 'test-136', ${seedUser(t, "owner").id})`);
      }
    }
    return g.id;
  });
}

/**
 * What the worker does for one parent: reads the messages (fake AI) and delivers what was filed through the fake
 * channels, portal addresses under `rootDomain`. The job the web app queued stays unworked: no worker runs here.
 */
export async function runAbsenceWorker(t: SeedCenter, guardianId: string, rootDomain: string): Promise<{ outcome: string; delivered: string[] }> {
  const appUrl = process.env.DATABASE_URL;
  if (!appUrl) throw new Error("DATABASE_URL is needed to read messages (see .env.example)");
  const { db, close } = createDb(appUrl, { max: 1 });
  const queued: string[] = [];
  const jobs = { sendDeliver: async (_tx: unknown, p: { messageId: string }) => void queued.push(p.messageId), sendInboundProcess: async () => {} };
  try {
    const outcome = await processInboundMessages({ tenantId: t.id, guardianId }, { ai: createFakeAbsenceAi(), jobs, db });
    const delivered: string[] = [];
    for (const messageId of queued) {
      delivered.push(
        await deliverMessage(
          { tenantId: t.id, messageId },
          { channels: [createFakeQueueChannel("zalo"), createFakeQueueChannel("sms")], jobs, rootDomain: () => rootDomain, db },
        ),
      );
    }
    return { outcome, delivered };
  } finally {
    await close();
  }
}

/** The minute sweep as it would run `minutesFromNow`: questions that are due go to staff (#134). */
export async function runAbsenceSweep(t: SeedCenter, minutesFromNow: number): Promise<void> {
  const appUrl = process.env.DATABASE_URL;
  if (!appUrl) throw new Error("DATABASE_URL is needed to sweep (see .env.example)");
  const { db, close } = createDb(appUrl, { max: 1 });
  try {
    const jobs = { sendDeliver: async () => {}, sendInboundProcess: async () => {} };
    await sweepAbsenceConversations(t.id, { jobs, db, now: () => new Date(Date.now() + minutesFromNow * 60_000) });
  } finally {
    await close();
  }
}

/** Removes what a chat wrote (the fixture itself goes with deletePortalFamilyFixture). */
export async function deleteAbsenceChat(t: SeedCenter, f: PortalFamilyFixture, guardianId: string): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove the chat's rows (see .env.example)");
  await deleteAbsencesOf(t, f.studentIds);
  await withRlsLifted(ownerUrl, ["absence_conversation", "audit_log", "consent_record", "guardian_channel_link", "inbound_message"], async (q) => {
    await q`delete from inbound_message where tenant_id = ${t.id} and matched_guardian_id = ${guardianId}`;
    await q`delete from absence_conversation where tenant_id = ${t.id} and guardian_id = ${guardianId}`;
    await q`delete from guardian_channel_link where tenant_id = ${t.id} and guardian_id = ${guardianId}`;
    await q`delete from audit_log where tenant_id = ${t.id} and action = 'guardian.channel_linked' and entity_id = ${guardianId}`;
    await q`delete from consent_record where tenant_id = ${t.id} and student_id in ${q(f.studentIds)} and wording_version = 'test-136'`;
  });
}

// ===== Payment reminders and overdue escalation (issue #119) =======================================

const hcmDay = (offsetDays: number) => localDay(offsetDays);
/** A yyyy-mm-dd day `offsetDays` from the center's today (Asia/Ho_Chi_Minh). */
export const tuitionDay = hcmDay;
/** Adds days to a yyyy-mm-dd day. */
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/**
 * One exclusive session lock around a test that changes tenant-wide tuition reminder state (the
 * "Nhắc học phí" switch, the escalation run with a faked date): the phone and desktop projects run
 * in parallel and both would otherwise see each other's tasks and settings.
 */
export async function withTuitionRemindersLock<T>(fn: () => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const s = postgres(url, { max: 1, onnotice: () => {} });
  const KEY = 119119;
  try {
    await s`select pg_advisory_lock(${KEY})`;
    return await fn();
  } finally {
    await s.end();
  }
}

/** Gives a fixture enrolment a price and a payment schedule (through the app's definers, as the owner). */
export async function setPaymentScheduleFixture(
  t: SeedCenter,
  enrolmentId: string,
  priceVnd: number,
  items: { dueDate: string; amountVnd: number }[],
): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
      select e.tenant_id, e.branch_id, e.id, 1,
             (select fee_vnd from course_fee where course_id = e.course_id and branch_id = e.branch_id), ${priceVnd}
        from enrolment e where e.id = ${enrolmentId}`);
    const [{ stamp }] = (await tx.execute(sql`select schedule_stamp as stamp from app_payment_schedule_status(array[${enrolmentId}]::uuid[])`)) as unknown as { stamp: string }[];
    await tx.execute(sql`select * from app_replace_payment_schedule(${enrolmentId}::uuid, ${stamp}, ${JSON.stringify(items)}::jsonb)`);
  });
}

/** Replaces the payment schedule of a fixture enrolment that already has a price (setPaymentScheduleFixture first). */
export async function replacePaymentScheduleFixture(
  t: SeedCenter,
  enrolmentId: string,
  items: { dueDate: string; amountVnd: number }[],
): Promise<void> {
  await asOwner(t, async (tx) => {
    const [{ stamp }] = (await tx.execute(sql`select schedule_stamp as stamp from app_payment_schedule_status(array[${enrolmentId}]::uuid[])`)) as unknown as { stamp: string }[];
    await tx.execute(sql`select * from app_replace_payment_schedule(${enrolmentId}::uuid, ${stamp}, ${JSON.stringify(items)}::jsonb)`);
  });
}

type SystemTx = Parameters<Parameters<typeof withTenant>[1]>[0];
async function asSystem<T>(t: SeedCenter, fn: (tx: SystemTx, ctx: Parameters<typeof withTenant>[0]) => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    const ctx = { actorType: "system" as const, tenantId: t.id, userId: null, role: null, branchIds: t.branches.map((b) => b.id) };
    return await withTenant(ctx, (tx) => fn(tx, ctx), db);
  } finally {
    await close();
  }
}

/**
 * The overdue job's step for the given enrolments only, as the system actor (what src/jobs/overdue-sync.ts
 * does tenant-wide): opens their follow-up tasks and writes the audit entries. Returns the task ids.
 */
export async function openOverdueTasksFor(t: SeedCenter, enrolmentIds: string[]): Promise<string[]> {
  return asSystem(t, async (tx) => {
    const changes = await syncOverdueFollowUpsFor(tx, enrolmentIds);
    await auditSyncedTasks(tx, changes, { actor: { type: "system" } });
    return changes.filter((c) => c.change === "created").map((c) => c.taskId);
  });
}

/**
 * The reminder job's step with the faked day `asOf` (what src/jobs/tuition-reminders.ts does with
 * today), limited to the fixture's students so other tests' messages are untouched: every row of
 * app_tuition_reminders_due(asOf) for them is filed with enqueueMessage. Returns the rows.
 */
export async function fileTuitionRemindersFor(
  t: SeedCenter,
  studentIds: string[],
  asOf: string,
): Promise<{ type: string; enrolmentId: string; occasion: string; filed: boolean }[]> {
  return asSystem(t, async (tx, ctx) => {
    const due = (await tx.execute(
      sql`select message_type::text, enrolment_id::text, branch_id::text, student_id::text, occasion from app_tuition_reminders_due(${asOf}::date)`,
    )) as unknown as { message_type: "payment_reminder" | "overdue_reminder"; enrolment_id: string; branch_id: string; student_id: string; occasion: string }[];
    const out: { type: string; enrolmentId: string; occasion: string; filed: boolean }[] = [];
    for (const r of due.filter((d) => studentIds.includes(d.student_id))) {
      const id = await enqueueMessage(
        tx,
        ctx,
        { type: r.message_type, branchId: r.branch_id, studentId: r.student_id, recipient: { kind: "student" }, relatedId: r.enrolment_id, occasion: r.occasion },
        { async sendDeliver() {} } as never,
      );
      out.push({ type: r.message_type, enrolmentId: r.enrolment_id, occasion: r.occasion, filed: id !== null });
    }
    return out;
  });
}

/**
 * The escalation step of the overdue job with the faked day `asOf`, as the system actor, with its
 * audit entries (src/jobs/overdue-sync.ts). It is tenant-wide: call it with a day long before any
 * other test's overdue task, inside withTuitionRemindersLock.
 */
export async function escalateOverdueAsOf(t: SeedCenter, asOf: string): Promise<{ taskId: string; assignedUserId: string; overdueSince: string }[]> {
  return asSystem(t, async (tx) => {
    const tasks = await escalateOverdueFollowUps(tx, asOf);
    await auditEscalatedTasks(tx, tasks, { actor: { type: "system" } });
    return tasks.map((x) => ({ taskId: x.taskId, assignedUserId: x.assignedUserId, overdueSince: x.overdueSince }));
  });
}

/** What the fixture's follow-up tasks look like now (as the owner). */
export async function overdueTaskOf(t: SeedCenter, enrolmentId: string): Promise<{ id: string; overdue_since: string; escalated: boolean; assigned_user_id: string | null } | undefined> {
  return asOwner(t, async (tx) =>
    ((await tx.execute(
      sql`select id, overdue_since::text, escalated_at is not null as escalated, assigned_user_id from follow_up_task where enrolment_id = ${enrolmentId} and kind = 'overdue' order by created_at desc limit 1`,
    )) as unknown as { id: string; overdue_since: string; escalated: boolean; assigned_user_id: string | null }[])[0],
  );
}

/** Removes the bell notifications about the given follow-up tasks (written by the escalation; as the owner, RLS lifted). */
export async function deleteTuitionNotificationsOf(t: SeedCenter, taskIds: string[]): Promise<void> {
  if (taskIds.length === 0) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove test notifications (see .env.example)");
  await withRlsLifted(ownerUrl, ["notification"], async (q) => {
    await q`delete from notification where tenant_id = ${t.id} and entity_id in ${q(taskIds)}`;
  });
}

/** The tuition reminder switch as stored (both message types), and whether it is on (no row = on). */
export async function tuitionReminderRows(t: SeedCenter): Promise<{ type: string; enabled: boolean }[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(
      sql`select message_type as type, enabled from message_setting where message_type in ('payment_reminder', 'overdue_reminder') order by message_type`,
    )) as unknown as { type: string; enabled: boolean }[],
  );
}

/** `message_setting.changed` audit entries for the two tuition reminder types since `since`. */
export async function tuitionSwitchAuditSince(t: SeedCenter, since: Date): Promise<{ entity_id: string; data: Record<string, unknown>; actor_type: string }[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(
      sql`select entity_id, data, actor_type from audit_log where action = 'message_setting.changed' and entity_id in ('payment_reminder', 'overdue_reminder')
            and occurred_at >= ${since.toISOString()}::timestamptz order by entity_id`,
    )) as unknown as { entity_id: string; data: Record<string, unknown>; actor_type: string }[],
  );
}

/** Puts the switch back to its default (no rows) and removes the audit entries written since `since`. */
export async function resetTuitionReminderSwitch(t: SeedCenter, since: Date): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to reset the reminder switch (see .env.example)");
  await withRlsLifted(ownerUrl, ["message_setting", "audit_log"], async (q) => {
    await q`delete from message_setting where tenant_id = ${t.id} and message_type in ('payment_reminder', 'overdue_reminder')`;
    await q`delete from audit_log where tenant_id = ${t.id} and action = 'message_setting.changed' and entity_id in ('payment_reminder', 'overdue_reminder')
      and occurred_at >= ${since.toISOString()}::timestamptz`;
  });
}

/** The enrolment of each fixture student (the fixture lists enrolments and students in separate orders). */
export async function enrolmentOfStudents(t: SeedCenter, studentIds: string[]): Promise<Map<string, string>> {
  const rows = await asOwner(t, async (tx) =>
    (await tx.execute(sql`select student_id::text, id::text from enrolment where student_id in (${sql.join(studentIds.map((id) => sql`${id}::uuid`), sql`, `)})`)) as unknown as {
      student_id: string;
      id: string;
    }[],
  );
  return new Map(rows.map((r) => [r.student_id, r.id]));
}


// ===== Sibling and early-renewal discounts (issue #112) ===========================================

/** A course of sessions offered at one branch with a fee there, so a promotion can be scoped to it. Remove with deleteCoursesNamed after detachPromotionCourses. */
export async function insertPricedCourse(t: SeedCenter, input: { name: string; branchId: string; feeVnd: number }): Promise<string> {
  return asOwner(t, async (tx) => {
    const [c] = (await tx.execute(
      sql`insert into course (tenant_id, name, billing_unit, session_count, session_minutes) values (${t.id}, ${input.name}, 'sessions', 12, 90) returning id`,
    )) as unknown as { id: string }[];
    await tx.execute(sql`insert into course_branch (tenant_id, course_id, branch_id) values (${t.id}, ${c.id}, ${input.branchId})`);
    await tx.execute(sql`insert into course_fee (tenant_id, course_id, branch_id, fee_vnd) values (${t.id}, ${c.id}, ${input.branchId}, ${input.feeVnd})`);
    return c.id;
  });
}

/** Removes the course links of the promotions of a course (they are ended by then), so the course can be removed. */
export async function detachPromotionCourses(t: SeedCenter, courseId: string): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`delete from promotion_course where tenant_id = ${t.id} and course_id = ${courseId}`);
  });
}

/** The kind and window of a promotion by exact name. */
export async function promotionKindOf(t: SeedCenter, name: string): Promise<{ id: string; kind: string; renewal_window_days: number | null; status: string } | null> {
  return asOwner(t, async (tx) => {
    const r = (await tx.execute(sql`select id, kind, renewal_window_days, status from promotion where tenant_id = ${t.id} and name = ${name}`)) as unknown as { id: string; kind: string; renewal_window_days: number | null; status: string }[];
    return r[0] ?? null;
  });
}

/** The discount lines of an enrolment with their conditions, as the owner. */
export async function discountConditionsOf(t: SeedCenter, enrolmentId: string): Promise<{ promotion_id: string; amount_vnd: string; condition_enrolment_id: string | null; pay_by: string | null }[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select promotion_id, amount_vnd, condition_enrolment_id, pay_by::text as pay_by from enrolment_discount where enrolment_id = ${enrolmentId} order by created_at`)) as unknown as {
      promotion_id: string;
      amount_vnd: string;
      condition_enrolment_id: string | null;
      pay_by: string | null;
    }[],
  );
}

/** A fake student with no enrolment (the younger child of a family fixture). Remove with deleteBareStudent. */
export async function insertBareStudent(t: SeedCenter, input: { code: string; fullName: string; branchId: string }): Promise<string> {
  return asOwner(t, async (tx) => {
    const [s] = (await tx.execute(sql`insert into student (tenant_id, branch_id, student_code, full_name) values (${t.id}, ${input.branchId}, ${input.code}, ${input.fullName}) returning id`)) as unknown as { id: string }[];
    return s.id;
  });
}

/** Removes a student made by insertBareStudent (enrolments made for it by a test go first, see removeEnrolmentsWithRenewals). */
export async function deleteBareStudent(t: SeedCenter, studentId: string | undefined): Promise<void> {
  if (!studentId) return;
  await asOwner(t, async (tx) => {
    await tx.execute(sql`delete from enrolment where student_id = ${studentId}`);
    await tx.execute(sql`delete from student where id = ${studentId}`);
  });
}

/** An active enrolment of an existing student (no price), optionally with an end date; removed with deleteBareStudent. */
export async function addEnrolmentTo(t: SeedCenter, input: { studentId: string; branchId: string; courseId: string; startDate: string; endDate?: string | null; createdAt?: string }): Promise<string> {
  return asOwner(t, async (tx) => {
    const [e] = (await tx.execute(
      sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, end_date, source, created_at)
          values (${t.id}, ${input.branchId}, ${input.studentId}, ${input.courseId}, ${input.startDate}::date, ${input.endDate ?? null}::date, 'manual', coalesce(${input.createdAt ?? null}::timestamptz, now())) returning id`,
    )) as unknown as { id: string }[];
    return e.id;
  });
}

/** Makes fake promotions combinable (as the owner). */
export async function setPromotionsCombinable(t: SeedCenter, ids: string[]): Promise<void> {
  await asOwner(t, async (tx) => {
    for (const id of ids) await tx.execute(sql`update promotion set combinable = true, version = version + 1 where id = ${id}`);
  });
}

/** One fake parent linked to several students (siblings share a guardian, defaults row 335). Remove with removeSharedGuardian. */
export async function addSharedGuardian(t: SeedCenter, studentIds: string[], input: { fullName: string; phone: string }): Promise<string> {
  return asOwner(t, async (tx) => {
    const [g] = (await tx.execute(sql`insert into guardian (tenant_id, full_name, phone) values (${t.id}, ${input.fullName}, ${input.phone}) returning id`)) as unknown as { id: string }[];
    for (const s of studentIds) await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary) values (${t.id}, ${s}, ${g.id}, 'mother', true)`);
    return g.id;
  });
}

export async function removeSharedGuardian(t: SeedCenter, guardianId: string | undefined): Promise<void> {
  if (!guardianId) return;
  await asOwner(t, async (tx) => {
    await tx.execute(sql`delete from student_guardian where guardian_id = ${guardianId}`);
    await tx.execute(sql`delete from guardian where id = ${guardianId}`);
  });
}

/**
 * Removes the enrolments of a run (every enrolment in `courseId`, then every enrolment of `studentIds`) together
 * with their renewal rows, renewal tasks and audit entries, in ONE transaction that holds the renewal sync lock
 * (#588). The renewal sync is tenant-wide and other workers run it (renewal specs call it from their fixtures);
 * with the clear-up and the delete in two transactions a sync that ran in between gave a renewal to the
 * enrolment being removed ("renewed" by the run's new enrolment, or "due" for a course ending soon) and the
 * delete failed with renewal_renewed_enrolment_fk / renewal_enrolment_fk.
 */
export async function removeEnrolmentsWithRenewals(t: SeedCenter, input: { courseId?: string; studentIds: string[] }): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove renewal rows (see .env.example)");
  await withRlsLifted(
    ownerUrl,
    // "promotion" is lifted too: deleting enrolments cascades to enrolment_discount, whose release trigger lowers
    // promotion.times_used. promotion has FORCE RLS, so without the lift that update matches 0 rows and
    // deletePromotionsNamed (times_used = 0 only) would leave the promotions behind.
    ["follow_up_task", "audit_log", "renewal", "enrolment", "promotion"],
    async (q) => {
      const byCourse = input.courseId ? ((await q`select id from enrolment where tenant_id = ${t.id} and course_id = ${input.courseId}`) as unknown as { id: string }[]).map((r) => r.id) : [];
      const byStudent = input.studentIds.length > 0 ? ((await q`select id from enrolment where tenant_id = ${t.id} and student_id in ${q(input.studentIds)}`) as unknown as { id: string }[]).map((r) => r.id) : [];
      const enrolments = [...new Set([...byCourse, ...byStudent])];
      if (enrolments.length === 0) return;
      const renewals = ((await q`select id from renewal where tenant_id = ${t.id} and (enrolment_id in ${q(enrolments)} or renewed_enrolment_id in ${q(enrolments)})`) as unknown as { id: string }[]).map((r) => r.id);
      const tasks = ((await q`select id from follow_up_task where tenant_id = ${t.id} and enrolment_id in ${q(enrolments)} and kind = 'renewal'`) as unknown as { id: string }[]).map((r) => r.id);
      const ids = [...renewals, ...tasks];
      await q`delete from audit_log where tenant_id = ${t.id} and (data->>'enrolmentId' in ${q(enrolments)} ${ids.length ? q`or entity_id in ${q(ids)}` : q``})`;
      await q`delete from follow_up_task where tenant_id = ${t.id} and enrolment_id in ${q(enrolments)} and kind = 'renewal'`;
      await q`delete from renewal where tenant_id = ${t.id} and (enrolment_id in ${q(enrolments)} or renewed_enrolment_id in ${q(enrolments)})`;
      if (byCourse.length > 0) await q`delete from enrolment where tenant_id = ${t.id} and id in ${q(byCourse)}`;
      const rest = byStudent.filter((id) => !byCourse.includes(id));
      if (rest.length > 0) await q`delete from enrolment where tenant_id = ${t.id} and id in ${q(rest)}`;
    },
    { renewalSyncOf: t.id },
  );
}

// ===== Renewal reminder preview (issue #128 AC3) ===================================================

/**
 * Serialises the tests that change the renewal reminder's sending mode: it is tenant-wide and the
 * phone and desktop projects run in parallel against one database.
 */
export async function withRenewalReminderModeLock<T>(fn: () => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const s = postgres(url, { max: 1, onnotice: () => {} });
  const KEY = 128128;
  try {
    await s`select pg_advisory_lock(${KEY})`;
    return await fn();
  } finally {
    await s.end();
  }
}

export type MessageSettingRow = { sending_mode: string; enabled: boolean };

/** The stored sending setting of the renewal reminder, or null when the center has none (the default). */
export async function renewalReminderSettingOf(t: SeedCenter): Promise<MessageSettingRow | null> {
  return asOwner(t, async (tx) =>
    ((await tx.execute(sql`select sending_mode, enabled from message_setting where message_type = 'renewal_reminder'`)) as unknown as MessageSettingRow[])[0] ?? null,
  );
}

/** Sets the renewal reminder's sending setting (null = the default: no row), as the database owner. Restore what renewalReminderSettingOf returned. */
export async function putRenewalReminderSetting(t: SeedCenter, row: MessageSettingRow | null): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to change message settings (see .env.example)");
  await withRlsLifted(ownerUrl, ["message_setting"], async (q) => {
    await q`delete from message_setting where tenant_id = ${t.id} and message_type = 'renewal_reminder'`;
    if (row) await q`insert into message_setting (tenant_id, message_type, sending_mode, enabled) values (${t.id}, 'renewal_reminder', ${row.sending_mode}, ${row.enabled})`;
  });
}

/** How many messages of the student exist (any type), as the database owner. */
export async function messageCountOfStudent(t: SeedCenter, studentId: string): Promise<number> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to count messages (see .env.example)");
  return withRlsLifted(ownerUrl, ["message"], async (q) => {
    const [r] = await q<{ n: number }[]>`select count(*)::int as n from message where tenant_id = ${t.id} and student_id = ${studentId}`;
    return r.n;
  });
}

/** The `renewal.reminder_previewed` entries of a renewal (as the owner), newest first. */
export async function renewalPreviewAuditOf(t: SeedCenter, renewalId: string): Promise<{ actor_user_id: string | null; data: Record<string, unknown> }[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(
      sql`select actor_user_id, data from audit_log where action = 'renewal.reminder_previewed' and entity_id = ${renewalId} order by occurred_at desc`,
    )) as unknown as { actor_user_id: string | null; data: Record<string, unknown> }[],
  );
}

// ---- Message templates, sending modes and the approval queue (issue #130) ----

/**
 * One test at a time edits the message settings and templates of the seed centers: the phone and
 * desktop projects run in parallel against one database, and both edit the same type.
 */
export async function withMessageSettingsLock<T>(fn: () => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const s = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await s`select pg_advisory_lock(130130)`;
    return await fn();
  } finally {
    await s.end();
  }
}

export type StoredMessageSetting = MessageSettingRow & { version: number };

/** The stored setting of a message type, or null when the center has none (the defaults apply). */
export async function messageSettingOf(t: SeedCenter, type: string): Promise<StoredMessageSetting | null> {
  return asOwner(t, async (tx) =>
    ((await tx.execute(sql`select sending_mode, enabled, version from message_setting where message_type = ${type}`)) as unknown as StoredMessageSetting[])[0] ?? null,
  );
}

/** Puts a message type's setting back (null = no row), as the database owner. Restore what messageSettingOf returned. */
export async function putMessageSetting(t: SeedCenter, type: string, row: StoredMessageSetting | null): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to change message settings (see .env.example)");
  await withRlsLifted(ownerUrl, ["message_setting", "audit_log"], async (q) => {
    await q`delete from message_setting where tenant_id = ${t.id} and message_type = ${type}`;
    if (row) await q`insert into message_setting (tenant_id, message_type, sending_mode, enabled, version) values (${t.id}, ${type}, ${row.sending_mode}, ${row.enabled}, ${row.version})`;
    await q`delete from audit_log where tenant_id = ${t.id} and action = 'message_setting.changed' and entity_id = ${type} and data ? 'oldMode'`;
  });
}

export type StoredTemplate = { channel: string; revision: number; body: string; zalo_template_id: string | null; active: boolean; created_by: string | null };

/** The center's own revisions of a type (any channel), newest first. */
export async function templateRevisionsOf(t: SeedCenter, type: string): Promise<StoredTemplate[]> {
  return asOwner(t, async (tx) =>
    (await tx.execute(sql`select channel, revision, body, zalo_template_id, active, created_by::text from message_template
      where message_type = ${type} order by revision desc, channel`)) as unknown as StoredTemplate[],
  );
}

/** Removes a type's own revisions and the #130 audit entries about them (they would block the 0143 rollback test). */
export async function removeTemplateRevisions(t: SeedCenter, type: string): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove test templates (see .env.example)");
  await withRlsLifted(ownerUrl, ["message_template", "audit_log"], async (q) => {
    const ids = (await q`select id from message_template where tenant_id = ${t.id} and message_type = ${type}`).map((r) => r.id as string);
    if (ids.length > 0) {
      await q`delete from audit_log where tenant_id = ${t.id} and action in ('message_template.saved', 'message_template.reset') and entity_id in ${q(ids)}`;
      await q`delete from message_template where id in ${q(ids)}`;
    }
  });
}

export type WaitingMessageInput = { branchId: string; studentId: string; text: string };

/**
 * Messages waiting for approval of a fixture student (it needs one guardian, see addGuardiansTo):
 * consent requests moved to `waiting_approval` with a stored text, inserted as the database owner with
 * FORCE RLS lifted on `message`. Returns the new ids in input order. Remove with deleteMessageLogRows.
 */
export async function insertWaitingMessages(t: SeedCenter, rows: WaitingMessageInput[]): Promise<string[]> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to insert test messages (see .env.example)");
  return withRlsLifted(ownerUrl, ["message", "student_guardian"], async (q) => {
    const ids: string[] = [];
    let n = 0;
    for (const r of rows) {
      const [g] = await q`select guardian_id as id from student_guardian where student_id = ${r.studentId} and tenant_id = ${t.id} limit 1`;
      // One message per (record, type, occasion, recipient): each gets its own occasion.
      const occasion = `e2e130_${Date.now().toString(36)}_${++n}`;
      const [m] = await q`insert into message (tenant_id, branch_id, message_type, recipient_kind, student_id, guardian_id, related_type, related_id, occasion, status, rendered_text)
        values (${t.id}, ${r.branchId}, 'consent_request', 'guardian', ${r.studentId}, ${g.id}, 'student', ${r.studentId}, ${occasion}, 'waiting_approval', ${r.text})
        returning id`;
      ids.push(m.id as string);
    }
    return ids;
  });
}

export type MessageDecisionRow = { status: string; approval_decision: string | null; approval_decided_by: string | null; decided: boolean };

/** The status and approval decision of a message as stored. */
export async function messageDecisionOf(t: SeedCenter, id: string): Promise<MessageDecisionRow> {
  return asOwner(t, async (tx) =>
    ((await tx.execute(sql`select status, approval_decision, approval_decided_by::text, approval_decided_at is not null as decided from message where id = ${id}`)) as unknown as MessageDecisionRow[])[0],
  );
}

// ----- Placement tests (issue #165) ---------------------------------------------------------------

/**
 * A placement test made directly as the owner (a booked room booking with purpose placement_test and the test row), for specs that
 * need one without going through the booking screen, e.g. one led by another teacher.
 */
export async function insertPlacementTestFixture(
  t: SeedCenter,
  input: { studentId: string; branchId: string; roomId: string; startsAt: Date; endsAt: Date; teacherId: string | null },
): Promise<{ placementTestId: string; roomBookingId: string }> {
  return asOwner(t, async (tx) => {
    const [b] = (await tx.execute(
      sql`insert into room_booking (tenant_id, branch_id, room_id, starts_at, ends_at, purpose, people_count, teacher_id, note)
          values (${t.id}, ${input.branchId}, ${input.roomId}, ${input.startsAt.toISOString()}::timestamptz, ${input.endsAt.toISOString()}::timestamptz,
                  'placement_test', 1, ${input.teacherId}, null) returning id::text`,
    )) as unknown as { id: string }[];
    const [p] = (await tx.execute(
      sql`insert into placement_test (tenant_id, branch_id, student_id, room_booking_id, created_by)
          values (${t.id}, ${input.branchId}, ${input.studentId}, ${b.id}, ${seedUser(t, "owner").id}) returning id::text`,
    )) as unknown as { id: string }[];
    return { placementTestId: p.id, roomBookingId: b.id };
  });
}

export type PlacementRow = {
  placement_test_id: string;
  booking_status: string;
  purpose: string;
  room_id: string;
  teacher_id: string | null;
  starts_at: Date;
  assessment_id: string | null;
  kind: string | null;
  score: string | null;
  max_score: string | null;
  scale: string | null;
  level: string | null;
  comment: string | null;
  entered_by: string | null;
};

/** The placement tests of a lead with their room booking and stored result (assessment of kind placement), oldest first. */
export async function placementRowsOf(t: SeedCenter, studentId: string): Promise<PlacementRow[]> {
  return asOwner(
    t,
    async (tx) =>
      (await tx.execute(sql`select pt.id::text as placement_test_id, b.status as booking_status, b.purpose, b.room_id::text, b.teacher_id::text, b.starts_at,
          a.id::text as assessment_id, a.kind, a.score::text, a.max_score::text, a.scale, a.level, a.teacher_comment as comment, a.entered_by::text
        from placement_test pt
        join room_booking b on b.tenant_id = pt.tenant_id and b.id = pt.room_booking_id
        left join assessment a on a.tenant_id = pt.tenant_id and a.placement_test_id = pt.id
        where pt.tenant_id = ${t.id} and pt.student_id = ${studentId} order by pt.created_at, pt.id`)) as unknown as PlacementRow[],
  );
}

/** Audit entries of one action about a placement test (entity = the test), oldest first. */
export async function placementAuditOf(t: SeedCenter, action: string, placementTestId: string): Promise<AuditEntry[]> {
  return asOwner(
    t,
    async (tx) =>
      (await tx.execute(sql`select action, entity_type, entity_id::text, branch_id::text, data from audit_log
        where tenant_id = ${t.id} and action = ${action} and entity_id::text = ${placementTestId} order by id`)) as unknown as AuditEntry[],
  );
}

/**
 * Removes what placement-test specs made for the named leads: results, tests, room bookings, their audit entries, the stage history
 * and the leads themselves. As the database owner with row-level security lifted on those tables (withRlsLifted).
 */
export async function deletePlacementFixtures(t: SeedCenter, leadNames: string[]): Promise<void> {
  if (leadNames.length === 0) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed for clean-up (see .env.example)");
  await withRlsLifted(ownerUrl, ["audit_log", "assessment", "placement_test", "room_booking", "student"], async (q) => {
    await q.unsafe("alter table audit_log disable trigger user");
    const students = (await q`select id::text from student where tenant_id = ${t.id} and full_name in ${q(leadNames)}`) as unknown as { id: string }[];
    const ids = students.map((s) => s.id);
    if (ids.length > 0) {
      const tests = (await q`select id::text, room_booking_id::text as booking from placement_test where tenant_id = ${t.id} and student_id in ${q(ids)}`) as unknown as { id: string; booking: string }[];
      const entityIds = [...ids, ...tests.map((x) => x.id), ...tests.map((x) => x.booking)];
      await q`delete from audit_log where tenant_id = ${t.id} and (entity_id::text in ${q(entityIds)} or data->>'studentId' in ${q(ids)})`;
      await q`delete from assessment where tenant_id = ${t.id} and student_id in ${q(ids)} and kind = 'placement'`;
      await q`delete from placement_test where tenant_id = ${t.id} and student_id in ${q(ids)}`;
      if (tests.length > 0) await q`delete from room_booking where tenant_id = ${t.id} and id in ${q(tests.map((x) => x.booking))}`;
    }
    await q.unsafe("alter table audit_log enable trigger user");
  });
  await deleteLeadAssignmentFixtures(t, { studentNames: leadNames, userIds: [] });
}

/** A voucher by code (#148), as the owner: its id, uses and the enrolments that took one; null when none. */
export async function voucherByCode(t: SeedCenter, code: string): Promise<{ id: string; usedCount: number; usageLimit: number; status: string; branchId: string; lines: { enrolmentId: string; amountVnd: number }[] } | null> {
  return asOwner(t, async (tx) => {
    const rows = (await tx.execute(sql`select id, used_count, usage_limit, status, branch_id from voucher where code = ${code.toUpperCase()}`)) as unknown as { id: string; used_count: number; usage_limit: number; status: string; branch_id: string }[];
    const v = rows[0];
    if (!v) return null;
    const lines = (await tx.execute(sql`select enrolment_id, amount_vnd from enrolment_discount where voucher_id = ${v.id} order by created_at`)) as unknown as { enrolment_id: string; amount_vnd: string }[];
    return { id: v.id, usedCount: Number(v.used_count), usageLimit: Number(v.usage_limit), status: v.status, branchId: v.branch_id, lines: lines.map((l) => ({ enrolmentId: l.enrolment_id, amountVnd: Number(l.amount_vnd) })) };
  });
}

/** Inserts a voucher for a test (#148), as the owner; withdraws it with `withdrawVoucherFixture`. Returns its id. */
export async function insertVoucherFixture(t: SeedCenter, input: { code: string; branchId: string; amountVnd?: number; percentBp?: number; expiresOn: string; usageLimit?: number }): Promise<string> {
  return asOwner(t, async (tx) => {
    const percent = input.percentBp !== undefined;
    const [v] = (await tx.execute(sql`insert into voucher (tenant_id, branch_id, code, discount_type, percent_bp, amount_vnd, expires_on, usage_limit)
      values (${t.id}, ${input.branchId}, ${input.code}, ${percent ? "percent" : "amount"}, ${percent ? input.percentBp : null}, ${percent ? null : (input.amountVnd ?? 100_000)}, ${input.expiresOn}, ${input.usageLimit ?? 1}) returning id`)) as unknown as { id: string }[];
    return v.id;
  });
}

/** Ends a voucher (#148): used codes cannot be deleted (money rows), so a test withdraws what it made. */
export async function withdrawVoucherFixture(t: SeedCenter, code: string): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`update voucher set status = 'withdrawn', version = version + 1 where code = ${code.toUpperCase()}`);
  });
}

// ----- Referrals (issue #149) ----------------------------------------------------------------------

export type ReferralFamilyFixture = { guardianId: string; guardianName: string; siblingId: string; phone: string };

/**
 * A family that can refer someone: a guardian with a child enrolled at `branchId`, the enrolment credited to
 * `salespersonId` (the referral task goes to them). Generated, obviously fake. Remove with deleteReferralFixtures.
 */
export async function insertReferralFamilyFixture(
  t: SeedCenter,
  input: { guardianName: string; siblingName: string; phone: string; branchId: string; salespersonId: string },
): Promise<ReferralFamilyFixture> {
  return asOwner(t, async (tx) => {
    const [{ codes }] = (await tx.execute(sql`select app_next_student_codes(1) as codes`)) as unknown as { codes: string[] }[];
    const [g] = (await tx.execute(sql`insert into guardian (tenant_id, full_name, phone) values (${t.id}, ${input.guardianName}, ${input.phone}) returning id`)) as unknown as { id: string }[];
    const [s] = (await tx.execute(sql`insert into student (tenant_id, branch_id, student_code, full_name, status, date_of_birth)
      values (${t.id}, ${input.branchId}, ${codes[0]}, ${input.siblingName}, 'enrolled', (current_date - interval '10 years')::date) returning id`)) as unknown as { id: string }[];
    await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary) values (${t.id}, ${s.id}, ${g.id}, 'mother', true)`);
    await insertEnrolmentWithPrice(tx, t, s.id, input.branchId, input.salespersonId);
    return { guardianId: g.id, guardianName: input.guardianName, siblingId: s.id, phone: input.phone };
  });
}

async function insertEnrolmentWithPrice(tx: Tx, t: SeedCenter, studentId: string, branchId: string, salespersonId: string | null): Promise<string> {
  const course = t.records.courses.find((c) => c.branchIds.includes(branchId))!;
  const [e] = (await tx.execute(sql`insert into enrolment (tenant_id, branch_id, student_id, course_id, start_date, sessions_purchased, salesperson_user_id)
    values (${t.id}, ${branchId}, ${studentId}, ${course.id}, '2027-03-01', ${course.sessionCount}, ${salespersonId}) returning id`)) as unknown as { id: string }[];
  await tx.execute(sql`insert into enrolment_price (tenant_id, branch_id, enrolment_id, revision, list_price_vnd, agreed_price_vnd)
    select ${t.id}, ${branchId}, ${e.id}, 1, f.fee_vnd, f.fee_vnd from enrolment x join course_fee f on f.tenant_id = x.tenant_id and f.course_id = x.course_id and f.branch_id = x.branch_id where x.id = ${e.id}`);
  return e.id;
}

/** An enrolment of `studentId` (a lead) at `branchId` without a salesperson, as the owner; returns its id (to record a payment on). */
export async function insertLeadEnrolmentFixture(t: SeedCenter, studentId: string, branchId: string): Promise<string> {
  return asOwner(t, (tx) => insertEnrolmentWithPrice(tx, t, studentId, branchId, null));
}

/** Records a referral as the owner (the app's own insert, so referral_guard applies), for fixtures. Returns its id. */
export async function insertReferralFixture(t: SeedCenter, input: { studentId: string; branchId: string; guardianId: string }): Promise<string> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`insert into referral (tenant_id, branch_id, student_id, referring_guardian_id)
      values (${t.id}, ${input.branchId}, ${input.studentId}, ${input.guardianId}) returning id`)) as unknown as { id: string }[];
    return r.id;
  });
}

export type ReferralRow = { id: string; status: string; rewardKind: string | null; guardianId: string; taskId: string | null; taskAssignee: string | null };

/** The referral of a student with its reward task, as the owner; null when none. */
export async function referralOfStudent(t: SeedCenter, studentId: string): Promise<ReferralRow | null> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select r.id, r.status, r.reward_kind as "rewardKind", r.referring_guardian_id as "guardianId",
        ft.id as "taskId", ft.assigned_user_id as "taskAssignee"
      from referral r left join follow_up_task ft on ft.referral_id = r.id where r.student_id = ${studentId}`)) as unknown as ReferralRow[];
    return r ?? null;
  });
}

/** Runs the referral reward job for a seed center (what the worker's `referral.reward` queue does), so a reward exists without waiting for the schedule. */
export async function runReferralReward(t: SeedCenter): Promise<{ rewarded: number; discounts: number; unassigned: number }> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const { db, close } = createDb(url, { max: 1 });
  try {
    return await rewardReferralsTenant(t.id, { db });
  } finally {
    await close();
  }
}

/**
 * Removes what referral specs made: the named leads, family children and guardians with their referrals, reward
 * tasks, notifications, vouchers, enrolments, payments and receipts, and the audit entries about them. As the database owner with
 * row-level security lifted on those tables (withRlsLifted).
 */
export async function deleteReferralFixtures(t: SeedCenter, f: { studentNames: string[]; guardianNames: string[] }): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed for clean-up (see .env.example)");
  const tables = [
    "audit_log", "notification", "follow_up_task", "referral", "voucher", "commission_line", "commission_accrual_job", "receipt", "payment", "receipt_counter",
    "enrolment_price", "enrolment", "lead_stage_event", "lead", "student_guardian", "guardian", "student",
  ];
  await withRlsLifted(ownerUrl, tables, async (q) => {
    for (const table of ["audit_log", "lead_stage_event"]) await q.unsafe(`alter table ${table} disable trigger user`);
    const students = f.studentNames.length === 0 ? [] : ((await q`select id::text from student where tenant_id = ${t.id} and full_name in ${q(f.studentNames)}`) as unknown as { id: string }[]);
    const guardians = f.guardianNames.length === 0 ? [] : ((await q`select id::text from guardian where tenant_id = ${t.id} and full_name in ${q(f.guardianNames)}`) as unknown as { id: string }[]);
    const sids = students.map((s) => s.id);
    const gids = guardians.map((g) => g.id);
    if (sids.length > 0 || gids.length > 0) {
      const refs = (await q`select id::text, reward_voucher_id::text as voucher_id from referral where tenant_id = ${t.id} and (student_id = any(${sids}::uuid[]) or referring_guardian_id = any(${gids}::uuid[]))`) as unknown as { id: string; voucher_id: string | null }[];
      const rids = refs.map((r) => r.id);
      const tasks = (await q`select id::text from follow_up_task where tenant_id = ${t.id} and (referral_id = any(${rids}::uuid[]) or student_id = any(${sids}::uuid[]))`) as unknown as { id: string }[];
      const tids = tasks.map((x) => x.id);
      const enrolments = (await q`select id::text from enrolment where tenant_id = ${t.id} and student_id = any(${sids}::uuid[])`) as unknown as { id: string }[];
      const eids = enrolments.map((x) => x.id);
      const payments = (await q`select id::text, branch_id::text from payment where tenant_id = ${t.id} and enrolment_id = any(${eids}::uuid[])`) as unknown as { id: string; branch_id: string }[];
      const pids = payments.map((p) => p.id);
      const vids = refs.map((r) => r.voucher_id).filter((v): v is string => v !== null);
      await q`delete from audit_log where tenant_id = ${t.id} and (entity_id = any(${[...rids, ...tids, ...pids, ...eids, ...sids, ...gids, ...vids]}::text[]) or data->>'studentId' = any(${sids}::text[]))`;
      await q`delete from notification where tenant_id = ${t.id} and entity_id = any(${tids}::uuid[])`;
      await q`delete from follow_up_task where tenant_id = ${t.id} and id = any(${tids}::uuid[])`;
      await q`delete from referral where tenant_id = ${t.id} and id = any(${rids}::uuid[])`;
      if (vids.length > 0) await q`delete from voucher where tenant_id = ${t.id} and id = any(${vids}::uuid[])`;
      await q`delete from commission_line where tenant_id = ${t.id} and payment_id = any(${pids}::uuid[])`;
      await q`delete from commission_accrual_job where tenant_id = ${t.id} and payment_id = any(${pids}::uuid[])`;
      await q`delete from receipt where tenant_id = ${t.id} and payment_id = any(${pids}::uuid[])`;
      await q`delete from payment where tenant_id = ${t.id} and id = any(${pids}::uuid[])`;
      for (const branchId of new Set(payments.map((p) => p.branch_id))) {
        await q`update receipt_counter c set next_number = 1 + coalesce((
                   select max(substring(r.receipt_number from '(\\d+)$')::bigint) from receipt r join tenant tn on tn.id = r.tenant_id
                    where r.tenant_id = c.tenant_id and r.branch_id = c.branch_id
                      and (c.year = 0 or extract(year from r.issued_at at time zone tn.time_zone) = c.year)), 0)
                 where c.tenant_id = ${t.id} and c.branch_id = ${branchId}`;
      }
      await q`delete from enrolment where tenant_id = ${t.id} and id = any(${eids}::uuid[])`;
      await q`delete from lead_stage_event where tenant_id = ${t.id} and student_id = any(${sids}::uuid[])`;
      await q`delete from lead where tenant_id = ${t.id} and student_id = any(${sids}::uuid[])`;
      await q`delete from student_guardian where tenant_id = ${t.id} and (student_id = any(${sids}::uuid[]) or guardian_id = any(${gids}::uuid[]))`;
      await q`delete from student where tenant_id = ${t.id} and id = any(${sids}::uuid[])`;
      await q`delete from guardian where tenant_id = ${t.id} and id = any(${gids}::uuid[])`;
    }
    for (const table of ["audit_log", "lead_stage_event"]) await q.unsafe(`alter table ${table} enable trigger user`);
  });
}

/**
 * A pending manual discount request (#147) on an enrolment, as the owner (who may propose everywhere): its id.
 * Remove with deleteDiscountFixture (which also removes the traces it leaves).
 */
export async function insertDiscountRequestFixture(t: SeedCenter, input: { enrolmentId: string; amountVnd: number; reason: string; proposedByRole?: "owner" | "branch_manager" }): Promise<string> {
  // The database stamps the proposer with the acting user, so the role decides who proposed it.
  return asRole(t, input.proposedByRole ?? "owner", async (tx) => {
    const [e] = (await tx.execute(sql`select branch_id from enrolment where id = ${input.enrolmentId}`)) as unknown as { branch_id: string }[];
    const [r] = (await tx.execute(
      sql`insert into discount_request (tenant_id, branch_id, enrolment_id, requested_amount_vnd, reason, proposed_by)
          values (${t.id}, ${e.branch_id}, ${input.enrolmentId}, ${input.amountVnd}, ${input.reason}, ${seedUser(t, input.proposedByRole ?? "owner").id}) returning id`,
    )) as unknown as { id: string }[];
    return r.id;
  });
}

/** The discount requests of an enrolment as stored, oldest first (#147). */
export async function discountRequestsOf(t: SeedCenter, enrolmentId: string): Promise<{ id: string; status: string; requested: number; decided: number | null; revision: number | null; note: string | null }[]> {
  return asOwner(t, async (tx) => {
    const rows = (await tx.execute(
      sql`select id, status, requested_amount_vnd, decided_amount_vnd, price_revision, decision_note from discount_request where enrolment_id = ${enrolmentId} order by created_at, id`,
    )) as unknown as { id: string; status: string; requested_amount_vnd: string; decided_amount_vnd: string | null; price_revision: number | null; decision_note: string | null }[];
    return rows.map((r) => ({ id: r.id, status: r.status, requested: Number(r.requested_amount_vnd), decided: r.decided_amount_vnd === null ? null : Number(r.decided_amount_vnd), revision: r.price_revision, note: r.decision_note }));
  });
}

/** The agreed price of an enrolment's newest revision and the number of revisions (#147). */
export async function currentPriceOf(t: SeedCenter, enrolmentId: string): Promise<{ agreedVnd: number; revisions: number }> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(
      sql`select (select agreed_price_vnd from enrolment_price where enrolment_id = ${enrolmentId} order by revision desc limit 1) as agreed, (select count(*) from enrolment_price where enrolment_id = ${enrolmentId}) as n`,
    )) as unknown as { agreed: string; n: string }[];
    return { agreedVnd: Number(r.agreed), revisions: Number(r.n) };
  });
}

/**
 * In-app notices about a discount request, with the recipient's user id (#147). Notices are readable by their
 * recipient only, so this reads them as the database owner (a test check, never the app).
 */
export async function discountNoticesOf(t: SeedCenter, requestId: string): Promise<{ kind: string; recipient: string }[]> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to read the discount notices (see .env.example)");
  return withRlsLifted(ownerUrl, ["notification"], async (q) => {
    const rows = await q`select kind, recipient_user_id::text as recipient from notification where tenant_id = ${t.id} and entity_type = 'discount_request' and entity_id = ${requestId} order by kind, recipient_user_id`;
    return rows.map((r) => ({ kind: String(r.kind), recipient: String(r.recipient) }));
  });
}

/**
 * Serialises the tests that change the manual-discount settings (`discounts.manager_approve_max_vnd`,
 * `discounts.allow_self_approval`; tenant-wide) against each other: the phone and desktop projects run in parallel.
 * A session advisory lock on a dedicated connection, held while `fn` runs.
 */
export async function withDiscountSettingLock<T>(fn: () => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const s = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await s`select pg_advisory_lock(${488488})`;
    return await fn();
  } finally {
    await s.end();
  }
}

/** A course change at the same branch of an enrolment, as the branch manager through app_transfer_enrolment() (#489 fixtures). Remove with deleteTransfersFrom. */
export async function transferCourseFixture(t: SeedCenter, enrolmentId: string, toCourseId: string, on: string): Promise<void> {
  await asRole(t, "branch_manager", async (tx) => {
    await tx.execute(
      sql`select * from app_transfer_enrolment(${enrolmentId}::uuid, ${toCourseId}::uuid, null::uuid, ${on}::date, ${on}::date, null::integer, null::bigint, null::uuid,
                                               0::bigint, 0::bigint, 0::integer, null::text, gen_random_uuid())`,
    );
  });
}

/** Removes a schedule fixture whose enrolment got discount requests (#147): the requests, their notices and audit entries too. */
export async function deleteDiscountFixture(t: SeedCenter, f: ScheduleFixture | undefined, removeFixture: (t: SeedCenter, f: ScheduleFixture) => Promise<void> = deleteScheduleFixture): Promise<void> {
  if (!f) return;
  const ids = (await discountRequestsOf(t, f.enrolmentId)).map((r) => r.id);
  await removeFixture(t, f);
  if (ids.length === 0) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove the discount fixture's notices and audit entries (see .env.example)");
  await withRlsLifted(ownerUrl, ["audit_log", "notification"], async (q) => {
    for (const id of ids) {
      await q`delete from notification where tenant_id = ${t.id} and entity_id = ${id}`;
      await q`delete from audit_log where tenant_id = ${t.id} and entity_id = ${id}`;
    }
  });
}

// ---- Merge duplicate records (#171) ----

export type MergeFixture = {
  keptId: string;
  dupId: string;
  keptName: string;
  dupName: string;
  keptCode: string;
  dupCode: string;
  keptGuardianId: string;
  dupGuardianId: string;
  keptPhone: string;
  dupPhone: string;
};

/**
 * A fake duplicate pair at `branchId` as the owner: two students (different name, school and grade; the duplicate has
 * one enrolment) each with its own parent (different phones). Names carry `tag`; remove with deleteMergeFixtures(tag).
 */
export async function insertMergeFixture(t: SeedCenter, input: { tag: string; branchId: string; keptPhone: string; dupPhone: string }): Promise<MergeFixture> {
  return asOwner(t, async (tx) => {
    const { tag, branchId } = input;
    const [{ codes }] = (await tx.execute(sql`select app_next_student_codes(2) as codes`)) as unknown as { codes: string[] }[];
    const keptName = `Học Viên Gộp ${tag} A (Mẫu)`;
    const dupName = `Học Viên Gộp ${tag} B (Mẫu)`;
    const student = async (code: string, name: string, school: string, grade: string) =>
      ((await tx.execute(sql`insert into student (tenant_id, branch_id, student_code, full_name, status, date_of_birth, school, grade)
        values (${t.id}, ${branchId}, ${code}, ${name}, 'enrolled', '2016-05-01', ${school}, ${grade}) returning id`)) as unknown as { id: string }[])[0].id;
    const guardian = async (name: string, phone: string) =>
      ((await tx.execute(sql`insert into guardian (tenant_id, full_name, phone) values (${t.id}, ${name}, ${phone}) returning id`)) as unknown as { id: string }[])[0].id;
    const keptId = await student(codes[0], keptName, "Trường Tiểu học Mẫu A", "4");
    const dupId = await student(codes[1], dupName, "Trường Tiểu học Mẫu B", "5");
    const keptGuardianId = await guardian(`Phụ Huynh Gộp ${tag} A (Mẫu)`, input.keptPhone);
    const dupGuardianId = await guardian(`Phụ Huynh Gộp ${tag} B (Mẫu)`, input.dupPhone);
    for (const [s, g] of [[keptId, keptGuardianId], [dupId, dupGuardianId]]) {
      await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary) values (${t.id}, ${s}, ${g}, 'mother', true)`);
    }
    await insertEnrolmentWithPrice(tx, t, dupId, branchId, null);
    return { keptId, dupId, keptName, dupName, keptCode: codes[0], dupCode: codes[1], keptGuardianId, dupGuardianId, keptPhone: input.keptPhone, dupPhone: input.dupPhone };
  });
}

export type MergeState = {
  students: { id: string; status: string; mergedIntoId: string | null; fullName: string; school: string | null; grade: string | null; enrolments: number }[];
  guardians: { id: string; mergedIntoId: string | null; phone: string | null; students: number }[];
};

/** The stored state of the pair's students and parents, as the owner. */
export async function mergeStateOf(t: SeedCenter, f: MergeFixture): Promise<MergeState> {
  return asOwner(t, async (tx) => {
    const students = (await tx.execute(sql`select s.id::text, s.status, s.merged_into_id::text as "mergedIntoId", s.full_name as "fullName", s.school, s.grade,
        (select count(*)::int from enrolment e where e.student_id = s.id) as enrolments
      from student s where s.id in (${f.keptId}, ${f.dupId}) order by s.student_code`)) as unknown as MergeState["students"];
    const guardians = (await tx.execute(sql`select g.id::text, g.merged_into_id::text as "mergedIntoId", g.phone,
        (select count(*)::int from student_guardian sg where sg.guardian_id = g.id) as students
      from guardian g where g.id in (${f.keptGuardianId}, ${f.dupGuardianId}) order by g.full_name`)) as unknown as MergeState["guardians"];
    return { students, guardians };
  });
}

/** Removes the merge fixtures of `tag` (and the merge records and audit entries they left), as the database owner. */
export async function deleteMergeFixtures(t: SeedCenter, tag: string): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed for clean-up (see .env.example)");
  const tables = ["audit_log", "record_merge", "notification", "message", "consent_record", "enrolment_price", "enrolment", "student_guardian", "guardian", "student"];
  await withRlsLifted(ownerUrl, tables, async (q) => {
    for (const table of ["audit_log", "record_merge", "message", "consent_record", "student", "guardian", "student_guardian", "enrolment"]) await q.unsafe(`alter table ${table} disable trigger user`);
    const like = `%Gộp ${tag}%`;
    const students = (await q`select id::text from student where tenant_id = ${t.id} and full_name like ${like}`) as unknown as { id: string }[];
    const guardians = (await q`select id::text from guardian where tenant_id = ${t.id} and full_name like ${like}`) as unknown as { id: string }[];
    const sids = students.map((s) => s.id);
    const gids = guardians.map((g) => g.id);
    if (sids.length > 0 || gids.length > 0) {
      const eids = ((await q`select id::text from enrolment where tenant_id = ${t.id} and student_id = any(${sids}::uuid[])`) as unknown as { id: string }[]).map((e) => e.id);
      await q`delete from audit_log where tenant_id = ${t.id} and (entity_id = any(${[...sids, ...gids, ...eids]}::text[]) or data::text like any(${[...sids, ...gids].map((i) => `%${i}%`)}))`;
      await q`delete from record_merge where tenant_id = ${t.id} and (kept_student_id = any(${sids}::uuid[]) or merged_student_id = any(${sids}::uuid[]) or kept_guardian_id = any(${gids}::uuid[]) or merged_guardian_id = any(${gids}::uuid[]))`;
      await q`delete from message where tenant_id = ${t.id} and student_id = any(${sids}::uuid[])`;
      await q`delete from consent_record where tenant_id = ${t.id} and student_id = any(${sids}::uuid[])`;
      await q`delete from enrolment_price where tenant_id = ${t.id} and enrolment_id = any(${eids}::uuid[])`;
      await q`delete from enrolment where tenant_id = ${t.id} and id = any(${eids}::uuid[])`;
      await q`delete from student_guardian where tenant_id = ${t.id} and (student_id = any(${sids}::uuid[]) or guardian_id = any(${gids}::uuid[]))`;
      await q`delete from student where tenant_id = ${t.id} and id = any(${sids}::uuid[])`;
      await q`delete from guardian where tenant_id = ${t.id} and id = any(${gids}::uuid[])`;
    }
    for (const table of ["audit_log", "record_merge", "message", "consent_record", "student", "guardian", "student_guardian", "enrolment"]) await q.unsafe(`alter table ${table} enable trigger user`);
  });
}

/**
 * Consent withdrawal (#175): an adult fixture student's own consent decisions (all three scopes
 * granted, recorded by staff) and, optionally, a guardian linked to that adult student with a
 * fresh fake phone. Remove the records with deleteConsent175Of.
 */
export async function insertAdultConsents(t: SeedCenter, studentId: string, guardianPhone?: string): Promise<void> {
  await asOwner(t, async (tx) => {
    for (const scope of ["messages", "portal", "data_use"]) {
      await tx.execute(
        sql`insert into consent_record (tenant_id, student_id, scope, decision, source, wording_version, recorded_by_user_id)
            values (${t.id}, ${studentId}, ${scope}, 'granted', 'staff', 'test-175', ${seedUser(t, "owner").id})`,
      );
    }
    if (guardianPhone) {
      const [g] = (await tx.execute(
        sql`insert into guardian (tenant_id, full_name, phone) values (${t.id}, ${"Phụ Huynh Người Lớn (Mẫu)"}, ${guardianPhone}) returning id`,
      )) as unknown as { id: string }[];
      await tx.execute(sql`insert into student_guardian (tenant_id, student_id, guardian_id, relationship, is_primary)
                           values (${t.id}, ${studentId}, ${g.id}, 'mother', true)`);
    }
  });
}

/** Removes the records of insertAdultConsents (append-only table: the owner's RLS lifted for one transaction). */
export async function deleteConsent175Of(t: SeedCenter, studentIds: string[]): Promise<void> {
  if (studentIds.length === 0) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove test consent records (see .env.example)");
  await withRlsLifted(ownerUrl, ["consent_record"], async (q) => {
    await q`delete from consent_record where tenant_id = ${t.id} and student_id in ${q(studentIds)} and wording_version = 'test-175'`;
  });
}

/**
 * Owner alerts fixture (issue #161): opens an alert of `kind` at `branchId` as the alerts job does (system actor; the insert
 * notifies the owner and the branch manager), first clearing any open one of the same kind and branch so a crashed run leaves
 * nothing behind. Use kinds the seed does not open (overdue_high, leavers_spike, renewals_drop, behind_target) so parallel
 * projects never touch the seeded rows. Returns the alert id; end it with clearOwnerAlertFixture.
 */
export async function openOwnerAlertFixture(t: SeedCenter, kind: string, branchId: string, accountantVisible = false): Promise<string> {
  return asSystem(t, async (tx) => {
    await tx.execute(sql`update owner_alert set cleared_on = app_tenant_today(), cleared_at = now(), clear_reason = 'condition_ended'
      where kind = ${kind} and branch_id = ${branchId}::uuid and cleared_at is null`);
    const [row] = (await tx.execute(sql`insert into owner_alert (tenant_id, branch_id, kind, opened_on, last_seen_on, accountant_visible)
      values (${t.id}::uuid, ${branchId}::uuid, ${kind}, app_tenant_today(), app_tenant_today(), ${accountantVisible}) returning id::text`)) as unknown as { id: string }[];
    return row.id;
  });
}

/** Ends the fixture alert (an alert row is never deleted; a cleared one is final and shown nowhere). */
export async function clearOwnerAlertFixture(t: SeedCenter, alertId: string): Promise<void> {
  await asSystem(t, async (tx) => {
    await tx.execute(sql`update owner_alert set cleared_on = app_tenant_today(), cleared_at = now(), clear_reason = 'condition_ended'
      where id = ${alertId}::uuid and cleared_at is null`);
  });
}

/** What the job applies when `alerts.accountant_access` changes: marks the open branch alerts as visible (or not) to accountants. */
export async function setOpenAlertsAccountantVisible(t: SeedCenter, visible: boolean): Promise<void> {
  await asSystem(t, async (tx) => {
    await tx.execute(sql`update owner_alert set accountant_visible = ${visible} where branch_id is not null and cleared_at is null`);
  });
}

/** One exclusive session lock around a test that reads or changes reports.teaching_margin_roles (#159): phone and desktop run in parallel. */
export async function withTeachingMarginLock<T>(fn: () => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const s = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await s`select pg_advisory_lock(${159159})`;
    return await fn();
  } finally {
    await s.end();
  }
}

/** One exclusive session lock around a test that changes tenant-wide alert state (accountant access, an alert switch): phone and desktop run in parallel. */
export async function withOwnerAlertsLock<T>(fn: () => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const s = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await s`select pg_advisory_lock(${161161})`;
    return await fn();
  } finally {
    await s.end();
  }
}

/**
 * Puts a make-up credit on a one-day place of a class session (as the office's booking does): the place row
 * (`class_enrolment` tagged make-up, joined and left on the session's local day) and the credit marked scheduled.
 */
export async function bookMakeupPlace(t: SeedCenter, input: { creditId: string; sessionId: string; day: string }): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag, makeup_credit_id)
      select c.tenant_id, s.branch_id, s.class_id, c.enrolment_id, c.student_id, ${input.day}::date, ${input.day}::date, 'makeup', c.id
        from makeup_credit c, class_session s where c.id = ${input.creditId} and s.id = ${input.sessionId}`);
    await tx.execute(sql`update makeup_credit set status = 'scheduled', scheduled_class_session_id = ${input.sessionId}, version = version + 1 where id = ${input.creditId}`);
  });
}

/** The office books the credit into another session (the credit only; as the owner). */
export async function rebookMakeupCredit(t: SeedCenter, creditId: string, sessionId: string): Promise<void> {
  await asOwner(t, (tx) => tx.execute(sql`update makeup_credit set scheduled_class_session_id = ${sessionId}, version = version + 1 where id = ${creditId}`));
}

/** Sets a class's status (the owner's context): a class that has opened, finished or been cancelled. */
export async function setClassStatus(t: SeedCenter, classId: string, status: "planned" | "open" | "finished" | "cancelled"): Promise<void> {
  await asOwner(t, (tx) => tx.execute(sql`update class set status = ${status}, version = version + 1 where id = ${classId}`));
}

/** A trial place (#399) of a lead on the local day of a class session (the owner's context). Removed with the class (deleteTrialFixtures). */
export async function insertTrialPlace(t: SeedCenter, input: { classId: string; studentId: string; sessionId: string; timeZone?: string }): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
      select ${t.id}, c.branch_id, c.id, null, ${input.studentId}, d, d, 'trial'
        from class c, (select (starts_at at time zone ${input.timeZone ?? "Asia/Ho_Chi_Minh"})::date as d from class_session where id = ${input.sessionId}) x
       where c.id = ${input.classId}`);
  });
}

/**
 * Gives a student a one-day trial or make-up place on the local day of a session instead of the regular one, for layout checks
 * of tagged attendance rows (the owner's context). Removed with the class.
 */
export async function setPlaceTag(t: SeedCenter, input: { classId: string; studentId: string; sessionId: string; tag: "trial" | "makeup" }): Promise<void> {
  await asOwner(t, async (tx) => {
    const [e] = (await tx.execute(sql`select enrolment_id from class_enrolment where tenant_id = ${t.id} and class_id = ${input.classId} and student_id = ${input.studentId}`)) as unknown as { enrolment_id: string }[];
    await tx.execute(sql`delete from class_enrolment where tenant_id = ${t.id} and class_id = ${input.classId} and student_id = ${input.studentId}`);
    // A trial place has no enrolment; a make-up place belongs to the student's own.
    await tx.execute(sql`insert into class_enrolment (tenant_id, branch_id, class_id, enrolment_id, student_id, joined_on, left_on, tag)
      select ${t.id}, c.branch_id, c.id, ${input.tag === "trial" ? null : e.enrolment_id}::uuid, ${input.studentId}, d, d, ${input.tag}
        from class c, (select (starts_at at time zone 'Asia/Ho_Chi_Minh')::date as d from class_session where id = ${input.sessionId}) x
       where c.id = ${input.classId}`);
  });
}

/** The status of a make-up credit and whether its session is still set (the owner's context). */
export async function makeupCreditState(t: SeedCenter, creditId: string): Promise<{ status: string; sessionId: string | null }> {
  return asOwner(t, async (tx) => {
    const [r] = (await tx.execute(sql`select status, scheduled_class_session_id::text as "sessionId" from makeup_credit where id = ${creditId}`)) as unknown as { status: string; sessionId: string | null }[];
    return r;
  });
}

/**
 * Removes the fake students an import test created (full name contains `tag`), with their enrolments, guardian links and the
 * guardians nobody else is linked to. Class places (roster rows) go first, as deleteRosterFixture does for its own students.
 */
export async function deleteStudentsTagged(t: SeedCenter, tag: string): Promise<void> {
  if (!/^[A-Za-z0-9]{4,}$/.test(tag)) throw new Error("deleteStudentsTagged: the tag must be 4 or more letters and digits");
  await asOwner(t, async (tx) => {
    const ids = sql`(select id from student where tenant_id = ${t.id} and full_name like ${`%${tag}%`})`;
    const guardians = sql`(select guardian_id from student_guardian where student_id in ${ids})`;
    await tx.execute(sql`delete from class_enrolment where tenant_id = ${t.id} and student_id in ${ids}`);
    await tx.execute(sql`delete from enrolment where tenant_id = ${t.id} and student_id in ${ids}`);
    const orphans = (await tx.execute(
      sql`select g.id from guardian g where g.id in ${guardians}
          and not exists (select 1 from student_guardian sg where sg.guardian_id = g.id and sg.student_id not in ${ids})`,
    )) as unknown as { id: string }[];
    await tx.execute(sql`delete from student_guardian where student_id in ${ids}`);
    await tx.execute(sql`delete from student where tenant_id = ${t.id} and full_name like ${`%${tag}%`}`);
    for (const g of orphans) await tx.execute(sql`delete from guardian where id = ${g.id}`);
  });
}

// ---- Custom student fields (#172) ----

/**
 * One exclusive session lock around a test that adds, changes or removes the center's own student fields: phone and desktop
 * run in parallel, and the fields are tenant-wide, so the two projects must not see each other's.
 */
export async function withStudentFieldsLock<T>(fn: () => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is needed for end-to-end database checks (see .env.example)");
  const s = postgres(url, { max: 1, onnotice: () => {} });
  try {
    await s`select pg_advisory_lock(${172172})`;
    return await fn();
  } finally {
    await s.end();
  }
}

export type StudentFieldFixture = { id: string; key: string; label: string; options: { id: string; label: string; archived: boolean }[] };

/** A student field of the center as the owner would add it (the database makes the key). Remove with deleteStudentFields. */
export async function insertStudentField(
  t: SeedCenter,
  input: { label: string; type: "text" | "number" | "date" | "list"; options?: string[]; required?: boolean; teachers?: boolean; hr?: boolean },
): Promise<StudentFieldFixture> {
  const options = (input.options ?? []).map((label) => ({ id: randomUUID(), label, archived: false }));
  return asOwner(t, async (tx) => {
    const [{ next }] = (await tx.execute(
      sql`select coalesce(max(sort_order) + 1, 0)::int as next from custom_field_definition where tenant_id = ${t.id}::uuid and entity_type = 'student'`,
    )) as unknown as { next: number }[];
    const [row] = (await tx.execute(sql`insert into custom_field_definition (tenant_id, label, field_type, options, required, visible_to_teachers, visible_to_hr, sort_order)
      values (${t.id}::uuid, ${input.label}, ${input.type}, ${JSON.stringify(options)}::jsonb, ${input.required ?? false}, ${input.teachers ?? false}, ${input.hr ?? false}, ${next})
      returning id::text as id, key`)) as unknown as { id: string; key: string }[];
    return { id: row.id, key: row.key, label: input.label, options };
  });
}

/** Sets a student's values by field key (a list: the option id), as the app role. */
export async function setStudentFieldValues(t: SeedCenter, studentId: string, values: Record<string, string | number>): Promise<void> {
  await asOwner(t, async (tx) => {
    await tx.execute(sql`update student set custom_fields = custom_fields || ${JSON.stringify(values)}::jsonb, version = version + 1 where id = ${studentId}::uuid`);
  });
}

/** A student's stored custom values by key, as the owner reads them. */
export async function studentFieldValuesOf(t: SeedCenter, studentId: string): Promise<Record<string, unknown>> {
  return asOwner(t, async (tx) => {
    const [row] = (await tx.execute(sql`select custom_fields from student where id = ${studentId}::uuid`)) as unknown as { custom_fields: Record<string, unknown> }[];
    return row?.custom_fields ?? {};
  });
}

/**
 * Removes every student field of the center and the student_field.* audit entries (the migration rollback test refuses
 * while either exists). Delete the students that hold values first. Only tests under withStudentFieldsLock call it.
 */
export async function deleteStudentFields(t: SeedCenter): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove student fields (see .env.example)");
  await withRlsLifted(ownerUrl, ["custom_field_definition", "audit_log"], async (q) => {
    await q`delete from audit_log where tenant_id = ${t.id} and action like 'student_field.%'`;
    await q`delete from custom_field_definition where tenant_id = ${t.id}`;
  });
}

/**
 * A link code of a parent for the Zalo simulator spec (#137), as the invitation makes them (no staff login). Returns
 * the parent's phone number too, to share it. deleteSimulatorData removes the code.
 */
export async function createSimulatorLinkCode(t: SeedCenter, input: { guardianId: string; codeHash: string }): Promise<{ phone: string }> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to make the simulator's link code (see .env.example)");
  let phone = "";
  await withRlsLifted(ownerUrl, ["guardian", "guardian_link_code"], async (q) => {
    await q`insert into guardian_link_code (tenant_id, channel, guardian_id, source, code_hash, expires_at)
      values (${t.id}, 'zalo', ${input.guardianId}, 'invitation', ${input.codeHash}, now() + interval '1 day')`;
    const [g] = await q`select phone from guardian where tenant_id = ${t.id} and id = ${input.guardianId}`;
    phone = String(g.phone);
  });
  return { phone };
}

/**
 * Removes what the Zalo simulator spec (#135) made: its messages (no role may delete them), the parent's test link,
 * and the audit entry of linking (the 0186 rollback refuses while one exists).
 */
export async function deleteSimulatorData(t: SeedCenter, input: { guardianId?: string; marker: string }): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove the simulator's rows (see .env.example)");
  const sender = input.guardianId ? `sim-${input.guardianId}` : "";
  await withRlsLifted(ownerUrl, ["audit_log", "guardian_channel_link", "guardian_link_code", "inbound_message"], async (q) => {
    await q`delete from inbound_message where tenant_id = ${t.id} and (sender_zalo_user_id = ${sender} or body like ${`%${input.marker}%`})`;
    await q`delete from guardian_channel_link where tenant_id = ${t.id} and external_user_id = ${sender}`;
    await q`delete from guardian_link_code where tenant_id = ${t.id} and guardian_id::text = ${input.guardianId ?? ""}`;
    await q`delete from audit_log where tenant_id = ${t.id} and action = 'guardian.channel_linked' and entity_id = ${input.guardianId ?? ""}`;
  });
}

export type SignInListFixture = { accountIds: string[]; guardianIds: string[]; phones: string[] };

/**
 * `count` fake parent logins of one seeded child with one sign-in each in `month` (YYYY-MM), for the list behind the owner's portal
 * sign-ins figure (#514), which pages at 50. The parents are linked to no child, only the login is, so no student page changes.
 * Removed by deletePortalSignInFixture.
 */
export async function insertPortalSignInFixture(t: SeedCenter, input: { studentId: string; month: string; count: number }): Promise<SignInListFixture> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to add the sign-in fixture");
  const f: SignInListFixture = { accountIds: [], guardianIds: [], phones: [] };
  const prefix = `0000${String(Math.floor(Math.random() * 1000)).padStart(3, "0")}`;
  // As the database owner: a portal login of a parent who is not the child's parent is not something the app may write.
  await withRlsLifted(ownerUrl, ["audit_log", "guardian", "portal_account", "portal_account_student"], async (q) => {
    for (let i = 0; i < input.count; i++) {
      const guardianId = randomUUID();
      const accountId = randomUUID();
      const phone = `${prefix}${String(i).padStart(3, "0")}`;
      await q`insert into guardian (id, tenant_id, full_name, phone) values (${guardianId}, ${t.id}, ${`Phụ huynh mẫu danh sách ${i}`}, ${phone})`;
      await q`insert into portal_account (id, tenant_id, kind, guardian_id, phone) values (${accountId}, ${t.id}, 'guardian', ${guardianId}, ${phone})`;
      await q`insert into portal_account_student (tenant_id, portal_account_id, student_id) values (${t.id}, ${accountId}, ${input.studentId})`;
      await q`insert into audit_log (tenant_id, actor_type, action, entity_type, entity_id, occurred_at)
              values (${t.id}, 'anonymous', 'portal.sign_in', 'portal_account', ${accountId}, (${`${input.month}-10 09:00`}::timestamp at time zone 'Asia/Ho_Chi_Minh') + make_interval(secs => ${i}))`;
      f.accountIds.push(accountId);
      f.guardianIds.push(guardianId);
      f.phones.push(phone);
    }
  });
  return f;
}

export async function deletePortalSignInFixture(t: SeedCenter, f: SignInListFixture | undefined): Promise<void> {
  if (!f || f.accountIds.length === 0) return;
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove the sign-in fixture");
  await withRlsLifted(ownerUrl, ["audit_log", "portal_account", "guardian"], async (q) => {
    await q`delete from audit_log where tenant_id = ${t.id} and action = 'portal.sign_in' and entity_id in ${q(f.accountIds)}`;
    await q`delete from portal_account where tenant_id = ${t.id} and id in ${q(f.accountIds)}`;
    await q`delete from guardian where tenant_id = ${t.id} and id in ${q(f.guardianIds)}`;
  });
}

/** An incoming message linked to no parent (#135), with a made-up sender. Returns its id. */
export async function addUnmatchedMessage(
  t: SeedCenter,
  input: { body: string | null; payload?: Record<string, string>; senderPhone?: string; receivedAt: string },
): Promise<string> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to add an incoming message (see .env.example)");
  const external = `e2e-${randomUUID()}`;
  let id = "";
  await withRlsLifted(ownerUrl, ["inbound_message"], async (q) => {
    const [row] = await q`insert into inbound_message (tenant_id, channel, external_id, sender_zalo_user_id, sender_phone, body, payload, received_at, status)
      values (${t.id}, 'zalo', ${external}, ${`sim-${external}`}, ${input.senderPhone ?? null}, ${input.body}, ${input.payload ? q.json(input.payload) : null}, ${input.receivedAt}, 'needs_review')
      returning id`;
    id = row.id as string;
  });
  return id;
}

/** Removes the messages of addUnmatchedMessage and the audit entries of the list screen (they block a rollback of 0186). */
export async function deleteUnmatchedMessages(t: SeedCenter, input: { marker: string; ids: string[] }): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove the incoming messages (see .env.example)");
  await withRlsLifted(ownerUrl, ["audit_log", "inbound_message"], async (q) => {
    for (const id of input.ids) {
      await q`delete from audit_log where tenant_id = ${t.id} and action = 'inbound_message.reviewed' and entity_id = ${id}`;
      await q`delete from inbound_message where tenant_id = ${t.id} and id = ${id}`;
    }
    await q`delete from inbound_message where tenant_id = ${t.id} and body like ${`%${input.marker}%`}`;
    await q`delete from audit_log where tenant_id = ${t.id} and action = 'inbound_message.list_viewed'`;
  });
}

/** Removes what the Zalo linking spec (#137) made for one parent: links, codes and their audit entries. */
export async function deleteZaloLinkingData(t: SeedCenter, guardianId: string): Promise<void> {
  const ownerUrl = process.env.DATABASE_OWNER_URL;
  if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove the Zalo linking rows (see .env.example)");
  await withRlsLifted(ownerUrl, ["audit_log", "guardian_channel_link", "guardian_link_code", "inbound_message"], async (q) => {
    await q`delete from inbound_message where tenant_id = ${t.id} and sender_zalo_user_id = ${`sim-${guardianId}`}`;
    await q`delete from guardian_channel_link where tenant_id = ${t.id} and guardian_id = ${guardianId}`;
    await q`delete from guardian_link_code where tenant_id = ${t.id} and guardian_id = ${guardianId}`;
    await q`delete from audit_log where tenant_id = ${t.id} and entity_id = ${guardianId}
      and action in ('guardian.channel_linked', 'guardian.channel_unlinked', 'guardian.link_code_created')`;
  });
}

/**
 * Removes what one fake support account left at a center (#185): its requests, their audit entries and notifications,
 * and the account. Only its own rows: the support sign-in spec keeps its accounts.
 */
export async function deleteSupportFixtures(t: SeedCenter, adminId: string): Promise<void> {
  const tables = ["support_view", "support_access", "audit_log", "notification", "platform_admin_event", "platform_admin_attempt",
    "platform_admin_session", "platform_admin_setup_token", "platform_admin_credential", "platform_admin"];
  await withRlsLifted(process.env.DATABASE_OWNER_URL!, tables, async (q) => {
    await q`select set_config('app.tenant_id', ${t.id}, true)`;
    const ids = q`(select id::text from support_access where platform_admin_id = ${adminId})`;
    await q`delete from notification where entity_type = 'support_access' and entity_id::text in ${ids}`;
    await q`delete from audit_log where (entity_type = 'support_access' and entity_id in ${ids}) or platform_admin_id = ${adminId}`;
    await q`delete from support_view where support_access_id in (select id from support_access where platform_admin_id = ${adminId})`;
    for (const table of ["support_access", "platform_admin_event", "platform_admin_attempt", "platform_admin_session", "platform_admin_setup_token", "platform_admin_credential"]) {
      await q.unsafe(`delete from ${table} where platform_admin_id = $1`, [adminId]);
    }
    await q`delete from platform_admin where id = ${adminId}`;
  });
}

/** Moves a support request or visit into the past (#185), so that "24 hours later" and "time is up" can be shown. */
export async function ageSupportAccess(t: SeedCenter, id: string, by: string): Promise<void> {
  await withRlsLifted(process.env.DATABASE_OWNER_URL!, ["support_access"], async (q) => {
    await q`select set_config('app.tenant_id', ${t.id}, true)`;
    await q`alter table support_access disable trigger support_access_guard`;
    await q`update support_access set created_at = created_at - ${by}::interval, request_expires_at = request_expires_at - ${by}::interval,
        decided_at = decided_at - ${by}::interval, opened_at = opened_at - ${by}::interval, expires_at = expires_at - ${by}::interval,
        ended_at = ended_at - ${by}::interval where id = ${id}`;
    await q`set constraints all immediate`;
    await q`alter table support_access enable trigger support_access_guard`;
  });
}

/** How many screens of a visit were opened: one row per screen load (#185). */
export async function supportViewCount(t: SeedCenter, id: string): Promise<number> {
  return withRlsLifted(process.env.DATABASE_OWNER_URL!, ["support_view"], async (q) => {
    await q`select set_config('app.tenant_id', ${t.id}, true)`;
    const [row] = await q<{ n: number }[]>`select count(*)::int as n from support_view where support_access_id = ${id}`;
    return row!.n;
  });
}

/** The one support account with this code. */
export async function supportAdminId(code: string): Promise<string> {
  return withRlsLifted(process.env.DATABASE_OWNER_URL!, ["platform_admin"], async (q) => {
    const [row] = await q<{ id: string }[]>`select id from platform_admin where support_code = ${code}`;
    return row!.id;
  });
}

/** Lets the current code step be used again: a test opens a visit within seconds of signing in. */
export async function freshSupportCodeStep(adminId: string): Promise<void> {
  await withRlsLifted(process.env.DATABASE_OWNER_URL!, ["platform_admin_credential"], async (q) => {
    await q`update platform_admin_credential set last_totp_step = 0 where platform_admin_id = ${adminId}`;
  });
}

/**
 * For the leak test of the support screens (#185, ADR 0027 §11 test 6): what a center keeps about people, money and
 * files, which no screen of the admin host may show. Read as the center's owner.
 */
export async function centerPrivateValues(t: SeedCenter): Promise<{ texts: string[]; amounts: number[] }> {
  return asOwner(t, async (tx) => {
    const column = async (table: string, name: string) =>
      ((await tx.execute(sql.raw(`select distinct ${name}::text as v from ${table} where ${name} is not null`))) as unknown as { v: string }[]).map((r) => r.v);
    const texts: string[] = [];
    for (const [table, name] of [
      ["app_user", "full_name"], ["app_user", "email"], ["student", "full_name"], ["student", "phone"], ["student", "school"],
      ["guardian", "full_name"], ["guardian", "phone"], ["guardian", "email"], ["teacher", "full_name"], ["lead", "note"],
      ["branch", "address"], ["course", "name"], ["import_job", "file_name"], ["import_job", "file_key"],
      ["message", "rendered_text"],
      // message.recipient_phone_masked (a masked number, written only by the delivery worker) is left out: nothing fills it before a send.
    ] as const) {
      const values = await column(table, name);
      // A column that returns nothing would make the leak check pass for the wrong reason.
      if (values.length === 0) throw new Error(`centerPrivateValues: ${table}.${name} has no values for this center`);
      texts.push(...values.filter((v) => v.trim().length > 3));
    }
    const amounts = [...(await column("payment", "amount_vnd")), ...(await column("enrolment_price", "agreed_price_vnd"))];
    return { texts, amounts: amounts.map(Number).filter((n) => Math.abs(n) >= 100_000) };
  });
}

export const SUPPORT_IMPORT_MARKS = { file: "fake-danh-sach-bimat.xlsx", header: "Cột bí mật fake", rows: 4242 };

/** Fake personal values for the columns that `centerPrivateValues` reads and the seed leaves empty. */
export const SUPPORT_PRIVATE_SAMPLES = {
  studentCode: "ZZ-HOTRO-01",
  studentPhone: "0100000987",
  guardianPhone: "0100000986",
  guardianEmail: "phu-huynh-bimat@example.com",
  leadNote: "Ghi chú tư vấn bí mật (mẫu)",
  branchAddress: "99 Đường Bí Mật Mẫu, Quận Giả",
};

/**
 * One import with a marked file name and header, and fake values in the columns the seed leaves empty (a student
 * phone, a parent email, a lead note, a branch address), so the support screens have
 * something to leave out and `centerPrivateValues` finds a value in every column. Returns its remover.
 */
export async function insertMarkedImport(t: SeedCenter): Promise<() => Promise<void>> {
  const id = randomUUID();
  const { file, header, rows } = SUPPORT_IMPORT_MARKS;
  const p = SUPPORT_PRIVATE_SAMPLES;
  const branchId = t.branches[0]!.id;
  const saved = await asOwner(t, async (tx) => {
    await tx.execute(sql`insert into import_job (id, tenant_id, branch_id, created_by, kind, file_key, file_name, headers, total_rows)
      values (${id}, app_current_tenant_id(), ${branchId}, ${seedUser(t, "owner").id}, 'students', ${`imports/${id}/${file}`},
              ${file}, ARRAY[${header}], ${rows})`);
    const [student] = (await tx.execute(sql`insert into student (tenant_id, branch_id, student_code, full_name, phone)
      values (app_current_tenant_id(), ${branchId}, ${p.studentCode}, 'Học viên Hỗ trợ (Mẫu)', ${p.studentPhone}) returning id`)) as unknown as { id: string }[];
    await tx.execute(sql`insert into lead (tenant_id, student_id, branch_id, note) values (app_current_tenant_id(), ${student!.id}, ${branchId}, ${p.leadNote})`);
    const [guardian] = (await tx.execute(sql`insert into guardian (tenant_id, full_name, phone, email)
      values (app_current_tenant_id(), 'Phụ huynh Hỗ trợ (Mẫu)', ${p.guardianPhone}, ${p.guardianEmail}) returning id`)) as unknown as { id: string }[];
    const [branch] = (await tx.execute(sql`select id, address from branch where id = ${branchId}`)) as unknown as { id: string; address: string | null }[];
    await tx.execute(sql`update branch set address = ${p.branchAddress} where id = ${branchId}`);
    return { studentId: student!.id, guardianId: guardian!.id, oldAddress: branch!.address };
  });
  return async () => {
    const ownerUrl = process.env.DATABASE_OWNER_URL;
    if (!ownerUrl) throw new Error("DATABASE_OWNER_URL is needed to remove the support fixture (see .env.example)");
    await withRlsLifted(ownerUrl, ["branch", "guardian", "import_job", "lead", "lead_stage_event", "student"], async (q) => {
      await q`update branch set address = ${saved.oldAddress} where id = ${branchId}`;
      await q`delete from guardian where id = ${saved.guardianId}`;
      await q`delete from lead_stage_event where student_id = ${saved.studentId}`;
      await q`delete from lead where student_id = ${saved.studentId}`;
      await q`delete from student where id = ${saved.studentId}`;
      await q`delete from import_job where id = ${id}`;
    });
  };
}

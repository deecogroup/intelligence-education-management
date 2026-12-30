// Deterministic seed: two obviously fake tenants, two branches each, one user per role, and
// fake students, guardians, courses, enrolments, an import and a portal account per tenant, plus
// rooms, holidays, teachers, classes with generated sessions, rosters and attendance (#26), and
// message settings, a template override, queued and sent messages and a portal link (#74).
// Runs as the migration owner role. Re-running replaces the seed tenants (and only them).
// Used by scripts/db/seed.mts and the DB test suite setup.
import { createHash, randomBytes } from "node:crypto";
import { hash } from "@node-rs/argon2";
import { and, eq, sql } from "drizzle-orm";
import type { Db } from "../../src/db/client";
import { maskPhone } from "../../src/lib/phone";
import {
  absenceConversation,
  absenceReport,
  appUser,
  assessment,
  attendance,
  auditLog,
  authSession,
  branch,
  classAssessment,
  classEnrolment,
  classPattern,
  classSession,
  codeCheckFailure,
  commissionRule,
  commissionStatement,
  discountRequest,
  enrolmentGift,
  consentRecord,
  course,
  courseBranch,
  courseFee,
  enrolment,
  enrolmentDiscount,
  enrolmentPrice,
  exercise,
  guardian,
  guardianChannelLink,
  guardianLinkCode,
  holiday,
  followUpTask,
  importJob,
  importMapping,
  importRow,
  inboundMessage,
  lead,
  leadSource,
  lessonReport,
  loginAttempt,
  makeupCredit,
  makeupCreditWithheld,
  message,
  messageChannelCredential,
  messageSendLog,
  messageSetting,
  messageTemplate,
  oneTimeCode,
  portalAccount,
  portalAccountStudent,
  portalLinkToken,
  promotion,
  promotionBranch,
  promotionCourse,
  referral,
  renewal,
  renewalRule,
  placementTest,
  room,
  roomBooking,
  salesTarget,
  scheduleChange,
  staffMessage,
  dataExport,
  schoolClass,
  student,
  studentCodeCounter,
  studentGuardian,
  syllabus,
  syllabusLesson,
  teacher,
  teacherAvailability,
  teacherBranch,
  tenant,
  tenantDomain,
  tenantSetting,
  userBranch,
  userCredential,
  pause,
  payRate,
  payrollPeriod,
  payStatement,
  payStatementLine,
  transfer,
  transferAmount,
  voucher,
  waitingListEntry,
} from "../../src/db/schema";
import type { Tx } from "../../src/db/client";
import { anonymousContext, type SystemContext } from "../../src/db/context";
import { setRequestContext, withSystemActor, withTenant } from "../../src/db/tenant";
import { FAKE_MARK, firstRosteredEnrolment, SEED_LEAVE_ENDS_ON, SEED_LEAVE_STARTS_ON, SEED_PASSWORD, seedSettingsOf, SEED_TENANTS, type SeedTenant } from "./seed-data.mts";

/** argon2id with the 0004-auth parameters (19 MiB, 2 passes, parallelism 1). */
export const SEED_ARGON2_OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

/** Random 32 bytes hashed with sha256; the input is thrown away, so nobody can use the row. */
const unusableDigest = () => createHash("sha256").update(randomBytes(32)).digest();

export async function seedTenants(db: Db, tenants: readonly SeedTenant[] = SEED_TENANTS): Promise<void> {
  // One hash for all seeded users (fake centers only); argon2id defaults to a random salt.
  const passwordHash = await hash(SEED_PASSWORD, SEED_ARGON2_OPTIONS);
  for (const t of tenants) {
    // Row-level security is forced for the owner role too, so provisioning runs inside the
    // new tenant's own context. It is the anonymous actor because it writes credentials, as
    // the invite flow does (only the anonymous actor or the user themself may, drizzle/0008).
    await withTenant(
      anonymousContext(t.id),
      async (tx) => {
        await tx.delete(tenant).where(eq(tenant.id, t.id));
        await tx.insert(tenant).values({ id: t.id, name: t.name, primaryColor: t.primaryColor });
        await tx.insert(tenantDomain).values({ subdomain: t.subdomain, tenantId: t.id });
        await tx.insert(branch).values(t.branches.map((b) => ({ ...b, tenantId: t.id })));
        await tx.insert(appUser).values(
          t.users.map((u) => ({
            id: u.id,
            tenantId: t.id,
            email: u.email,
            fullName: u.fullName,
            role: u.role,
          })),
        );
        // Every seed user signs in with SEED_PASSWORD (fake centers only; seed-guard.mts keeps
        // this seed off any non-local database).
        await tx
          .insert(userCredential)
          .values(t.users.map((u) => ({ tenantId: t.id, userId: u.id, passwordHash })));
        const links = t.users.flatMap((u) =>
          u.branchIds.map((branchId) => ({ tenantId: t.id, userId: u.id, branchId })),
        );
        await tx.insert(userBranch).values(links);
        await tx.insert(tenantSetting).values(
          Object.entries(seedSettingsOf(t)).map(([key, value]) => ({ tenantId: t.id, key, value })),
        );
        await tx.insert(auditLog).values({
          tenantId: t.id,
          actorType: "system",
          action: "seed.created",
          entityType: "tenant",
          entityId: t.id,
        });
      },
      db,
    );
    // Sample records are entered as the center's owner: the student-records and tuition
    // policies need a staff role, and only the owner may set course fees.
    const owner = t.users.find((u) => u.role === "owner")!;
    await withTenant(
      { tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) },
      async (tx) => {
        await seedRecords(tx, t);
        // In the same transaction as the enrolment prices: a discount line is accepted only with
        // the price revision it belongs to (enrolment_discount_guard, 0051).
        await seedGrowth(tx, t);
        await seedPayments(tx, t);
        await seedSchedule(tx, t);
        await seedStaffTime(tx, t);
        await seedScheduleChanges(tx, t);
        await seedWeek4(tx, t);
        await seedStudentCare(tx, t);
        await seedPlacementTests(tx, t);
        await seedPay(tx, t);
        await seedMessages(tx, t);
      },
      db,
    );
    // A parent entered twice, merged by the owner (#171; 0153), in its own transaction: the merge
    // marks its transaction (record_merge.merge_xact), so nothing else is written in it.
    await withTenant(
      { tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) },
      (tx) => seedGuardianMerge(tx, t),
      db,
    );
    // The commission job's part (#117): the seeded payments' accrual requests become commission
    // lines, written as the job writes them (app_commission_accrue_pending, system actor only).
    await withSystemActor(t.id, (tx) => tx.execute(sql`select * from app_commission_accrue_pending(1000)`), db);
    // The usage job's part (#182; 0121): this month's and last month's active-student counts per
    // branch, written as the job writes them (app_usage_recalculate_month, system actor only).
    await withSystemActor(
      t.id,
      (tx) =>
        tx.execute(sql`select m.month, r.* from (values
            (date_trunc('month', app_tenant_today())::date - interval '1 month'),
            (date_trunc('month', app_tenant_today())::date)) as m(month),
          lateral app_usage_recalculate_month(m.month::date) r`),
      db,
    );
    // The schedule notice job's part (#139; 0133): the seeded schedule changes (one per branch)
    // gathered into notices as the job gathers them (app_schedule_notice_collect, system actor
    // only), as if their window had closed, so both tables have rows in every branch. The seed
    // files no message (the job's enqueue is application code).
    await withSystemActor(
      t.id,
      (tx) => tx.execute(sql`select * from app_schedule_notice_collect(now() + interval '2 hours')`),
      db,
    );
    // The message worker's part (#74): it marks one message sent and creates a portal link.
    await withSystemActor(t.id, (tx) => seedMessageDelivery(tx, t), db);
    // The staff email worker's part (#178; 0112): one delivered password reset to the teacher's
    // login (ids and delivery facts only; nothing queued, so no worker sends it).
    await withSystemActor(t.id, (tx) => seedStaffMessage(tx, t), db);
    // The center's Zalo login (#81; 0162): a refused one with made-up ciphertext, so the table has a
    // row in every center and no seeded center can ever look connected.
    await withSystemActor(t.id, (tx) => seedChannelCredential(tx, t), db);
    // The owner's data export (#181; 0152): asked by the owner, started and given up by the export
    // job (system actor), so the table has a row in every center and no file exists.
    await withSystemActor(t.id, (tx, ctx) => seedDataExport(tx, t, ctx), db);
    // The Zalo webhook's and the AI worker's part (#135, #136; 0063): inbound messages and an
    // absence conversation, written by the system actor as they will be.
    await withSystemActor(t.id, (tx) => seedInbound(tx, t), db);
    // The attendance save's part (#125; 0082): a withheld make-up decision per branch, written as
    // the system actor (as app_makeup_credit_sync_marks writes it, run here as the owner role).
    await withSystemActor(t.id, (tx) => seedMakeupWithheld(tx, t), db);
    // The owner alerts job's part (#161; 0155): the seeded classes under their minimum at each
    // branch and the approvals waiting in the owner's inbox, opened as the job opens them (system
    // actor; the insert notifies the owner and the branch managers, ids only).
    await withSystemActor(
      t.id,
      (tx) =>
        tx.execute(sql`insert into owner_alert (tenant_id, branch_id, kind, opened_on, last_seen_on)
          select ${t.id}::uuid, b.id, 'class_under_minimum', app_tenant_today(), app_tenant_today()
            from unnest(${`{${t.branches.map((b) => b.id).join(",")}}`}::uuid[]) as b(id)
          union all
          select ${t.id}::uuid, null, 'approvals_waiting', app_tenant_today(), app_tenant_today()`),
      db,
    );
    // Sign-in rows are written as the sign-in flow writes them: before anyone is signed in
    // (one_time_code is closed to signed-in contexts, session to other users' contexts).
    await withTenant(
      anonymousContext(t.id),
      (tx) => seedSignIn(tx, t),
      db,
    );
  }
}

/** Two records of one parent, linked to no student; the second is merged into the first (keeps the first's phone). */
async function seedGuardianMerge(tx: Tx, t: SeedTenant): Promise<void> {
  const { kept, merged } = t.records.guardianMerge;
  await tx.insert(guardian).values([kept, merged].map((g) => ({ ...g, tenantId: t.id })));
  await tx.execute(sql`select * from app_merge_parents(${kept.id}, ${merged.id}, 1, 1, '{"phone": "kept"}'::jsonb)`);
}

/** A hash of random bytes nobody knows: seeded sessions and codes can never be used. */
const unusableHash = () => createHash("sha256").update(randomBytes(32)).digest("hex");

async function seedRecords(tx: Tx, t: SeedTenant): Promise<void> {
  const r = t.records;
  const tenantId = t.id;
  const owner = t.users.find((u) => u.role === "owner")!.id;

  await tx.insert(course).values(
    r.courses.map((c) => ({
      id: c.id,
      tenantId,
      name: c.name,
      level: c.level,
      billingUnit: c.billingUnit,
      sessionCount: c.sessionCount,
      monthCount: c.monthCount,
      sessionMinutes: c.sessionMinutes,
    })),
  );
  await tx
    .insert(courseBranch)
    .values(r.courses.flatMap((c) => c.branchIds.map((branchId) => ({ tenantId, courseId: c.id, branchId }))));
  // One fee per course (defaults row 30), stored on every branch row where it is offered.
  await tx.insert(courseFee).values(
    r.courses.flatMap((c) =>
      c.branchIds.map((branchId) => ({ tenantId, courseId: c.id, branchId, feeVnd: c.feeVnd, updatedBy: owner })),
    ),
  );

  const { job, rows } = r.importJob;
  await tx.insert(importJob).values({
    id: job.id,
    tenantId,
    branchId: job.branchId,
    createdBy: job.createdBy,
    status: "committed",
    fileKey: job.fileKey,
    fileName: job.fileName,
    headers: job.headers,
    totalRows: rows.length,
    mapping: job.mapping,
    summary: { created: rows.length },
    // committed_at and committed_by are stamped by import_job_status_guard; the job's
    // enrolments below must be inserted in this same transaction (enrolment_import_job_guard).
  });
  await tx.insert(importMapping).values({
    tenantId,
    branchId: job.branchId,
    headerSignature: job.headerSignature,
    headers: job.headers,
    mapping: job.mapping,
    updatedBy: job.createdBy,
  });

  await tx.insert(guardian).values(r.guardians.map((g) => ({ ...g, tenantId })));
  await tx.insert(student).values(r.students.map((s) => ({ ...s, tenantId })));
  // Generated codes (app_next_student_codes, 0012) start at 1; seed codes use another form.
  await tx.insert(studentCodeCounter).values({ tenantId, nextNumber: 1 });
  await tx.insert(studentGuardian).values(r.studentGuardians.map((l) => ({ ...l, tenantId })));
  await tx.insert(enrolment).values(
    r.enrolments.map((e) => ({
      id: e.id,
      tenantId,
      branchId: e.branchId,
      studentId: e.studentId,
      courseId: e.courseId,
      startDate: e.startDate,
      sessionsPurchased: e.sessionsPurchased,
      salespersonUserId: e.salespersonUserId,
      source: e.source,
      importJobId: e.importJobId,
    })),
  );
  // Revision 1 of each agreed price (restricted side table, ADR 0006 §2).
  await tx.insert(enrolmentPrice).values(
    r.enrolments.map((e) => ({
      tenantId,
      branchId: e.branchId,
      enrolmentId: e.id,
      listPriceVnd: e.source === "import" ? null : r.courses.find((c) => c.id === e.courseId)!.feeVnd,
      agreedPriceVnd: e.agreedPriceVnd,
      createdBy: owner,
    })),
  );
  await tx.insert(importRow).values(
    rows.map((row) => ({
      id: row.id,
      tenantId,
      branchId: job.branchId,
      importJobId: job.id,
      rowNumber: row.rowNumber,
      data: row.data,
      status: "imported" as const,
      action: "create",
      studentId: row.studentId,
      guardianId: row.guardianId,
      enrolmentId: r.enrolments.find((e) => e.studentId === row.studentId)?.id ?? null,
      undoData: { created: ["student"] },
    })),
  );
  // An upload still being mapped in the other branch (rows pending, nothing written yet).
  const draft = r.draftImport;
  await tx.insert(importJob).values({
    id: draft.job.id,
    tenantId,
    branchId: draft.job.branchId,
    createdBy: draft.job.createdBy,
    status: "mapping",
    fileKey: draft.job.fileKey,
    fileName: draft.job.fileName,
    headers: draft.job.headers,
    totalRows: draft.rows.length,
  });
  await tx.insert(importMapping).values({
    tenantId,
    branchId: draft.job.branchId,
    headerSignature: draft.job.headerSignature,
    headers: draft.job.headers,
    mapping: draft.job.mapping,
    updatedBy: draft.job.createdBy,
  });
  await tx.insert(importRow).values(
    draft.rows.map((row) => ({
      id: row.id,
      tenantId,
      branchId: draft.job.branchId,
      importJobId: draft.job.id,
      rowNumber: row.rowNumber,
      data: row.data,
    })),
  );
  await tx
    .insert(consentRecord)
    .values([...r.consents, ...inboundConsents(t)].map((c) => ({ ...c, tenantId, source: "staff", wordingVersion: "mau-1" })));

  const pa = r.portalAccount;
  await tx
    .insert(portalAccount)
    .values({ id: pa.id, tenantId, kind: "guardian", guardianId: pa.guardianId, phone: pa.phone });
  await tx
    .insert(portalAccountStudent)
    .values(pa.studentIds.map((studentId) => ({ tenantId, portalAccountId: pa.id, studentId })));
}

/**
 * Slice D (#75): promotions with their branches and courses, the discount lines of the seeded
 * price decisions (which raise the promotion's times_used), and leads. Leads are created as the
 * app creates them; stage moves and round-robin assignment go through app_lead_move() and
 * app_lead_assign_round_robin(), the only writers of those columns and of the history. Every
 * center already has the built-in lead sources (trigger tenant_default_lead_sources).
 */
async function seedGrowth(tx: Tx, t: SeedTenant): Promise<void> {
  const tenantId = t.id;
  const g = t.records.growth;
  await tx.insert(promotion).values(
    g.promotions.map((p) => ({
      id: p.id,
      tenantId,
      name: p.name,
      discountType: p.discountType,
      percentBp: p.percentBp,
      amountVnd: p.amountVnd,
      allCourses: p.allCourses,
      validFrom: p.validFrom,
      combinable: p.combinable,
      status: p.status,
    })),
  );
  await tx
    .insert(promotionBranch)
    .values(g.promotions.flatMap((p) => p.branchIds.map((branchId) => ({ tenantId, promotionId: p.id, branchId }))));
  const courseRows = g.promotions.flatMap((p) => p.courseIds.map((courseId) => ({ tenantId, promotionId: p.id, courseId })));
  if (courseRows.length > 0) await tx.insert(promotionCourse).values(courseRows);
  if (g.discounts.length > 0) {
    await tx.insert(enrolmentDiscount).values(g.discounts.map((d) => ({ ...d, tenantId, priceRevision: 1 })));
  }
  const sources = await tx.select({ id: leadSource.id, key: leadSource.systemKey }).from(leadSource);
  const sourceId = (key: string) => sources.find((s) => s.key === key)!.id;
  for (const l of g.leads) {
    await tx.insert(lead).values({
      tenantId,
      studentId: l.studentId,
      branchId: l.branchId,
      leadSourceId: sourceId(l.sourceKey),
      nextFollowUpDate: l.nextFollowUpDate,
    });
    if (l.moveTo) {
      await tx.execute(sql`select app_lead_move(${l.studentId}::uuid, ${l.moveTo}, null, 'Hẹn kiểm tra đầu vào (mẫu)')`);
    }
    if (l.roundRobin) await tx.execute(sql`select app_lead_assign_round_robin(${l.studentId}::uuid)`);
  }
  // Week 4 (#117, 0055), as the owner. Commission rules come before seedPayments, so the
  // payments' accrual (after this transaction) finds them.
  await tx.insert(referral).values(g.referrals.map((r) => ({ ...r, tenantId })));
  await tx.insert(voucher).values(g.vouchers.map((v) => ({ ...v, tenantId })));
  await tx.insert(enrolmentGift).values(g.gifts.map((x) => ({ ...x, tenantId })));
  await tx
    .insert(discountRequest)
    .values(g.discountRequests.map((d) => ({ ...d, tenantId, proposedBy: t.users.find((u) => u.role === "owner")!.id })));
  await tx.insert(salesTarget).values(g.salesTargets.map((x) => ({ ...x, tenantId })));
  await tx.insert(commissionRule).values(g.commissionRules.map((r) => ({ ...r, tenantId })));
  await tx.insert(commissionStatement).values(g.commissionStatements.map((x) => ({ ...x, tenantId })));
  // Approved by the owner (the guard stamps who and when): final, so no seeded draft blocks building a month (#153).
  await tx.execute(sql`update commission_statement set status = 'approved', version = version + 1 where tenant_id = ${tenantId} and status = 'draft'`);
}

/** The instant the current month starts in Asia/Ho_Chi_Minh (UTC+7, no daylight saving). */
function startOfMonthInVietnam(nowMs: number): number {
  const offset = 7 * 3600 * 1000;
  const local = new Date(nowMs + offset);
  return Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - offset;
}

/**
 * Instalment plans and one payment per branch (#72). The app writes instalments only through
 * app_replace_payment_schedule() (#83), and payments, receipts, receipt counters and commission
 * accrual requests only through app_record_payment() (it has SELECT only on those tables), so
 * the seed takes the same path, as the center's owner.
 */
async function seedPayments(tx: Tx, t: SeedTenant): Promise<void> {
  for (const p of t.records.payments) {
    const ordered = [...p.instalments].sort((a, b) => a.sequence - b.sequence);
    const instalments = ordered.map((i) => ({ dueDate: i.dueDate, amountVnd: i.amountVnd }));
    const [{ stamp }] = (await tx.execute(
      sql`select schedule_stamp as stamp from app_payment_schedule_status(array[${p.enrolmentId}]::uuid[])`,
    )) as unknown as { stamp: string }[];
    await tx.execute(
      sql`select * from app_replace_payment_schedule(${p.enrolmentId}::uuid, ${stamp}, ${JSON.stringify(instalments)}::jsonb)`,
    );
    // Payments name no instalment (#84): the allocation applies this one to instalment 1.
    const first = ordered[0];
    // Yesterday, but never before the 1st of the current month in the center's time zone
    // (Asia/Ho_Chi_Minh, UTC+7 all year): the commission lines then belong to the current month,
    // for which no seeded salesperson has a statement, so building it is never refused as
    // "an earlier month was skipped" (0072 commission_statement_earlier_month_unbuilt, #153).
    const paidAt = new Date(Math.max(Date.now() - 24 * 3600 * 1000, startOfMonthInVietnam(Date.now())));
    await tx.execute(
      sql`select * from app_record_payment(${p.enrolmentId}::uuid, ${first.amountVnd}::bigint, ${p.method},
                                           ${paidAt.toISOString()}::timestamptz, null::text, false, ${p.idempotencyKey}::uuid)`,
    );
  }
}

/**
 * Refunds, transfers, pauses and follow-up tasks (#114), in both branches, as the owner after the
 * schedule. The transfers are written as app_transfer_enrolment() writes them (steps 4 and 5),
 * with the new enrolments already inserted by seedRecords under fixed ids: the transfer row, its
 * out/in amounts (nothing carried) and app_enrolment_end() for the old enrolment. Refund
 * requests go through app_request_refund() (approval required by default, so no balance
 * changes); pauses and tasks are plain inserts (row security and triggers apply).
 */
async function seedWeek4(tx: Tx, t: SeedTenant): Promise<void> {
  const tenantId = t.id;
  const owner = t.users.find((u) => u.role === "owner")!.id;
  for (const x of t.records.week4.transfers) {
    const studentId = t.records.enrolments.find((e) => e.id === x.fromEnrolmentId)!.studentId;
    const [tr] = await tx
      .insert(transfer)
      .values({
        tenantId,
        branchId: x.branchId,
        toBranchId: x.branchId,
        fromEnrolmentId: x.fromEnrolmentId,
        toEnrolmentId: x.toEnrolmentId,
        kind: "course",
        transferOn: x.transferOn,
        reason: x.reason,
        createdBy: owner,
        idempotencyKey: x.idempotencyKey,
      })
      .returning({ id: transfer.id });
    await tx.insert(transferAmount).values([
      { tenantId, branchId: x.branchId, transferId: tr.id, transferOn: x.transferOn, kind: "course", enrolmentId: x.fromEnrolmentId, direction: "out", amountVnd: 0 },
      { tenantId, branchId: x.branchId, transferId: tr.id, transferOn: x.transferOn, kind: "course", enrolmentId: x.toEnrolmentId, direction: "in", amountVnd: 0 },
    ]);
    await tx.execute(sql`select app_enrolment_end(${x.fromEnrolmentId}::uuid, ${x.transferOn}::date)`);
    await tx.insert(pause).values({
      tenantId,
      branchId: x.branchId,
      enrolmentId: x.toEnrolmentId,
      startsOn: x.pause.startsOn,
      endsOn: x.pause.endsOn,
      reason: x.pause.reason,
    });
    // The renewal the task follows up (0063: renewals are created by app_renewal_sync; the seed,
    // as the owner role, writes one directly), due by its course's rule (seedStudentCare).
    const [rn] = await tx
      .insert(renewal)
      .values({
        tenantId,
        branchId: x.branchId,
        enrolmentId: x.toEnrolmentId,
        studentId,
        dueOn: x.task.dueOn,
        dueReason: "sessions_left",
        salespersonUserId: t.records.enrolments.find((e) => e.id === x.toEnrolmentId)!.salespersonUserId,
      })
      .returning({ id: renewal.id });
    await tx.insert(followUpTask).values({
      tenantId,
      branchId: x.branchId,
      enrolmentId: x.toEnrolmentId,
      studentId,
      kind: "renewal",
      renewalId: rn.id,
      assignedUserId: x.task.assignedUserId,
      dueOn: x.task.dueOn,
    });
  }
  // Students who change branch (#273): moved by app_transfer_enrolment() itself, the only way
  // student.branch_id changes (0067). Its trigger keeps the code and name as on leaving at the
  // branch left (student_former_branch, 0060), so every branch has a row. Nothing was paid: the
  // old enrolment's price is released in full and nothing is carried.
  for (const x of t.records.week4.moves) {
    await tx.execute(
      sql`select * from app_transfer_enrolment(${x.fromEnrolmentId}::uuid, ${x.courseId}::uuid, ${x.toBranchId}::uuid,
            ${x.transferOn}::date, ${x.transferOn}::date, null::integer, null::bigint, null::uuid, 0::bigint,
            ${x.priceReleasedVnd}::bigint, 0::integer, ${x.reason}, ${x.idempotencyKey}::uuid)`,
    );
  }
  for (const x of t.records.week4.refunds) {
    await tx.execute(
      sql`select * from app_request_refund(${x.enrolmentId}::uuid, ${x.amountVnd}::bigint, 0::bigint, null::integer, false,
            ${x.effectiveOn}::date, ${x.reason}, null::text, null::timestamptz, ${x.idempotencyKey}::uuid)`,
    );
  }
  // Students report (#169, 0077): the seeded leaver (status `left`) is at branch 2, so the last
  // branch-1 student enrolled by hand leaves (reason `schedule`) and comes back. The trigger keeps
  // a closed student_leaving row at branch 1, so every branch has one; the status stays `enrolled`.
  const b1 = t.branches[0].id;
  const moved = new Set(t.records.week4.moves.map((x) => x.studentId));
  const returning = t.records.students.findLast(
    (s) => s.branchId === b1 && s.status === "enrolled" && s.importJobId === null && !moved.has(s.id),
  );
  if (!returning) throw new Error(`seed: no branch-1 student to leave and come back in ${t.subdomain}`);
  await tx.update(student).set({ status: "left", leavingReason: "schedule" }).where(eq(student.id, returning.id));
  await tx.update(student).set({ status: "enrolled", leavingReason: null }).where(eq(student.id, returning.id));
}

/**
 * Student care v4 (#115, 0063), entered as the owner, in both branches: a renewal rule for each
 * branch's first course (14 days before the end or 3 sessions left, defaults row 61), a make-up
 * credit for the first excused absence of each branch (an exception for an absence when a branch
 * has no excused mark), and an assessment per branch (a placement result and, where a class has a
 * roster, a mid-course result on a class test sheet, 0116). The renewals and their tasks are written by seedWeek4.
 */
async function seedStudentCare(tx: Tx, t: SeedTenant): Promise<void> {
  const tenantId = t.id;
  const r = t.records;
  const sc = r.schedule;
  for (const b of t.branches) {
    const c = r.courses.find((x) => x.branchIds.includes(b.id))!;
    await tx.insert(renewalRule).values({ tenantId, branchId: b.id, courseId: c.id, daysBeforeEnd: 14, sessionsLeftThreshold: 3 });

    const marks = sc.attendance.filter((a) => a.branchId === b.id);
    const missed = marks.find((a) => a.status === "excused") ?? marks.find((a) => a.status === "absent");
    if (!missed) throw new Error(`seed: no absence at ${b.code} for a make-up credit`);
    const place = sc.classEnrolments.find((ce) => ce.id === missed.classEnrolmentId)!;
    await tx.insert(makeupCredit).values({
      tenantId,
      branchId: b.id,
      enrolmentId: place.enrolmentId,
      studentId: missed.studentId,
      missedClassSessionId: missed.classSessionId,
      kind: missed.status === "excused" ? "excused" : "exception",
      exceptionReason: missed.status === "excused" ? null : "Ốm đột xuất, quản lý cho học bù (mẫu)",
      grantedBy: null,
      expiresAt: new Date("2027-03-31T16:59:59Z"),
    });

    const pupil = r.students.find((s) => s.branchId === b.id)!;
    await tx.insert(assessment).values({
      tenantId,
      branchId: b.id,
      studentId: pupil.id,
      kind: "placement",
      assessedOn: "2026-10-05",
      score: "42.50",
      maxScore: "60.00",
      scale: "Thang điểm mẫu",
      level: "Sơ cấp 2",
      teacherComment: "Phát âm tốt, cần luyện thêm ngữ pháp (mẫu).",
      enteredBy: t.users.find((u) => u.role === "owner")!.id,
    });
    const rostered = firstRosteredEnrolment(r, b.id);
    if (rostered) {
      // A class test sheet (0116, #173) with the mid-course result on it.
      const [sheet] = await tx
        .insert(classAssessment)
        .values({
          tenantId,
          branchId: b.id,
          classId: rostered.classId,
          kind: "mid_course",
          assessedOn: "2026-11-20",
          maxScore: "10.00",
          scale: "Thang điểm 10 (mẫu)",
          createdBy: t.users.find((u) => u.role === "owner")!.id,
        })
        .returning({ id: classAssessment.id });
      await tx.insert(assessment).values({
        tenantId,
        branchId: b.id,
        studentId: rostered.studentId,
        kind: "mid_course",
        classId: rostered.classId,
        classAssessmentId: sheet.id,
        assessedOn: "2026-11-20",
        score: "7.50",
        maxScore: "10.00",
        scale: "Thang điểm 10 (mẫu)",
        level: null,
        teacherComment: "Tiến bộ đều (mẫu).",
        enteredBy: t.users.find((u) => u.role === "owner")!.id,
      });
    }
  }
}

/**
 * Placement tests (#165, 0147), entered as the owner: one per branch for that branch's first lead,
 * without a result and without a teacher (no busy slot), so the table has rows in both branches
 * (tenancy and branch-isolation suites). Branch 2 uses seedStaffTime's placement_test booking;
 * branch 1 gets its own on the same Sunday, in Phòng 102, clear of every class and booking.
 */
async function seedPlacementTests(tx: Tx, t: SeedTenant): Promise<void> {
  const tenantId = t.id;
  const [b1, b2] = t.branches.map((b) => b.id);
  const [, r2] = t.records.schedule.rooms;
  const lead = (branchId: string) => t.records.growth.leads.find((l) => l.branchId === branchId)!.studentId;
  const [own] = await tx
    .insert(roomBooking)
    .values({ tenantId, branchId: b1, roomId: r2.id, startsAt: new Date("2026-11-29T04:00:00Z"), endsAt: new Date("2026-11-29T05:00:00Z"), purpose: "placement_test", peopleCount: 1, note: null })
    .returning({ id: roomBooking.id });
  const [shared] = await tx
    .select({ id: roomBooking.id })
    .from(roomBooking)
    .where(and(eq(roomBooking.tenantId, tenantId), eq(roomBooking.branchId, b2), eq(roomBooking.purpose, "placement_test")));
  await tx.insert(placementTest).values([
    { tenantId, branchId: b1, studentId: lead(b1), roomBookingId: own.id, createdBy: t.users.find((u) => u.role === "owner")!.id },
    { tenantId, branchId: b2, studentId: lead(b2), roomBookingId: shared.id, createdBy: t.users.find((u) => u.role === "owner")!.id },
  ]);
}

/**
 * Inbound parent messages and an absence conversation (#135, #136; 0063), as the system actor:
 * one message from a guardian of a branch-1 student, linked to a conversation still collecting,
 * and one from an unknown Zalo user, waiting for review. Fake ids and text.
 */
/**
 * One withheld make-up decision per branch (#125 AC2, 0082): an excused mark (or, when a branch has
 * a single excused mark, which holds the seeded credit, an absent one) of a place whose enrolment is
 * at the branch, recorded as earning no credit because make-ups were off (`disabled`). The profile
 * shows it only while the mark is excused and no live credit stands on it.
 */
async function seedMakeupWithheld(tx: Tx, t: SeedTenant): Promise<void> {
  const sc = t.records.schedule;
  for (const b of t.branches) {
    const atBranch = (a: (typeof sc.attendance)[number]) => {
      const place = sc.classEnrolments.find((ce) => ce.id === a.classEnrolmentId);
      const e = place && t.records.enrolments.find((x) => x.id === place.enrolmentId);
      return a.branchId === b.id && e?.branchId === b.id ? place : undefined;
    };
    const marks = sc.attendance.filter((a) => atBranch(a));
    const excused = marks.filter((a) => a.status === "excused");
    const mark = excused[1] ?? marks.find((a) => a.status === "absent") ?? marks.find((a) => a !== excused[0]);
    if (!mark) throw new Error(`seed: no attendance mark at ${b.code} for a withheld make-up`);
    const place = atBranch(mark)!;
    await tx.insert(makeupCreditWithheld).values({
      tenantId: t.id,
      branchId: b.id,
      enrolmentId: place.enrolmentId,
      studentId: mark.studentId,
      missedClassSessionId: mark.classSessionId,
      reason: "disabled",
    });
  }
}

/**
 * The parent linked to Zalo (seedInbound) agreed to messages and data use for each child who has no consent yet
 * (#136: without both, no question is asked and no text is read by AI).
 */
function inboundConsents(t: SeedTenant): SeedTenant["records"]["consents"] {
  const r = t.records;
  const { link } = sentMessageSeed(t);
  const recordedByUserId = t.users.find((u) => u.role === "owner")!.id;
  return r.studentGuardians
    .filter((l) => l.guardianId === link.guardianId && !r.consents.some((c) => c.studentId === l.studentId))
    .flatMap((l) =>
      (["messages", "data_use"] as const).map((scope) => ({
        studentId: l.studentId,
        guardianId: link.guardianId,
        recordedByUserId,
        scope,
        decision: "granted" as const,
      })),
    );
}

async function seedInbound(tx: Tx, t: SeedTenant): Promise<void> {
  const tenantId = t.id;
  const { link } = sentMessageSeed(t);
  const [conv] = await tx
    .insert(absenceConversation)
    .values({ tenantId, guardianId: link.guardianId, channel: "zalo", extracted: { reason: "ốm" } })
    .returning({ id: absenceConversation.id });
  await tx.insert(inboundMessage).values([
    {
      tenantId,
      channel: "zalo",
      externalId: `fake-inbound-${t.subdomain}-1`,
      senderZaloUserId: `fake-zalo-user-${t.subdomain}-1`,
      matchedGuardianId: link.guardianId,
      body: "Cháu xin nghỉ buổi học tới vì bị ốm ạ (mẫu).",
      receivedAt: new Date("2026-11-30T12:00:00Z"),
      status: "processed",
      absenceConversationId: conv.id,
    },
    {
      tenantId,
      channel: "zalo",
      externalId: `fake-inbound-${t.subdomain}-2`,
      senderZaloUserId: `fake-zalo-user-${t.subdomain}-2`,
      body: "Cho hỏi lịch học tuần sau (mẫu).",
      receivedAt: new Date("2026-11-30T13:00:00Z"),
      status: "needs_review",
    },
  ]);
  // The first sender is a linked parent (0186); the second is unknown.
  await tx
    .insert(guardianChannelLink)
    .values({ tenantId, channel: "zalo", externalUserId: `fake-zalo-user-${t.subdomain}-1`, guardianId: link.guardianId, source: "simulator" });
  // A used invitation code (0187), so the table has data; the code itself was never kept.
  await tx.insert(guardianLinkCode).values({
    tenantId,
    channel: "zalo",
    guardianId: link.guardianId,
    source: "invitation",
    codeHash: createHash("sha256").update(`fake-link-code-${t.subdomain}`).digest("hex"),
    expiresAt: new Date("2026-12-07T12:00:00Z"),
    usedAt: new Date("2026-11-30T12:00:00Z"),
    usedBy: `fake-zalo-user-${t.subdomain}-1`,
    outcome: "linked",
    createdAt: new Date("2026-11-30T11:00:00Z"),
  });
}

/** Expired sign-in rows so every table has data; their secrets were never kept. */
async function seedSignIn(tx: Tx, t: SeedTenant): Promise<void> {
  const tenantId = t.id;
  const owner = t.users.find((u) => u.role === "owner")!.id;
  const pa = t.records.portalAccount;
  const past = new Date(Date.now() - 24 * 3600 * 1000);
  await tx.insert(authSession).values([
    { tokenHash: unusableHash(), tenantId, userId: owner, authMethod: "password", idleExpiresAt: past, expiresAt: past },
    { tokenHash: unusableHash(), tenantId, portalAccountId: pa.id, authMethod: "otp_sms", idleExpiresAt: past, expiresAt: past },
  ]);
  // Expired at seeding, not a day before: codes are deleted 24 hours after they expire
  // (ADR 0010), and the cleanup tests must leave a row in every table. A new code row starts
  // unused (one_time_code_guard, 0009), so the five spent guesses are an update.
  const [code] = await tx
    .insert(oneTimeCode)
    .values({ tenantId, phone: pa.phone, codeHash: unusableHash(), channel: "sms", expiresAt: new Date() })
    .returning({ id: oneTimeCode.id });
  await tx.update(oneTimeCode).set({ attempts: 5 }).where(eq(oneTimeCode.id, code.id));
  // The fake channel's log entry for that code (issue #42): masked phone, never the code.
  await tx.insert(messageSendLog).values({
    tenantId,
    channel: "fake",
    purpose: "portal_sign_in",
    recipientMasked: maskPhone(pa.phone)!,
    status: "sent",
    occurredAt: past,
  });
  // One failed attempt from a documentation IP (192.0.2.0/24) with a random email digest, so it
  // never counts towards a real rate limit.
  await tx.insert(loginAttempt).values({
    tenantId,
    emailHmac: unusableDigest(),
    ip: "192.0.2.10",
    success: false,
    reason: "wrong_password",
  });
  // One failed portal code check from the same documentation IP (its /32 bucket, 0010).
  await tx.insert(codeCheckFailure).values({ tenantId, ip: "192.0.2.10/32" });
  // One password reset request (#179, 0114) for an email no login has, from the same documentation
  // IP, through the only writer (its digest is random, so it never counts towards a real limit).
  await tx.execute(
    sql`select * from app_password_reset_request('nobody@seed.invalid', ${unusableDigest()}, '192.0.2.10/32', 1000, 1000, 60)`,
  );
}

/**
 * Rooms, holidays, teachers, classes, sessions, rosters and attendance, entered as the owner
 * (a planner; attendance rows are therefore recorded by the owner). Busy slots are written by
 * the class_session trigger.
 */
/**
 * Teacher pay and waiting lists (#116, 0087), as the owner (who holds every branch, so the
 * period can be approved). Statements and periods are inserted as drafts and open by the guards,
 * then approved the way the app approves them: statements first, then the period (open ->
 * in_review -> approved).
 */
async function seedPay(tx: Tx, t: SeedTenant): Promise<void> {
  const tenantId = t.id;
  const p = t.records.pay;
  await tx.insert(payRate).values(p.rates.map((r) => ({ ...r, tenantId })));
  await tx.insert(payrollPeriod).values(p.periods.map((x) => ({ id: x.id, tenantId, startsOn: x.startsOn, endsOn: x.endsOn })));
  await tx
    .insert(payStatement)
    .values(p.statements.map((x) => ({ id: x.id, tenantId, branchId: x.branchId, periodId: x.periodId, teacherId: x.teacherId })));
  await tx.insert(payStatementLine).values(p.lines.map((l) => ({ ...l, tenantId, kind: "adjustment" as const })));
  for (const s of p.statements.filter((x) => x.approve)) {
    await tx.execute(sql`update pay_statement set status = 'approved', version = version + 1 where id = ${s.id}`);
  }
  for (const x of p.periods.filter((y) => y.approve)) {
    await tx.execute(sql`update payroll_period set status = 'in_review', version = version + 1 where id = ${x.id}`);
    await tx.execute(sql`update payroll_period set status = 'approved', version = version + 1 where id = ${x.id}`);
  }
  await tx.insert(waitingListEntry).values(p.waitingList.map((w) => ({ ...w, tenantId })));
}

async function seedSchedule(tx: Tx, t: SeedTenant): Promise<void> {
  const tenantId = t.id;
  const sc = t.records.schedule;
  await tx.insert(room).values(sc.rooms.map((r) => ({ ...r, tenantId })));
  await tx.insert(holiday).values(sc.holidays.map((h) => ({ ...h, tenantId })));
  await tx.insert(teacher).values(
    sc.teachers.map((x) => ({
      id: x.id,
      tenantId,
      fullName: x.fullName,
      appUserId: x.appUserId,
      homeBranchId: x.homeBranchId,
      levels: x.levels,
      employmentType: x.employmentType,
    })),
  );
  await tx
    .insert(teacherBranch)
    .values(sc.teachers.flatMap((x) => x.branchIds.map((branchId) => ({ tenantId, teacherId: x.id, branchId }))));
  await tx.insert(schoolClass).values(
    sc.classes.map((c) => ({
      id: c.id,
      tenantId,
      branchId: c.branchId,
      courseId: c.courseId,
      code: c.code,
      name: c.name,
      teacherId: c.teacherId,
      roomId: c.roomId,
      startDate: c.startDate,
      plannedEndDate: c.plannedEndDate,
      maxStudents: c.maxStudents,
      minStudents: c.minStudents,
      status: "open" as const,
    })),
  );
  await tx.insert(classPattern).values(
    sc.classes.flatMap((c) =>
      c.patterns.map((p) => ({ tenantId, branchId: c.branchId, classId: c.id, ...p, timeZone: "Asia/Ho_Chi_Minh" })),
    ),
  );
  // Syllabi before sessions: sessions link to their lessons (#73).
  await tx.insert(syllabus).values(sc.syllabi.map((x) => ({ ...x, tenantId })));
  await tx.insert(syllabusLesson).values(sc.syllabusLessons.map((x) => ({ ...x, tenantId })));
  await tx.insert(classSession).values(
    sc.sessions.map((s) => ({
      ...s,
      tenantId,
      startsAt: new Date(s.startsAt),
      endsAt: new Date(s.endsAt),
      taughtAt: s.taughtAt === null ? null : new Date(s.taughtAt),
    })),
  );
  await tx.insert(classEnrolment).values(sc.classEnrolments.map((ce) => ({ ...ce, tenantId })));
  await tx.insert(attendance).values(sc.attendance.map((a) => ({ ...a, tenantId })));
  // Student care (#73), entered as the owner (saved_by / recorded_by stamped by the database).
  await tx.insert(lessonReport).values(sc.lessonReports.map((x) => ({ ...x, tenantId })));
  await tx.insert(exercise).values(sc.exercises.map((x) => ({ ...x, tenantId })));
  await tx.insert(absenceReport).values(sc.absenceReports.map((x) => ({ ...x, tenantId })));
}

/**
 * Availability, leave, substitutions and room bookings (#76, 0086), entered as the owner. Every
 * table gets rows in both branches (branch-isolation suite) without changing what the schedule
 * tests count: the leave parts stay pending and the bookings have no teacher, so no busy slot is
 * added; the branch-2 substitution is set and cleared again (two log rows, the session as before).
 */
async function seedStaffTime(tx: Tx, t: SeedTenant): Promise<void> {
  const tenantId = t.id;
  const sc = t.records.schedule;
  const [b1, b2] = t.branches.map((b) => b.id);
  const [t1, , t3] = sc.teachers;
  await tx.insert(teacherAvailability).values(
    sc.teachers.flatMap((x) =>
      x.branchIds.map((branchId) => ({
        tenantId,
        teacherId: x.id,
        branchId,
        weekday: 2,
        kind: "available" as const,
        startTime: "08:00",
        endTime: "12:00",
        validFrom: "2026-11-01",
        validTo: null,
      })),
    ),
  );
  await tx.insert(teacherAvailability).values({
    tenantId,
    teacherId: t1.id,
    branchId: b1,
    weekday: 7,
    kind: "day_off",
    startTime: null,
    endTime: null,
    validFrom: "2026-11-01",
    validTo: "2027-06-30",
  });
  // Sundays: no class meets then, so the bookings clash with nothing.
  const [r1, , r3] = sc.rooms;
  await tx.insert(roomBooking).values([
    { tenantId, branchId: b1, roomId: r1.id, startsAt: new Date("2026-11-29T02:00:00Z"), endsAt: new Date("2026-11-29T03:00:00Z"), purpose: "meeting" as const, peopleCount: 6, note: "Họp giáo viên (mẫu)" },
    { tenantId, branchId: b2, roomId: r3.id, startsAt: new Date("2026-11-29T02:00:00Z"), endsAt: new Date("2026-11-29T03:30:00Z"), purpose: "placement_test" as const, peopleCount: 2, note: null },
  ]);
  // Teacher 1 teaches at both branches in the week of 11 January 2027: one part per branch.
  // Submitted by teacher 1's own login (as in the app), so the branch 1 manager and, branch 2
  // having no manager, the owner get a leave.requested notification (0106, #104); then back to
  // the owner's context for the rest of the seed.
  const teacherLogin = t.users.find((u) => u.role === "teacher")!;
  const seedOwner = t.users.find((u) => u.role === "owner")!;
  await setRequestContext(tx, { tenantId, userId: teacherLogin.id, role: "teacher", branchIds: teacherLogin.branchIds });
  await tx.execute(sql`select * from app_leave_request_submit(${t1.id}::uuid, ${SEED_LEAVE_STARTS_ON}::date, ${SEED_LEAVE_ENDS_ON}::date, null::time, null::time, ${"Việc gia đình (mẫu)"})`);
  await setRequestContext(tx, { tenantId, userId: seedOwner.id, role: "owner", branchIds: t.branches.map((b) => b.id) });
  // Teacher 1 covers the last session of teacher 3's class at branch 2, then the cover is undone.
  const lastOfT3 = sc.sessions
    .filter((s) => s.branchId === b2 && s.teacherId === t3.id)
    .reduce((a, b) => (b.sequenceNo > a.sequenceNo ? b : a));
  await tx.update(classSession).set({ substituteTeacherId: t1.id }).where(eq(classSession.id, lastOfT3.id));
  await tx.update(classSession).set({ substituteTeacherId: null }).where(eq(classSession.id, lastOfT3.id));
}

/**
 * Schedule change log (#101, 0104), entered as the owner: one `added` row per branch describing
 * the last session of a class there as it is, so the log has rows in both branches (tenancy and
 * branch-isolation suites) without moving, cancelling or adding a session (the schedule tests'
 * counts stay). changed_by and changed_at are stamped by the database.
 */
async function seedScheduleChanges(tx: Tx, t: SeedTenant): Promise<void> {
  const sc = t.records.schedule;
  const rows = t.branches.map((b) => {
    const last = sc.sessions
      .filter((s) => s.branchId === b.id && s.status === "scheduled" && !s.substituteTeacherId)
      .reduce((a, x) => (x.startsAt > a.startsAt ? x : a));
    return {
      tenantId: t.id,
      branchId: b.id,
      classId: last.classId,
      classSessionId: last.id,
      kind: "added" as const,
      startsAt: new Date(last.startsAt),
      endsAt: new Date(last.endsAt),
      roomId: last.roomId,
      teacherId: last.teacherId,
    };
  });
  await tx.insert(scheduleChange).values(rows);
}

/** The seeded message that the system actor marks sent (seedMessageDelivery). */
function sentMessageSeed(t: SeedTenant) {
  const r = t.records;
  const sc = r.schedule;
  // A session of branch 1 and a guardian of a student on its class roster (0030 checks that a
  // staff request's related record belongs to the student).
  for (const session of sc.sessions.filter((x) => x.branchId === t.branches[0].id)) {
    const link = r.studentGuardians.find(
      (l) =>
        r.students.find((s) => s.id === l.studentId)?.branchId === session.branchId &&
        sc.classEnrolments.some((ce) => ce.classId === session.classId && ce.studentId === l.studentId),
    );
    if (link) return { session, link };
  }
  throw new Error("seed: no branch-1 session with a linked student on its roster");
}

/**
 * Message settings, a template override and queued messages (#74), entered as the owner: one
 * consent request per branch (both branches have rows, for the branch-isolation suite) and an
 * absent notice that seedMessageDelivery marks sent. Fake text, no real numbers.
 */
async function seedMessages(tx: Tx, t: SeedTenant): Promise<void> {
  const tenantId = t.id;
  const owner = t.users.find((u) => u.role === "owner")!.id;
  const r = t.records;
  await tx.insert(messageSetting).values({
    tenantId,
    messageType: "homework_reminder",
    sendingMode: "staff_approval",
    enabled: true,
    updatedBy: owner,
  });
  await tx.insert(messageTemplate).values({
    id: messageTemplateSeedId(t),
    tenantId,
    messageType: "absent_notice",
    channel: "sms",
    revision: 1,
    body: "Trung tâm mẫu thông báo: {ten_hoc_vien} vắng mặt buổi học ngày {ngay}.",
    parameters: ["ten_hoc_vien", "ngay"],
    createdBy: owner,
  });
  const perBranch = t.branches.map((b) => {
    const link = r.studentGuardians.find((l) => r.students.find((s) => s.id === l.studentId)?.branchId === b.id)!;
    return {
      tenantId,
      branchId: b.id,
      messageType: "consent_request" as const,
      recipientKind: "guardian" as const,
      studentId: link.studentId,
      guardianId: link.guardianId,
      relatedType: "student" as const,
      relatedId: link.studentId,
      requestedBy: owner,
    };
  });
  const { session, link } = sentMessageSeed(t);
  await tx.insert(message).values([
    ...perBranch,
    {
      id: sentMessageSeedId(t),
      tenantId,
      branchId: session.branchId,
      messageType: "absent_notice" as const,
      recipientKind: "guardian" as const,
      studentId: link.studentId,
      guardianId: link.guardianId,
      relatedType: "class_session" as const,
      relatedId: session.id,
      // No params: staff enqueue requests only (0030); the worker derives the values.
      requestedBy: owner,
    },
  ]);
}

/** Stable ids (unique per tenant) so seedMessageDelivery finds the rows it updates. */
export const messageTemplateSeedId = (t: SeedTenant) => `00000000-0000-4000-800a-${t.id.slice(-12)}`;
export const sentMessageSeedId = (t: SeedTenant) => `00000000-0000-4000-800b-${t.id.slice(-12)}`;

/** A delivered staff email (#178, 0112): queued, then marked sent through the fake channel. */
async function seedStaffMessage(tx: Tx, t: SeedTenant): Promise<void> {
  const teacherLogin = t.users.find((u) => u.role === "teacher")!;
  const [row] = await tx
    .insert(staffMessage)
    .values({ tenantId: t.id, messageType: "password_reset", userId: teacherLogin.id })
    .returning({ id: staffMessage.id });
  // Its link, minted as the worker mints it (#179, 0114): the hash of random bytes nobody knows.
  await tx.execute(sql`select app_password_reset_mint(${row.id}, ${unusableHash()})`);
  const now = new Date();
  await tx
    .update(staffMessage)
    .set({ status: "sending", attempts: 1, lastAttemptAt: now, channel: "fake" })
    .where(eq(staffMessage.id, row.id));
  await tx
    .update(staffMessage)
    .set({ status: "sent", sentAt: now, costVnd: 0, providerMessageId: `fake-email-${row.id}` })
    .where(eq(staffMessage.id, row.id));
  // An invited login that has not set its password (#77, 0118): no credential, the tenant's first
  // branch (an accountant works at a branch, as the invite form requires), and a delivered invitation whose link (minted as the worker mints it) is the hash of random bytes
  // nobody knows. It cannot sign in (account_not_active, #54).
  const [invited] = await tx
    .insert(appUser)
    .values({ tenantId: t.id, email: `nhan.vien.moi@${t.subdomain}.example`, fullName: `Nhân Viên Mới ${FAKE_MARK}`, role: "accountant", status: "invited" })
    .returning({ id: appUser.id });
  await tx.insert(userBranch).values({ tenantId: t.id, userId: invited.id, branchId: t.branches[0].id });
  const [invitation] = await tx
    .insert(staffMessage)
    .values({ tenantId: t.id, messageType: "staff_invitation", userId: invited.id })
    .returning({ id: staffMessage.id });
  await tx.execute(sql`select app_staff_invitation_mint(${invitation.id}, ${unusableHash()})`);
  await tx
    .update(staffMessage)
    .set({ status: "sending", attempts: 1, lastAttemptAt: now, channel: "fake" })
    .where(eq(staffMessage.id, invitation.id));
  await tx
    .update(staffMessage)
    .set({ status: "sent", sentAt: now, costVnd: 0, providerMessageId: `fake-email-${invitation.id}` })
    .where(eq(staffMessage.id, invitation.id));
}

/** A failed data export (#181, 0152), written as the app and the job write it, and its counted request (#575, 0170). */
async function seedDataExport(tx: Tx, t: SeedTenant, system: SystemContext): Promise<void> {
  const owner = t.users.find((u) => u.role === "owner")!;
  await setRequestContext(tx, { tenantId: t.id, userId: owner.id, role: "owner", branchIds: t.branches.map((b) => b.id) });
  await tx.execute(sql`select app_user_request_hit('data_export', 20, 900)`);
  const [row] = await tx.insert(dataExport).values({ tenantId: t.id, requestedBy: owner.id }).returning({ id: dataExport.id });
  await setRequestContext(tx, system);
  await tx.update(dataExport).set({ status: "running", startedAt: sql`now()` }).where(eq(dataExport.id, row.id));
  await tx
    .update(dataExport)
    .set({ status: "failed", errorCode: "internal_error", finishedAt: sql`now()` })
    .where(eq(dataExport.id, row.id));
}

/** A Zalo login the provider refused: not a real token, not decryptable, never used (0162). */
async function seedChannelCredential(tx: Tx, t: SeedTenant): Promise<void> {
  await tx.insert(messageChannelCredential).values({
    tenantId: t.id,
    channel: "zalo",
    accountId: `fake-oa-${t.subdomain}`,
    status: "auth_failed",
    refreshTokenEncrypted: `v1.fakekey0.${"A".repeat(16)}.${"A".repeat(22)}.fake`,
  });
}

/** As the worker would: render and mark the absent notice sent; create one portal link. */
async function seedMessageDelivery(tx: Tx, t: SeedTenant): Promise<void> {
  const tenantId = t.id;
  const { session } = sentMessageSeed(t);
  await tx
    .update(message)
    .set({
      status: "sent",
      channel: "fake",
      templateId: messageTemplateSeedId(t),
      templateRevision: 1,
      renderedText: `Trung tâm mẫu thông báo: Học viên Mẫu vắng mặt buổi học ngày ${session.startsAt.slice(0, 10)}.`,
      attempts: 1,
      lastAttemptAt: new Date(),
      providerMessageId: "fake-seed-1",
      costVnd: 0,
      sentAt: new Date(),
    })
    .where(eq(message.id, sentMessageSeedId(t)));
  // A link nobody can use: only the hash of random bytes is stored, and the bytes are dropped.
  await tx.insert(portalLinkToken).values({
    tenantId,
    portalAccountId: t.records.portalAccount.id,
    targetPath: "/portal",
    tokenHash: unusableHash(),
    messageId: sentMessageSeedId(t),
    sentToPhone: t.records.portalAccount.phone,
    expiresAt: new Date(Date.now() + 3600 * 1000),
  });
}

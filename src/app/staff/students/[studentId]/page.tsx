import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense, type ReactNode } from "react";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { ParentZalo } from "@/components/zalo-linking/parent-zalo";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { tenant, withTenant } from "@/db";
import type { StaffRole } from "@/db/schema";
import { requireStaff } from "@/lib/auth";
import { auditPageView, beginPageView } from "@/lib/audit";
import { getStudentZalo, type StudentZalo } from "@/features/zalo-linking/service";
import { zaloLinkingEnabled } from "@/features/zalo-linking/flag";
import { simulatorOpen } from "@/lib/messaging/inbound/simulator";
import { getZaloAccountId } from "@/lib/messaging/zalo-link/links";
import { studentFieldsEnabled } from "@/features/student-fields/flag";
import { studentFieldValues } from "@/features/student-fields/service";
import { displayFieldValue } from "@/features/student-fields/display";
import type { StudentFieldValue } from "@/features/student-fields/types";
import { formatDate, formatDateRange, formatDateTime, todayIn } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { can, checkPageAccess } from "@/lib/permissions";
import { formatVnPhone } from "@/lib/phone";
import { InstalmentTable, ScheduleMismatchWarning } from "@/components/payment-schedules/instalment-table";
import { listEnrolmentSchedules } from "@/features/payment-schedules/service";
import { toPaymentItems, type PaymentItem } from "@/features/payments/list";
import { canRecordPayment, readPaymentSettings, type PaymentSettings } from "@/features/payments/service";
import { listEnrolmentPayments, type PaymentSchedule } from "@/modules/records";
import { TuitionSummary } from "@/components/payments/tuition-summary";
import { getLeadAssignment, getLeadFormOptions, getLeadHistory, getLeadNote, leadAssignKind } from "@/features/leads/service";
import { salespeopleAt, type LeadAssignment, type LeadHistoryEvent } from "@/features/leads/types";
import { AssignLeadControl, type LeadAssignView } from "@/app/staff/leads/assign-lead-dialog";
import { LeadHistory } from "./lead-history";
import { LeadTrials } from "./lead-trials";
import { BookTrialDialog } from "@/app/staff/leads/book-trial-dialog";
import { leadClosed } from "@/features/trials/rules";
import { messagesConsentGranted } from "@/features/students/consent";
import { listLeadTrials } from "@/features/trials/service";
import { placementTestsEnabled } from "@/features/placement-tests/flag";
import { listLeadPlacementTests, listPlacementFormOptions } from "@/features/placement-tests/service";
import type { LeadPlacementTest, PlacementFormOptions } from "@/features/placement-tests/types";
import { BookPlacementDialog } from "./book-placement-dialog";
import { LeadPlacementTests } from "./lead-placement-tests";
import { LeadReferralCard } from "./lead-referral";
import { referralsEnabled } from "@/features/referrals/flag";
import { getLeadReferral } from "@/features/referrals/service";
import type { LeadReferral } from "@/features/referrals/types";
import type { LeadTrial } from "@/features/trials/types";
import { listMakeupCredits } from "@/features/makeup-credits/service";
import type { MakeupCreditsView } from "@/features/makeup-credits/types";
import { MakeupCreditsSection } from "./makeup-credits-section";
import { makeupSchedulingEnabled } from "@/features/makeup-credits/scheduling-flag";
import { MessagesSection } from "./messages-section";
import { AssessmentsSection } from "./assessments-section";
import { listStudentAssessments, type StudentAssessment } from "@/features/assessments/service";
import { listStudentMessages } from "@/features/message-log/service";
import type { StudentMessagesPage } from "@/features/message-log/types";
import { getStudentProfile, type StudentProfile } from "@/modules/records/students";
import { recordMergeEnabled } from "@/features/record-merge/flag";
import { listMergesInto } from "@/features/record-merge/service";
import type { MergeHistoryItem } from "@/features/record-merge/types";
import { STATUS_BADGE } from "../status-badge";
import { PaymentList } from "../payment-list";
import { RecordPaymentDialog } from "../record-payment-dialog";

// Student profile (issue #32). Office roles in their branches; HR and teachers see a refusal
// (403, audited). A student outside the user's branches or tenant is a 404 with no hint that
// it exists (RLS hides the row). Opening a profile writes student.viewed (AC8). Sections stack
// on phones and sit in two columns on desktop.
export default function StudentProfilePage({ params }: PageProps<"/staff/students/[studentId]">) {
  return (
    <Suspense>
      <StudentProfileContent params={params} />
    </Suspense>
  );
}

type T = Awaited<ReturnType<typeof getTranslations<"students">>>;

async function StudentProfileContent({ params }: Pick<PageProps<"/staff/students/[studentId]">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("students");
  if (!(await checkPageAccess(session, "read", "students"))) return <ForbiddenState />;
  const id = z.uuid().safeParse((await params).studentId);
  if (!id.success) notFound();
  const request = await beginPageView();
  // Zalo (#137): whether a code is of use (read in its own system transaction, before the page's).
  const canMakeCode = zaloLinkingEnabled() && (simulatorOpen() || (await getZaloAccountId(session.ctx.tenantId)) !== null);
  const profile = await withTenant(session.ctx, async (tx) => {
    const p = await getStudentProfile(tx, id.data.toLowerCase(), (branchId) => can(session, "read", "tuition", branchId));
    // Re-read row, then the branch check (0007 step 3); RLS already limits it to the branches.
    if (!p || !can(session, "read", "students", p.branchId)) return null;
    // A merged duplicate (#171) is archived: its address leads to the record it was merged into.
    if (p.status === "merged") {
      const [m] = (await tx.execute(sql`select merged_into_id::text as id from student where id = ${p.id}::uuid`)) as unknown as { id: string | null }[];
      return { mergedInto: m?.id ?? null };
    }
    await auditPageView(tx, request, {
      action: "student.viewed",
      entityType: "student",
      entityId: p.id,
      branchId: p.branchId,
      metadata: { tuitionShown: p.enrolments.some((e) => "agreedPriceVnd" in e) },
    });
    const [{ timeZone }] = await tx
      .select({ timeZone: tenant.timeZone })
      .from(tenant)
      .where(eq(tenant.id, session.ctx.tenantId));
    // Payment schedules (issue #83 AC5): only enrolments whose tuition the user may see.
    const schedules = await listEnrolmentSchedules(
      tx,
      session,
      p.enrolments.filter((e) => "agreedPriceVnd" in e),
    );
    // Recording payments (issue #84): the settings only matter when a section is shown.
    const payments = schedules.size > 0 ? await readPaymentSettings(tx, session.ctx.tenantId) : null;
    const lines = payments ? await listEnrolmentPayments(tx, [...schedules.keys()]) : new Map();
    const paymentItems = new Map<string, PaymentItem[]>();
    if (payments) for (const [id, l] of lines) paymentItems.set(id, toPaymentItems(l, session, payments, schedules.get(id)?.paidVnd ?? null));
    // Pipeline history of a lead (issue #108 AC4): empty for a student who was never a lead.
    const leadHistory = await getLeadHistory(tx, p.id);
    const leadNote = leadHistory.length > 0 ? await getLeadNote(tx, p.id) : null;
    // The lead's salesperson and who may change it (issue #109).
    const leadAssignment = leadHistory.length > 0 ? await getLeadAssignment(tx, p.id) : null;
    const kind = leadAssignKind(session);
    let assignView: LeadAssignView | null = null;
    if (leadAssignment && kind) {
      const options = await getLeadFormOptions(tx, session);
      assignView = { kind, mode: options.assignmentMode, userId: session.userId, people: salespeopleAt(options.salespeople, leadAssignment.branchId) };
    }
    // Trial lessons (issue #154): the lead's trials, and the booking button for a lead writer of its branch.
    const trials = leadAssignment ? await listLeadTrials(tx, session, p.id) : [];
    const leadStage = leadHistory.find((e) => e.kind !== "assignment")?.toStage ?? null;
    const trialBooking =
      leadAssignment && leadStage && !leadClosed(leadStage) && can(session, "write", "leads", leadAssignment.branchId)
        ? { branchId: leadAssignment.branchId, role: session.role, consentGranted: await messagesConsentGranted(tx, session, p.id) }
        : null;
    // Placement tests (issue #165, behind FEATURE_PLACEMENT_TESTS): the lead's tests, and the booking dialog's choices for a writer of its branch.
    const placement =
      leadAssignment && placementTestsEnabled() && can(session, "read", "placement_tests", leadAssignment.branchId)
        ? {
            tests: await listLeadPlacementTests(tx, session, p.id),
            booking:
              leadStage && !leadClosed(leadStage) && can(session, "write", "placement_tests", leadAssignment.branchId)
                ? await listPlacementFormOptions(tx, session, leadAssignment.branchId)
                : null,
          }
        : null;
    // Referred by (issue #149, behind FEATURE_REFERRALS): the lead's referral and whether the viewer may record one.
    let referral: LeadReferral | null = null;
    if (leadAssignment && referralsEnabled() && can(session, "read", "referrals", leadAssignment.branchId)) {
      const r = await getLeadReferral({ tx }, session, p.id);
      referral = r.ok ? r.data : null;
    }
    // Make-up credits (issue #125): the student-records readers; the exception reason and form only for managers.
    const makeup = can(session, "read", "makeup_credits", p.branchId) ? await listMakeupCredits(tx, session, p.id) : null;
    // Make-up scheduling (issue #126): the buttons only for a scheduler of the branch, flag on.
    const makeupScheduling =
      makeup && makeupSchedulingEnabled() && can(session, "write", "makeup_scheduling", p.branchId)
        ? { role: session.role, consentGranted: await messagesConsentGranted(tx, session, p.id) }
        : null;
    // Messages (issue #131): owner and branch managers only; for everyone else the section is absent.
    const messages = can(session, "read", "message_log", p.branchId) ? await listStudentMessages(session, p.id, null, undefined, { tx }) : null;
    // Test results (issue #173 AC3): the student-records roles of the branch (row security returns nothing to anyone else).
    const assessments = can(session, "read", "class_assessments", p.branchId) ? await listStudentAssessments(tx, session, p.id) : null;
    // Merging duplicates (issue #171, behind FEATURE_RECORD_MERGE): owner and branch managers of the branch; the merges into this record.
    const canMerge = recordMergeEnabled() && can(session, "write", "record_merge", p.branchId);
    const mergeHistory = canMerge ? await listMergesInto({ tx }, session, { kind: "student", id: p.id }) : null;
    // The center's own fields (#172), behind FEATURE_STUDENT_FIELDS: null = no section.
    const extraFields = studentFieldsEnabled() ? await studentFieldValues(tx, p.id) : null;
    // Zalo linking (#137, behind FEATURE_ZALO_LINKING): each parent's state; null for roles that see nothing.
    const zalo = await getStudentZalo(tx, session, p.id, p.branchId);
    return { zalo, extraFields, canMerge, mergeHistory: mergeHistory?.ok ? mergeHistory.data : [], p, timeZone, makeup, makeupScheduling, messages, assessments, schedules, payments, paymentItems, leadHistory, leadNote, leadAssignment, assignView, trials, trialBooking, placement, referral };
  });
  if (!profile) notFound();
  if ("mergedInto" in profile) {
    if (!profile.mergedInto) notFound();
    redirect(`/staff/students/${profile.mergedInto}`);
  }
  return (
    <Profile
      zalo={profile.zalo}
      canMakeCode={canMakeCode}
      extraFields={profile.extraFields}
      canMerge={profile.canMerge}
      mergeHistory={profile.mergeHistory}
      profile={profile.p}
      timeZone={profile.timeZone}
      makeup={profile.makeup}
      makeupScheduling={profile.makeupScheduling}
      assessments={profile.assessments}
      messages={profile.messages}
      schedules={profile.schedules}
      payments={profile.payments}
      paymentItems={profile.paymentItems}
      leadHistory={profile.leadHistory}
      leadNote={profile.leadNote}
      leadAssignment={profile.leadAssignment}
      assignView={profile.assignView}
      trials={profile.trials}
      trialBooking={profile.trialBooking}
      placement={profile.placement}
      referral={profile.referral}
      canRecord={(branchId) => profile.payments !== null && canRecordPayment(session, branchId, profile.payments)}
      showSchedules={can(session, "read", "tuition", profile.p.branchId)}
      canEdit={can(session, "write", "students", profile.p.branchId)}
      canEnrol={can(session, "write", "enrolments", profile.p.branchId)}
      t={t}
      ts={await getTranslations("paymentSchedule")}
      tp={await getTranslations("payments.list")}
      tl={await getTranslations("leads")}
      tt={await getTranslations("trials")}
      tpt={await getTranslations("placementTests")}
      tr={await getTranslations("referrals")}
      tm={await getTranslations("makeupCredits")}
      ta={await getTranslations("assessments")}
      tmg={await getTranslations("recordMerge")}
    />
  );
}

/** Pauses still ahead or running (issue #123, defaults row 138): the dates only; sales and every staff role see them, never the reason. */
function PausedNote({ pauses, today, t }: { pauses: { startsOn: string; endsOn: string }[]; today: string; t: T }) {
  const ahead = pauses.filter((p) => p.endsOn >= today);
  if (ahead.length === 0) return null;
  return (
    <span className="mt-1 flex flex-col items-start gap-1" data-testid="profile-paused">
      {ahead.map((p) => (
        <Badge key={`${p.startsOn}-${p.endsOn}`} variant="warning" className="tabular-nums">
          {t("profile.paused", { range: formatDateRange(p.startsOn, p.endsOn) })}
        </Badge>
      ))}
    </span>
  );
}

type TP = Awaited<ReturnType<typeof getTranslations<"payments.list">>>;
type TS = Awaited<ReturnType<typeof getTranslations<"paymentSchedule">>>;

function Profile({
  zalo,
  canMakeCode,
  extraFields,
  canMerge,
  mergeHistory,
  profile: p,
  timeZone,
  makeup,
  makeupScheduling,
  assessments,
  messages,
  schedules,
  payments,
  paymentItems,
  leadHistory,
  leadNote,
  leadAssignment,
  assignView,
  trials,
  trialBooking,
  placement,
  referral,
  canRecord,
  showSchedules,
  canEdit,
  canEnrol,
  t,
  ts,
  tp,
  tl,
  tt,
  tpt,
  tr,
  tm,
  ta,
  tmg,
}: {
  /** Each parent's Zalo state (issue #137); null when the flag is off or the viewer sees none. */
  zalo: StudentZalo | null;
  /** A link code is of use: the center has an Official Account, or this is a test deployment. */
  canMakeCode: boolean;
  /** The center's own fields with this student's values (issue #172); null while the flag is off. */
  extraFields: StudentFieldValue[] | null;
  /** "Gộp hồ sơ" and "Gộp phụ huynh" are shown (issue #171): flag on, owner or branch manager of the branch. */
  canMerge: boolean;
  /** The records merged into this one, newest first (issue #171). */
  mergeHistory: MergeHistoryItem[];
  profile: StudentProfile;
  timeZone: string;
  /** Make-up credits (issue #125); null for roles that read none. */
  makeup: MakeupCreditsView | null;
  /** The schedule buttons' inputs (issue #126); null unless the viewer may schedule make-ups here and the flag is on. */
  makeupScheduling: { role: StaffRole; consentGranted: boolean } | null;
  /** Test results (issue #173); null for roles that read none. */
  assessments: StudentAssessment[] | null;
  /** The student's latest messages (issue #131); null for roles that read no message log. */
  messages: StudentMessagesPage | null;
  schedules: Map<string, PaymentSchedule>;
  /** Payment recording settings (issue #84); null when no schedule section is shown. */
  payments: PaymentSettings | null;
  /** Payments per enrolment (issue #86), for the enrolments in `schedules`. */
  paymentItems: Map<string, PaymentItem[]>;
  /** The lead's pipeline history (issue #108 AC4), newest first. */
  leadHistory: LeadHistoryEvent[];
  /** The lead's current note; null for roles that read no leads. */
  leadNote: string | null;
  /** The lead's salesperson (issue #109); null without a lead. */
  leadAssignment: LeadAssignment | null;
  /** The salesperson control for this viewer; null = none. */
  assignView: LeadAssignView | null;
  /** The lead's trial lessons (issue #154); empty for roles that read no leads. */
  trials: LeadTrial[];
  /** The booking button's inputs; null unless the viewer may book a trial for this lead now. */
  trialBooking: { branchId: string; role: StaffRole; consentGranted: boolean } | null;
  /** The lead's placement tests (issue #165) and the booking dialog's choices; null when the flag is off or the viewer reads none. */
  placement: { tests: LeadPlacementTest[]; booking: PlacementFormOptions | null } | null;
  /** The lead's referrer card (issue #149); null when the flag is off, the viewer reads no referrals or the student is no lead. */
  referral: LeadReferral | null;
  /** Whether the user may record payments at an enrolment's branch (issue #84). */
  canRecord: (branchId: string) => boolean;
  /** Tuition readers only (issue #83 AC6): HR and teachers get no schedule section at all. */
  showSchedules: boolean;
  canEdit: boolean;
  canEnrol: boolean;
  t: T;
  ts: TS;
  tp: TP;
  tl: Awaited<ReturnType<typeof getTranslations<"leads">>>;
  tt: Awaited<ReturnType<typeof getTranslations<"trials">>>;
  tpt: Awaited<ReturnType<typeof getTranslations<"placementTests">>>;
  tr: Awaited<ReturnType<typeof getTranslations<"referrals">>>;
  tm: Awaited<ReturnType<typeof getTranslations<"makeupCredits">>>;
  ta: Awaited<ReturnType<typeof getTranslations<"assessments">>>;
  tmg: Awaited<ReturnType<typeof getTranslations<"recordMerge">>>;
}) {
  const showPrice = p.enrolments.some((e) => "agreedPriceVnd" in e);
  const today = todayIn(timeZone);
  const scheduled = p.enrolments.filter((e) => schedules.has(e.id));
  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/staff/students" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("profile.back")}
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold lg:text-2xl">{p.fullName}</h1>
          <Badge variant={STATUS_BADGE[p.status]}>{t(`status.${p.status}`)}</Badge>
          <span className="ml-auto flex flex-wrap gap-2">
            {canEnrol ? (
              <Button asChild>
                <Link href={`/staff/students/${p.id}/enrol`}>{t("profile.enrol")}</Link>
              </Button>
            ) : null}
            {canEdit ? (
              <Button asChild variant="outline">
                <Link href={`/staff/students/${p.id}/edit`}>{t("profile.edit")}</Link>
              </Button>
            ) : null}
            {canMerge ? (
              <Button asChild variant="outline">
                <Link href={`/staff/students/${p.id}/merge`} data-testid="merge-student-link">
                  {tmg("entryStudent")}
                </Link>
              </Button>
            ) : null}
          </span>
        </div>
        <p className="text-sm text-muted-foreground tabular-nums">
          {p.studentCode} · {p.branchName}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <Section title={t("profile.details")} testId="profile-details">
          <dl className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-[auto_1fr]">
            <Field label={t("profile.fields.dateOfBirth")} value={formatDate(p.dateOfBirth)} t={t} />
            <Field label={t("profile.fields.school")} value={p.school} t={t} />
            <Field label={t("profile.fields.grade")} value={p.grade} t={t} />
            <Field label={t("profile.fields.level")} value={p.level} t={t} />
            <Field label={t("profile.fields.learningGoal")} value={p.learningGoal} t={t} />
            <Field label={t("profile.fields.leadSource")} value={p.leadSource} t={t} />
            <Field label={t("profile.fields.phone")} value={p.phone ? formatVnPhone(p.phone) : null} t={t} />
            <Field label={t("profile.fields.messageRecipient")} value={t(`profile.messageRecipient.${p.messageRecipient}`)} t={t} />
            <Field label={t("profile.fields.branch")} value={p.branchName} t={t} />
          </dl>
        </Section>

        {extraFields !== null && extraFields.length > 0 && (
          <Section title={t("profile.extra")} testId="profile-extra-fields">
            <dl className="grid grid-cols-1 gap-x-4 gap-y-3 sm:grid-cols-[auto_1fr]">
              {extraFields.map((f) => (
                <Field key={f.fieldId} label={f.label} value={displayFieldValue(f) || null} t={t} />
              ))}
            </dl>
            {canEdit && (
              <Button asChild variant="outline" size="sm" className="mt-4">
                <Link href={`/staff/students/${p.id}/edit`}>{t("profile.extraEdit")}</Link>
              </Button>
            )}
          </Section>
        )}

        <Section title={t("profile.guardians")} testId="profile-guardians">
          {p.guardians.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("profile.noGuardians")}</p>
          ) : (
            <ul className="flex flex-col gap-3">
              {p.guardians.map((g) => (
                <li key={g.id} className="flex flex-col gap-0.5">
                  <span className="flex flex-wrap items-center gap-2">
                    <span className="font-medium">{g.fullName}</span>
                    <span className="text-sm text-muted-foreground">{t(`profile.relationship.${g.relationship}`)}</span>
                    {g.isPrimary ? <Badge variant="secondary">{t("profile.primary")}</Badge> : null}
                  </span>
                  <span className="text-sm tabular-nums">{formatVnPhone(g.phone)}</span>
                  {g.email ? <span className="text-sm break-all text-muted-foreground">{g.email}</span> : null}
                  {zalo?.byGuardian.has(g.id) ? (
                    <ParentZalo
                      variant="menu"
                      studentId={p.id}
                      guardianId={g.id}
                      guardianName={g.fullName}
                      state={zalo.byGuardian.get(g.id)!.state}
                      since={zalo.byGuardian.get(g.id)!.since ? formatDate(todayIn(timeZone, zalo.byGuardian.get(g.id)!.since!)) : null}
                      canWrite={zalo.canWrite}
                      canMakeCode={canMakeCode}
                    />
                  ) : null}
                  {canMerge ? (
                    <Link href={`/staff/students/${p.id}/merge?parent=${g.id}`} className="text-sm text-primary underline-offset-4 hover:underline" data-testid="merge-guardian-link">
                      {tmg("entryGuardian")}
                    </Link>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <h3 className="mt-4 text-sm font-semibold">{t("profile.siblings")}</h3>
          {p.siblings.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("profile.noSiblings")}</p>
          ) : (
            <ul className="flex flex-col gap-1">
              {p.siblings.map((s) => (
                <li key={s.id} className="text-sm">
                  <Link href={`/staff/students/${s.id}`} className="font-medium text-primary underline-offset-4 hover:underline">
                    {s.fullName}
                  </Link>{" "}
                  <span className="text-muted-foreground tabular-nums">
                    {s.studentCode} · {s.branchName}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {mergeHistory.length > 0 ? (
          <Section title={tmg("history.title")} testId="profile-merge-history">
            <ul className="flex flex-col gap-1 text-sm">
              {mergeHistory.map((m) => (
                <li key={m.mergeId} className="tabular-nums">
                  {tmg("history.row", { code: m.mergedCode ?? "", date: formatDateTime(new Date(m.mergedAt), timeZone) })}
                </li>
              ))}
            </ul>
          </Section>
        ) : null}

        <Section title={t("profile.consent")} testId="profile-consent">
          <ul className="flex flex-col gap-2">
            {p.consent.map((c) => (
              <li key={c.scope} className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-sm">{t(`profile.consentScope.${c.scope}`)}</span>
                {c.decidedBy ? (
                  <span className="w-full text-xs text-muted-foreground" data-testid="consent-decided-by">
                    {[t(`consent.decidedBy.${c.decidedBy}`), t(`consent.source.${c.source ?? "staff"}`), c.note].filter(Boolean).join(" · ")}
                  </span>
                ) : null}
                <span className="flex flex-wrap items-center gap-2">
                  <Badge variant={c.decision === "granted" ? "success" : c.decision === "withdrawn" ? "warning" : "outline"}>
                    {t(`profile.consentDecision.${c.decision ?? "none"}`)}
                  </Badge>
                  {c.occurredAt ? (
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {t("profile.consentAt", { date: formatDateTime(c.occurredAt, timeZone) })}
                    </span>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        </Section>

        <Section title={t("profile.enrolments")} testId="profile-enrolments" className="lg:col-span-2">
          {p.enrolments.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("profile.noEnrolments")}</p>
          ) : (
            <>
              <div className="hidden lg:block">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("profile.enrolmentColumns.course")}</TableHead>
                      <TableHead>{t("profile.enrolmentColumns.branch")}</TableHead>
                      <TableHead>{t("profile.enrolmentColumns.startDate")}</TableHead>
                      <TableHead>{t("profile.enrolmentColumns.sessions")}</TableHead>
                      <TableHead>{t("profile.enrolmentColumns.status")}</TableHead>
                      {showPrice ? <TableHead className="text-right">{t("profile.enrolmentColumns.agreedPrice")}</TableHead> : null}
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {p.enrolments.map((e) => (
                      <TableRow key={e.id}>
                        <TableCell className="font-medium">
                          <CourseName studentId={p.id} enrolmentId={e.id} name={e.courseName} linked={schedules.has(e.id)} />
                        </TableCell>
                        <TableCell>{e.branchName}</TableCell>
                        <TableCell className="tabular-nums">{formatDate(e.startDate)}</TableCell>
                        <TableCell className="tabular-nums">
                          {e.sessionsPurchased !== null ? t("profile.sessionsCount", { count: e.sessionsPurchased }) : ""}
                        </TableCell>
                        <TableCell>
                          {t(`profile.enrolmentStatus.${e.endedBy === "transfer" ? "transferred" : e.endedBy === "refund" ? "refunded" : e.status}`)}
                          <PausedNote pauses={e.pauses} today={today} t={t} />
                        </TableCell>
                        {showPrice ? (
                          <TableCell className="text-right tabular-nums">
                            {e.agreedPriceVnd != null ? formatVnd(e.agreedPriceVnd) : ""}
                          </TableCell>
                        ) : null}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
              <ul className="flex flex-col gap-3 lg:hidden">
                {p.enrolments.map((e) => (
                  <li key={e.id} className="flex flex-col gap-0.5 rounded-md border p-3">
                    <span className="font-medium">
                      <CourseName studentId={p.id} enrolmentId={e.id} name={e.courseName} linked={schedules.has(e.id)} />
                    </span>
                    <span className="text-sm text-muted-foreground tabular-nums">
                      {formatDate(e.startDate)} · {e.branchName}
                    </span>
                    <span className="text-sm">
                      {t(`profile.enrolmentStatus.${e.endedBy === "transfer" ? "transferred" : e.endedBy === "refund" ? "refunded" : e.status}`)}
                      {e.sessionsPurchased !== null ? ` · ${t("profile.sessionsCount", { count: e.sessionsPurchased })}` : ""}
                    </span>
                    <PausedNote pauses={e.pauses} today={today} t={t} />
                    {e.agreedPriceVnd != null ? <span className="text-sm tabular-nums">{formatVnd(e.agreedPriceVnd)}</span> : null}
                  </li>
                ))}
              </ul>
            </>
          )}
        </Section>

        {leadHistory.length > 0 ? (
          <Section title={tl("history.title")} testId="profile-lead-history" className="lg:col-span-2">
            {leadAssignment ? (
              <div className="mb-3 flex flex-wrap items-center gap-2" data-testid="profile-lead-assignee">
                <span className="text-sm">
                  {leadAssignment.assignedUser
                    ? tl(leadAssignment.assigneeInactive ? "history.assigneeLeft" : "history.assignee", { name: leadAssignment.assignedUser.fullName })
                    : tl("history.assigneeNone")}
                </span>
                {leadAssignment.assigneeInactive ? <Badge variant="warning">{tl("card.assigneeLeft")}</Badge> : null}
                {assignView ? (
                  <AssignLeadControl
                    view={assignView}
                    studentId={p.id}
                    studentName={p.fullName}
                    version={leadAssignment.version}
                    assignedUser={leadAssignment.assignedUser}
                    assigneeInactive={leadAssignment.assigneeInactive}
                  />
                ) : null}
              </div>
            ) : null}
            <LeadHistory events={leadHistory} note={leadNote} timeZone={timeZone} />
          </Section>
        ) : null}

        {leadHistory.length > 0 ? (
          <Section title={tt("section.title")} testId="profile-lead-trials" className="lg:col-span-2">
            <div className="flex flex-col gap-3">
              {trialBooking ? (
                <div>
                  <BookTrialDialog
                    studentId={p.id}
                    studentName={p.fullName}
                    branchId={trialBooking.branchId}
                    role={trialBooking.role}
                    consentGranted={trialBooking.consentGranted}
                    timeZone={timeZone}
                  />
                </div>
              ) : null}
              <LeadTrials trials={trials} timeZone={timeZone} />
            </div>
          </Section>
        ) : null}

        {placement && leadHistory.length > 0 ? (
          <Section title={tpt("section.title")} testId="profile-lead-placement-tests" className="lg:col-span-2">
            <div className="flex flex-col gap-3">
              {placement.booking ? (
                <div>
                  <BookPlacementDialog studentId={p.id} studentName={p.fullName} options={placement.booking} today={today} timeZone={timeZone} />
                </div>
              ) : null}
              <LeadPlacementTests tests={placement.tests} studentName={p.fullName} today={today} timeZone={timeZone} />
            </div>
          </Section>
        ) : null}

        {referral && leadHistory.length > 0 ? (
          <Section title={tr("card.title")} testId="profile-lead-referral" className="lg:col-span-2">
            <LeadReferralCard studentId={p.id} view={referral} />
          </Section>
        ) : null}

        {/* Payment schedules (issue #83 AC5); attendance (slice B) and messages come later. */}
        {showSchedules ? (
        <Section title={ts("title")} testId="profile-payments" className="lg:col-span-2">
          {scheduled.length === 0 ? (
            <p className="text-sm text-muted-foreground">{ts("profileEmpty")}</p>
          ) : (
            <ul className="flex flex-col gap-6">
              {scheduled.map((e) => {
                const s = schedules.get(e.id)!;
                return (
                  <li key={e.id} className="flex flex-col gap-3" data-testid="profile-schedule">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-semibold">
                        {e.courseName} <span className="font-normal text-muted-foreground tabular-nums">· {formatDate(e.startDate)} · {formatVnd(s.agreedPriceVnd)}</span>
                      </h3>
                      <span className="flex flex-wrap gap-2">
                        {payments && canRecord(s.branchId) ? (
                          <RecordPaymentDialog
                            enrolmentId={e.id}
                            courseName={e.courseName}
                            enrolmentStatus={e.status}
                            today={payments.today}
                            backdateNoteDays={payments.backdateNoteDays}
                            size="sm"
                          />
                        ) : null}
                        <Button asChild variant="outline" size="sm" className="h-touch md:h-9">
                          <Link href={`/staff/students/${p.id}/enrolments/${e.id}`} data-testid="profile-schedule-link">
                            {ts("open")}
                          </Link>
                        </Button>
                      </span>
                    </div>
                    <TuitionSummary agreedPriceVnd={s.agreedPriceVnd} paidVnd={s.paidVnd} balanceVnd={s.balanceVnd} status={s.tuitionStatus} showAgreed={false} />
                    {s.match === "mismatch" ? <ScheduleMismatchWarning agreedPriceVnd={s.agreedPriceVnd} scheduledVnd={s.scheduledVnd} /> : null}
                    {s.match === "no_price" ? (
                      <p className="text-sm text-muted-foreground">{ts("noPrice")}</p>
                    ) : s.instalments.length === 0 ? (
                      <p className="text-sm text-muted-foreground">{ts("none")}</p>
                    ) : (
                      <InstalmentTable instalments={s.instalments} />
                    )}
                    {payments ? (
                      <div className="flex flex-col gap-2" data-testid="profile-payment-list">
                        <h4 className="text-sm font-semibold">{tp("title")}</h4>
                        <PaymentList items={paymentItems.get(e.id) ?? []} today={payments.today} backdateNoteDays={payments.backdateNoteDays} testId={`payment-list-${e.id}`} />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </Section>
        ) : null}
        <Section title={t("profile.attendance")} testId="profile-attendance">
          {canEdit ? (
            <Button asChild variant="outline" size="sm">
              <Link href={`/staff/students/${p.id}/absences`} data-testid="profile-absences-link">
                {t("absences.record")}
              </Link>
            </Button>
          ) : (
            <p className="text-sm text-muted-foreground">{t("profile.comingSoon")}</p>
          )}
        </Section>
        {makeup ? (
          <Section title={tm("title")} testId="profile-makeup-credits" className="lg:col-span-2">
            <MakeupCreditsSection view={makeup} timeZone={timeZone} scheduling={makeupScheduling ? { ...makeupScheduling, studentName: p.fullName } : null} />
          </Section>
        ) : null}
        {assessments ? (
          <Section title={ta("profile.title")} testId="profile-assessments-section" className="lg:col-span-2">
            <AssessmentsSection rows={assessments} />
          </Section>
        ) : null}
        {messages ? (
          <Section title={t("profile.messages")} testId="profile-messages" className="lg:col-span-2">
            <MessagesSection studentId={p.id} page={messages} timeZone={timeZone} />
          </Section>
        ) : null}
      </div>
    </div>
  );
}

/** An enrolment's course; a link to its payment schedule for users who may see tuition (issue #83). */
function CourseName({ studentId, enrolmentId, name, linked }: { studentId: string; enrolmentId: string; name: string; linked: boolean }) {
  if (!linked) return <>{name}</>;
  return (
    <Link href={`/staff/students/${studentId}/enrolments/${enrolmentId}`} className="text-primary-text underline-offset-4 hover:underline">
      {name}
    </Link>
  );
}

function Section({ title, testId, className, children }: { title: string; testId: string; className?: string; children: ReactNode }) {
  return (
    <Card className={className} data-testid={testId}>
      <CardHeader>
        <CardTitle>
          <h2 className="text-base font-semibold">{title}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function Field({ label, value, t }: { label: string; value: string | null; t: T }) {
  return (
    <>
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm">{value ? value : <span className="text-muted-foreground">{t("notSet")}</span>}</dd>
    </>
  );
}

import { ArrowLeftIcon, PrinterIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { InstalmentTable, ScheduleMismatchWarning } from "@/components/payment-schedules/instalment-table";
import { TuitionSummary } from "@/components/payments/tuition-summary";
import { ZaloCard, type ZaloCardParent } from "@/components/zalo-linking/zalo-card";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { withTenant } from "@/db";
import { initialDrafts } from "@/features/payment-schedules/form";
import { getEnrolmentSchedule } from "@/features/payment-schedules/service";
import { toPaymentItems } from "@/features/payments/list";
import { canRecordPayment, readPaymentSettings } from "@/features/payments/service";
import { manualDiscountsEnabled } from "@/features/manual-discounts/flag";
import { getEnrolmentDiscountScreen, getPendingDiscounts } from "@/features/manual-discounts/service";
import { getPauseScreen, getPlannedEnd } from "@/features/pauses/service";
import { describeDiscountLines } from "@/features/pricing/discount-lines";
import { getRefundScreen } from "@/features/refunds/service";
import { getTransferScreen } from "@/features/transfers/service";
import { vouchersEnabled } from "@/features/vouchers/flag";
import { listEnrolmentGifts } from "@/features/vouchers/gifts";
import { listEnrolmentPayments } from "@/modules/records";
import { zaloLinkingEnabled } from "@/features/zalo-linking/flag";
import { getStudentZalo } from "@/features/zalo-linking/service";
import { simulatorOpen } from "@/lib/messaging/inbound/simulator";
import { getZaloAccountId } from "@/lib/messaging/zalo-link/links";
import { getStudentProfile } from "@/modules/records/students";
import { auditPageView, beginPageView } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { formatDate, todayIn } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { checkPageAccess } from "@/lib/permissions";
import { can } from "@/lib/permissions/map";
import { tenantToday } from "@/lib/tenancy/today";
import { PaymentList } from "../../../payment-list";
import { RecordPaymentDialog } from "../../../record-payment-dialog";
import { GiftCard } from "./gift-card";
import { DiscountCard } from "./discount-card";
import { PauseCard } from "./pause-card";
import { RefundCard } from "./refund-card";
import { TransferCard } from "./transfer-card";
import { ScheduleEditor } from "./schedule-editor";

// An enrolment with its payment schedule (issue #83), desktop-first, one column on phones.
// Owner, branch managers, accountants and sales of the enrolment's branch (tuition); HR and
// teachers see a refusal (403, audited) before anything is looked up (AC6). An enrolment of
// another branch or center, or of another student, is a 404. Opening it is a read of tuition
// figures of a student: `student.viewed` with tuitionShown (ADR 0007 step 5).
// Issue #84: the tuition card shows paid, balance (a credit when negative) and the tuition
// status, and opens the record payment dialog for users who may record payments here
// (payments.record_roles); the instalments show what the payments cover, oldest first.
export default function EnrolmentSchedulePage({ params }: PageProps<"/staff/students/[studentId]/enrolments/[enrolmentId]">) {
  return (
    <Suspense>
      <EnrolmentSchedule params={params} />
    </Suspense>
  );
}

async function EnrolmentSchedule({ params }: Pick<PageProps<"/staff/students/[studentId]/enrolments/[enrolmentId]">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("paymentSchedule");
  const tp = await getTranslations("payments");
  const tm = await getTranslations("manualDiscounts");
  if (!(await checkPageAccess(session, "read", "tuition"))) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const p = await params;
  const studentId = z.uuid().safeParse(p.studentId);
  const enrolmentId = z.uuid().safeParse(p.enrolmentId);
  if (!studentId.success || !enrolmentId.success) notFound();
  const request = await beginPageView();
  // Zalo (#137): the center's account, read in its own system transaction before the page's.
  const zaloAccount = zaloLinkingEnabled() ? await getZaloAccountId(session.ctx.tenantId) : null;
  const view = await withTenant(session.ctx, async (tx) => {
    const v = await getEnrolmentSchedule(tx, session, studentId.data.toLowerCase(), enrolmentId.data.toLowerCase());
    if (!v) return null;
    const payments = await readPaymentSettings(tx, session.ctx.tenantId);
    await auditPageView(tx, request, {
      action: "student.viewed",
      entityType: "student",
      entityId: v.enrolment.studentId,
      branchId: v.enrolment.branchId,
      metadata: { tuitionShown: true },
    });
    const lines = (await listEnrolmentPayments(tx, [v.enrolment.id])).get(v.enrolment.id) ?? [];
    const refund = await getRefundScreen(tx, session, v.enrolment);
    const transfer = await getTransferScreen({ tx, request }, session, v.enrolment);
    // Issue #123: the planned end of a month course (every role: dates only), and the pause card for the roles that read pauses.
    const end = await getPlannedEnd(tx, v.enrolment.id);
    const pause = end ? await getPauseScreen({ tx, request }, session, v.enrolment, end) : null;
    // Issue #112: the discounts and why they applied (staff who read tuition only; never in the portal).
    const discounts = await describeDiscountLines(tx, [v.enrolment.id]);
    const { today } = await tenantToday({ tx }, session.ctx.tenantId);
    // Issue #148 AC3: the gifts recorded with the enrolment (behind FEATURE_VOUCHERS), read under row security.
    const gifts = vouchersEnabled() ? ((await listEnrolmentGifts(tx, session, [v.enrolment.id])).get(v.enrolment.id) ?? []) : null;
    // Issue #147 (behind FEATURE_MANUAL_DISCOUNTS): "price pending" for every tuition reader of the branch (no amount, no
    // reason), and the discount card (requests and the propose button) for those who read requests.
    const manual = manualDiscountsEnabled();
    const pricePending = manual ? (await getPendingDiscounts(tx, [v.enrolment.id])).has(v.enrolment.id) : false;
    const discountScreen = manual && can(session, "read", "discount_requests", v.enrolment.branchId, { subjectUserId: undefined }) ? await getEnrolmentDiscountScreen(tx, session, v.enrolment) : null;
    // Zalo linking (#137, behind FEATURE_ZALO_LINKING): the card of the child's parents, for the roles that see the state.
    let zalo: { canWrite: boolean; parents: ZaloCardParent[] } | null = null;
    const child = zaloLinkingEnabled() ? await getStudentProfile(tx, v.enrolment.studentId, () => false) : null;
    const states = child ? await getStudentZalo(tx, session, child.id, child.branchId) : null;
    if (child && states) {
      const { timeZone } = payments;
      zalo = {
        canWrite: states.canWrite,
        parents: child.guardians.flatMap((g) => {
          const s = states.byGuardian.get(g.id);
          return s ? [{ guardianId: g.id, guardianName: g.fullName, state: s.state, since: s.since ? formatDate(todayIn(timeZone, s.since)) : null }] : [];
        }),
      };
    }
    return {
      ...v,
      zalo,
      discounts,
      pricePending,
      discountScreen,
      gifts,
      today,
      end,
      pause,
      payments,
      refund,
      transfer,
      // The money rule's paid amount (payments less approved refunds): voiding a payment after a refund can take it below zero.
      paymentItems: toPaymentItems(lines, session, payments, refund?.breakdown.paidVnd ?? null),
      canRecord: canRecordPayment(session, v.enrolment.branchId, payments),
    };
  });
  if (!view) notFound();
  const { enrolment: e, schedule: s } = view;
  const agreed = s.agreedPriceVnd;
  const editable = view.canEdit && agreed !== null && agreed > 0;

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link
          href={`/staff/students/${e.studentId}`}
          className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0"
        >
          <ArrowLeftIcon aria-hidden className="size-4" />
          {e.studentName}
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
          {s.match === "mismatch" ? <Badge variant="warning">{t("mismatchBadge")}</Badge> : null}
        </div>
        <p className="text-sm break-words text-muted-foreground tabular-nums">{t("subtitle", { name: e.studentName, code: e.studentCode, branch: e.branchName })}</p>
        {/* The page is already limited to tuition readers (checkPageAccess above). prefetch={false}: opening the form is a print in the audit log. */}
        <div>
          <Button asChild variant="outline" className="h-touch md:h-10" data-testid="registration-form-link">
            <Link href={`/staff/students/${e.studentId}/enrolments/${e.id}/registration-form`} prefetch={false}>
              <PrinterIcon aria-hidden className="size-4" />
              {t("registrationForm")}
            </Link>
          </Button>
        </div>
      </div>

      <Card data-testid="enrolment-details">
        <CardHeader>
          <CardTitle>
            <h2 className="text-base font-semibold">{t("enrolment")}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[auto_1fr]">
            <dt className="text-muted-foreground">{t("fields.course")}</dt>
            <dd className="font-medium">{e.courseName}</dd>
            <dt className="text-muted-foreground">{t("fields.branch")}</dt>
            <dd>{e.branchName}</dd>
            <dt className="text-muted-foreground">{t("fields.startDate")}</dt>
            <dd className="tabular-nums">{formatDate(e.startDate)}</dd>
            <dt className="text-muted-foreground">{t("fields.status")}</dt>
            <dd data-testid="enrolment-status">{t(`enrolmentStatus.${view.transfer?.endedByTransfer ? "transferred" : view.refund?.endedByRefund ? "refunded" : e.status}`)}</dd>
            {view.end?.billingUnit === "months" && view.end.plannedEnd ? (
              <>
                <dt className="text-muted-foreground">{t("fields.plannedEnd")}</dt>
                <dd className="tabular-nums" data-testid="planned-end">
                  {formatDate(view.end.plannedEnd)}
                  {view.end.pausedDays > 0 ? <span className="text-muted-foreground"> {t("plannedEndPaused", { count: view.end.pausedDays })}</span> : null}
                </dd>
              </>
            ) : null}
            {e.sessionsPurchased !== null ? (
              <>
                <dt className="text-muted-foreground">{t("fields.sessions")}</dt>
                <dd className="tabular-nums">{t("sessionsCount", { count: e.sessionsPurchased })}</dd>
              </>
            ) : null}
            <dt className="text-muted-foreground">{t("fields.agreedPrice")}</dt>
            <dd className="flex flex-wrap items-center gap-2 font-medium tabular-nums" data-testid="agreed-price">
              <span>{formatVnd(agreed)}</span>
              {view.pricePending ? (
                <Badge variant="warning" data-testid="price-pending">
                  {tm("pricePending")}
                </Badge>
              ) : null}
            </dd>
            {view.discounts.length > 0 ? (
              <>
                <dt className="text-muted-foreground">{t("fields.discounts")}</dt>
                <dd className="flex flex-col gap-2" data-testid="enrolment-discounts">
                  {view.discounts.map((d) => (
                    <div key={d.id} data-testid="enrolment-discount">
                      <span className="flex flex-wrap justify-between gap-x-3">
                        <span className="break-words">{d.discountRequestId ? tm("lineLabel") : d.voucherId ? t("discountVoucher", { code: d.voucherCode ?? "" }) : d.promotionName}</span>
                        <span className="tabular-nums">−{formatVnd(d.amountVnd)}</span>
                      </span>
                      {d.discountRequestId && d.discountRequestReason ? (
                        <span className="block break-words text-xs text-muted-foreground" data-testid="enrolment-discount-reason">
                          {tm("card.reasonLine", { reason: d.discountRequestReason })}
                        </span>
                      ) : null}
                      {d.kind === "sibling" ? (
                        <span className="block text-xs text-muted-foreground" data-testid="enrolment-discount-reason">
                          {d.conditionStudentName ? t("discountReason.sibling", { name: d.conditionStudentName }) : t("discountReason.siblingOtherBranch")}
                        </span>
                      ) : null}
                      {d.kind === "early_renewal" && d.payBy ? (
                        <span className="block text-xs text-muted-foreground" data-testid="enrolment-discount-reason">
                          {t("discountReason.earlyRenewal", { payBy: formatDate(d.payBy) })}
                        </span>
                      ) : null}
                      {d.payBy && d.payBy < view.today && d.paidInFull === false ? (
                        <span className="mt-1 block rounded-md border border-warning/40 bg-warning/10 px-2 py-1 text-xs" role="status" data-testid="enrolment-discount-late">
                          {t("discountReason.late", { payBy: formatDate(d.payBy) })}
                        </span>
                      ) : null}
                    </div>
                  ))}
                </dd>
              </>
            ) : null}
            {s.instalmentCount > 0 ? (
              <>
                <dt className="text-muted-foreground">{t("fields.scheduled")}</dt>
                <dd className="tabular-nums">{formatVnd(s.scheduledVnd)}</dd>
              </>
            ) : null}
          </dl>
        </CardContent>
      </Card>

      {view.zalo ? (
        <ZaloCard
          studentId={e.studentId}
          parents={view.zalo.parents}
          canWrite={view.zalo.canWrite}
          connected={zaloAccount !== null}
          testMode={simulatorOpen()}
        />
      ) : null}

      {view.discountScreen ? (
        <DiscountCard
          enrolmentId={e.id}
          courseName={e.courseName}
          agreedPriceVnd={agreed}
          requests={view.discountScreen.requests}
          canPropose={view.discountScreen.canPropose}
          canOpenApprovals={view.discountScreen.canOpenApprovals}
          timeZone={view.payments.timeZone}
        />
      ) : null}

      <Card data-testid="enrolment-tuition">
        <CardHeader>
          <CardTitle>
            <h2 className="text-base font-semibold">{tp("title")}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <TuitionSummary agreedPriceVnd={agreed} paidVnd={s.paidVnd} balanceVnd={s.balanceVnd} status={s.tuitionStatus} showAgreed={false} />
          {view.canRecord ? (
            <div>
              <RecordPaymentDialog
                enrolmentId={e.id}
                courseName={e.courseName}
                enrolmentStatus={e.status}
                today={view.payments.today}
                backdateNoteDays={view.payments.backdateNoteDays}
              />
            </div>
          ) : null}
        </CardContent>
      </Card>

      <Card data-testid="enrolment-payments">
        <CardHeader>
          <CardTitle>
            <h2 className="text-base font-semibold">{tp("list.title")}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <PaymentList items={view.paymentItems} today={view.payments.today} backdateNoteDays={view.payments.backdateNoteDays} />
        </CardContent>
      </Card>

      {view.gifts ? <GiftCard enrolmentId={e.id} gifts={view.gifts} canRecord={can(session, "write", "enrolments", e.branchId)} /> : null}

      {view.refund ? <RefundCard screen={view.refund} courseName={e.courseName} enrolmentId={e.id} enrolmentActive={e.status === "active"} /> : null}

      {view.pause ? <PauseCard screen={view.pause} courseName={e.courseName} enrolmentId={e.id} /> : null}

      {view.transfer ? <TransferCard screen={view.transfer} studentId={e.studentId} courseName={e.courseName} enrolmentId={e.id} /> : null}

      <Card data-testid="payment-schedule">
        <CardHeader>
          <CardTitle>
            <h2 className="text-base font-semibold">{t("title")}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          {view.pricePending ? (
            <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm" role="status" data-testid="schedule-price-pending">
              {tm("scheduleFlag")}
            </p>
          ) : null}
          {s.match === "mismatch" ? <ScheduleMismatchWarning agreedPriceVnd={agreed} scheduledVnd={s.scheduledVnd} /> : null}
          {s.match === "no_price" ? (
            <p className="text-sm text-muted-foreground">{t("noPrice")}</p>
          ) : s.instalments.length > 0 ? (
            <InstalmentTable instalments={s.instalments} testId="schedule-instalments" />
          ) : (
            <p className="text-sm text-muted-foreground" data-testid="schedule-none">
              {editable ? t("proposal") : t("none")}
            </p>
          )}
          {editable ? (
            <ScheduleEditor
              key={s.stamp}
              enrolmentId={e.id}
              stamp={s.stamp}
              agreedPriceVnd={agreed}
              paidVnd={s.paidVnd}
              maxInstalments={view.maxInstalments}
              initial={initialDrafts(s.instalments, { startDate: e.startDate, agreedPriceVnd: agreed })}
            />
          ) : s.match !== "no_price" ? (
            <p className="text-xs text-muted-foreground">{t("readOnly")}</p>
          ) : null}
        </CardContent>
      </Card>
    </div>
  );
}

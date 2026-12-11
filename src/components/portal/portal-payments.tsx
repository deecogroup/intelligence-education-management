import { AlarmClockIcon, ReceiptTextIcon, UserRoundXIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { ChildSwitcher } from "@/components/shells/child-switcher";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import type { PortalEnrolmentTuition, PortalMoneyEntry, PortalPaymentsPage } from "@/features/portal-payments/service";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { cn } from "@/lib/utils";

// Portal "Học phí" (issue #132), phone-first, one column, read-only: per enrolment the agreed
// price, what was paid, what is still due (or the credit), the status with the overdue amount and
// days, the next due date and the instalments; then the payments with a receipt download for each
// receipt of ours (an imported payment shows the number written in its file, no link). No staff
// names or notes (defaults row 121). A parent with several children picks one with the switcher.
// Money is whole VND from formatVnd (glossary: 1.500.000 ₫); dates are the center's days.

type Ready = Extract<PortalPaymentsPage, { status: "ok" }>;

export function PortalPaymentsView({ data }: { data: Ready }) {
  const t = useTranslations("portalPayments");
  const name = data.child?.fullName ?? "";
  const { enrolments, entries } = data.data;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3">
        <h1 className="text-xl font-semibold break-words" data-testid="portal-payments-title">
          {data.kind === "student" ? t("titleSelf") : data.showSwitcher ? t("titleMany") : t("titleChild", { name })}
        </h1>
        {data.showSwitcher && data.child && (
          <ChildSwitcher
            items={data.children.map((c) => ({ id: c.studentId, name: c.fullName }))}
            value={data.child.studentId}
            label={t("switcherLabel")}
          />
        )}
      </div>
      {!data.child ? (
        <NoChildren />
      ) : enrolments.length === 0 ? (
        <EmptyState
          icon={<ReceiptTextIcon aria-hidden />}
          title={t("empty.title")}
          description={data.kind === "student" ? t("empty.self") : t("empty.child")}
        />
      ) : (
        <>
          <ul className="flex flex-col gap-3">
            {enrolments.map((e) => (
              <li key={e.enrolmentId}>
                <EnrolmentCard e={e} />
              </li>
            ))}
          </ul>
          <History entries={entries} enrolments={enrolments} />
        </>
      )}
    </div>
  );
}

function NoChildren() {
  const t = useTranslations("portalHome.noChildren");
  return <EmptyState icon={<UserRoundXIcon aria-hidden />} title={t("title")} description={t("body")} />;
}

function Figure({ label, value, testId, tone }: { label: string; value: string; testId: string; tone?: "bad" }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className={cn("text-base font-semibold tabular-nums break-words", tone === "bad" && "text-destructive")} data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

function EnrolmentCard({ e }: { e: PortalEnrolmentTuition }) {
  const t = useTranslations("portalPayments");
  const status = e.overdue ? "overdue" : e.status;
  const variant = status === "paid" ? "success" : status === "overdue" ? "destructive" : status === "partly_paid" ? "warning" : "secondary";
  const credit = e.balanceVnd !== null && e.balanceVnd < 0;
  return (
    <article
      className="flex flex-col gap-3 rounded-lg border bg-card p-3 text-card-foreground"
      data-testid="portal-tuition"
      data-status={status}
      data-enrolment-id={e.enrolmentId}
    >
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h2 className="min-w-0 text-base font-semibold break-words">{e.courseName}</h2>
          <Badge variant={variant} data-testid="portal-tuition-status">
            {t(`status.${status}`)}
          </Badge>
        </div>
        <p className="text-sm text-muted-foreground break-words">{t("enrolmentMeta", { branch: e.branchName, date: formatDate(e.startDate) })}</p>
      </header>
      {e.status === "no_price" ? (
        <p className="text-sm text-muted-foreground">{t("noPrice")}</p>
      ) : (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-2">
          <Figure label={t("agreedPrice")} value={formatVnd(e.agreedPriceVnd)} testId="portal-tuition-agreed" />
          <Figure label={t("paid")} value={formatVnd(e.paidVnd)} testId="portal-tuition-paid" />
          <Figure
            label={credit ? t("credit") : t("balance")}
            value={formatVnd(e.balanceVnd === null ? null : Math.abs(e.balanceVnd))}
            testId="portal-tuition-balance"
          />
          {e.releasedVnd > 0 && <Figure label={t("released")} value={formatVnd(e.releasedVnd)} testId="portal-tuition-released" />}
          {e.nextDue && (
            <div className="col-span-2 flex flex-col gap-0.5">
              <dt className="text-sm text-muted-foreground">{t("nextDue")}</dt>
              <dd className="text-base font-semibold tabular-nums break-words" data-testid="portal-tuition-next-due">
                {t("nextDueValue", { amount: formatVnd(e.nextDue.amountVnd), date: formatDate(e.nextDue.date) })}
              </dd>
            </div>
          )}
        </dl>
      )}
      {e.overdue && (
        <p
          className="flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/5 p-2 text-sm font-medium text-destructive"
          data-testid="portal-tuition-overdue"
        >
          <AlarmClockIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="break-words">
            {t("overdue", { amount: formatVnd(e.overdue.amountVnd), date: formatDate(e.overdue.since), days: e.overdue.days })}
          </span>
        </p>
      )}
      {e.instalments.length > 0 && (
        <section className="flex flex-col gap-1.5" aria-label={t("instalments.title")}>
          <h3 className="text-sm font-semibold">{t("instalments.title")}</h3>
          <ol className="flex flex-col divide-y rounded-md border">
            {e.instalments.map((i) => (
              <li key={i.sequence} className="flex flex-col gap-1 p-2 text-sm" data-testid="portal-instalment" data-status={i.status}>
                <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  <span className="font-medium">{t("instalments.row", { sequence: i.sequence })}</span>
                  <span className="font-semibold tabular-nums">{formatVnd(i.amountVnd)}</span>
                </span>
                <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-muted-foreground">
                  <span className="tabular-nums" data-testid="portal-instalment-due">
                    {t("instalments.due", { date: formatDate(i.dueDate) })}
                  </span>
                  <span className="flex items-center gap-2">
                    {i.status === "partly_paid" && <span className="tabular-nums">{t("instalments.paidOf", { paid: formatVnd(i.paidVnd) })}</span>}
                    <Badge variant={i.status === "paid" ? "success" : i.status === "partly_paid" ? "warning" : "secondary"}>
                      {t(`instalments.status.${i.status}`)}
                    </Badge>
                  </span>
                </span>
              </li>
            ))}
          </ol>
        </section>
      )}
    </article>
  );
}

function History({ entries, enrolments }: { entries: PortalMoneyEntry[]; enrolments: PortalEnrolmentTuition[] }) {
  const t = useTranslations("portalPayments.history");
  const tm = useTranslations("payments.methods");
  const course = new Map(enrolments.map((e) => [e.enrolmentId, e.courseName]));
  return (
    <section className="flex flex-col gap-2" aria-labelledby="portal-payments-history">
      <h2 id="portal-payments-history" className="text-lg font-semibold">
        {t("title")}
      </h2>
      {entries.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {entries.map((x) => {
            const out = x.kind === "refund" || x.kind === "transfer_out";
            return (
              <li key={`${x.kind}-${x.id}`} className="flex flex-col gap-1 rounded-lg border bg-card p-3 text-card-foreground" data-testid="portal-payment" data-kind={x.kind}>
                <span className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                  <span className="font-medium">{t(`kind.${x.kind}`)}</span>
                  <span className={cn("text-base font-semibold tabular-nums", out && "text-destructive")} data-testid="portal-payment-amount">
                    {formatVnd(out ? -x.amountVnd : x.amountVnd)}
                  </span>
                </span>
                <span className="flex flex-wrap gap-x-2 text-sm text-muted-foreground">
                  <span className="tabular-nums">{formatDate(x.occurredOn)}</span>
                  {x.method && <span>· {tm(x.method)}</span>}
                </span>
                <span className="text-sm text-muted-foreground break-words">{course.get(x.enrolmentId)}</span>
                {x.receiptId && x.receiptNumber ? (
                  <span className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-sm tabular-nums break-all" data-testid="portal-payment-receipt-number">
                      {t("receiptNumber", { number: x.receiptNumber })}
                    </span>
                    <a
                      href={`/portal/payments/receipts/${x.receiptId}/pdf`}
                      download
                      className={buttonVariants({ variant: "outline", size: "lg" })}
                      aria-label={t("downloadLabel", { number: x.receiptNumber })}
                      data-testid="portal-receipt-download"
                    >
                      {t("download")}
                    </a>
                  </span>
                ) : x.receiptNumber ? (
                  <span className="text-sm text-muted-foreground tabular-nums break-all" data-testid="portal-payment-imported-number">
                    {t("importedNumber", { number: x.receiptNumber })}
                  </span>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}

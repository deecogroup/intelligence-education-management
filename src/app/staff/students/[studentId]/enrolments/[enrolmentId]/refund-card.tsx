import { useTranslations } from "next-intl";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { RefundItem, RefundScreen } from "@/features/refunds/service";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { DecideRefundDialog } from "./decide-refund-dialog";
import { LeavePrompt } from "./leave-prompt";
import { RequestRefundDialog } from "./request-refund-dialog";

// The refund card of an enrolment (issue #121): paid, sessions used and left, the request button
// (sales may only request), the history of requests with approve and reject for approvers, and the
// "has the student left?" question after an ending refund (AC4). Rendered only for users who may
// read tuition (the page checks first).

const STATUS_BADGE = { requested: "warning", approved: "success", rejected: "secondary" } as const;

function RefundEntry({ item, today }: { item: RefundItem; today: string }) {
  const t = useTranslations("refunds");
  const tl = useTranslations("refunds.list");
  return (
    <li className="flex flex-col gap-2 rounded-lg border p-3" data-testid="refund-item" data-status={item.status}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className={item.status === "rejected" ? "font-semibold tabular-nums line-through text-muted-foreground" : "font-semibold tabular-nums"} data-testid="refund-amount">
          {formatVnd(item.amountVnd)}
        </span>
        <Badge variant={STATUS_BADGE[item.status]} data-testid="refund-status">
          {t(`status.${item.status}`)}
        </Badge>
      </div>
      <p className="text-sm text-muted-foreground tabular-nums">
        {tl("requestedBy", { name: item.requestedByName ?? "—", date: formatDate(item.requestedOn) })}
      </p>
      <p className="text-sm tabular-nums">{item.endsEnrolment ? tl("endsEnrolment", { date: formatDate(item.effectiveOn) }) : tl("keepsEnrolment", { date: formatDate(item.effectiveOn) })}</p>
      <p className="text-sm tabular-nums">{tl("released", { amount: formatVnd(item.releasedVnd) })}</p>
      {item.sessionsReturned !== null ? <p className="text-sm tabular-nums">{tl("sessions", { count: item.sessionsReturned })}</p> : null}
      {item.method && item.paidOn ? (
        <p className="text-sm text-muted-foreground tabular-nums">{tl("method", { method: t(`methods.${item.method}`), date: formatDate(item.paidOn) })}</p>
      ) : item.method ? (
        <p className="text-sm text-muted-foreground">{tl("methodOnly", { method: t(`methods.${item.method}`) })}</p>
      ) : null}
      <p className="text-sm break-words">{tl("reason", { reason: item.reason })}</p>
      {item.decidedOn ? (
        <p className="text-sm text-muted-foreground tabular-nums">{tl("decidedBy", { status: item.status, name: item.decidedByName ?? "—", date: formatDate(item.decidedOn) })}</p>
      ) : null}
      {item.decisionNote ? <p className="text-sm break-words">{tl("decisionNote", { note: item.decisionNote })}</p> : null}
      {item.canDecide ? (
        <div className="flex flex-col gap-2">
          {item.approveBlockedSelf ? <p className="text-sm text-muted-foreground" data-testid="refund-self-approval">{tl("selfApproval")}</p> : null}
          <div className="flex flex-wrap gap-2">
            {!item.approveBlockedSelf ? (
              <DecideRefundDialog refundId={item.id} approve amountVnd={item.amountVnd} endsEnrolment={item.endsEnrolment} method={item.method} paidOn={item.paidOn} today={today} />
            ) : null}
            <DecideRefundDialog refundId={item.id} approve={false} amountVnd={item.amountVnd} endsEnrolment={item.endsEnrolment} method={item.method} paidOn={item.paidOn} today={today} />
          </div>
        </div>
      ) : null}
    </li>
  );
}

export function RefundCard({ screen, courseName, enrolmentId, enrolmentActive }: { screen: RefundScreen; courseName: string; enrolmentId: string; enrolmentActive: boolean }) {
  const t = useTranslations("refunds");
  const ts = useTranslations("refunds.summary");
  const tl = useTranslations("refunds.list");
  const tlv = useTranslations("refunds.leave");
  const p = screen.proposal;
  const b = screen.breakdown;
  const credit = b.balanceVnd !== null && b.balanceVnd < 0;
  return (
    <Card data-testid="enrolment-refund">
      <CardHeader>
        <CardTitle>
          <h2 className="text-base font-semibold">{t("title")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm sm:grid-cols-[auto_1fr_auto_1fr]" data-testid="refund-summary">
          <dt className="text-muted-foreground">{ts("agreedPrice")}</dt>
          <dd className="text-right tabular-nums sm:text-left">{formatVnd(b.agreedPriceVnd)}</dd>
          <dt className="text-muted-foreground">{ts("paid")}</dt>
          <dd className="text-right tabular-nums sm:text-left" data-testid="refund-paid">
            {formatVnd(b.paidVnd)}
          </dd>
          <dt className="text-muted-foreground">{credit ? ts("credit") : ts("balance")}</dt>
          <dd className="text-right tabular-nums sm:text-left">{formatVnd(b.balanceVnd === null ? null : Math.abs(b.balanceVnd))}</dd>
          {p && p.basis === "sessions" ? (
            <>
              <dt className="text-muted-foreground">{ts("sessionsUsed")}</dt>
              <dd className="text-right tabular-nums sm:text-left" data-testid="refund-sessions-used">
                {p.sessionsUsed} / {p.sessionsPurchased}
              </dd>
              <dt className="text-muted-foreground">{ts("sessionsLeft")}</dt>
              <dd className="text-right tabular-nums sm:text-left" data-testid="refund-sessions-left">
                {p.sessionsLeft}
              </dd>
            </>
          ) : null}
          {p && p.basis === "months" ? (
            <>
              <dt className="text-muted-foreground">{ts("daysUsed")}</dt>
              <dd className="text-right tabular-nums sm:text-left">
                {p.daysUsed} / {p.daysTotal}
              </dd>
              <dt className="text-muted-foreground">{ts("daysLeft")}</dt>
              <dd className="text-right tabular-nums sm:text-left">{p.daysLeft}</dd>
            </>
          ) : null}
          {screen.sessionsReturned > 0 ? (
            <>
              <dt className="text-muted-foreground">{ts("sessionsReturned")}</dt>
              <dd className="text-right tabular-nums sm:text-left">{screen.sessionsReturned}</dd>
            </>
          ) : null}
        </dl>
        {screen.canRequest ? (
          <div>
            <RequestRefundDialog
              enrolmentId={enrolmentId}
              courseName={courseName}
              enrolmentActive={enrolmentActive}
              hasSessions={screen.billingUnit === "sessions"}
              proposal={p}
              recordsAtOnce={screen.recordsAtOnce}
              today={screen.settings.today}
            />
          </div>
        ) : null}

        <div className="flex flex-col gap-2">
          <h3 className="text-sm font-semibold">{tl("title")}</h3>
          {screen.items.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="refund-list-empty">
              {tl("empty")}
            </p>
          ) : (
            <ul className="flex flex-col gap-3" data-testid="refund-list">
              {screen.items.map((i) => (
                <RefundEntry key={i.id} item={i} today={screen.settings.today} />
              ))}
            </ul>
          )}
        </div>

        {screen.leave?.kind === "prompt" ? (
          <div className="rounded-lg border border-warning/40 bg-warning/10 p-3">
            <LeavePrompt studentId={screen.leave.studentId} version={screen.leave.version} />
          </div>
        ) : screen.leave?.kind === "ask_manager" ? (
          <p className="rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm" data-testid="leave-ask-manager">
            {tlv("askManager")}
          </p>
        ) : null}
      </CardContent>
    </Card>
  );
}

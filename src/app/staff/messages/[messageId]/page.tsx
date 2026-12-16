import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { withTenant } from "@/db";
import { getMessage } from "@/features/message-log/service";
import { tenantToday } from "@/lib/tenancy/today";
import { beginPageView } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { formatDateTime } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { checkPageAccess } from "@/lib/permissions";
import { DecisionButton } from "../decision-button";
import { STATUS_VARIANT, statusLabelKey } from "../message-list";
import { RetryButton } from "./retry-button";

// One message (issue #131 AC3, AC4): the rendered text, the related record, the delivery facts, and for
// a failed message the retry by hand (once). Opening it writes `message.viewed` (the text carries
// minors' data), with `?from=student` when opened from the student profile. A message of another
// branch or center is a 404 and writes nothing.
export default function MessagePage({ params, searchParams }: PageProps<"/staff/messages/[messageId]">) {
  return (
    <Suspense>
      <MessagePageContent params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function MessagePageContent({ params, searchParams }: Pick<PageProps<"/staff/messages/[messageId]">, "params" | "searchParams">) {
  const session = await requireStaff();
  if (!(await checkPageAccess(session, "read", "message_log"))) return <ForbiddenState />;
  const t = await getTranslations("messageLog");
  const tApproval = await getTranslations("messageApproval");
  const id = z.uuid().safeParse((await params).messageId);
  if (!id.success) notFound();
  const from = (await searchParams).from;
  const source = from === "student" ? ("student_profile" as const) : ("log" as const);
  const request = await beginPageView();
  const data = await withTenant(session.ctx, async (tx) => {
    const message = await getMessage(session, id.data.toLowerCase(), source, { tx, request });
    if (!message) return null;
    const { timeZone } = await tenantToday({ tx }, session.ctx.tenantId);
    return { message, timeZone };
  });
  if (!data) notFound();
  const { message: m, timeZone } = data;
  const at = (d: Date | null) => (d ? formatDateTime(d, timeZone) : "—");
  const back = source === "student_profile" ? { href: `/staff/students/${m.studentId}`, label: t("detail.backToStudent") } : { href: "/staff/messages", label: t("detail.back") };
  const recipient =
    m.recipientKind === "student"
      ? t("recipientStudent", { name: m.recipientName })
      : m.relationship
        ? t("recipientLine", { name: m.recipientName, relationship: t(`relationship.${m.relationship}`) })
        : m.recipientName;
  const facts: [string, string][] = [
    [t("columns.type"), t(`type.${m.messageType}`)],
    [t("columns.student"), m.studentName],
    [t("columns.recipient"), `${recipient}${m.recipientPhoneMasked ? ` · ${m.recipientPhoneMasked}` : ""}`],
    [t("columns.branch"), m.branchName],
    [t("columns.channel"), m.channel ? t(`channel.${m.channel}`) : t("noChannel")],
    [t("columns.cost"), formatVnd(m.costVnd)],
    [t("detail.createdAt"), at(m.createdAt)],
    [t("detail.sentAt"), at(m.sentAt)],
    ...(m.status === "queued" || m.status === "held_quiet_hours" || m.status === "waiting_approval" ? ([[t("detail.sendAfter"), at(m.sendAfter)]] as [string, string][]) : []),
    [t("detail.lastAttemptAt"), at(m.lastAttemptAt)],
    [t("detail.attempts"), String(m.attempts)],
    [t("detail.requestedBy"), m.requestedByName ?? t("detail.requestedBySystem")],
  ];

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href={back.href} className="text-sm text-primary-text underline-offset-4 hover:underline" data-testid="message-back">
          {back.label}
        </Link>
        <h1 className="flex flex-wrap items-center gap-3 text-xl font-semibold lg:text-2xl">
          {t("detail.title")}
          <Badge variant={STATUS_VARIANT[m.status]} data-testid="message-status">
            {t(`status.${statusLabelKey(m)}`)}
          </Badge>
        </h1>
      </div>

      {m.errorCode ? (
        <p className="text-sm" data-testid="message-reason">
          {`${t("detail.reason")}: ${t(`error.${m.errorCode}`)}`}
        </p>
      ) : null}

      {m.retriedAt ? (
        <div className="flex flex-col gap-1 rounded-md border p-3 text-sm" data-testid="message-retried">
          <span>
            {m.retriedByName
              ? t("retry.retriedAt", { time: formatDateTime(m.retriedAt, timeZone), name: m.retriedByName })
              : t("retry.retriedAtNoName", { time: formatDateTime(m.retriedAt, timeZone) })}
          </span>
          {m.retryErrorCode ? <span className="text-muted-foreground">{t("retry.earlierReason", { reason: t(`error.${m.retryErrorCode}`) })}</span> : null}
        </div>
      ) : null}

      {m.approvalDecision ? (
        <div className="flex flex-col gap-1 rounded-md border p-3 text-sm" data-testid="message-decision">
          <span>
            {(m.approvalDecision === "discarded" ? tApproval("decision.discarded") : tApproval("decision.approved")) +
              (m.approvalDecidedAt ? ` · ${formatDateTime(m.approvalDecidedAt, timeZone)}` : "") +
              (m.approvalDecidedByName ? ` · ${m.approvalDecidedByName}` : "")}
          </span>
          {m.approvalDecision === "discarded" ? <span className="text-muted-foreground">{tApproval("decision.discardedNote")}</span> : null}
        </div>
      ) : null}

      {m.canDecide ? (
        <div className="flex flex-col gap-2" data-testid="message-decision-bar">
          <p className="text-sm text-muted-foreground">{tApproval("detail.waiting")}</p>
          <div className="flex flex-wrap gap-2">
            <DecisionButton ids={[m.id]} decision="approve" />
            <DecisionButton ids={[m.id]} decision="discard" />
          </div>
        </div>
      ) : null}

      {m.canRetry ? <RetryButton messageId={m.id} /> : null}
      {m.status === "failed" && m.errorCode === "send_unknown" ? (
        <p className="text-sm text-muted-foreground" data-testid="message-retry-unavailable">
          {t("retry.unavailableSendUnknown")}
        </p>
      ) : null}

      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="text-base font-semibold">{t("detail.text")}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {m.renderedText ? (
            <p className="rounded-md bg-muted p-3 text-base break-words whitespace-pre-wrap" data-testid="message-text">
              {m.renderedText}
            </p>
          ) : (
            <p className="text-sm text-muted-foreground" data-testid="message-text-none">
              {t("detail.textNone")}
            </p>
          )}
          <p className="text-xs text-muted-foreground">{t("detail.textNote")}</p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="text-base font-semibold">{t("detail.related")}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent className="text-sm" data-testid="message-related">
          <span className="text-muted-foreground">{t(`detail.relatedKind.${m.related.type}`)}: </span>
          {m.related.href && m.related.label ? (
            <Link href={m.related.href} className="text-primary-text underline-offset-4 hover:underline" data-testid="message-related-link">
              {m.related.label}
            </Link>
          ) : m.related.label ? (
            <span data-testid="message-related-label">{m.related.label}</span>
          ) : (
            <span data-testid="message-related-missing">{t("detail.relatedMissing")}</span>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="text-base font-semibold">{t("detail.info")}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            {facts.map(([label, value]) => (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{label}</dt>
                <dd className="break-words tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
        </CardContent>
      </Card>
    </div>
  );
}

import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { withTenant } from "@/db";
import { parseItemRef } from "@/features/absence-review/content";
import { getReviewItem, reviewSessions } from "@/features/absence-review/service";
import type { ReviewMessage } from "@/features/absence-review/types";
import { beginPageView } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { formatDate, formatDateTime } from "@/lib/format/date";
import { absenceMessagesEnabled } from "@/lib/messaging/absence-messages-flag";
import { checkPageAccess } from "@/lib/permissions";
import { formatVnPhone } from "@/lib/phone";
import { messageText } from "../../message-text";
import { ReviewForm } from "./review-form";

// One item of the review queue (issue #134): the parent's messages, what was read and what is missing, and the
// form to record the absence or dismiss the item. A closed item, or one the user may not see, is a 404.
export default function ReviewItemPage({ params }: PageProps<"/staff/absences/review/[kind]/[id]">) {
  return (
    <Suspense>
      <Item params={params} />
    </Suspense>
  );
}

async function Item({ params }: Pick<PageProps<"/staff/absences/review/[kind]/[id]">, "params">) {
  const session = await requireStaff();
  if (!absenceMessagesEnabled()) notFound();
  const t = await getTranslations("absenceReview");
  const tr = await getTranslations("portalAbsence.reasons");
  if (!(await checkPageAccess(session, "read", "absence_reviews"))) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const p = await params;
  const ref = parseItemRef(p.kind, p.id);
  if (!ref) notFound();
  const request = await beginPageView();
  const data = await withTenant(session.ctx, async (tx) => {
    const item = await getReviewItem(session, ref, { tx, request });
    if (!item) return null;
    return { item, ...(await reviewSessions(tx, session, item.children.map((c) => c.studentId))) };
  });
  if (!data) notFound();
  const { item, sessions, today, earliest, timeZone } = data;

  const list = (messages: ReviewMessage[], testId: string) => (
    <ol className="flex flex-col gap-2" data-testid={testId}>
      {messages.map((m) => (
        <li key={m.id} className="rounded-md bg-muted p-3 text-sm">
          <p className="text-xs text-muted-foreground tabular-nums">{formatDateTime(m.receivedAt, timeZone)}</p>
          <p className="break-words whitespace-pre-wrap">{messageText(m.content, (k, v) => t(k as never, v as never), (k) => tr(k as never))}</p>
        </li>
      ))}
    </ol>
  );
  const e = item.extracted;
  const child = item.children.find((c) => c.studentId === e.studentId);
  const read: [string, string][] = [
    ...(child ? [[t("detail.student"), child.fullName] as [string, string]] : []),
    ...(e.fromDate
      ? [[t("detail.dates"), e.toDate && e.toDate !== e.fromDate ? t("message.range", { from: formatDate(e.fromDate), to: formatDate(e.toDate) }) : formatDate(e.fromDate)] as [string, string]]
      : []),
    ...(e.reason ? [[t("detail.reason"), tr(e.reason)] as [string, string]] : []),
  ];
  const missing = item.missing.map((f) => t(`detail.${f}`));

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/staff/absences/review" className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("detail.back")}
        </Link>
        <h1 className="text-xl font-semibold break-words lg:text-2xl">{item.guardian.fullName}</h1>
        {item.guardian.phone && <p className="text-sm text-muted-foreground tabular-nums">{formatVnPhone(item.guardian.phone)}</p>}
        <p className="text-sm font-medium">{item.reviewReason ? t(`reviewReason.${item.reviewReason}`) : t("ordinary")}</p>
        {item.followUpsAsked > 0 && <p className="text-sm text-muted-foreground">{t("detail.asked", { count: item.followUpsAsked })}</p>}
      </div>

      {item.messages.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-base font-semibold">{t("detail.messages")}</h2>
          {list(item.messages, "review-messages")}
        </section>
      )}
      {item.replies.length > 0 && (
        <section className="flex flex-col gap-2">
          <h2 className="text-base font-semibold">{item.ref.kind === "conversation" ? t("detail.otherMessages") : t("detail.messages")}</h2>
          {list(item.replies, "review-replies")}
        </section>
      )}
      {item.hasMore && <p className="text-sm text-muted-foreground">{t("detail.more")}</p>}

      {item.ref.kind === "conversation" && (
        <Card data-testid="review-read">
          <CardHeader>
            <CardTitle>
              <h2 className="text-base font-semibold">{t("detail.readTitle")}</h2>
            </CardTitle>
          </CardHeader>
          <CardContent className="flex flex-col gap-3 text-sm">
            {read.length === 0 ? (
              <p className="text-muted-foreground">{t("detail.nothingRead")}</p>
            ) : (
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
                {read.map(([label, value]) => (
                  <div key={label} className="contents">
                    <dt className="text-muted-foreground">{label}</dt>
                    <dd className="break-words">{value}</dd>
                  </div>
                ))}
              </dl>
            )}
            <p>
              <span className="font-medium">{t("detail.missingTitle")}: </span>
              <span data-testid="review-missing">{missing.length ? missing.join(", ") : t("detail.nothingMissing")}</span>
            </p>
          </CardContent>
        </Card>
      )}

      <ReviewForm
        target={{ ref: item.ref, version: item.version, messageIds: item.replies.map((m) => m.id) }}
        childOptions={item.children}
        defaults={e}
        several={item.reviewReason === "several_absences"}
        today={today}
        earliest={earliest}
        sessions={sessions.map((s) => ({ studentId: s.studentId, sessionId: s.sessionId, classId: s.classId, className: s.className, day: s.day, time: formatDateTime(s.startsAt, timeZone), marked: s.marked }))}
        canOpenSheet={session.role === "owner" || session.role === "branch_manager"}
      />
    </div>
  );
}

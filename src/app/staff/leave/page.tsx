import { ClipboardCheckIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { LeaveStatusBadge } from "@/components/leave/leave-parts";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { listLeaveInbox } from "@/features/leave/decisions";
import { leaveRequestsEnabled } from "@/features/leave/flag";
import { dayInZone, leaveRangeText } from "@/features/leave/format";
import { LEAVE_INBOX_FILTERS, type LeaveInboxFilter } from "@/features/leave/types";
import { requireStaff } from "@/lib/auth";
import { can, checkPageAccess } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";
import { cn } from "@/lib/utils";

// The leave inbox (issue #105 AC1, AC4): the parts of teachers' leave requests for the branches the
// caller holds, "Chờ duyệt" (pending, in order of the first day) and "Đã xử lý" (decided or withdrawn,
// newest first). The owner and branch managers open a part to decide it; HR reads the same list but
// decides nothing; sales, accountants and teachers (My leave) are refused. Desktop-first, one card
// per row, stacked at 375 px. Behind FEATURE_LEAVE_REQUESTS.
export default function LeaveInboxPage({ searchParams }: PageProps<"/staff/leave">) {
  return (
    <Suspense>
      <LeaveInbox searchParams={searchParams} />
    </Suspense>
  );
}

async function LeaveInbox({ searchParams }: Pick<PageProps<"/staff/leave">, "searchParams">) {
  const session = await requireStaff();
  if (!leaveRequestsEnabled()) notFound();
  const t = await getTranslations("leave.inbox");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  // No `ownRows`: a teacher's `own` scope is refused here (403, audited); their view is My leave.
  if (!(await checkPageAccess(session, "read", "leave_requests"))) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const params = await searchParams;
  const rawTab = Array.isArray(params.tab) ? params.tab[0] : params.tab;
  const filter: LeaveInboxFilter = (LEAVE_INBOX_FILTERS as readonly string[]).includes(rawTab ?? "") ? (rawTab as LeaveInboxFilter) : "pending";
  const rawBefore = Array.isArray(params.before) ? params.before[0] : params.before;
  const before = typeof rawBefore === "string" && rawBefore.length <= 80 ? rawBefore : undefined;
  const data = await withTenant(session.ctx, async (tx) => {
    const result = await listLeaveInbox(tx, session, { filter, before });
    const { timeZone } = await tenantToday({ tx }, session.tenantId);
    return { result, timeZone };
  });
  const items = data.result.ok ? data.result.data.items : [];
  const nextBefore = data.result.ok ? data.result.data.nextBefore : null;
  const canDecide = can(session, "write", "leave_decisions");
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
      {heading}
      <p className="text-sm text-muted-foreground">{canDecide ? t("intro") : t("introViewOnly")}</p>
      <nav aria-label={t("tabsLabel")} className="flex gap-2" data-testid="leave-inbox-tabs">
        {LEAVE_INBOX_FILTERS.map((f) => (
          <Link
            key={f}
            href={f === "pending" ? "/staff/leave" : `/staff/leave?tab=${f}`}
            aria-current={f === filter ? "page" : undefined}
            data-testid={`leave-tab-${f}`}
            className={cn(
              "inline-flex min-h-touch items-center rounded-md border px-4 text-sm font-medium md:min-h-9",
              f === filter ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
            )}
          >
            {t(`tabs.${f}`)}
          </Link>
        ))}
      </nav>
      {items.length === 0 ? (
        <EmptyState
          icon={<ClipboardCheckIcon aria-hidden />}
          title={filter === "pending" ? t("emptyPendingTitle") : t("emptyDecidedTitle")}
          description={filter === "pending" ? t("emptyPendingBody") : t("emptyDecidedBody")}
        />
      ) : (
        <ul className="flex flex-col gap-2" data-testid="leave-inbox">
          {items.map((i) => (
            <li key={i.partId}>
              <Card data-testid="leave-inbox-item" data-part-id={i.partId} data-status={i.status}>
                <CardContent className="flex flex-col gap-3 p-3 md:flex-row md:items-center md:justify-between md:p-4">
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="min-w-0 break-words text-base font-semibold" data-testid="leave-inbox-teacher">
                        {i.teacherName}
                      </h2>
                      <LeaveStatusBadge status={i.status} testId="leave-inbox-status" />
                    </div>
                    <p className="break-words text-sm" data-testid="leave-inbox-range">
                      {leaveRangeText(i)}
                    </p>
                    <p className="break-words text-sm text-muted-foreground">
                      <span data-testid="leave-inbox-branch">{i.branchName}</span> · {i.lessonCount === 0 ? t("noLessons") : t("lessons", { count: i.lessonCount })}
                      {i.needsSubstituteCount > 0 && ` · ${t("needsSubstitute", { count: i.needsSubstituteCount })}`}
                    </p>
                    <p className="text-xs text-muted-foreground">{t("requestedAt", { date: dayInZone(i.requestedAt, data.timeZone) })}</p>
                  </div>
                  <Button asChild variant={i.canDecide ? "default" : "outline"} size="lg" className="w-full md:w-auto">
                    <Link href={`/staff/leave/parts/${i.partId}`} data-testid="leave-inbox-open">
                      {t("open")}
                    </Link>
                  </Button>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {nextBefore && (
        <Button asChild variant="outline" size="lg">
          <Link href={`/staff/leave?${filter === "decided" ? "tab=decided&" : ""}before=${encodeURIComponent(nextBefore)}`}>{t("more")}</Link>
        </Button>
      )}
    </div>
  );
}

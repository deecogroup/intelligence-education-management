import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { Suspense } from "react";
import { z } from "zod";
import { DecideButtons } from "@/components/leave/decide-buttons";
import { LeaveStatusBadge } from "@/components/leave/leave-parts";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { withTenant } from "@/db";
import { getLeavePart } from "@/features/leave/decisions";
import { leaveRequestsEnabled } from "@/features/leave/flag";
import { dayInZone, leaveRangeText, sessionWhen } from "@/features/leave/format";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { auditForbidden, checkPageAccess, isForbiddenError } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";

// One part of a leave request, for the manager of that branch or the owner (issue #105 AC1-AC5): the
// teacher, the dates, the reason, the branch's affected sessions (with the substitute once there is
// one), and "Duyệt" / "Từ chối" with an optional note. HR reads the part of their branches but
// decides nothing. A part the caller cannot read (another branch's, or an unknown id) is an audited
// 403 that looks the same either way. Desktop-first, usable at 375 px. Behind FEATURE_LEAVE_REQUESTS.
export default function LeavePartPage({ params }: PageProps<"/staff/leave/parts/[partId]">) {
  return (
    <Suspense>
      <LeavePart params={params} />
    </Suspense>
  );
}

async function LeavePart({ params }: Pick<PageProps<"/staff/leave/parts/[partId]">, "params">) {
  const session = await requireStaff();
  if (!leaveRequestsEnabled()) notFound();
  const t = await getTranslations("leave");
  const tp = await getTranslations("leave.part");
  const forbidden = (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <h1 className="text-xl font-semibold lg:text-2xl">{t("inbox.title")}</h1>
      <ForbiddenState />
    </div>
  );
  // No `ownRows`: a teacher is refused (My leave is their view).
  if (!(await checkPageAccess(session, "read", "leave_requests"))) return forbidden;
  const id = z.uuid().safeParse((await params).partId);
  if (!id.success) notFound();
  let data;
  try {
    data = await withTenant(session.ctx, async (tx) => {
      const result = await getLeavePart(tx, session, { id: id.data.toLowerCase() });
      const { timeZone } = await tenantToday({ tx }, session.tenantId);
      return result.ok ? { part: result.data, timeZone } : null;
    });
  } catch (e) {
    if (!isForbiddenError(e)) throw e;
    await auditForbidden(e, auditRequestFromHeaders(await headers()));
    return forbidden;
  }
  if (!data) notFound();
  const { part, timeZone } = data;
  const sessionLabel = (s: (typeof part.sessions)[number]) => {
    const w = sessionWhen(s.startsAt, s.endsAt, timeZone);
    return tp("session", { date: w.date, start: w.start, end: w.end, code: s.classCode, name: s.className });
  };
  const hint = part.status === "pending" ? tp("pendingHint") : part.status === "declined" ? tp("declinedHint") : part.status === "withdrawn" ? tp("withdrawnHint") : null;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/staff/leave" className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {tp("back")}
        </Link>
        <h1 className="text-xl font-semibold lg:text-2xl" data-testid="leave-part-title">
          {tp("title", { name: part.teacherName })}
        </h1>
      </div>
      <Card>
        <CardContent className="flex flex-col gap-4 p-4 md:p-6">
          <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-[10rem_1fr]">
            <dt className="text-sm text-muted-foreground">{t("detail.teacher")}</dt>
            <dd data-testid="leave-part-teacher">{part.teacherName}</dd>
            <dt className="text-sm text-muted-foreground">{t("detail.period")}</dt>
            <dd data-testid="leave-part-range">{leaveRangeText(part)}</dd>
            <dt className="text-sm text-muted-foreground">{tp("branch")}</dt>
            <dd data-testid="leave-part-branch-name">{part.branchName}</dd>
            <dt className="text-sm text-muted-foreground">{t("list.reason")}</dt>
            <dd className="break-words" data-testid="leave-part-reason">
              {part.reason ?? t("list.noReason")}
            </dd>
            <dt className="text-sm text-muted-foreground">{t("detail.status")}</dt>
            <dd>
              <LeaveStatusBadge status={part.status} testId="leave-part-status-badge" />
            </dd>
            {part.overall !== null ? (
              <>
                <dt className="text-sm text-muted-foreground">{tp("overall")}</dt>
                <dd>
                  <LeaveStatusBadge status={part.overall} testId="leave-overall-status" />
                </dd>
              </>
            ) : (
              <>
                <dt className="sr-only">{tp("overall")}</dt>
                <dd className="text-sm text-muted-foreground sm:col-span-2" data-testid="leave-overall-hidden">
                  {tp("overallHidden")}
                </dd>
              </>
            )}
            {part.decidedAt && (
              <>
                <dt className="text-sm text-muted-foreground">{tp("decidedBy")}</dt>
                <dd data-testid="leave-part-decided-by">{part.decidedByName ?? "–"}</dd>
                <dt className="text-sm text-muted-foreground">{tp("decidedAt")}</dt>
                <dd>{dayInZone(part.decidedAt, timeZone)}</dd>
                <dt className="text-sm text-muted-foreground">{tp("note")}</dt>
                <dd className="break-words" data-testid="leave-part-note">
                  {part.note ?? tp("noNote")}
                </dd>
              </>
            )}
          </dl>
          {part.canDecide ? (
            <DecideButtons partId={part.partId} version={part.version} />
          ) : (
            part.status === "pending" && (
              <p className="text-sm text-muted-foreground" data-testid="leave-part-view-only">
                {tp("viewOnly")}
              </p>
            )
          )}
        </CardContent>
      </Card>
      <Card>
        <CardContent className="flex flex-col gap-3 p-4 md:p-6">
          <h2 className="text-base font-semibold">{tp("sessionsTitle", { branch: part.branchName })}</h2>
          {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
          {part.sessions.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="leave-part-no-sessions">
              {tp("sessionsEmpty")}
            </p>
          ) : (
            <ul className="flex flex-col gap-2" data-testid="leave-part-sessions">
              {part.sessions.map((s) => (
                <li
                  key={s.classSessionId}
                  className="flex flex-col gap-1 rounded-md border bg-background p-2 sm:flex-row sm:items-center sm:justify-between"
                  data-testid="leave-part-session"
                  data-needs-substitute={s.needsSubstitute}
                  data-covered={s.substituteTeacherId !== null}
                >
                  <span className="min-w-0 break-words text-sm">{sessionLabel(s)}</span>
                  {s.needsSubstitute ? (
                    <Badge variant="warning" data-testid="leave-session-needs">
                      {tp("needsSubstitute")}
                    </Badge>
                  ) : s.substituteTeacherId !== null ? (
                    <Badge variant="success" data-testid="leave-session-covered">
                      {tp("coveredBy", { name: s.substituteName ?? "" })}
                    </Badge>
                  ) : s.status === "taught" ? (
                    <Badge variant="outline">{tp("taught")}</Badge>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-col gap-2 sm:flex-row">
            <Button asChild variant="outline" size="lg" className="w-full sm:w-auto">
              <Link href={`/staff/leave/${part.leaveRequestId}`} data-testid="leave-part-request-link">
                {tp("viewRequest")}
              </Link>
            </Button>
            {part.status === "approved" && part.needsSubstituteCount > 0 && session.role !== "hr" && (
              <Button asChild variant="outline" size="lg" className="w-full sm:w-auto">
                <Link href="/staff/leave/cover" data-testid="leave-part-cover-link">
                  {tp("coverLink")}
                </Link>
              </Button>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { Suspense } from "react";
import { z } from "zod";
import { LeaveParts, LeaveStatusBadge } from "@/components/leave/leave-parts";
import { CancelButton } from "@/components/leave/my-leave-list";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Card, CardContent } from "@/components/ui/card";
import { withTenant } from "@/db";
import { leaveRangeText } from "@/features/leave/format";
import { leaveRequestsEnabled } from "@/features/leave/flag";
import { getLeaveRequest } from "@/features/leave/service";
import { auditRequestFromHeaders } from "@/lib/audit";
import { requireStaff } from "@/lib/auth";
import { formatDate } from "@/lib/format/date";
import { auditForbidden, checkPageAccess, isForbiddenError } from "@/lib/permissions";
import { tenantToday } from "@/lib/tenancy/today";

// One leave request with every part the caller may read (issue #104 AC5, AC6): HR of the home
// branch and the owner see all parts and the reason; a branch manager only the parts of their own
// branches. Desktop-first, usable at 375 px. Behind FEATURE_LEAVE_REQUESTS. Sales and accountants
// are refused; a request the caller cannot read is a 404. The owner and HR of the home branch can withdraw
// the request here, also after it started (#353); each readable part links to its decision page (#105).
export default function StaffLeaveRequestPage({ params }: PageProps<"/staff/leave/[leaveRequestId]">) {
  return (
    <Suspense>
      <StaffLeaveRequest params={params} />
    </Suspense>
  );
}

async function StaffLeaveRequest({ params }: Pick<PageProps<"/staff/leave/[leaveRequestId]">, "params">) {
  const session = await requireStaff();
  if (!leaveRequestsEnabled()) notFound();
  const t = await getTranslations("leave");
  const forbidden = (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
      <ForbiddenState />
    </div>
  );
  if (!(await checkPageAccess(session, "read", "leave_requests", undefined, { ownRows: true }))) return forbidden;
  const id = z.uuid().safeParse((await params).leaveRequestId);
  if (!id.success) notFound();
  let data;
  try {
    data = await withTenant(session.ctx, async (tx) => {
      const result = await getLeaveRequest(tx, session, { id: id.data.toLowerCase() });
      const { timeZone } = await tenantToday({ tx }, session.tenantId);
      return result.ok ? { request: result.data, timeZone } : null;
    });
  } catch (e) {
    if (!isForbiddenError(e)) throw e;
    await auditForbidden(e, auditRequestFromHeaders(await headers()));
    return forbidden;
  }
  if (!data) notFound();
  const { request, timeZone } = data;
  const day = (iso: string) => formatDate(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)));
  const name = request.teacherName ?? t("detail.unknownTeacher");
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href={session.role === "teacher" ? "/staff/notifications" : "/staff/leave"} className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {session.role === "teacher" ? t("detail.back") : t("detail.backToInbox")}
        </Link>
        <h1 className="text-xl font-semibold lg:text-2xl" data-testid="leave-detail-title">
          {t("detail.title", { name })}
        </h1>
      </div>
      <Card>
        <CardContent className="flex flex-col gap-4 p-4 md:p-6">
          <dl className="grid grid-cols-1 gap-x-6 gap-y-3 sm:grid-cols-[10rem_1fr]">
            <dt className="text-sm text-muted-foreground">{t("detail.teacher")}</dt>
            <dd data-testid="leave-detail-teacher">{name}</dd>
            <dt className="text-sm text-muted-foreground">{t("detail.period")}</dt>
            <dd data-testid="leave-detail-range">{leaveRangeText(request)}</dd>
            <dt className="text-sm text-muted-foreground">{t("detail.status")}</dt>
            {request.overallVisible || request.overall === "withdrawn" ? (
              <dd>
                <LeaveStatusBadge status={request.overall} testId="leave-overall-status" />
              </dd>
            ) : (
              // A branch manager (or HR of an affected branch) reads only their branches' parts: no overall status (#105, row 35).
              <dd className="text-sm text-muted-foreground" data-testid="leave-overall-hidden">
                {t("part.overallHidden")}
              </dd>
            )}
            <dt className="text-sm text-muted-foreground">{t("list.reason")}</dt>
            <dd className="break-words" data-testid="leave-detail-reason">
              {request.reason ?? t("list.noReason")}
            </dd>
          </dl>
          <div className="flex flex-col gap-2">
            <h2 className="text-base font-semibold">{t("detail.partsTitle")}</h2>
            <p className="text-sm text-muted-foreground">{t("detail.partsHint")}</p>
            <LeaveParts
              parts={request.parts}
              timeZoneDate={day}
              partHref={(p) =>
                session.role === "owner" || ((session.role === "hr" || session.role === "branch_manager") && session.branchIds.includes(p.branchId))
                  ? // "Duyệt" only on a pending part the caller decides (owner, that branch's manager); otherwise "Xem".
                    { href: `/staff/leave/parts/${p.id}`, decide: p.status === "pending" && session.role !== "hr" }
                  : null
              }
            />
            {request.canWithdraw && (
              <div className="pt-2">
                <CancelButton item={request} staff />
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

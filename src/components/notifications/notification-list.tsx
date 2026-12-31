import { BellIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { LeaveStatusBadge } from "@/components/leave/leave-parts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { leaveRangeText } from "@/features/leave/format";
import type { NotificationItem } from "@/features/notifications/types";
import type { StaffRole } from "@/db/schema";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";

// The list of a user's own notifications (issues #104, #105, #353), shared by the staff page and
// the teacher page. A leave row opens: for the teacher, their request in "My leave"; for the owner
// and branch managers, the part of the request for that branch; for HR, the whole request.
function target(role: StaffRole, leave: NonNullable<NotificationItem["leave"]>): string {
  if (role === "teacher") return "/teacher/leave";
  if (role === "owner" || role === "branch_manager") return `/staff/leave/parts/${leave.partId}`;
  return `/staff/leave/${leave.leaveRequestId}`;
}

export function NotificationList({ items, role, timeZone, moreHref, supportAccess = false }: { items: NotificationItem[]; role: StaffRole; timeZone: string; moreHref: string | null; supportAccess?: boolean }) {
  const t = useTranslations("notifications");
  const day = (iso: string) => formatDate(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)));
  if (items.length === 0) return <EmptyState icon={<BellIcon aria-hidden />} title={t("emptyTitle")} description={t("emptyBody")} />;
  return (
    <>
      <ul className="flex flex-col gap-2" data-testid="notification-list">
        {items.map((n) => (
          <li key={n.id}>
            <Card data-testid="notification" data-kind={n.kind} data-unread={n.readAt === null}>
              <CardContent className="flex flex-col gap-2 p-3 md:p-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <p className="min-w-0 break-words text-sm" data-testid="notification-text">
                    {n.support
                      ? t(`kind.${SUPPORT_KEY[n.kind as keyof typeof SUPPORT_KEY]}`, { code: n.support.supportCode, minutes: n.support.minutes })
                      : n.ownerAlert
                      ? t(`kind.ownerAlert.${n.ownerAlert.kind}`, { branch: n.ownerAlert.branchName ?? "" })
                      : n.discount
                      ? t(`kind.${DISCOUNT_KEY[n.kind as keyof typeof DISCOUNT_KEY]}`, {
                          student: n.discount.studentName,
                          course: n.discount.courseName,
                          branch: n.discount.branchName,
                          amount: formatVnd(n.kind === "discount_request.approved" ? (n.discount.decidedAmountVnd ?? n.discount.requestedAmountVnd) : n.discount.requestedAmountVnd),
                        })
                      : n.referral
                      ? t(n.referral.rewardKind === "discount" ? "kind.referralRewardedDiscount" : "kind.referralRewardedGift", { referrer: n.referral.referrerName ?? t("kind.referrerHidden"), student: n.referral.studentName, amount: formatVnd(n.referral.rewardValueVnd) })
                      : n.overdue
                      ? t("kind.overdueEscalated", { student: n.overdue.studentName, course: n.overdue.courseName, branch: n.overdue.branchName })
                      : n.waitingList
                      ? t("kind.waitingListMinimum", { code: n.waitingList.classCode, name: n.waitingList.className, branch: n.waitingList.branchName })
                      : n.leave && isLeaveKind(n.kind)
                        ? t(`kind.${KIND_KEY[n.kind]}`, { name: n.leave.teacherName, branch: n.leave.branchName, range: leaveRangeText(n.leave) })
                        : t("unavailable")}
                  </p>
                  {n.readAt === null && <Badge variant="default">{t("unread")}</Badge>}
                </div>
                {n.ownerAlert && (
                  <p className="text-xs max-sm:text-sm text-muted-foreground" data-testid="notification-alert-state">
                    {t("alertSince", { date: formatDate(n.ownerAlert.openedOn) })}
                    {n.ownerAlert.cleared ? ` · ${t("alertCleared")}` : ""}
                  </p>
                )}
                {n.discount?.note && (
                  <p className="min-w-0 break-words rounded-md bg-muted p-2 text-sm" data-testid="notification-note">
                    {t("note", { note: n.discount.note })}
                  </p>
                )}
                {n.leave?.note && (
                  <p className="min-w-0 break-words rounded-md bg-muted p-2 text-sm" data-testid="notification-note">
                    {t("note", { note: n.leave.note })}
                  </p>
                )}
                {n.leave && n.kind === "leave.requested" && n.leave.partStatus !== "pending" && (
                  <div>
                    <LeaveStatusBadge status={n.leave.partStatus} testId="notification-part-status" />
                  </div>
                )}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs max-sm:text-sm text-muted-foreground">{day(n.createdAt)}</span>
                  {n.leave && (
                    <Button asChild variant="outline" size="sm" className="max-md:h-touch">
                      <Link href={target(role, n.leave)} data-testid="notification-open">
                        {t("open")}
                      </Link>
                    </Button>
                  )}
                  {n.discount && (
                    <Button asChild variant="outline" size="sm" className="max-md:h-touch">
                      <Link href={n.kind === "discount_request.proposed" ? "/staff/approvals" : `/staff/students/${n.discount.studentId}/enrolments/${n.discount.enrolmentId}`} data-testid="notification-open">
                        {n.kind === "discount_request.proposed" ? t("openDiscountApprovals") : t("openOverdue")}
                      </Link>
                    </Button>
                  )}
                  {n.overdue && (
                    <Button asChild variant="outline" size="sm" className="max-md:h-touch">
                      <Link href={`/staff/students/${n.overdue.studentId}/enrolments/${n.overdue.enrolmentId}`} data-testid="notification-open">
                        {t("openOverdue")}
                      </Link>
                    </Button>
                  )}
                  {n.referral && (
                    <Button asChild variant="outline" size="sm" className="max-md:h-touch">
                      <Link href="/staff/tuition/tasks" data-testid="notification-open">
                        {t("openReferral")}
                      </Link>
                    </Button>
                  )}
                  {n.ownerAlert && (
                    <Button asChild variant="outline" size="sm" className="max-md:h-touch">
                      <Link href="/staff/overview/money" data-testid="notification-open">
                        {t("openOwnerAlert")}
                      </Link>
                    </Button>
                  )}
                  {n.support && supportAccess && (
                    <Button asChild variant="outline" size="sm" className="max-md:h-touch">
                      <Link href="/staff/settings/support-access" data-testid="notification-open">
                        {t("openSupport")}
                      </Link>
                    </Button>
                  )}
                  {n.waitingList && (
                    <Button asChild variant="outline" size="sm" className="max-md:h-touch">
                      <Link href={`/staff/classes/${n.waitingList.classId}?tab=waiting`} data-testid="notification-open">
                        {t("openWaitingList")}
                      </Link>
                    </Button>
                  )}
                </div>
              </CardContent>
            </Card>
          </li>
        ))}
      </ul>
      {moreHref && (
        <Button asChild variant="outline" size="lg">
          <Link href={moreHref}>{t("more")}</Link>
        </Button>
      )}
    </>
  );
}

const SUPPORT_KEY = { "support.requested": "supportRequested", "support.opened": "supportOpened", "support.ended": "supportEnded" } as const;
// discount_request.* (#147, migration 0151) is rendered from `discount`.
const DISCOUNT_KEY = { "discount_request.proposed": "discountProposed", "discount_request.approved": "discountApproved", "discount_request.declined": "discountDeclined", "discount_request.closed": "discountClosed" } as const;
const KIND_KEY = { "leave.requested": "requested", "leave.withdrawn": "withdrawn", "leave.approved": "approved", "leave.declined": "declined" } as const;
// waiting_list.minimum_reached (#145, migration 0122) is rendered from `waitingList`, not from a leave part.
const isLeaveKind = (k: NotificationItem["kind"]): k is keyof typeof KIND_KEY => k in KIND_KEY;

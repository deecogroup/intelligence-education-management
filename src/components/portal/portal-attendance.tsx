import { CalendarCheckIcon, ChevronRightIcon, TicketIcon, UserRoundXIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { AiNoteLabel } from "@/components/portal/ai-note-label";
import { ChildSwitcher } from "@/components/shells/child-switcher";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import {
  cursorParam,
  type PortalAttendance,
  type PortalAttendanceItem,
  type PortalMakeupCredit,
} from "@/features/portal-attendance/service";
import type { AttendanceMark, CreditStatus } from "@/features/portal-attendance/format";
import { childHref } from "@/features/portal-timetable/selection";
import { formatDate } from "@/lib/format/date";
import { cn } from "@/lib/utils";

// Portal "Điểm danh" (issue #133), phone-first, one column, read-only: the child's make-up
// credits (first page only) above the history of past sessions, one card per session with its
// status, cancelled / moved / make-up marks, the class's lesson-report note (clamped) and the
// lesson link. A parent with several children picks one with the switcher; a student sees only
// themself. The attendance mark's own note and a credit's reason are never in the data.

const BADGE: Record<AttendanceMark, "success" | "destructive" | "warning" | "default"> = {
  present: "success",
  absent: "destructive",
  late: "warning",
  excused: "default",
};

const CREDIT_BADGE: Record<CreditStatus, "success" | "default" | "secondary" | "outline"> = {
  available: "success",
  scheduled: "default",
  used: "secondary",
  expired: "outline",
};

type Ready = Extract<PortalAttendance, { status: "ok" }>;

export function PortalAttendanceView({ data }: { data: Ready }) {
  const t = useTranslations("portalAttendance");
  const name = data.child?.fullName ?? "";
  const multi = data.child && data.children.length > 1;
  const base = multi ? childHref("/portal/attendance", data.child!.studentId) : "/portal/attendance";
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-3">
        <h1 className="text-xl font-semibold break-words" data-testid="portal-attendance-title">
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
      ) : (
        <>
          {data.credits && <Credits credits={data.credits} />}
          <section aria-labelledby="portal-attendance-history" className="flex flex-col gap-2">
            <h2 id="portal-attendance-history" className="text-lg font-semibold">
              {t("history.title")}
            </h2>
            {data.items.length === 0 ? (
              <EmptyState
                icon={<CalendarCheckIcon aria-hidden />}
                title={t("empty.title")}
                description={data.kind === "student" ? t("empty.self") : t("empty.child")}
              />
            ) : (
              <ol className="flex flex-col gap-2">
                {data.items.map((item) => (
                  <SessionCard key={item.sessionId} item={item} />
                ))}
              </ol>
            )}
          </section>
          {data.next && (
            <Link
              href={`${base}${multi ? "&" : "?"}before=${encodeURIComponent(cursorParam(data.next))}`}
              className="inline-flex min-h-touch items-center justify-center self-center rounded-md border px-4 text-sm font-medium hover:bg-accent"
              data-testid="portal-attendance-older"
            >
              {t("older")}
            </Link>
          )}
        </>
      )}
    </div>
  );
}

function NoChildren() {
  const t = useTranslations("portalHome.noChildren");
  return <EmptyState icon={<UserRoundXIcon aria-hidden />} title={t("title")} description={t("body")} />;
}

function Credits({ credits }: { credits: PortalMakeupCredit[] }) {
  const t = useTranslations("portalAttendance.credits");
  return (
    <section aria-labelledby="portal-credits" className="flex flex-col gap-2">
      <h2 id="portal-credits" className="text-lg font-semibold">
        {t("title")}
      </h2>
      {credits.length === 0 ? (
        <EmptyState icon={<TicketIcon aria-hidden />} title={t("empty")} />
      ) : (
        <ul className="flex flex-col gap-2">
          {credits.map((c) => (
            <CreditCard key={c.id} credit={c} />
          ))}
        </ul>
      )}
    </section>
  );
}

function CreditCard({ credit }: { credit: PortalMakeupCredit }) {
  const t = useTranslations("portalAttendance.credits");
  const tn = useTranslations("portalHome");
  const s = credit.scheduled;
  return (
    <li
      className={cn(
        "flex flex-col gap-1 rounded-lg border bg-card p-3 text-sm text-card-foreground",
        credit.status === "expired" && "bg-muted/60 text-muted-foreground",
      )}
      data-testid="portal-credit"
      data-status={credit.status}
    >
      <span className="flex flex-wrap items-center gap-2">
        <Badge variant={CREDIT_BADGE[credit.status]}>{t(`status.${credit.status}`)}</Badge>
        <span className="font-medium break-words">{credit.courseName}</span>
      </span>
      <span className="break-words">{t("missed", { date: formatDate(credit.missedOn), className: credit.missedClassName })}</span>
      {s && (credit.status === "scheduled" || credit.status === "used") && (
        <>
          <span className="font-medium break-words" data-testid="portal-credit-scheduled">
            {t(credit.status === "used" ? "usedAt" : "scheduledAt", { time: s.time, date: formatDate(s.date) })}
          </span>
          <span className="break-words text-muted-foreground">
            {[s.className, s.roomName ?? tn("noRoom"), s.branchName].filter(Boolean).join(" · ")}
          </span>
        </>
      )}
      {credit.status === "available" && (
        <span className="tabular-nums" data-testid="portal-credit-valid">
          {credit.validUntil ? t("validUntil", { date: formatDate(credit.validUntil) }) : t("noExpiry")}
        </span>
      )}
    </li>
  );
}

function SessionCard({ item }: { item: PortalAttendanceItem }) {
  const t = useTranslations("portalAttendance");
  const ta = useTranslations("attendance.status");
  const cancelled = item.sessionStatus === "cancelled";
  return (
    <li
      className={cn(
        "flex flex-col gap-1.5 rounded-lg border bg-card p-3 text-card-foreground",
        cancelled && "bg-muted/60 text-muted-foreground",
      )}
      data-testid="portal-attendance-session"
      data-session-status={item.sessionStatus}
      data-attendance={item.attendance ?? "none"}
    >
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span className="font-semibold tabular-nums">{formatDate(item.date)}</span>
        <span className={cn("tabular-nums", cancelled ? "line-through" : "text-muted-foreground")}>{item.time}</span>
      </span>
      <span className="font-medium break-words">{item.className}</span>
      <span className="flex flex-wrap items-center gap-1.5">
        {cancelled ? (
          <Badge variant="destructive">{t("marks.cancelled")}</Badge>
        ) : item.attendance ? (
          <Badge variant={BADGE[item.attendance]}>{ta(item.attendance)}</Badge>
        ) : (
          <Badge variant="outline">{t("notMarked")}</Badge>
        )}
        {item.sessionStatus === "moved" && <Badge variant="warning">{t("marks.moved")}</Badge>}
        {item.makeup && <Badge variant="secondary">{t("marks.makeup")}</Badge>}
      </span>
      {item.teacherNote && (
        <p className="line-clamp-3 text-sm break-words whitespace-pre-line text-muted-foreground" data-testid="portal-attendance-note">
          <span className="font-medium">{t("teacherNote")}: </span>
          {item.teacherNote}
        </p>
      )}
      {item.teacherNote && item.aiAssisted && <AiNoteLabel testId="portal-attendance-ai-label" />}
      {item.lessonHref && (
        <Link
          href={item.lessonHref}
          className="inline-flex min-h-touch items-center gap-1 self-start text-sm font-medium text-primary underline"
          data-testid="portal-attendance-lesson"
        >
          {t("viewLesson")}
          <ChevronRightIcon aria-hidden className="size-4" />
        </Link>
      )}
    </li>
  );
}

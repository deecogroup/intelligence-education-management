import { CalendarOffIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import type { TimetableClosure, TimetableDay, TimetableEntry } from "@/features/teachers/timetable";
import type { TimetableWeek } from "@/features/teachers/week";
import { formatDateRange, formatDayMonth, formatTimeRange, isAllDay } from "@/lib/format/date";
import { cn } from "@/lib/utils";

// Teacher timetable building blocks (issue #40), shared by the teacher's phone screens and the
// owner's and branch managers' view of a teacher. Phone-first: one column, whole cards are links
// at least 44 px tall, long names wrap instead of scrolling sideways (AC6). A card link's
// accessible name is its visible text (time, class, badges, room, branch). Cancelled sessions
// have their time struck through and a badge; busy slots carry no details (AC5, AC7).

/** Where a session card leads, or null for no link. */
export type SessionHref = (entry: TimetableEntry) => string | null;

export function ClosureNote({ closure }: { closure: TimetableClosure }) {
  const t = useTranslations("timetable");
  return (
    <p className="flex items-start gap-2 rounded-md bg-warning/15 px-3 py-2 text-sm" data-testid="timetable-closure">
      <CalendarOffIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0 break-words">
        {closure.branchName ? t("closureBranch", { name: closure.name, branch: closure.branchName }) : t("closure", { name: closure.name })}
      </span>
    </p>
  );
}

function BusyCard({ entry }: { entry: TimetableEntry }) {
  const t = useTranslations("timetable");
  return (
    <div
      className="flex min-h-touch flex-col justify-center gap-0.5 rounded-md border border-dashed bg-muted/50 px-3 py-2 text-sm text-muted-foreground"
      data-testid="timetable-busy"
    >
      <span className="font-medium tabular-nums">{isAllDay(entry.startTime, entry.endTime) ? t("entry.allDay") : formatTimeRange(entry.startTime, entry.endTime)}</span>
      <span>{t("entry.busyBranch", { branch: entry.branchName ?? t("entry.otherBranch") })}</span>
    </div>
  );
}

export function SessionCard({ entry, href }: { entry: TimetableEntry; href: string | null }) {
  const t = useTranslations("timetable");
  if (entry.kind === "busy") return <BusyCard entry={entry} />;
  const cancelled = entry.status === "cancelled";
  const time = formatTimeRange(entry.startTime, entry.endTime);
  const body = (
    <>
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className={cn("font-semibold tabular-nums", cancelled && "line-through")}>{time}</span>
          <span className="font-medium break-words">{entry.classCode}</span>
          {entry.status && entry.status !== "scheduled" && (
            <Badge variant={cancelled ? "destructive" : entry.status === "taught" ? "success" : "secondary"}>{t(`status.${entry.status}`)}</Badge>
          )}
          {entry.kind === "substitute" && <Badge variant="warning">{t("entry.substitute")}</Badge>}
          {entry.kind === "replaced" && <Badge variant="outline">{t("entry.replaced")}</Badge>}
        </div>
        <span className="text-sm break-words text-muted-foreground">{entry.courseName ?? entry.className}</span>
        <span className="text-sm break-words">
          {[entry.roomName ?? t("entry.noRoom"), entry.branchName].filter(Boolean).join(" · ")}
        </span>
      </div>
      {href && <ChevronRightIcon aria-hidden className="mt-1 size-5 shrink-0 text-muted-foreground" />}
    </>
  );
  const className = cn(
    "flex min-h-touch items-start gap-2 rounded-md border bg-card px-3 py-2 text-card-foreground",
    cancelled && "bg-muted/60 text-muted-foreground",
  );
  return href ? (
    <Link
      href={href}
      className={cn(className, "transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none")}
      data-testid="timetable-session"
      data-session-id={entry.sessionId ?? undefined}
      data-status={entry.status ?? undefined}
    >
      {body}
    </Link>
  ) : (
    <div className={className} data-testid="timetable-session" data-session-id={entry.sessionId ?? undefined} data-status={entry.status ?? undefined}>
      {body}
    </div>
  );
}

/** One day's closures and entries, in time order. */
export function DayEntries({ day, hrefFor, emptyText }: { day: TimetableDay; hrefFor: SessionHref; emptyText?: string }) {
  return (
    <div className="flex flex-col gap-2">
      {day.closures.map((c) => (
        <ClosureNote key={`${c.name}-${c.startDate}-${c.branchName ?? ""}`} closure={c} />
      ))}
      {day.entries.length === 0
        ? emptyText && <p className="text-sm text-muted-foreground">{emptyText}</p>
        : (
            <ul className="flex flex-col gap-2">
              {day.entries.map((e) => (
                <li key={e.key}>
                  <SessionCard entry={e} href={hrefFor(e)} />
                </li>
              ))}
            </ul>
          )}
    </div>
  );
}

/** Previous / this week / next links (`?week=` on `basePath`). */
export function WeekNav({ week, basePath }: { week: TimetableWeek; basePath: string }) {
  const t = useTranslations("timetable.week");
  const link = (monday: string | null, label: string, icon: ReactNode) =>
    monday ? (
      <Button asChild variant="outline" size="icon-touch">
        <Link href={`${basePath}${basePath.includes("?") ? "&" : "?"}week=${monday}`} aria-label={label} scroll={false}>
          {icon}
        </Link>
      </Button>
    ) : (
      <Button type="button" variant="outline" size="icon-touch" aria-label={label} disabled>
        {icon}
      </Button>
    );
  return (
    <nav aria-label={t("nav")} className="flex items-center justify-between gap-2" data-testid="timetable-week-nav">
      {link(week.previous, t("previous"), <ChevronLeftIcon aria-hidden />)}
      <div className="flex min-w-0 flex-col items-center text-center">
        <span className="text-sm font-medium tabular-nums" aria-live="polite" data-testid="timetable-week">
          {t("range", { range: formatDateRange(week.start, week.end) })}
        </span>
        {!week.isCurrent && (
          <Link href={basePath} className="inline-flex min-h-touch items-center text-sm text-primary-text underline underline-offset-4 md:min-h-0" scroll={false}>
            {t("current")}
          </Link>
        )}
      </div>
      {link(week.next, t("next"), <ChevronRightIcon aria-hidden />)}
    </nav>
  );
}

/** A week, Monday to Sunday: each day with its date, closures and entries (AC2). */
export function WeekDays({ days, today, hrefFor }: { days: TimetableDay[]; today: string; hrefFor: SessionHref }) {
  const t = useTranslations("timetable");
  return (
    <ol className="flex flex-col gap-4" data-testid="timetable-days">
      {days.map((day) => (
        <li key={day.date} className="flex flex-col gap-2" data-day={day.date} aria-current={day.date === today ? "date" : undefined}>
          <h2 className="flex items-center gap-2 text-base font-semibold">
            <span>
              {t(`weekday.${day.weekday}` as never)}, {formatDayMonth(day.date)}
            </span>
            {day.date === today && <Badge variant="default">{t("week.today")}</Badge>}
          </h2>
          <DayEntries day={day} hrefFor={hrefFor} emptyText={day.closures.length ? undefined : t("week.noSessions")} />
        </li>
      ))}
    </ol>
  );
}

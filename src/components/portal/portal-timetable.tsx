import { ArrowRightLeftIcon, CalendarClockIcon, CalendarPlusIcon, ChevronRightIcon, DoorOpenIcon, SchoolIcon, UserRoundIcon, UserRoundXIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { useTranslations } from "next-intl";
import { ChildSwitcher } from "@/components/shells/child-switcher";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { childHref } from "@/features/portal-timetable/selection";
import { hasChangeMark, type PortalSessionView } from "@/features/portal-timetable/format";
import type { PortalClassView, PortalTimetable } from "@/features/portal-timetable/service";
import { formatTimeRange } from "@/lib/format/date";
import { cn } from "@/lib/utils";

// Portal home timetable (issue #44): phone-first, one column. A parent with several children
// chooses one with the switcher (AC1); the child's current classes and next sessions (AC2),
// cancelled ones struck through with a badge. Parents are addressed as "Phụ huynh", a student
// as "bạn" (copy-guidelines "Forms of address", glossary Q10). Read-only (AC5). With the
// switcher shown the heading is plain "Lịch học" (the switcher's label names the child); a child
// in no class gets one empty state, without an empty sessions section under it.

type Ready = Extract<PortalTimetable, { status: "ok" }>;

export function PortalTimetableView({ data, upcoming }: { data: Ready; upcoming: number }) {
  const t = useTranslations("portalHome");
  const ts = useTranslations("portalSchedule");
  if (!data.child) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold">{ts("metaTitle")}</h1>
        <EmptyState icon={<UserRoundXIcon aria-hidden />} title={t("noChildren.title")} description={t("noChildren.body")} />
      </div>
    );
  }
  const self = data.kind === "student";
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-3">
        <h1 className="text-xl font-semibold break-words" data-testid="portal-home-title">
          {self ? ts("titleSelf") : data.showSwitcher ? ts("titleMany") : ts("titleChild", { name: data.child.fullName })}
        </h1>
        {data.showSwitcher && (
          <ChildSwitcher
            items={data.children.map((c) => ({ id: c.studentId, name: c.fullName }))}
            value={data.child.studentId}
          />
        )}
      </div>

      <section aria-labelledby="portal-classes" className="flex flex-col gap-3">
        <h2 id="portal-classes" className="text-lg font-semibold">
          {ts("classes.title")}
        </h2>
        {data.classes.length === 0 ? (
          <EmptyState
            icon={<SchoolIcon aria-hidden />}
            title={ts("classes.emptyTitle")}
            description={self ? ts("classes.emptySelf") : ts("classes.emptyChild")}
          />
        ) : (
          <ul className="flex flex-col gap-3">
            {data.classes.map((c) => (
              <ClassCard key={c.classId} item={c} />
            ))}
          </ul>
        )}
      </section>

      <Link
        href={childHref("/portal/attendance", data.child.studentId)}
        className="inline-flex min-h-touch items-center justify-between gap-2 rounded-lg border bg-card px-4 text-sm font-medium text-card-foreground hover:bg-accent"
        data-testid="portal-attendance-link"
      >
        {t("attendanceLink")}
        <ChevronRightIcon aria-hidden className="size-5 text-muted-foreground" />
      </Link>

      {data.classes.length > 0 && (
        <section aria-labelledby="portal-sessions" className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            <h2 id="portal-sessions" className="text-lg font-semibold">
              {ts("sessions.title")}
            </h2>
            <p className="text-sm text-muted-foreground">{ts("sessions.note", { count: upcoming })}</p>
          </div>
          {data.sessions.length === 0 ? (
            <EmptyState
              icon={<CalendarClockIcon aria-hidden />}
              title={ts("sessions.emptyTitle")}
              description={self ? ts("sessions.emptySelf") : ts("sessions.emptyChild")}
            />
          ) : (
            <ol className="flex flex-col gap-2">
              {data.sessions.map((s) => (
                <SessionItem key={s.id} item={s} />
              ))}
            </ol>
          )}
        </section>
      )}
    </div>
  );
}

function ClassCard({ item }: { item: PortalClassView }) {
  const t = useTranslations("portalHome");
  const ts = useTranslations("portalSchedule");
  // No teacher row when the name is null: the class has no teacher yet or the teacher has no
  // display name, and families never see a teacher's legal name (#218, migration 0035).
  const rows: [string, string][] = [
    [ts("classes.course"), item.courseName],
    [ts("classes.branch"), item.branchName],
    [ts("classes.room"), item.roomName ?? t("noRoom")],
    ...(item.teacherName ? [[ts("classes.teacher"), item.teacherName] as [string, string]] : []),
  ];
  return (
    <li className="flex flex-col gap-2 rounded-lg border bg-card p-4 text-card-foreground" data-testid="portal-class">
      <span className="font-semibold break-words">{item.className}</span>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </li>
  );
}

function SessionItem({ item }: { item: PortalSessionView }) {
  const t = useTranslations("portalHome");
  const ts = useTranslations("portalSchedule");
  const tw = useTranslations("timetable.weekday");
  return (
    <li
      className={cn(
        "flex min-h-touch flex-col gap-1 rounded-md border bg-card px-3 py-2 text-card-foreground",
        item.cancelled && "bg-muted/60 text-muted-foreground",
      )}
      data-testid="portal-session"
      data-cancelled={item.cancelled || undefined}
      data-makeup={item.makeup || undefined}
      data-moved={item.moved || undefined}
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="font-semibold">{ts("sessions.date", { weekday: tw(String(item.weekday)), date: item.date })}</span>
        <span className={cn("font-semibold tabular-nums", item.cancelled && "line-through")}>
          {formatTimeRange(item.startTime, item.endTime)}
        </span>
        {item.cancelled && <Badge variant="destructive">{ts("sessions.cancelled")}</Badge>}
        {item.moved && !item.cancelled && !item.originalStartTime && <Badge variant="warning">{ts("sessions.moved")}</Badge>}
        {item.makeup && <Badge variant="secondary">{ts("sessions.makeup")}</Badge>}
      </div>
      <span className="text-sm break-words">{item.className}</span>
      <span className="text-sm break-words text-muted-foreground">
        {[item.roomName ?? t("noRoom"), item.branchName].join(" · ")}
      </span>
      {item.teacherName && <span className="text-sm break-words text-muted-foreground">{ts("sessions.teacher", { name: item.teacherName })}</span>}
      {hasChangeMark(item) && <ChangeMarks item={item} />}
    </li>
  );
}

// #139 AC4: what differs from the plan, as text with an icon (never colour alone), one chip per change.
function ChangeMarks({ item }: { item: PortalSessionView }) {
  const t = useTranslations("portalSchedule.sessions.changes");
  const marks: { key: string; icon: ReactNode; text: string }[] = [];
  if (item.originalStartTime && item.originalDate) {
    marks.push({ key: "moved", icon: <ArrowRightLeftIcon aria-hidden className="size-3.5 shrink-0" />, text: t("movedFrom", { time: item.originalStartTime, date: item.originalDate }) });
  }
  if (item.added) {
    marks.push({ key: "added", icon: <CalendarPlusIcon aria-hidden className="size-3.5 shrink-0" />, text: t(item.added) });
  }
  if (item.roomChanged) marks.push({ key: "room", icon: <DoorOpenIcon aria-hidden className="size-3.5 shrink-0" />, text: t("room") });
  if (item.substitute) marks.push({ key: "substitute", icon: <UserRoundIcon aria-hidden className="size-3.5 shrink-0" />, text: t("substitute") });
  return (
    <ul aria-label={t("label")} className="flex flex-wrap gap-1" data-testid="portal-session-changes">
      {marks.map((m) => (
        <li
          key={m.key}
          data-change={m.key}
          className="inline-flex items-center gap-1 rounded-md border border-warning/40 bg-warning/10 px-2 py-0.5 text-xs max-sm:text-sm font-medium break-words text-foreground"
        >
          {m.icon}
          {m.text}
        </li>
      ))}
    </ul>
  );
}

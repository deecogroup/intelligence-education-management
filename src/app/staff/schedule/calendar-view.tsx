"use client";

import { CalendarOffIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { WeekNav } from "@/components/timetable/timetable";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { isoWeekday } from "@/features/classes/plan";
import type { ClassSessionView } from "@/features/classes/service";
import { CALENDAR_VIEWS, dayList, itemsByDay, type CalendarBookingItem, type CalendarItem, type CalendarRow, type CalendarSessionItem, type CalendarView, type WeeklyCalendar } from "@/features/schedule/calendar-rules";
import type { TimetableWeek } from "@/features/teachers/week";
import { formatDate, formatDayMonth, formatTimeRange, isAllDay } from "@/lib/format/date";
import { cn } from "@/lib/utils";
import { SessionEditor, type SessionEditorOptions, type SessionEditorTarget } from "../classes/[classId]/session-editor";

type Editor = { teachers: { id: string; fullName: string }[]; rooms: { id: string; name: string }[] } | null;

const BUTTON_ITEM =
  "flex min-h-touch w-full flex-col items-start gap-0.5 rounded-md border px-2 py-1.5 text-left text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:min-h-0";
// A teacher's approved leave at this branch (#375): warm and solid, so it reads differently from the grey dashed "Bận".
const LEAVE_ITEM = "flex w-full flex-col items-start gap-0.5 rounded-md border border-warning/50 bg-warning/10 px-2 py-1.5 text-left text-xs text-foreground";
const BUSY_ITEM = "flex w-full flex-col items-start gap-0.5 rounded-md border border-dashed bg-muted px-2 py-1.5 text-left text-xs text-muted-foreground";

/** What the session editor (#101) takes: only a session that can still change (taught, cancelled and attendance lock it). */
const editable = (s: CalendarSessionItem) => (s.status === "scheduled" || s.status === "moved") && !s.hasAttendance;

const asSessionView = (s: CalendarSessionItem): ClassSessionView => ({
  id: s.id,
  sequenceNo: s.sequenceNo,
  date: s.date,
  weekday: s.weekday,
  startTime: s.startTime,
  endTime: s.endTime,
  roomName: s.roomName,
  teacherName: s.teacherName,
  substituteName: s.substituteName,
  roomId: s.roomId,
  teacherId: s.teacherId,
  version: s.version,
  status: s.status,
  lessonNumber: null,
  lessonTitle: null,
  hasAttendance: s.hasAttendance,
  clashFlagged: false,
});

/**
 * Weekly calendar of one branch: a lines-by-days grid from md up and a day-by-day list on phones
 * (both render, one hidden by CSS). Read only; a click on a session opens the session editor for
 * planners (when it can still change) and a read-only detail for everyone else.
 */
export function WeeklyCalendarView({
  calendar,
  branches,
  week,
  editor,
}: {
  calendar: WeeklyCalendar;
  branches: { id: string; name: string }[];
  week: TimetableWeek;
  editor: Editor;
}) {
  const t = useTranslations("weeklyCalendar");
  const tw = useTranslations("timetable.weekday");
  const [detail, setDetail] = useState<CalendarSessionItem | CalendarBookingItem | null>(null);
  const [target, setTarget] = useState<{ classId: string; target: SessionEditorTarget } | null>(null);
  const closed = new Set(calendar.closedDays);
  const base = `/staff/schedule?branch=${calendar.branchId}&view=${calendar.view}`;
  const labelOf = (row: CalendarRow) => (row.id === "none" ? t(`noLine.${calendar.view}` as never) : row.label);
  const options: SessionEditorOptions | null = editor ? { teachers: editor.teachers, rooms: editor.rooms, classTeacherId: null, classRoomId: null } : null;

  const open = (item: CalendarSessionItem | CalendarBookingItem) => {
    if (item.kind === "session" && options && calendar.canPlan && editable(item)) setTarget({ classId: item.classId, target: { kind: "move", session: asSessionView(item) } });
    else setDetail(item);
  };

  const sessionText = (s: CalendarSessionItem, row: CalendarRow) => {
    const teacher = s.substituteName ? t("substituteLine", { name: s.substituteName }) : s.teacherName;
    const parts =
      calendar.view === "room"
        ? [teacher]
        : calendar.view === "teacher"
          ? [s.roomName ?? t("noRoom")]
          : [s.roomName ?? t("noRoom"), teacher];
    // The line already names the class (class view), the room (room view) or the teacher (teacher view).
    return { title: calendar.view === "class" ? row.sublabel ?? s.classCode : `${s.classCode} · ${s.className}`, sub: parts.filter(Boolean).join(" · ") };
  };

  const itemButton = (row: CalendarRow, item: CalendarItem, phone: boolean) => {
    const when = <span className="font-medium tabular-nums">{(item.kind === "leave" || item.kind === "busy") && isAllDay(item.startTime, item.endTime) ? t("allDay") : formatTimeRange(item.startTime, item.endTime)}</span>;
    const phoneLine = phone ? <span className="text-muted-foreground">{labelOf(row)}</span> : null;
    if (item.kind === "busy") {
      return (
        <div className={BUSY_ITEM} data-testid="calendar-busy" data-item-kind="busy">
          {when}
          <span>{t("busy")}</span>
          {phoneLine}
        </div>
      );
    }
    if (item.kind === "leave") {
      return (
        <div className={LEAVE_ITEM} data-testid="calendar-leave" data-item-kind="leave">
          {when}
          <span>{t("leave")}</span>
          {phoneLine}
        </div>
      );
    }
    if (item.kind === "booking") {
      return (
        <button type="button" className={cn(BUTTON_ITEM, "border-dashed")} onClick={() => open(item)} data-testid="calendar-item" data-item-kind="booking" data-item-id={item.id}>
          {when}
          <span>{t("bookingLabel", { purpose: t(`purpose.${item.purpose}` as never), count: item.peopleCount })}</span>
          {calendar.view === "teacher" && item.roomName && <span className="text-muted-foreground">{item.roomName}</span>}
          {phoneLine}
        </button>
      );
    }
    const text = sessionText(item, row);
    return (
      <button
        type="button"
        className={cn(BUTTON_ITEM, item.status === "cancelled" && "text-muted-foreground")}
        onClick={() => open(item)}
        data-testid="calendar-item"
        data-item-kind="session"
        data-item-id={item.id}
        data-status={item.status}
      >
        {when}
        <span className={cn("font-medium break-words", item.status === "cancelled" && "line-through")}>{text.title}</span>
        {text.sub && <span className="break-words text-muted-foreground">{text.sub}</span>}
        {item.status === "cancelled" && <Badge variant="outline">{t("status.cancelled")}</Badge>}
        {item.status === "moved" && <Badge variant="outline">{t("status.moved")}</Badge>}
        {phoneLine}
      </button>
    );
  };

  const switcher = (
    <div className="flex flex-col gap-4 md:flex-row md:flex-wrap md:items-center md:gap-6">
      {branches.length > 1 && (
        <nav aria-label={t("branch")} className="flex flex-wrap gap-2">
          {branches.map((b) => (
            <Link key={b.id} href={`/staff/schedule?branch=${b.id}&view=${calendar.view}&week=${week.start}`} aria-current={b.id === calendar.branchId ? "page" : undefined} className={chip(b.id === calendar.branchId)}>
              {b.name}
            </Link>
          ))}
        </nav>
      )}
      <nav aria-label={t("viewLabel")} className={cn("flex flex-wrap gap-2", branches.length > 1 && "border-t pt-4 md:border-t-0 md:border-l md:pt-0 md:pl-6")} data-testid="calendar-views">
        {CALENDAR_VIEWS.map((v: CalendarView) => (
          <Link key={v} href={`/staff/schedule?branch=${calendar.branchId}&view=${v}&week=${week.start}`} aria-current={v === calendar.view ? "page" : undefined} className={chip(v === calendar.view)} data-view={v}>
            {t(`views.${v}`)}
          </Link>
        ))}
      </nav>
    </div>
  );

  const range = `${formatDate(week.start)} – ${formatDate(week.end)}`;
  const empty = calendar.rows.length === 0;
  const lineHeader = t(`lineHeader.${calendar.view}` as never);
  const list = dayList(calendar.rows, week.days);

  return (
    <div className="flex flex-col gap-4">
      {switcher}
      <WeekNav week={week} basePath={base} />
      {!calendar.canPlan && <p className="text-sm text-muted-foreground">{t("readOnly")}</p>}
      {calendar.view === "teacher" && <p className="text-sm text-muted-foreground" data-testid="calendar-busy-note">{t(calendar.showsAbsence ? "busyNote" : "busyNoteSameBranch")}</p>}
      {empty ? (
        <EmptyState title={t(`empty.${calendar.view}.title` as never)} description={t("empty.body")} />
      ) : (
        <>
          {/* Desktop: lines by days. */}
          <div className="hidden overflow-x-auto md:block" data-testid="calendar-grid">
            <table className="w-full min-w-[56rem] table-fixed border-collapse text-sm">
              <caption className="sr-only">{t("caption", { view: t(`views.${calendar.view}`), range })}</caption>
              <thead>
                <tr>
                  <th scope="col" className="w-36 border-b p-2 text-left font-medium">
                    {lineHeader}
                  </th>
                  {week.days.map((d) => (
                    <th key={d} scope="col" className={cn("border-b p-2 text-left font-medium", d === week.today && "bg-accent/40")} aria-current={d === week.today ? "date" : undefined} data-day={d}>
                      <span className="block">{tw(String(isoWeekday(d)) as never)}</span>
                      <span className="block text-xs font-normal tabular-nums text-muted-foreground">{formatDayMonth(d)}</span>
                      {closed.has(d) && (
                        <Badge variant="warning" className="mt-1" data-testid="calendar-closed">
                          {t("closedDay")}
                        </Badge>
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {calendar.rows.map((row) => {
                  const byDay = itemsByDay(row.items, week.days);
                  return (
                    <tr key={row.id} data-line={row.id}>
                      <th scope="row" className="border-b p-2 text-left align-top font-medium">
                        <span className="block break-words">{labelOf(row)}</span>
                        {row.sublabel && <span className="block text-xs font-normal text-muted-foreground">{row.sublabel}</span>}
                      </th>
                      {week.days.map((d) => (
                        <td key={d} className={cn("border-b p-1 align-top", closed.has(d) && "bg-warning/10")}>
                          <div className="flex flex-col gap-1">
                            {(byDay.get(d) ?? []).map((it) => (
                              <div key={`${it.kind}-${it.id}`}>{itemButton(row, it, false)}</div>
                            ))}
                          </div>
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Phone: one list per day. */}
          <ol className="flex flex-col gap-4 md:hidden" data-testid="calendar-list">
            {list.map(({ date, entries }) => (
              <li key={date} className="flex flex-col gap-2" data-day={date} aria-current={date === week.today ? "date" : undefined}>
                <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
                  <span>{tw(String(isoWeekday(date)) as never)}</span>
                  <span className="tabular-nums text-muted-foreground">{formatDayMonth(date)}</span>
                  {date === week.today && <Badge variant="outline">{t("today")}</Badge>}
                </h2>
                {closed.has(date) && (
                  <p className="flex items-start gap-2 rounded-md bg-warning/15 px-3 py-2 text-sm" data-testid="calendar-closed">
                    <CalendarOffIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                    {t("closedDay")}
                  </p>
                )}
                {entries.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("noItemsDay")}</p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {entries.map(({ row, item }) => (
                      <li key={`${item.kind}-${item.id}`}>{itemButton(row, item, true)}</li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ol>
        </>
      )}

      <Dialog open={detail !== null} onOpenChange={(o) => !o && setDetail(null)}>
        {detail && <Details item={detail} onClose={() => setDetail(null)} canPlan={calendar.canPlan} flagOn={options !== null} />}
      </Dialog>
      {options && <SessionEditor classId={target?.classId ?? ""} target={target?.target ?? null} options={options} timeZone={calendar.timeZone} onClose={() => setTarget(null)} />}
    </div>
  );
}

const chip = (active: boolean) => cn("inline-flex min-h-touch items-center rounded-md border px-3 text-sm md:min-h-9", active ? "border-primary bg-primary text-primary-foreground" : "hover:bg-accent");

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
      <dt className="w-40 shrink-0 text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

/** Read-only detail of a session or a booking (HR, accountants, and sessions the editor cannot change). */
function Details({ item, onClose, canPlan, flagOn }: { item: CalendarSessionItem | CalendarBookingItem; onClose: () => void; canPlan: boolean; flagOn: boolean }) {
  const t = useTranslations("weeklyCalendar.details");
  const tc = useTranslations("weeklyCalendar");
  const tw = useTranslations("timetable.weekday");
  const ts = useTranslations("classes.sessionStatus");
  const when = `${tw(String(isoWeekday(item.date)) as never)}, ${formatDate(item.date)} · ${formatTimeRange(item.startTime, item.endTime)}`;
  return (
    <DialogContent data-testid="calendar-detail">
      <DialogHeader>
        <DialogTitle>{item.kind === "session" ? t("sessionTitle", { code: item.classCode }) : t("bookingTitle")}</DialogTitle>
        <DialogDescription>{item.kind === "session" ? t("sessionDescription") : t("bookingDescription")}</DialogDescription>
      </DialogHeader>
      <dl className="flex flex-col gap-2 text-sm">
        {item.kind === "session" ? (
          <>
            <Row label={t("class")}>{item.className}</Row>
            <Row label={t("time")}>{when}</Row>
            <Row label={t("room")}>{item.roomName ?? tc("noRoom")}</Row>
            <Row label={t("teacher")}>{item.teacherName ?? t("none")}</Row>
            <Row label={t("substitute")}>{item.substituteName ?? t("none")}</Row>
            <Row label={t("status")}>{ts(item.status)}</Row>
          </>
        ) : (
          <>
            <Row label={t("purpose")}>{tc(`purpose.${item.purpose}` as never)}</Row>
            <Row label={t("time")}>{when}</Row>
            <Row label={t("room")}>{item.roomName ?? tc("noRoom")}</Row>
            <Row label={t("people")}>{item.peopleCount}</Row>
            <Row label={t("teacher")}>{item.teacherName ?? t("none")}</Row>
          </>
        )}
      </dl>
      {item.kind === "session" && canPlan && flagOn && !(item.status === "scheduled" || item.status === "moved") && <p className="text-sm text-muted-foreground">{t("locked")}</p>}
      {item.kind === "session" && canPlan && flagOn && item.hasAttendance && (item.status === "scheduled" || item.status === "moved") && <p className="text-sm text-muted-foreground">{t("lockedAttendance")}</p>}
      <DialogFooter>
        {item.kind === "session" ? (
          <Button asChild variant="outline">
            <Link href={`/staff/classes/${item.classId}`}>{t("openClass")}</Link>
          </Button>
        ) : (
          <Button asChild variant="outline">
            <Link href="/staff/rooms/calendar">{t("openRoomCalendar")}</Link>
          </Button>
        )}
        <Button type="button" onClick={onClose}>
          {t("close")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

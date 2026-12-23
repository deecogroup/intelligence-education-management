"use client";

import { ArrowLeftIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { formatPattern } from "@/features/classes/pattern";
import { addDays, initialWeek } from "@/features/classes/plan";
import type { ClassRoster } from "@/features/classes/roster";
import type { ClassDetail, ClassSessionView } from "@/features/classes/service";
import type { ClassSessionStatus, ClassStatus } from "@/db/schema";
import { formatDate, formatDateRange, formatDayMonth, formatTimeRange } from "@/lib/format/date";
import { CLASS_CHANGE_HISTORY_LIMIT } from "@/features/classes/history-limit";
import type { ClassChangeHistoryItem } from "@/features/classes/session-changes";
import { toLocal } from "@/features/classes/plan";
import { FlagClearDialog, FlagProblems, type FlagClearOptions } from "./flag-clear";
import { RelinkLessonsButton } from "./relink-lessons-button";
import type { WaitingList } from "@/features/waiting-list/types";
import { RosterTab } from "./roster-tab";
import { WaitingTab, type OpeningOptions } from "./waiting-tab";
import { NextLevelTab, type NextLevelOptions } from "./next-level-tab";
import type { NextLevelView } from "@/features/next-level/types";
import { SessionEditor, type SessionEditorOptions, type SessionEditorTarget } from "./session-editor";

const CLASS_STATUS_VARIANT: Record<ClassStatus, "secondary" | "success" | "outline"> = {
  planned: "secondary",
  open: "success",
  finished: "outline",
  cancelled: "outline",
};
const SESSION_STATUS_VARIANT: Record<ClassSessionStatus, "secondary" | "success" | "outline"> = {
  scheduled: "secondary",
  taught: "success",
  moved: "outline",
  cancelled: "outline",
};
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;

// Class detail (issue #38 AC6): summary, then two tabs: the sessions (a weekly calendar from md
// up and the session list, a table on desktop, cards on phones; read-only for everyone) and the
// roster (issue #39, ./roster-tab.tsx; not shown to HR, `roster` null).
export function ClassDetailView({
  detail,
  branchName,
  isTeacher,
  roster,
  tab,
  sessionEditor,
  history,
  assessments,
  flagClear,
  canMove,
  waiting,
  nextLevel,
}: {
  detail: ClassDetail;
  /** Moving a student to another class (#144) is on: the roster rows offer "Chuyển lớp". */
  canMove?: boolean;
  /** The waiting list tab (#145, FEATURE_WAITING_LISTS, owner / branch manager / sales): the list and, for the manager of an unscheduled class, the opening dialog's choices. Null: no tab. */
  waiting?: { list: WaitingList | null; opening: OpeningOptions | null } | null;
  /** The "Lên trình độ" tab (#146, FEATURE_NEXT_LEVEL, owner / branch manager / sales): the proposal and the form's choices. Null: no tab. */
  nextLevel?: { view: NextLevelView | null; options: NextLevelOptions | null } | null;
  branchName: string | null;
  isTeacher: boolean;
  roster: ClassRoster | null;
  tab: "sessions" | "roster" | "assessments" | "waiting" | "next-level";
  /** The class's tests tab (#173) is offered: every role that reads tests, HR not. */
  assessments?: boolean;
  /** Planners of the class's branch, with the feature on (#101): the choices of the session editor. */
  sessionEditor?: SessionEditorOptions | null;
  /** The class's schedule change history (#101), for the same planners. */
  history?: ClassChangeHistoryItem[] | null;
  /** Closure re-plan (#102): the problems of the flagged sessions and the "Đã xử lý" action, for planners with the feature on. */
  flagClear?: FlagClearOptions | null;
}) {
  const t = useTranslations("classes");
  const [target, setTarget] = useState<SessionEditorTarget | null>(null);
  const [clearing, setClearing] = useState<ClassSessionView | null>(null);
  const { cls, sessions, today } = detail;
  const weekdayShort = (d: number) => t(`weekdayShort.${d}` as never);
  const flaggedCount = sessions.filter((s) => s.clashFlagged).length;
  const limit = cls.roomCapacity !== null ? Math.min(cls.maxStudents, cls.roomCapacity) : cls.maxStudents;

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link
          href="/staff/classes"
          className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground md:min-h-0"
        >
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("detail.back")}
        </Link>
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold lg:text-2xl">{cls.code}</h1>
          <Badge variant={CLASS_STATUS_VARIANT[cls.status]}>{t(`status.${cls.status}`)}</Badge>
          {flaggedCount > 0 && (
            <Badge variant="warning" data-testid="class-flagged-badge" aria-label={t("flag.badgeLabel", { count: flaggedCount })}>
              {t("flag.badge", { count: flaggedCount })}
            </Badge>
          )}
        </div>
        <p className="text-sm text-muted-foreground">{cls.name}</p>
        <p className="text-sm text-muted-foreground" data-testid="class-detail-note">
          {isTeacher
            ? t("detail.teacherNote")
            : cls.canEdit
              ? t.rich("detail.editHint", {
                  link: (chunks) => (
                    <Link href="/staff/classes" className="text-primary underline underline-offset-4">
                      {chunks}
                    </Link>
                  ),
                })
              : t("detail.readOnly")}
        </p>
      </div>

      {flaggedCount > 0 && (
        <p className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" role="note" data-testid="class-flagged-note">
          {t("flag.banner", { count: flaggedCount })}
        </p>
      )}

      <Section title={t("detail.summary")} testId="class-summary">
        <dl className="grid grid-cols-2 gap-x-6 gap-y-3 text-sm lg:grid-cols-4">
          <Field label={t("detail.branch")} value={branchName ?? "—"} />
          <Field label={t("detail.course")} value={cls.courseName} />
          <Field label={t("detail.teacher")} value={cls.teacherName ?? (cls.unscheduled ? t("unscheduled") : "—")} />
          <Field label={t("detail.room")} value={cls.roomName ?? (cls.unscheduled ? t("unscheduled") : "—")} />
          <Field label={t("detail.pattern")} value={cls.slots.length ? formatPattern(cls.slots, weekdayShort) : "—"} />
          <Field label={t("detail.startDate")} value={formatDate(cls.startDate)} />
          <Field label={t("detail.plannedEnd")} value={cls.plannedEndDate ? formatDate(cls.plannedEndDate) : t("detail.plannedEndEmpty")} testId="class-planned-end" />
          <Field label={t("detail.sessionCount")} value={t("detail.sessionCountValue", { count: sessions.length })} testId="class-session-count" />
          <Field label={t("detail.size")} value={t("sizeValue", { count: cls.studentCount, max: limit })} />
        </dl>
      </Section>

      {(roster || assessments || waiting || nextLevel) && (
        <ClassTabs
          classId={cls.id}
          tab={tab}
          tabs={["sessions", ...(roster ? (["roster"] as const) : []), ...(waiting ? (["waiting"] as const) : []), ...(nextLevel ? (["next-level"] as const) : []), ...(assessments ? (["assessments"] as const) : [])]}
        />
      )}

      {tab === "next-level" && nextLevel?.view ? (
        <NextLevelTab view={nextLevel.view} options={nextLevel.options} />
      ) : tab === "waiting" && waiting?.list ? (
        <WaitingTab cls={cls} list={waiting.list} roster={roster} opening={waiting.opening} timeZone={detail.timeZone} />
      ) : tab === "roster" && roster ? (
        <RosterTab cls={cls} roster={roster} today={today} canMove={canMove} />
      ) : sessions.length === 0 ? (
        <>
        <EmptyState
          title={cls.unscheduled ? t("detail.sessions.emptyUnscheduled") : t("detail.sessions.empty")}
          description={cls.unscheduled ? t("detail.sessions.emptyUnscheduledBody") : isTeacher ? t("detail.sessions.emptyTeacher") : t("detail.sessions.emptyBody")}
          action={
            sessionEditor && !cls.unscheduled ? (
              <Button type="button" onClick={() => setTarget({ kind: "add" })} data-testid="add-session">
                {t("sessionEditor.add")}
              </Button>
            ) : undefined
          }
        />
        {sessionEditor && history && <ChangeHistory history={history} sessions={sessions} timeZone={detail.timeZone} />}
        {sessionEditor && !cls.unscheduled && <SessionEditor classId={cls.id} target={target} options={sessionEditor} timeZone={detail.timeZone} onClose={() => setTarget(null)} />}
        </>
      ) : (
        <>
          <WeekCalendar sessions={sessions} today={today} />
          <SessionList
            classId={cls.id}
            sessions={sessions}
            today={today}
            classTeacherName={cls.teacherName}
            canRelink={cls.canEdit && !isTeacher}
            canChange={!!sessionEditor}
            onChange={setTarget}
            flagClear={flagClear ?? null}
            onClear={setClearing}
          />
          {sessionEditor && history && <ChangeHistory history={history} sessions={sessions} timeZone={detail.timeZone} />}
          {clearing && flagClear && <FlagClearDialog key={clearing.id} session={clearing} options={flagClear} onClose={() => setClearing(null)} />}
          {sessionEditor && <SessionEditor classId={cls.id} target={target} options={sessionEditor} timeZone={detail.timeZone} onClose={() => setTarget(null)} />}
        </>
      )}
    </div>
  );
}

/**
 * Where to scroll the tab bar so the current tab is in view: `null` when the bar does not scroll or
 * the tab is already fully visible (so a position the user chose is never overridden), otherwise the
 * offset that centres the tab.
 */
export function tabScrollLeft(m: { scrollLeft: number; clientWidth: number; scrollWidth: number; offsetLeft: number; offsetWidth: number }): number | null {
  if (m.scrollWidth <= m.clientWidth) return null;
  if (m.offsetLeft >= m.scrollLeft && m.offsetLeft + m.offsetWidth <= m.scrollLeft + m.clientWidth) return null;
  return m.offsetLeft - (m.clientWidth - m.offsetWidth) / 2;
}

/** Phones only, and never over a page that has already been scrolled (by the user or a click). */
export function shouldScrollToNext(scrollY: number, isPhone: boolean): boolean {
  return isPhone && scrollY === 0;
}

/**
 * Same rule as the effect, as an inline script for the first, full-document load (before hydration).
 * The script follows the list, so without a marked card in the document there is nothing to wait for.
 * `window.__nextSessionScroll` hands over to the effect: `true` when scrolled, or the observer still
 * waiting for a streamed card to be shown, which the effect disconnects.
 */
export const NEXT_SESSION_SCROLL_SCRIPT =
  "(function(){var w=window,e=document.querySelector('[data-next]');if(!e||w.innerWidth>767||w.scrollY!==0)return;function go(){if(!e.getClientRects().length)return false;e.scrollIntoView({block:'center'});w.__nextSessionScroll=true;return true}if(go())return;var o=w.__nextSessionScroll=new MutationObserver(function(){if(w.scrollY!==0||go())o.disconnect()});o.observe(document.documentElement,{childList:true,subtree:true})})()";

type ClassTab = "sessions" | "roster" | "assessments" | "waiting" | "next-level";
/**
 * Sessions | roster | tests, as links (`?tab=roster`; the tests tab is its own page,
 * `/staff/classes/:id/assessments`, #173), so each tab has its own URL.
 */
export function ClassTabs({ classId, tab, tabs }: { classId: string; tab: ClassTab; tabs: ClassTab[] }) {
  const t = useTranslations("classes");
  const nav = useRef<HTMLElement>(null);
  // Four tabs do not fit a phone: the bar scrolls sideways and opens with the current tab in view.
  useEffect(() => {
    const el = nav.current;
    const current = el?.querySelector<HTMLElement>("[aria-current=page]");
    if (!el || !current) return;
    const next = tabScrollLeft({ scrollLeft: el.scrollLeft, clientWidth: el.clientWidth, scrollWidth: el.scrollWidth, offsetLeft: current.offsetLeft, offsetWidth: current.offsetWidth });
    if (next !== null) el.scrollLeft = next;
  }, [tab]);
  const item = (key: ClassTab, href: string) => (
    <Link
      key={key}
      href={href}
      scroll={false}
      aria-current={tab === key ? "page" : undefined}
      className={`inline-flex min-h-touch shrink-0 flex-1 items-center justify-center whitespace-nowrap rounded-sm px-3 text-sm font-medium outline-none md:px-4 focus-visible:ring-2 focus-visible:ring-ring md:h-9 md:min-h-0 md:flex-none ${
        tab === key ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground"
      }`}
    >
      {t(`detail.tabs.${key}`)}
    </Link>
  );
  return (
    <nav ref={nav} aria-label={t("detail.tabs.label")} className="relative flex gap-1 self-stretch overflow-x-auto rounded-md bg-muted p-1 md:self-start" data-testid="class-tabs">
      {tabs.map((k) => item(k, k === "sessions" ? `/staff/classes/${classId}` : k === "assessments" ? `/staff/classes/${classId}/assessments` : `/staff/classes/${classId}?tab=${k}`))}
    </nav>
  );
}

function Section({ title, testId, className, actions, children }: { title: string; testId: string; className?: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <Card className={className} data-testid={testId}>
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <CardTitle>
          <h2 className="text-base font-semibold">{title}</h2>
        </CardTitle>
        {actions}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function Field({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="tabular-nums" data-testid={testId}>
        {value}
      </dd>
    </div>
  );
}

/** The first session from today on that is still to be taught (not taught, not cancelled). */
function nextSessionId(sessions: ClassSessionView[], today: string): string | null {
  return sessions.find((s) => s.date >= today && (s.status === "scheduled" || s.status === "moved"))?.id ?? null;
}

/** Cancelled sessions: muted, date and time struck through (moved ones keep the normal style). */
const cancelledText = (s: ClassSessionView) => (s.status === "cancelled" ? "line-through" : "");

function useTeacherText() {
  const t = useTranslations("classes");
  return (s: ClassSessionView) =>
    s.substituteName ? t("detail.sessions.substitute", { substitute: s.substituteName, teacher: s.teacherName ?? "—" }) : (s.teacherName ?? "—");
}

/** One week of the class, Monday to Sunday (desktop; hidden below md, where the list is enough). */
function WeekCalendar({ sessions, today }: { sessions: ClassSessionView[]; today: string }) {
  const t = useTranslations("classes");
  const dates = sessions.map((s) => s.date);
  const firstWeek = initialWeek(dates, dates[0])!;
  const lastWeek = initialWeek(dates, dates[dates.length - 1])!;
  const [monday, setMonday] = useState(() => initialWeek(dates, today)!);
  const sunday = addDays(monday, 6);
  const days = WEEKDAYS.map((d) => addDays(monday, d - 1));
  const byDay = new Map<string, ClassSessionView[]>();
  for (const s of sessions) if (s.date >= monday && s.date <= sunday) byDay.set(s.date, [...(byDay.get(s.date) ?? []), s]);
  const range = formatDateRange(monday, sunday);

  return (
    <Section
      title={t("detail.calendar.title")}
      testId="class-calendar"
      className="hidden md:block"
      actions={
        <div className="flex items-center gap-2">
          <Button type="button" variant="outline" size="icon-touch" aria-label={t("detail.calendar.previous")} disabled={monday <= firstWeek} onClick={() => setMonday(addDays(monday, -7))}>
            <ChevronLeftIcon aria-hidden />
          </Button>
          <span className="min-w-44 text-center text-sm tabular-nums" aria-live="polite" data-testid="class-calendar-week">
            {t("detail.calendar.week", { range })}
          </span>
          <Button type="button" variant="outline" size="icon-touch" aria-label={t("detail.calendar.next")} disabled={monday >= lastWeek} onClick={() => setMonday(addDays(monday, 7))}>
            <ChevronRightIcon aria-hidden />
          </Button>
        </div>
      }
    >
      <ol className="grid grid-cols-7 gap-2" aria-label={t("detail.calendar.week", { range })}>
        {days.map((day, i) => {
          const items = byDay.get(day) ?? [];
          return (
            <li
              key={day}
              className={`flex min-h-32 flex-col gap-2 rounded-md border p-2 ${day === today ? "border-primary" : ""}`}
              data-calendar-day={day}
              aria-current={day === today ? "date" : undefined}
            >
              <span className={`text-xs font-medium tabular-nums ${day === today ? "text-primary" : "text-muted-foreground"}`}>
                {t(`weekdayShort.${i + 1}` as never)} {formatDayMonth(day)}
                {day === today && <span className="sr-only"> ({t("detail.calendar.today")})</span>}
              </span>
              {items.length === 0 ? (
                <span className="sr-only">{t("detail.calendar.noSessions")}</span>
              ) : (
                items.map((s) => (
                  <div
                    key={s.id}
                    className={`flex flex-col gap-1 rounded-sm p-2 text-xs ${s.status === "cancelled" ? "border border-dashed text-muted-foreground" : "bg-muted"}`}
                    data-calendar-session={s.sequenceNo}
                  >
                    <span className="font-medium">{t("detail.calendar.session", { n: s.sequenceNo })}</span>
                    <span className={`tabular-nums ${cancelledText(s)}`}>{formatTimeRange(s.startTime, s.endTime)}</span>
                    {s.roomName && <span className="text-muted-foreground">{s.roomName}</span>}
                    <Badge variant={SESSION_STATUS_VARIANT[s.status]} className="self-start">
                      {t(`sessionStatus.${s.status}`)}
                    </Badge>
                  </div>
                ))
              )}
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

/** All sessions in date order: a table from md up, cards on phones. */
function SessionList({
  classId,
  sessions,
  today,
  classTeacherName,
  canRelink,
  canChange,
  onChange,
  flagClear,
  onClear,
}: {
  classId: string;
  sessions: ClassSessionView[];
  today: string;
  classTeacherName: string | null;
  /** Planners of the class's branch: the re-link action (#99 AC2). */
  canRelink: boolean;
  /** Planners with the feature on: move, cancel and add a session (#101). */
  canChange: boolean;
  onChange: (target: SessionEditorTarget) => void;
  flagClear: FlagClearOptions | null;
  onClear: (session: ClassSessionView) => void;
}) {
  const ts = useTranslations("classes.sessionEditor");
  const t = useTranslations("classes");
  const teacherText = useTeacherText();
  const nextId = nextSessionId(sessions, today);
  const nextCard = useRef<HTMLLIElement>(null);
  // Phones: bring the next session into view on load (the cards are a long list). A full load was
  // already scrolled by the inline script before hydration (it would race clicks if done here); only
  // a client-side navigation, where inline scripts do not run, scrolls here.
  useEffect(() => {
    const w = window as unknown as { __nextSessionScroll?: true | MutationObserver };
    const handover = w.__nextSessionScroll;
    delete w.__nextSessionScroll;
    if (handover === true) return;
    handover?.disconnect();
    if (nextCard.current && shouldScrollToNext(window.scrollY, window.matchMedia("(max-width: 767px)").matches)) nextCard.current.scrollIntoView({ block: "center" });
  }, []);
  // The teacher line on a card only when the session is not simply the class teacher's.
  const otherTeacher = (s: ClassSessionView) => s.substituteName !== null || s.teacherName !== classTeacherName;
  // #99: the syllabus lesson planned for the session; "—" when none (cancelled, past the last lesson, no syllabus).
  const lessonText = (s: ClassSessionView) =>
    s.lessonNumber !== null ? t("detail.sessions.lessonValue", { n: s.lessonNumber, title: s.lessonTitle ?? "" }) : "—";
  // #102: a session created or put back by a closure re-plan although it clashes: the problems and "Đã xử lý".
  const flag = (s: ClassSessionView) =>
    s.clashFlagged ? (
      <div className="flex flex-col items-start gap-1" data-flagged-session={s.sequenceNo}>
        <Badge variant="warning">{t("flag.sessionBadge")}</Badge>
        {flagClear && <FlagProblems problems={flagClear.problems[s.id] ?? []} />}
        {flagClear && (
          <Button type="button" variant="outline" size="sm" className="min-h-touch md:min-h-0" aria-label={t("flag.clearLabel", { n: s.sequenceNo })} onClick={() => onClear(s)} data-clear-flag={s.sequenceNo}>
            {t("flag.clear")}
          </Button>
        )}
      </div>
    ) : null;
  const status = (s: ClassSessionView) => (
    <div className="flex flex-col items-start gap-1">
      <Badge variant={SESSION_STATUS_VARIANT[s.status]}>{t(`sessionStatus.${s.status}`)}</Badge>
      {flag(s)}
    </div>
  );
  // A session's attendance (issue #41): read-only or correctable there, depending on the role.
  const attendanceLink = (s: ClassSessionView, card = false) =>
    s.status === "cancelled" ? null : (
      <Link
        href={`/staff/classes/${classId}/sessions/${s.id}`}
        aria-label={t("detail.sessions.attendanceLabel", { n: s.sequenceNo })}
        className={`text-primary-text underline-offset-4 hover:underline ${card ? "inline-flex min-h-touch items-center self-start font-medium" : ""}`}
        data-attendance-link={s.sequenceNo}
      >
        {t("detail.sessions.attendanceOpen")}
      </Link>
    );
  // Taught and cancelled sessions have no move or cancel (AC4); one with attendance is locked too.
  const changeButtons = (s: ClassSessionView, card = false) => {
    if (!canChange || (s.status !== "scheduled" && s.status !== "moved")) return null;
    if (s.hasAttendance) return <span className="text-xs text-muted-foreground">{ts("locked")}</span>;
    const size = card ? "min-h-touch md:min-h-0" : "";
    return (
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" className={size} aria-label={ts("moveLabel", { n: s.sequenceNo })} onClick={() => onChange({ kind: "move", session: s })} data-move-session={s.sequenceNo}>
          {ts("move")}
        </Button>
        <Button type="button" variant="outline" size="sm" className={size} aria-label={ts("cancelLabel", { n: s.sequenceNo })} onClick={() => onChange({ kind: "cancel", session: s })} data-cancel-session={s.sequenceNo}>
          {ts("cancel")}
        </Button>
      </div>
    );
  };
  const headerActions =
    canRelink || canChange ? (
      <div className="flex flex-wrap gap-2">
        {canChange && (
          <Button type="button" onClick={() => onChange({ kind: "add" })} data-testid="add-session">
            {ts("add")}
          </Button>
        )}
        {canRelink && <RelinkLessonsButton classId={classId} />}
      </div>
    ) : undefined;
  return (
    <Section title={t("detail.sessions.title")} testId="class-sessions" actions={headerActions}>
      <div className="hidden md:block">
        <Table>
          <TableCaption className="sr-only">{t("detail.sessions.caption")}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead className="text-right">{t("detail.sessions.number")}</TableHead>
              <TableHead>{t("detail.sessions.date")}</TableHead>
              <TableHead>{t("detail.sessions.weekday")}</TableHead>
              <TableHead>{t("detail.sessions.time")}</TableHead>
              <TableHead>{t("detail.sessions.lesson")}</TableHead>
              <TableHead>{t("detail.sessions.room")}</TableHead>
              <TableHead>{t("detail.sessions.teacher")}</TableHead>
              <TableHead>{t("detail.sessions.status")}</TableHead>
              <TableHead>{t("detail.sessions.attendance")}</TableHead>
              {canChange && <TableHead>{ts("actions")}</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {sessions.map((s) => (
              <TableRow key={s.id} data-session={s.sequenceNo} className={s.status === "cancelled" ? "text-muted-foreground" : undefined}>
                <TableCell className="text-right tabular-nums">{s.sequenceNo}</TableCell>
                <TableCell className={`tabular-nums ${cancelledText(s)}`}>{formatDate(s.date)}</TableCell>
                <TableCell>{t(`weekday.${s.weekday}` as never)}</TableCell>
                <TableCell className={`tabular-nums ${cancelledText(s)}`}>{formatTimeRange(s.startTime, s.endTime)}</TableCell>
                <TableCell className="max-w-64 break-words" data-lesson>{lessonText(s)}</TableCell>
                <TableCell>{s.roomName ?? "—"}</TableCell>
                <TableCell>{teacherText(s)}</TableCell>
                <TableCell>{status(s)}</TableCell>
                <TableCell>{attendanceLink(s)}</TableCell>
                {canChange && <TableCell>{changeButtons(s)}</TableCell>}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 md:hidden" aria-label={t("detail.sessions.caption")}>
        {sessions.map((s) => {
          const isNext = s.id === nextId;
          return (
            <li
              key={s.id}
              ref={isNext ? nextCard : undefined}
              className={`flex flex-col gap-1 rounded-md border p-3 text-sm ${isNext ? "border-2 border-primary" : ""} ${s.status === "cancelled" ? "text-muted-foreground" : ""}`}
              data-session-card={s.sequenceNo}
              data-next={isNext || undefined}
            >
              {isNext && <span className="text-xs font-medium text-primary">{t("detail.sessions.next")}</span>}
              <div className="flex items-start justify-between gap-2">
                <span className="font-medium">{t("detail.sessions.cardTitle", { n: s.sequenceNo })}</span>
                {status(s)}
              </div>
              <span className={`tabular-nums ${cancelledText(s)}`}>
                {t("detail.sessions.cardDate", { weekday: t(`weekday.${s.weekday}` as never), date: formatDate(s.date) })}
              </span>
              <span className={`tabular-nums text-muted-foreground ${cancelledText(s)}`}>
                {t("detail.sessions.cardTimeRoom", { time: formatTimeRange(s.startTime, s.endTime), room: s.roomName ?? "—" })}
              </span>
              <span className="break-words" data-lesson>{t("detail.sessions.cardLesson", { lesson: lessonText(s) })}</span>
              {otherTeacher(s) && <span className="text-muted-foreground">{t("detail.sessions.cardTeacher", { teacher: teacherText(s) })}</span>}
              {attendanceLink(s, true)}
              {changeButtons(s, true)}
            </li>
          );
        })}
      </ul>
      {/* Runs while the server-rendered HTML is parsed, i.e. before hydration. Inert type in the browser: React never
          runs scripts it renders there and warns about them. No CSP is set today; one would need this script's hash or a
          nonce, and without it the effect still scrolls. */}
      <script
        type={typeof window === "undefined" ? "text/javascript" : "text/plain"}
        suppressHydrationWarning
        dangerouslySetInnerHTML={{ __html: NEXT_SESSION_SCROLL_SCRIPT }}
      />
    </Section>
  );
}

/** The class's schedule change history (#101): who is not shown, only what changed, when and why. */
function ChangeHistory({ history, sessions, timeZone }: { history: ClassChangeHistoryItem[]; sessions: ClassSessionView[]; timeZone: string }) {
  const t = useTranslations("classes.sessionEditor");
  const tr = useTranslations("classes.sessionEditor.reasons");
  const tk = useTranslations("classes.sessionEditor.history");
  const number = (id: string | null) => sessions.find((s) => s.id === id)?.sequenceNo;
  const value = (v: ClassChangeHistoryItem["next"]) => {
    if (!v) return tk("none");
    const start = toLocal(new Date(v.startsAt), timeZone);
    const end = toLocal(new Date(v.endsAt), timeZone);
    const base = { date: formatDate(start.date), time: formatTimeRange(start.time, end.time) };
    return v.roomName || v.teacherName ? tk("valueRoomTeacher", { ...base, room: v.roomName ?? "—", teacher: v.teacherName ?? "—" }) : tk("value", base);
  };
  const when = (iso: string) => {
    const l = toLocal(new Date(iso), timeZone);
    return `${formatDate(l.date)} ${l.time}`;
  };
  // A substitute change (#106) names the substitute before and after; the session itself did not move.
  const substitute = (v: ClassChangeHistoryItem["next"]) => v?.teacherName ?? tk("noSubstitute");
  // A class save (#399): one line per field that changed, then "Đã thông báo" / "Chưa thông báo".
  const tc = useTranslations("classes.sessionEditor.history.classUpdate");
  const tw = useTranslations("classes.weekdayShort");
  const patternText = (slots: { weekday: number; startTime: string; endTime: string }[]) =>
    slots.map((x) => tc("slot", { weekday: tw(String(x.weekday) as never), time: formatTimeRange(x.startTime, x.endTime) })).join("; ");
  const classUpdate = (c: ClassChangeHistoryItem) => {
    const u = c.classUpdate;
    if (!u) return <span className="font-medium">{tk("kind.class_update")}</span>;
    const text = (field: (typeof u.fields)[number], v: typeof u.previous) =>
      field === "teacherId" ? (v.teacherName ?? tc("unset")) : field === "roomId" ? (v.roomName ?? tc("unset")) : field === "pattern" ? patternText(v.slots) : formatDate(v.startDate);
    return (
      <div className="flex flex-col gap-0.5">
        {u.fields.map((f) => (
          <div key={f} className="flex flex-col gap-0.5" data-class-update-field={f}>
            <span className="font-medium">{tc(f)}</span>
            <span className="tabular-nums">{tc("fromTo", { from: text(f, u.previous), to: text(f, u.next) })}</span>
          </div>
        ))}
        <span className="flex flex-wrap items-center gap-2 pt-1" data-testid="class-update-notified" data-notified={u.notified}>
          <Badge variant={u.notified && (u.studentCount ?? 0) > 0 ? "success" : "outline"}>{u.notified ? tc("notified") : tc("notNotified")}</Badge>
          {u.notified && (u.studentCount ?? 0) > 0 && <span className="text-xs text-muted-foreground">{tc("notifiedCount", { count: u.studentCount ?? 0 })}</span>}
          {u.notified && u.studentCount === 0 && <span className="text-xs text-muted-foreground">{tc("notifiedNobody")}</span>}
        </span>
      </div>
    );
  };
  const change = (c: ClassChangeHistoryItem) =>
    c.kind === "class_update" ? (
      classUpdate(c)
    ) : c.kind === "substitute" ? (
      <div className="flex flex-col gap-0.5">
        <span className="font-medium">{tk("kind.substitute")}</span>
        <span className="text-muted-foreground">{tk("from", { value: substitute(c.previous) })}</span>
        <span>{tk("to", { value: substitute(c.next) })}</span>
      </div>
    ) : (
      <div className="flex flex-col gap-0.5">
        <span className="font-medium">{tk(`kind.${c.kind}`)}</span>
        {c.previous && <span className="text-muted-foreground tabular-nums">{tk("from", { value: value(c.previous) })}</span>}
        {c.next && <span className="tabular-nums">{tk("to", { value: value(c.next) })}</span>}
      </div>
    );
  // A class save (#399) is about the class, not a session: no session number.
  const sessionNo = (c: ClassChangeHistoryItem) => (c.kind === "class_update" ? "—" : (number(c.classSessionId) ?? tk("removedSession")));
  return (
    <Section title={tk("title")} testId="class-change-history">
      {history.length === 0 ? (
        <p className="text-sm text-muted-foreground" data-testid="class-change-history-empty">
          {tk("empty")}
        </p>
      ) : (
        <>
          <div className="hidden md:block">
            <Table>
              <TableCaption className="sr-only">{tk("caption")}</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>{tk("when")}</TableHead>
                  <TableHead className="text-right">{tk("session")}</TableHead>
                  <TableHead>{tk("change")}</TableHead>
                  <TableHead>{tk("reason")}</TableHead>
                  <TableHead>{tk("changedBy")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.map((c) => (
                  <TableRow key={c.id} data-change={c.kind}>
                    <TableCell className="tabular-nums">{when(c.changedAt)}</TableCell>
                    <TableCell className="text-right tabular-nums">{sessionNo(c)}</TableCell>
                    <TableCell>{change(c)}</TableCell>
                    <TableCell>{c.reasonCode ? tr(c.reasonCode) : "—"}</TableCell>
                    <TableCell>{c.changedByName ?? "—"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="flex flex-col gap-3 md:hidden" aria-label={tk("caption")}>
            {history.map((c) => (
              <li key={c.id} className="flex flex-col gap-1 rounded-md border p-3 text-sm" data-change={c.kind}>
                <span className="text-xs text-muted-foreground tabular-nums">
                  {when(c.changedAt)} · {t("history.session")} {sessionNo(c)}
                </span>
                {change(c)}
                {c.reasonCode && <span className="text-muted-foreground">{tr(c.reasonCode)}</span>}
                {c.changedByName && <span className="text-xs text-muted-foreground">{tk("by", { name: c.changedByName })}</span>}
              </li>
            ))}
          </ul>
          {history.length >= CLASS_CHANGE_HISTORY_LIMIT && (
            <p className="text-xs text-muted-foreground" data-testid="class-change-history-limit">
              {tk("limit", { count: CLASS_CHANGE_HISTORY_LIMIT })}
            </p>
          )}
        </>
      )}
    </Section>
  );
}

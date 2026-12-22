"use client";

import { CalendarOffIcon, ChevronLeftIcon, ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { DateInput } from "@/components/ui/date-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { TimeInput } from "@/components/ui/time-input";
import { toast } from "@/components/ui/toaster";
import { ROOM_BOOKING_PURPOSES } from "@/db/schema";
import { TEACHER_BUSY_WARNING, type RoomBookingView, type RoomCalendar, type RoomCalendarItem, type RoomClashItem, type RoomCalendarRoom } from "@/features/room-bookings/types";
import type { AppError, Result } from "@/lib/errors";
import { formatDate, formatDateRange, formatDayMonth, fromLocalInput, toLocalInput } from "@/lib/format/date";
import { anchorWithEnd, followTypedStart, type DateAnchor } from "@/features/room-bookings/shift-date";
import { cn } from "@/lib/utils";
import { cancelRoomBookingAction, createRoomBookingAction, updateRoomBookingAction } from "./actions";

type Week = { start: string; end: string; previous: string | null; next: string | null; today: string; isCurrent: boolean; days: string[] };
type Teacher = { id: string; fullName: string };
type Selected = { item: RoomCalendarItem; room: RoomCalendarRoom };

const localDate = (iso: string, tz: string) => toLocalInput(new Date(iso), tz).slice(0, 10);
const localTime = (iso: string, tz: string) => toLocalInput(new Date(iso), tz).slice(11);
/** `08:00–09:30`, with the end's date when the booking runs past midnight. */
function timeRange(startsAt: string, endsAt: string, tz: string): string {
  const end = localDate(endsAt, tz) === localDate(startsAt, tz) ? localTime(endsAt, tz) : `${localTime(endsAt, tz)} (${formatDayMonth(localDate(endsAt, tz))})`;
  return `${localTime(startsAt, tz)}–${end}`;
}
/** Where an item sits in the week: its start day, or the Monday for one that began last week. */
const dayOf = (item: { startsAt: string }, week: Week, tz: string) => {
  const d = localDate(item.startsAt, tz);
  return d < week.start ? week.start : d;
};

const BUTTON_ITEM =
  "flex min-h-touch w-full flex-col items-start gap-0.5 rounded-md border px-2 py-1.5 text-left text-xs hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:min-h-0";

function useErrorText() {
  const t = useTranslations("roomCalendar.form");
  const te = useTranslations("errors");
  return (field: string, error: AppError) => {
    const code = error.fields?.[field] ?? error.code;
    // Field-specific wording for the generic validation code (copy guidelines: errors).
    if (code === "validation.invalid") {
      if (field === "startsAt") return t("startsAtError");
      if (field === "endsAt") return t("endsAtError");
      if (field === "peopleCount") return t("peopleError");
      if (field === "note") return t("noteError");
      if (field === "roomId") return t("roomError");
    }
    return te(code as never, { ...(error.meta ?? {}) } as never);
  };
}

/** Room calendar of one branch and week: a rooms by days grid from md up, a stacked list per day on phones. */
export function RoomCalendarView({
  calendar,
  branches,
  timeZone,
  week,
  teachers,
  canBook,
  teacherView,
}: {
  calendar: RoomCalendar;
  branches: { id: string; name: string }[];
  timeZone: string;
  week: Week;
  teachers: Teacher[];
  canBook: boolean;
  teacherView: boolean;
}) {
  const t = useTranslations("roomCalendar");
  const tp = useTranslations("roomCalendar.purpose");
  const tw = useTranslations("timetable.weekday");
  const router = useRouter();
  const [selected, setSelected] = useState<Selected | null>(null);
  const [form, setForm] = useState<{ booking: RoomBookingView | null; room: RoomCalendarRoom | null } | null>(null);
  const [cancelling, setCancelling] = useState<RoomBookingView | null>(null);
  const branchId = calendar.branchId;
  const closed = new Set(calendar.closedDays);
  const href = (opts: { week?: string | null; branch?: string }) => {
    const q = new URLSearchParams({ branch: opts.branch ?? branchId });
    if (opts.week) q.set("week", opts.week);
    return `/staff/rooms/calendar?${q.toString()}`;
  };
  const range = formatDateRange(week.start, week.end);
  const roomName = new Map(calendar.rooms.map((r) => [r.id, r]));
  const bookable = calendar.rooms.filter((r) => r.isActive);

  const label = (item: RoomCalendarItem) => (item.kind === "session" ? t("session", { code: item.classCode }) : t("bookingLabel", { purpose: tp(item.purpose), count: item.peopleCount }));
  const itemButton = (room: RoomCalendarRoom, item: RoomCalendarItem, withRoom: boolean) => (
    <button
      key={item.id}
      type="button"
      data-testid="calendar-item"
      data-kind={item.kind}
      className={cn(BUTTON_ITEM, item.kind === "booking" ? "border-primary/40 bg-primary/10" : "bg-muted/50")}
      onClick={() => setSelected({ item, room })}
    >
      <span className="font-medium tabular-nums">{timeRange(item.startsAt, item.endsAt, timeZone)}</span>
      <span className="min-w-0 break-words">{label(item)}</span>
      {withRoom && <span className="text-muted-foreground">{room.name}</span>}
    </button>
  );

  const nav = (
    <nav aria-label={t("weekNav")} className="flex items-center justify-between gap-2" data-testid="calendar-week-nav">
      {week.previous ? (
        <Button asChild variant="outline" size="icon-touch">
          <Link href={href({ week: week.previous })} aria-label={t("previous")} scroll={false}>
            <ChevronLeftIcon aria-hidden />
          </Link>
        </Button>
      ) : (
        <Button type="button" variant="outline" size="icon-touch" aria-label={t("previous")} disabled>
          <ChevronLeftIcon aria-hidden />
        </Button>
      )}
      <div className="flex min-w-0 flex-col items-center text-center">
        <span className="text-sm font-medium tabular-nums" aria-live="polite" data-testid="calendar-week">
          {t("range", { range })}
        </span>
        {!week.isCurrent && (
          <Link href={href({})} className="inline-flex min-h-touch items-center text-sm text-primary-text underline underline-offset-4 md:min-h-0" scroll={false}>
            {t("current")}
          </Link>
        )}
      </div>
      {week.next ? (
        <Button asChild variant="outline" size="icon-touch">
          <Link href={href({ week: week.next })} aria-label={t("next")} scroll={false}>
            <ChevronRightIcon aria-hidden />
          </Link>
        </Button>
      ) : (
        <Button type="button" variant="outline" size="icon-touch" aria-label={t("next")} disabled>
          <ChevronRightIcon aria-hidden />
        </Button>
      )}
    </nav>
  );

  const toolbar = (
    <div className="flex flex-wrap items-end justify-between gap-3">
      {branches.length > 1 ? (
        <div className="flex flex-col gap-1">
          <Label htmlFor="calendar-branch">{t("branch")}</Label>
          <Select value={branchId} onValueChange={(v) => router.push(href({ branch: v }))}>
            <SelectTrigger id="calendar-branch" className="min-w-48">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {branches.map((b) => (
                <SelectItem key={b.id} value={b.id}>
                  {b.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : (
        <span />
      )}
      {canBook && bookable.length > 0 && (
        <Button type="button" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={() => setForm({ booking: null, room: null })}>
          {t("add")}
        </Button>
      )}
    </div>
  );

  const note = !canBook && <p className="text-sm text-muted-foreground" data-testid="calendar-read-only">{teacherView ? t("teacherNote") : t("readOnly")}</p>;

  if (calendar.rooms.length === 0) {
    return (
      <div className="flex flex-col gap-4">
        {toolbar}
        <EmptyState
          title={t("empty.title")}
          description={t("empty.body")}
          action={
            <Button asChild variant="outline">
              <Link href="/staff/rooms">{t("empty.link")}</Link>
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {toolbar}
      {note}
      {nav}

      {/* Desktop: rooms by days. */}
      <div className="hidden overflow-x-auto md:block" data-testid="calendar-grid">
        <table className="w-full min-w-[56rem] table-fixed border-collapse text-sm">
          <caption className="sr-only">{t("caption", { range })}</caption>
          <thead>
            <tr>
              <th scope="col" className="w-32 border-b p-2 text-left font-medium">
                {t("room")}
              </th>
              {week.days.map((d, i) => (
                <th key={d} scope="col" className={cn("border-b p-2 text-left font-medium", d === week.today && "bg-accent/40")} aria-current={d === week.today ? "date" : undefined} data-day={d}>
                  <span className="block">{tw(String(i + 1) as never)}</span>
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
            {calendar.rooms.map((r) => (
              <tr key={r.id} data-room={r.id}>
                <th scope="row" className="border-b p-2 text-left align-top font-medium">
                  <span className="block break-words">{r.name}</span>
                  <span className="block text-xs font-normal text-muted-foreground">{t("capacity", { count: r.capacity })}</span>
                  {!r.isActive && <Badge variant="outline">{t("inactive")}</Badge>}
                </th>
                {week.days.map((d) => (
                  <td key={d} className={cn("border-b p-1 align-top", closed.has(d) && "bg-warning/10")}>
                    <div className="flex flex-col gap-1">{r.items.filter((it) => dayOf(it, week, timeZone) === d).map((it) => itemButton(r, it, false))}</div>
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Phone: one list per day. */}
      <ol className="flex flex-col gap-4 md:hidden" data-testid="calendar-list">
        {week.days.map((d, i) => {
          const entries = calendar.rooms.flatMap((r) => r.items.filter((it) => dayOf(it, week, timeZone) === d).map((it) => ({ r, it })));
          entries.sort((a, b) => a.it.startsAt.localeCompare(b.it.startsAt) || a.r.name.localeCompare(b.r.name, "vi"));
          return (
            <li key={d} className="flex flex-col gap-2" data-day={d} aria-current={d === week.today ? "date" : undefined}>
              <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
                <span>{tw(String(i + 1) as never)}</span>
                <span className="tabular-nums text-muted-foreground">{formatDayMonth(d)}</span>
                {d === week.today && <Badge variant="outline">{t("today")}</Badge>}
              </h2>
              {closed.has(d) && (
                <p className="flex items-start gap-2 rounded-md bg-warning/15 px-3 py-2 text-sm" data-testid="calendar-closed">
                  <CalendarOffIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
                  {t("closedDay")}
                </p>
              )}
              {entries.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t("noItemsDay")}</p>
              ) : (
                <ul className="flex flex-col gap-2">
                  {entries.map(({ r, it }) => (
                    <li key={it.id}>{itemButton(r, it, true)}</li>
                  ))}
                </ul>
              )}
            </li>
          );
        })}
      </ol>

      <Dialog open={selected !== null} onOpenChange={(open) => !open && setSelected(null)}>
        {selected && (
          <Details
            selected={selected}
            timeZone={timeZone}
            canBook={canBook}
            onClose={() => setSelected(null)}
            onEdit={(b) => {
              setSelected(null);
              setForm({ booking: b, room: roomName.get(b.roomId) ?? null });
            }}
            onCancel={(b) => {
              setSelected(null);
              setCancelling(b);
            }}
          />
        )}
      </Dialog>
      <Dialog open={form !== null} onOpenChange={(open) => !open && setForm(null)}>
        {form && (
          <BookingForm
            key={form.booking?.id ?? "new"}
            booking={form.booking}
            branchId={branchId}
            rooms={bookable.concat(form.booking && !bookable.some((r) => r.id === form.booking!.roomId) && roomName.get(form.booking.roomId) ? [roomName.get(form.booking.roomId)!] : [])}
            teachers={teachers}
            timeZone={timeZone}
            week={week}
            closedDays={calendar.closedDays}
            onDone={() => setForm(null)}
          />
        )}
      </Dialog>
      <Dialog open={cancelling !== null} onOpenChange={(open) => !open && setCancelling(null)}>
        {cancelling && <CancelBooking booking={cancelling} onDone={() => setCancelling(null)} />}
      </Dialog>
    </div>
  );
}

function Details({
  selected,
  timeZone,
  canBook,
  onClose,
  onEdit,
  onCancel,
}: {
  selected: Selected;
  timeZone: string;
  /** The user plans at this branch: a booking they cannot change has ended. */
  canBook: boolean;
  onClose: () => void;
  onEdit: (b: RoomBookingView) => void;
  onCancel: (b: RoomBookingView) => void;
}) {
  const t = useTranslations("roomCalendar");
  const tp = useTranslations("roomCalendar.purpose");
  const { item, room } = selected;
  const when = `${formatDate(localDate(item.startsAt, timeZone))} ${timeRange(item.startsAt, item.endsAt, timeZone)}`;
  const row = (term: string, value: string) => (
    <div className="flex flex-col gap-0.5 sm:flex-row sm:gap-3">
      <dt className="text-muted-foreground sm:w-40 sm:shrink-0">{term}</dt>
      <dd className="min-w-0 break-words">{value}</dd>
    </div>
  );
  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="calendar-details">
      <DialogHeader>
        <DialogTitle>{item.kind === "session" ? t("details.sessionTitle") : t("details.title")}</DialogTitle>
        <DialogDescription className="sr-only">{t("details.description")}</DialogDescription>
      </DialogHeader>
      <dl className="flex flex-col gap-2 text-sm">
        {row(t("details.room"), room.name)}
        {row(t("details.time"), when)}
        {item.kind === "session" ? (
          row(t("details.class"), t("classValue", { code: item.classCode, name: item.className }))
        ) : (
          <>
            {row(t("details.purpose"), tp(item.purpose))}
            {row(t("details.people"), String(item.peopleCount))}
            {row(t("details.teacher"), item.teacherName ?? t("details.none"))}
            {row(t("details.note"), item.note ?? t("details.none"))}
          </>
        )}
      </dl>
      {item.kind === "booking" && !item.canEdit && canBook && <p className="text-sm text-muted-foreground">{t("details.ended")}</p>}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onClose}>
          {t("details.close")}
        </Button>
        {item.kind === "session" && (
          <Button asChild variant="outline">
            <Link href={`/staff/classes/${item.classId}`}>{t("details.openClass")}</Link>
          </Button>
        )}
        {item.kind === "booking" && item.canEdit && (
          <>
            <Button type="button" variant="outline" onClick={() => onCancel(item)}>
              {t("details.cancelBooking")}
            </Button>
            <Button type="button" onClick={() => onEdit(item)}>
              {t("details.edit")}
            </Button>
          </>
        )}
      </DialogFooter>
    </DialogContent>
  );
}

/** Default start for a new booking: the next whole hour, or 08:00 on the Monday of a later week. */
function defaultTimes(week: Week, timeZone: string): { start: string; end: string } {
  if (week.start > week.today) return { start: `${week.start}T08:00`, end: `${week.start}T09:00` };
  const next = new Date(Math.ceil((Date.now() + 60_000) / 3_600_000) * 3_600_000);
  return { start: toLocalInput(next, timeZone), end: toLocalInput(new Date(next.getTime() + 3_600_000), timeZone) };
}

function ClashList({ clashes, timeZone }: { clashes: RoomClashItem[]; timeZone: string }) {
  const t = useTranslations("roomCalendar.form");
  const tp = useTranslations("roomCalendar.purpose");
  return (
    <ul className="list-disc pl-5" data-testid="booking-clashes">
      {clashes.map((c) => {
        const time = `${formatDate(localDate(c.startsAt, timeZone))} ${timeRange(c.startsAt, c.endsAt, timeZone)}`;
        return <li key={`${c.kind}-${c.id}`}>{c.kind === "session" ? t("clashSession", { code: c.classCode, name: c.className, time }) : t("clashBooking", { purpose: tp(c.purpose), time })}</li>;
      })}
    </ul>
  );
}

function BookingForm({
  booking,
  branchId,
  rooms,
  teachers,
  timeZone,
  week,
  closedDays,
  onDone,
}: {
  booking: RoomBookingView | null;
  branchId: string;
  rooms: RoomCalendarRoom[];
  teachers: Teacher[];
  timeZone: string;
  week: Week;
  closedDays: string[];
  onDone: () => void;
}) {
  const t = useTranslations("roomCalendar.form");
  const tp = useTranslations("roomCalendar.purpose");
  const te = useTranslations("errors");
  const errorText = useErrorText();
  const ids = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const initial = booking
    ? { start: toLocalInput(new Date(booking.startsAt), timeZone), end: toLocalInput(new Date(booking.endsAt), timeZone) }
    : defaultTimes(week, timeZone);
  const [roomId, setRoomId] = useState(booking?.roomId ?? rooms[0]?.id ?? "");
  const [purpose, setPurpose] = useState<string>(booking?.purpose ?? ROOM_BOOKING_PURPOSES[0]);
  // Date and times are separate fields; start/end stay 'YYYY-MM-DDTHH:mm' strings for the rest of the form.
  // A booking that ends on another day than it starts keeps its own end date field; otherwise the end date follows the start date.
  const [date, setDate] = useState(initial.start.slice(0, 10));
  const [startTime, setStartTime] = useState(initial.start.slice(11));
  const [endDateOwn, setEndDateOwn] = useState(initial.end.slice(0, 10));
  const [endTime, setEndTime] = useState(initial.end.slice(11));
  const separateEndDate = initial.end.slice(0, 10) !== initial.start.slice(0, 10);
  const endDate = separateEndDate ? endDateOwn : date;
  const start = `${date}T${startTime}`;
  const end = `${endDate}T${endTime}`;
  const [teacherId, setTeacherId] = useState(booking?.teacherId ?? "none");
  const [error, setError] = useState<AppError | null>(null);
  const room = rooms.find((r) => r.id === roomId);
  const fieldError = (field: string) => error?.fields?.[field];
  const shown = new Set(["roomId", "purpose", "startsAt", "endsAt", "peopleCount", "teacherId", "note"]);
  const clashes = error?.code === "room_bookings.clash" ? ((error.details?.clashes as RoomClashItem[] | undefined) ?? []) : null;
  const generalError = error && !clashes && (!error.fields || Object.keys(error.fields).some((f) => !shown.has(f)));
  const closedStart = closedDays.includes(date);
  // An overnight booking keeps its length in days when the start date moves.
  // The date field emits partial text per keystroke, so the shift starts from the last complete start date.
  const anchor = useRef<DateAnchor | null>(null);
  function changeDate(next: string) {
    if (separateEndDate) {
      const moved = followTypedStart(anchor.current ?? anchorWithEnd(null, date, endDateOwn), next, endDateOwn);
      anchor.current = moved.anchor;
      setEndDateOwn(moved.end);
    }
    setDate(next);
  }
  function changeEndDate(next: string) {
    anchor.current = anchorWithEnd(anchor.current, date, next);
    setEndDateOwn(next);
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const startsAt = fromLocalInput(start, timeZone);
    const endsAt = fromLocalInput(end, timeZone);
    if (!startsAt || !endsAt) {
      return setError({ code: "validation.invalid", fields: { [startsAt ? "endsAt" : "startsAt"]: "validation.invalid" } });
    }
    const input = {
      roomId,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      purpose,
      peopleCount: String(data.get("peopleCount") ?? ""),
      teacherId: teacherId === "none" ? null : teacherId,
      note: String(data.get("note") ?? ""),
    };
    setError(null);
    startTransition(async () => {
      let result: Result<{ id: string; version: number; warnings: string[] }>;
      try {
        result = booking
          ? await updateRoomBookingAction({ ...input, id: booking.id, version: booking.version })
          : await createRoomBookingAction({ ...input, branchId });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(booking ? t("updated") : t("created"));
      if (result.data.warnings.includes(TEACHER_BUSY_WARNING)) toast.warning(te("room_bookings.teacher_busy"));
      onDone();
      router.refresh();
    });
  }

  const field = (name: string, label: string, input: React.ReactNode, hint?: string) => (
    <div className="flex flex-col gap-2">
      <Label htmlFor={`${ids}-${name}`}>{label}</Label>
      {input}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {fieldError(name) && !(name === "roomId" && clashes) && (
        <p className="text-xs text-destructive" id={`${ids}-${name}-error`}>
          {errorText(name, error!)}
        </p>
      )}
    </div>
  );
  const invalid = (name: string) => (fieldError(name) ? { "aria-invalid": true, "aria-describedby": `${ids}-${name}-error` } : {});

  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="booking-form">
      <DialogHeader>
        <DialogTitle>{booking ? t("editTitle") : t("addTitle")}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        {field(
          "roomId",
          t("room"),
          <Select value={roomId} onValueChange={setRoomId}>
            <SelectTrigger id={`${ids}-roomId`} {...invalid("roomId")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {rooms.map((r) => (
                <SelectItem key={r.id} value={r.id}>
                  {t("roomOption", { name: r.name, capacity: r.capacity })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>,
        )}
        {field(
          "purpose",
          t("purpose"),
          <Select value={purpose} onValueChange={setPurpose}>
            <SelectTrigger id={`${ids}-purpose`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ROOM_BOOKING_PURPOSES.map((p) => (
                <SelectItem key={p} value={p}>
                  {tp(p)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>,
        )}
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${ids}-date`}>{separateEndDate ? t("startDate") : t("date")}</Label>
          <DateInput
            id={`${ids}-date`}
            required
            value={date}
            onValueChange={changeDate}
            data-testid="booking-date"
            {...invalid("startsAt")}
            {...(closedStart
              ? {
                  "aria-describedby": [fieldError("startsAt") ? `${ids}-startsAt-error` : "", `${ids}-closed-warning`].filter(Boolean).join(" "),
                }
              : {})}
          />
        </div>
        <div className="grid grid-cols-2 gap-4">
          {field("startsAt", t("startTime"), <TimeInput id={`${ids}-startsAt`} required value={startTime} onValueChange={setStartTime} data-testid="booking-start" {...invalid("startsAt")} />)}
          {field("endsAt", t("endTime"), <TimeInput id={`${ids}-endsAt`} required value={endTime} onValueChange={setEndTime} data-testid="booking-end" {...invalid("endsAt")} />)}
        </div>
        {separateEndDate && (
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${ids}-endDate`}>{t("endDate")}</Label>
            <DateInput id={`${ids}-endDate`} required value={endDateOwn} onValueChange={changeEndDate} data-testid="booking-end-date" {...invalid("endsAt")} />
          </div>
        )}
        {closedStart && (
          <p id={`${ids}-closed-warning`} className="rounded-md bg-warning/15 px-3 py-2 text-sm" data-testid="booking-closed-warning">
            {t("closedWarning", { date: formatDate(date) })}
          </p>
        )}
        {field(
          "peopleCount",
          t("people"),
          <Input id={`${ids}-peopleCount`} name="peopleCount" type="number" inputMode="numeric" min={1} max={500} step={1} required defaultValue={booking?.peopleCount ?? ""} {...invalid("peopleCount")} />,
          room ? t("peopleHint", { name: room.name, capacity: room.capacity }) : undefined,
        )}
        {teachers.length > 0 &&
          field(
            "teacherId",
            t("teacher"),
            <Select value={teacherId} onValueChange={setTeacherId}>
              <SelectTrigger id={`${ids}-teacherId`} {...invalid("teacherId")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{t("teacherNone")}</SelectItem>
                {teachers.map((x) => (
                  <SelectItem key={x.id} value={x.id}>
                    {x.fullName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>,
            t("teacherHint"),
          )}
        {field("note", t("note"), <Textarea id={`${ids}-note`} name="note" maxLength={500} defaultValue={booking?.note ?? ""} {...invalid("note")} />, t("noteHint"))}
        {error && clashes && (
          <div role="alert" className="flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid="booking-clash">
            {clashes.length === 0 ? (
              <p>{t("clashJustTaken")}</p>
            ) : (
              <>
                <p>{te("room_bookings.clash")}</p>
                <p className="font-medium">{t("clashTitle")}</p>
                <ClashList clashes={clashes} timeZone={timeZone} />
              </>
            )}
          </div>
        )}
        {error && generalError && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {errorText("form", { ...error, fields: undefined })}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onDone} disabled={pending}>
            {t("cancel")}
          </Button>
          <Button type="submit" disabled={pending}>
            {pending ? t("saving") : booking ? t("saveEdit") : t("save")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

function CancelBooking({ booking, onDone }: { booking: RoomBookingView; onDone: () => void }) {
  const t = useTranslations("roomCalendar.cancelDialog");
  const te = useTranslations("errors");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);

  function confirm() {
    setError(null);
    startTransition(async () => {
      let result: Result<{ id: string; version: number }>;
      try {
        result = await cancelRoomBookingAction({ id: booking.id, version: booking.version });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(t("done"));
      onDone();
      router.refresh();
    });
  }

  return (
    <DialogContent className="sm:max-w-md" data-testid="booking-cancel">
      <DialogHeader>
        <DialogTitle>{t("title")}</DialogTitle>
        <DialogDescription>{t("body")}</DialogDescription>
      </DialogHeader>
      {error && (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
          {te(error.code as never)}
        </p>
      )}
      <DialogFooter>
        <Button type="button" variant="outline" onClick={onDone} disabled={pending}>
          {t("keep")}
        </Button>
        <Button type="button" variant="destructive" onClick={confirm} disabled={pending}>
          {pending ? t("cancelling") : t("confirm")}
        </Button>
      </DialogFooter>
    </DialogContent>
  );
}

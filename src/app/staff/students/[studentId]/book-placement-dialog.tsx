"use client";

import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import type { PlacementFormOptions, PlacementTestBooked } from "@/features/placement-tests/types";
import type { RoomClashItem } from "@/features/room-bookings/types";
import { TEACHER_BUSY_WARNING } from "@/features/room-bookings/types";
import type { AppError, Result } from "@/lib/errors";
import { formatDate, fromLocalInput, toLocalInput } from "@/lib/format/date";
import { bookPlacementTestAction } from "../placement-actions";

// Book a lead into a room for a placement test (issue #165 AC1): room, day, start and end time, an
// optional teacher who will enter the result, and a note. The booking is slice C's: the room is
// clash-checked, and the screen shows what the room is already used for, like the room calendar. A
// lead in the enquiry stage moves to the placement test stage. Times are in the center's time zone.

const NONE = "none";

function addMinutes(time: string, minutes: number): string {
  const [h, m] = time.split(":").map(Number);
  const total = Math.min(23 * 60 + 59, Math.max(0, h * 60 + m + minutes));
  return `${String(Math.floor(total / 60)).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
}
const minutesOf = (time: string) => {
  const [h, m] = time.split(":").map(Number);
  return h * 60 + m;
};

export function BookPlacementDialog({
  studentId,
  studentName,
  options,
  today,
  timeZone,
  size = "default",
}: {
  studentId: string;
  studentName: string;
  options: PlacementFormOptions;
  /** The center's local date: the earliest day offered and the default. */
  today: string;
  timeZone: string;
  size?: "sm" | "default";
}) {
  const t = useTranslations("placementTests.book");
  const te = useTranslations("errors");
  const tr = useTranslations("roomCalendar.form");
  const tp = useTranslations("roomCalendar.purpose");
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [roomId, setRoomId] = useState("");
  const [date, setDate] = useState(today);
  const [start, setStart] = useState("09:00");
  const [end, setEnd] = useState("10:00");
  const [teacherId, setTeacherId] = useState(NONE);
  const [note, setNote] = useState("");
  const [error, setError] = useState<AppError | null>(null);

  function openChange(next: boolean) {
    if (!next && inFlight.current) return;
    if (next) {
      setRoomId(options.rooms.length === 1 ? options.rooms[0].id : "");
      setDate(today);
      setStart("09:00");
      setEnd("10:00");
      setTeacherId(NONE);
      setNote("");
      setError(null);
    }
    setOpen(next);
  }

  function changeStart(value: string) {
    // Keep the length of the test when the start moves.
    if (value && start && end && minutesOf(end) > minutesOf(start)) setEnd(addMinutes(value, minutesOf(end) - minutesOf(start)));
    setStart(value);
  }

  function submit() {
    if (inFlight.current) return;
    const fields: Record<string, string> = {};
    if (!roomId) fields.roomId = "validation.required";
    const startsAt = date && start ? fromLocalInput(`${date}T${start}`, timeZone) : null;
    const endsAt = date && end ? fromLocalInput(`${date}T${end}`, timeZone) : null;
    if (!date) fields.date = "validation.required";
    if (!startsAt) fields.startsAt = "validation.required";
    if (!endsAt) fields.endsAt = "validation.required";
    else if (startsAt && endsAt <= startsAt) fields.endsAt = "validation.invalid";
    if (Object.keys(fields).length > 0) {
      setError({ code: "validation.invalid", fields: fields as never });
      return;
    }
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      let result: Result<PlacementTestBooked>;
      try {
        result = await bookPlacementTestAction({
          studentId,
          roomId,
          startsAt: startsAt!.toISOString(),
          endsAt: endsAt!.toISOString(),
          teacherId: teacherId === NONE ? null : teacherId,
          note,
        });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        toast.success(result.data.stageMoved ? t("bookedMoved") : t("booked"));
        if (result.data.warnings.includes(TEACHER_BUSY_WARNING)) toast.warning(te("room_bookings.teacher_busy"));
        setOpen(false);
        return;
      }
      setError(result.error);
    });
  }

  const fieldCode = (name: string) => error?.fields?.[name];
  const fieldText = (name: string): string | null => {
    const code = fieldCode(name);
    if (!code) return null;
    if (name === "roomId" && code === "room_bookings.clash") return null; // the clash panel says it
    // The generic validation codes get the field's own wording; any other code (room_bookings.in_past, ...) has its own text.
    if (code === "validation.required" || code === "validation.invalid") {
      if (name === "roomId") return t("roomError");
      if (name === "date") return t("dateError");
      if (name === "startsAt") return t("startError");
      if (name === "endsAt") return t("endError");
      if (name === "note") return t("noteError");
    }
    return te(code as never, { ...(error?.meta ?? {}) } as never);
  };
  const clashes = error?.code === "room_bookings.clash" ? ((error.details?.clashes as RoomClashItem[] | undefined) ?? []) : null;
  const shown = new Set(["roomId", "date", "startsAt", "endsAt", "teacherId", "note"]);
  const general = error && !clashes && (!error.fields || Object.keys(error.fields).some((f) => !shown.has(f))) ? error : null;
  const invalid = (name: string) => (fieldCode(name) && fieldText(name) ? { "aria-invalid": true, "aria-describedby": `${ids}-${name}-error` } : {});
  const field = (name: string, label: string, input: React.ReactNode, hint?: string) => (
    <div className="flex flex-col gap-1.5">
      <Label htmlFor={`${ids}-${name}`}>{label}</Label>
      {input}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {fieldText(name) && (
        <p className="text-sm text-destructive" id={`${ids}-${name}-error`}>
          {fieldText(name)}
        </p>
      )}
    </div>
  );
  const clashTime = (c: RoomClashItem) => {
    const a = toLocalInput(new Date(c.startsAt), timeZone);
    const b = toLocalInput(new Date(c.endsAt), timeZone);
    return `${formatDate(a.slice(0, 10))} ${a.slice(11)}–${b.slice(11)}`;
  };

  return (
    <Dialog open={open} onOpenChange={openChange}>
      <Button type="button" size={size} className="h-touch md:h-10" onClick={() => openChange(true)} data-testid="book-placement">
        {t("button")}
      </Button>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="book-placement-dialog" onInteractOutside={(e) => pending && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description", { name: studentName })}</DialogDescription>
        </DialogHeader>
        {options.rooms.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="book-placement-no-rooms">
            {t("noRooms")}
          </p>
        ) : (
          <form
            className="flex flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              submit();
            }}
          >
            {field(
              "roomId",
              t("room"),
              <Select value={roomId} onValueChange={setRoomId}>
                <SelectTrigger id={`${ids}-roomId`} {...invalid("roomId")} data-testid="placement-room">
                  <SelectValue placeholder={t("roomPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {options.rooms.map((r) => (
                    <SelectItem key={r.id} value={r.id}>
                      {t("roomOption", { name: r.name, capacity: r.capacity })}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>,
            )}
            {field("date", t("date"), <Input id={`${ids}-date`} type="date" required min={today} value={date} onChange={(e) => setDate(e.target.value)} {...invalid("date")} data-testid="placement-date" />)}
            <div className="grid grid-cols-2 gap-4">
              {field("startsAt", t("startTime"), <Input id={`${ids}-startsAt`} type="time" step={60} required value={start} onChange={(e) => changeStart(e.target.value)} {...invalid("startsAt")} data-testid="placement-start" />)}
              {field("endsAt", t("endTime"), <Input id={`${ids}-endsAt`} type="time" step={60} required value={end} onChange={(e) => setEnd(e.target.value)} {...invalid("endsAt")} data-testid="placement-end" />)}
            </div>
            {options.teachers.length > 0 &&
              field(
                "teacherId",
                t("teacher"),
                <Select value={teacherId} onValueChange={setTeacherId}>
                  <SelectTrigger id={`${ids}-teacherId`} {...invalid("teacherId")} data-testid="placement-teacher">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>{t("teacherNone")}</SelectItem>
                    {options.teachers.map((x) => (
                      <SelectItem key={x.id} value={x.id}>
                        {x.fullName}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>,
                t("teacherHint"),
              )}
            {field("note", t("note"), <Textarea id={`${ids}-note`} maxLength={500} rows={2} value={note} onChange={(e) => setNote(e.target.value)} {...invalid("note")} />, t("noteHint"))}
            {clashes && (
              <div role="alert" className="flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid="placement-clash">
                {clashes.length === 0 ? (
                  <p>{t("clashJustTaken")}</p>
                ) : (
                  <>
                    <p>{te("room_bookings.clash")}</p>
                    <p className="font-medium">{t("clashTitle")}</p>
                    <ul className="list-disc pl-5">
                      {clashes.map((c) => (
                        <li key={`${c.kind}-${c.id}`}>{c.kind === "session" ? tr("clashSession", { code: c.classCode, name: c.className, time: clashTime(c) }) : tr("clashBooking", { purpose: tp(c.purpose), time: clashTime(c) })}</li>
                      ))}
                    </ul>
                  </>
                )}
              </div>
            )}
            {general && (
              <p className="text-sm text-destructive" role="alert" data-testid="book-placement-error">
                {te(general.code as never, { ...(general.meta ?? {}) } as never)}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => openChange(false)}>
                {t("cancel")}
              </Button>
              <Button type="submit" className="h-touch md:h-10" disabled={pending} data-testid="book-placement-submit">
                {pending ? t("saving") : t("submit")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

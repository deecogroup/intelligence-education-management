"use client";

import { useId, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { TimeInput } from "@/components/ui/time-input";

/** Design-only sample (issue #477): the room booking form with the app's own date and time fields. Nothing is saved. */
function Field({ id, label, hint, children }: { id: string; label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {hint && <p className="text-sm text-muted-foreground">{hint}</p>}
    </div>
  );
}

function CommonFields({ ids }: { ids: string }) {
  const t = useTranslations("designSystem.roomBooking");
  return (
    <>
      <Field id={`${ids}-room`} label={t("room")}>
        <Select defaultValue="a">
          <SelectTrigger id={`${ids}-room`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="a">{t("roomA")}</SelectItem>
            <SelectItem value="b">{t("roomB")}</SelectItem>
          </SelectContent>
        </Select>
      </Field>
      <Field id={`${ids}-purpose`} label={t("purpose")}>
        <Select defaultValue="trial">
          <SelectTrigger id={`${ids}-purpose`}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="trial">{t("purposeTrial")}</SelectItem>
            <SelectItem value="meeting">{t("purposeMeeting")}</SelectItem>
          </SelectContent>
        </Select>
      </Field>
    </>
  );
}

export function BookingFormBefore() {
  const t = useTranslations("designSystem.roomBooking");
  const ids = useId();
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => e.preventDefault()} aria-label={t("beforeTitle")}>
      <CommonFields ids={ids} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field id={`${ids}-startsAt`} label={t("startsAt")}>
          <Input id={`${ids}-startsAt`} type="datetime-local" step={60} defaultValue="2026-12-21T18:30" />
        </Field>
        <Field id={`${ids}-endsAt`} label={t("endsAt")}>
          <Input id={`${ids}-endsAt`} type="datetime-local" step={60} defaultValue="2026-12-21T19:30" />
        </Field>
      </div>
      <Button type="submit">{t("save")}</Button>
    </form>
  );
}

export function BookingFormAfter() {
  const t = useTranslations("designSystem.roomBooking");
  const ids = useId();
  const [date, setDate] = useState("2026-12-21");
  const [start, setStart] = useState("18:30");
  const [end, setEnd] = useState("19:30");
  const endBeforeStart = /^\d{2}:\d{2}$/.test(start) && /^\d{2}:\d{2}$/.test(end) && end <= start;
  return (
    <form className="flex flex-col gap-4" onSubmit={(e) => e.preventDefault()} aria-label={t("afterTitle")}>
      <CommonFields ids={ids} />
      <Field id={`${ids}-date`} label={t("date")}>
        <DateInput id={`${ids}-date`} value={date} onValueChange={setDate} data-testid="booking-date" />
      </Field>
      <div className="grid grid-cols-2 gap-4">
        <Field id={`${ids}-start`} label={t("startTime")}>
          <TimeInput id={`${ids}-start`} value={start} onValueChange={setStart} data-testid="booking-start" />
        </Field>
        <Field id={`${ids}-end`} label={t("endTime")}>
          <TimeInput id={`${ids}-end`} value={end} onValueChange={setEnd} aria-invalid={endBeforeStart || undefined} aria-describedby={endBeforeStart ? `${ids}-end-error` : undefined} data-testid="booking-end" />
        </Field>
      </div>
      {endBeforeStart && (
        <p id={`${ids}-end-error`} role="alert" className="text-sm text-destructive">
          {t("endError")}
        </p>
      )}
      <p className="text-sm text-muted-foreground">{t("timeHint")}</p>
      <Button type="submit">{t("save")}</Button>
    </form>
  );
}

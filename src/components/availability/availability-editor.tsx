"use client";

import { PlusIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import { previewAvailabilityAction, saveAvailabilityAction } from "@/features/availability/actions";
import {
  MAX_RANGES_PER_DAY,
  type AvailabilityBranchScreen,
  type AvailabilityConflict,
  type AvailabilityDay,
  type AvailabilityPlan,
  type ConflictList,
  type OtherBranchClash,
  type TimeRange,
  type Weekday,
} from "@/features/availability/types";
import type { AppError, Result } from "@/lib/errors";
import { formatDate, formatTimeRange } from "@/lib/format/date";

// Teacher availability editor (issue #103 AC1, AC2, AC3, AC4). One card per branch: the plans in
// force, then a form for the week from a day: per weekday "not available", "available" with one or
// more time ranges, or "day off". Saving first asks the server what it would do (preview): a clash
// with another branch is refused with the reason; sessions the new week does not cover are listed
// as a warning and saved only after a second click. Phone-first: one column, 44 px controls.

const WEEKDAYS: Weekday[] = [1, 2, 3, 4, 5, 6, 7];
type Mode = "none" | "ranges" | "off";
type DayState = { mode: Mode; ranges: TimeRange[] };
const DEFAULT_RANGE: TimeRange = { start: "08:00", end: "17:00" };

function stateFrom(plan: AvailabilityPlan | null): Record<Weekday, DayState> {
  const out = Object.fromEntries(WEEKDAYS.map((w) => [w, { mode: "none", ranges: [] } satisfies DayState])) as unknown as Record<Weekday, DayState>;
  for (const d of plan?.days ?? []) out[d.weekday] = d.kind === "day_off" ? { mode: "off", ranges: [] } : { mode: "ranges", ranges: d.ranges.map((r) => ({ ...r })) };
  return out;
}

/** The week as the server takes it, and which weekday each entry is (to put field errors back on the day). */
function payloadFrom(state: Record<Weekday, DayState>): { days: AvailabilityDay[]; weekdayAt: Weekday[] } {
  const days: AvailabilityDay[] = [];
  for (const w of WEEKDAYS) {
    const s = state[w];
    if (s.mode === "off") days.push({ weekday: w, kind: "day_off" });
    else if (s.mode === "ranges") days.push({ weekday: w, kind: "available", ranges: s.ranges.length ? s.ranges : [{ ...DEFAULT_RANGE }] });
  }
  return { days, weekdayAt: days.map((d) => d.weekday) };
}

function ErrorBox({ children, testId }: { children: React.ReactNode; testId?: string }) {
  return (
    <div role="alert" className="flex flex-col gap-2 rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid={testId}>
      {children}
    </div>
  );
}

export function PlanSummary({ plan, label }: { plan: AvailabilityPlan; label: string }) {
  const t = useTranslations("availability.plan");
  const tw = useTranslations("timetable.weekday");
  return (
    <div className="flex flex-col gap-1" data-testid="availability-plan">
      <p className="text-sm font-medium">{label}</p>
      <ul className="flex flex-col gap-0.5 text-sm">
        {plan.days.map((d) => (
          <li key={d.weekday} className="flex flex-wrap gap-x-2">
            <span className="w-20 shrink-0 text-muted-foreground">{tw(String(d.weekday) as never)}</span>
            <span className="tabular-nums">{d.kind === "day_off" ? t("dayOff") : d.ranges.map((r) => formatTimeRange(r.start, r.end)).join(", ")}</span>
          </li>
        ))}
        {plan.days.length === 0 && <li className="text-muted-foreground">{t("dayNone")}</li>}
      </ul>
    </div>
  );
}

/** The sessions a new week does not cover (AC4): a warning only, nothing is moved. */
export function ConflictWarning({ list, timeZone, saved }: { list: ConflictList; timeZone: string; saved?: boolean }) {
  const t = useTranslations("availability.warn");
  const fmt = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
  return (
    <div role={saved ? "status" : "alert"} className="flex flex-col gap-2 rounded-md border border-warning/50 bg-warning/15 p-3 text-sm" data-testid="availability-warning">
      <p className="flex items-start gap-2 font-medium">
        <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
        {t(saved ? "titleSaved" : "title", { count: list.conflictTotal })}
      </p>
      <p>{t("body")}</p>
      <ul className="flex flex-col gap-1">
        {list.conflicts.map((c: AvailabilityConflict) => (
          <li key={c.classSessionId} className="flex flex-col gap-0.5 rounded border bg-background p-2" data-testid="availability-conflict">
            <span className="break-words">{t("session", { date: formatDate(c.date), start: fmt(c.startsAt), end: fmt(c.endsAt), code: c.classCode, name: c.className })}</span>
            <Badge variant="outline" className="self-start">
              {t(`reason.${c.reason}` as never)}
            </Badge>
          </li>
        ))}
      </ul>
      {list.conflictTotal > list.conflicts.length && <p className="text-muted-foreground">{t("more", { shown: list.conflicts.length, total: list.conflictTotal })}</p>}
    </div>
  );
}

function ClashList({ clashes, minutes, branchNames }: { clashes: OtherBranchClash[]; minutes: number; branchNames: Record<string, string> }) {
  const t = useTranslations("availability.clash");
  const tw = useTranslations("timetable.weekday");
  return (
    <ErrorBox testId="availability-clash">
      <p className="font-medium">{t("title")}</p>
      <p>{t("body", { minutes })}</p>
      <ul className="flex flex-col gap-1">
        {clashes.map((c, i) => {
          const branch = c.other.branchId && branchNames[c.other.branchId] ? t("atBranch", { branch: branchNames[c.other.branchId] }) : t("otherBranch");
          const values = { day: tw(String(c.weekday) as never), start: c.start, end: c.end, branch, otherStart: c.other.start, otherEnd: c.other.end, minutes };
          return <li key={i}>{t(c.travel ? "travel" : "overlap", values)}</li>;
        })}
      </ul>
    </ErrorBox>
  );
}

type Flow =
  | { step: "edit" }
  | { step: "clash"; clashes: OtherBranchClash[] }
  | { step: "confirm"; list: ConflictList }
  | { step: "saved"; list: ConflictList };

function BranchEditor({ b, timeZone, branchNames }: { b: AvailabilityBranchScreen; timeZone: string; branchNames: Record<string, string> }) {
  const t = useTranslations("availability");
  const te = useTranslations("errors");
  const tw = useTranslations("timetable.weekday");
  const router = useRouter();
  const ids = useId();
  const a = b.availability;
  const initial = a.current ?? a.upcoming[0] ?? null;
  const [state, setState] = useState(() => stateFrom(initial));
  const [validFrom, setValidFrom] = useState(a.today);
  const [revision, setRevision] = useState<string | null>(a.revision);
  const [flow, setFlow] = useState<Flow>({ step: "edit" });
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();
  const [dayErrors, setDayErrors] = useState<Partial<Record<Weekday, string>>>({});
  const [dateError, setDateError] = useState(false);
  // Days set to "Không rảnh" show as one line until opened (or touched), so the form is shorter on a phone (#359).
  const [opened, setOpened] = useState<Set<Weekday>>(() => new Set());
  // The day just opened by "Sửa": its status control takes focus once rendered, since the button is gone.
  const focusDay = useRef<Weekday | null>(null);

  const setDay = (w: Weekday, fn: (d: DayState) => DayState) => {
    setOpened((o) => (o.has(w) ? o : new Set(o).add(w)));
    setState((s) => ({ ...s, [w]: fn(s[w]) }));
    setFlow({ step: "edit" });
    setError(null);
    setDayErrors({});
  };

  function fail(err: AppError, weekdayAt: Weekday[]) {
    if (err.code === "availability.other_branch_clash") {
      const details = err.details as { clashes?: OtherBranchClash[] } | undefined;
      return setFlow({ step: "clash", clashes: details?.clashes ?? [] });
    }
    const errs: Partial<Record<Weekday, string>> = {};
    let elsewhere = false;
    for (const [field, code] of Object.entries(err.fields ?? {})) {
      const m = /^days\.(\d+)/.exec(field);
      if (field === "validFrom") setDateError(true);
      else if (m && weekdayAt[Number(m[1])]) errs[weekdayAt[Number(m[1])]] = code === "validation.invalid" ? t("form.timeError") : te(code as never);
      else elsewhere = true;
    }
    setDayErrors(errs);
    // A message for the whole form unless every problem was shown next to its field.
    if (elsewhere || Object.keys(err.fields ?? {}).length === 0) setError(err);
  }

  function run(confirmed: boolean) {
    const { days, weekdayAt } = payloadFrom(state);
    const input = { teacherId: a.teacherId, branchId: a.branchId, validFrom, days, revision };
    setError(null);
    setDayErrors({});
    setDateError(false);
    startTransition(async () => {
      try {
        if (!confirmed) {
          const preview: Result<{ otherBranch: OtherBranchClash[] } & ConflictList> = await previewAvailabilityAction(input);
          if (!preview.ok) return fail(preview.error, weekdayAt);
          if (preview.data.otherBranch.length) return setFlow({ step: "clash", clashes: preview.data.otherBranch });
          if (preview.data.conflictTotal > 0) return setFlow({ step: "confirm", list: preview.data });
        }
        const saved = await saveAvailabilityAction(input);
        if (!saved.ok) return fail(saved.error, weekdayAt);
        setRevision(saved.data.revision);
        setFlow({ step: "saved", list: saved.data });
        toast.success(t("form.saved"));
        router.refresh();
      } catch {
        setError({ code: "internal" });
      }
    });
  }

  const upcoming = a.upcoming;
  return (
    <Card data-testid="availability-branch" data-branch-id={b.branchId}>
      <CardHeader>
        <CardTitle>
          <h2>{b.branchName}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {a.current ? <PlanSummary plan={a.current} label={t("plan.current", { date: formatDate(a.current.validFrom) })} /> : upcoming.length === 0 && <p className="text-sm text-muted-foreground">{t("plan.none")}</p>}
        {upcoming.map((p) => (
          <PlanSummary key={p.validFrom} plan={p} label={t("plan.upcoming", { date: formatDate(p.validFrom) })} />
        ))}
        {b.writable && (
          <form
            className="flex flex-col gap-4 border-t pt-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              run(false);
            }}
          >
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${ids}-from`}>{t("form.validFrom")}</Label>
              <Input
                id={`${ids}-from`}
                type="date"
                value={validFrom}
                min={a.today}
                required
                onChange={(e) => {
                  setValidFrom(e.target.value);
                  setFlow({ step: "edit" });
                }}
                aria-invalid={dateError || undefined}
                aria-describedby={`${ids}-from-hint`}
              />
              <p id={`${ids}-from-hint`} className="text-xs text-muted-foreground">
                {t("form.validFromHint")}
              </p>
              {dateError && <p className="text-xs text-destructive">{t("form.validFromError")}</p>}
            </div>
            {WEEKDAYS.map((w) => {
              const s = state[w];
              const dayName = tw(String(w) as never);
              if (s.mode === "none" && !opened.has(w) && !dayErrors[w]) {
                return (
                  <div key={w} className="flex min-h-touch items-center justify-between gap-2 rounded-md border px-3" data-testid="availability-day" data-weekday={w} data-collapsed="true">
                    <p className="text-sm">
                      <span className="font-semibold">{dayName}</span>
                      <span className="text-muted-foreground"> · {t("form.mode.none")}</span>
                    </p>
                    <Button type="button" variant="ghost" size="sm" className="min-h-touch" aria-label={t("form.openDay", { day: dayName })} onClick={() => { focusDay.current = w; setOpened((o) => new Set(o).add(w)); }}>
                      {t("form.openDayShort")}
                    </Button>
                  </div>
                );
              }
              return (
                <fieldset key={w} className="flex flex-col gap-2 rounded-md border p-3" data-testid="availability-day" data-weekday={w}>
                  <legend className="px-1 text-sm font-semibold">{dayName}</legend>
                  <Select value={s.mode} onValueChange={(v) => setDay(w, (d) => ({ mode: v as Mode, ranges: v === "ranges" && d.ranges.length === 0 ? [{ ...DEFAULT_RANGE }] : d.ranges }))}>
                    <SelectTrigger
                      aria-label={t("form.dayStatus", { day: dayName })}
                      data-testid="availability-mode"
                      ref={(el) => {
                        if (el && focusDay.current === w) {
                          focusDay.current = null;
                          el.focus();
                        }
                      }}
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(["none", "ranges", "off"] as const).map((m) => (
                        <SelectItem key={m} value={m}>
                          {t(`form.mode.${m}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {s.mode === "ranges" && (
                    <div className="flex flex-col gap-2">
                      {s.ranges.map((r, i) => (
                        <div key={i} className="flex flex-wrap items-end gap-2" data-testid="availability-range">
                          <div className="flex min-w-28 flex-1 flex-col gap-1">
                            <Label htmlFor={`${ids}-${w}-${i}-s`} className="text-xs">
                              {t("form.from")}
                            </Label>
                            <Input
                              id={`${ids}-${w}-${i}-s`}
                              type="time"
                              value={r.start}
                              onChange={(e) => setDay(w, (d) => ({ ...d, ranges: d.ranges.map((x, j) => (j === i ? { ...x, start: e.target.value } : x)) }))}
                              aria-label={`${t("form.range", { n: i + 1 })}: ${t("form.from")}`}
                            />
                          </div>
                          <div className="flex min-w-28 flex-1 flex-col gap-1">
                            <Label htmlFor={`${ids}-${w}-${i}-e`} className="text-xs">
                              {t("form.to")}
                            </Label>
                            <Input
                              id={`${ids}-${w}-${i}-e`}
                              type="time"
                              value={r.end}
                              onChange={(e) => setDay(w, (d) => ({ ...d, ranges: d.ranges.map((x, j) => (j === i ? { ...x, end: e.target.value } : x)) }))}
                              aria-label={`${t("form.range", { n: i + 1 })}: ${t("form.to")}`}
                            />
                          </div>
                          <Button
                            type="button"
                            variant="ghost"
                            size="icon-touch"
                            aria-label={t("form.removeRange", { n: i + 1, day: dayName })}
                            onClick={() => setDay(w, (d) => ({ ...d, ranges: d.ranges.filter((_, j) => j !== i), mode: d.ranges.length === 1 ? "none" : d.mode }))}
                          >
                            <XIcon aria-hidden />
                          </Button>
                        </div>
                      ))}
                      {s.ranges.length < MAX_RANGES_PER_DAY && (
                        <Button type="button" variant="outline" size="lg" className="self-start" onClick={() => setDay(w, (d) => ({ ...d, ranges: [...d.ranges, { start: "13:00", end: "17:00" }] }))}>
                          <PlusIcon aria-hidden />
                          {t("form.addRange")}
                        </Button>
                      )}
                    </div>
                  )}
                  {dayErrors[w] && (
                    <p role="alert" className="text-sm text-destructive" data-testid="availability-day-error">
                      {dayErrors[w]}
                    </p>
                  )}
                </fieldset>
              );
            })}
            {flow.step === "clash" && <ClashList clashes={flow.clashes} minutes={a.travelBufferMinutes} branchNames={branchNames} />}
            {flow.step === "confirm" && <ConflictWarning list={flow.list} timeZone={timeZone} />}
            {flow.step === "saved" && flow.list.conflictTotal > 0 && <ConflictWarning list={flow.list} timeZone={timeZone} saved />}
            {error && <ErrorBox testId="availability-error">{te(error.code as never)}</ErrorBox>}
            <div className="flex flex-wrap gap-2">
              {flow.step === "confirm" ? (
                <>
                  <Button type="button" size="lg" disabled={pending} onClick={() => run(true)}>
                    {pending ? t("form.saving") : t("form.saveAnyway")}
                  </Button>
                  <Button type="button" size="lg" variant="outline" disabled={pending} onClick={() => setFlow({ step: "edit" })}>
                    {t("form.keepEditing")}
                  </Button>
                </>
              ) : (
                <Button type="submit" size="lg" disabled={pending}>
                  {pending ? t("form.saving") : t("form.save")}
                </Button>
              )}
            </div>
          </form>
        )}
      </CardContent>
    </Card>
  );
}

/** The editor of one teacher: a card per branch (the branches the signed-in user can see). */
export function AvailabilityEditor({ branches, timeZone, branchNames }: { branches: AvailabilityBranchScreen[]; timeZone: string; branchNames: Record<string, string> }) {
  return (
    <div className="flex flex-col gap-4">
      {branches.map((b) => (
        <BranchEditor key={b.branchId} b={b} timeZone={timeZone} branchNames={branchNames} />
      ))}
    </div>
  );
}

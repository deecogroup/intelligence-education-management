"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toLocal } from "@/features/classes/plan";
import { summarize } from "@/features/clashes/rules";
import { CLASH_OVERRIDE_REASON_CODES, type Clash, type ClashOverrideReasonCode, type ClashSeverity } from "@/features/clashes/types";
import { formatDate } from "@/lib/format/date";

// The clash panel of the class form (issue #100 AC2, AC4): every clash inline with the date and the
// clashing item (another branch's teacher is only "busy"), grouped by what it means for saving, and
// the reason picker for the roles that may save despite a teacher or student clash.

export type ClashPanelReport = {
  clashes: Clash[];
  canOverride: boolean;
  travelBufferMinutes?: number;
  sessionCount?: number;
  timeZone: string;
};

const GROUPS: ClashSeverity[] = ["block", "override", "warning"];
const GROUP_BADGE: Record<ClashSeverity, "destructive" | "warning" | "secondary"> = { block: "destructive", override: "warning", warning: "secondary" };
const COLLAPSED = 6;

export function ClashPanel({
  report,
  checking,
  reason,
  onReason,
  reasonError,
}: {
  report: ClashPanelReport | null;
  checking: boolean;
  reason: ClashOverrideReasonCode | "";
  onReason: (reason: ClashOverrideReasonCode) => void;
  reasonError: boolean;
}) {
  const t = useTranslations("classes.clash");
  const tp = useTranslations("roomCalendar.purpose");
  const tw = useTranslations("classes.weekdayShort");
  const ids = useId();
  const [expanded, setExpanded] = useState(false);
  if (!report && !checking) return null;

  const tz = report?.timeZone ?? "Asia/Ho_Chi_Minh";
  const range = (startsAt: string, endsAt: string) => `${toLocal(new Date(startsAt), tz).time}–${toLocal(new Date(endsAt), tz).time}`;
  const summary = report ? summarize(report.clashes, report.canOverride) : null;

  const text = (c: Clash): string => {
    switch (c.kind) {
      case "teacher": {
        if (c.with.kind === "session") {
          const values = { code: c.with.classCode, name: c.with.className, time: range(c.with.startsAt, c.with.endsAt) };
          return c.with.role === "substitute" ? t("teacherSubstitute", values) : t("teacherSession", values);
        }
        if (c.with.kind === "booking") return t("teacherBooking", { purpose: tp(c.with.purpose).toLowerCase(), time: range(c.with.startsAt, c.with.endsAt) });
        if (c.travel) return t("teacherTravel", { minutes: report?.travelBufferMinutes ?? 30 });
        return c.otherBranch ? t("teacherBusyOther") : t("teacherBusy");
      }
      case "teacher_unavailable":
        return c.reason === "day_off" ? t("dayOff") : t("outsideHours");
      case "room":
        return c.with.kind === "session"
          ? t("roomSession", { code: c.with.classCode, name: c.with.className, time: range(c.with.startsAt, c.with.endsAt) })
          : t("roomBooking", { purpose: tp(c.with.purpose).toLowerCase(), time: range(c.with.startsAt, c.with.endsAt) });
      case "student":
        if (c.with.separateMakeup) return t("studentMakeup", { name: c.fullName, code: c.studentCode, time: range(c.with.startsAt, c.with.endsAt) });
        return t("student", { name: c.fullName, code: c.studentCode, classCode: c.with.classCode, className: c.with.className, time: range(c.with.startsAt, c.with.endsAt) });
      case "closed_day":
        return t(c.scope === "center" ? "closedCenter" : "closedBranch", { name: c.holidayName });
      case "capacity":
        return c.roomCapacity !== null && c.count > c.roomCapacity
          ? t("capacityRoom", { count: c.count, room: c.roomCapacity })
          : t("capacityMax", { count: c.count, max: c.maxStudents ?? 0 });
    }
  };
  const when = (c: Clash) =>
    t("date", { weekday: tw(String(toLocal(new Date(c.startsAt), tz).weekday) as never), date: formatDate(c.date), time: range(c.startsAt, c.endsAt) });

  return (
    <section aria-labelledby={`${ids}-title`} aria-live="polite" className="flex flex-col gap-3 rounded-md border p-3" data-testid="clash-panel">
      <h3 id={`${ids}-title`} className="text-sm font-medium">
        {t("title")}
      </h3>
      {checking && (
        <p className="text-xs text-muted-foreground" data-testid="clash-checking">
          {t("checking")}
        </p>
      )}
      {report && !checking && report.clashes.length === 0 && (
        <p className="text-sm text-muted-foreground" data-testid="clash-none">
          {t("none", { count: report.sessionCount ?? 0 })}
        </p>
      )}
      {report && summary && (
        <>
          {summary.blocked && <p className="text-sm">{t("blockedIntro")}</p>}
          {!summary.blocked && summary.needsOverride && <p className="text-sm">{summary.canOverride ? t("overrideIntro") : t("managerOnly")}</p>}
          {!summary.blocked && !summary.needsOverride && report.clashes.length > 0 && <p className="text-sm">{t("warningIntro")}</p>}
          {GROUPS.map((severity) => {
            const items = report.clashes.filter((c) => c.severity === severity);
            if (items.length === 0) return null;
            const shown = expanded ? items : items.slice(0, COLLAPSED);
            return (
              <div key={severity} className="flex flex-col gap-2" data-testid={`clash-group-${severity}`}>
                <Badge variant={GROUP_BADGE[severity]} className="self-start">
                  {t(`groups.${severity}`)}
                </Badge>
                <ul className="flex flex-col gap-2">
                  {shown.map((c, i) => (
                    <li key={`${c.key}-${c.kind}-${i}`} className="flex flex-col gap-0.5 border-l-2 pl-2 text-sm md:flex-row md:gap-3" data-testid="clash-item" data-kind={c.kind} data-date={c.date}>
                      <span className="font-medium tabular-nums md:whitespace-nowrap">{when(c)}</span>
                      <span>{text(c)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
          {report.clashes.length > COLLAPSED && (
            <Button type="button" variant="outline" size="sm" className="min-h-touch self-start md:min-h-0" onClick={() => setExpanded((e) => !e)}>
              {expanded ? t("showLess") : t("showAll", { count: report.clashes.length })}
            </Button>
          )}
          {!summary.blocked && summary.needsOverride && summary.canOverride && (
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${ids}-reason`}>{t("reason")}</Label>
              <Select value={reason} onValueChange={(v) => onReason(v as ClashOverrideReasonCode)}>
                <SelectTrigger id={`${ids}-reason`} aria-invalid={reasonError || undefined} aria-describedby={reasonError ? `${ids}-reason-error` : undefined}>
                  <SelectValue placeholder={t("reasonPlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {CLASH_OVERRIDE_REASON_CODES.map((code) => (
                    <SelectItem key={code} value={code}>
                      {t(`reasons.${code}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {reasonError && (
                <p className="text-xs text-destructive" id={`${ids}-reason-error`}>
                  {t("reasonRequired")}
                </p>
              )}
            </div>
          )}
        </>
      )}
    </section>
  );
}

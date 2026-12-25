"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { formatDate, formatDateTime } from "@/lib/format/date";
import type { AppError } from "@/lib/errors";
import { deleteAbsenceAction, recordAbsenceAction } from "../../actions";
import { useFieldErrors } from "../../student-form";
import { DateInput } from "@/components/ui/date-input";

type Session = { id: string; startsAt: string; endsAt: string; status: string; className: string };
type Absence = {
  id: string;
  fromDate: string;
  toDate: string;
  reason: string | null;
  source: string;
  status: string;
  upcoming: boolean;
  version: number;
  sessions: Session[];
};

// Issue #96: the form (dates and reason) and the student's current and upcoming absences, each
// with the sessions it covers (AC1). Upcoming ones can be deleted (AC5).
export function AbsencePanel({ studentId, today, timeZone, absences }: { studentId: string; today: string; timeZone: string; absences: Absence[] }) {
  const t = useTranslations("students.absences");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);
  const [saved, setSaved] = useState<{ count: number; merged: boolean } | null>(null);
  const [formKey, setFormKey] = useState(0);
  const { ids, field, invalid, message } = useFieldErrors(error);

  const range = (a: { fromDate: string; toDate: string }) =>
    a.fromDate === a.toDate ? t("oneDay", { date: formatDate(a.fromDate) }) : t("range", { from: formatDate(a.fromDate), to: formatDate(a.toDate) });

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 className="text-base font-semibold">{t("record")}</h2>
          </CardTitle>
        </CardHeader>
        <CardContent>
          <form
            key={formKey}
            className="grid gap-4 sm:grid-cols-2"
            data-testid="absence-form"
            onSubmit={(e) => {
              e.preventDefault();
              const f = new FormData(e.currentTarget);
              setSaved(null);
              startTransition(async () => {
                const r = await recordAbsenceAction({
                  studentId,
                  fromDate: String(f.get("fromDate") ?? ""),
                  toDate: String(f.get("toDate") ?? ""),
                  reason: String(f.get("reason") ?? ""),
                });
                if (!r.ok) {
                  setError(r.error);
                  return;
                }
                setError(null);
                setSaved({ count: r.data.sessions.length, merged: r.data.merged });
                setFormKey((k) => k + 1);
              });
            }}
          >
            {field("fromDate", t("fromDate"), <DateInput id={`${ids}-fromDate`} name="fromDate" required min={today} defaultValue={today} {...invalid("fromDate")} />)}
            {field("toDate", t("toDate"), <DateInput id={`${ids}-toDate`} name="toDate" min={today} {...invalid("toDate")} />)}
            <div className="sm:col-span-2">
              {field("reason", t("reason"), <Input id={`${ids}-reason`} name="reason" required maxLength={500} autoComplete="off" {...invalid("reason")} />)}
            </div>
            {error && !error.fields && (
              <p role="alert" className="text-sm text-destructive sm:col-span-2">
                {message(error.code)}
              </p>
            )}
            {saved && (
              <p role="status" className="text-sm sm:col-span-2" data-testid="absence-saved">
                {t("saved", { count: saved.count })}
                {saved.merged ? ` ${t("merged")}` : null}
              </p>
            )}
            <div className="sm:col-span-2">
              <Button type="submit" disabled={pending} aria-busy={pending || undefined}>
                {pending ? t("saving") : t("save")}
              </Button>
            </div>
          </form>
        </CardContent>
      </Card>

      <section className="flex flex-col gap-3" data-testid="absence-list">
        <h2 className="text-base font-semibold">{t("list")}</h2>
        {absences.length === 0 ? <p className="text-sm text-muted-foreground">{t("none")}</p> : null}
        {absences.map((a) => (
          <Card key={a.id} data-testid="absence-item">
            <CardContent className="flex flex-col gap-3 pt-6">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex flex-col gap-1">
                  <p className="font-medium tabular-nums">{range(a)}</p>
                  {a.reason ? <p className="text-sm">{a.reason}</p> : null}
                  <p className="flex flex-wrap gap-2 text-xs text-muted-foreground">
                    <Badge variant={a.status === "recorded" ? "success" : "warning"}>{t(`status.${a.status}` as never)}</Badge>
                    {t(`source.${a.source}` as never)}
                  </p>
                </div>
                {a.upcoming && a.source === "staff" ? (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={pending}
                    aria-label={t("deleteLabel", { range: range(a) })}
                    onClick={() => {
                      if (!window.confirm(t("deleteConfirm"))) return;
                      startTransition(async () => {
                        const r = await deleteAbsenceAction({ id: a.id, studentId, version: a.version });
                        if (!r.ok) setError(r.error);
                      });
                    }}
                  >
                    <span className="md:hidden">{t("deleteShort")}</span>
                    <span className="hidden md:inline">{t("delete")}</span>
                  </Button>
                ) : null}
              </div>
              <div>
                <p className="text-sm font-medium">{t("sessions")}</p>
                {a.sessions.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("noSessions")}</p>
                ) : (
                  <ul className="mt-1 flex flex-col gap-1 text-sm" data-testid="absence-sessions">
                    {a.sessions.map((s) => (
                      <li key={s.id} className="tabular-nums">
                        {formatDateTime(new Date(s.startsAt), timeZone)} · {s.className}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </CardContent>
          </Card>
        ))}
      </section>
    </div>
  );
}

"use client";

import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { useRateText } from "@/components/pay-rates/rate-table";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { isIsoDay } from "@/features/pay-rates/form";
import type { PayRatesScreen, RatePreview } from "@/features/pay-rates/service";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { previewPayRateAction } from "./actions";

/** The sample session as chosen: a branch, a course ("" = no course-specific rate) and a day. */
export type Sample = { branchId: string; courseId: string; day: string };

export const initialSample = (screen: PayRatesScreen): Sample => ({ branchId: screen.branches[0]?.id ?? "", courseId: "", day: screen.today });

/** What the server answers for a sample, as words (shared by the panel and the add dialog's "preview with this rate"). */
export function PreviewResult({ preview, courses }: { preview: RatePreview; courses: PayRatesScreen["courses"] }) {
  const t = useTranslations("payRates");
  const text = useRateText();
  if (!preview.rate) {
    return (
      <p className="text-sm" data-testid="pay-rate-preview-none">
        {t("preview.none")}
      </p>
    );
  }
  const r = preview.rate;
  const courseName = courses.find((c) => c.id === r.courseId)?.name ?? null;
  return (
    <div className="flex flex-col gap-1" data-testid="pay-rate-preview-result" data-rate-id={r.id} data-scope={r.scope}>
      <p className="text-sm font-medium">
        {t("preview.applies", { rate: text.amount(r) })}
        {preview.draft && (
          <Badge variant="outline" className="ml-2">
            {t("preview.draft")}
          </Badge>
        )}
      </p>
      <p className="text-xs text-muted-foreground">{t("preview.appliesDetail", { scope: text.scope({ scope: r.scope, level: r.level, courseName }), date: formatDate(r.effectiveFrom) })}</p>
    </div>
  );
}

/** AC2: a sample session and which rate the pay build would use for it (the database picks it). */
export function PreviewPanel({ screen, sample, onSample }: { screen: PayRatesScreen; sample: Sample; onSample: (s: Sample) => void }) {
  const t = useTranslations("payRates");
  const te = useTranslations("errors");
  const ids = useId();
  const [pending, startTransition] = useTransition();
  const [preview, setPreview] = useState<RatePreview | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const set = (patch: Partial<Sample>) => {
    onSample({ ...sample, ...patch });
    setPreview(null);
  };
  const courses = screen.courses.filter((c) => c.branchIds.includes(sample.branchId));

  function run(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (!isIsoDay(sample.day) || !sample.branchId) return;
    startTransition(async () => {
      let result: Result<RatePreview>;
      try {
        result = await previewPayRateAction({ teacherId: screen.teacher.id, branchId: sample.branchId, courseId: sample.courseId || null, day: sample.day });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setPreview(null);
        return setError(result.error);
      }
      setPreview(result.data);
    });
  }

  return (
    <Card data-testid="pay-rate-preview">
      <CardHeader>
        <CardTitle>
          <h2>{t("preview.title")}</h2>
        </CardTitle>
        <CardDescription>{t("preview.intro")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <form onSubmit={run} noValidate className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {screen.branches.length > 1 && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-branch`}>{t("preview.branch")}</Label>
              <Select value={sample.branchId} onValueChange={(v) => set({ branchId: v, courseId: "" })}>
                <SelectTrigger id={`${ids}-branch`} data-testid="pay-rate-preview-branch">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {screen.branches.map((b) => (
                    <SelectItem key={b.id} value={b.id}>
                      {b.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          {screen.canEdit && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-course`}>{t("preview.course")}</Label>
              <Select value={sample.courseId || "none"} onValueChange={(v) => set({ courseId: v === "none" ? "" : v })}>
                <SelectTrigger id={`${ids}-course`} data-testid="pay-rate-preview-course">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">{t("preview.otherCourse")}</SelectItem>
                  {courses.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-day`}>{t("preview.day")}</Label>
            <Input id={`${ids}-day`} type="date" data-testid="pay-rate-preview-day" value={sample.day} onChange={(e) => set({ day: e.target.value })} />
          </div>
          <div className="sm:col-span-2 lg:col-span-3">
            <Button type="submit" size="lg" className="w-full md:h-10 md:w-auto md:px-4 md:text-sm" disabled={pending} data-testid="pay-rate-preview-run">
              {pending ? t("preview.running") : t("preview.run")}
            </Button>
          </div>
        </form>
        {error && (
          <p role="alert" className="text-sm text-destructive" data-testid="pay-rate-preview-error">
            {te((Object.values(error.fields ?? {})[0] ?? error.code) as never)}
          </p>
        )}
        {preview && (
          <div role="status" aria-live="polite" className="flex flex-col gap-2">
            <PreviewResult preview={preview} courses={screen.courses} />
            <p className="text-xs text-muted-foreground">{t("preview.note")}</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

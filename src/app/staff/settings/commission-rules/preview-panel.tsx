"use client";

import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { monthChoices, parsePreviewDraft, PREVIEW_ENROLMENT_KINDS, type PreviewDraft } from "@/features/commission-rules/form";
import type { PreviewLine, RulesScreen } from "@/features/commission-rules/service";
import type { AppError, ErrorCode, Result } from "@/lib/errors";
import { formatVnd } from "@/lib/format/money";
import { previewCommissionAction } from "./actions";
import { STACKED_ON_PHONE, useMonthInline, useMonthLabel, useRuleText } from "./rule-text";

/** The result table of a preview: each rule, what happened to it on the sample, and what it pays. */
export function PreviewTable({ lines, courses }: { lines: PreviewLine[]; courses: RulesScreen["courses"] }) {
  const t = useTranslations("commissionRules");
  const text = useRuleText();
  const monthLabel = useMonthInline();
  if (lines.length === 0) return <p className="text-sm text-muted-foreground" data-testid="preview-empty">{t("preview.noRules")}</p>;
  const courseName = (id: string | null) => courses.find((c) => c.id === id)?.name ?? null;
  return (
    <Table className={STACKED_ON_PHONE} data-testid="preview-table">
      <TableHeader>
        <TableRow>
          <TableHead>{t("preview.rule")}</TableHead>
          <TableHead>{t("preview.outcome")}</TableHead>
          <TableHead className="text-right">{t("preview.commission")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {lines.map((l) => (
          <TableRow key={l.ruleId} data-testid="preview-row" data-outcome={l.outcome} data-kind={l.kind}>
            <TableCell className="min-w-56 whitespace-normal max-md:w-full max-md:min-w-0">
              <div className="font-medium">
                {l.kind === "tier_bonus" ? t("preview.tier", { threshold: formatVnd(l.thresholdVnd), pays: text.tierPays(l) }) : text.pays(l)}
                {l.draft && <Badge variant="outline" className="ml-2">{t("preview.draft")}</Badge>}
              </div>
              <div className="text-xs text-muted-foreground">
                {t(`kinds.${l.kind}` as never)}
                {l.kind !== "tier_bonus" && ` · ${text.course(courseName(l.courseId))} · ${text.enrolmentKind(l.enrolmentKind)}`}
                {` · ${t("fromMonth", { month: monthLabel(l.fromMonth) })}`}
              </div>
            </TableCell>
            <TableCell className="min-w-44 whitespace-normal max-md:min-w-0">
              <Badge variant={l.outcome === "applies" ? "success" : "secondary"}>{t(`outcomes.${l.outcome}` as never)}</Badge>
            </TableCell>
            <TableCell className="text-right whitespace-nowrap tabular-nums max-md:ml-auto" data-testid="preview-commission">
              {l.commissionVnd === null ? "—" : formatVnd(l.commissionVnd)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export const initialPreviewDraft = (screen: RulesScreen): PreviewDraft => ({
  branchId: screen.branches[0]?.id ?? "",
  month: screen.currentMonth,
  courseId: "",
  enrolmentKind: "new",
  amount: "",
  firstPayment: true,
  revenue: "",
});

/** AC2: a sample payment and what every rule of the branch would pay on it (the database works it out). */
export function PreviewPanel({ screen, draft, onDraft }: { screen: RulesScreen; draft: PreviewDraft; onDraft: (d: PreviewDraft) => void }) {
  const t = useTranslations("commissionRules");
  const te = useTranslations("errors");
  const ids = useId();
  const monthLabel = useMonthLabel();
  const [pending, startTransition] = useTransition();
  const [lines, setLines] = useState<PreviewLine[] | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, ErrorCode>>({});
  const set = (patch: Partial<PreviewDraft>) => onDraft({ ...draft, ...patch });
  const courses = screen.courses.filter((c) => c.branchIds.includes(draft.branchId));
  const months = monthChoices(screen.currentMonth, 2);

  function run(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const parsed = parsePreviewDraft(draft);
    if (!parsed.ok) return setFieldErrors(parsed.errors);
    setFieldErrors({});
    startTransition(async () => {
      let result: Result<{ lines: PreviewLine[] }>;
      try {
        result = await previewCommissionAction(parsed.request);
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setLines(null);
        return setError(result.error);
      }
      setLines(result.data.lines);
    });
  }

  const err = (key: string) => fieldErrors[key];
  return (
    <Card data-testid="preview-panel">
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
              <Select value={draft.branchId} onValueChange={(v) => set({ branchId: v, courseId: "" })}>
                <SelectTrigger id={`${ids}-branch`} data-testid="preview-branch">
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
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-amount`}>{t("preview.amount")}</Label>
            <Input
              id={`${ids}-amount`}
              data-testid="preview-amount"
              inputMode="numeric"
              autoComplete="off"
              value={draft.amount}
              onChange={(e) => set({ amount: e.target.value })}
              aria-invalid={err("amount") ? true : undefined}
              aria-describedby={err("amount") ? `${ids}-amount-error` : undefined}
            />
            {err("amount") && (
              <p id={`${ids}-amount-error`} className="text-xs text-destructive">
                {te(err("amount") as never)}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-course`}>{t("preview.course")}</Label>
            <Select value={draft.courseId || "none"} onValueChange={(v) => set({ courseId: v === "none" ? "" : v })}>
              <SelectTrigger id={`${ids}-course`} data-testid="preview-course">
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
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-kind`}>{t("preview.enrolmentKind")}</Label>
            <Select value={draft.enrolmentKind} onValueChange={(v) => set({ enrolmentKind: v as PreviewDraft["enrolmentKind"] })}>
              <SelectTrigger id={`${ids}-kind`} data-testid="preview-kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PREVIEW_ENROLMENT_KINDS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {t(`enrolmentKinds.${k}` as never)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-month`}>{t("preview.month")}</Label>
            <Select value={draft.month} onValueChange={(v) => set({ month: v })}>
              <SelectTrigger id={`${ids}-month`} data-testid="preview-month">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {months.map((m) => (
                  <SelectItem key={m} value={m}>
                    {monthLabel(m)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-revenue`}>{t("preview.revenue")}</Label>
            <Input
              id={`${ids}-revenue`}
              data-testid="preview-revenue"
              inputMode="numeric"
              autoComplete="off"
              value={draft.revenue}
              onChange={(e) => set({ revenue: e.target.value })}
              aria-invalid={err("revenue") ? true : undefined}
              aria-describedby={`${ids}-revenue-help`}
            />
            <p id={`${ids}-revenue-help`} className={err("revenue") ? "text-xs text-destructive" : "text-xs text-muted-foreground"}>
              {err("revenue") ? te(err("revenue") as never) : t("preview.revenueHelp")}
            </p>
          </div>
          <label className="flex min-h-touch items-center gap-2 text-sm sm:col-span-2 md:min-h-0 lg:col-span-3">
            <input
              type="checkbox"
              data-testid="preview-first"
              className="size-5 accent-primary md:size-4"
              checked={draft.firstPayment}
              onChange={(e) => set({ firstPayment: e.target.checked })}
            />
            {t("preview.firstPayment")}
          </label>
          <div className="sm:col-span-2 lg:col-span-3">
            <Button type="submit" size="lg" className="w-full md:h-10 md:w-auto md:px-4 md:text-sm" disabled={pending} data-testid="preview-run">
              {pending ? t("preview.running") : t("preview.run")}
            </Button>
          </div>
        </form>
        {error && (
          <p role="alert" className="text-sm text-destructive" data-testid="preview-error">
            {te((Object.values(error.fields ?? {})[0] ?? error.code) as never)}
          </p>
        )}
        {lines && (
          <div className="flex flex-col gap-2" role="status" aria-live="polite">
            <PreviewTable lines={lines} courses={screen.courses} />
            <p className="text-xs text-muted-foreground">{t("preview.note")}</p>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import { formatDecimal } from "@/features/assessments/score";
import { CLASS_ASSESSMENT_KINDS, type ClassAssessmentKind } from "@/db/schema";
import type { AppError, ErrorCode, Result } from "@/lib/errors";
import { createSheetAction, updateSheetAction } from "./actions";
import { DateInput } from "@/components/ui/date-input";

export type SheetFormValues = { id: string; version: number; kind: ClassAssessmentKind; assessedOn: string; maxScore: string; scale: string };

// Add or change a class test (issue #173 AC1): the kind, the day and the scale (a top score and
// a free label, defaults row 73). Changing a sheet changes the scale of every score already
// entered (the database keeps them equal); a top score below a stored score is refused.
export function SheetFormDialog({
  classId,
  open,
  onOpenChange,
  sheet,
  today,
  onSaved,
}: {
  classId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The sheet being changed; null adds one. */
  sheet: SheetFormValues | null;
  /** Default test day for a new sheet (`YYYY-MM-DD`, the tenant's calendar). */
  today: string;
  /** After a new sheet is saved (the id), e.g. to open the score entry. */
  onSaved?: (id: string, created: boolean) => void;
}) {
  const t = useTranslations("assessments");
  const tk = useTranslations("assessments.kind");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [kind, setKind] = useState<ClassAssessmentKind | "">(sheet?.kind ?? "");
  const [assessedOn, setAssessedOn] = useState(sheet?.assessedOn ?? today);
  const [maxScore, setMaxScore] = useState(sheet ? formatDecimal(sheet.maxScore) : "");
  const [scale, setScale] = useState(sheet?.scale ?? "");
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();
  const fieldError = (name: string): ErrorCode | null => error?.fields?.[name] ?? null;
  const msg = (code: ErrorCode) => te(code as never, (error?.meta ?? {}) as never);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (pending) return;
    setError(null);
    startTransition(async () => {
      let result: Result<{ id: string }>;
      try {
        const values = { kind: kind || undefined, assessedOn, maxScore, scale };
        result = sheet
          ? await updateSheetAction({ ...values, id: sheet.id, version: sheet.version })
          : await createSheetAction({ ...values, classId });
      } catch {
        setError({ code: "internal" });
        return;
      }
      if (!result.ok) return setError(result.error);
      toast.success(t("form.saved"));
      onOpenChange(false);
      router.refresh();
      onSaved?.(result.data.id, !sheet);
    });
  }

  const general = error && Object.keys(error.fields ?? {}).length === 0 ? error : null;
  return (
    <Dialog open={open} onOpenChange={(o) => !pending && onOpenChange(o)}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="assessment-form">
        <DialogHeader>
          <DialogTitle>{sheet ? t("form.editTitle") : t("form.addTitle")}</DialogTitle>
          <DialogDescription>{sheet ? t("form.editDescription") : t("form.description")}</DialogDescription>
        </DialogHeader>
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${ids}-kind`}>{t("form.kind")}</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as ClassAssessmentKind)}>
              <SelectTrigger id={`${ids}-kind`} aria-required="true" aria-invalid={fieldError("kind") ? true : undefined} data-testid="assessment-kind">
                <SelectValue placeholder={t("form.kindPlaceholder")} />
              </SelectTrigger>
              <SelectContent>
                {CLASS_ASSESSMENT_KINDS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {tk(k)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fieldError("kind") && <p className="text-xs text-destructive">{msg(fieldError("kind")!)}</p>}
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${ids}-date`}>{t("form.assessedOn")}</Label>
            <DateInput
              id={`${ids}-date`}
              className="md:w-48"
              required
              value={assessedOn}
              aria-invalid={fieldError("assessedOn") ? true : undefined}
              onValueChange={(v) => { setAssessedOn(v); setError(null); }}
              data-testid="assessment-date"
            />
            {fieldError("assessedOn") && <p className="text-xs text-destructive">{msg(fieldError("assessedOn")!)}</p>}
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${ids}-max`}>{t("form.maxScore")}</Label>
            <Input
              id={`${ids}-max`}
              inputMode="decimal"
              autoComplete="off"
              required
              className="md:w-48"
              value={maxScore}
              aria-invalid={fieldError("maxScore") ? true : undefined}
              aria-describedby={`${ids}-max-hint${fieldError("maxScore") ? ` ${ids}-max-error` : ""}`}
              onChange={(e) => setMaxScore(e.target.value)}
              data-testid="assessment-max"
            />
            <p className="text-xs text-muted-foreground" id={`${ids}-max-hint`}>
              {t("form.maxScoreHint")}
            </p>
            {fieldError("maxScore") && (
              <p className="text-xs text-destructive" id={`${ids}-max-error`} role="alert">
                {msg(fieldError("maxScore")!)}
              </p>
            )}
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${ids}-scale`}>{t("form.scale")}</Label>
            <Input
              id={`${ids}-scale`}
              value={scale}
              maxLength={50}
              autoComplete="off"
              required
              aria-invalid={fieldError("scale") ? true : undefined}
              aria-describedby={`${ids}-scale-hint`}
              onChange={(e) => setScale(e.target.value)}
              data-testid="assessment-scale"
            />
            <p className="text-xs text-muted-foreground" id={`${ids}-scale-hint`}>
              {t("form.scaleHint")}
            </p>
            {fieldError("scale") && <p className="text-xs text-destructive">{msg(fieldError("scale")!)}</p>}
          </div>
          {general && (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              {general.code === "internal" ? t("form.saveFailed") : msg(general.code)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" onClick={() => onOpenChange(false)} disabled={pending}>
              {t("form.cancel")}
            </Button>
            <Button type="submit" className="h-touch md:h-10" disabled={pending} data-testid="assessment-form-save">
              {pending ? t("form.saving") : t("form.save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

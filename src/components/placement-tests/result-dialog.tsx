"use client";

import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DateInput } from "@/components/ui/date-input";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { formatDecimal } from "@/features/assessments/score";
import type { PlacementResultView } from "@/features/placement-tests/types";
import type { AppError, Result } from "@/lib/errors";

// Enter, change or remove the result of a placement test (issue #165 AC2, AC3): date, score with its
// maximum, scale label, level and a comment. Used on the lead's profile (office roles) and on the
// assigned teacher's page, so it takes the two Server Actions as props. The server checks every rule
// again; the form only explains them. Mobile-first: one column, 44 px touch targets.

type Save = (input: unknown) => Promise<Result<{ assessmentId: string }>>;
type Remove = (input: unknown) => Promise<Result<{ assessmentId: string }>>;

const FIELDS = ["assessedOn", "score", "maxScore", "scale", "level", "comment"] as const;

export function PlacementResultDialog({
  placementTestId,
  studentName,
  existing,
  today,
  save,
  remove,
  size = "default",
  variant = "default",
}: {
  placementTestId: string;
  studentName: string;
  /** The stored result when changing it. */
  existing: PlacementResultView | null;
  /** The center's local date, the default day of a new result. */
  today: string;
  save: Save;
  remove: Remove;
  size?: "sm" | "default";
  variant?: "default" | "outline";
}) {
  const t = useTranslations("placementTests.result");
  const te = useTranslations("errors");
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [form, setForm] = useState(() => initial(existing, today));
  const set = (name: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [name]: e.target.value }));

  function openChange(next: boolean) {
    if (!next && inFlight.current) return;
    if (next) {
      setForm(initial(existing, today));
      setError(null);
      setConfirmRemove(false);
    }
    setOpen(next);
  }

  function run<T>(call: () => Promise<Result<T>>, done: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      let result: Result<T>;
      try {
        result = await call();
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        toast.success(done);
        setOpen(false);
        return;
      }
      setError(result.error);
    });
  }

  function submit() {
    run(
      () =>
        save({
          placementTestId,
          assessedOn: form.assessedOn,
          score: form.score,
          maxScore: form.maxScore,
          scale: form.scale,
          level: form.level,
          comment: form.comment,
          ...(existing ? { version: existing.version } : {}),
        }),
      t("saved"),
    );
  }

  const fieldText = (name: string): string | null => {
    const code = error?.fields?.[name];
    if (!code) return null;
    if (code === "validation.required") return name === "result" ? t("needOne") : name === "assessedOn" ? t("dateError") : t("required");
    if (code === "validation.too_long") return t("tooLong");
    return te(code as never, { max: formatMax(form.maxScore) } as never);
  };
  const general = error && !(error.fields && Object.keys(error.fields).some((f) => f === "result" || (FIELDS as readonly string[]).includes(f))) ? error : null;
  const resultError = fieldText("result");

  const field = (name: (typeof FIELDS)[number], label: string, input: React.ReactNode, hint?: string) => (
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
  const invalid = (name: string) => (error?.fields?.[name] ? { "aria-invalid": true, "aria-describedby": `${ids}-${name}-error` } : {});

  return (
    <Dialog open={open} onOpenChange={openChange}>
      <Button type="button" size={size} variant={variant} className="h-touch md:h-10" onClick={() => openChange(true)} data-testid={existing ? "edit-placement-result" : "enter-placement-result"}>
        {existing ? t("edit") : t("enter")}
      </Button>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="placement-result-dialog" onInteractOutside={(e) => pending && e.preventDefault()}>
        {confirmRemove && existing ? (
          <>
            <DialogHeader>
              <DialogTitle>{t("removeTitle")}</DialogTitle>
              <DialogDescription>{t("removeBody")}</DialogDescription>
            </DialogHeader>
            {error && (
              <p className="text-sm text-destructive" role="alert" data-testid="placement-result-error">
                {te(error.code as never)}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => setConfirmRemove(false)}>
                {t("cancel")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                className="h-touch md:h-10"
                disabled={pending}
                onClick={() => run(() => remove({ assessmentId: existing.assessmentId, version: existing.version }), t("removed"))}
                data-testid="remove-placement-result-confirm"
              >
                {pending ? t("removing") : t("removeConfirm")}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t("title")}</DialogTitle>
              <DialogDescription>{t("description", { name: studentName })}</DialogDescription>
            </DialogHeader>
            <form
              className="flex flex-col gap-4"
              noValidate
              onSubmit={(e) => {
                e.preventDefault();
                submit();
              }}
            >
              {field("assessedOn", t("assessedOn"), <DateInput id={`${ids}-assessedOn`} required value={form.assessedOn} onValueChange={(v) => setForm((f) => ({ ...f, assessedOn: v }))} {...invalid("assessedOn")} />)}
              <div className="grid grid-cols-2 gap-4">
                {field("score", t("score"), <Input id={`${ids}-score`} inputMode="decimal" autoComplete="off" value={form.score} onChange={set("score")} {...invalid("score")} data-testid="placement-score" />)}
                {field("maxScore", t("maxScore"), <Input id={`${ids}-maxScore`} inputMode="decimal" autoComplete="off" value={form.maxScore} onChange={set("maxScore")} {...invalid("maxScore")} data-testid="placement-max-score" />)}
              </div>
              <p className="-mt-2 text-xs text-muted-foreground">{t("scoreHint")}</p>
              {field("scale", t("scale"), <Input id={`${ids}-scale`} maxLength={50} autoComplete="off" value={form.scale} onChange={set("scale")} {...invalid("scale")} data-testid="placement-scale" />, t("scaleHint"))}
              {field("level", t("level"), <Input id={`${ids}-level`} maxLength={50} autoComplete="off" value={form.level} onChange={set("level")} {...invalid("level")} data-testid="placement-level" />, t("levelHint"))}
              {field("comment", t("comment"), <Textarea id={`${ids}-comment`} maxLength={2000} rows={3} value={form.comment} onChange={set("comment")} {...invalid("comment")} data-testid="placement-comment" />)}
              {resultError && (
                <p className="text-sm text-destructive" role="alert" data-testid="placement-need-one">
                  {resultError}
                </p>
              )}
              {general && (
                <p className="text-sm text-destructive" role="alert" data-testid="placement-result-error">
                  {general.code === "conflict.stale" || general.code === "placement_tests.result_exists" ? t("stale") : te(general.code as never)}
                </p>
              )}
              <DialogFooter className="gap-2 sm:justify-between">
                {existing ? (
                  <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => setConfirmRemove(true)} data-testid="remove-placement-result">
                    {t("remove")}
                  </Button>
                ) : (
                  <span />
                )}
                <span className="flex flex-col-reverse gap-2 sm:flex-row">
                  <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => openChange(false)}>
                    {t("cancel")}
                  </Button>
                  <Button type="submit" className="h-touch md:h-10" disabled={pending} data-testid="save-placement-result">
                    {pending ? t("saving") : t("save")}
                  </Button>
                </span>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function initial(existing: PlacementResultView | null, today: string) {
  return {
    assessedOn: existing?.assessedOn ?? today,
    score: formatDecimal(existing?.score),
    maxScore: formatDecimal(existing?.maxScore),
    scale: existing?.scale ?? "",
    level: existing?.level ?? "",
    comment: existing?.comment ?? "",
  };
}

const formatMax = (v: string) => v.trim() || "?";

"use client";

import { PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { MAX_ADJUSTMENT_NOTE, PAY_ADJUSTMENT_KINDS, adjustmentKindOf, parseAdjustmentDraft, type PayAdjustmentKind } from "@/features/payroll/form";
import type { CorrectableLine } from "@/features/payroll/review";
import type { AdjustmentBranch } from "@/features/payroll/service";
import type { AppError, ErrorCode, Result } from "@/lib/errors";
import { formatDate, formatDateRange } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { addAdjustmentAction } from "../../../actions";

// "Thêm thưởng / khấu trừ" (issue #143 AC1): the kind, a positive amount, the branch (the ones the caller may write at,
// with no approved part) and a required note (defaults row 64). The part's version is the one the page was rendered
// with (null when the branch has no part yet): a change made meanwhile answers `conflict.stale` and the page reloads.
// #317: a tick box names an earlier approved line this one corrects ("Dòng cần sửa", grouped by earlier period, same teacher
// and branch). Ticked with nothing to choose, or nothing chosen, blocks the save: an adjustment is never saved unlinked by accident.
export function AdjustmentDialog({ periodId, teacherId, branches, correctable = [] }: { periodId: string; teacherId: string; branches: AdjustmentBranch[]; correctable?: CorrectableLine[] }) {
  const t = useTranslations("payroll.adjust");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [kind, setKind] = useState<PayAdjustmentKind>("bonus");
  const [amount, setAmount] = useState("");
  const [note, setNote] = useState("");
  const [branchId, setBranchId] = useState(branches.length === 1 ? branches[0].id : "");
  const [fieldErrors, setFieldErrors] = useState<Record<string, ErrorCode>>({});
  const [error, setError] = useState<AppError | null>(null);
  const [correcting, setCorrecting] = useState(false);
  const [lineId, setLineId] = useState("");
  const tc = useTranslations("payroll.adjust.correction");
  const choices = correctable.filter((l) => l.branchId === branchId);
  const chosen = choices.find((l) => l.id === lineId);
  const lineText = (l: CorrectableLine) =>
    l.kind === "session"
      ? tc("sessionOption", { date: l.sessionDay ? formatDate(l.sessionDay) : "", class: l.className ?? "", amount: formatVnd(l.amountVnd) })
      : tc("adjustmentOption", { kind: t(`kinds.${adjustmentKindOf(l.amountVnd)}` as never), amount: formatVnd(Math.abs(l.amountVnd)), note: l.note ?? "" });
  const periodLabel = (l: CorrectableLine) => formatDateRange(l.periodStartsOn, l.periodEndsOn);
  const groups = choices.reduce<{ periodId: string; label: string; lines: CorrectableLine[] }[]>((acc, l) => {
    const g = acc.find((x) => x.periodId === l.periodId);
    if (g) g.lines.push(l);
    else acc.push({ periodId: l.periodId, label: periodLabel(l), lines: [l] });
    return acc;
  }, []);

  function reset() {
    setCorrecting(false);
    setLineId("");
    setKind("bonus");
    setAmount("");
    setNote("");
    setBranchId(branches.length === 1 ? branches[0].id : "");
    setFieldErrors({});
    setError(null);
  }

  function save(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const parsed = parseAdjustmentDraft({ kind, amount, note, branchId });
    if (!parsed.ok) return setFieldErrors(parsed.errors);
    setFieldErrors({});
    const branch = branches.find((b) => b.id === parsed.adjustment.branchId);
    if (!branch) return setFieldErrors({ branchId: "validation.required" });
    if (correcting && !chosen) return setFieldErrors({ correctsLineId: choices.length === 0 ? "pay_statement.correction_invalid" : "validation.required" });
    startTransition(async () => {
      let result: Result<unknown>;
      try {
        result = await addAdjustmentAction({ periodId, teacherId, branchId: branch.id, statementVersion: branch.statementVersion, kind, amountVnd: parsed.adjustment.amountVnd, note: parsed.adjustment.note, correctsLineId: correcting ? chosen!.id : null });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        if (result.error.code === "pay_statement.correction_invalid") {
          setFieldErrors({ correctsLineId: "pay_statement.correction_invalid" });
          return;
        }
        setError(result.error);
        if (result.error.code === "conflict.stale" || result.error.code === "pay_statement.locked") router.refresh();
        return;
      }
      toast.success(t("added"));
      setOpen(false);
      reset();
      router.refresh();
    });
  }

  const fe = (key: string) => fieldErrors[key];
  const fieldError = (key: string) =>
    fe(key) && (
      <p id={`${ids}-${key}-error`} className="text-xs text-destructive">
        {te(fe(key) as never)}
      </p>
    );
  // The correction's own refusal: nothing chosen (our text) or the server's `pay_statement.correction_invalid`.
  const correctionError = () =>
    fe("correctsLineId") && (
      <p id={`${ids}-correctsLineId-error`} role="alert" className="text-xs text-destructive" data-testid="adjustment-correct-error">
        {fe("correctsLineId") === "validation.required" ? tc("required") : te(fe("correctsLineId") as never)}
      </p>
    );
  const errId = (key: string) => (fe(key) ? `${ids}-${key}-error` : undefined);

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" data-testid="adjustment-add-open">
          <PlusIcon aria-hidden />
          {t("add")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-md grid-cols-[minmax(0,1fr)]" data-testid="adjustment-dialog">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("intro")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} noValidate className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-kind`}>{t("kind")}</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as PayAdjustmentKind)}>
              <SelectTrigger id={`${ids}-kind`} data-testid="adjustment-kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAY_ADJUSTMENT_KINDS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {t(`kinds.${k}` as never)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-branch`}>{t("branch")}</Label>
            <Select
              value={branchId || undefined}
              onValueChange={(v) => {
                setBranchId(v);
                setLineId("");
                setFieldErrors((f) => Object.fromEntries(Object.entries(f).filter(([k]) => k !== "correctsLineId")));
              }}
            >
              <SelectTrigger id={`${ids}-branch`} data-testid="adjustment-branch" aria-invalid={fe("branchId") ? true : undefined} aria-describedby={errId("branchId")}>
                <SelectValue placeholder={t("choose")} />
              </SelectTrigger>
              <SelectContent>
                {branches.map((b) => (
                  <SelectItem key={b.id} value={b.id}>
                    {b.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fieldError("branchId")}
          </div>
          <div className="flex flex-col gap-3" data-testid="adjustment-correction">
            <label className="flex min-h-touch items-start gap-2 text-sm md:min-h-0">
              <input
                type="checkbox"
                className="mt-0.5 size-4"
                checked={correcting}
                onChange={(e) => {
                  setCorrecting(e.target.checked);
                  setLineId("");
                  setFieldErrors((f) => Object.fromEntries(Object.entries(f).filter(([k]) => k !== "correctsLineId")));
                }}
                data-testid="adjustment-correct-toggle"
              />
              <span>{tc("check")}</span>
            </label>
            {correcting &&
              (!branchId ? (
                <p role="status" className="text-sm text-muted-foreground" data-testid="adjustment-correct-need-branch">
                  {tc("needBranch")}
                </p>
              ) : choices.length === 0 ? (
                <div className="flex flex-col gap-1.5">
                  <p role="status" className="rounded-md border border-dashed p-3 text-sm" data-testid="adjustment-correct-empty">
                    {tc("empty")}
                  </p>
                  {correctionError()}
                </div>
              ) : (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${ids}-corrects`}>
                    {tc("label")} <span aria-hidden>*</span>
                  </Label>
                  <Select
                    value={lineId || undefined}
                    onValueChange={(v) => {
                      setLineId(v);
                      setFieldErrors((f) => Object.fromEntries(Object.entries(f).filter(([k]) => k !== "correctsLineId")));
                    }}
                  >
                    <SelectTrigger
                      id={`${ids}-corrects`}
                      data-testid="adjustment-correct-line"
                      aria-invalid={fe("correctsLineId") ? true : undefined}
                      aria-describedby={`${ids}-corrects-help ${errId("correctsLineId") ?? ""}`.trim()}
                    >
                      <SelectValue placeholder={tc("choose")} />
                    </SelectTrigger>
                    <SelectContent>
                      {groups.map((g) => (
                        <SelectGroup key={g.periodId}>
                          <SelectLabel>{tc("group", { period: g.label })}</SelectLabel>
                          {g.lines.map((l) => (
                            <SelectItem key={l.id} value={l.id} data-testid="adjustment-correct-option">
                              {lineText(l)}
                            </SelectItem>
                          ))}
                        </SelectGroup>
                      ))}
                    </SelectContent>
                  </Select>
                  <p id={`${ids}-corrects-help`} className="text-xs text-muted-foreground">
                    {tc("help")}
                  </p>
                  {chosen && (
                    <p role="status" className="text-xs font-medium" data-testid="adjustment-correct-picked">
                      {chosen.kind === "session"
                        ? tc("pickedSession", { date: chosen.sessionDay ? formatDate(chosen.sessionDay) : "", class: chosen.className ?? "", amount: formatVnd(chosen.amountVnd), period: periodLabel(chosen) })
                        : tc("pickedAdjustment", { kind: t(`kinds.${adjustmentKindOf(chosen.amountVnd)}` as never), amount: formatVnd(Math.abs(chosen.amountVnd)), period: periodLabel(chosen) })}
                    </p>
                  )}
                  {correctionError()}
                </div>
              ))}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-amount`}>{t("amount")}</Label>
            <Input
              id={`${ids}-amount`}
              data-testid="adjustment-amount"
              inputMode="numeric"
              autoComplete="off"
              value={amount}
              onChange={(e) => setAmount(e.target.value)}
              aria-invalid={fe("amount") ? true : undefined}
              aria-describedby={`${ids}-amount-help ${errId("amount") ?? ""}`.trim()}
            />
            <p id={`${ids}-amount-help`} className="text-xs text-muted-foreground">
              {t("amountHelp")}
            </p>
            {fieldError("amount")}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-note`}>{t("note")}</Label>
            <Textarea
              id={`${ids}-note`}
              data-testid="adjustment-note"
              value={note}
              maxLength={MAX_ADJUSTMENT_NOTE}
              onChange={(e) => setNote(e.target.value)}
              aria-invalid={fe("note") ? true : undefined}
              aria-describedby={`${ids}-note-help ${errId("note") ?? ""}`.trim()}
            />
            <p id={`${ids}-note-help`} className="text-xs text-muted-foreground">
              {t("noteHelp")}
            </p>
            {fieldError("note")}
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive" data-testid="adjustment-error">
              {te((Object.values(error.fields ?? {})[0] ?? error.code) as never)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={() => setOpen(false)}>
              {t("cancel")}
            </Button>
            <Button type="submit" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={pending} data-testid="adjustment-save">
              {pending ? t("saving") : t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

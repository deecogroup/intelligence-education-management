"use client";

import { PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { MAX_ADJUSTMENT_NOTE, PAY_ADJUSTMENT_KINDS, parseAdjustmentDraft, type PayAdjustmentKind } from "@/features/payroll/form";
import type { AdjustmentBranch } from "@/features/payroll/service";
import type { AppError, ErrorCode, Result } from "@/lib/errors";
import { addAdjustmentAction } from "../../../actions";

// "Thêm thưởng / khấu trừ" (issue #143 AC1): the kind, a positive amount, the branch (the ones the caller may write at,
// with no approved part) and a required note (defaults row 64). The part's version is the one the page was rendered
// with (null when the branch has no part yet): a change made meanwhile answers `conflict.stale` and the page reloads.
export function AdjustmentDialog({ periodId, teacherId, branches }: { periodId: string; teacherId: string; branches: AdjustmentBranch[] }) {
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

  function reset() {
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
    startTransition(async () => {
      let result: Result<unknown>;
      try {
        result = await addAdjustmentAction({ periodId, teacherId, branchId: branch.id, statementVersion: branch.statementVersion, kind, amountVnd: parsed.adjustment.amountVnd, note: parsed.adjustment.note });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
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
            <Select value={branchId || undefined} onValueChange={(v) => setBranchId(v)}>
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

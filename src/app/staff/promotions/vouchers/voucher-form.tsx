"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toaster";
import { emptyVoucherDraft, MAX_VOUCHER_BATCH, parseVoucherDraft, type VoucherDraft } from "@/features/vouchers/form";
import type { VouchersScreen } from "@/features/vouchers/service";
import type { AppError, ErrorCode, Result } from "@/lib/errors";
import { createVouchersAction } from "../voucher-actions";

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

/**
 * The voucher form (AC1): one or many codes (typed, or random with an optional prefix), an amount or a percent,
 * a required expiry and a usage limit (default 1). The owner only; the server checks everything again.
 */
export function VoucherFormDialog({ screen, trigger }: { screen: VouchersScreen; trigger: ReactNode }) {
  const t = useTranslations("vouchers");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const initial = () => emptyVoucherDraft(screen.branches[0]?.id ?? "");
  const [draft, setDraft] = useState<VoucherDraft>(initial);
  const [fieldErrors, setFieldErrors] = useState<Record<string, ErrorCode>>({});
  const [error, setError] = useState<AppError | null>(null);

  const set = (patch: Partial<VoucherDraft>, clear: string[] = []) => {
    setDraft((d) => ({ ...d, ...patch }));
    setFieldErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !clear.includes(k))));
  };
  const fe = (key: string) => fieldErrors[key];
  const errorId = (key: string) => (fe(key) ? `${ids}-${key}-error` : undefined);
  const fieldError = (key: string) =>
    fe(key) && (
      <p id={`${ids}-${key}-error`} className="text-xs text-destructive" data-testid={`voucher-error-${key}`}>
        {te(fe(key) as never)}
      </p>
    );
  const summary = error && !Object.keys(error.fields ?? {}).length ? te(error.code as never) : null;

  function close(v: boolean) {
    setOpen(v);
    if (!v) {
      setDraft(initial());
      setFieldErrors({});
      setError(null);
    }
  }

  function save() {
    setError(null);
    const parsed = parseVoucherDraft(draft);
    if (!parsed.ok) return setFieldErrors(parsed.errors);
    setFieldErrors({});
    startTransition(async () => {
      let result: Result<{ count: number }>;
      try {
        result = await createVouchersAction(parsed.body);
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setFieldErrors(result.error.fields ?? {});
        return setError(result.error);
      }
      toast.success(t("created", { count: result.data.count }));
      close(false);
      router.refresh();
    });
  }

  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent className="max-h-[90dvh] max-w-xl grid-cols-[minmax(0,1fr)] overflow-y-auto" data-testid="voucher-dialog">
        <DialogHeader>
          <DialogTitle>{t("addTitle")}</DialogTitle>
          <DialogDescription>{t("addIntro")}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          {screen.branches.length > 1 && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-branch`}>{t("form.branch")}</Label>
              <select id={`${ids}-branch`} data-testid="voucher-branch" className={nativeSelect} value={draft.branchId} onChange={(e) => set({ branchId: e.target.value })}>
                {screen.branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </div>
          )}

          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-sm font-medium">{t("form.mode")}</legend>
            <div className="flex flex-wrap gap-4">
              {(["typed", "generated"] as const).map((m) => (
                <label key={m} className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
                  <input type="radio" name={`${ids}-mode`} className="size-5 accent-primary md:size-4" data-testid={`voucher-mode-${m}`} checked={draft.mode === m} onChange={() => set({ mode: m }, ["codes", "count", "prefix"])} />
                  {m === "typed" ? t("form.modeTyped") : t("form.modeGenerated")}
                </label>
              ))}
            </div>
          </fieldset>

          {draft.mode === "typed" ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-codes`}>{t("form.codes")}</Label>
              <textarea
                id={`${ids}-codes`}
                data-testid="voucher-codes"
                rows={3}
                autoComplete="off"
                autoCapitalize="characters"
                className="flex w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:text-sm"
                value={draft.codes}
                onChange={(e) => set({ codes: e.target.value }, ["codes"])}
                aria-invalid={fe("codes") ? true : undefined}
                aria-describedby={errorId("codes")}
              />
              {fieldError("codes") ?? <p className="text-xs text-muted-foreground">{t("form.codesHint")}</p>}
            </div>
          ) : (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-count`}>{t("form.count")}</Label>
                <Input id={`${ids}-count`} data-testid="voucher-count" inputMode="numeric" autoComplete="off" value={draft.count} onChange={(e) => set({ count: e.target.value }, ["count"])} aria-invalid={fe("count") ? true : undefined} aria-describedby={errorId("count")} />
                {fieldError("count") ?? <p className="text-xs text-muted-foreground">{t("form.countHint", { max: MAX_VOUCHER_BATCH })}</p>}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-prefix`}>{t("form.prefix")}</Label>
                <Input id={`${ids}-prefix`} data-testid="voucher-prefix" autoComplete="off" maxLength={16} value={draft.prefix} onChange={(e) => set({ prefix: e.target.value }, ["prefix"])} aria-invalid={fe("prefix") ? true : undefined} aria-describedby={errorId("prefix")} />
                {fieldError("prefix") ?? <p className="text-xs text-muted-foreground">{t("form.prefixHint")}</p>}
              </div>
            </div>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-type`}>{t("form.type")}</Label>
              <select id={`${ids}-type`} data-testid="voucher-type" className={nativeSelect} value={draft.discountType} onChange={(e) => set({ discountType: e.target.value as VoucherDraft["discountType"] }, ["percentBp", "amountVnd"])}>
                <option value="percent">{t("form.percentType")}</option>
                <option value="amount">{t("form.amountType")}</option>
              </select>
            </div>
            {draft.discountType === "percent" ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-percent`}>{t("form.percent")}</Label>
                <Input id={`${ids}-percent`} data-testid="voucher-percent" inputMode="decimal" autoComplete="off" value={draft.percent} onChange={(e) => set({ percent: e.target.value }, ["percentBp"])} aria-invalid={fe("percentBp") ? true : undefined} aria-describedby={errorId("percentBp")} />
                {fieldError("percentBp") ?? <p className="text-xs text-muted-foreground">{t("form.percentHint")}</p>}
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-amount`}>{t("form.amount")}</Label>
                <Input id={`${ids}-amount`} data-testid="voucher-amount" inputMode="numeric" autoComplete="off" value={draft.amount} onChange={(e) => set({ amount: e.target.value }, ["amountVnd"])} aria-invalid={fe("amountVnd") ? true : undefined} aria-describedby={errorId("amountVnd")} />
                {fieldError("amountVnd") ?? <p className="text-xs text-muted-foreground">{t("form.amountHint")}</p>}
              </div>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-expires`}>{t("form.expiresOn")}</Label>
              <DateInput id={`${ids}-expires`} data-testid="voucher-expires-on" value={draft.expiresOn} onValueChange={(v) => set({ expiresOn: v }, ["expiresOn"])} aria-invalid={fe("expiresOn") ? true : undefined} aria-describedby={errorId("expiresOn")} />
              {fieldError("expiresOn") ?? <p className="text-xs text-muted-foreground">{t("form.expiresOnHint")}</p>}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-limit`}>{t("form.usageLimit")}</Label>
              <Input id={`${ids}-limit`} data-testid="voucher-usage-limit" inputMode="numeric" autoComplete="off" value={draft.usageLimit} onChange={(e) => set({ usageLimit: e.target.value }, ["usageLimit"])} aria-invalid={fe("usageLimit") ? true : undefined} aria-describedby={errorId("usageLimit")} />
              {fieldError("usageLimit") ?? <p className="text-xs text-muted-foreground">{t("form.usageLimitHint")}</p>}
            </div>
          </div>

          {summary && (
            <p role="alert" className="text-sm text-destructive" data-testid="voucher-error">
              {summary}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={() => close(false)}>
              {t("form.cancel")}
            </Button>
            <Button type="submit" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={pending} data-testid="voucher-save">
              {t("form.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

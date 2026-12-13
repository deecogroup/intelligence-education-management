"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { toast } from "@/components/ui/toaster";
import { emptyPromotionDraft, formatPercentBp, MAX_RENEWAL_WINDOW_DAYS, parsePromotionDraft, PROMOTION_DISCOUNT_TYPES, PROMOTION_KINDS, PROMOTION_NAME_MAX, type PromotionDraft } from "@/features/promotions/form";
import type { PromotionItem, PromotionsScreen } from "@/features/promotions/service";
import type { AppError, ErrorCode, Result } from "@/lib/errors";
import { createPromotionAction, updatePromotionAction } from "./actions";
import { DateInput } from "@/components/ui/date-input";

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none md:h-10 md:text-sm";

function draftOf(p: PromotionItem): PromotionDraft {
  return {
    name: p.name,
    kind: p.kind,
    renewalWindowDays: p.renewalWindowDays !== null ? String(p.renewalWindowDays) : "",
    discountType: p.discountType,
    percent: p.percentBp !== null ? formatPercentBp(p.percentBp) : "",
    amount: p.amountVnd !== null ? String(p.amountVnd) : "",
    allCourses: p.allCourses,
    courseIds: p.courses.map((c) => c.id),
    allBranches: p.allBranches,
    branchIds: p.branches.map((b) => b.id),
    validFrom: p.validFrom,
    validTo: p.validTo ?? "",
    combinable: p.combinable,
    usageLimit: p.usageLimit !== null ? String(p.usageLimit) : "",
  };
}

/**
 * The promotion form (AC1, AC2, AC4): name, type, value, courses (or all), branches (or all), valid from and
 * to, combinable, optional usage limit. Create (trigger given) or edit (`editing`). The owner saves a draft or
 * an active promotion; a branch manager only a draft.
 */
export function PromotionFormDialog({ screen, trigger, editing, onClose }: { screen: PromotionsScreen; trigger?: ReactNode; editing?: PromotionItem; onClose?: () => void }) {
  const t = useTranslations("promotions");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [open, setOpen] = useState(editing !== undefined);
  const [pending, startTransition] = useTransition();
  const initial = () => (editing ? draftOf(editing) : emptyPromotionDraft(screen.today, screen.branches.map((b) => b.id)));
  const [draft, setDraft] = useState<PromotionDraft>(initial);
  const [fieldErrors, setFieldErrors] = useState<Record<string, ErrorCode>>({});
  const [error, setError] = useState<AppError | null>(null);
  const isOwner = screen.canActivate;
  // The kind and the window decide who qualifies: editable only while the promotion is a draft (#112).
  const kindLocked = editing !== undefined && editing.status !== "draft";

  const set = (patch: Partial<PromotionDraft>, clear: string[] = []) => {
    setDraft((d) => ({ ...d, ...patch }));
    setFieldErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !clear.includes(k))));
  };
  const fe = (key: string) => fieldErrors[key];
  const errorId = (key: string) => (fe(key) ? `${ids}-${key}-error` : undefined);
  const fieldError = (key: string) =>
    fe(key) && (
      <p id={`${ids}-${key}-error`} className="text-xs text-destructive" data-testid={`error-${key}`}>
        {fe(key) === "promotion.amount_over_fee" && typeof error?.meta?.course === "string" && typeof error.meta.branch === "string"
          ? (te as unknown as (k: string, v: Record<string, string>) => string)("promotion.amount_over_fee_named", { course: error.meta.course, branch: error.meta.branch })
          : te(fe(key) as never)}
      </p>
    );
  const summary = error && !Object.keys(error.fields ?? {}).length ? te(error.code as never) : null;

  function reset() {
    setDraft(initial());
    setFieldErrors({});
    setError(null);
  }
  function close(v: boolean) {
    setOpen(v);
    if (!v) {
      reset();
      onClose?.();
    }
  }

  function save(status: "draft" | "active") {
    setError(null);
    const parsed = parsePromotionDraft(draft);
    if (!parsed.ok) return setFieldErrors(parsed.errors);
    setFieldErrors({});
    startTransition(async () => {
      let result: Result<unknown>;
      try {
        result = editing
          ? await updatePromotionAction({ promotionId: editing.id, version: editing.version, body: parsed.body })
          : await createPromotionAction({ status, body: parsed.body });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setFieldErrors(result.error.fields ?? {});
        return setError(result.error);
      }
      toast.success(t(editing ? "updated" : "created"));
      setOpen(false);
      onClose?.();
      reset();
      router.refresh();
    });
  }

  const toggle = (list: string[], id: string, on: boolean) => (on ? [...list, id] : list.filter((x) => x !== id));

  return (
    <Dialog open={open} onOpenChange={close}>
      {trigger && <DialogTrigger asChild>{trigger}</DialogTrigger>}
      <DialogContent className="max-w-xl grid-cols-[minmax(0,1fr)]" data-testid="promotion-dialog">
        <DialogHeader>
          <DialogTitle>{editing ? t("editTitle") : t("addTitle")}</DialogTitle>
          <DialogDescription>{isOwner ? t("addIntro") : t("addIntroManager")}</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex min-w-0 flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            save(editing ? (editing.status === "active" ? "active" : "draft") : "draft");
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-name`}>{t("form.name")}</Label>
            <Input id={`${ids}-name`} data-testid="promotion-name-input" maxLength={PROMOTION_NAME_MAX + 50} autoComplete="off" value={draft.name} placeholder={t("form.nameHint")} onChange={(e) => set({ name: e.target.value }, ["name"])} aria-invalid={fe("name") ? true : undefined} aria-describedby={errorId("name")} />
            {fieldError("name")}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-kind`}>{t("form.kind")}</Label>
              <select
                id={`${ids}-kind`}
                data-testid="promotion-kind"
                className={nativeSelect}
                value={draft.kind}
                disabled={kindLocked}
                aria-describedby={`${ids}-kind-hint`}
                onChange={(e) => set({ kind: e.target.value as PromotionDraft["kind"] }, ["renewalWindowDays"])}
              >
                {PROMOTION_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {t(`form.kinds.${k}`)}
                  </option>
                ))}
              </select>
              <p id={`${ids}-kind-hint`} className="text-xs text-muted-foreground" data-testid="promotion-kind-hint">
                {kindLocked ? t("form.kindLocked") : t(`form.kindHints.${draft.kind}`)}
              </p>
            </div>
            {draft.kind === "early_renewal" && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-window`}>{t("form.renewalWindowDays")}</Label>
                <Input
                  id={`${ids}-window`}
                  data-testid="promotion-window-days"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={3}
                  disabled={kindLocked}
                  value={draft.renewalWindowDays}
                  onChange={(e) => set({ renewalWindowDays: e.target.value }, ["renewalWindowDays"])}
                  aria-invalid={fe("renewalWindowDays") ? true : undefined}
                  aria-describedby={errorId("renewalWindowDays")}
                />
                {fieldError("renewalWindowDays") ?? <p className="text-xs text-muted-foreground">{t("form.renewalWindowHint", { max: MAX_RENEWAL_WINDOW_DAYS })}</p>}
              </div>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-type`}>{t("form.type")}</Label>
              <select id={`${ids}-type`} data-testid="promotion-type" className={nativeSelect} value={draft.discountType} onChange={(e) => set({ discountType: e.target.value as PromotionDraft["discountType"] }, ["percentBp", "amountVnd"])}>
                {PROMOTION_DISCOUNT_TYPES.map((k) => (
                  <option key={k} value={k}>
                    {k === "percent" ? t("percentType") : t("amountType")}
                  </option>
                ))}
              </select>
            </div>
            {draft.discountType === "percent" ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-percent`}>{t("form.percent")}</Label>
                <Input id={`${ids}-percent`} data-testid="promotion-percent" inputMode="decimal" autoComplete="off" value={draft.percent} onChange={(e) => set({ percent: e.target.value }, ["percentBp"])} aria-invalid={fe("percentBp") ? true : undefined} aria-describedby={errorId("percentBp")} />
                {fieldError("percentBp") ?? <p className="text-xs text-muted-foreground">{t("form.percentHint")}</p>}
              </div>
            ) : (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-amount`}>{t("form.amount")}</Label>
                <Input id={`${ids}-amount`} data-testid="promotion-amount" inputMode="numeric" autoComplete="off" value={draft.amount} onChange={(e) => set({ amount: e.target.value }, ["amountVnd"])} aria-invalid={fe("amountVnd") ? true : undefined} aria-describedby={errorId("amountVnd")} />
                {fieldError("amountVnd") ?? <p className="text-xs text-muted-foreground">{t("form.amountHint")}</p>}
              </div>
            )}
          </div>

          <fieldset className="flex flex-col gap-1" aria-describedby={errorId("courseIds")}>
            <legend className="mb-1 text-sm font-medium">{t("form.courses")}</legend>
            <label className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
              <input type="checkbox" className="size-5 accent-primary md:size-4" data-testid="promotion-all-courses" checked={draft.allCourses} onChange={(e) => set({ allCourses: e.target.checked }, ["courseIds"])} />
              {t("form.allCourses")}
            </label>
            {!draft.allCourses && (
              <div className="flex max-h-44 flex-col gap-1 overflow-y-auto rounded-md border p-2" data-testid="promotion-courses">
                {screen.courses.map((c) => (
                  <label key={c.id} className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
                    <input type="checkbox" className="size-5 accent-primary md:size-4" data-testid="promotion-course" checked={draft.courseIds.includes(c.id)} onChange={(e) => set({ courseIds: toggle(draft.courseIds, c.id, e.target.checked) }, ["courseIds"])} />
                    {c.name}
                  </label>
                ))}
              </div>
            )}
            {fieldError("courseIds")}
          </fieldset>

          <fieldset className="flex flex-col gap-1" aria-describedby={errorId("branchIds")}>
            <legend className="mb-1 text-sm font-medium">{t("form.branches")}</legend>
            <label className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
              <input type="checkbox" className="size-5 accent-primary md:size-4" data-testid="promotion-all-branches" checked={draft.allBranches} onChange={(e) => set({ allBranches: e.target.checked }, ["branchIds"])} />
              {t("form.allBranches")}
            </label>
            {draft.allBranches ? (
              <p className="text-xs text-muted-foreground">{t("form.allBranchesHint")}</p>
            ) : (
              <div className="flex flex-col gap-1 rounded-md border p-2" data-testid="promotion-branches">
                {screen.branches.map((b) => (
                  <label key={b.id} className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
                    <input type="checkbox" className="size-5 accent-primary md:size-4" data-testid="promotion-branch" checked={draft.branchIds.includes(b.id)} onChange={(e) => set({ branchIds: toggle(draft.branchIds, b.id, e.target.checked) }, ["branchIds"])} />
                    {b.name}
                  </label>
                ))}
              </div>
            )}
            {fieldError("branchIds")}
          </fieldset>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-from`}>{t("form.validFrom")}</Label>
              <DateInput id={`${ids}-from`} data-testid="promotion-valid-from" value={draft.validFrom} onValueChange={(v) => set({ validFrom: v }, ["validFrom", "validTo"])} aria-invalid={fe("validFrom") ? true : undefined} aria-describedby={errorId("validFrom")} />
              {fieldError("validFrom")}
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-to`}>{t("form.validTo")}</Label>
              <DateInput id={`${ids}-to`} data-testid="promotion-valid-to" value={draft.validTo} onValueChange={(v) => set({ validTo: v }, ["validTo"])} aria-invalid={fe("validTo") ? true : undefined} aria-describedby={errorId("validTo")} />
              {fieldError("validTo") ?? <p className="text-xs text-muted-foreground">{t("form.validToHint")}</p>}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-limit`}>{t("form.usageLimit")}</Label>
            <Input id={`${ids}-limit`} className="max-w-48" data-testid="promotion-usage-limit" inputMode="numeric" autoComplete="off" value={draft.usageLimit} onChange={(e) => set({ usageLimit: e.target.value }, ["usageLimit"])} aria-invalid={fe("usageLimit") ? true : undefined} aria-describedby={errorId("usageLimit")} />
            {fieldError("usageLimit") ?? <p className="text-xs text-muted-foreground">{t("form.usageLimitHint")}</p>}
          </div>

          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-5 accent-primary md:size-4" data-testid="promotion-combinable" checked={draft.combinable} onChange={(e) => set({ combinable: e.target.checked })} />
            <span>
              {t("form.combinable")}
              <span className="block text-xs text-muted-foreground">{t("form.combinableHint")}</span>
            </span>
          </label>

          {summary && (
            <p role="alert" className="text-sm text-destructive" data-testid="promotion-error">
              {summary}
            </p>
          )}
          <DialogFooter>
            {editing ? (
              <Button type="submit" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={pending} data-testid="promotion-save">
                {t("form.saveChanges")}
              </Button>
            ) : (
              <>
                <Button type="submit" variant={isOwner ? "outline" : "default"} size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={pending} data-testid="promotion-save-draft">
                  {t("form.saveDraft")}
                </Button>
                {isOwner && (
                  <Button type="button" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={pending} data-testid="promotion-save-active" onClick={() => save("active")}>
                    {t("form.saveActive")}
                  </Button>
                )}
              </>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

"use client";

import { XIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import type { EnrolOptions } from "@/features/enrolments/service";
import { orderByPlacementLevel } from "@/features/placement-tests/level";
import { computeQuote, type QuoteOption, type QuoteVoucher } from "@/features/pricing/quote";
import type { PriceQuote } from "@/features/pricing/service";
import { OVERDUE_OVERRIDE_REASON_CODES, PRICE_OVERRIDE_REASON_CODES } from "@/lib/audit/actions";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { createEnrolmentAction, quotePriceAction } from "../../actions";
import { isRedirect, nativeSelect, useFieldErrors } from "../../student-form";
import { DateInput } from "@/components/ui/date-input";

// Enrol form (issue #34). The course decides the sessions and the list price (AC2); only the
// owner may type another agreed price, with a reason code (AC3, defaults row 21). An active
// enrolment in the same course is a warning the user confirms (AC5). Price calculator (issue
// #111): the promotions valid today are listed with their amounts; ticking recomputes the final
// price in the browser with the same rule as the server (computeQuote); the server recomputes
// on save and the form refreshes when a promotion went away or the price changed.
const REFRESH_CODES = new Set(["enrolments.promotion_unavailable", "enrolments.promotion_used_up", "enrolments.promotions_not_combinable", "enrolments.quote_changed", "enrolments.voucher_invalid", "enrolments.voucher_used_up"]);

/** The ids of the promotion lines of a quote (voucher lines have none). */
const promotionIdsOf = (q: PriceQuote["quote"]): string[] => q?.lines.flatMap((l) => (l.promotionId ? [l.promotionId] : [])) ?? [];

async function fetchQuote(studentId: string, courseId: string, selectedPromotionIds?: string[], voucherCodes?: string[]): Promise<PriceQuote | null> {
  try {
    const r = await quotePriceAction({ studentId, courseId, ...(selectedPromotionIds ? { selectedPromotionIds } : {}), ...(voucherCodes && voucherCodes.length > 0 ? { voucherCodes } : {}) });
    return r.ok ? r.data : null;
  } catch {
    return null;
  }
}

export function EnrolForm({ options, prefill }: { options: EnrolOptions; prefill?: { courseId?: string; startDate?: string } }) {
  const t = useTranslations("students.enrol");
  const tp = useTranslations("placementTests.enrol");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);
  // The suggested level of a placement test (#165 AC2): matching courses first, one match preselected; any course can still be chosen.
  const byLevel = orderByPlacementLevel(options.courses, options.placement?.level);
  const [courseId, setCourseId] = useState(prefill?.courseId ?? (options.courses.length === 1 ? options.courses[0].id : (byLevel.preselectId ?? "")));
  const [price, setPrice] = useState("");
  const [confirmDuplicate, setConfirmDuplicate] = useState(false);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [overdueReason, setOverdueReason] = useState("");
  const [reasonMissing, setReasonMissing] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  const [priceQuote, setPriceQuote] = useState<PriceQuote | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [quoteFailed, setQuoteFailed] = useState(false);
  // Voucher codes (#148): the typed text, the codes the server accepted, and why the last one was refused.
  const tv = useTranslations("students.enrol.vouchers");
  const [voucherText, setVoucherText] = useState("");
  const [vouchers, setVouchers] = useState<QuoteVoucher[]>([]);
  const [voucherRefusal, setVoucherRefusal] = useState<string | null>(null);
  const [voucherBusy, setVoucherBusy] = useState(false);
  const { ids, field, invalid, message } = useFieldErrors(error);
  const selected = options.courses.find((c) => c.id === courseId);
  const s = options.student;

  // The quote of the chosen course (fee and promotions valid today, decided by the server).
  useEffect(() => {
    if (!courseId || !options.canApplyPromotions) return;
    let current = true;
    // No selection sent: the server ticks the sibling / early-renewal promotions that apply (row 339).
    fetchQuote(s.id, courseId).then((q) => {
      if (!current) return;
      setQuoteFailed(q === null);
      if (q) {
        setPriceQuote(q);
        setSelectedIds(promotionIdsOf(q.quote));
        setVouchers([]);
        setVoucherRefusal(null);
      }
    });
    return () => {
      current = false;
    };
  }, [courseId, s.id, options.canApplyPromotions]);

  if (options.courses.length === 0) {
    return <p className="text-sm text-muted-foreground">{t("noCourses")}</p>;
  }

  // Overdue tuition (issue #120): shown from the start, and again if the server found it only now.
  const blockedByServer = error?.code === "enrolments.overdue_blocked";
  const meta = error?.meta;
  const overdue =
    options.overdue ??
    (blockedByServer && typeof meta?.overdueVnd === "number"
      ? { overdueVnd: meta.overdueVnd, overdueSince: String(meta.overdueSince), overdueCount: Number(meta.overdueCount) }
      : null);
  const canOverride = options.canOverrideOverdue || (blockedByServer && meta?.canOverride === 1);
  const blocked = overdue !== null || blockedByServer;

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (blocked) {
      // Sales cannot go ahead; a manager gives a reason first.
      if (canOverride) setDialogOpen(true);
      return;
    }
    save(null);
  }

  const pq = priceQuote && priceQuote.courseId === courseId ? priceQuote : null;
  const quoteLoading = options.canApplyPromotions && Boolean(courseId) && pq === null && !quoteFailed;
  const live = pq && pq.feeVnd !== null ? computeQuote({ listPriceVnd: pq.feeVnd, promotions: pq.promotions, selectedIds, vouchers, conditions: pq.conditions, rounding: pq.rounding }) : null;
  const quote = live?.ok ? live.quote : null;
  const typedPrice = options.canChangePrice && price.trim() !== "";
  const hasLines = (quote?.lines.length ?? 0) > 0;

  function toggle(option: QuoteOption, checked: boolean) {
    setError(null);
    setSelectedIds((ids) => (checked ? [...ids, option.promotionId] : ids.filter((id) => id !== option.promotionId)));
  }

  // Applies a typed code: the server looks it up (exists at this branch, not expired, not used up) and
  // quotes it with the ticked promotions; a refused code says why without saying which rule failed.
  async function applyVoucher() {
    const code = voucherText.trim();
    if (!code || !courseId) return;
    setError(null);
    setVoucherRefusal(null);
    setVoucherBusy(true);
    const fresh = await fetchQuote(s.id, courseId, selectedIds, [...vouchers.map((v) => v.code), code]);
    setVoucherBusy(false);
    if (!fresh) return setVoucherRefusal("invalid");
    setPriceQuote(fresh);
    setSelectedIds(promotionIdsOf(fresh.quote));
    setVouchers(fresh.vouchers);
    const refused = fresh.voucherRefusals.find((r) => r.code === code.toUpperCase()) ?? fresh.voucherRefusals[0];
    if (refused) setVoucherRefusal(refused.reason);
    else setVoucherText("");
  }

  function save(reasonCode: string | null) {
    const form = new FormData(formRef.current!);
    const text = (k: string) => String(form.get(k) ?? "");
    setError(null);
    startTransition(async () => {
      let result: Result<{ id: string; studentId: string }>;
      try {
        result = await createEnrolmentAction({
          studentId: s.id,
          courseId,
          startDate: text("startDate"),
          salespersonUserId: text("salespersonUserId"),
          ...(options.canChangePrice ? { agreedPriceVnd: price, reasonCode: text("reasonCode") } : {}),
          ...(typedPrice ? {} : { promotionIds: promotionIdsOf(quote), voucherCodes: vouchers.map((v) => v.code), ...(quote ? { expectedAgreedPriceVnd: quote.agreedPriceVnd } : {}) }),
          overrideDuplicate: confirmDuplicate,
          ...(reasonCode ? { overdueOverride: { reasonCode } } : {}),
        });
      } catch (e) {
        // A saved enrolment is opened by the action's own redirect (see createEnrolmentAction); Next
        // has already started that navigation, so only the message is left to show.
        if (isRedirect(e)) {
          toast.success(t("saved"));
          return;
        }
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setError(result.error);
        if (result.error.code === "enrolments.already_enrolled") setConfirmDuplicate(true);
        if (REFRESH_CODES.has(result.error.code)) {
          // AC5: a promotion went away (or the price moved) since the quote was shown: show today's quote.
          const fresh = await fetchQuote(s.id, courseId, selectedIds, vouchers.map((v) => v.code));
          if (fresh) {
            setPriceQuote(fresh);
            setSelectedIds(promotionIdsOf(fresh.quote));
            setVouchers(fresh.vouchers);
          }
        }
        setDialogOpen(false);
        return;
      }
      toast.success(t("saved"));
    });
  }

  const conditionText = (c: NonNullable<QuoteOption["condition"]>, today: string) => {
    if (c.kind === "sibling") return c.studentName ? t("promotions.reason.sibling", { name: c.studentName }) : t("promotions.reason.siblingOtherBranch");
    if (today < c.windowOpensOn) return t("promotions.reason.earlyRenewalSoon", { endsOn: formatDate(c.endsOn), opensOn: formatDate(c.windowOpensOn) });
    return t("promotions.reason.earlyRenewal", { endsOn: formatDate(c.endsOn), payBy: formatDate(c.endsOn) });
  };
  const formError = error && !error.fields ? error.code : null;
  const duplicateWarning = Boolean(selected?.activeEnrolment) || error?.code === "enrolments.already_enrolled";
  const fee = selected?.feeVnd ?? null;
  const overriding = fee !== null && typedPrice;
  const finalPrice = quote?.agreedPriceVnd ?? fee;

  return (
    <form ref={formRef} className="flex flex-col gap-6" onSubmit={submit} noValidate data-testid="enrol-form">
      <fieldset className="grid gap-4 rounded-lg border p-4 lg:grid-cols-2">
        <legend className="sr-only">{t("title")}</legend>
        <div className="lg:col-span-2">
          {field(
            "courseId",
            t("course"),
            <select
              id={`${ids}-courseId`}
              name="courseId"
              value={courseId}
              onChange={(e) => {
                setCourseId(e.target.value);
                setConfirmDuplicate(false);
                setError(null);
              }}
              className={nativeSelect}
              {...invalid("courseId")}
            >
              <option value="" disabled>
                {t("chooseCourse")}
              </option>
              {byLevel.courses.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                  {c.level ? ` · ${c.level}` : ""} · {t("length", { unit: c.billingUnit, count: c.length })}
                  {byLevel.matchingIds.has(c.id) ? ` · ${tp("fits")}` : ""}
                </option>
              ))}
            </select>,
          )}
          {options.placement && (
            <p className="mt-2 flex flex-col gap-0.5 rounded-md bg-muted px-3 py-2 text-sm" data-testid="enrol-suggested-level">
              <span className="font-medium">{tp("suggested", { level: options.placement.level })}</span>
              <span className="text-muted-foreground">{tp("suggestedBody", { date: formatDate(options.placement.assessedOn) })}</span>
              {byLevel.matchingIds.size === 0 && <span className="text-muted-foreground">{tp("noMatch")}</span>}
            </p>
          )}
        </div>
        {field("startDate", t("startDate"), <DateInput id={`${ids}-startDate`} name="startDate" required defaultValue={prefill?.startDate ?? options.today} {...invalid("startDate")} />)}
        {field(
          "salespersonUserId",
          t("salesperson"),
          <select id={`${ids}-salespersonUserId`} name="salespersonUserId" defaultValue={options.defaultSalespersonId ?? ""} className={nativeSelect} {...invalid("salespersonUserId")}>
            <option value="">{t("noSalesperson")}</option>
            {options.salespeople.map((p) => (
              <option key={p.id} value={p.id}>
                {p.fullName}
              </option>
            ))}
          </select>,
        )}
        {selected && (
          <dl className="grid grid-cols-1 gap-x-4 gap-y-2 rounded-md bg-muted/50 p-3 text-sm sm:grid-cols-[auto_1fr] lg:col-span-2" data-testid="enrol-summary">
            <dt className="text-muted-foreground">{selected.billingUnit === "sessions" ? t("sessionsPurchased") : t("billedMonthly")}</dt>
            <dd className="tabular-nums">{selected.billingUnit === "sessions" ? t("length", { unit: "sessions", count: selected.length }) : t("sessionsMonths", { count: selected.length })}</dd>
            <dt className="text-muted-foreground">{t("listPrice")}</dt>
            <dd className="tabular-nums" data-testid="enrol-list-price">
              {fee !== null ? formatVnd(fee) : t("noFee")}
            </dd>
            {(!options.canChangePrice || hasLines) && (
              <>
                <dt className="font-medium">{hasLines ? t("promotions.finalPrice") : t("agreedPrice")}</dt>
                <dd className="font-medium tabular-nums" data-testid="enrol-agreed-price" aria-live="polite">
                  <span data-testid="enrol-final-amount">{finalPrice !== null ? formatVnd(finalPrice) : t("noFee")}</span>
                  {hasLines && quote && <span className="block text-xs font-normal text-muted-foreground">{t("promotions.saving", { amount: formatVnd(quote.discountVnd) })}</span>}
                  {!options.canChangePrice && !hasLines && <span className="block text-xs font-normal text-muted-foreground">{options.manualDiscountsEnabled ? t("agreedPriceReadOnlyRequest") : t("agreedPriceReadOnly")}</span>}
                </dd>
              </>
            )}
          </dl>
        )}
        {options.canApplyPromotions && selected && fee !== null && (
          <fieldset className="flex flex-col gap-2 lg:col-span-2" data-testid="enrol-promotions" aria-busy={quoteLoading}>
            <legend className="mb-1 text-sm font-medium">{t("promotions.title")}</legend>
            {quoteLoading && <p className="text-sm text-muted-foreground">{t("promotions.loading")}</p>}
            {quoteFailed && <p className="text-sm text-destructive">{t("promotions.failed")}</p>}
            {pq && pq.promotions.length === 0 && <p className="text-sm text-muted-foreground">{t("promotions.none")}</p>}
            {pq && pq.promotions.length > 0 && <p className="text-xs text-muted-foreground">{t("promotions.hint", { date: formatDate(pq.today) })}</p>}
            {quote?.options.map((o) => {
              const reason = overriding && !o.selected ? "override" : o.disabledReason;
              const disabled = reason !== null;
              return (
                <div key={o.promotionId} className="flex items-start gap-3 rounded-md border p-3" data-testid="enrol-promotion">
                  <input
                    id={`${ids}-promo-${o.promotionId}`}
                    type="checkbox"
                    className="mt-1 size-4 shrink-0"
                    checked={o.selected}
                    disabled={disabled || (overriding && o.selected)}
                    aria-describedby={`${ids}-promo-${o.promotionId}-note`}
                    onChange={(e) => toggle(o, e.target.checked)}
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <Label htmlFor={`${ids}-promo-${o.promotionId}`} className="flex flex-wrap justify-between gap-x-3 gap-y-0.5">
                      <span className="break-words">
                        {o.name}
                        {o.automatic && (
                          <span className="ml-2 rounded-sm bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground" data-testid="enrol-promotion-auto">
                            {t("promotions.automatic")}
                          </span>
                        )}
                      </span>
                      <span className="ml-auto whitespace-nowrap tabular-nums" data-testid="enrol-promotion-amount">
                        {o.valueVnd > 0 ? `−${formatVnd(o.valueVnd)}` : formatVnd(0)}
                      </span>
                    </Label>
                    <p className="text-xs text-muted-foreground" id={`${ids}-promo-${o.promotionId}-note`}>
                      {o.discountType === "percent" ? t("promotions.percent", { percent: (o.percentBp ?? 0) / 100 }) : t("promotions.amount")}
                      {o.validTo ? ` · ${t("promotions.until", { date: formatDate(o.validTo) })}` : ""}
                      {!o.combinable ? ` · ${t("promotions.notCombinableFlag")}` : ""}
                    </p>
                    {o.condition && pq && (
                      <p className="text-xs text-muted-foreground" data-testid="enrol-promotion-condition">
                        {conditionText(o.condition, pq.today)}
                      </p>
                    )}
                    {reason && (
                      <p className="text-xs text-muted-foreground" data-testid="enrol-promotion-reason">
                        {t(`promotions.disabled.${reason}`)}
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </fieldset>
        )}
        {options.vouchersEnabled && options.canApplyPromotions && selected && fee !== null && !overriding && (
          <fieldset className="flex flex-col gap-2 lg:col-span-2" data-testid="enrol-vouchers">
            <legend className="mb-1 text-sm font-medium">{tv("title")}</legend>
            <p className="text-xs text-muted-foreground">{quote?.voucherBlocked ? tv("blocked") : tv("hint")}</p>
            <div className="flex flex-wrap items-end gap-2">
              <div className="flex min-w-0 flex-1 flex-col gap-1.5">
                <Label htmlFor={`${ids}-voucher`}>{tv("label")}</Label>
                <Input
                  id={`${ids}-voucher`}
                  data-testid="enrol-voucher-input"
                  autoComplete="off"
                  autoCapitalize="characters"
                  className="font-mono uppercase"
                  value={voucherText}
                  disabled={Boolean(quote?.voucherBlocked) || voucherBusy}
                  onChange={(e) => {
                    setVoucherText(e.target.value);
                    setVoucherRefusal(null);
                  }}
                  onKeyDown={(e) => {
                    // Enter applies the code; it must not save the enrolment.
                    if (e.key === "Enter") {
                      e.preventDefault();
                      void applyVoucher();
                    }
                  }}
                  aria-invalid={voucherRefusal ? true : undefined}
                  aria-describedby={voucherRefusal ? `${ids}-voucher-error` : undefined}
                />
              </div>
              <Button type="button" variant="outline" className="min-h-touch md:min-h-10" disabled={voucherBusy || voucherText.trim() === "" || Boolean(quote?.voucherBlocked)} onClick={() => void applyVoucher()} data-testid="enrol-voucher-apply">
                {voucherBusy ? tv("applying") : tv("apply")}
              </Button>
            </div>
            {voucherRefusal && (
              <p id={`${ids}-voucher-error`} className="text-sm text-destructive" role="alert" data-testid="enrol-voucher-error">
                {tv(`refusal.${voucherRefusal}` as never)}
              </p>
            )}
            {error?.fields?.voucherCodes && (
              <p className="text-sm text-destructive" role="alert" data-testid="enrol-voucher-error">
                {message(error.fields.voucherCodes)}
              </p>
            )}
            {vouchers.map((v) => {
              const line = quote?.lines.find((l) => l.voucherId === v.voucherId);
              return (
                <div key={v.voucherId} className="flex items-center justify-between gap-3 rounded-md border p-3" data-testid="enrol-voucher">
                  <span className="min-w-0 break-words font-mono">{tv("applied", { code: v.code })}</span>
                  <span className="ml-auto whitespace-nowrap tabular-nums" data-testid="enrol-voucher-amount">
                    {line ? `−${formatVnd(line.amountVnd)}` : formatVnd(0)}
                  </span>
                  <Button type="button" variant="ghost" size="sm" className="min-h-touch md:min-h-0" data-testid="enrol-voucher-remove" aria-label={tv("remove", { code: v.code })} onClick={() => setVouchers((list) => list.filter((x) => x.voucherId !== v.voucherId))}>
                    <XIcon aria-hidden className="size-4" />
                  </Button>
                </div>
              );
            })}
          </fieldset>
        )}
        {options.canChangePrice && selected && (
          <>
            {field(
              "agreedPriceVnd",
              t("agreedPrice"),
              <Input
                id={`${ids}-agreedPriceVnd`}
                name="agreedPriceVnd"
                inputMode="numeric"
                autoComplete="off"
                value={price}
                disabled={hasLines}
                placeholder={fee !== null ? formatVnd(fee) : ""}
                onChange={(e) => setPrice(e.target.value)}
                {...invalid("agreedPriceVnd")}
              />,
              hasLines ? t("promotions.priceLocked") : t("agreedPriceHint"),
            )}
            {overriding &&
              field(
                "reasonCode",
                t("reason"),
                <select id={`${ids}-reasonCode`} name="reasonCode" defaultValue="" className={nativeSelect} {...invalid("reasonCode")}>
                  <option value="" disabled>
                    {t("chooseReason")}
                  </option>
                  {PRICE_OVERRIDE_REASON_CODES.map((r) => (
                    <option key={r} value={r}>
                      {t(`reasons.${r}`)}
                    </option>
                  ))}
                </select>,
              )}
          </>
        )}
      </fieldset>

      {blocked && (
        <div className="rounded-md border border-destructive/40 bg-destructive/10 p-3 text-sm" role="alert" data-testid="enrol-overdue">
          <p className="font-medium">{t("overdue.title")}</p>
          {overdue ? (
            <p className="tabular-nums" data-testid="enrol-overdue-detail">
              {t("overdue.body", { count: overdue.overdueCount, amount: formatVnd(overdue.overdueVnd), since: formatDate(overdue.overdueSince) })}
            </p>
          ) : (
            <p>{message("enrolments.overdue_blocked")}</p>
          )}
          <p className="mt-1 text-muted-foreground">{canOverride ? t("overdue.blockedManager") : t("overdue.blockedSales")}</p>
        </div>
      )}
      {duplicateWarning && (
        <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" role="status" data-testid="enrol-duplicate">
          {error?.code === "enrolments.already_enrolled" ? message("enrolments.already_enrolled") : t("alreadyEnrolled")}
        </div>
      )}
      {formError && formError !== "enrolments.already_enrolled" && !blockedByServer && (
        <p className="text-sm text-destructive" role="alert">
          {message(formError)}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <Button type="submit" disabled={pending || !courseId || quoteLoading || (blocked && !canOverride)}>
          {blocked && canOverride ? t("overdue.allow") : confirmDuplicate ? t("confirmDuplicate") : t("save")}
        </Button>
        <Button asChild variant="outline">
          <Link href={`/staff/students/${s.id}`}>{t("cancel")}</Link>
        </Button>
      </div>
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-md" data-testid="enrol-overdue-dialog">
          <DialogHeader>
            <DialogTitle>{t("overdue.dialogTitle")}</DialogTitle>
            <DialogDescription>{t("overdue.dialogBody")}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-overdueReason`}>{t("overdue.reason")}</Label>
            <select
              id={`${ids}-overdueReason`}
              value={overdueReason}
              onChange={(e) => {
                setOverdueReason(e.target.value);
                setReasonMissing(false);
              }}
              className={nativeSelect}
              aria-invalid={reasonMissing || undefined}
              aria-describedby={reasonMissing ? `${ids}-overdueReason-error` : undefined}
            >
              <option value="" disabled>
                {t("overdue.chooseReason")}
              </option>
              {OVERDUE_OVERRIDE_REASON_CODES.map((r) => (
                <option key={r} value={r}>
                  {t(`overdue.reasons.${r}`)}
                </option>
              ))}
            </select>
            {reasonMissing && (
              <p className="text-sm text-destructive" id={`${ids}-overdueReason-error`}>
                {t("overdue.reasonRequired")}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>
              {t("overdue.cancel")}
            </Button>
            <Button
              type="button"
              disabled={pending}
              onClick={() => {
                if (!overdueReason) return setReasonMissing(true);
                save(overdueReason);
              }}
            >
              {t("overdue.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </form>
  );
}

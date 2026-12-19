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
import { toast } from "@/components/ui/toaster";
import { emptyRateDraft, isIsoDay, PAY_RATE_UNITS, parseRateDraft, startsInApprovedPeriod, type RateDraft, type RateScope } from "@/features/pay-rates/form";
import type { PayRateItem, PayRatesScreen, RatePreview, RatesCreated } from "@/features/pay-rates/service";
import type { AppError, ErrorCode, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { createPayRatesAction, previewPayRateAction, updatePayRateAction } from "./actions";
import { PreviewResult, type Sample } from "./preview-panel";
import { DateInput } from "@/components/ui/date-input";

const ALL = "all";

/** The "starts inside an approved period" warning (AC3): approved statements keep their amounts. */
function BackdatedWarning({ effectiveFrom, lastApprovedEnd }: { effectiveFrom: string; lastApprovedEnd: string | null }) {
  const t = useTranslations("payRates");
  if (!isIsoDay(effectiveFrom) || !startsInApprovedPeriod(effectiveFrom, lastApprovedEnd)) return null;
  return (
    <p role="status" className="rounded-md border border-warning/40 bg-warning/10 p-2 text-xs" data-testid="pay-rate-backdated">
      {t("backdated", { date: formatDate(lastApprovedEnd as string) })}
    </p>
  );
}

const useErrorText = () => {
  const te = useTranslations("errors");
  return (e: AppError) => te((Object.values(e.fields ?? {})[0] ?? e.code) as never);
};

/** AC1: HR, accountants and the owner add a rate at one or more branches (or all) from a chosen day. */
export function AddRateDialog({ screen, sample }: { screen: PayRatesScreen; sample: Sample }) {
  const t = useTranslations("payRates");
  const te = useTranslations("errors");
  const errorText = useErrorText();
  const router = useRouter();
  const ids = useId();
  const writable = screen.branches.filter((b) => b.writable);
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [draft, setDraft] = useState<RateDraft>(() => emptyRateDraft(screen.today));
  const [branchIds, setBranchIds] = useState<string[]>(writable.map((b) => b.id));
  const [fieldErrors, setFieldErrors] = useState<Record<string, ErrorCode>>({});
  const [error, setError] = useState<AppError | null>(null);
  const [preview, setPreview] = useState<RatePreview | null>(null);
  const [previewHint, setPreviewHint] = useState(false);

  const set = (patch: Partial<RateDraft>) => {
    setDraft((d) => ({ ...d, ...patch }));
    setPreview(null);
    setFieldErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => !(k in patch) && !(k === "courseId" && "scope" in patch) && !(k === "level" && "scope" in patch))));
  };
  // A course can be named only when every chosen branch offers it.
  const courses = screen.courses.filter((c) => branchIds.every((b) => c.branchIds.includes(b)));

  function reset() {
    setDraft(emptyRateDraft(screen.today));
    setBranchIds(writable.map((b) => b.id));
    setFieldErrors({});
    setError(null);
    setPreview(null);
    setPreviewHint(false);
  }

  function save(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (branchIds.length === 0) return setFieldErrors({ branchIds: "validation.required" });
    const parsed = parseRateDraft(draft);
    if (!parsed.ok) return setFieldErrors(parsed.errors);
    setFieldErrors({});
    startTransition(async () => {
      let result: Result<RatesCreated>;
      try {
        result = await createPayRatesAction({
          teacherId: screen.teacher.id,
          branchIds: branchIds.length === writable.length && writable.length > 1 ? ALL : branchIds,
          ...parsed.rate,
        });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(t("added"));
      setOpen(false);
      reset();
      router.refresh();
    });
  }

  function previewDraft() {
    setError(null);
    setPreviewHint(false);
    if (!sample.branchId || !isIsoDay(sample.day)) return setPreviewHint(true);
    const parsed = parseRateDraft(draft);
    if (!parsed.ok) return setFieldErrors(parsed.errors);
    setFieldErrors({});
    startTransition(async () => {
      let result: Result<RatePreview>;
      try {
        result = await previewPayRateAction({
          teacherId: screen.teacher.id,
          branchId: sample.branchId,
          courseId: sample.courseId || null,
          day: sample.day,
          draft: parsed.rate,
        });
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
        <Button size="lg" className="md:h-10 md:px-4 md:text-sm" data-testid="pay-rate-add-open">
          <PlusIcon aria-hidden />
          {t("add")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-xl grid-cols-[minmax(0,1fr)]" data-testid="pay-rate-dialog">
        <DialogHeader>
          <DialogTitle>{t("addTitle")}</DialogTitle>
          <DialogDescription>{t("addIntro")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} noValidate className="flex min-w-0 flex-col gap-4">
          {writable.length > 1 && (
            <fieldset className="flex flex-col gap-1" aria-describedby={errId("branchIds")}>
              <legend className="mb-1 text-sm font-medium">{t("form.branches")}</legend>
              <label className="flex min-h-touch items-center gap-2 text-sm font-medium md:min-h-0">
                <input
                  type="checkbox"
                  className="size-5 accent-primary md:size-4"
                  data-testid="pay-rate-all-branches"
                  checked={branchIds.length === writable.length}
                  onChange={(e) => {
                    setBranchIds(e.target.checked ? writable.map((b) => b.id) : []);
                    setDraft((d) => (d.courseId ? { ...d, courseId: "" } : d));
                    setPreview(null);
                  }}
                />
                {t("form.allBranches")}
              </label>
              {writable.map((b) => (
                <label key={b.id} className="flex min-h-touch items-center gap-2 pl-4 text-sm md:min-h-0">
                  <input
                    type="checkbox"
                    className="size-5 accent-primary md:size-4"
                    data-testid="pay-rate-branch"
                    checked={branchIds.includes(b.id)}
                    onChange={(e) => {
                      setBranchIds((all) => (e.target.checked ? [...all, b.id] : all.filter((x) => x !== b.id)));
                      setDraft((d) => (d.courseId ? { ...d, courseId: "" } : d));
                      setPreview(null);
                    }}
                  />
                  {b.name}
                </label>
              ))}
              <p className="text-xs text-muted-foreground">{t("form.branchesHelp")}</p>
              {fieldError("branchIds")}
            </fieldset>
          )}

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-scope`}>{t("form.scope")}</Label>
              <Select value={draft.scope} onValueChange={(v) => set({ scope: v as RateScope, courseId: "", level: "" })}>
                <SelectTrigger id={`${ids}-scope`} data-testid="pay-rate-scope">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="general">{t("form.scopeGeneral")}</SelectItem>
                  <SelectItem value="level">{t("form.scopeLevel")}</SelectItem>
                  <SelectItem value="course">{t("form.scopeCourse")}</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {draft.scope === "course" && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-course`}>{t("form.course")}</Label>
                <Select value={draft.courseId || undefined} onValueChange={(v) => set({ courseId: v })}>
                  <SelectTrigger id={`${ids}-course`} data-testid="pay-rate-course" aria-invalid={fe("courseId") ? true : undefined} aria-describedby={errId("courseId")}>
                    <SelectValue placeholder={t("form.choose")} />
                  </SelectTrigger>
                  <SelectContent>
                    {courses.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {fieldError("courseId")}
              </div>
            )}
            {draft.scope === "level" && (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-level`}>{t("form.level")}</Label>
                <Select value={draft.level || undefined} onValueChange={(v) => set({ level: v })}>
                  <SelectTrigger id={`${ids}-level`} data-testid="pay-rate-level" aria-invalid={fe("level") ? true : undefined} aria-describedby={errId("level")}>
                    <SelectValue placeholder={t("form.choose")} />
                  </SelectTrigger>
                  <SelectContent>
                    {screen.levels.map((l) => (
                      <SelectItem key={l} value={l}>
                        {l}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {fieldError("level")}
              </div>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-unit`}>{t("form.unit")}</Label>
              <Select value={draft.unit} onValueChange={(v) => set({ unit: v as RateDraft["unit"] })}>
                <SelectTrigger id={`${ids}-unit`} data-testid="pay-rate-unit">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PAY_RATE_UNITS.map((u) => (
                    <SelectItem key={u} value={u}>
                      {t(`units.${u}` as never)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-amount`}>{t("form.amount")}</Label>
              <Input
                id={`${ids}-amount`}
                data-testid="pay-rate-amount-input"
                inputMode="numeric"
                autoComplete="off"
                value={draft.amount}
                onChange={(e) => set({ amount: e.target.value })}
                aria-invalid={fe("amount") ? true : undefined}
                aria-describedby={`${ids}-amount-help ${errId("amount") ?? ""}`.trim()}
              />
              <p id={`${ids}-amount-help`} className="text-xs text-muted-foreground">
                {t("form.amountHelp")}
              </p>
              {fieldError("amount")}
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-from`}>{t("form.effectiveFrom")}</Label>
            <DateInput
              id={`${ids}-from`}
              data-testid="pay-rate-from"
              className="max-w-56"
              value={draft.effectiveFrom}
              onValueChange={(v) => set({ effectiveFrom: v })}
              aria-invalid={fe("effectiveFrom") ? true : undefined}
              aria-describedby={`${ids}-from-help ${errId("effectiveFrom") ?? ""}`.trim()}
            />
            <p id={`${ids}-from-help`} className="text-xs text-muted-foreground">
              {t("form.effectiveFromHelp")}
            </p>
            {fieldError("effectiveFrom")}
            <BackdatedWarning effectiveFrom={draft.effectiveFrom} lastApprovedEnd={screen.lastApprovedPeriodEnd} />
          </div>

          {error && (
            <p role="alert" className="text-sm text-destructive" data-testid="pay-rate-error">
              {errorText(error)}
            </p>
          )}
          {previewHint && <p className="text-xs text-muted-foreground">{t("preview.draftHint")}</p>}
          {preview && (
            <div role="status" aria-live="polite" className="rounded-md border p-3">
              <PreviewResult preview={preview} courses={screen.courses} />
            </div>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={pending} onClick={previewDraft} data-testid="pay-rate-preview-draft">
              {t("preview.withDraft")}
            </Button>
            <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={() => setOpen(false)}>
              {t("cancel")}
            </Button>
            <Button type="submit" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={pending} data-testid="pay-rate-save">
              {pending ? t("saving") : t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** Corrects a rate's unit, amount or start day (only while no approved statement uses it). */
export function EditRateDialog({ rate, screen, onClose }: { rate: PayRateItem; screen: PayRatesScreen; onClose: () => void }) {
  const t = useTranslations("payRates");
  const te = useTranslations("errors");
  const errorText = useErrorText();
  const router = useRouter();
  const ids = useId();
  const [pending, startTransition] = useTransition();
  const [unit, setUnit] = useState(rate.unit);
  const [amount, setAmount] = useState(String(rate.amountVnd));
  const [from, setFrom] = useState(rate.effectiveFrom);
  const [fieldErrors, setFieldErrors] = useState<Record<string, ErrorCode>>({});
  const [error, setError] = useState<AppError | null>(null);

  function save(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    const parsed = parseRateDraft({ scope: "general", courseId: "", level: "", unit, amount, effectiveFrom: from });
    if (!parsed.ok) return setFieldErrors(parsed.errors);
    setFieldErrors({});
    startTransition(async () => {
      let result: Result<unknown>;
      try {
        result = await updatePayRateAction({ rateId: rate.id, version: rate.version, unit, amountVnd: parsed.rate.amountVnd, effectiveFrom: from });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setError(result.error);
        if (result.error.code === "conflict.stale") router.refresh();
        return;
      }
      toast.success(t("saved"));
      onClose();
      router.refresh();
    });
  }
  const fe = (key: string) => fieldErrors[key];

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-md grid-cols-[minmax(0,1fr)]" data-testid="pay-rate-edit-dialog">
        <DialogHeader>
          <DialogTitle>{t("editTitle")}</DialogTitle>
          <DialogDescription>{t("editIntro")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} noValidate className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-unit`}>{t("form.unit")}</Label>
            <Select value={unit} onValueChange={(v) => setUnit(v as typeof unit)}>
              <SelectTrigger id={`${ids}-unit`} data-testid="pay-rate-unit">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAY_RATE_UNITS.map((u) => (
                  <SelectItem key={u} value={u}>
                    {t(`units.${u}` as never)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-amount`}>{t("form.amount")}</Label>
            <Input id={`${ids}-amount`} data-testid="pay-rate-amount-input" inputMode="numeric" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} aria-invalid={fe("amount") ? true : undefined} />
            {fe("amount") && <p className="text-xs text-destructive">{te(fe("amount") as never)}</p>}
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-from`}>{t("form.effectiveFrom")}</Label>
            <DateInput id={`${ids}-from`} data-testid="pay-rate-from" className="max-w-56" value={from} onValueChange={(v) => { setFrom(v); setError(null); setFieldErrors((prev) => Object.fromEntries(Object.entries(prev).filter(([k]) => k !== "effectiveFrom"))); }} aria-invalid={fe("effectiveFrom") ? true : undefined} />
            {fe("effectiveFrom") && <p className="text-xs text-destructive">{te(fe("effectiveFrom") as never)}</p>}
            <BackdatedWarning effectiveFrom={from} lastApprovedEnd={screen.lastApprovedPeriodEnd} />
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive" data-testid="pay-rate-error">
              {errorText(error)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={pending} data-testid="pay-rate-save">
              {pending ? t("saving") : t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

"use client";

import { PlusIcon, Trash2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { toast } from "@/components/ui/toaster";
import {
  addMonths,
  emptyRuleDraft,
  ENROLMENT_KINDS,
  MAX_TIERS,
  monthChoices,
  parsePreviewDraft,
  parseRuleDraft,
  RULE_KINDS,
  type EnrolmentKind,
  type PreviewDraft,
  type RuleDraft,
  type RuleKind,
} from "@/features/commission-rules/form";
import type { PreviewLine, RuleItem, RulesCreated, RulesScreen } from "@/features/commission-rules/service";
import type { AppError, ErrorCode, Result } from "@/lib/errors";
import { createCommissionRulesAction, previewCommissionAction } from "./actions";
import { PreviewTable } from "./preview-panel";
import { useMonthLabel } from "./rule-text";

const NO_COURSE = "all";

/** Rules a new rule at the chosen branches and month would replace: the same kind and scope, not over before the month. */
export function replaceCandidates(rules: RuleItem[], draft: RuleDraft, branchIds: string[], fromMonth: string): RuleItem[] {
  return rules.filter((r) => {
    if (!branchIds.includes(r.branchId) || r.kind !== draft.kind) return false;
    if (r.toMonth !== null && r.toMonth < fromMonth) return false;
    if (draft.kind === "tier_bonus") return r.fromMonth >= fromMonth;
    return (r.courseId ?? "") === draft.courseId && r.enrolmentKind === draft.enrolmentKind;
  });
}

/** AC1, AC3: the owner adds a rule (or a tier set) at one or more branches from a chosen month. */
export function AddRuleDialog({ screen, sample }: { screen: RulesScreen; sample: PreviewDraft }) {
  const t = useTranslations("commissionRules");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const monthLabel = useMonthLabel();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const next = addMonths(screen.currentMonth, 1);
  const [draft, setDraft] = useState<RuleDraft>(emptyRuleDraft());
  const [branchIds, setBranchIds] = useState<string[]>(screen.branches.map((b) => b.id));
  const [fromMonth, setFromMonth] = useState(next);
  const [replace, setReplace] = useState(true);
  const [fieldErrors, setFieldErrors] = useState<Record<string, ErrorCode>>({});
  const [error, setError] = useState<AppError | null>(null);
  const [lines, setLines] = useState<PreviewLine[] | null>(null);
  const [previewHint, setPreviewHint] = useState(false);
  const months = monthChoices(screen.currentMonth, 13);

  // Changing a field clears its own field error (and the preview); `clear` names other error keys to drop, as a
  // function over the key. Errors of untouched fields stay until the next Save or Preview.
  const set = (patch: Partial<RuleDraft>, clear: (key: string) => boolean = () => false) => {
    setDraft((d) => ({ ...d, ...patch }));
    setLines(null);
    setFieldErrors((prev) => {
      const keys = Object.keys(prev).filter((k) => !(k in patch) && !clear(k));
      if (keys.length === Object.keys(prev).length) return prev;
      return Object.fromEntries(keys.map((k) => [k, prev[k]]));
    });
  };
  const tierKeys = (i: number) => (k: string) => k === "tiers" || k === `tier.${i}.threshold` || k === `tier.${i}.value`;
  const allTierKeys = (k: string) => k === "tiers" || k.startsWith("tier.");
  const candidates = replaceCandidates(screen.rules, draft, branchIds, fromMonth);
  // A course can be named only when every chosen branch offers it.
  const courses = screen.courses.filter((c) => branchIds.every((b) => c.branchIds.includes(b)));

  function reset() {
    setDraft(emptyRuleDraft());
    setBranchIds(screen.branches.map((b) => b.id));
    setFromMonth(next);
    setReplace(true);
    setFieldErrors({});
    setError(null);
    setLines(null);
    setPreviewHint(false);
  }

  function request(forBranches: string[]) {
    const parsed = parseRuleDraft(draft);
    if (!parsed.ok) {
      setFieldErrors(parsed.errors);
      return null;
    }
    setFieldErrors({});
    const replaceRuleIds = replace ? replaceCandidates(screen.rules, draft, forBranches, fromMonth).map((r) => r.id) : [];
    return { fromMonth, replaceRuleIds, rule: parsed.rule };
  }

  function save(event: React.FormEvent) {
    event.preventDefault();
    setError(null);
    if (branchIds.length === 0) return setFieldErrors({ branchIds: "validation.required" });
    const body = request(branchIds);
    if (!body) return;
    startTransition(async () => {
      let result: Result<RulesCreated>;
      try {
        result = await createCommissionRulesAction({ ...body, branchIds });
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
    const sampleParsed = parsePreviewDraft(sample);
    if (!sampleParsed.ok) return setPreviewHint(true);
    const body = request([sample.branchId]);
    if (!body) return;
    startTransition(async () => {
      let result: Result<{ lines: PreviewLine[] }>;
      try {
        result = await previewCommissionAction({ ...sampleParsed.request, draft: body });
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

  const fe = (key: string) => fieldErrors[key];
  const errorId = (key: string) => (fe(key) ? `${ids}-${key}-error` : undefined);
  const fieldError = (key: string) =>
    fe(key) && (
      <p id={`${ids}-${key}-error`} className="text-xs text-destructive">
        {te(fe(key) as never)}
      </p>
    );
  const summary = error && te((Object.values(error.fields ?? {})[0] ?? error.code) as never);

  return (
    <Dialog
      open={open}
      onOpenChange={(v) => {
        setOpen(v);
        if (!v) reset();
      }}
    >
      <DialogTrigger asChild>
        <Button size="lg" className="md:h-10 md:px-4 md:text-sm" data-testid="add-rule-open">
          <PlusIcon aria-hidden />
          {t("add")}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-xl grid-cols-[minmax(0,1fr)]" data-testid="rule-dialog">
        <DialogHeader>
          <DialogTitle>{t("addTitle")}</DialogTitle>
          <DialogDescription>{t("addIntro")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} noValidate className="flex min-w-0 flex-col gap-4">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-kind`}>{t("form.kind")}</Label>
            <Select value={draft.kind} onValueChange={(v) => set({ kind: v as RuleKind, courseId: v === "tier_bonus" ? "" : draft.courseId }, (k) => k !== "branchIds")}>
              <SelectTrigger id={`${ids}-kind`} data-testid="rule-kind">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RULE_KINDS.map((k) => (
                  <SelectItem key={k} value={k}>
                    {t(`kinds.${k}` as never)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{t(`kindHelp.${draft.kind}` as never)}</p>
          </div>

          {screen.branches.length > 1 && (
            <fieldset className="flex flex-col gap-1" aria-describedby={errorId("branchIds")}>
              <legend className="mb-1 text-sm font-medium">{t("form.branches")}</legend>
              {screen.branches.map((b) => (
                <label key={b.id} className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
                  <input
                    type="checkbox"
                    className="size-5 accent-primary md:size-4"
                    data-testid="rule-branch"
                    checked={branchIds.includes(b.id)}
                    onChange={(e) => {
                      setBranchIds((all) => (e.target.checked ? [...all, b.id] : all.filter((x) => x !== b.id)));
                      setDraft((d) => (d.courseId ? { ...d, courseId: "" } : d));
                      setLines(null);
                    }}
                  />
                  {b.name}
                </label>
              ))}
              {fieldError("branchIds")}
            </fieldset>
          )}

          {draft.kind !== "tier_bonus" && (
            <div className="grid gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-course`}>{t("form.course")}</Label>
                <Select value={draft.courseId || NO_COURSE} onValueChange={(v) => set({ courseId: v === NO_COURSE ? "" : v })}>
                  <SelectTrigger id={`${ids}-course`} data-testid="rule-course">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_COURSE}>{t("allCourses")}</SelectItem>
                    {courses.map((c) => (
                      <SelectItem key={c.id} value={c.id}>
                        {c.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-ek`}>{t("form.enrolmentKind")}</Label>
                <Select value={draft.enrolmentKind} onValueChange={(v) => set({ enrolmentKind: v as EnrolmentKind })}>
                  <SelectTrigger id={`${ids}-ek`} data-testid="rule-enrolment-kind">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ENROLMENT_KINDS.map((k) => (
                      <SelectItem key={k} value={k}>
                        {t(`enrolmentKinds.${k}` as never)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <p className="text-xs text-muted-foreground sm:col-span-2" data-testid="rule-kind-pending">
                {t("form.enrolmentKindPending")}
              </p>
            </div>
          )}

          {draft.kind === "percent" && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-percent`}>{t("form.percent")}</Label>
              <Input
                id={`${ids}-percent`}
                data-testid="rule-percent"
                inputMode="decimal"
                autoComplete="off"
                className="max-w-40"
                value={draft.percent}
                onChange={(e) => set({ percent: e.target.value })}
                aria-invalid={fe("percent") ? true : undefined}
                aria-describedby={`${ids}-percent-help ${errorId("percent") ?? ""}`.trim()}
              />
              <p id={`${ids}-percent-help`} className="text-xs text-muted-foreground">
                {t("form.percentHelp")}
              </p>
              {fieldError("percent")}
            </div>
          )}

          {draft.kind === "fixed_per_enrolment" && (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-amount`}>{t("form.amount")}</Label>
              <Input
                id={`${ids}-amount`}
                data-testid="rule-amount"
                inputMode="numeric"
                autoComplete="off"
                className="max-w-56"
                value={draft.amount}
                onChange={(e) => set({ amount: e.target.value })}
                aria-invalid={fe("amount") ? true : undefined}
                aria-describedby={`${ids}-amount-help ${errorId("amount") ?? ""}`.trim()}
              />
              <p id={`${ids}-amount-help`} className="text-xs text-muted-foreground">
                {t("form.amountHelp")}
              </p>
              {fieldError("amount")}
            </div>
          )}

          {draft.kind === "tier_bonus" && (
            <fieldset className="flex flex-col gap-3" data-testid="rule-tiers">
              <legend className="mb-1 text-sm font-medium">{t("form.tiers")}</legend>
              <p className="text-xs text-muted-foreground">{t("form.tiersHelp")}</p>
              {draft.tiers.map((tier, i) => (
                <div key={i} className="grid grid-cols-[1fr_auto] items-end gap-2 rounded-md border p-3 sm:grid-cols-[1fr_9rem_1fr_auto]" data-testid="rule-tier">
                  <div className="flex flex-col gap-1.5">
                    <Label htmlFor={`${ids}-t${i}-th`}>{t("form.tierThreshold", { n: i + 1 })}</Label>
                    <Input
                      id={`${ids}-t${i}-th`}
                      data-testid="rule-tier-threshold"
                      inputMode="numeric"
                      autoComplete="off"
                      value={tier.threshold}
                      onChange={(e) => set({ tiers: draft.tiers.map((x, j) => (j === i ? { ...x, threshold: e.target.value } : x)) }, tierKeys(i))}
                      aria-invalid={fe(`tier.${i}.threshold`) ? true : undefined}
                      aria-describedby={errorId(`tier.${i}.threshold`)}
                    />
                    {fieldError(`tier.${i}.threshold`)}
                  </div>
                  <div className="col-start-1 flex flex-col gap-1.5 sm:col-start-auto">
                    <Label htmlFor={`${ids}-t${i}-mode`}>{t("form.tierMode")}</Label>
                    <Select value={tier.mode} onValueChange={(v) => set({ tiers: draft.tiers.map((x, j) => (j === i ? { ...x, mode: v as "percent" | "amount", value: "" } : x)) }, tierKeys(i))}>
                      <SelectTrigger id={`${ids}-t${i}-mode`} data-testid="rule-tier-mode">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="percent">{t("form.tierPercent")}</SelectItem>
                        <SelectItem value="amount">{t("form.tierAmount")}</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="col-start-1 flex flex-col gap-1.5 sm:col-start-auto">
                    <Label htmlFor={`${ids}-t${i}-val`}>{tier.mode === "percent" ? t("form.tierPercentValue") : t("form.tierAmountValue")}</Label>
                    <Input
                      id={`${ids}-t${i}-val`}
                      data-testid="rule-tier-value"
                      inputMode={tier.mode === "percent" ? "decimal" : "numeric"}
                      autoComplete="off"
                      value={tier.value}
                      onChange={(e) => set({ tiers: draft.tiers.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)) }, tierKeys(i))}
                      aria-invalid={fe(`tier.${i}.value`) ? true : undefined}
                      aria-describedby={errorId(`tier.${i}.value`)}
                    />
                    {fieldError(`tier.${i}.value`)}
                  </div>
                  {draft.tiers.length > 1 && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-touch"
                      className="md:size-10"
                      aria-label={t("form.removeTier", { n: i + 1 })}
                      onClick={() => set({ tiers: draft.tiers.filter((_, j) => j !== i) }, allTierKeys)}
                    >
                      <Trash2Icon aria-hidden />
                    </Button>
                  )}
                </div>
              ))}
              {fieldError("tiers")}
              {draft.tiers.length < MAX_TIERS && (
                <Button
                  type="button"
                  variant="outline"
                  className="self-start"
                  data-testid="rule-tier-add"
                  onClick={() => set({ tiers: [...draft.tiers, { threshold: "", mode: "percent", value: "" }] }, (k) => k === "tiers")}
                >
                  <PlusIcon aria-hidden />
                  {t("form.addTier")}
                </Button>
              )}
            </fieldset>
          )}

          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-from`}>{t("form.fromMonth")}</Label>
            <Select value={fromMonth} onValueChange={(v) => { setFromMonth(v); setLines(null); }}>
              <SelectTrigger id={`${ids}-from`} className="max-w-56" data-testid="rule-from-month">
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
            <p className="text-xs text-muted-foreground">{t("form.fromMonthHelp")}</p>
          </div>

          {candidates.length > 0 && (
            <label className="flex items-start gap-2 text-sm" data-testid="rule-replace">
              <input type="checkbox" className="mt-0.5 size-5 accent-primary md:size-4" checked={replace} onChange={(e) => { setReplace(e.target.checked); setLines(null); }} />
              <span>{t("form.replace", { count: candidates.length })}</span>
            </label>
          )}

          <p className="text-xs text-muted-foreground">{t("keepsPastNote")}</p>

          {lines && (
            <div className="flex flex-col gap-2" data-testid="rule-preview">
              <p className="text-sm font-medium">{t("form.previewResult")}</p>
              <PreviewTable lines={lines} courses={screen.courses} />
            </div>
          )}
          {previewHint && (
            <p role="alert" className="text-sm text-destructive" data-testid="rule-preview-hint">
              {t("form.previewNeedsSample")}
            </p>
          )}
          {summary && (
            <p role="alert" className="text-sm text-destructive" data-testid="rule-error">
              {summary}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={previewDraft} disabled={pending} data-testid="rule-preview-draft">
              {t("form.previewDraft")}
            </Button>
            <Button type="submit" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={pending} data-testid="rule-save">
              {pending ? t("saving") : t("save")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

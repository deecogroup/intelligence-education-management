"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toaster";
import { addMonths, monthChoices, type PreviewDraft } from "@/features/commission-rules/form";
import type { RuleItem, RulesScreen } from "@/features/commission-rules/service";
import type { AppError, Result } from "@/lib/errors";
import { formatVnd } from "@/lib/format/money";
import { deleteCommissionRuleAction, endCommissionRuleAction } from "./actions";
import { AddRuleDialog } from "./add-rule-dialog";
import { initialPreviewDraft, PreviewPanel } from "./preview-panel";
import { STACKED_ON_PHONE, useMonthInline, useMonthLabel, useRuleText } from "./rule-text";

type Pending = { rules: RuleItem[]; action: "end" | "delete" };

// Settings → Commission rules (issue #151). Per branch: percent of each payment, fixed amount per
// enrolment, and tier bonuses (one table per start month). The owner adds, ends and deletes; everyone
// else reads. The preview panel shows what each rule pays on a sample payment.
export function CommissionRulesView({ screen }: { screen: RulesScreen }) {
  const t = useTranslations("commissionRules");
  const [showEnded, setShowEnded] = useState(false);
  const [sample, setSample] = useState<PreviewDraft>(() => initialPreviewDraft(screen));
  const [pending, setPending] = useState<Pending | null>(null);
  const visible = screen.rules.filter((r) => showEnded || r.phase !== "ended");
  const hasEnded = screen.rules.some((r) => r.phase === "ended");

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-sm text-muted-foreground" data-testid="keeps-past-note">
          {t("keepsPastNote")}
        </p>
        <div className="flex flex-wrap items-center gap-4">
          {hasEnded && (
            <label className="flex min-h-touch items-center gap-2 text-sm md:min-h-0">
              <input type="checkbox" className="size-5 accent-primary md:size-4" data-testid="show-ended" checked={showEnded} onChange={(e) => setShowEnded(e.target.checked)} />
              {t("showEnded")}
            </label>
          )}
          {screen.canEdit && <AddRuleDialog screen={screen} sample={sample} />}
        </div>
      </div>

      {screen.branches.length === 0 ? (
        <EmptyState title={t("noBranches")} />
      ) : (
        screen.branches.map((b) => (
          <BranchCard key={b.id} name={b.name} id={b.id} rules={visible.filter((r) => r.branchId === b.id)} screen={screen} onAct={(rules, action) => setPending({ rules, action })} />
        ))
      )}

      <PreviewPanel screen={screen} draft={sample} onDraft={setSample} />

      {pending && <ActDialog key={`${pending.action}-${pending.rules[0]?.id}`} pending={pending} screen={screen} onClose={() => setPending(null)} />}
    </div>
  );
}

function BranchCard({ id, name, rules, screen, onAct }: { id: string; name: string; rules: RuleItem[]; screen: RulesScreen; onAct: (rules: RuleItem[], action: "end" | "delete") => void }) {
  const t = useTranslations("commissionRules");
  const percent = rules.filter((r) => r.kind === "percent");
  const fixed = rules.filter((r) => r.kind === "fixed_per_enrolment");
  const tiers = rules.filter((r) => r.kind === "tier_bonus");
  const tierSets = [...new Set(tiers.map((r) => r.fromMonth))].sort().reverse();
  return (
    <Card data-testid="branch-rules" data-branch={id}>
      <CardHeader>
        <CardTitle>
          <h2>{name}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        {rules.length === 0 && <EmptyState title={t("empty.title")} description={screen.canEdit ? t("empty.description") : undefined} />}
        {percent.length > 0 && (
          <section aria-labelledby={`${id}-percent`} className="flex flex-col gap-2" data-testid="rules-percent">
            <h3 id={`${id}-percent`} className="text-base font-semibold">
              {t("kinds.percent")}
            </h3>
            <ScopedTable rules={percent} screen={screen} onAct={onAct} />
          </section>
        )}
        {fixed.length > 0 && (
          <section aria-labelledby={`${id}-fixed`} className="flex flex-col gap-2" data-testid="rules-fixed">
            <h3 id={`${id}-fixed`} className="text-base font-semibold">
              {t("kinds.fixed_per_enrolment")}
            </h3>
            <ScopedTable rules={fixed} screen={screen} onAct={onAct} />
          </section>
        )}
        {tierSets.length > 0 && (
          <section aria-labelledby={`${id}-tier`} className="flex flex-col gap-3" data-testid="rules-tier">
            <h3 id={`${id}-tier`} className="text-base font-semibold">
              {t("kinds.tier_bonus")}
            </h3>
            {tierSets.map((m) => (
              <TierSet key={m} rules={tiers.filter((r) => r.fromMonth === m)} screen={screen} onAct={onAct} />
            ))}
          </section>
        )}
      </CardContent>
    </Card>
  );
}

function PhaseBadge({ rule }: { rule: RuleItem }) {
  const t = useTranslations("commissionRules");
  const variant = rule.phase === "current" ? "success" : rule.phase === "upcoming" ? "warning" : "secondary";
  return <Badge variant={variant}>{t(`phases.${rule.phase}` as never)}</Badge>;
}

function Period({ rule }: { rule: RuleItem }) {
  const t = useTranslations("commissionRules");
  const monthLabel = useMonthInline();
  return (
    <>
      {t("fromMonth", { month: monthLabel(rule.fromMonth) })}
      {rule.toMonth && <span className="block text-xs text-muted-foreground">{t("toMonth", { month: monthLabel(rule.toMonth) })}</span>}
    </>
  );
}

function Actions({ rules, screen, onAct }: { rules: RuleItem[]; screen: RulesScreen; onAct: (rules: RuleItem[], action: "end" | "delete") => void }) {
  const t = useTranslations("commissionRules");
  if (!screen.canEdit) return null;
  const canEnd = rules.every((r) => r.canEnd);
  const canDelete = rules.every((r) => r.canDelete);
  return (
    <div className="flex flex-wrap justify-end gap-2">
      {canEnd && (
        <Button type="button" variant="outline" size="sm" className="min-h-touch md:min-h-0" data-testid="rule-end" onClick={() => onAct(rules, "end")}>
          {t("end")}
        </Button>
      )}
      {canDelete && (
        <Button type="button" variant="ghost" size="sm" className="min-h-touch md:min-h-0" data-testid="rule-delete" onClick={() => onAct(rules, "delete")}>
          {t("delete")}
        </Button>
      )}
    </div>
  );
}

function ScopedTable({ rules, screen, onAct }: { rules: RuleItem[]; screen: RulesScreen; onAct: (rules: RuleItem[], action: "end" | "delete") => void }) {
  const t = useTranslations("commissionRules");
  const text = useRuleText();
  return (
    <Table className={STACKED_ON_PHONE}>
      <TableHeader>
        <TableRow>
          <TableHead>{t("columns.course")}</TableHead>
          <TableHead>{t("columns.enrolmentKind")}</TableHead>
          <TableHead>{t("columns.pays")}</TableHead>
          <TableHead>{t("columns.period")}</TableHead>
          <TableHead>{t("columns.status")}</TableHead>
          {screen.canEdit && <TableHead className="text-right">{t("columns.actions")}</TableHead>}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rules.map((r) => (
          <TableRow key={r.id} data-testid="rule-row" data-rule-id={r.id} data-phase={r.phase}>
            <TableCell className="min-w-36 whitespace-normal max-md:w-full max-md:font-medium">{text.course(r.courseName)}</TableCell>
            <TableCell className="whitespace-nowrap">{text.enrolmentKind(r.enrolmentKind)}</TableCell>
            <TableCell className="whitespace-nowrap font-medium tabular-nums">{text.pays(r)}</TableCell>
            <TableCell className="whitespace-nowrap">
              <Period rule={r} />
            </TableCell>
            <TableCell>
              <PhaseBadge rule={r} />
            </TableCell>
            {screen.canEdit && (
              <TableCell className="max-md:ml-auto">
                <Actions rules={[r]} screen={screen} onAct={onAct} />
              </TableCell>
            )}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

/** One tier set: the tiers that start the same month, as one table with one set of actions. */
function TierSet({ rules, screen, onAct }: { rules: RuleItem[]; screen: RulesScreen; onAct: (rules: RuleItem[], action: "end" | "delete") => void }) {
  const t = useTranslations("commissionRules");
  const text = useRuleText();
  const first = rules[0];
  const sorted = [...rules].sort((a, b) => (a.thresholdVnd ?? 0) - (b.thresholdVnd ?? 0));
  return (
    <div className="flex flex-col gap-2 rounded-lg border p-3" data-testid="tier-set" data-from-month={first.fromMonth}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <Period rule={first} />
          <PhaseBadge rule={first} />
        </div>
        <Actions rules={sorted} screen={screen} onAct={onAct} />
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>{t("columns.threshold")}</TableHead>
            <TableHead>{t("columns.bonus")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {sorted.map((r) => (
            <TableRow key={r.id} data-testid="tier-row">
              <TableCell className="whitespace-nowrap tabular-nums">{t("tierFrom", { threshold: formatVnd(r.thresholdVnd) })}</TableCell>
              <TableCell className="whitespace-nowrap font-medium tabular-nums">{text.tierPays(r)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** End (from a chosen month) or delete one rule, or all tiers of a set. */
function ActDialog({ pending, screen, onClose }: { pending: Pending; screen: RulesScreen; onClose: () => void }) {
  const t = useTranslations("commissionRules");
  const te = useTranslations("errors");
  const router = useRouter();
  const monthLabel = useMonthInline();
  const monthName = useMonthLabel();
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);
  const first = pending.rules[0];
  // The first month a rule can stop applying: not before the current month, and after its own first month.
  const latestStart = pending.rules.reduce((m, r) => (r.fromMonth > m ? r.fromMonth : m), first.fromMonth);
  const earliest = addMonths(latestStart, 1) > screen.currentMonth ? addMonths(latestStart, 1) : screen.currentMonth;
  const months = monthChoices(earliest, 13);
  const [endsFrom, setEndsFrom] = useState(months[earliest === screen.currentMonth ? 1 : 0]);

  function run() {
    setError(null);
    startTransition(async () => {
      for (const r of pending.rules) {
        let result: Result<unknown>;
        try {
          result = pending.action === "end" ? await endCommissionRuleAction({ ruleId: r.id, version: r.version, endsFromMonth: endsFrom }) : await deleteCommissionRuleAction({ ruleId: r.id, version: r.version });
        } catch {
          result = { ok: false, error: { code: "internal" } };
        }
        if (!result.ok) {
          setError(result.error);
          router.refresh();
          return;
        }
      }
      toast.success(pending.action === "end" ? t("ended") : t("deleted"));
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="grid-cols-[minmax(0,1fr)]" data-testid="act-dialog">
        <DialogHeader>
          <DialogTitle>{pending.action === "end" ? t("endTitle") : t("deleteTitle")}</DialogTitle>
          <DialogDescription>
            {pending.action === "end" ? t("endIntro", { from: monthLabel(first.fromMonth) }) : t("deleteIntro")}
          </DialogDescription>
        </DialogHeader>
        {pending.action === "end" && (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="end-from">{t("endFrom")}</Label>
            <Select value={endsFrom} onValueChange={setEndsFrom}>
              <SelectTrigger id="end-from" className="max-w-56" data-testid="end-from-month">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {months.map((m) => (
                  <SelectItem key={m} value={m}>
                    {monthName(m)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">{t("endHelp")}</p>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-destructive" data-testid="act-error">
            {te((Object.values(error.fields ?? {})[0] ?? error.code) as never)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="button" variant={pending.action === "delete" ? "destructive" : "default"} size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={busy} onClick={run} data-testid="act-confirm">
            {pending.action === "end" ? t("endConfirm") : t("deleteConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

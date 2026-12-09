"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toaster";
import { MAX_TARGET_ENROLMENTS, MAX_TARGET_VND, parseFigure, progressPercent, type SalesTargetFigures } from "@/features/sales-targets/form";
import type { BranchTargets, SalesTargetRow } from "@/features/sales-targets/service";
import type { AppError, Result } from "@/lib/errors";
import { formatVnd } from "@/lib/format/money";
import { clearSalesTargetAction, setSalesTargetAction } from "./actions";

// One branch of the month's targets. One DOM for both widths: each row is a stacked card on a phone
// (labels above the figures) and a table-like grid row from lg up (labels in the header row).
const GRID = "lg:grid lg:grid-cols-[minmax(0,1.6fr)_minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,0.7fr)_minmax(0,1.9fr)] lg:items-center lg:gap-3";
const group = (n: number) => n.toLocaleString("vi-VN");

function Cell({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <div className="text-xs text-muted-foreground lg:hidden">{label}</div>
      {children}
    </div>
  );
}

type RowProps = {
  month: string;
  branchId: string;
  canEdit: boolean;
  /** The person's row; for the branch row `salesUserId` is null. */
  salesUserId: string | null;
  name: string;
  badge?: string | null;
  figures: SalesTargetFigures;
  rowId: string | null;
  version: number | null;
  /** Shown as the placeholder of an empty branch figure: the team total. */
  hint?: SalesTargetFigures;
  actual: number | null;
  progressTarget: number | null;
  setLabel: string;
  clearLabel: string;
  note?: string | null;
  testId: string;
};

function TargetRow(p: RowProps) {
  const t = useTranslations("salesTargets");
  const te = useTranslations("errors");
  const router = useRouter();
  const [revenue, setRevenue] = useState(p.figures.revenueTargetVnd === null ? "" : group(p.figures.revenueTargetVnd));
  const [enrolments, setEnrolments] = useState(p.figures.enrolmentTarget === null ? "" : String(p.figures.enrolmentTarget));
  const [error, setError] = useState<string | null>(null);
  const [busy, startTransition] = useTransition();
  const percent = progressPercent(p.actual, p.progressTarget);
  const revenueValue = parseFigure(revenue, MAX_TARGET_VND);
  const enrolmentValue = parseFigure(enrolments, MAX_TARGET_ENROLMENTS);
  const invalid = revenueValue === undefined || enrolmentValue === undefined;
  const empty = revenueValue === null && enrolmentValue === null;
  const dirty = !invalid && (revenueValue !== p.figures.revenueTargetVnd || enrolmentValue !== p.figures.enrolmentTarget);

  async function call<T>(fn: () => Promise<Result<T>>, done: string) {
    setError(null);
    let result: Result<T>;
    try {
      result = await fn();
    } catch {
      result = { ok: false, error: { code: "internal" } as AppError };
    }
    if (!result.ok) {
      setError(te(result.error.code as never, (result.error.meta ?? {}) as never));
      // A changed row: show the latest numbers.
      if (result.error.code === "sales_target.stale") router.refresh();
      return;
    }
    toast.success(done);
    router.refresh();
  }

  const save = () =>
    startTransition(() =>
      call(
        () => setSalesTargetAction({ branchId: p.branchId, month: p.month, salesUserId: p.salesUserId, revenueTargetVnd: revenueValue, enrolmentTarget: enrolmentValue, version: p.version }),
        t("saved"),
      ),
    );
  const clear = () =>
    startTransition(() => call(() => clearSalesTargetAction({ branchId: p.branchId, month: p.month, salesUserId: p.salesUserId, version: p.version }), t("cleared")));

  const field = (label: string, value: string, set: (v: string) => void, placeholder: string | undefined, id: string, money = false) => {
    const input = (
      <Input
        inputMode="numeric"
        autoComplete="off"
        aria-label={`${label}: ${p.name}`}
        aria-invalid={value.trim() !== "" && parseFigure(value, Number.MAX_SAFE_INTEGER) === undefined ? true : undefined}
        value={value}
        placeholder={placeholder}
        onChange={(e) => set(e.target.value)}
        className={money ? "pr-7" : undefined}
        data-testid={id}
      />
    );
    // Amounts show the currency sign inside the box, like the read-only figures.
    return money ? (
      <div className="relative">
        {input}
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-3 flex items-center text-muted-foreground">
          ₫
        </span>
      </div>
    ) : (
      input
    );
  };
  const text = (v: number | null, fmt: (n: number) => string, id: string) => (
    <span className="tabular-nums" data-testid={id}>
      {v === null ? t("notSet") : fmt(v)}
    </span>
  );

  return (
    <li className={`flex min-w-0 flex-col gap-2 border-b py-3 last:border-b-0 ${GRID}`} data-testid={p.testId} data-person={p.salesUserId ?? "branch"}>
      <div className="min-w-0">
        <div className="font-medium break-words" data-testid="target-name">
          {p.name}
        </div>
        {p.badge ? <Badge variant="warning">{p.badge}</Badge> : null}
        {p.note ? (
          <div className="text-xs text-muted-foreground" data-testid="target-note">
            {p.note}
          </div>
        ) : null}
      </div>
      <Cell label={t("columns.revenueTarget")}>
        {p.canEdit ? field(t("columns.revenueTarget"), revenue, setRevenue, p.hint?.revenueTargetVnd != null ? group(p.hint.revenueTargetVnd) : undefined, "target-revenue-input", true) : text(p.figures.revenueTargetVnd, (n) => formatVnd(n), "target-revenue")}
      </Cell>
      <Cell label={t("columns.enrolmentTarget")}>
        {p.canEdit ? field(t("columns.enrolmentTarget"), enrolments, setEnrolments, p.hint?.enrolmentTarget != null ? String(p.hint.enrolmentTarget) : undefined, "target-enrolment-input") : text(p.figures.enrolmentTarget, (n) => t("enrolmentCount", { count: n }), "target-enrolment")}
      </Cell>
      <Cell label={t("columns.revenueActual")}>
        <span className="tabular-nums" data-testid="target-actual">
          {p.actual === null ? "—" : formatVnd(p.actual)}
        </span>
      </Cell>
      <Cell label={t("columns.progress")}>
        <span className="tabular-nums" data-testid="target-progress">
          {percent === null ? "—" : `${percent}%`}
        </span>
      </Cell>
      {p.canEdit ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap gap-2">
            <Button type="button" size="sm" disabled={busy || invalid || empty || !dirty} onClick={save} data-testid="target-save">
              {busy ? t("working") : p.setLabel}
            </Button>
            {p.rowId ? (
              <Button type="button" size="sm" variant="outline" className="h-auto min-h-8 max-w-full whitespace-normal text-left" disabled={busy} onClick={clear} data-testid="target-clear">
                {p.clearLabel}
              </Button>
            ) : null}
          </div>
          {invalid ? (
            <p className="text-xs text-destructive" data-testid="target-input-error">
              {t("inputInvalid")}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="text-xs text-destructive" data-testid="target-error">
              {error}
            </p>
          ) : null}
        </div>
      ) : (
        <div className="hidden lg:block" />
      )}
    </li>
  );
}

export function TargetsBranch({ month, group: g, mine, showBranchName }: { month: string; group: BranchTargets; mine: boolean; showBranchName: boolean }) {
  const t = useTranslations("salesTargets");
  const b = g.branch;
  const branchSet = b !== null && (b.set.revenueTargetVnd !== null || b.set.enrolmentTarget !== null);
  const differs = b !== null && branchSet && (b.set.revenueTargetVnd !== b.derived.revenueTargetVnd || b.set.enrolmentTarget !== b.derived.enrolmentTarget);
  const derivedKnown = b !== null && (b.derived.revenueTargetVnd !== null || b.derived.enrolmentTarget !== null);
  const derivedNote = b && derivedKnown && (differs || (!branchSet && g.canEdit && derivedKnown)) ? t("branchTotal.derivedNote", { revenue: b.derived.revenueTargetVnd === null ? t("notSet") : formatVnd(b.derived.revenueTargetVnd), enrolments: b.derived.enrolmentTarget ?? 0 }) : null;
  // The row keys include the figures so an editor restarts from the saved numbers after a refresh.
  const sig = (r: SalesTargetFigures & { version: number | null }) => `${r.version}:${r.revenueTargetVnd}:${r.enrolmentTarget}`;
  return (
    <section className="min-w-0 rounded-lg border p-3 lg:p-4" aria-label={g.branchName} data-testid="targets-branch" data-branch={g.branchId}>
      {showBranchName ? <h2 className="mb-2 text-base font-semibold">{g.branchName}</h2> : null}
      <div className={`hidden border-b pb-2 text-xs font-medium text-muted-foreground ${GRID}`} aria-hidden="true">
        <div>{t("columns.person")}</div>
        <div>{t("columns.revenueTarget")}</div>
        <div>{t("columns.enrolmentTarget")}</div>
        <div>{t("columns.revenueActual")}</div>
        <div>{t("columns.progress")}</div>
        <div />
      </div>
      <ul className="flex flex-col" data-testid="target-rows">
        {g.people.map((r: SalesTargetRow) => (
          <TargetRow
            key={`${r.salesUserId}:${sig(r)}`}
            month={month}
            branchId={g.branchId}
            canEdit={g.canEdit}
            salesUserId={r.salesUserId}
            name={r.salesName}
            badge={r.current ? null : t("notCurrent")}
            figures={r}
            rowId={r.id}
            version={r.version}
            actual={r.actualRevenueVnd}
            progressTarget={r.revenueTargetVnd}
            setLabel={t("save")}
            clearLabel={t("clear")}
            testId="target-row"
          />
        ))}
        {b && !mine ? (
          <TargetRow
            key={`branch:${sig({ ...b.set, version: b.version })}:${sig({ ...b.derived, version: null })}`}
            month={month}
            branchId={g.branchId}
            canEdit={g.canEdit}
            salesUserId={null}
            name={branchSet || g.canEdit ? t("branchTotal.set") : t("branchTotal.derived")}
            figures={g.canEdit ? b.set : b.effective}
            hint={g.canEdit ? b.derived : undefined}
            rowId={b.id}
            version={b.version}
            actual={b.actualRevenueVnd}
            progressTarget={b.effective.revenueTargetVnd}
            setLabel={branchSet ? t("save") : t("branchTotal.setAction")}
            clearLabel={t("branchTotal.clearAction")}
            note={derivedNote}
            testId="branch-total"
          />
        ) : null}
      </ul>
    </section>
  );
}

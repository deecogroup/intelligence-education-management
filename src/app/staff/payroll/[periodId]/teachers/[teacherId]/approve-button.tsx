"use client";

import { CheckIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { CalculateButton } from "@/app/staff/payroll/calculate-button";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";
import type { AppError } from "@/lib/errors";
import { formatVnd } from "@/lib/format/money";
import { approveStatementsAction } from "../../../actions";

export type ApprovePart = { statementId: string; version: number; branchId: string; branchName: string; totalVnd: number; lineCount: number };

// "Duyệt" (issue #143 AC2): approves every draft part of this teacher the approver holds (defaults row 211), after a
// confirmation that lists each branch's part with its total. Disabled with the reason while a part has a line with no
// rate. A refusal names the branch; a rate or session changed since the calculation offers "Tính lại" for the teacher.
export function ApproveStatementButton({
  periodId,
  teacherId,
  parts,
  unpricedBranchNames,
  limited,
}: {
  periodId: string;
  teacherId: string;
  parts: ApprovePart[];
  /** Branch names of the parts that still have an unpriced line: approval waits for a rate. */
  unpricedBranchNames: string[];
  /** The approver holds only some branches: parts elsewhere wait for the people who hold them. */
  limited: boolean;
}) {
  const t = useTranslations("payroll.approve");
  const te = useTranslations("errors");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();
  const blocked = unpricedBranchNames.length > 0;
  const branchName = (error?.meta?.branchId ? parts.find((p) => p.branchId === error.meta?.branchId)?.branchName : undefined) ?? null;

  function run() {
    setError(null);
    startTransition(async () => {
      let result;
      try {
        result = await approveStatementsAction({ parts: parts.map((p) => ({ statementId: p.statementId, version: p.version })) });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) {
        setError(result.error);
        if (result.error.code === "conflict.stale" || result.error.code === "pay_statement.locked") router.refresh();
        return;
      }
      toast.success(t("done", { count: result.data.approved.length }));
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button type="button" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={blocked} onClick={() => setOpen(true)} aria-describedby={blocked ? "approve-blocked" : undefined} data-testid="statement-approve">
        <CheckIcon aria-hidden />
        {t("button")}
      </Button>
      {blocked && (
        <p id="approve-blocked" className="max-w-prose text-sm text-muted-foreground" data-testid="statement-approve-blocked">
          {t("blocked", { branches: unpricedBranchNames.join(", ") })}
        </p>
      )}
      <Dialog open={open} onOpenChange={(o) => !o && setOpen(false)}>
        <DialogContent className="max-w-md grid-cols-[minmax(0,1fr)]" data-testid="statement-approve-dialog">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("intro")}</DialogDescription>
          </DialogHeader>
          <ul className="flex flex-col gap-1 rounded-md border p-3 text-sm" data-testid="statement-approve-parts">
            {parts.map((p) => (
              <li key={p.statementId} className="flex flex-wrap items-baseline justify-between gap-2" data-branch-id={p.branchId}>
                <span className="font-medium">{p.branchName}</span>
                <span className="tabular-nums">{formatVnd(p.totalVnd)}</span>
              </li>
            ))}
          </ul>
          {limited && <p className="text-sm text-muted-foreground">{t("limited")}</p>}
          {error && (
            <div role="alert" className="flex flex-col items-start gap-2 text-sm text-destructive" data-testid="statement-approve-error">
              <p>
                {te(error.code as never)}
                {branchName ? ` ${t("atBranch", { branch: branchName })}` : ""}
              </p>
              {error.code === "pay_statement.needs_recalculation" && <CalculateButton periodId={periodId} teacherId={teacherId} label={t("recalculate")} variant="outline" testId="statement-approve-recalculate" />}
            </div>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={() => setOpen(false)}>
              {t("cancel")}
            </Button>
            <Button type="button" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={pending} onClick={run} data-testid="statement-approve-confirm">
              {pending ? t("approving") : t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

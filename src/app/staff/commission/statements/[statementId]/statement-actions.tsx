"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";
import type { AppError, Result } from "@/lib/errors";
import { approveStatementAction, buildStatementsAction, discardStatementAction } from "../actions";

type Kind = "rebuild" | "discard" | "approve";

// Rebuild, discard and approve a draft (issue #153). Rebuild and discard: owner and accountant; approve:
// the owner, disabled with a reason while the month is open. Each asks first; the server checks again.
export function StatementActions({
  statementId,
  version,
  branchId,
  month,
  monthText,
  lineCount,
  totalText,
  canRebuild,
  canDiscard,
  showApprove,
  canApprove,
}: {
  statementId: string;
  version: number;
  branchId: string;
  month: string;
  monthText: string;
  lineCount: number;
  totalText: string;
  canRebuild: boolean;
  canDiscard: boolean;
  showApprove: boolean;
  canApprove: boolean;
}) {
  const t = useTranslations("commissionStatements");
  const te = useTranslations("errors");
  const router = useRouter();
  const [kind, setKind] = useState<Kind | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [busy, startTransition] = useTransition();

  function close() {
    setKind(null);
    setError(null);
  }

  function run(k: Kind) {
    setError(null);
    startTransition(async () => {
      let result: Result<unknown>;
      try {
        result =
          k === "rebuild"
            ? await buildStatementsAction({ month, branchId })
            : k === "discard"
              ? await discardStatementAction({ statementId, version })
              : await approveStatementAction({ statementId, version });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setError(result.error);
        if (result.error.code === "commission_statement.stale" || result.error.code === "commission_statement.locked") router.refresh();
        return;
      }
      if (k === "rebuild") {
        const mine = (result.data as { statements: { statementId: string; addedLineCount: number }[] }).statements.find((s) => s.statementId === statementId);
        toast.success(t("rebuild.done", { added: mine?.addedLineCount ?? 0 }));
      } else if (k === "discard") {
        toast.success(t("discard.done", { count: (result.data as { releasedLineCount: number }).releasedLineCount }));
      } else {
        toast.success(t("approve.done"));
      }
      close();
      if (k === "discard") router.push("/staff/commission/statements?month=" + month);
      else router.refresh();
    });
  }

  if (!canRebuild && !canDiscard && !showApprove) return null;
  const text = kind
    ? { title: t(`${kind}.title`), confirm: t(`${kind}.confirm`), cancel: kind === "rebuild" ? t("build.cancel") : t(`${kind}.cancel` as "discard.cancel") }
    : null;
  const intro =
    kind === "rebuild" ? t("rebuild.intro") : kind === "discard" ? t("discard.intro", { count: lineCount }) : kind === "approve" ? t("approve.intro", { total: totalText }) : "";

  return (
    <div className="flex flex-col gap-2" data-testid="statement-actions">
      <div className="flex flex-wrap items-center gap-2">
        {canRebuild && (
          <Button type="button" variant="outline" onClick={() => setKind("rebuild")} data-testid="rebuild-statement">
            {t("rebuild.button")}
          </Button>
        )}
        {canDiscard && (
          <Button type="button" variant="outline" onClick={() => setKind("discard")} data-testid="discard-statement">
            {t("discard.button")}
          </Button>
        )}
        {showApprove && (
          <Button type="button" disabled={!canApprove} onClick={() => setKind("approve")} data-testid="approve-statement">
            {t("approve.button")}
          </Button>
        )}
      </div>
      {showApprove && !canApprove && (
        <p className="text-sm text-muted-foreground" data-testid="approve-month-open">
          {t("approve.monthOpen", { month: monthText })}
        </p>
      )}
      {kind && text && (
        <Dialog open onOpenChange={(v) => !v && close()}>
          <DialogContent className="grid-cols-[minmax(0,1fr)]" data-testid="statement-dialog">
            <DialogHeader>
              <DialogTitle>{text.title}</DialogTitle>
              <DialogDescription>{intro}</DialogDescription>
            </DialogHeader>
            {error && (
              <p role="alert" className="text-sm text-destructive" data-testid="statement-error">
                {te(error.code as never, (error.meta ?? {}) as never)}
              </p>
            )}
            <DialogFooter>
              <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={close}>
                {text.cancel}
              </Button>
              <Button type="button" variant={kind === "discard" ? "destructive" : "default"} size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={busy} onClick={() => run(kind)} data-testid="statement-confirm">
                {text.confirm}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

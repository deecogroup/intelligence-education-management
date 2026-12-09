"use client";

import { CheckIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";
import type { AppError } from "@/lib/errors";
import { setPeriodStatusAction } from "./actions";

// "Duyệt kỳ lương" (issue #143 AC2): approves the period itself once it is in review and every statement is approved;
// the approver must hold every active branch. Disabled with the reason while drafts remain. Irreversible: confirm first.
export function ApprovePeriodButton({ periodId, version, draftCount }: { periodId: string; version: number; draftCount: number }) {
  const t = useTranslations("payroll.periodApprove");
  const te = useTranslations("errors");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();
  const blocked = draftCount > 0;

  function run() {
    setError(null);
    startTransition(async () => {
      let result;
      try {
        result = await setPeriodStatusAction({ periodId, version, status: "approved" });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) {
        setError(result.error);
        if (result.error.code === "conflict.stale") router.refresh();
        return;
      }
      toast.success(t("done"));
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button type="button" disabled={blocked} onClick={() => setOpen(true)} aria-describedby={blocked ? "period-approve-blocked" : undefined} data-testid="period-approve">
        <CheckIcon aria-hidden />
        {t("button")}
      </Button>
      {blocked && (
        <p id="period-approve-blocked" className="max-w-prose text-sm text-muted-foreground" data-testid="period-approve-blocked">
          {t("blocked", { count: draftCount })}
        </p>
      )}
      <Dialog open={open} onOpenChange={(o) => !o && setOpen(false)}>
        <DialogContent className="grid-cols-[minmax(0,1fr)]" data-testid="period-approve-dialog">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("intro")}</DialogDescription>
          </DialogHeader>
          {error && (
            <p role="alert" className="text-sm text-destructive" data-testid="period-approve-error">
              {te(error.code as never)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={() => setOpen(false)}>
              {t("cancel")}
            </Button>
            <Button type="button" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={pending} onClick={run} data-testid="period-approve-confirm">
              {t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

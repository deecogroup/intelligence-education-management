"use client";

import { Trash2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";
import type { AppError } from "@/lib/errors";
import { removeAdjustmentAction } from "../../../actions";

// Removes an adjustment line from a draft part (issue #143 AC1) after a confirmation. A part left with no line is
// discarded. `version` is the part's version the page was rendered with.
export function RemoveAdjustmentButton({ lineId, version, label }: { lineId: string; version: number; label: string }) {
  const t = useTranslations("payroll.adjust");
  const te = useTranslations("errors");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();

  function run() {
    setError(null);
    startTransition(async () => {
      let result;
      try {
        result = await removeAdjustmentAction({ lineId, statementVersion: version });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) {
        setError(result.error);
        if (result.error.code === "conflict.stale" || result.error.code === "pay_statement.locked") router.refresh();
        return;
      }
      toast.success(t("removed"));
      setOpen(false);
      router.refresh();
    });
  }

  return (
    <>
      <Button type="button" variant="outline" size="sm" className="min-h-touch min-w-touch md:min-h-0 md:min-w-0" aria-label={label} onClick={() => setOpen(true)} data-testid="adjustment-remove">
        <Trash2Icon aria-hidden />
        {t("remove")}
      </Button>
      <Dialog open={open} onOpenChange={(o) => !o && setOpen(false)}>
        <DialogContent className="grid-cols-[minmax(0,1fr)]" data-testid="adjustment-remove-dialog">
          <DialogHeader>
            <DialogTitle>{t("removeTitle")}</DialogTitle>
            <DialogDescription>{t("removeIntro")}</DialogDescription>
          </DialogHeader>
          {error && (
            <p role="alert" className="text-sm text-destructive" data-testid="adjustment-remove-error">
              {te(error.code as never)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={() => setOpen(false)}>
              {t("cancel")}
            </Button>
            <Button type="button" variant="destructive" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={pending} onClick={run} data-testid="adjustment-remove-confirm">
              {t("removeConfirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

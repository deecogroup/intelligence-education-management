"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import type { PayrollPeriodStatus } from "@/db/schema";
import type { AppError } from "@/lib/errors";
import { setPeriodStatusAction } from "./actions";

// Moves a period between open and in review (issue #142; approval is #143). The version is the one the page was
// rendered with: a change made meanwhile by someone else answers `conflict.stale`.
export function StatusButton({ periodId, version, status }: { periodId: string; version: number; status: PayrollPeriodStatus }) {
  const t = useTranslations("payroll.period");
  const te = useTranslations("errors");
  const router = useRouter();
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();
  if (status === "approved") return null;
  const target = status === "open" ? "in_review" : "open";

  function run() {
    setError(null);
    startTransition(async () => {
      let result;
      try {
        result = await setPeriodStatusAction({ periodId, version, status: target });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }
      toast.success(t("statusChanged"));
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button type="button" variant="outline" onClick={run} disabled={pending} data-testid="payroll-status">
        {target === "in_review" ? t("toReview") : t("reopen")}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive" data-testid="payroll-status-error">
          {te(error.code as never)}
        </p>
      )}
    </div>
  );
}

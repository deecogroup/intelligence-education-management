"use client";

import { CalculatorIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { toast } from "@/components/ui/toaster";
import type { AppError } from "@/lib/errors";
import { calculatePeriodAction } from "./actions";

// "Tính lương" / "Tính lại" (issue #142): builds or rebuilds the drafts of the period (or of one teacher) from the
// taught sessions. Approved statements are never touched; the answer says what changed.
export function CalculateButton({
  periodId,
  teacherId,
  label,
  ariaLabel,
  variant = "default",
  testId = "payroll-calculate",
}: {
  periodId: string;
  teacherId?: string;
  label?: string;
  ariaLabel?: string;
  variant?: "default" | "outline";
  testId?: string;
}) {
  const t = useTranslations("payroll.period");
  const tr = useTranslations("payroll.period.result");
  const te = useTranslations("errors");
  const router = useRouter();
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();

  function run() {
    setError(null);
    startTransition(async () => {
      let result;
      try {
        result = await calculatePeriodAction(teacherId ? { periodId, teacherId } : { periodId });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const c = result.data;
      if (c.parts.length === 0) toast.info(tr("nothing"));
      else toast.success(tr("done", { created: c.created, rebuilt: c.rebuilt, discarded: c.discarded }));
      if (c.approved > 0) toast.info(tr("approvedKept", { count: c.approved }));
      if (c.unpaidTaughtCount > 0) toast.info(tr("unpaid", { count: c.unpaidTaughtCount }));
      if (c.unpricedLineCount > 0) toast.warning(tr("unpriced", { count: c.unpricedLineCount }));
      router.refresh();
    });
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button type="button" variant={variant} size={teacherId ? "sm" : "default"} className={teacherId ? "min-h-touch min-w-touch md:min-h-0 md:min-w-0" : undefined} onClick={run} disabled={pending} aria-label={ariaLabel} data-testid={testId}>
        {!teacherId && <CalculatorIcon aria-hidden />}
        {pending ? t("calculating") : (label ?? t("calculate"))}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive" data-testid="payroll-calculate-error">
          {te(error.code as never)}
        </p>
      )}
    </div>
  );
}

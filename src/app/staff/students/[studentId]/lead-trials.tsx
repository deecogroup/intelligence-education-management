"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { cancelTrialAction } from "@/app/staff/leads/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toLocal } from "@/features/classes/plan";
import type { LeadTrial, TrialState } from "@/features/trials/types";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";

// A lead's trial lessons on the student profile (issue #154): the lesson, its derived state and,
// for a lead writer, a cancel while no attendance exists.

const STATE_BADGE: Record<TrialState, "secondary" | "success" | "warning" | "destructive"> = {
  booked: "secondary",
  done: "success",
  missed: "warning",
  session_cancelled: "destructive",
};

export function LeadTrials({ trials, timeZone }: { trials: LeadTrial[]; timeZone: string }) {
  const t = useTranslations("trials");
  const te = useTranslations("errors");
  const router = useRouter();
  const [cancelling, setCancelling] = useState<LeadTrial | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);

  const when = (x: LeadTrial) => {
    if (!x.startsAt) return formatDate(x.day);
    const start = toLocal(new Date(x.startsAt), timeZone);
    return `${formatDate(start.date)} ${start.time}`;
  };

  function confirm() {
    if (!cancelling || inFlight.current) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      let result: Result<{ placeId: string }>;
      try {
        result = await cancelTrialAction({ placeId: cancelling.placeId });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        toast.success(t("cancel.done"));
        setCancelling(null);
        router.refresh();
        return;
      }
      setError(result.error);
    });
  }

  if (trials.length === 0) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="lead-trials-empty">
        {t("section.empty")}
      </p>
    );
  }
  return (
    <>
      <ul className="flex flex-col gap-3" aria-label={t("section.caption")} data-testid="lead-trials">
        {trials.map((x) => (
          <li key={x.placeId} className="flex flex-col gap-2 rounded-md border p-3 md:flex-row md:items-center md:justify-between" data-testid="lead-trial" data-state={x.state} data-class-code={x.classCode}>
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="font-medium break-words">
                {x.classCode} · {x.className}
              </span>
              <span className="text-sm tabular-nums text-muted-foreground">{x.startsAt ? when(x) : `${formatDate(x.day)} · ${t("section.noSession")}`}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant={STATE_BADGE[x.state]} data-testid="lead-trial-state">
                {t(`section.states.${x.state}`)}
              </Badge>
              {x.canCancel && (
                <Button
                  type="button"
                  variant="outline"
                  className="h-touch md:h-9"
                  aria-label={t("cancel.label", { class: x.classCode, date: formatDate(x.day) })}
                  onClick={() => {
                    setError(null);
                    setCancelling(x);
                  }}
                  data-testid="cancel-trial"
                >
                  {t("cancel.button")}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <Dialog open={cancelling !== null} onOpenChange={(open) => !open && !inFlight.current && setCancelling(null)}>
        <DialogContent data-testid="cancel-trial-dialog">
          <DialogHeader>
            <DialogTitle>{t("cancel.title")}</DialogTitle>
            <DialogDescription>{cancelling ? t("cancel.description", { class: cancelling.classCode, date: formatDate(cancelling.day) }) : ""}</DialogDescription>
          </DialogHeader>
          {error && (
            <p className="text-sm text-destructive" role="alert" data-testid="cancel-trial-error">
              {te(error.code as never)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => setCancelling(null)}>
              {t("cancel.keep")}
            </Button>
            <Button type="button" className="h-touch md:h-10" disabled={pending} onClick={confirm} data-testid="cancel-trial-confirm">
              {pending ? t("cancel.saving") : t("cancel.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

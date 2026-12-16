"use client";

import { useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { PlacementResultDialog } from "@/components/placement-tests/result-dialog";
import { ResultSummary } from "@/components/placement-tests/result-summary";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";
import type { LeadPlacementTest, PlacementTestState } from "@/features/placement-tests/types";
import type { AppError, Result } from "@/lib/errors";
import { formatDate, toLocalInput } from "@/lib/format/date";
import { cancelPlacementTestAction, removePlacementResultAction, savePlacementResultAction } from "../placement-actions";

// A lead's placement tests on the profile (issue #165): the booking (day, time, room, teacher), its
// derived state, the result and, for the roles that may, enter or change the result and cancel a test
// that has none. Cards on every width (the list is short); buttons stack on a phone.

const STATE_BADGE: Record<PlacementTestState, "secondary" | "success" | "destructive"> = {
  booked: "secondary",
  done: "success",
  cancelled: "destructive",
};

export function LeadPlacementTests({ tests, studentName, today, timeZone }: { tests: LeadPlacementTest[]; studentName: string; today: string; timeZone: string }) {
  const t = useTranslations("placementTests");
  const te = useTranslations("errors");
  const [cancelling, setCancelling] = useState<LeadPlacementTest | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);

  const when = (x: LeadPlacementTest) => {
    const a = toLocalInput(new Date(x.startsAt), timeZone);
    const b = toLocalInput(new Date(x.endsAt), timeZone);
    return `${formatDate(a.slice(0, 10))} · ${a.slice(11)}–${b.slice(11)}`;
  };
  const day = (x: LeadPlacementTest) => formatDate(toLocalInput(new Date(x.startsAt), timeZone).slice(0, 10));

  function confirm() {
    if (!cancelling || inFlight.current) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      let result: Result<{ placementTestId: string }>;
      try {
        result = await cancelPlacementTestAction({ placementTestId: cancelling.placementTestId, version: cancelling.bookingVersion });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        toast.success(t("cancel.done"));
        setCancelling(null);
        return;
      }
      setError(result.error);
    });
  }

  if (tests.length === 0) {
    return (
      <p className="text-sm text-muted-foreground" data-testid="lead-placement-empty">
        {t("section.empty")}
      </p>
    );
  }
  return (
    <>
      <ul className="flex flex-col gap-3" aria-label={t("section.caption")} data-testid="lead-placement-tests">
        {tests.map((x) => (
          <li key={x.placementTestId} className="flex flex-col gap-3 rounded-md border p-3" data-testid="lead-placement-test" data-state={x.state}>
            <div className="flex flex-col gap-2 md:flex-row md:items-start md:justify-between">
              <div className="flex min-w-0 flex-col gap-0.5">
                <span className="font-medium tabular-nums">{when(x)}</span>
                <span className="text-sm text-muted-foreground">
                  {[x.roomName ? t("section.room", { room: x.roomName }) : t("section.noRoom"), x.teacherName ? t("section.teacher", { name: x.teacherName }) : null].filter(Boolean).join(" · ")}
                </span>
              </div>
              <Badge variant={STATE_BADGE[x.state]} className="self-start" data-testid="lead-placement-state">
                {t(`section.states.${x.state}`)}
              </Badge>
            </div>
            {x.result && <ResultSummary result={x.result} />}
            {(x.canEditResult || x.canCancel) && (
              <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
                {x.canEditResult && (
                  <PlacementResultDialog
                    placementTestId={x.placementTestId}
                    studentName={studentName}
                    existing={x.result}
                    today={today}
                    save={savePlacementResultAction}
                    remove={removePlacementResultAction}
                    variant={x.result ? "outline" : "default"}
                  />
                )}
                {x.canCancel && (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-touch md:h-10"
                    aria-label={t("cancel.label", { date: day(x) })}
                    onClick={() => {
                      setError(null);
                      setCancelling(x);
                    }}
                    data-testid="cancel-placement"
                  >
                    {t("cancel.button")}
                  </Button>
                )}
              </div>
            )}
          </li>
        ))}
      </ul>
      <Dialog open={cancelling !== null} onOpenChange={(open) => !open && !inFlight.current && setCancelling(null)}>
        <DialogContent data-testid="cancel-placement-dialog">
          <DialogHeader>
            <DialogTitle>{t("cancel.title")}</DialogTitle>
            <DialogDescription>{cancelling ? t("cancel.description", { date: day(cancelling) }) : ""}</DialogDescription>
          </DialogHeader>
          {error && (
            <p className="text-sm text-destructive" role="alert" data-testid="cancel-placement-error">
              {te(error.code as never)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => setCancelling(null)}>
              {t("cancel.keep")}
            </Button>
            <Button type="button" className="h-touch md:h-10" disabled={pending} onClick={confirm} data-testid="cancel-placement-confirm">
              {pending ? t("cancel.saving") : t("cancel.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

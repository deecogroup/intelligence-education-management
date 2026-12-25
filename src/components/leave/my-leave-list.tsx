"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";
import { withdrawLeaveAction } from "@/features/leave/actions";
import { leaveRangeText } from "@/features/leave/format";
import type { LeaveRequestView } from "@/features/leave/types";
import type { AppError } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { LeaveParts, LeaveStatusBadge } from "./leave-parts";

// "My leave" (issue #104 AC4): the teacher's requests, each with the decision of every branch, and
// "Hủy đơn" (cancel) while the request is active and not yet started. Cancelling asks first.
export function CancelButton({ item, staff = false }: { item: Pick<LeaveRequestView, "id" | "version">; staff?: boolean }) {
  const t = useTranslations("leave.cancel");
  const te = useTranslations("errors");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();

  function run() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await withdrawLeaveAction({ id: item.id, version: item.version });
        if (!result.ok) return setError(result.error);
        setOpen(false);
        toast.success(t("done"));
        router.refresh();
      } catch {
        setError({ code: "internal" });
      }
    });
  }

  return (
    <>
      <Button type="button" variant="outline" size="lg" className="w-full sm:w-auto" onClick={() => setOpen(true)} data-testid="leave-cancel">
        {t("button")}
      </Button>
      <Dialog open={open} onOpenChange={(o) => !pending && setOpen(o)}>
        <DialogContent data-testid="leave-cancel-dialog">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{staff ? t("staffBody") : t("body")}</DialogDescription>
          </DialogHeader>
          {error && (
            <p role="alert" className="text-sm text-destructive" data-testid="leave-cancel-error">
              {te(error.code as never)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" disabled={pending} onClick={() => setOpen(false)}>
              {t("keep")}
            </Button>
            <Button type="button" variant="destructive" size="lg" disabled={pending} onClick={run} data-testid="leave-cancel-confirm">
              {pending ? t("cancelling") : t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export function MyLeaveList({ items, timeZone }: { items: LeaveRequestView[]; timeZone: string }) {
  const t = useTranslations("leave.list");
  const day = (iso: string) => formatDate(new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)));
  return (
    <ul className="flex flex-col gap-3" data-testid="leave-list">
      {items.map((item) => (
        <li key={item.id}>
          <Card data-testid="leave-request" data-request-id={item.id} data-status={item.overall}>
            <CardContent className="flex flex-col gap-3 p-4">
              <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <h2 className="text-base font-semibold break-words" data-testid="leave-request-range">
                    {leaveRangeText(item)}
                  </h2>
                  <span className="text-sm sm:text-xs text-muted-foreground">{t("submittedAt", { date: day(item.createdAt) })}</span>
                </div>
                <LeaveStatusBadge status={item.overall} testId="leave-overall-status" />
              </div>
              <p className="text-sm break-words">
                <span className="text-muted-foreground">{t("reason")}: </span>
                {item.reason ?? t("noReason")}
              </p>
              <div className="flex flex-col gap-2">
                <h3 className="text-sm font-medium">{t("parts")}</h3>
                <LeaveParts parts={item.parts} timeZoneDate={day} />
              </div>
              {item.canWithdraw && <CancelButton item={item} />}
            </CardContent>
          </Card>
        </li>
      ))}
    </ul>
  );
}

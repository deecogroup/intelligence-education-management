"use client";

import { useTranslations } from "next-intl";
import { useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { StaffRole } from "@/db/schema";
import type { AppError, Result } from "@/lib/errors";
import { unscheduleMakeupAction } from "../makeup-actions";
import { ScheduleMakeupDialog } from "./schedule-makeup-dialog";

// The buttons of one make-up credit on the student profile (issue #126): "Xếp lịch học bù" on an
// available credit, "Đổi lịch" and "Hủy lịch" on a booked one that has not started. The section
// only renders it for a user who may schedule at the credit's branch, with the flag on.
export function MakeupCreditActions({
  creditId,
  version,
  status,
  upcoming,
  studentName,
  role,
  consentGranted,
  timeZone,
}: {
  creditId: string;
  version: number;
  status: "available" | "scheduled";
  /** A booked make-up that has not started (it can be moved or unbooked). */
  upcoming: boolean;
  studentName: string;
  role: StaffRole;
  consentGranted: boolean;
  timeZone: string;
}) {
  const t = useTranslations("makeupScheduling");
  const te = useTranslations("errors");
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);

  function confirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      let result: Result<{ creditId: string; version: number }>;
      try {
        result = await unscheduleMakeupAction({ creditId, version });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        toast.success(t("unschedule.done"));
        setOpen(false);
        return;
      }
      setError(result.error);
    });
  }

  if (status === "available") {
    return (
      <div className="flex flex-wrap gap-2">
        <ScheduleMakeupDialog creditId={creditId} studentName={studentName} role={role} consentGranted={consentGranted} timeZone={timeZone} mode="schedule" />
      </div>
    );
  }
  if (!upcoming) return null;
  return (
    <div className="flex flex-wrap gap-2">
      <ScheduleMakeupDialog creditId={creditId} studentName={studentName} role={role} consentGranted={consentGranted} timeZone={timeZone} mode="move" />
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && inFlight.current) return;
          setOpen(next);
          if (next) setError(null);
        }}
      >
        <Button type="button" size="sm" variant="outline" className="h-touch md:h-8" onClick={() => setOpen(true)} data-testid="makeup-unschedule">
          {t("unschedule.button")}
        </Button>
        <DialogContent data-testid="makeup-unschedule-dialog" onInteractOutside={(e) => pending && e.preventDefault()}>
          <DialogHeader>
            <DialogTitle>{t("unschedule.title")}</DialogTitle>
            <DialogDescription>{t("unschedule.description", { name: studentName })}</DialogDescription>
          </DialogHeader>
          {error && (
            <p className="text-sm text-destructive" role="alert" data-testid="makeup-unschedule-error">
              {te(error.code as never)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => setOpen(false)}>
              {t("unschedule.keep")}
            </Button>
            <Button type="button" variant="destructive" className="h-touch md:h-10" disabled={pending} onClick={confirm} data-testid="makeup-unschedule-confirm">
              {pending ? t("saving") : t("unschedule.confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

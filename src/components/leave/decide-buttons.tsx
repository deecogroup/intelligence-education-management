"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { decideLeaveAction } from "@/features/leave/actions";
import { LEAVE_NOTE_MAX, type LeaveDecision } from "@/features/leave/types";
import type { AppError } from "@/lib/errors";

// "Duyệt" and "Từ chối" for one part of a leave request (issue #105 AC1, AC3). Both ask first, with an
// optional note for the teacher (at most 500 characters). A decision is final; a stale page or a
// part decided by someone else shows the server's message, in words.
export function DecideButtons({ partId, version }: { partId: string; version: number }) {
  const t = useTranslations("leave.decide");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [open, setOpen] = useState<LeaveDecision | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);

  function change(next: LeaveDecision | null) {
    if (next === null && inFlight.current) return;
    if (next !== null) {
      setNote("");
      setError(null);
    }
    setOpen(next);
  }

  function run(decision: LeaveDecision) {
    if (inFlight.current) return;
    if (note.trim().length > LEAVE_NOTE_MAX) {
      setError({ code: "validation.too_long" } as AppError);
      return;
    }
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      try {
        const result = await decideLeaveAction({ id: partId, version, decision, note: note.trim() === "" ? null : note.trim() });
        if (!result.ok) {
          setError(result.error);
          return;
        }
        setOpen(null);
        toast.success(decision === "approved" ? t("doneApproved", { count: result.data.needsSubstituteCount }) : t("doneDeclined"));
        router.refresh();
      } catch {
        setError({ code: "internal" });
      } finally {
        inFlight.current = false;
      }
    });
  }

  const decision = open;
  return (
    <>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="button" size="lg" className="w-full sm:w-auto" onClick={() => change("approved")} data-testid="leave-approve">
          {t("approve")}
        </Button>
        <Button type="button" variant="outline" size="lg" className="w-full sm:w-auto" onClick={() => change("declined")} data-testid="leave-decline">
          {t("decline")}
        </Button>
      </div>
      <Dialog open={decision !== null} onOpenChange={(o) => !o && change(null)}>
        <DialogContent data-testid="leave-decide-dialog" data-decision={decision ?? undefined}>
          <DialogHeader>
            <DialogTitle>{decision === "declined" ? t("declineTitle") : t("approveTitle")}</DialogTitle>
            <DialogDescription>{decision === "declined" ? t("declineBody") : t("approveBody")}</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col gap-1">
            <Label htmlFor={`${ids}-note`}>{t("note")}</Label>
            <Textarea id={`${ids}-note`} value={note} maxLength={LEAVE_NOTE_MAX * 2} onChange={(e) => setNote(e.target.value)} data-testid="leave-decide-note" />
            <span className="self-end text-xs text-muted-foreground tabular-nums">{t("noteCount", { count: note.trim().length, max: LEAVE_NOTE_MAX })}</span>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive" data-testid="leave-decide-error">
              {te(error.code as never)}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" size="lg" disabled={pending} onClick={() => change(null)}>
              {t("back")}
            </Button>
            <Button
              type="button"
              variant={decision === "declined" ? "destructive" : "default"}
              size="lg"
              disabled={pending || decision === null}
              onClick={() => decision && run(decision)}
              data-testid="leave-decide-confirm"
            >
              {pending ? t("saving") : decision === "declined" ? t("confirmDecline") : t("confirmApprove")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

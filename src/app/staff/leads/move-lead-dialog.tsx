"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { LEAD_LOST_REASONS, LEAD_NOTE_MAX, type LeadLostReason, type LeadStage } from "@/db/schema";
import type { AppError, Result } from "@/lib/errors";
import { moveLeadAction } from "./actions";

// Move a lead (issue #108 AC3): stage, a reason when lost, a note for the history and a next
// follow-up date. "Enrolled" is not offered: an enrolment moves the lead there by itself.

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none aria-invalid:border-destructive md:h-10 md:text-sm";

export function MoveLeadDialog({
  studentId,
  studentName,
  version,
  stage,
  stages,
  nextFollowUpDate,
  today,
  size = "sm",
}: {
  studentId: string;
  studentName: string;
  version: number;
  stage: LeadStage;
  /** The stages the center uses. */
  stages: LeadStage[];
  nextFollowUpDate: string | null;
  /** Today in the center's time zone (`YYYY-MM-DD`), the earliest follow-up date. */
  today: string;
  size?: "sm" | "default";
}) {
  const t = useTranslations("leads");
  const te = useTranslations("errors");
  const ids = useId();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const choices = stages.filter((s) => s !== "enrolled" && s !== stage);
  const [toStage, setToStage] = useState<LeadStage>(choices[0] ?? "lost");
  const [lostReason, setLostReason] = useState<LeadLostReason | "">("");
  const [note, setNote] = useState("");
  const [followUp, setFollowUp] = useState(nextFollowUpDate ?? "");
  const [clearFollowUp, setClearFollowUp] = useState(false);
  const [error, setError] = useState<AppError | null>(null);

  function openChange(next: boolean) {
    if (!next && inFlight.current) return;
    if (next) {
      setToStage(choices[0] ?? "lost");
      setLostReason("");
      setNote("");
      setFollowUp(nextFollowUpDate ?? "");
      setClearFollowUp(false);
      setError(null);
    }
    setOpen(next);
  }

  function submit() {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      let result: Result<{ eventId: string; version: number }>;
      try {
        result = await moveLeadAction({
          studentId,
          version,
          toStage,
          lostReason: toStage === "lost" ? lostReason : "",
          note,
          // undefined = unchanged; "" = clear.
          ...(clearFollowUp ? { nextFollowUpDate: "" } : followUp !== (nextFollowUpDate ?? "") ? { nextFollowUpDate: followUp } : {}),
        });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        toast.success(t("move.saved"));
        setOpen(false);
        router.refresh();
        return;
      }
      setError(result.error);
    });
  }

  const fieldError = (name: string) => error?.fields?.[name];
  const generalError = error && !error.fields ? error : null;

  return (
    <Dialog open={open} onOpenChange={openChange}>
      <Button
        type="button"
        variant="outline"
        size={size}
        className="h-touch md:h-9"
        onClick={() => openChange(true)}
        aria-label={t("card.moveFor", { name: studentName })}
        data-testid="move-lead"
      >
        {t("card.moveButton")}
      </Button>
      <DialogContent className="sm:max-w-lg" data-testid="move-lead-dialog" onInteractOutside={(e) => pending && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{t("move.title")}</DialogTitle>
          <DialogDescription>{t("move.description", { name: studentName, stage: t(`stages.${stage}`) })}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-stage`}>{t("move.stage")}</Label>
            <select
              id={`${ids}-stage`}
              className={nativeSelect}
              value={toStage}
              onChange={(e) => setToStage(e.target.value as LeadStage)}
              data-testid="move-stage"
            >
              {choices.map((s) => (
                <option key={s} value={s}>
                  {t(`stages.${s}`)}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">
              {t("move.enrolledHint")}{" "}
              <Link href={`/staff/students/${studentId}/enrol`} className="text-primary-text underline-offset-4 hover:underline">
                {t("move.enrol")}
              </Link>
            </p>
          </div>
          {toStage === "lost" ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-reason`}>{t("move.lostReason")}</Label>
              <select
                id={`${ids}-reason`}
                className={nativeSelect}
                value={lostReason}
                onChange={(e) => setLostReason(e.target.value as LeadLostReason | "")}
                aria-invalid={fieldError("lostReason") ? true : undefined}
                aria-describedby={fieldError("lostReason") ? `${ids}-reason-error` : undefined}
                data-testid="move-lost-reason"
              >
                <option value="">{t("move.lostReasonPlaceholder")}</option>
                {LEAD_LOST_REASONS.map((r) => (
                  <option key={r} value={r}>
                    {t(`lostReasons.${r}`)}
                  </option>
                ))}
              </select>
              {fieldError("lostReason") ? (
                <p className="text-sm text-destructive" id={`${ids}-reason-error`} data-testid="move-lost-reason-error">
                  {te(fieldError("lostReason")! as never)}
                </p>
              ) : null}
            </div>
          ) : null}
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-note`}>{t("move.note")}</Label>
            <Textarea
              id={`${ids}-note`}
              rows={3}
              maxLength={LEAD_NOTE_MAX}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              aria-describedby={`${ids}-note-hint`}
              data-testid="move-note"
            />
            <p className="text-xs text-muted-foreground" id={`${ids}-note-hint`}>
              {t("move.noteHint")}
            </p>
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-followup`}>{t("move.nextFollowUp")}</Label>
            <Input
              id={`${ids}-followup`}
              type="date"
              min={today}
              value={clearFollowUp ? "" : followUp}
              disabled={clearFollowUp}
              onChange={(e) => setFollowUp(e.target.value)}
              aria-invalid={fieldError("nextFollowUpDate") ? true : undefined}
              aria-describedby={fieldError("nextFollowUpDate") ? `${ids}-followup-error` : undefined}
              data-testid="move-follow-up"
            />
            {nextFollowUpDate ? (
              <label className="flex items-center gap-2 text-sm">
                <input type="checkbox" className="size-4" checked={clearFollowUp} onChange={(e) => setClearFollowUp(e.target.checked)} />
                {t("move.clearFollowUp")}
              </label>
            ) : null}
            {fieldError("nextFollowUpDate") ? (
              <p className="text-sm text-destructive" id={`${ids}-followup-error`}>
                {te(fieldError("nextFollowUpDate")! as never)}
              </p>
            ) : null}
          </div>
          {generalError ? (
            <p className="text-sm text-destructive" role="alert" data-testid="move-lead-error">
              {generalError.code === "auth.forbidden" ? t("move.forbidden") : te(generalError.code as never)}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => openChange(false)}>
              {t("move.cancel")}
            </Button>
            <Button type="submit" className="h-touch md:h-10" disabled={pending} data-testid="move-lead-submit">
              {pending ? t("move.submitting") : t("move.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { LEAD_NOTE_MAX } from "@/db/schema";
import type { AppError, Result } from "@/lib/errors";
import { assignLeadAction } from "./actions";

// Assign a lead (issue #109 AC3): the owner and branch managers pick a salesperson eligible at
// the lead's branch, "Auto (round-robin)" (only in round-robin mode) or "Unassign", with an
// optional note for the history. Sales get a "Take" button on unassigned leads only (AC6).

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none aria-invalid:border-destructive md:h-10 md:text-sm";

export type AssignLeadProps = {
  studentId: string;
  studentName: string;
  version: number;
  assignedUser: { id: string; fullName: string } | null;
  assigneeInactive: boolean;
  size?: "sm" | "default";
};

/** What the viewer may do with a lead's salesperson; null = nothing. */
export type LeadAssignView = {
  kind: "manage" | "take";
  /** `leads.assignment_mode`. */
  mode: "round_robin" | "manual";
  /** Users eligible at the lead's branch (managers' picker). */
  people: { id: string; fullName: string }[];
  /** The viewer (the sales "take" button assigns the lead to them). */
  userId: string;
};

export function AssignLeadControl({ view, ...lead }: AssignLeadProps & { view: LeadAssignView }) {
  if (view.kind === "take") {
    return lead.assignedUser === null ? <TakeLeadButton {...lead} userId={view.userId} /> : null;
  }
  return <AssignLeadDialog {...lead} mode={view.mode} people={view.people} />;
}

export function TakeLeadButton({ studentId, studentName, version, userId, size = "sm" }: AssignLeadProps & { userId: string }) {
  const t = useTranslations("leads");
  const te = useTranslations("errors");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  function take() {
    if (inFlight.current) return;
    inFlight.current = true;
    startTransition(async () => {
      let result: Result<{ version: number }>;
      try {
        result = await assignLeadAction({ studentId, version, userId });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) toast.success(t("assign.taken"));
      else toast.error(result.error.code === "auth.forbidden" ? t("assign.forbidden") : te(result.error.code as never));
      router.refresh();
    });
  }
  return (
    <Button type="button" variant="outline" size={size} className="h-touch md:h-9" disabled={pending} onClick={take} aria-label={t("card.takeFor", { name: studentName })} data-testid="take-lead">
      {t("card.takeButton")}
    </Button>
  );
}

export function AssignLeadDialog({
  studentId,
  studentName,
  version,
  assignedUser,
  assigneeInactive,
  mode,
  people,
  size = "sm",
}: AssignLeadProps & { mode: "round_robin" | "manual"; people: { id: string; fullName: string }[] }) {
  const t = useTranslations("leads");
  const te = useTranslations("errors");
  const ids = useId();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  // The current salesperson is not offered again (the database refuses "no change").
  const choices = [
    ...(mode === "round_robin" ? [{ value: "auto", label: t("assign.auto") }] : []),
    ...people.filter((p) => p.id !== assignedUser?.id).map((p) => ({ value: p.id, label: p.fullName })),
    ...(assignedUser ? [{ value: "none", label: t("assign.unassign") }] : []),
  ];
  const [choice, setChoice] = useState(choices[0]?.value ?? "");
  const [note, setNote] = useState("");
  const [error, setError] = useState<AppError | null>(null);
  const current = assignedUser ? (assigneeInactive ? t("assign.left", { name: assignedUser.fullName }) : assignedUser.fullName) : t("assign.none");

  function openChange(next: boolean) {
    if (!next && inFlight.current) return;
    if (next) {
      setChoice(choices[0]?.value ?? "");
      setNote("");
      setError(null);
    }
    setOpen(next);
  }

  function submit() {
    if (inFlight.current || !choice) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      let result: Result<{ version: number; unchanged?: boolean }>;
      try {
        result = await assignLeadAction({ studentId, version, userId: choice === "none" ? null : choice, note: choice === "auto" ? "" : note });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        if (result.data.unchanged) toast.info(t("assign.unchanged"));
        else toast.success(t("assign.saved"));
        setOpen(false);
        router.refresh();
        return;
      }
      setError(result.error);
    });
  }

  const generalError = error ? (error.fields ? { code: "validation.invalid" as const } : error) : null;
  const fieldCode = error?.fields?.userId;

  return (
    <Dialog open={open} onOpenChange={openChange}>
      <Button type="button" variant="outline" size={size} className="h-touch md:h-9" onClick={() => openChange(true)} aria-label={t("card.assignFor", { name: studentName })} data-testid="assign-lead">
        {t("card.assignButton")}
      </Button>
      <DialogContent className="sm:max-w-lg" data-testid="assign-lead-dialog" onInteractOutside={(e) => pending && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{t("assign.title")}</DialogTitle>
          <DialogDescription>{t("assign.description", { name: studentName, current })}</DialogDescription>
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
            <Label htmlFor={`${ids}-user`}>{t("assign.current")}</Label>
            <select id={`${ids}-user`} className={nativeSelect} value={choice} onChange={(e) => setChoice(e.target.value)} aria-invalid={fieldCode ? true : undefined} aria-describedby={mode === "round_robin" ? `${ids}-user-hint` : undefined} data-testid="assign-user">
              {choices.map((c) => (
                <option key={c.value} value={c.value}>
                  {c.label}
                </option>
              ))}
            </select>
            {mode === "round_robin" ? (
              <p className="text-xs text-muted-foreground" id={`${ids}-user-hint`}>
                {t("assign.autoHint")}
              </p>
            ) : null}
          </div>
          {choice === "auto" ? null : (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor={`${ids}-note`}>{t("assign.note")}</Label>
            <Textarea id={`${ids}-note`} rows={3} maxLength={LEAD_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} aria-describedby={`${ids}-note-hint`} data-testid="assign-note" />
            <p className="text-xs text-muted-foreground" id={`${ids}-note-hint`}>
              {t("assign.noteHint")}
            </p>
          </div>
          )}
          {generalError || fieldCode ? (
            <p className="text-sm text-destructive" role="alert" data-testid="assign-lead-error">
              {fieldCode ? te(fieldCode as never) : generalError!.code === "auth.forbidden" ? t("assign.forbidden") : te(generalError!.code as never)}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => openChange(false)}>
              {t("assign.cancel")}
            </Button>
            <Button type="submit" className="h-touch md:h-10" disabled={pending || !choice} data-testid="assign-lead-submit">
              {pending ? t("assign.submitting") : t("assign.submit")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

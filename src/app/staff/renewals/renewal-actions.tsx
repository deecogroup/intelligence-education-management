"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { RENEWAL_LOST_REASONS, type RenewalLostReason } from "@/db/schema";
import { formatDate, fromLocalInput, toLocalInput } from "@/lib/format/date";
import type { AppError, Result } from "@/lib/errors";
import { RENEWAL_NOTE_MAX, type RenewalRow } from "@/features/renewals/types";
import { linkRenewalAction, markRenewalLostAction, previewRenewalReminderAction, recordRenewalContactAction, reopenRenewalAction, updateRenewalAction } from "./actions";

const nativeSelect =
  "flex h-touch w-full rounded-md border border-input bg-background px-3 py-2 text-base focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none aria-invalid:border-destructive md:h-10 md:text-sm";
const NONE = "";

export type RenewalChoices = {
  /** What the caller may do: write = contact, lost, link, next course; manage = reopen, salesperson. */
  canWrite: boolean;
  canManage: boolean;
  /** Show "preview the reminder": the reminder waits for staff approval (#128 AC3). */
  canPreview: boolean;
  /** The center's time zone: the contact time is shown and entered in it. */
  timeZone: string;
  /** Courses offered at the renewal's branch (for the next course). */
  courses: { id: string; name: string }[];
  /** Who may hold the renewal at its branch. */
  salespeople: { id: string; name: string }[];
};

type Kind = "contact" | "lost" | "link" | "reopen" | "edit" | "preview";

/**
 * Row actions of one renewal (issue #127): record a contact, mark lost with a reason, link a later
 * enrolment, reopen (owner and branch managers), edit the next course and credited salesperson,
 * and the link to the normal enrolment form. Every write names the renewal and the `version` the
 * screen showed; a change made by someone else answers `conflict.stale`. None of these saves an
 * enrolment (deadlock rule): "enrol" is a plain link to the enrolment form.
 */
export function RenewalActions({ row, choices }: { row: RenewalRow; choices: RenewalChoices }) {
  const t = useTranslations("renewals.actions");
  const [open, setOpen] = useState<Kind | null>(null);
  const name = row.studentName ?? row.studentCode ?? "";
  const isOpen = row.status === "due" || row.status === "reminded";
  const reopenable = (row.status === "renewed" || row.status === "lost") && choices.canManage;
  const btn = "h-touch md:h-9";
  if (!choices.canWrite && !reopenable) return null;

  return (
    <div className="flex flex-wrap gap-2" data-testid="renewal-actions">
      {isOpen && choices.canWrite ? (
        <>
          <Button type="button" variant="outline" size="sm" className={btn} onClick={() => setOpen("contact")} aria-label={t("contactLabel", { name })} data-testid="renewal-contact">
            {t("contact")}
          </Button>
          <Button type="button" variant="outline" size="sm" className={btn} onClick={() => setOpen("lost")} aria-label={t("lostLabel", { name })} data-testid="renewal-lost">
            {t("lost")}
          </Button>
          {row.linkOptions.length > 0 ? (
            <Button type="button" variant="outline" size="sm" className={btn} onClick={() => setOpen("link")} aria-label={t("linkLabel", { name })} data-testid="renewal-link">
              {t("link")}
            </Button>
          ) : null}
          <Button type="button" variant="outline" size="sm" className={btn} onClick={() => setOpen("edit")} aria-label={t("editLabel", { name })} data-testid="renewal-edit">
            {t("edit")}
          </Button>
          {choices.canPreview ? (
            <Button type="button" variant="outline" size="sm" className={btn} onClick={() => setOpen("preview")} aria-label={t("previewLabel", { name })} data-testid="renewal-preview">
              {t("preview")}
            </Button>
          ) : null}
          <Button asChild variant="outline" size="sm" className={btn}>
            <Link href={`/staff/students/${row.studentId}/enrol`} aria-label={t("enrolLabel", { name })} data-testid="renewal-enrol">
              {t("enrol")}
            </Link>
          </Button>
        </>
      ) : null}
      {reopenable ? (
        <Button type="button" variant="outline" size="sm" className={btn} onClick={() => setOpen("reopen")} aria-label={t("reopenLabel", { name })} data-testid="renewal-reopen">
          {t("reopen")}
        </Button>
      ) : null}
      {open === "preview" ? <ReminderPreviewDialog row={row} name={name} onClose={() => setOpen(null)} /> : null}
      {open && open !== "preview" ? <ActionDialog kind={open} row={row} choices={choices} name={name} onClose={() => setOpen(null)} /> : null}
    </div>
  );
}

/**
 * The reminder text as the family would get it (issue #128 AC3), loaded when the dialog opens.
 * The price is computed by the server at this moment; nothing is saved or sent.
 */
function ReminderPreviewDialog({ row, name, onClose }: { row: RenewalRow; name: string; onClose: () => void }) {
  const t = useTranslations("renewals.preview");
  const te = useTranslations("errors");
  const [state, setState] = useState<{ text: string } | { error: AppError } | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    previewRenewalReminderAction({ renewalId: row.id }).then(
      (r) => setState(r.ok ? { text: r.data.text } : { error: r.error }),
      () => setState({ error: { code: "internal" } }),
    );
  }, [row.id]);
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-lg" data-testid="renewal-preview-dialog">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("description", { name })}</DialogDescription>
        </DialogHeader>
        {state === null ? (
          <p className="text-sm text-muted-foreground" role="status">
            {t("loading")}
          </p>
        ) : "text" in state ? (
          <>
            <pre className="max-h-[50vh] overflow-auto rounded-md border bg-muted p-3 font-sans text-sm break-words whitespace-pre-wrap" data-testid="renewal-preview-text">
              {state.text}
            </pre>
            <p className="text-xs text-muted-foreground">{t("note")}</p>
          </>
        ) : (
          <p className="text-sm text-destructive" role="alert" data-testid="renewal-preview-error">
            {te(state.error.code as never)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" className="h-touch md:h-10" onClick={onClose}>
            {t("close")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ActionDialog({ kind, row, choices, name, onClose }: { kind: Kind; row: RenewalRow; choices: RenewalChoices; name: string; onClose: () => void }) {
  const t = useTranslations("renewals");
  const te = useTranslations("errors");
  const ids = useId();
  const inFlight = useRef(false);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);
  const [note, setNote] = useState("");
  const [markTaskDone, setMarkTaskDone] = useState(false);
  const [contactedAt, setContactedAt] = useState(() => toLocalInput(new Date(), choices.timeZone));
  const [reason, setReason] = useState<RenewalLostReason | "">("");
  const [enrolmentId, setEnrolmentId] = useState(row.linkOptions[0]?.enrolmentId ?? "");
  const [nextCourseId, setNextCourseId] = useState(row.nextCourseId ?? NONE);
  const [salespersonId, setSalespersonId] = useState(row.salespersonUserId ?? NONE);

  const { courses, salespeople } = choices;

  function submit(call: () => Promise<Result<{ version: number }>>, done: string) {
    if (inFlight.current) return;
    inFlight.current = true;
    setError(null);
    startTransition(async () => {
      let result: Result<{ version: number }>;
      try {
        result = await call();
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        toast.success(done);
        onClose();
        return;
      }
      setError(result.error);
    });
  }

  const base = { renewalId: row.id, version: row.version };
  function onSubmit() {
    switch (kind) {
      case "contact":
      {
        const at = fromLocalInput(contactedAt, choices.timeZone);
        if (!at) {
          setError({ code: "validation.invalid", fields: { contactedAt: "validation.invalid" } });
          return;
        }
        return submit(() => recordRenewalContactAction({ ...base, contactedAt: at.toISOString(), note, markTaskDone }), t("contact.saved"));
      }
      case "lost":
        return submit(() => markRenewalLostAction({ ...base, reason, note }), t("lost.saved"));
      case "link":
        return submit(() => linkRenewalAction({ ...base, enrolmentId }), t("link.saved"));
      case "reopen":
        return submit(() => reopenRenewalAction(base), t("reopen.saved"));
      case "edit": {
        const patch: { nextCourseId?: string | null; salespersonUserId?: string | null } = {};
        if (nextCourseId !== (row.nextCourseId ?? NONE)) patch.nextCourseId = nextCourseId === NONE ? null : nextCourseId;
        if (choices.canManage && salespersonId !== (row.salespersonUserId ?? NONE)) patch.salespersonUserId = salespersonId === NONE ? null : salespersonId;
        if (Object.keys(patch).length === 0) return onClose();
        return submit(() => updateRenewalAction({ ...base, ...patch }), t("edit.saved"));
      }
    }
  }

  const fieldError = (field: string) => (error?.fields?.[field] ? te(error.fields[field] as never) : null);
  const generalError = error && !error.fields ? te(error.code as never) : error?.fields && !Object.keys(error.fields).some((f) => ["note", "reason", "enrolmentId", "nextCourseId", "salespersonUserId", "contactedAt"].includes(f)) ? te(error.code as never) : null;
  const noteRequired = kind === "lost" && reason === "other";
  const title = t(`${kind}.title`);
  const submitKey = pending ? `${kind}.submitting` : `${kind}.submit`;

  return (
    <Dialog open onOpenChange={(next) => !next && !inFlight.current && onClose()}>
      <DialogContent className="sm:max-w-lg" data-testid={`renewal-${kind}-dialog`} onInteractOutside={(e) => pending && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t(`${kind}.description`, { name })}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          noValidate
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit();
          }}
        >
          {kind === "contact" ? (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-at`}>{t("contact.contactedAt")}</Label>
                <input id={`${ids}-at`} type="datetime-local" className={nativeSelect} value={contactedAt} onChange={(e) => setContactedAt(e.target.value)} aria-describedby={`${ids}-at-hint`} aria-invalid={fieldError("contactedAt") ? true : undefined} data-testid="renewal-contact-at" />
                <p className="text-xs text-muted-foreground" id={`${ids}-at-hint`}>
                  {t("contact.contactedAtHint")}
                </p>
                {fieldError("contactedAt") ? <p className="text-sm text-destructive" role="alert">{fieldError("contactedAt")}</p> : null}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-note`}>{t("contact.note")}</Label>
                <Textarea id={`${ids}-note`} rows={3} maxLength={RENEWAL_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} aria-describedby={`${ids}-note-hint`} aria-invalid={fieldError("note") ? true : undefined} data-testid="renewal-contact-note" />
                <p className="text-xs text-muted-foreground" id={`${ids}-note-hint`}>
                  {t("contact.noteHint")}
                </p>
              </div>
              {row.task?.status === "open" ? (
                <div className="flex flex-col gap-1">
                  <label className="flex items-center gap-2 text-sm" htmlFor={`${ids}-done`}>
                    <input id={`${ids}-done`} type="checkbox" className="size-4" checked={markTaskDone} onChange={(e) => setMarkTaskDone(e.target.checked)} data-testid="renewal-contact-task-done" />
                    {t("contact.markTaskDone")}
                  </label>
                  <p className="text-xs text-muted-foreground">{t("contact.markTaskDoneHint")}</p>
                </div>
              ) : null}
            </>
          ) : null}

          {kind === "lost" ? (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-reason`}>{t("lost.reason")}</Label>
                <select id={`${ids}-reason`} required className={nativeSelect} value={reason} onChange={(e) => setReason(e.target.value as RenewalLostReason | "")} aria-invalid={fieldError("reason") ? true : undefined} data-testid="renewal-lost-reason">
                  <option value="">{t("lost.reasonPlaceholder")}</option>
                  {RENEWAL_LOST_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {t(`lostReasons.${r}`)}
                    </option>
                  ))}
                </select>
                {fieldError("reason") ? (
                  <p className="text-sm text-destructive" role="alert">
                    {fieldError("reason")}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-note`}>{noteRequired ? t("lost.noteRequired") : t("lost.note")}</Label>
                <Textarea id={`${ids}-note`} rows={3} maxLength={RENEWAL_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} aria-describedby={`${ids}-note-hint`} aria-invalid={fieldError("note") ? true : undefined} required={noteRequired} data-testid="renewal-lost-note" />
                <p className="text-xs text-muted-foreground" id={`${ids}-note-hint`}>
                  {t("lost.noteHint")}
                </p>
              </div>
            </>
          ) : null}

          {kind === "link" ? (
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-enrolment`}>{t("link.enrolment")}</Label>
              <select id={`${ids}-enrolment`} required className={nativeSelect} value={enrolmentId} onChange={(e) => setEnrolmentId(e.target.value)} aria-invalid={fieldError("enrolmentId") ? true : undefined} data-testid="renewal-link-enrolment">
                {row.linkOptions.map((o) => (
                  <option key={o.enrolmentId} value={o.enrolmentId}>
                    {t("link.option", { course: o.courseName, date: formatDate(o.startOn) })}
                  </option>
                ))}
              </select>
            </div>
          ) : null}

          {kind === "edit" ? (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={`${ids}-next`}>{t("edit.nextCourse")}</Label>
                <select id={`${ids}-next`} className={nativeSelect} value={nextCourseId} onChange={(e) => setNextCourseId(e.target.value)} aria-invalid={fieldError("nextCourseId") ? true : undefined} data-testid="renewal-edit-next-course">
                  <option value={NONE}>{t("edit.nextCourseAny")}</option>
                  {row.nextCourseId && !courses.some((c) => c.id === row.nextCourseId) ? <option value={row.nextCourseId}>{row.nextCourseName}</option> : null}
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </div>
              {choices.canManage ? (
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor={`${ids}-sales`}>{t("edit.salesperson")}</Label>
                  <select id={`${ids}-sales`} className={nativeSelect} value={salespersonId} onChange={(e) => setSalespersonId(e.target.value)} aria-describedby={`${ids}-sales-hint`} aria-invalid={fieldError("salespersonUserId") ? true : undefined} data-testid="renewal-edit-salesperson">
                    <option value={NONE}>{t("edit.salespersonNone")}</option>
                    {row.salespersonUserId && !salespeople.some((s) => s.id === row.salespersonUserId) ? <option value={row.salespersonUserId}>{row.salespersonName}</option> : null}
                    {salespeople.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-muted-foreground" id={`${ids}-sales-hint`}>
                    {t("edit.salespersonHint")}
                  </p>
                </div>
              ) : null}
            </>
          ) : null}

          {fieldError("note") && kind !== "reopen" ? (
            <p className="text-sm text-destructive" role="alert" data-testid="renewal-field-error">
              {fieldError("note")}
            </p>
          ) : null}
          {(["nextCourseId", "salespersonUserId", "enrolmentId", "contactedAt"] as const).map((f) =>
            fieldError(f) ? (
              <p key={f} className="text-sm text-destructive" role="alert" data-testid="renewal-field-error">
                {fieldError(f)}
              </p>
            ) : null,
          )}
          {generalError ? (
            <p className="text-sm text-destructive" role="alert" data-testid="renewal-error">
              {generalError}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={onClose}>
              {t(`${kind}.cancel`)}
            </Button>
            <Button type="submit" className="h-touch md:h-10" disabled={pending || (kind === "link" && !enrolmentId)} data-testid="renewal-submit">
              {t(submitKey as never)}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

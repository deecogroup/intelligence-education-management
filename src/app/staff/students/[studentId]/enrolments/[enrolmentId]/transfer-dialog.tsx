"use client";

import { CheckCircle2Icon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toDisplayAmount, toDisplayDate, parseDisplayDate } from "@/features/payment-schedules/form";
import { balanceState } from "@/features/payments/form";
import {
  differsFromTransferProposal,
  newIdempotencyKey,
  parseTransferDraft,
  placementJoinDate,
  TRANSFER_REASON_MAX,
  type TransferDraft,
  type TransferField,
  type TransferFieldErrors,
} from "@/features/transfers/form";
import type { PlacementClass, TransferBranchOption, TransferDone } from "@/features/transfers/service";
import type { AppError, Result } from "@/lib/errors";
import { formatVnd, parseVnd } from "@/lib/format/money";
import { transferBalances } from "@/modules/records/transfer-balances";
import type { TransferSuggestion } from "@/modules/records/transfers";
import { RosterClashNotice, clashingStudents } from "../../../../classes/[classId]/roster-clash-notice";
import { addStudentsToClassAction } from "../../../../classes/[classId]/actions";
import { placementClassesAction, refreshStudentPagesAction, transferEnrolmentAction, transferProposalAction } from "../../../actions";
import { messageValues } from "../../../payment-fields";

// Transfer an enrolment to another course (`kind` course) or another branch (`branch`), issue #122
// AC1 to AC4. The form is prefilled from the proposal (unused sessions x price per session as of
// the transfer date); every figure can be changed. It shows what the new enrolment costs and what
// the old one is left with, and asks for a tick when the old one is not left at zero (defaults row
// 123). One idempotency key per opening: a double click replays the first transfer. After it, a
// student who was in a class is offered the classes of the new course (AC4). Desktop-first, one
// column at 375 px. The server checks it all again.

type Props = {
  kind: "course" | "branch";
  enrolmentId: string;
  studentId: string;
  courseName: string;
  oldBranchId: string;
  today: string;
  canSetPrice: boolean;
  oldHasSessions: boolean;
  paidVnd: number;
  dueVnd: number | null;
  proposal: TransferSuggestion | null;
  /** The enrolment's branch first, then the others the user may transfer to. */
  branches: TransferBranchOption[];
  currentCourseId: string;
};

export function TransferDialog(p: Props) {
  const t = useTranslations("transfers");
  const tf = useTranslations("transfers.form");
  const te = useTranslations("errors");
  const ids = useId();
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [key, setKey] = useState("");
  const [proposal, setProposal] = useState<TransferSuggestion | null>(p.proposal);
  const targets = useMemo(() => (p.kind === "course" ? p.branches.slice(0, 1) : p.branches.slice(1)), [p.kind, p.branches]);

  const draftFrom = (pr: TransferSuggestion | null): TransferDraft => {
    const branchId = targets[0]?.id ?? "";
    // A branch transfer keeps the course when the new branch offers it.
    const course = p.kind === "branch" ? targets[0]?.courses.find((c) => c.id === p.currentCourseId) : undefined;
    return {
      courseId: course?.id ?? "",
      toBranchId: branchId,
      transferOn: toDisplayDate(p.today),
      startDate: toDisplayDate(p.today),
      sessionsPurchased: course?.billingUnit === "sessions" ? String(course.length) : "",
      price: "",
      released: pr ? toDisplayAmount(pr.releasedVnd) : "",
      carried: pr ? toDisplayAmount(pr.carriedVnd) : "",
      sessionsCarried: pr?.sessionsCarried != null ? String(pr.sessionsCarried) : "",
      reason: "",
      confirmBalance: false,
    };
  };
  const [draft, setDraft] = useState<TransferDraft>(() => draftFrom(p.proposal));
  const [startTouched, setStartTouched] = useState(false);
  const [fields, setFields] = useState<TransferFieldErrors>({});
  const [formError, setFormError] = useState<AppError | null>(null);
  const [done, setDone] = useState<TransferDone | null>(null);
  const [recalculating, startRecalc] = useTransition();
  // The date the proposal and the cap were calculated for; a different date makes them stale.
  const [proposalOn, setProposalOn] = useState(p.today);

  const branch: TransferBranchOption | undefined = targets.find((b) => b.id === draft.toBranchId);
  const selected = branch?.courses.find((c) => c.id === draft.courseId);

  function openChange(next: boolean) {
    if (!next && inFlight.current) return;
    if (next) {
      setKey(newIdempotencyKey());
      setProposal(p.proposal);
      setProposalOn(p.today);
      setDraft(draftFrom(p.proposal));
      setStartTouched(false);
      setFields({});
      setFormError(null);
      setDone(null);
    } else if (done) {
      // The page shows the old enrolment as "Đã chuyển" once the dialog is closed (the card, and with it this dialog, goes away).
      startTransition(async () => {
        await refreshStudentPagesAction();
      });
    }
    setOpen(next);
  }

  function update(patch: Partial<TransferDraft>) {
    setDraft((d) => {
      const merged = { ...d, ...patch };
      // The new enrolment starts on the transfer date unless staff chose another start.
      if (patch.transferOn !== undefined && !startTouched) merged.startDate = patch.transferOn;
      return merged;
    });
    if (patch.startDate !== undefined) setStartTouched(true);
    setFields((f) => {
      const next = { ...f };
      for (const k of Object.keys(patch) as TransferField[]) delete next[k];
      if (patch.transferOn !== undefined) delete next.startDate;
      delete next.confirm;
      return next;
    });
    setFormError(null);
  }

  function chooseBranch(id: string) {
    const b = targets.find((x) => x.id === id);
    const same = p.kind === "branch" ? b?.courses.find((c) => c.id === p.currentCourseId) : undefined;
    update({ toBranchId: id, courseId: same?.id ?? "", sessionsPurchased: same?.billingUnit === "sessions" ? String(same.length) : "", price: "" });
  }
  function chooseCourse(id: string) {
    const c = branch?.courses.find((x) => x.id === id);
    update({ courseId: id, sessionsPurchased: c?.billingUnit === "sessions" ? String(c.length) : "", price: "" });
  }

  function applyProposal(pr: TransferSuggestion) {
    update({
      released: toDisplayAmount(pr.releasedVnd),
      carried: toDisplayAmount(pr.carriedVnd),
      sessionsCarried: pr.sessionsCarried != null ? String(pr.sessionsCarried) : draft.sessionsCarried,
    });
  }

  function recalculate(silent = false) {
    const transferOn = parseDisplayDate(draft.transferOn);
    if (transferOn === null) {
      if (!silent) setFields((f) => ({ ...f, transferOn: { code: "transfers.invalid_date" } }));
      return;
    }
    if (transferOn > p.today) {
      if (!silent) setFields((f) => ({ ...f, transferOn: { code: "transfers.date_in_future" } }));
      return;
    }
    startRecalc(async () => {
      let result: Result<{ proposal: TransferSuggestion | null }>;
      try {
        result = await transferProposalAction({ enrolmentId: p.enrolmentId, transferOn });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setFormError(result.error);
        return;
      }
      setProposal(result.data.proposal);
      setProposalOn(transferOn);
      if (result.data.proposal) applyProposal(result.data.proposal);
    });
  }

  // Changing the transfer date recalculates the proposal and the cap by itself (after a short pause
  // while typing); until then the figures are stale and the form cannot be confirmed.
  const wantedOn = parseDisplayDate(draft.transferOn);
  const stale = p.proposal !== null && wantedOn !== null && wantedOn <= p.today && wantedOn !== proposalOn;
  useEffect(() => {
    if (!open || !stale) return;
    const timer = setTimeout(() => recalculate(true), 400);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, stale, draft.transferOn]);

  const rules = {
    today: p.today,
    oldHasSessions: p.oldHasSessions,
    newHasSessions: selected?.billingUnit === "sessions",
    canSetPrice: p.canSetPrice,
    feeVnd: selected?.feeVnd ?? null,
    carryLimitVnd: proposal?.carryLimitVnd ?? null,
    dueVnd: p.dueVnd,
    paidVnd: p.paidVnd,
  };

  function save() {
    if (inFlight.current || stale || recalculating) return;
    const parsed = parseTransferDraft(draft, rules);
    if (!parsed.ok) {
      setFields(parsed.fields);
      return;
    }
    inFlight.current = true;
    setFields({});
    setFormError(null);
    startTransition(async () => {
      let result: Result<TransferDone>;
      try {
        result = await transferEnrolmentAction({
          enrolmentId: p.enrolmentId,
          courseId: parsed.courseId,
          toBranchId: parsed.toBranchId,
          transferOn: parsed.transferOn,
          startDate: parsed.startDate,
          sessionsPurchased: parsed.sessionsPurchased,
          agreedPriceVnd: parsed.agreedPriceVnd,
          amountCarriedVnd: parsed.amountCarriedVnd,
          priceReleasedVnd: parsed.priceReleasedVnd,
          sessionsCarried: parsed.sessionsCarried,
          reason: parsed.reason,
          confirmedBalance: parsed.needsConfirmation && draft.confirmBalance,
          idempotencyKey: key,
        });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      } finally {
        inFlight.current = false;
      }
      if (result.ok) {
        setDone(result.data);
        return;
      }
      const error = result.error;
      if (error.fields && Object.keys(error.fields).length > 0) {
        const next: TransferFieldErrors = {};
        for (const [k, code] of Object.entries(error.fields)) {
          if (["courseId", "toBranchId", "transferOn", "startDate", "sessionsPurchased", "price", "released", "carried", "sessionsCarried", "reason"].includes(k)) next[k as TransferField] = { code };
        }
        if (Object.keys(next).length > 0) {
          setFields(next);
          return;
        }
      }
      setFormError(error);
    });
  }

  const fieldId = (f: TransferField) => `${ids}-${f}`;
  const invalid = (f: TransferField) => (fields[f] ? { "aria-invalid": true as const, "aria-describedby": `${fieldId(f)}-error` } : {});
  const fieldError = (f: TransferField) =>
    fields[f] ? (
      <p className="text-sm text-destructive" id={`${fieldId(f)}-error`}>
        {te(fields[f]!.code as never, messageValues(fields[f]!.meta) as never)}
      </p>
    ) : null;

  // The preview: what the new enrolment costs and what the old one is left with.
  const carriedVnd = draft.carried.trim() === "" ? null : parseVnd(draft.carried);
  const releasedVnd = draft.released.trim() === "" ? null : parseVnd(draft.released);
  const priceText = draft.price.trim();
  const priceVnd = priceText === "" ? (selected?.feeVnd ?? null) : parseVnd(priceText);
  const preview = transferBalances({ dueVnd: p.dueVnd, paidVnd: p.paidVnd, releasedVnd: releasedVnd ?? 0, carriedVnd: carriedVnd ?? 0, newPriceVnd: selected ? priceVnd : null });
  const oldState = balanceState(preview.fromBalanceVnd);
  const newState = balanceState(preview.toBalanceVnd);
  const changed = proposal !== null && carriedVnd !== null && releasedVnd !== null && differsFromTransferProposal({ amountCarriedVnd: carriedVnd, priceReleasedVnd: releasedVnd }, proposal);
  const title = p.kind === "branch" ? t("branchTransfer") : t("courseTransfer");
  const money = (v: number | null) => formatVnd(v === null ? null : Math.abs(v));

  return (
    <Dialog open={open} onOpenChange={openChange}>
      <Button type="button" variant={p.kind === "course" ? "default" : "outline"} className="h-touch md:h-10" onClick={() => openChange(true)} data-testid={`transfer-${p.kind}`}>
        {title}
      </Button>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="transfer-dialog" onInteractOutside={(e) => pending && e.preventDefault()}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{p.courseName}</DialogDescription>
        </DialogHeader>

        {done ? (
          <TransferDoneView done={done} studentId={p.studentId} onClose={() => openChange(false)} />
        ) : (
          <form
            className="flex min-w-0 flex-col gap-4"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              save();
            }}
          >
            {p.kind === "branch" ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={fieldId("toBranchId")}>{tf("toBranch")}</Label>
                <Select value={draft.toBranchId} onValueChange={chooseBranch}>
                  <SelectTrigger id={fieldId("toBranchId")} data-testid="transfer-select-branch" {...invalid("toBranchId")}>
                    <SelectValue placeholder={tf("branchPlaceholder")} />
                  </SelectTrigger>
                  <SelectContent>
                    {targets.map((b) => (
                      <SelectItem key={b.id} value={b.id}>
                        {b.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {fieldError("toBranchId")}
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("courseId")}>{tf("toCourse")}</Label>
              <Select value={draft.courseId} onValueChange={chooseCourse}>
                <SelectTrigger id={fieldId("courseId")} data-testid="transfer-select-course" {...invalid("courseId")}>
                  <SelectValue placeholder={tf("coursePlaceholder")} />
                </SelectTrigger>
                <SelectContent>
                  {(branch?.courses ?? []).map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name}
                      {c.level ? ` · ${c.level}` : ""}
                      {c.feeVnd !== null ? ` · ${formatVnd(c.feeVnd)}` : ""}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {(branch?.courses.length ?? 0) === 0 ? <p className="text-xs text-muted-foreground">{tf("noCourses")}</p> : null}
              {fieldError("courseId")}
            </div>

            <div className="min-w-0 rounded-md border bg-muted/40 p-3 text-sm break-words" data-testid="transfer-proposal">
              <p className="font-medium">{tf("proposalTitle")}</p>
              {proposal && proposal.basis === "sessions" ? (
                <p className="tabular-nums">
                  {tf("proposalSessions", { left: proposal.sessionsCarried ?? 0, total: proposal.sessionsPurchased ?? 0, released: formatVnd(proposal.releasedVnd), carried: formatVnd(proposal.carriedVnd) })}
                </p>
              ) : proposal && proposal.basis === "months" ? (
                <p className="tabular-nums">
                  {tf("proposalMonths", { left: proposal.daysLeft ?? 0, total: proposal.daysTotal ?? 0, released: formatVnd(proposal.releasedVnd), carried: formatVnd(proposal.carriedVnd) })}
                </p>
              ) : (
                <p>{p.proposal === null && proposal === null ? tf("proposalHidden") : tf("proposalNone")}</p>
              )}
              <div className="mt-2 flex flex-col gap-2 sm:flex-row">
                {proposal && proposal.basis !== "manual" ? (
                  <Button type="button" variant="outline" size="sm" className="h-touch md:h-9" onClick={() => applyProposal(proposal)} data-testid="transfer-use-proposal">
                    {tf("useProposal")}
                  </Button>
                ) : null}
                {p.proposal !== null ? (
                  <Button type="button" variant="outline" size="sm" className="h-touch md:h-9" disabled={recalculating} onClick={() => recalculate()} data-testid="transfer-recalculate">
                    {recalculating ? tf("recalculating") : tf("recalculate")}
                  </Button>
                ) : null}
              </div>
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("transferOn")}>{tf("transferOn")}</Label>
              <Input id={fieldId("transferOn")} inputMode="numeric" autoComplete="off" placeholder={tf("datePlaceholder")} value={draft.transferOn} onChange={(e) => update({ transferOn: e.target.value })} {...invalid("transferOn")} />
              <p className="text-xs text-muted-foreground">{tf("transferOnHint")}</p>
              {stale || (recalculating && wantedOn !== proposalOn) ? (
                <p className="text-xs text-warning" role="status" data-testid="transfer-stale">
                  {tf("stale")}
                </p>
              ) : null}
              {fieldError("transferOn")}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("startDate")}>{tf("startDate")}</Label>
              <Input id={fieldId("startDate")} inputMode="numeric" autoComplete="off" placeholder={tf("datePlaceholder")} value={draft.startDate} onChange={(e) => update({ startDate: e.target.value })} {...invalid("startDate")} />
              {fieldError("startDate")}
            </div>

            {p.oldHasSessions ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={fieldId("sessionsCarried")}>{tf("sessionsCarried")}</Label>
                <Input id={fieldId("sessionsCarried")} inputMode="numeric" autoComplete="off" value={draft.sessionsCarried} onChange={(e) => update({ sessionsCarried: e.target.value })} {...invalid("sessionsCarried")} />
                {fieldError("sessionsCarried")}
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("released")}>{tf("released")}</Label>
              <Input id={fieldId("released")} inputMode="numeric" autoComplete="off" value={draft.released} onChange={(e) => update({ released: e.target.value })} {...invalid("released")} />
              <p className="text-xs text-muted-foreground">{tf("releasedHint")}</p>
              {fieldError("released")}
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("carried")}>{tf("carried")}</Label>
              <Input id={fieldId("carried")} inputMode="numeric" autoComplete="off" placeholder={tf("amountHint")} value={draft.carried} onChange={(e) => update({ carried: e.target.value })} {...invalid("carried")} />
              {rules.carryLimitVnd !== null ? <p className="text-xs text-muted-foreground tabular-nums">{tf("carriedHint", { limit: formatVnd(Math.max(rules.carryLimitVnd, 0)) })}</p> : null}
              {fieldError("carried")}
            </div>

            {selected?.billingUnit === "sessions" ? (
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={fieldId("sessionsPurchased")}>{tf("sessionsPurchased")}</Label>
                <Input id={fieldId("sessionsPurchased")} inputMode="numeric" autoComplete="off" value={draft.sessionsPurchased} onChange={(e) => update({ sessionsPurchased: e.target.value })} {...invalid("sessionsPurchased")} />
                {fieldError("sessionsPurchased")}
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("price")}>{tf("price")}</Label>
              <Input
                id={fieldId("price")}
                inputMode="numeric"
                autoComplete="off"
                disabled={!p.canSetPrice}
                placeholder={selected?.feeVnd != null ? toDisplayAmount(selected.feeVnd) : tf("amountHint")}
                value={p.canSetPrice ? draft.price : selected?.feeVnd != null ? toDisplayAmount(selected.feeVnd) : ""}
                onChange={(e) => update({ price: e.target.value })}
                data-testid="transfer-price"
                {...invalid("price")}
              />
              <p className="text-xs text-muted-foreground">{p.canSetPrice ? tf("priceOwnerHint") : tf("priceFeeHint")}</p>
              {fieldError("price")}
            </div>

            <div className="rounded-md border p-3 text-sm tabular-nums" data-testid="transfer-preview" aria-live="polite">
              <p data-testid="transfer-preview-new">{tf("previewNew", { state: selected ? newState : "no_price", amount: money(preview.toBalanceVnd) })}</p>
              <p data-testid="transfer-preview-old">{tf("previewOld", { state: oldState, amount: money(preview.fromBalanceVnd) })}</p>
            </div>

            {oldState === "due" || oldState === "credit" ? (
              <div className="flex flex-col gap-1.5">
                <label className="flex items-start gap-2 text-sm" htmlFor={fieldId("confirm")}>
                  <input
                    id={fieldId("confirm")}
                    type="checkbox"
                    className="mt-1 size-5 shrink-0 md:size-4"
                    checked={draft.confirmBalance}
                    onChange={(e) => update({ confirmBalance: e.target.checked })}
                    data-testid="transfer-confirm-balance"
                    {...invalid("confirm")}
                  />
                  <span>{tf("confirmBalance", { state: oldState, amount: money(preview.fromBalanceVnd) })}</span>
                </label>
                {fieldError("confirm")}
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <Label htmlFor={fieldId("reason")}>{tf("reason")}</Label>
              <Textarea id={fieldId("reason")} rows={3} maxLength={TRANSFER_REASON_MAX} value={draft.reason} onChange={(e) => update({ reason: e.target.value })} data-testid="transfer-reason" {...invalid("reason")} />
              {changed ? (
                <p className="text-xs text-warning" data-testid="transfer-amount-changed">
                  {tf("amountChanged")}
                </p>
              ) : null}
              {fields.reason ? fieldError("reason") : <p className="text-xs text-muted-foreground">{tf("reasonHint")}</p>}
            </div>

            {formError ? (
              <p className="text-sm text-destructive" role="alert" data-testid="transfer-error">
                {te(formError.code as never, messageValues(formError.meta) as never)}
              </p>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="outline" className="h-touch md:h-10" disabled={pending} onClick={() => openChange(false)}>
                {tf("cancel")}
              </Button>
              <Button type="submit" className="h-touch md:h-10" disabled={pending || stale || recalculating} data-testid="transfer-save">
                {pending ? tf("saving") : tf("submit")}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}

/** After a transfer: what changed, the link to the new enrolment and, for a student in a class, the placement (AC4). */
function TransferDoneView({ done, studentId, onClose }: { done: TransferDone; studentId: string; onClose: () => void }) {
  const tf = useTranslations("transfers.form");
  const tp = useTranslations("transfers.placement");
  const te = useTranslations("errors");
  const [classes, setClasses] = useState<PlacementClass[] | null>(null);
  const [classId, setClassId] = useState("");
  const [placed, setPlaced] = useState<string | null>(null);
  const [error, setError] = useState<AppError | null>(null);
  const [pending, startTransition] = useTransition();
  const money = (v: number | null) => formatVnd(v === null ? null : Math.abs(v));

  useEffect(() => {
    if (!done.wasInClass) return;
    let cancelled = false;
    (async () => {
      let result: Result<{ classes: PlacementClass[] }>;
      try {
        result = await placementClassesAction({ enrolmentId: done.toEnrolmentId });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (cancelled) return;
      if (result.ok) setClasses(result.data.classes);
      else {
        setClasses([]);
        setError(result.error);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [done.wasInClass, done.toEnrolmentId]);

  const chosen = classes?.find((c) => c.id === classId);
  function place() {
    if (!chosen) return;
    setError(null);
    startTransition(async () => {
      let result: Result<{ added: number }>;
      try {
        result = await addStudentsToClassAction({ classId: chosen.id, enrolmentIds: [done.toEnrolmentId], joinedOn: placementJoinDate(done.startDate, chosen.startDate) });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (result.ok) setPlaced(chosen.name);
      else setError(result.error);
    });
  }

  return (
    <div className="flex flex-col gap-3" role="status" data-testid="transfer-done">
      <p className="flex items-start gap-2 font-medium">
        <CheckCircle2Icon aria-hidden className="mt-0.5 size-5 shrink-0" />
        <span>{done.kind === "branch" ? tf("doneBranch") : tf("doneCourse")}</span>
      </p>
      <p className="text-sm tabular-nums" data-testid="transfer-balance-new">
        {tf("balanceNew", { state: balanceState(done.toBalanceVnd), amount: money(done.toBalanceVnd) })}
      </p>
      <p className="text-sm tabular-nums" data-testid="transfer-balance-old">
        {tf("balanceOld", { state: balanceState(done.fromBalanceVnd), amount: money(done.fromBalanceVnd) })}
      </p>
      {done.replayed ? <p className="text-sm text-muted-foreground">{tf("replayed")}</p> : null}
      <p className="text-sm">
        <Link className="underline" href={`/staff/students/${studentId}/enrolments/${done.toEnrolmentId}`} data-testid="transfer-new-enrolment-link">
          {tf("openNew")}
        </Link>
      </p>

      {done.wasInClass ? (
        <div className="flex flex-col gap-2 rounded-md border p-3" data-testid="transfer-placement">
          <h3 className="text-sm font-semibold">{tp("title")}</h3>
          {placed ? (
            <p className="text-sm" data-testid="transfer-placed">
              {tp("placed", { name: placed })}
            </p>
          ) : classes === null ? (
            <p className="text-sm text-muted-foreground">{tp("loading")}</p>
          ) : classes.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="transfer-placement-none">
              {tp("none")}
            </p>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">{tp("intro")}</p>
              <Select value={classId} onValueChange={setClassId}>
                <SelectTrigger aria-label={tp("class")} data-testid="transfer-placement-class">
                  <SelectValue placeholder={tp("placeholder")} />
                </SelectTrigger>
                <SelectContent>
                  {classes.map((c) => (
                    <SelectItem key={c.id} value={c.id}>
                      {c.name} ({c.code})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <Button type="button" className="h-touch md:h-10" disabled={!chosen || pending} onClick={place} data-testid="transfer-place">
                {pending ? tp("placing") : tp("place")}
              </Button>
            </>
          )}
          {error && error.code === "classes.clashes" && chosen && clashingStudents(error).length > 0 ? (
            <RosterClashNotice classId={chosen.id} names={clashingStudents(error)} testId="transfer-placement-clash" />
          ) : error ? (
            <p className="text-sm text-destructive" role="alert" data-testid="transfer-placement-error">
              {te(error.code as never, messageValues(error.meta) as never)}
            </p>
          ) : null}
        </div>
      ) : null}

      <DialogFooter>
        <Button type="button" className="h-touch md:h-10" onClick={onClose} data-testid="transfer-done-close">
          {done.wasInClass && !placed ? tp("later") : tf("close")}
        </Button>
      </DialogFooter>
    </div>
  );
}

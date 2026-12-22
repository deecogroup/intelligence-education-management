"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useId, useRef, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import { CLASH_OVERRIDE_REASON_CODES, type ClashOverrideReasonCode } from "@/features/clashes/types";
import { SCHEDULE_NOTE_MAX } from "@/db/schema";
import { MAX_CANDIDATES, PICKER_QUERY_MAX } from "@/features/substitutes/types";
import { assignSubstituteAction, removeSubstituteAction } from "@/features/substitutes/actions";
import type { SubstituteCandidate, SubstitutePicker } from "@/features/substitutes/types";
import type { AppError } from "@/lib/errors";

type Target = { kind: "assign"; candidate: SubstituteCandidate } | { kind: "remove" };

/**
 * The substitute picker (issue #106): the lesson, the suggested teachers and the others with their reasons
 * (labels only: another branch's class, hours and leave are never shown), and assign, change or remove with a
 * confirmation. A teacher whose lesson clashes needs an override reason from a role that may give one (#100).
 */
export function PickerView({ data, when, sessionId }: { data: SubstitutePicker; when: string; sessionId: string }) {
  const t = useTranslations("substitutes");
  const [target, setTarget] = useState<Target | null>(null);
  const { session } = data;
  const editable = session.editable;

  const card = (c: SubstituteCandidate) => (
    <li key={c.teacherId}>
      <CandidateCard c={c} editable={editable} hasCurrent={session.substituteTeacherId !== null} onPick={() => setTarget({ kind: "assign", candidate: c })} />
    </li>
  );

  return (
    <>
      <Card>
        <CardContent className="flex flex-col gap-3 p-4 md:p-6">
          <p className="text-sm font-semibold" data-testid="picker-when">
            {when}
          </p>
          <dl className="grid grid-cols-1 gap-x-6 gap-y-2 text-sm sm:grid-cols-[11rem_1fr]">
            <dt className="text-muted-foreground">{t("class")}</dt>
            <dd className="break-words" data-testid="picker-class">
              {session.classCode} · {session.className}
            </dd>
            <dt className="text-muted-foreground">{t("teacher")}</dt>
            <dd data-testid="picker-teacher">{session.teacherName}</dd>
            <dt className="text-muted-foreground">{t("branch")}</dt>
            <dd>{session.branchName}</dd>
            <dt className="text-muted-foreground">{t("level")}</dt>
            <dd>{session.courseLevel ?? t("noLevel")}</dd>
            <dt className="text-muted-foreground">{t("current")}</dt>
            <dd data-testid="picker-current">{session.substituteName ?? t("currentNone")}</dd>
          </dl>
          {editable && session.substituteTeacherId && (
            <Button type="button" variant="outline" size="lg" className="w-full self-start sm:w-auto" onClick={() => setTarget({ kind: "remove" })} data-testid="substitute-remove">
              {t("actions.remove")}
            </Button>
          )}
          {!editable && (
            <p className="rounded-md border p-3 text-sm text-muted-foreground" role="status" data-testid="picker-not-editable">
              {t("notEditable")}
            </p>
          )}
        </CardContent>
      </Card>

      <form method="get" action={`/staff/leave/cover/${sessionId}`} role="search" aria-label={t("search.label")} className="flex flex-col gap-2 sm:flex-row sm:items-end" data-testid="picker-search">
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <Label htmlFor="picker-search-q">{t("search.label")}</Label>
          <Input id="picker-search-q" name="q" type="search" defaultValue={data.query} maxLength={PICKER_QUERY_MAX} placeholder={t("search.placeholder")} autoComplete="off" enterKeyHint="search" />
        </div>
        <div className="flex gap-2">
          <Button type="submit" size="lg" className="flex-1 sm:flex-none">
            {t("search.submit")}
          </Button>
          {data.query && (
            <Button asChild type="button" variant="outline" size="lg" className="flex-1 sm:flex-none">
              <Link href={`/staff/leave/cover/${sessionId}`} data-testid="picker-search-clear">
                {t("search.clear")}
              </Link>
            </Button>
          )}
        </div>
      </form>
      {data.truncated && (
        <p className="text-sm text-muted-foreground" role="status" data-testid="picker-truncated">
          {t("search.truncated", { max: MAX_CANDIDATES })}
        </p>
      )}

      <section className="flex flex-col gap-3" aria-labelledby="picker-suggested" data-testid="picker-suggested">
        <div>
          <h2 id="picker-suggested" className="text-lg font-semibold">
            {t("suggestedTitle")}
          </h2>
          <p className="text-sm text-muted-foreground">{t("suggestedHint")}</p>
        </div>
        {data.suggested.length === 0 ? (
          <p className="text-sm text-muted-foreground" data-testid="picker-suggested-empty">
            {data.others.length === 0 ? (data.query ? t("search.noMatch", { q: data.query }) : t("noTeachers")) : t("suggestedEmpty")}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">{data.suggested.map(card)}</ul>
        )}
      </section>

      {data.others.length > 0 && (
        <section className="flex flex-col gap-3" aria-labelledby="picker-others" data-testid="picker-others">
          <div>
            <h2 id="picker-others" className="text-lg font-semibold">
              {t("othersTitle")}
            </h2>
            <p className="text-sm text-muted-foreground">{t("othersHint")}</p>
          </div>
          <ul className="flex flex-col gap-2">{data.others.map(card)}</ul>
        </section>
      )}

      <ConfirmDialog data={data} when={when} target={target} onClose={() => setTarget(null)} />
    </>
  );
}

function CandidateCard({ c, editable, hasCurrent, onPick }: { c: SubstituteCandidate; editable: boolean; hasCurrent: boolean; onPick: () => void }) {
  const t = useTranslations("substitutes");
  const te = useTranslations("errors");
  return (
    <Card data-testid="candidate" data-teacher-id={c.teacherId} data-suggested={c.suggested ? "true" : "false"} data-current={c.current ? "true" : "false"}>
      <CardContent className="flex flex-col gap-3 p-3 md:flex-row md:items-center md:justify-between md:p-4">
        <div className="flex min-w-0 flex-col gap-2">
          <p className="min-w-0 break-words text-sm font-semibold" data-testid="candidate-name">
            {c.fullName}
          </p>
          <Labels c={c} />
          {c.levels.length > 0 && <p className="break-words text-xs text-muted-foreground">{t("labels.levels", { levels: c.levels.join(", ") })}</p>}
          {!c.canAssign && <p className="text-xs text-muted-foreground">{te("substitutes.branch_not_allowed")}</p>}
        </div>
        <Button
          type="button"
          variant={c.suggested ? "default" : "outline"}
          size="lg"
          className="w-full md:w-auto"
          disabled={!editable || c.current || !c.canAssign}
          onClick={onPick}
          data-testid="candidate-assign"
        >
          {hasCurrent ? t("actions.change") : t("actions.assign")}
        </Button>
      </CardContent>
    </Card>
  );
}

/** The reasons a teacher is (not) a good choice, as words; never more than the contract allows. */
function Labels({ c }: { c: SubstituteCandidate }) {
  const t = useTranslations("substitutes.labels");
  const travelOnly = c.clashes.length > 0 && c.clashes.every((x) => x.travel);
  return (
    <ul className="flex flex-wrap gap-1.5" aria-label={c.fullName}>
      {c.current && <Item variant="default" id="current">{t("current")}</Item>}
      {c.otherBranch && <Item variant="secondary" id="other-branch">{c.homeBranchName ? t("otherBranchNamed", { name: c.homeBranchName }) : t("otherBranch")}</Item>}
      {c.needsBranch && <Item variant="secondary" id="needs-branch">{t("needsBranch")}</Item>}
      {c.levelMatch === "any_level" && <Item variant="secondary" id="any-level">{t("anyLevel")}</Item>}
      {c.levelMatch === "match" && <Item variant="success" id="level-match">{t("levelMatch")}</Item>}
      {c.levelMatch === "mismatch" && <Item variant="warning" id="level-mismatch">{t("mismatch")}</Item>}
      {c.availability === "available" && <Item variant="success" id="available">{t("available")}</Item>}
      {c.availability === "not_recorded" && <Item variant="secondary" id="not-recorded">{t("notRecorded")}</Item>}
      {c.availability === "outside_hours" && <Item variant="warning" id="outside-hours">{t("outsideHours")}</Item>}
      {c.availability === "day_off" && <Item variant="warning" id="day-off">{t("dayOff")}</Item>}
      {c.noPayRate === true && <Item variant="warning" id="no-pay-rate">{t("noPayRate")}</Item>}
      {c.clashes.length > 0 && (
        <Item variant="destructive" id="clash">
          {travelOnly ? t("travel") : t("clash")}
        </Item>
      )}
    </ul>
  );
}

function Item({ id, variant, children }: { id: string; variant: "default" | "secondary" | "success" | "warning" | "destructive"; children: React.ReactNode }) {
  return (
    <li>
      <Badge variant={variant} data-testid={`label-${id}`}>
        {children}
      </Badge>
    </li>
  );
}

function ConfirmDialog({ data, when, target, onClose }: { data: SubstitutePicker; when: string; target: Target | null; onClose: () => void }) {
  return (
    <Dialog open={target !== null} onOpenChange={(open) => !open && onClose()}>
      {target && <ConfirmForm key={target.kind === "remove" ? "remove" : target.candidate.teacherId} data={data} when={when} target={target} onClose={onClose} />}
    </Dialog>
  );
}

function ConfirmForm({ data, when, target, onClose }: { data: SubstitutePicker; when: string; target: Target; onClose: () => void }) {
  const t = useTranslations("substitutes");
  const tc = useTranslations("classes.clash");
  const te = useTranslations("errors");
  const router = useRouter();
  const ids = useId();
  const [pending, startTransition] = useTransition();
  const inFlight = useRef(false);
  const [note, setNote] = useState("");
  const [overrideReason, setOverrideReason] = useState<ClashOverrideReasonCode | "">("");
  const [overrideError, setOverrideError] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  // A clash the server found on save (the list was out of date) asks for the reason too.
  const [serverClash, setServerClash] = useState(false);
  const { session } = data;
  const candidate = target.kind === "assign" ? target.candidate : null;
  const clashes = serverClash || (candidate?.clashes.length ?? 0) > 0;
  const needsOverride = clashes && data.canOverride;
  const blocked = clashes && !data.canOverride;
  const warnings = candidate
    ? [
        candidate.availability === "outside_hours" ? "outsideHours" : candidate.availability === "day_off" ? "dayOff" : null,
        candidate.levelMatch === "mismatch" ? "mismatch" : null,
      ].filter((w): w is "outsideHours" | "dayOff" | "mismatch" => w !== null)
    : [];
  const previous = session.substituteName ?? "";

  function submit(event: React.FormEvent) {
    event.preventDefault();
    if (inFlight.current || blocked) return;
    if (needsOverride && !overrideReason) {
      setOverrideError(true);
      return;
    }
    inFlight.current = true;
    setOverrideError(false);
    setError(null);
    startTransition(async () => {
      try {
        const common = { sessionId: session.id, version: session.version, reasonCode: "teacher_unavailable" as const, reasonNote: note.trim() === "" ? null : note.trim() };
        const result =
          target.kind === "remove"
            ? await removeSubstituteAction(common)
            : await assignSubstituteAction({
                ...common,
                substituteTeacherId: target.candidate.teacherId,
                addBranch: target.candidate.needsBranch || undefined,
                clashOverride: needsOverride && overrideReason ? { reasonCode: overrideReason } : undefined,
              });
        if (!result.ok) {
          if (result.error.code === "classes.clashes") setServerClash(true);
          setError(result.error);
          if (result.error.code === "conflict.stale") router.refresh();
          return;
        }
        toast.success(target.kind === "remove" ? t("done.removed") : t("done.assigned", { name: target.candidate.fullName }));
        onClose();
        router.refresh();
      } catch {
        setError({ code: "internal" });
      } finally {
        inFlight.current = false;
      }
    });
  }

  const name = candidate?.fullName ?? "";
  const title =
    target.kind === "remove" ? t("confirm.removeTitle") : previous ? t("confirm.changeTitle", { name }) : t("confirm.assignTitle", { name });
  const body =
    target.kind === "remove"
      ? t("confirm.removeBody", { previous, when })
      : previous
        ? t("confirm.changeBody", { name, previous, when })
        : t("confirm.assignBody", { name, when });

  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-lg" data-testid="substitute-confirm-dialog" data-kind={target.kind}>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>{body}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        {candidate?.needsBranch && (
          <p className="rounded-md border p-3 text-sm" data-testid="substitute-add-branch">
            {t("confirm.addBranch", { name, branch: session.branchName })}
          </p>
        )}
        {candidate?.noPayRate === true && (
          <section className="flex flex-col gap-2 rounded-md border border-dashed p-3 text-sm" role="note" data-testid="substitute-unpriced">
            <p className="font-medium">{t("confirm.unpricedTitle")}</p>
            <p>{t("confirm.unpricedBody", { name, branch: session.branchName })}</p>
            {data.canSetPayRate ? (
              <Button asChild variant="outline" size="sm" className="self-start">
                <Link href={`/staff/teachers/${candidate.teacherId}/pay-rates`} data-testid="substitute-unpriced-link">
                  {t("confirm.unpricedLink")}
                </Link>
              </Button>
            ) : (
              <p className="text-muted-foreground">{t("confirm.unpricedAsk")}</p>
            )}
          </section>
        )}
        {warnings.length > 0 && (
          <div className="flex flex-col gap-1 text-sm" data-testid="substitute-warnings">
            <p className="font-medium">{t("confirm.warnings")}</p>
            <ul className="list-disc pl-5">
              {warnings.map((w) => (
                <li key={w}>{t(`labels.${w}`)}</li>
              ))}
            </ul>
          </div>
        )}
        {clashes && (
          <section className="flex flex-col gap-2 rounded-md border p-3" data-testid="substitute-clash">
            <h3 className="text-sm font-medium">{t("confirm.overrideTitle")}</h3>
            {candidate && candidate.clashes.length > 0 && (
              <ul className="list-disc pl-5 text-sm">
                {candidate.clashes.map((x, i) => (
                  <li key={i}>{x.travel ? t("labels.travel") : x.otherBranch ? t("labels.clashOtherBranch") : t("labels.clash")}</li>
                ))}
              </ul>
            )}
            {data.canOverride ? (
              <div className="flex flex-col gap-2">
                <Label htmlFor={`${ids}-reason`}>{t("confirm.reason")}</Label>
                <Select value={overrideReason} onValueChange={(v) => { setOverrideReason(v as ClashOverrideReasonCode); setOverrideError(false); }}>
                  <SelectTrigger id={`${ids}-reason`} aria-invalid={overrideError || undefined} data-testid="substitute-override-reason">
                    <SelectValue placeholder={t("confirm.reasonPlaceholder")} />
                  </SelectTrigger>
                  <SelectContent>
                    {CLASH_OVERRIDE_REASON_CODES.map((code) => (
                      <SelectItem key={code} value={code}>
                        {tc(`reasons.${code}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {overrideError && <p className="text-xs text-destructive">{t("confirm.reasonRequired")}</p>}
              </div>
            ) : (
              <p className="text-sm">{t("confirm.overrideNotAllowed")}</p>
            )}
          </section>
        )}
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${ids}-note`}>{t("confirm.noteLabel")}</Label>
          <Textarea id={`${ids}-note`} className="min-h-16" maxLength={SCHEDULE_NOTE_MAX} value={note} onChange={(e) => setNote(e.target.value)} data-testid="substitute-note" />
          <p className="text-xs text-muted-foreground">{t("confirm.noteHint")}</p>
        </div>
        {error && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid="substitute-error">
            {te(error.code as never)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
            {t("actions.cancel")}
          </Button>
          <Button type="submit" variant={target.kind === "remove" ? "destructive" : "default"} disabled={pending || blocked} data-testid="substitute-confirm">
            {pending ? t("actions.saving") : target.kind === "remove" ? t("actions.remove") : previous ? t("actions.change") : t("actions.assign")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

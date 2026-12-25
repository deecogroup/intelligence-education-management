"use client";

import { PlusIcon, SearchIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState, useTransition, type ReactNode } from "react";
import { MakeupTag } from "@/components/makeup-tag";
import { TrialTag } from "@/components/trial-tag";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toaster";
import type { ClassRoster, RosterCandidate, RosterMember } from "@/features/classes/roster";
import { capacityDecision, rosterLimit } from "@/features/classes/roster-rules";
import type { ClassView } from "@/features/classes/service";
import { summarize } from "@/features/clashes/rules";
import type { ClashOverrideReasonCode, ClassClashesDetails } from "@/features/clashes/types";
import type { OverrideReasonCode } from "@/lib/audit/actions";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { MoveDialog } from "./move-dialog";
import { ClashPanel, type ClashPanelReport } from "../clash-panel";
import { addStudentsToClassAction, previewRosterClashesAction, removeStudentFromClassAction, searchRosterCandidatesAction } from "./actions";
import { DateInput } from "@/components/ui/date-input";

const ROW_BUTTON = "min-h-touch md:min-h-0";
/** Reasons offered for going past the class maximum (codes of OVERRIDE_REASON_CODES). */
const CAPACITY_REASONS: OverrideReasonCode[] = ["family_request", "manager_decision", "other"];

/** Text of a server error: the code's message with its values (dates formatted). */
function useErrorMessage() {
  const te = useTranslations("errors");
  return (error: AppError) => {
    const values: Record<string, string | number> = { ...(error.meta ?? {}) };
    if (typeof values.date === "string") values.date = formatDate(values.date);
    return te(error.code as never, values as never);
  };
}

/** Rows on the roster on or after `day` (what the server counts against the limit; pass every row, past ones too). */
const countFrom = (members: RosterMember[], day: string) => members.filter((m) => m.leftOn === null || m.leftOn >= day).length;

// Roster tab (issue #39 AC1-AC5, AC7): the students of the class with their joined date (and
// left date when one is set), a table from md up and cards on phones; the students who left,
// folded away. Planners add students (dialog) and set a left date. A teacher sees names and
// codes only. No tuition anywhere.
export function RosterTab({ cls, roster, today, canMove = false }: { cls: ClassView; roster: ClassRoster; today: string; canMove?: boolean }) {
  const t = useTranslations("classes.roster");
  const [adding, setAdding] = useState(false);
  const [removing, setRemoving] = useState<RosterMember | null>(null);
  // Moving a student to another class (#144), feature on.
  const [moving, setMoving] = useState<RosterMember | null>(null);
  const limit = rosterLimit(cls.maxStudents, cls.roomCapacity);
  const editable = roster.canEdit && (cls.status === "planned" || cls.status === "open");
  const onToday = countFrom(roster.current, today);

  return (
    <Card data-testid="class-roster">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-1">
          <CardTitle>
            <h2 className="text-base font-semibold">{t("title")}</h2>
          </CardTitle>
          {!roster.namesOnly && (
            <p className="text-sm text-muted-foreground tabular-nums" data-testid="roster-count">
              {t("count", { count: onToday, limit })}
            </p>
          )}
        </div>
        {editable && (
          <Button type="button" className="h-touch md:h-10" onClick={() => setAdding(true)}>
            <PlusIcon aria-hidden />
            {t("add")}
          </Button>
        )}
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {roster.namesOnly ? (
          <p className="text-sm text-muted-foreground" data-testid="roster-note">
            {t("teacherNote")}
          </p>
        ) : !roster.canEdit ? (
          <p className="text-sm text-muted-foreground" data-testid="roster-note">
            {t("readOnly")}
          </p>
        ) : roster.canEdit && !editable ? (
          <p className="text-sm text-muted-foreground" data-testid="roster-note">
            {t("closed")}
          </p>
        ) : null}
        {roster.current.length === 0 ? (
          <EmptyState title={t("empty")} description={editable ? t("emptyBody") : t("emptyReadOnly")} />
        ) : (
          <MemberList members={roster.current} namesOnly={roster.namesOnly} today={today} onRemove={editable ? setRemoving : undefined} onMove={editable && canMove ? setMoving : undefined} caption={t("caption")} />
        )}
        {roster.past.length > 0 && (
          <details className="rounded-md border p-3" data-testid="roster-past">
            <summary className="flex min-h-touch cursor-pointer items-center text-sm font-medium md:min-h-0">{t("past", { count: roster.past.length })}</summary>
            <div className="mt-3">
              <MemberList members={roster.past} namesOnly={false} today={today} caption={t("pastCaption")} />
            </div>
          </details>
        )}
      </CardContent>
      <Dialog open={adding} onOpenChange={setAdding}>
        {adding && <AddStudentsDialog cls={cls} roster={roster} onDone={() => setAdding(false)} />}
      </Dialog>
      <Dialog open={moving !== null} onOpenChange={(open) => !open && setMoving(null)}>
        {moving && <MoveDialog classId={cls.id} courseName={cls.courseName} member={moving} onDone={() => setMoving(null)} />}
      </Dialog>
      <Dialog open={removing !== null} onOpenChange={(open) => !open && setRemoving(null)}>
        {removing && <RemoveDialog classId={cls.id} member={removing} today={today} onDone={() => setRemoving(null)} />}
      </Dialog>
    </Card>
  );
}

function MemberList({
  members,
  namesOnly,
  today,
  caption,
  onRemove,
  onMove,
}: {
  members: RosterMember[];
  namesOnly: boolean;
  today: string;
  caption: string;
  onRemove?: (m: RosterMember) => void;
  onMove?: (m: RosterMember) => void;
}) {
  const t = useTranslations("classes.roster");
  const showLeft = members.some((m) => m.leftOn !== null);
  const status = (m: RosterMember): ReactNode =>
    m.joinedOn && m.joinedOn > today ? <span className="text-xs text-muted-foreground">{t("joining", { date: formatDate(m.joinedOn) })}</span> : null;
  // "Moved from / to" notes (#144).
  const notes = (m: RosterMember): ReactNode =>
    m.movedFrom || m.movedTo ? (
      <>
        {m.movedFrom && (
          <span className="text-xs text-muted-foreground" data-testid="moved-from">
            {t("move.movedFrom", { code: m.movedFrom.classCode, date: formatDate(m.movedFrom.date) })}
          </span>
        )}
        {m.movedTo && (
          <span className="text-xs text-muted-foreground" data-testid="moved-to">
            {t("move.movedTo", { code: m.movedTo.classCode, date: formatDate(m.movedTo.date) })}
          </span>
        )}
      </>
    ) : null;
  // Only a regular place moves (make-up and trial places: the service answers not found).
  const movable = (m: RosterMember) => !!onMove && m.tag === "regular" && !m.movedTo;
  return (
    <>
      <div className="hidden md:block">
        <Table>
          <TableCaption className="sr-only">{caption}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{t("name")}</TableHead>
              <TableHead>{t("code")}</TableHead>
              {!namesOnly && <TableHead>{t("joinedOn")}</TableHead>}
              {!namesOnly && showLeft && <TableHead>{t("leftOn")}</TableHead>}
              {onRemove && <TableHead className="text-right">{t("actions")}</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {members.map((m) => (
              <TableRow key={m.id} data-roster-row={m.studentCode}>
                <TableCell className="font-medium">
                  <div className="flex flex-col">
                    <span>
                      {m.fullName}
                      {m.tag === "trial" && <TrialTag className="ml-2" />}
                      {m.tag === "makeup" && <MakeupTag className="ml-2" />}
                    </span>
                    {notes(m)}
                  </div>
                </TableCell>
                <TableCell className="tabular-nums">{m.studentCode}</TableCell>
                {!namesOnly && (
                  <TableCell className="tabular-nums">
                    <div className="flex flex-col">
                      {formatDate(m.joinedOn)}
                      {status(m)}
                    </div>
                  </TableCell>
                )}
                {!namesOnly && showLeft && <TableCell className="tabular-nums">{m.leftOn ? formatDate(m.leftOn) : "—"}</TableCell>}
                {onRemove && (
                  <TableCell className="text-right">
                    {m.tag === "trial" || m.tag === "makeup" ? (
                      <span className="text-xs text-muted-foreground">{m.tag === "makeup" ? t("makeupNote") : t("trialNote")}</span>
                    ) : (
                      <div className="flex justify-end gap-2">
                        {movable(m) && (
                          <Button type="button" variant="outline" size="sm" aria-label={t("move.label", { name: m.fullName })} onClick={() => onMove!(m)}>
                            {t("move.action")}
                          </Button>
                        )}
                        <Button type="button" variant="outline" size="sm" aria-label={t("removeLabel", { name: m.fullName })} onClick={() => onRemove(m)}>
                          {t("remove")}
                        </Button>
                      </div>
                    )}
                  </TableCell>
                )}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 md:hidden" aria-label={caption}>
        {members.map((m) => (
          <li key={m.id} className="flex flex-col gap-1 rounded-md border p-3 text-sm" data-roster-card={m.studentCode}>
            <span className="font-medium">
              {m.fullName}
              {m.tag === "trial" && <TrialTag className="ml-2 align-middle" />}
              {m.tag === "makeup" && <MakeupTag className="ml-2 align-middle" />}
            </span>
            <span className="tabular-nums text-muted-foreground">{m.studentCode}</span>
            {notes(m)}
            {!namesOnly && m.joinedOn && (
              <span className="tabular-nums text-muted-foreground">
                {m.leftOn
                  ? t("cardDatesLeaving", { joined: formatDate(m.joinedOn), left: formatDate(m.leftOn) })
                  : t("cardDates", { date: formatDate(m.joinedOn) })}
              </span>
            )}
            {onRemove && m.tag !== "trial" && m.tag !== "makeup" && (
              <div className="flex flex-wrap gap-2">
                {movable(m) && (
                  <Button type="button" variant="outline" className={ROW_BUTTON} aria-label={t("move.label", { name: m.fullName })} onClick={() => onMove!(m)}>
                    {t("move.action")}
                  </Button>
                )}
                <Button type="button" variant="outline" className={ROW_BUTTON} aria-label={t("removeLabel", { name: m.fullName })} onClick={() => onRemove(m)}>
                  {t("remove")}
                </Button>
              </div>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

/** The add dialog; `initial` ticks one candidate first (the waiting list's "Xếp lớp", #145). */
export function AddStudentsDialog({ cls, roster, onDone, initial }: { cls: ClassView; roster: ClassRoster; onDone: () => void; initial?: RosterCandidate }) {
  const t = useTranslations("classes.roster");
  const errorMessage = useErrorMessage();
  const ids = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [q, setQ] = useState("");
  const [search, setSearch] = useState<{ q: string; candidates: RosterCandidate[]; more: boolean } | null>(null);
  const [searchError, setSearchError] = useState<AppError | null>(null);
  const [selected, setSelected] = useState<Map<string, RosterCandidate>>(new Map(initial ? [[initial.enrolmentId, initial]] : []));
  const [joinedOn, setJoinedOn] = useState(roster.defaultJoinedOn);
  const [reasonCode, setReasonCode] = useState<OverrideReasonCode | "">("");
  const [error, setError] = useState<AppError | null>(null);
  const [reasonMissing, setReasonMissing] = useState(false);
  const [clashReasonPick, setClashReasonPick] = useState<{ key: string | null; code: ClashOverrideReasonCode | "" } | null>(null);
  const [clashReasonMissing, setClashReasonMissing] = useState(false);
  // Bumped to search again after the server says a chosen student can no longer be placed.
  const [searchRun, setSearchRun] = useState(0);

  // Searches as the user types (debounced); the server applies the eligibility rules (AC1).
  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      let result: Result<{ candidates: RosterCandidate[]; more: boolean }>;
      try {
        result = await searchRosterCandidatesAction({ classId: cls.id, q });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!live) return;
      if (result.ok) {
        setSearch({ q, ...result.data });
        setSearchError(null);
      } else setSearchError(result.error);
    }, 250);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [cls.id, q, searchRun]);

  // The students' clashes with their other classes (#604), checked when students and a date are chosen.
  const selectedKey = [...selected.keys()].sort().join(",");
  const clashKey = selectedKey && /^\d{4}-\d{2}-\d{2}$/.test(joinedOn) ? `${selectedKey}|${joinedOn}` : null;
  const [clashAnswer, setClashAnswer] = useState<{ key: string; report: ClashPanelReport | null; sessionCount: number; failed: boolean } | null>(null);
  useEffect(() => {
    if (clashKey === null) return;
    let live = true;
    const timer = setTimeout(async () => {
      let next: { key: string; report: ClashPanelReport | null; sessionCount: number; failed: boolean };
      try {
        const result = await previewRosterClashesAction({ classId: cls.id, enrolmentIds: selectedKey.split(","), joinedOn });
        next = result.ok ? { key: clashKey, report: result.data, sessionCount: result.data.sessionCount, failed: false } : { key: clashKey, report: null, sessionCount: 0, failed: true };
      } catch {
        next = { key: clashKey, report: null, sessionCount: 0, failed: true };
      }
      if (live) setClashAnswer(next);
    }, 300);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // The key stands for every input of the question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [clashKey, cls.id]);
  // A reason belongs to the clashes it was picked for: other students or another date start without one.
  const clashReason: ClashOverrideReasonCode | "" = clashReasonPick && clashReasonPick.key === clashKey ? clashReasonPick.code : "";
  const setClashReason = (code: ClashOverrideReasonCode | "") => setClashReasonPick({ key: clashKey, code });
  const clashCurrent = clashAnswer && clashAnswer.key === clashKey ? clashAnswer : null;
  const clashChecking = clashKey !== null && clashCurrent === null;
  const clashReport = clashCurrent?.report ?? null;
  const clashSummary = clashReport ? summarize(clashReport.clashes, clashReport.canOverride) : null;
  const clashBlocked = !!clashSummary && (clashSummary.blocked || (clashSummary.needsOverride && !clashSummary.canOverride));
  const needsClashReason = !!clashSummary && !clashSummary.blocked && clashSummary.needsOverride && clashSummary.canOverride;
  // A class without sessions has nothing to check: the panel stays out of the way.
  const showClashPanel = clashChecking || (clashCurrent !== null && (clashCurrent.failed || clashCurrent.sessionCount > 0));

  // Same count as the server: every row not left before the joined date, past rows included
  // (a back-dated joined date can reach students who have left since).
  const allRows = [...roster.current, ...roster.past];
  const current = countFrom(allRows, joinedOn || roster.defaultJoinedOn);
  const decision = capacityDecision({
    current,
    adding: selected.size,
    maxStudents: cls.maxStudents,
    roomCapacity: cls.roomCapacity,
    role: roster.canOverride ? "branch_manager" : "sales",
    hasReason: true,
  });
  const needsReason = decision.ok && decision.overMaximum;
  const room = cls.roomCapacity;
  const limit = rosterLimit(cls.maxStudents, room);
  const capacityNote = !decision.ok
    ? decision.code === "classes.room_full"
      ? t("addDialog.roomBlocked", { adding: selected.size, room: room ?? 0 })
      : t("addDialog.blocked", { adding: selected.size, limit })
    : needsReason
      ? room !== null
        ? t("addDialog.overMax", { adding: selected.size, max: cls.maxStudents, room })
        : t("addDialog.overMaxNoRoom", { adding: selected.size, max: cls.maxStudents })
      : null;

  function toggle(c: RosterCandidate, on: boolean) {
    setError(null);
    setSelected((prev) => {
      const next = new Map(prev);
      if (on) next.set(c.enrolmentId, c);
      else next.delete(c.enrolmentId);
      return next;
    });
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (needsReason && !reasonCode) return setReasonMissing(true);
    setReasonMissing(false);
    if (needsClashReason && !clashReason) return setClashReasonMissing(true);
    setClashReasonMissing(false);
    startTransition(async () => {
      let result;
      try {
        result = await addStudentsToClassAction({
          classId: cls.id,
          enrolmentIds: [...selected.keys()],
          joinedOn,
          reasonCode: needsReason && reasonCode ? reasonCode : null,
          clashOverride: needsClashReason && clashReason ? { reasonCode: clashReason } : null,
        });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) {
        setError(result.error);
        // The check found something the preview did not (it was stale): show it in the panel.
        const details = result.error.code === "classes.clashes" ? (result.error.details as ClassClashesDetails | undefined) : undefined;
        if (details && clashKey !== null) {
          setClashAnswer({
            key: clashKey,
            report: { clashes: details.clashes, canOverride: details.canOverride, timeZone: details.timeZone ?? clashReport?.timeZone ?? "Asia/Ho_Chi_Minh", travelBufferMinutes: clashReport?.travelBufferMinutes },
            sessionCount: Math.max(1, clashCurrent?.sessionCount ?? 1),
            failed: false,
          });
        }
        // A chosen student was placed elsewhere, their enrolment changed, or their record was merged: search again.
        if (result.error.code === "classes.student_in_class" || result.error.code === "classes.student_not_eligible" || result.error.code === "record_merge.record_merged") {
          setSelected(new Map());
          setSearchRun((n) => n + 1);
        }
        return;
      }
      toast.success(t("addDialog.added", { count: result.data.added }));
      onDone();
      router.refresh();
    });
  }

  const candidates = search?.candidates ?? [];
  const joinedError = error?.fields?.joinedOn;
  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>{t("addDialog.title", { code: cls.code })}</DialogTitle>
        <DialogDescription>{t("addDialog.description", { course: cls.courseName })}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${ids}-q`}>{t("addDialog.search")}</Label>
          <div className="relative">
            <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              id={`${ids}-q`}
              type="search"
              className="pl-9"
              value={q}
              maxLength={100}
              placeholder={t("addDialog.searchPlaceholder")}
              aria-describedby={`${ids}-q-hint`}
              onChange={(e) => setQ(e.target.value)}
            />
          </div>
          <p className="text-xs text-muted-foreground" id={`${ids}-q-hint`}>
            {t("addDialog.searchHint")}
          </p>
        </div>
        <fieldset className="flex flex-col gap-1" aria-busy={search === null || search.q !== q}>
          <legend className="mb-1 text-sm font-medium">{t("addDialog.list")}</legend>
          {searchError ? (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(searchError)}
            </p>
          ) : search === null ? (
            <p className="text-sm text-muted-foreground">{t("addDialog.loading")}</p>
          ) : candidates.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="candidates-empty">
              {search.q ? t("addDialog.noneSearch", { q: search.q }) : t("addDialog.none", { course: cls.courseName })}
            </p>
          ) : (
            <ul className="flex max-h-72 flex-col overflow-y-auto rounded-md border" data-testid="roster-candidates">
              {candidates.map((c) => (
                <li key={c.enrolmentId} className="border-b last:border-b-0">
                  <label className="flex min-h-touch cursor-pointer items-center gap-3 px-3 py-2 text-sm md:min-h-10">
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={selected.has(c.enrolmentId)}
                      onChange={(e) => toggle(c, e.target.checked)}
                    />
                    <span className="flex flex-col">
                      <span className="font-medium">{c.fullName}</span>
                      <span className="text-xs text-muted-foreground tabular-nums">{c.studentCode}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {search?.more && <p className="text-xs text-muted-foreground">{t("addDialog.more", { count: candidates.length })}</p>}
          <p className="text-sm tabular-nums" aria-live="polite" data-testid="roster-selected">
            {t("addDialog.selected", { count: selected.size })}
          </p>
        </fieldset>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${ids}-joinedOn`}>{t("addDialog.joinedOn")}</Label>
          <DateInput
            id={`${ids}-joinedOn`}
            className="md:w-48"
            required
            min={roster.joinedOnMin}
            max={roster.joinedOnMax}
            value={joinedOn}
            onValueChange={(v) => {
              setJoinedOn(v);
              setError(null);
            }}
            aria-invalid={joinedError ? true : undefined}
            aria-describedby={`${ids}-joinedOn-hint${joinedError ? ` ${ids}-joinedOn-error` : ""}`}
          />
          <p className="text-xs text-muted-foreground" id={`${ids}-joinedOn-hint`}>
            {t("addDialog.joinedOnHint")}
          </p>
          {joinedError && (
            <p className="text-xs text-destructive" id={`${ids}-joinedOn-error`}>
              {error.fields?.joinedOn === "validation.invalid" ? t("addDialog.joinedOnError") : errorMessage(error)}
            </p>
          )}
        </div>
        <p className="text-sm text-muted-foreground tabular-nums">{t("addDialog.capacity", { count: current, limit })}</p>
        {capacityNote && (
          <p
            className={`rounded-md border p-3 text-sm ${decision.ok ? "border-warning bg-warning/10" : "border-destructive/30 bg-destructive/5 text-destructive"}`}
            data-testid="roster-capacity"
            role={decision.ok ? "status" : "alert"}
          >
            {capacityNote}
          </p>
        )}
        {needsReason && (
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${ids}-reason`}>{t("addDialog.reason")}</Label>
            <Select
              value={reasonCode}
              onValueChange={(v) => {
                setReasonCode(v as OverrideReasonCode);
                setReasonMissing(false);
              }}
            >
              <SelectTrigger
                id={`${ids}-reason`}
                className="md:w-72"
                aria-invalid={reasonMissing ? true : undefined}
                aria-describedby={reasonMissing ? `${ids}-reason-error` : undefined}
              >
                <SelectValue placeholder={t("addDialog.reasonPlaceholder")} />
              </SelectTrigger>
              <SelectContent>
                {CAPACITY_REASONS.map((r) => (
                  <SelectItem key={r} value={r}>
                    {t(`reason.${r}`)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {reasonMissing && (
              <p className="text-xs text-destructive" id={`${ids}-reason-error`}>
                {t("addDialog.reasonError")}
              </p>
            )}
          </div>
        )}
        {showClashPanel && (
          <ClashPanel
            report={clashReport ? { ...clashReport, sessionCount: clashCurrent?.sessionCount } : null}
            checking={clashChecking}
            failed={clashCurrent?.failed ?? false}
            reason={clashReason}
            onReason={(r) => {
              setClashReason(r);
              setClashReasonMissing(false);
            }}
            reasonError={clashReasonMissing}
            context="roster"
          />
        )}
        {error && !joinedError && error.code !== "classes.clashes" && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {errorMessage(error)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" className="h-touch md:h-10" onClick={onDone} disabled={pending}>
            {t("addDialog.cancel")}
          </Button>
          <Button type="submit" className="h-touch md:h-10" disabled={pending || selected.size === 0 || !decision.ok || !joinedOn || clashBlocked}>
            {pending ? t("addDialog.saving") : selected.size > 0 ? t("addDialog.submit", { count: selected.size }) : t("addDialog.submitNone")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

function RemoveDialog({ classId, member, today, onDone }: { classId: string; member: RosterMember; today: string; onDone: () => void }) {
  const t = useTranslations("classes.roster");
  const errorMessage = useErrorMessage();
  const ids = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const joinedOn = member.joinedOn ?? today;
  const fallback = joinedOn > today ? joinedOn : today;
  // A left date already set may only move earlier (server rule): default to it when it is sooner.
  const [leftOn, setLeftOn] = useState(member.leftOn !== null && member.leftOn < fallback ? member.leftOn : fallback);
  const [error, setError] = useState<AppError | null>(null);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      let result;
      try {
        result = await removeStudentFromClassAction({ classId, classEnrolmentId: member.id, leftOn });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(t("removeDialog.done", { name: member.fullName }));
      onDone();
      router.refresh();
    });
  }

  const fieldError = error?.fields?.leftOn;
  return (
    <DialogContent className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{t("removeDialog.title", { name: member.fullName })}</DialogTitle>
        <DialogDescription>{t("removeDialog.description", { code: member.studentCode, date: formatDate(joinedOn) })}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${ids}-leftOn`}>{t("removeDialog.leftOn")}</Label>
          <DateInput
            id={`${ids}-leftOn`}
            className="md:w-48"
            required
            min={joinedOn}
            max={member.leftOn ?? undefined}
            value={leftOn}
            onValueChange={(v) => {
              setLeftOn(v);
              setError(null);
            }}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={`${ids}-leftOn-hint${fieldError ? ` ${ids}-leftOn-error` : ""}`}
          />
          <p className="text-xs text-muted-foreground" id={`${ids}-leftOn-hint`}>
            {t("removeDialog.leftOnHint")}
          </p>
          {fieldError && (
            <p className="text-xs text-destructive" id={`${ids}-leftOn-error`}>
              {fieldError === "validation.invalid" ? t("removeDialog.leftOnError") : errorMessage(error)}
            </p>
          )}
        </div>
        {error && !fieldError && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {errorMessage(error)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" className="h-touch md:h-10" onClick={onDone} disabled={pending}>
            {t("removeDialog.cancel")}
          </Button>
          <Button type="submit" variant="destructive" className="h-touch md:h-10" disabled={pending || !leftOn}>
            {pending ? t("removeDialog.saving") : t("removeDialog.submit")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

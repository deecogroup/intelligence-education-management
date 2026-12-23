"use client";

import { PlusIcon, SearchIcon } from "lucide-react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toaster";
import type { ClassRoster } from "@/features/classes/roster";
import type { ClassView } from "@/features/classes/service";
import { summarize } from "@/features/clashes/rules";
import type { ClassClashesDetails, ClashOverrideReasonCode } from "@/features/clashes/types";
import { defaultOfferSelection } from "@/features/waiting-list/rules";
import { MAX_ADD_PER_CALL, MAX_NOTE_LENGTH, type WaitingCandidate, type WaitingEntry, type WaitingList } from "@/features/waiting-list/types";
import type { AppError } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { ClashPanel, type ClashPanelReport } from "../clash-panel";
import { previewClassClashesAction } from "../actions";
import { addToWaitingListAction, confirmClassOpeningAction, searchWaitingCandidatesAction, setWaitingOfferAction, withdrawFromWaitingListAction } from "./actions";
import { AddStudentsDialog } from "./roster-tab";
import { DateInput } from "@/components/ui/date-input";

const ROW_BUTTON = "min-h-touch md:min-h-0";

/** The teachers and rooms the opening dialog offers (the class's branch). */
export type OpeningOptions = { teachers: { id: string; fullName: string }[]; rooms: { id: string; name: string; capacity: number }[] };

function useErrorMessage() {
  const te = useTranslations("errors");
  return (error: AppError) => {
    const values: Record<string, string | number> = { ...(error.meta ?? {}) };
    if (typeof values.date === "string") values.date = formatDate(values.date);
    return te(error.code as never, values as never);
  };
}

/** ISO instant to the local date in the tenant zone (the day an offer was marked). */
const dayOf = (iso: string, timeZone: string) => new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso));

// Class → Danh sách chờ (issue #145 AC1-AC3): the queue of a planned class with positions, how it
// stands against the minimum to open, and for the owner, branch manager and sales: add, withdraw,
// mark offered enrolment; for the owner and branch manager of an unscheduled class: "Xác nhận mở
// lớp". Office screen, a table from md up and cards on phones. Names and codes only, no tuition.
export function WaitingTab({
  cls,
  list,
  roster,
  opening,
  timeZone,
}: {
  cls: ClassView;
  list: WaitingList;
  roster: ClassRoster | null;
  opening: OpeningOptions | null;
  timeZone: string;
}) {
  const t = useTranslations("waitingList");
  const tc = useTranslations("classes");
  const [adding, setAdding] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [withdrawing, setWithdrawing] = useState<WaitingEntry | null>(null);
  const [placing, setPlacing] = useState<WaitingEntry | null>(null);
  const min = list.class.minStudents;

  return (
    <Card data-testid="class-waiting">
      <CardHeader className="flex flex-row flex-wrap items-center justify-between gap-2">
        <div className="flex flex-col gap-1">
          <CardTitle>
            <h2 className="text-base font-semibold">{t("title")}</h2>
          </CardTitle>
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-muted-foreground tabular-nums" data-testid="waiting-count">
              {min !== null ? t("countOfMin", { count: list.waitingCount, min }) : t("count", { count: list.waitingCount })}
            </p>
            {list.minimumReached && (
              <Badge variant="success" data-testid="waiting-minimum-reached">
                {t("minimumReached")}
              </Badge>
            )}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {list.canEdit && (
            <Button type="button" variant={list.canConfirm ? "outline" : "default"} className="h-touch md:h-10" onClick={() => setAdding(true)} data-testid="waiting-add">
              <PlusIcon aria-hidden />
              {t("add")}
            </Button>
          )}
          {list.canConfirm && opening && (
            <Button type="button" className="h-touch md:h-10" onClick={() => setConfirming(true)} data-testid="waiting-confirm-opening">
              {t("confirmOpening")}
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {list.class.unscheduled && (
          <p className="text-sm text-muted-foreground" data-testid="waiting-unscheduled-note">
            {list.canConfirm ? t("unscheduledNoteManager") : t("unscheduledNote")}
          </p>
        )}
        {!list.canEdit && (
          <p className="text-sm text-muted-foreground" data-testid="waiting-note">
            {list.class.status === "planned"
              ? t("readOnly")
              : list.canWithdraw
                ? t("closedNote", { status: tc(`status.${list.class.status}` as never) })
                : t("notPlanned")}
          </p>
        )}
        {list.waiting.length === 0 ? (
          <EmptyState title={t("empty")} description={list.canEdit ? t("emptyBody") : undefined} />
        ) : (
          <EntryList
            entries={list.waiting}
            cls={cls}
            canEdit={list.canEdit}
            canWithdraw={list.canWithdraw}
            canPlace={roster !== null && roster.canEdit && (cls.status === "planned" || cls.status === "open")}
            timeZone={timeZone}
            onWithdraw={setWithdrawing}
            onPlace={setPlacing}
            caption={t("caption")}
          />
        )}
        {list.past.length > 0 && (
          <details className="rounded-md border p-3" data-testid="waiting-past">
            <summary className="flex min-h-touch cursor-pointer items-center text-sm font-medium md:min-h-0">{t("past", { count: list.past.length })}</summary>
            <ul className="mt-3 flex flex-col gap-2">
              {list.past.map((e) => (
                <li key={e.id} className="flex flex-wrap items-center justify-between gap-2 text-sm" data-past-entry={e.studentCode}>
                  <span className="flex flex-col">
                    <span className="font-medium">{e.fullName}</span>
                    <span className="text-xs text-muted-foreground tabular-nums">{e.studentCode}</span>
                  </span>
                  <Badge variant="outline">{t(`status.${e.status}`)}</Badge>
                </li>
              ))}
            </ul>
          </details>
        )}
      </CardContent>
      <Dialog open={adding} onOpenChange={setAdding}>
        {adding && <AddDialog cls={cls} list={list} onDone={() => setAdding(false)} />}
      </Dialog>
      <Dialog open={withdrawing !== null} onOpenChange={(open) => !open && setWithdrawing(null)}>
        {withdrawing && <WithdrawDialog classId={cls.id} entry={withdrawing} onDone={() => setWithdrawing(null)} />}
      </Dialog>
      <Dialog open={placing !== null} onOpenChange={(open) => !open && setPlacing(null)}>
        {placing && roster && placing.enrolmentId && (
          <AddStudentsDialog
            cls={cls}
            roster={roster}
            initial={{ enrolmentId: placing.enrolmentId, studentCode: placing.studentCode, fullName: placing.fullName }}
            onDone={() => setPlacing(null)}
          />
        )}
      </Dialog>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        {confirming && opening && <OpeningDialog cls={cls} list={list} options={opening} onDone={() => setConfirming(false)} />}
      </Dialog>
    </Card>
  );
}

function StudentTag({ status }: { status: WaitingEntry["studentStatus"] }) {
  const t = useTranslations("waitingList.studentStatus");
  return (
    <Badge variant={status === "lead" ? "secondary" : "outline"} data-testid="waiting-student-status" data-status={status}>
      {t(status)}
    </Badge>
  );
}

function EntryList({
  entries,
  cls,
  canEdit,
  canWithdraw,
  canPlace,
  timeZone,
  onWithdraw,
  onPlace,
  caption,
}: {
  entries: WaitingEntry[];
  cls: ClassView;
  canEdit: boolean;
  canWithdraw: boolean;
  canPlace: boolean;
  timeZone: string;
  onWithdraw: (e: WaitingEntry) => void;
  onPlace: (e: WaitingEntry) => void;
  caption: string;
}) {
  const t = useTranslations("waitingList");
  const [pending, startTransition] = useTransition();
  const errorMessage = useErrorMessage();

  function toggleOffer(e: WaitingEntry) {
    startTransition(async () => {
      let result;
      try {
        result = await setWaitingOfferAction({ classId: cls.id, entryIds: [e.id], offered: e.offeredAt === null });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) {
        toast.error(errorMessage(result.error));
        return;
      }
      toast.success(e.offeredAt === null ? t("offer.done", { name: e.fullName }) : t("offer.cleared", { name: e.fullName }));
    });
  }

  const offerText = (e: WaitingEntry) =>
    e.offeredAt
      ? e.offeredByName
        ? t("offer.markWho", { name: e.offeredByName, date: formatDate(dayOf(e.offeredAt, timeZone)) })
        : t("offer.mark", { date: formatDate(dayOf(e.offeredAt, timeZone)) })
      : null;
  const enrolHref = (e: WaitingEntry) => `/staff/students/${e.studentId}/enrol?courseId=${cls.courseId}&startDate=${cls.startDate}`;
  const actions = (e: WaitingEntry, card: boolean) => {
    if (!canEdit && !canWithdraw) return null;
    const size = card ? ROW_BUTTON : undefined;
    const btn = card ? ("default" as const) : ("sm" as const);
    return (
      <div className={`flex flex-wrap gap-2 ${card ? "" : "justify-end"}`}>
        {canEdit && <Button type="button" variant="outline" size={card ? btn : "sm"} className={size} disabled={pending} aria-label={e.offeredAt ? t("offer.clearLabel", { name: e.fullName }) : t("offer.setLabel", { name: e.fullName })} onClick={() => toggleOffer(e)} data-offer-toggle={e.studentCode}>
          {e.offeredAt ? t("offer.clear") : t("offer.set")}
        </Button>}
        {canEdit && e.offeredAt && !e.enrolmentId && (
          <Button asChild variant="outline" size={card ? btn : "sm"} className={size}>
            <Link href={enrolHref(e)} aria-label={t("enrolLabel", { name: e.fullName })} data-enrol-link={e.studentCode}>
              {t("enrol")}
            </Link>
          </Button>
        )}
        {canEdit && e.enrolmentId && canPlace && (
          <Button type="button" variant="outline" size={card ? btn : "sm"} className={size} aria-label={t("placeLabel", { name: e.fullName })} onClick={() => onPlace(e)} data-place={e.studentCode}>
            {t("place")}
          </Button>
        )}
        <Button type="button" variant="outline" size={card ? btn : "sm"} className={size} aria-label={t("withdrawLabel", { name: e.fullName })} onClick={() => onWithdraw(e)} data-withdraw={e.studentCode}>
          {t("withdraw")}
        </Button>
      </div>
    );
  };

  return (
    <>
      <div className="hidden md:block">
        <Table>
          <TableCaption className="sr-only">{caption}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead className="w-14 text-right">{t("position")}</TableHead>
              <TableHead>{t("student")}</TableHead>
              <TableHead>{t("code")}</TableHead>
              <TableHead>{t("addedOn")}</TableHead>
              <TableHead>{t("noteLabel")}</TableHead>
              {(canEdit || canWithdraw) && <TableHead className="text-right">{t("actions")}</TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((e) => (
              <TableRow key={e.id} data-waiting-row={e.studentCode}>
                <TableCell className="text-right tabular-nums" data-testid="waiting-position">
                  {e.position}
                </TableCell>
                <TableCell>
                  <div className="flex flex-col gap-1">
                    <span className="flex flex-wrap items-center gap-2 font-medium">
                      {e.fullName}
                      <StudentTag status={e.studentStatus} />
                    </span>
                    {e.offeredAt && (
                      <Badge variant="warning" className="self-start" data-testid="waiting-offered">
                        {t("offer.badge")}
                      </Badge>
                    )}
                    {offerText(e) && <span className="text-xs text-muted-foreground">{offerText(e)}</span>}
                  </div>
                </TableCell>
                <TableCell className="tabular-nums">{e.studentCode}</TableCell>
                <TableCell className="tabular-nums">{formatDate(dayOf(e.addedAt, timeZone))}</TableCell>
                <TableCell className="max-w-64 break-words">{e.note ?? "—"}</TableCell>
                {(canEdit || canWithdraw) && <TableCell className="text-right">{actions(e, false)}</TableCell>}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 md:hidden" aria-label={caption}>
        {entries.map((e) => (
          <li key={e.id} className="flex flex-col gap-1 rounded-md border p-3 text-sm" data-waiting-card={e.studentCode}>
            <div className="flex items-start justify-between gap-2">
              <span className="font-medium">
                {t("cardTitle", { position: e.position ?? 0, name: e.fullName })}
              </span>
              <StudentTag status={e.studentStatus} />
            </div>
            <span className="tabular-nums text-muted-foreground">{e.studentCode}</span>
            <span className="tabular-nums text-muted-foreground">{t("addedOnValue", { date: formatDate(dayOf(e.addedAt, timeZone)) })}</span>
            {e.note && <span className="break-words">{e.note}</span>}
            {e.offeredAt && (
              <span className="flex flex-col gap-1">
                <Badge variant="warning" className="self-start" data-testid="waiting-offered">
                  {t("offer.badge")}
                </Badge>
                <span className="text-xs text-muted-foreground">{offerText(e)}</span>
              </span>
            )}
            {actions(e, true)}
          </li>
        ))}
      </ul>
    </>
  );
}

function AddDialog({ cls, list, onDone }: { cls: ClassView; list: WaitingList; onDone: () => void }) {
  const t = useTranslations("waitingList.addDialog");
  const errorMessage = useErrorMessage();
  const ids = useId();
  const [pending, startTransition] = useTransition();
  const [q, setQ] = useState("");
  const [search, setSearch] = useState<{ q: string; candidates: WaitingCandidate[]; more: boolean } | null>(null);
  const [searchError, setSearchError] = useState<AppError | null>(null);
  const [selected, setSelected] = useState<Map<string, WaitingCandidate>>(new Map());
  const [note, setNote] = useState("");
  const [error, setError] = useState<AppError | null>(null);
  const [searchRun, setSearchRun] = useState(0);

  useEffect(() => {
    let live = true;
    const timer = setTimeout(async () => {
      let result;
      try {
        result = await searchWaitingCandidatesAction({ classId: cls.id, q });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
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

  function toggle(c: WaitingCandidate, on: boolean) {
    setError(null);
    setSelected((prev) => {
      const next = new Map(prev);
      if (on) next.set(c.studentId, c);
      else next.delete(c.studentId);
      return next;
    });
  }

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      let result;
      try {
        result = await addToWaitingListAction({ classId: cls.id, studentIds: [...selected.keys()], note: note.trim() || undefined });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) {
        setError(result.error);
        // A chosen student was added or placed meanwhile: search again.
        if (["waiting_list.already_waiting", "waiting_list.already_in_class", "waiting_list.student_left"].includes(result.error.code)) {
          setSelected(new Map());
          setSearchRun((n) => n + 1);
        }
        return;
      }
      toast.success(result.data.minimumReached ? t("addedMinimum", { count: result.data.added }) : t("added", { count: result.data.added }));
      onDone();
    });
  }

  const candidates = search?.candidates ?? [];
  const full = selected.size >= MAX_ADD_PER_CALL;
  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="waiting-add-dialog">
      <DialogHeader>
        <DialogTitle>{t("title", { code: cls.code })}</DialogTitle>
        <DialogDescription>{t("description", { count: list.waitingCount })}</DialogDescription>
      </DialogHeader>
      <form className="flex min-w-0 flex-col gap-4" onSubmit={submit} noValidate>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${ids}-q`}>{t("search")}</Label>
          <div className="relative">
            <SearchIcon aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input id={`${ids}-q`} type="search" className="pl-9" value={q} maxLength={100} placeholder={t("searchPlaceholder")} aria-describedby={`${ids}-q-hint`} onChange={(e) => setQ(e.target.value)} />
          </div>
          <p className="text-xs text-muted-foreground" id={`${ids}-q-hint`}>
            {t("searchHint")}
          </p>
        </div>
        <fieldset className="flex min-w-0 flex-col gap-1" aria-busy={search === null || search.q !== q}>
          <legend className="mb-1 text-sm font-medium">{t("list")}</legend>
          {searchError ? (
            <p role="alert" className="text-sm text-destructive">
              {errorMessage(searchError)}
            </p>
          ) : search === null ? (
            <p className="text-sm text-muted-foreground">{t("loading")}</p>
          ) : candidates.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="waiting-candidates-empty">
              {search.q ? t("noneSearch", { q: search.q }) : t("none")}
            </p>
          ) : (
            <ul className="flex max-h-72 flex-col overflow-y-auto rounded-md border" data-testid="waiting-candidates">
              {candidates.map((c) => (
                <li key={c.studentId} className="border-b last:border-b-0">
                  <label className="flex min-h-touch cursor-pointer items-center gap-3 px-3 py-2 text-sm md:min-h-10">
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={selected.has(c.studentId)}
                      disabled={full && !selected.has(c.studentId)}
                      onChange={(e) => toggle(c, e.target.checked)}
                      data-candidate-code={c.studentCode}
                    />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="font-medium">{c.fullName}</span>
                      <span className="text-xs text-muted-foreground tabular-nums">{c.studentCode}</span>
                    </span>
                    <StudentTag status={c.status} />
                  </label>
                </li>
              ))}
            </ul>
          )}
          {search?.more && <p className="text-xs text-muted-foreground">{t("more", { count: candidates.length })}</p>}
          <p className="text-sm tabular-nums" aria-live="polite" data-testid="waiting-selected">
            {full ? t("selectedMax", { count: selected.size, max: MAX_ADD_PER_CALL }) : t("selected", { count: selected.size })}
          </p>
        </fieldset>
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${ids}-note`}>{t("note")}</Label>
          <Textarea id={`${ids}-note`} className="min-h-16" value={note} maxLength={MAX_NOTE_LENGTH} onChange={(e) => setNote(e.target.value)} />
          <p className="text-xs text-muted-foreground">{t("noteHint")}</p>
        </div>
        {error && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {errorMessage(error)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" className="h-touch md:h-10" onClick={onDone} disabled={pending}>
            {t("cancel")}
          </Button>
          <Button type="submit" className="h-touch md:h-10" disabled={pending || selected.size === 0} data-testid="waiting-add-submit">
            {pending ? t("saving") : selected.size > 0 ? t("submit", { count: selected.size }) : t("submitNone")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

function WithdrawDialog({ classId, entry, onDone }: { classId: string; entry: WaitingEntry; onDone: () => void }) {
  const t = useTranslations("waitingList.withdrawDialog");
  const errorMessage = useErrorMessage();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    startTransition(async () => {
      let result;
      try {
        result = await withdrawFromWaitingListAction({ classId, entryId: entry.id, version: entry.version });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) return setError(result.error);
      toast.success(t("done", { name: entry.fullName }));
      onDone();
    });
  }

  return (
    <DialogContent className="sm:max-w-lg">
      <DialogHeader>
        <DialogTitle>{t("title", { name: entry.fullName })}</DialogTitle>
        <DialogDescription>{t("description", { code: entry.studentCode })}</DialogDescription>
      </DialogHeader>
      <form className="flex min-w-0 flex-col gap-4" onSubmit={submit} noValidate>
        {error && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {errorMessage(error)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" className="h-touch md:h-10" onClick={onDone} disabled={pending}>
            {t("cancel")}
          </Button>
          <Button type="submit" variant="destructive" className="h-touch md:h-10" disabled={pending} data-testid="waiting-withdraw-submit">
            {pending ? t("saving") : t("submit")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

// "Xác nhận mở lớp" (AC3): start date, teacher and room of the class; the clash panel of the sessions
// that would be created (the same check as the save, #100); the waiting students to offer enrolment,
// the first ones up to the free places ticked; a warning when the list is below the minimum.
function OpeningDialog({ cls, list, options, onDone }: { cls: ClassView; list: WaitingList; options: OpeningOptions; onDone: () => void }) {
  const t = useTranslations("waitingList.openingDialog");
  const errorMessage = useErrorMessage();
  const ids = useId();
  const [pending, startTransition] = useTransition();
  const [startDate, setStartDate] = useState(cls.startDate);
  const [teacherId, setTeacherId] = useState(cls.teacherId ?? "");
  const [roomId, setRoomId] = useState(cls.roomId ?? "");
  const [offered, setOffered] = useState<Set<string>>(() => new Set(defaultOfferSelection(list.waiting, list.class.maxStudents, list.rosterCount)));
  const [reason, setReason] = useState<ClashOverrideReasonCode | "">("");
  const [reasonError, setReasonError] = useState(false);
  const [error, setError] = useState<AppError | null>(null);
  const min = list.class.minStudents;
  const free = Math.max(0, list.class.maxStudents - list.rosterCount);

  const complete = /^\d{4}-\d{2}-\d{2}$/.test(startDate) && !!teacherId && !!roomId;
  const requestKey = complete ? JSON.stringify([startDate, teacherId, roomId]) : null;
  const [answer, setAnswer] = useState<{ key: string; report: ClashPanelReport | null; error: AppError | null } | null>(null);
  useEffect(() => {
    if (requestKey === null) return;
    let live = true;
    const timer = setTimeout(async () => {
      let next: { key: string; report: ClashPanelReport | null; error: AppError | null } = { key: requestKey, report: null, error: null };
      try {
        // The class has no session, so the sessions its pattern would create are checked like a new class's,
        // with the students already on its roster.
        const result = await previewClassClashesAction({
          classId: cls.id,
          branchId: cls.branchId,
          courseId: cls.courseId,
          startDate,
          slots: cls.slots,
          teacherId,
          roomId,
          maxStudents: cls.maxStudents,
        });
        next = result.ok ? { key: requestKey, report: result.data, error: null } : { key: requestKey, report: null, error: result.error };
      } catch {
        next = { key: requestKey, report: null, error: { code: "internal" } };
      }
      if (live) setAnswer(next);
    }, 400);
    return () => {
      live = false;
      clearTimeout(timer);
    };
    // The request key stands for every input of the question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey]);
  const current = answer && answer.key === requestKey ? answer : null;
  const checking = requestKey !== null && current === null;
  const report = current?.report ?? null;
  const summary = report ? summarize(report.clashes, report.canOverride) : null;
  const clashBlocked = !!summary && (summary.blocked || (summary.needsOverride && !summary.canOverride));
  const needsReason = !!summary && !summary.blocked && summary.needsOverride && summary.canOverride;

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (needsReason && !reason) return setReasonError(true);
    setReasonError(false);
    startTransition(async () => {
      let result;
      try {
        result = await confirmClassOpeningAction({
          classId: cls.id,
          version: cls.version,
          startDate,
          teacherId,
          roomId,
          offerEntryIds: [...offered],
          clashOverride: needsReason && reason ? { reasonCode: reason } : undefined,
        });
      } catch {
        result = { ok: false as const, error: { code: "internal" as const } };
      }
      if (!result.ok) {
        // A refusal for clashes (the preview was stale): show them in the panel.
        const details = result.error.code === "classes.clashes" ? (result.error.details as ClassClashesDetails | undefined) : undefined;
        if (details && requestKey !== null) {
          setAnswer({ key: requestKey, report: { clashes: details.clashes, canOverride: details.canOverride, timeZone: details.timeZone ?? report?.timeZone ?? "Asia/Ho_Chi_Minh", travelBufferMinutes: report?.travelBufferMinutes, sessionCount: report?.sessionCount }, error: null });
        }
        return setError(result.error);
      }
      toast.success(t("done", { sessions: result.data.sessions, offered: result.data.offered }));
      onDone();
    });
  }

  const fieldError = (name: string) => error?.fields?.[name];
  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="opening-dialog">
      <DialogHeader>
        <DialogTitle>{t("title", { code: cls.code })}</DialogTitle>
        <DialogDescription>{t("description")}</DialogDescription>
      </DialogHeader>
      <form className="flex min-w-0 flex-col gap-4" onSubmit={submit} noValidate>
        {min !== null && list.waitingCount < min && (
          <p role="status" className="rounded-md border border-warning bg-warning/10 p-3 text-sm" data-testid="opening-below-minimum">
            {t("belowMinimum", { count: list.waitingCount, min })}
          </p>
        )}
        <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-2">
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor={`${ids}-startDate`}>{t("startDate")}</Label>
            <DateInput id={`${ids}-startDate`} required value={startDate} onValueChange={(v) => { setStartDate(v); setError(null); }} aria-invalid={fieldError("startDate") ? true : undefined} />
            <p className="text-xs text-muted-foreground">{t("startDateHint")}</p>
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor={`${ids}-teacher`}>{t("teacher")}</Label>
            <Select value={teacherId} onValueChange={(v) => { setTeacherId(v); setError(null); }}>
              <SelectTrigger id={`${ids}-teacher`} aria-invalid={fieldError("teacherId") ? true : undefined}>
                <SelectValue placeholder={t("choose")} />
              </SelectTrigger>
              <SelectContent>
                {options.teachers.map((x) => (
                  <SelectItem key={x.id} value={x.id}>
                    {x.fullName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fieldError("teacherId") && <p className="text-xs text-destructive">{errorMessage(error!)}</p>}
          </div>
          <div className="flex min-w-0 flex-col gap-2">
            <Label htmlFor={`${ids}-room`}>{t("room")}</Label>
            <Select value={roomId} onValueChange={(v) => { setRoomId(v); setError(null); }}>
              <SelectTrigger id={`${ids}-room`} aria-invalid={fieldError("roomId") ? true : undefined}>
                <SelectValue placeholder={t("choose")} />
              </SelectTrigger>
              <SelectContent>
                {options.rooms.map((r) => (
                  <SelectItem key={r.id} value={r.id}>
                    {t("roomOption", { name: r.name, count: r.capacity })}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fieldError("roomId") && <p className="text-xs text-destructive">{errorMessage(error!)}</p>}
          </div>
        </div>
        <ClashPanel report={report} checking={checking} reason={reason} onReason={(r) => { setReason(r); setReasonError(false); }} reasonError={reasonError} />
        <fieldset className="flex min-w-0 flex-col gap-1">
          <legend className="mb-1 text-sm font-medium">{t("offerList")}</legend>
          <p className="text-xs text-muted-foreground">{t("offerHint", { free })}</p>
          {list.waiting.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("offerNone")}</p>
          ) : (
            <ul className="flex max-h-60 flex-col overflow-y-auto rounded-md border" data-testid="opening-offers">
              {list.waiting.map((e) => (
                <li key={e.id} className="border-b last:border-b-0">
                  <label className="flex min-h-touch cursor-pointer items-center gap-3 px-3 py-2 text-sm md:min-h-10">
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={offered.has(e.id)}
                      onChange={(ev) =>
                        setOffered((prev) => {
                          const next = new Set(prev);
                          if (ev.target.checked) next.add(e.id);
                          else next.delete(e.id);
                          return next;
                        })
                      }
                      data-offer-code={e.studentCode}
                    />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="font-medium">{t("offerName", { position: e.position ?? 0, name: e.fullName })}</span>
                      <span className="text-xs text-muted-foreground tabular-nums">{e.studentCode}</span>
                    </span>
                    <StudentTag status={e.studentStatus} />
                  </label>
                </li>
              ))}
            </ul>
          )}
          <p className="text-sm tabular-nums" aria-live="polite" data-testid="opening-offered-count">
            {t("offeredCount", { count: offered.size })}
          </p>
          {offered.size > free && (
            <p role="status" className="text-xs text-muted-foreground" data-testid="opening-over-free">
              {t("overFree", { free })}
            </p>
          )}
        </fieldset>
        {error && (!error.fields || Object.keys(error.fields).some((f) => !["startDate", "teacherId", "roomId"].includes(f))) && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid="opening-error">
            {errorMessage(error)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" className="h-touch md:h-10" onClick={onDone} disabled={pending}>
            {t("cancel")}
          </Button>
          <Button type="submit" className="h-touch md:h-10" disabled={pending || !complete || checking || clashBlocked} data-testid="opening-submit">
            {pending ? t("saving") : t("submit")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

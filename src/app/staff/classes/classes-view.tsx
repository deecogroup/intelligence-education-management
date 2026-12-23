"use client";

import { PlusIcon, Trash2Icon } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useId, useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toaster";
import { formatPattern, MAX_SLOTS, slotProblems, type Slot } from "@/features/classes/pattern";
import type { ClassFormOptions, ClassSaved, ClassView } from "@/features/classes/service";
import type { ClassStatus } from "@/db/schema";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { summarize } from "@/features/clashes/rules";
import { mergeCapacityWarning } from "./capacity-warning";
import type { ClassClashesDetails, ClashOverrideReasonCode } from "@/features/clashes/types";
import { ClashPanel, useClashLines, type ClashPanelReport } from "./clash-panel";
import { SessionGuestsResult, SessionGuestsWarning } from "./session-guests-panel";
import type { ClassNoticeField, SessionGuest } from "@/features/classes/session-guests-types";
import { afterClashRefusal, answerFromPreview, previewNoAnswer, noticeUnknown as isNoticeUnknown, type ClassFormAnswer } from "./class-form-state";
import { createClassAction, previewClassClashesAction, updateClassAction } from "./actions";
import { DateInput } from "@/components/ui/date-input";
import { isHhMm } from "@/lib/format/date-time-input";
import { TimeInput } from "@/components/ui/time-input";

type BranchOption = { id: string; name: string };

/** Row buttons: at least 44 x 44 px on phones (cards), compact in the desktop table. */
const ROW_BUTTON = "min-h-touch min-w-touch md:min-h-0 md:min-w-0";
const WEEKDAYS = [1, 2, 3, 4, 5, 6, 7] as const;
const STATUS_VARIANT: Record<ClassStatus, "secondary" | "success" | "outline"> = {
  planned: "secondary",
  open: "success",
  finished: "outline",
  cancelled: "outline",
};

// Class list and form (issue #37). Desktop: a table; below the md breakpoint each class is a
// card. Add and edit buttons exist only where the server says the user plans classes. The class
// code (desktop) and "Xem buổi học" (phone) open the class detail with its sessions (#38).
export function ClassesView({
  classes,
  branches,
  options,
  showBranch,
  showReadOnly = true,
  scheduleLaterEnabled = false,
  nextLevel = null,
}: {
  classes: ClassView[];
  branches: BranchOption[];
  /** Choices per branch where the user may create or edit classes (empty: read-only). */
  options: ClassFormOptions[];
  showBranch: boolean;
  /** The read-only note for staff who cannot plan classes (teachers have their own intro). */
  showReadOnly?: boolean;
  /** "Xếp lịch sau" (#145, FEATURE_WAITING_LISTS): the form offers a class without sessions, teacher and room optional. */
  scheduleLaterEnabled?: boolean;
  /** Next-level proposals (#146, FEATURE_NEXT_LEVEL): the classes that need one and whether the list is filtered to them. Null: not shown. */
  nextLevel?: { dueIds: string[]; active: boolean } | null;
}) {
  const t = useTranslations("classes");
  const [editing, setEditing] = useState<ClassView | "new" | null>(null);
  const order = new Map(branches.map((b, i) => [b.id, i]));
  const branchName = new Map(branches.map((b) => [b.id, b.name]));
  const dueIds = new Set(nextLevel?.dueIds ?? []);
  const sorted = [...classes].filter((c) => !nextLevel?.active || dueIds.has(c.id)).sort((a, b) => (order.get(a.branchId) ?? 0) - (order.get(b.branchId) ?? 0) || a.code.localeCompare(b.code, "vi"));
  const pattern = (c: ClassView) => (c.slots.length ? formatPattern(c.slots, (d) => t(`weekdayShort.${d}` as never)) : "—");
  // Desktop: one weekday group per unbreakable span, so a group never wraps inside itself.
  const patternGroups = (c: ClassView) =>
    pattern(c)
      .split("; ")
      .map((g, i, all) => (
        <span key={i} className="whitespace-nowrap">
          {g}
          {i < all.length - 1 ? "; " : ""}
        </span>
      ));
  const size = (c: ClassView) => {
    const limit = c.roomCapacity !== null ? Math.min(c.maxStudents, c.roomCapacity) : c.maxStudents;
    return t("sizeValue", { count: c.studentCount, max: limit });
  };
  const addButton =
    options.length > 0 ? (
      <Button type="button" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={() => setEditing("new")}>
        {t("add")}
      </Button>
    ) : null;
  const status = (c: ClassView) => (
    <span className="flex flex-wrap items-center gap-1">
      <Badge variant={STATUS_VARIANT[c.status]}>{t(`status.${c.status}`)}</Badge>
      {dueIds.has(c.id) && (
        <Badge variant="warning" data-testid="class-next-level-badge">
          {t("nextLevel.rowBadge")}
        </Badge>
      )}
      {/* #102: sessions a closure re-plan created or put back although they clash. */}
      {c.flaggedSessionCount > 0 && (
        <Badge variant="warning" data-testid="class-flagged-count" aria-label={t("flag.badgeLabel", { count: c.flaggedSessionCount })}>
          {t("flag.badge", { count: c.flaggedSessionCount })}
        </Badge>
      )}
    </span>
  );
  const edit = (c: ClassView) =>
    c.canEdit && (
      <Button type="button" variant="outline" size="sm" className={ROW_BUTTON} aria-label={t("editLabel", { code: c.code })} onClick={() => setEditing(c)}>
        {t("edit")}
      </Button>
    );

  return (
    <div className="flex flex-col gap-4">
      {addButton ? (
        sorted.length > 0 && <div className="flex justify-end">{addButton}</div>
      ) : (
        showReadOnly && (
          <p className="text-sm text-muted-foreground" data-testid="classes-read-only">
            {t("readOnly")}
          </p>
        )
      )}
      {nextLevel && (
        <nav aria-label={t("nextLevel.filterLabel")} className="flex flex-wrap items-center gap-2" data-testid="class-next-level-filter">
          <Link
            href={nextLevel.active ? "/staff/classes" : "/staff/classes?filter=next-level"}
            aria-current={nextLevel.active ? "true" : undefined}
            className={`inline-flex min-h-touch items-center gap-2 rounded-md border px-3 text-sm md:min-h-9 ${nextLevel.active ? "border-primary bg-primary/10 font-medium" : "hover:bg-muted"}`}
          >
            {t("nextLevel.filter")}
            <Badge variant={dueIds.size > 0 ? "warning" : "secondary"} data-testid="class-next-level-count" aria-label={t("nextLevel.countLabel", { count: dueIds.size })}>
              {dueIds.size}
            </Badge>
          </Link>
          {nextLevel.active && (
            <Link href="/staff/classes" className="inline-flex min-h-touch items-center text-sm text-primary underline underline-offset-4 md:min-h-0">
              {t("nextLevel.showAll")}
            </Link>
          )}
        </nav>
      )}
      {sorted.length === 0 ? (
        nextLevel?.active ? (
          <EmptyState title={t("nextLevel.emptyTitle")} description={t("nextLevel.emptyBody")} />
        ) : (
          <EmptyState title={t("empty.title")} description={addButton ? t("empty.body") : undefined} action={addButton} />
        )
      ) : (
        <>
          <div className="hidden md:block">
            <Table>
              <TableCaption className="sr-only">{t("table.caption")}</TableCaption>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("table.class")}</TableHead>
                  {showBranch && <TableHead>{t("table.branch")}</TableHead>}
                  <TableHead>{t("table.course")}</TableHead>
                  <TableHead>{t("table.teacher")}</TableHead>
                  <TableHead>{t("table.room")}</TableHead>
                  <TableHead>{t("table.pattern")}</TableHead>
                  <TableHead>{t("table.startDate")}</TableHead>
                  <TableHead className="text-right">{t("table.size")}</TableHead>
                  <TableHead>{t("table.status")}</TableHead>
                  <TableHead>
                    <span className="sr-only">{t("edit")}</span>
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {sorted.map((c) => (
                  <TableRow key={c.id} data-class={c.code}>
                    <TableCell>
                      <Link href={`/staff/classes/${c.id}`} className="whitespace-nowrap font-medium text-primary underline-offset-4 hover:underline" aria-label={t("viewLabel", { code: c.code })}>
                        {c.code}
                      </Link>
                      <div className="text-xs text-muted-foreground">{c.name}</div>
                    </TableCell>
                    {showBranch && <TableCell>{branchName.get(c.branchId) ?? "—"}</TableCell>}
                    <TableCell>{c.courseName}</TableCell>
                    <TableCell>{c.teacherName ?? (c.unscheduled ? <UnscheduledText /> : "—")}</TableCell>
                    <TableCell>{c.roomName ?? (c.unscheduled ? <UnscheduledText /> : "—")}</TableCell>
                    <TableCell className="tabular-nums">{patternGroups(c)}</TableCell>
                    <TableCell className="tabular-nums">{formatDate(c.startDate)}</TableCell>
                    <TableCell className="text-right tabular-nums">{size(c)}</TableCell>
                    <TableCell>{status(c)}</TableCell>
                    <TableCell className="text-right">{edit(c)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          <ul className="flex flex-col gap-3 md:hidden" aria-label={t("table.caption")}>
            {sorted.map((c) => (
              <li key={c.id} className="flex flex-col gap-1 rounded-md border p-3 text-sm" data-class-card={c.code}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="font-medium">{c.code}</div>
                    <div className="text-muted-foreground">{c.name}</div>
                  </div>
                  {status(c)}
                </div>
                <span>{[showBranch ? branchName.get(c.branchId) : null, c.courseName].filter(Boolean).join(" · ")}</span>
                <span className="tabular-nums">{pattern(c)}</span>
                <span className="text-muted-foreground">
                  {t("card.teacherRoom", {
                    teacher: c.teacherName ?? (c.unscheduled ? t("unscheduled") : "—"),
                    room: c.roomName ?? (c.unscheduled ? t("unscheduled") : "—"),
                  })}
                </span>
                <span className="text-muted-foreground tabular-nums">
                  {t("card.startSize", { date: formatDate(c.startDate), size: size(c) })}
                </span>
                <div className="flex gap-2 pt-1">
                  <Button asChild variant="outline" size="sm" className={ROW_BUTTON}>
                    <Link href={`/staff/classes/${c.id}`} aria-label={t("viewLabel", { code: c.code })}>
                      {t("view")}
                    </Link>
                  </Button>
                  {edit(c)}
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        {editing !== null && (
          <ClassForm
            key={editing === "new" ? "new" : editing.id}
            cls={editing === "new" ? null : editing}
            options={options}
            branchName={branchName}
            scheduleLaterEnabled={scheduleLaterEnabled}
            onDone={() => setEditing(null)}
          />
        )}
      </Dialog>
    </div>
  );
}

/** "Chưa xếp lịch" in a teacher or room cell of a class without sessions (#145). */
function UnscheduledText() {
  const t = useTranslations("classes");
  return <span className="text-muted-foreground">{t("unscheduled")}</span>;
}

function useErrorText() {
  const t = useTranslations("classes");
  const te = useTranslations("errors");
  return (field: string, code: string, values?: Record<string, number>) => {
    // Field-specific wording for the generic validation code (copy guidelines: errors).
    if (code === "validation.invalid") {
      if (field === "code") return t("form.codeError");
      if (field === "name") return t("form.nameError");
      if (field === "startDate") return t("form.startDateError");
      if (field === "maxStudents") return t("form.maxError");
      if (field === "minStudents") return t("form.minError");
      if (field.startsWith("slots.")) return t("form.slotError");
      if (["branchId", "courseId", "teacherId", "roomId"].includes(field)) return t("form.chooseError");
    }
    return te(code as never, values as never);
  };
}

type SlotDraft = Slot & { key: number };

function ClassForm({
  cls,
  options,
  branchName,
  scheduleLaterEnabled,
  onDone,
}: {
  cls: ClassView | null;
  options: ClassFormOptions[];
  branchName: Map<string, string>;
  scheduleLaterEnabled: boolean;
  onDone: () => void;
}) {
  const t = useTranslations("classes");
  const errorText = useErrorText();
  const ids = useId();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [branchId, setBranchId] = useState(cls?.branchId ?? options[0]?.branchId ?? "");
  const opts = options.find((o) => o.branchId === branchId);
  const [courseId, setCourseId] = useState(cls?.courseId ?? "");
  const [teacherId, setTeacherId] = useState(cls?.teacherId ?? "");
  const [roomId, setRoomId] = useState(cls?.roomId ?? "");
  const [maxStudents, setMaxStudents] = useState(cls ? String(cls.maxStudents) : "");
  const [status, setStatus] = useState<ClassStatus>(cls?.status ?? "planned");
  // #145: "Xếp lịch sau": a planned class without sessions; teacher and room optional, nothing checked or generated.
  const [scheduleLater, setScheduleLater] = useState(false);
  const later = cls ? cls.unscheduled : scheduleLater;
  const [nextKey, setNextKey] = useState(1);
  const [slots, setSlots] = useState<SlotDraft[]>(
    cls?.slots.length ? cls.slots.map((s, i) => ({ ...s, key: -1 - i })) : [{ weekday: 1, startTime: "", endTime: "", key: 0 }],
  );
  const [error, setError] = useState<AppError | null>(null);
  // Issue #100: the clash panel (checked while the user edits, and again by the save).
  const [startDate, setStartDate] = useState(cls?.startDate ?? "");
  const [reason, setReason] = useState<ClashOverrideReasonCode | "">("");
  const [reasonError, setReasonError] = useState(false);
  // The slots as last submitted: the server's slot errors index into these.
  const [submittedSlots, setSubmittedSlots] = useState<Slot[]>([]);
  const locked = cls?.hasTaughtSessions ?? false;

  // An edited class keeps its teacher and room even when they are no longer offered (inactive).
  const teachers = [...(opts?.teachers ?? [])];
  if (cls?.teacherId && cls.teacherName && !teachers.some((x) => x.id === cls.teacherId)) teachers.unshift({ id: cls.teacherId, fullName: cls.teacherName });
  const rooms = [...(opts?.rooms ?? [])];
  if (cls?.roomId && cls.roomName && !rooms.some((x) => x.id === cls.roomId)) rooms.unshift({ id: cls.roomId, name: cls.roomName, capacity: cls.roomCapacity ?? 0 });
  const room = rooms.find((r) => r.id === roomId);
  const max = /^\s*\d+\s*$/.test(maxStudents) ? Number(maxStudents) : null;
  const overRoom = room && max !== null && max > room.capacity;

  // AC2: when the pattern, dates, teacher or room change, ask the server what saving would find
  // (debounced). The answer is kept with the question it answers, so an answer to an older
  // question is never shown as current and "checking" is simply "no answer to this question yet".
  const complete =
    !later && /^\d{4}-\d{2}-\d{2}$/.test(startDate) && !!teacherId && !!roomId && (!!cls || (!!branchId && !!courseId)) && slots.every((x) => isHhMm(x.startTime) && isHhMm(x.endTime));
  const requestKey = complete ? JSON.stringify([cls?.id ?? null, branchId, courseId, startDate, teacherId, roomId, maxStudents, slots.map((x) => [x.weekday, x.startTime, x.endTime])]) : null;
  const [answer, setAnswer] = useState<ClassFormAnswer<ClashPanelReport> | null>(null);
  // #399: the box "Thông báo cho phụ huynh/học viên": null until staff touch it (then the center's default applies).
  const [notifyChoice, setNotifyChoice] = useState<boolean | null>(null);
  // Bumped by "Thử lại" so a failed preview runs again for the same inputs.
  const [retryTick, setRetryTick] = useState(0);
  // After a save that undid bookings: the dialog stays open and lists who to contact.
  const [savedGuests, setSavedGuests] = useState<{ guests: SessionGuest[]; message: string } | null>(null);
  useEffect(() => {
    if (requestKey === null) return;
    let current = true;
    const timer = setTimeout(async () => {
      const slotsInput = slots.map(({ weekday, startTime, endTime }) => ({ weekday, startTime, endTime }));
      const common = { startDate, slots: slotsInput, teacherId, roomId, maxStudents };
      let next: ClassFormAnswer<ClashPanelReport>;
      try {
        const result = await previewClassClashesAction(cls ? { id: cls.id, ...common } : { branchId, courseId, ...common });
        next = answerFromPreview(requestKey, slotsInput, result);
      } catch {
        next = answerFromPreview(requestKey, slotsInput, null);
      }
      if (current) setAnswer(next);
    }, 400);
    return () => {
      current = false;
      clearTimeout(timer);
    };
    // The request key stands for every input of the question.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestKey, retryTick]);
  const checking = requestKey !== null && answer?.key !== requestKey;
  const clashReport = requestKey === null ? null : (answer?.report ?? null);
  const clashLines = useClashLines(clashReport?.timeZone, clashReport?.travelBufferMinutes);
  // #553: the form's "maximum above the room" warning and the server's "roster already over the room, room kept" warning
  // (defaults row 24) are one message when both apply; the blocking refusal for a changed room stays in the panel.
  const { keptOverCount, panelReport } = mergeCapacityWarning(Boolean(overRoom), clashReport);
  const clashSummary = clashReport ? summarize(clashReport.clashes, clashReport.canOverride) : null;
  // #399: the tick box shows only for an edit that changes what families are told about; blocked: shown off, with the reason.
  const notice = cls && requestKey !== null && answer?.key === requestKey ? (answer.notice ?? null) : null;
  // #399: an edit that changes teacher, room, timetable or start date is saved only once the preview has answered,
  // so the families box is known (never a silent "do not notify").
  const noticeEdit =
    !!cls &&
    (teacherId !== (cls.teacherId ?? "") ||
      roomId !== (cls.roomId ?? "") ||
      startDate !== (cls.startDate ?? "") ||
      JSON.stringify(slots.map((x) => [x.weekday, x.startTime, x.endTime])) !== JSON.stringify(cls.slots.map((x) => [x.weekday, x.startTime, x.endTime])));
  const currentAnswer = requestKey !== null && !checking ? answer : null;
  // A refusal of the question itself (overlapping slots, a locked schedule...) is shown on its fields and fixed by editing;
  // only no answer at all (thrown or internal) offers the retry.
  const previewFailed = previewNoAnswer(currentAnswer);
  const previewRefusal = currentAnswer?.refusal ?? null;
  const noticeUnknown = isNoticeUnknown({ edit: !!cls, changed: noticeEdit, hasQuestion: requestKey !== null, checking, failed: previewFailed || !!previewRefusal });
  const showNotice = !!notice && notice.changes.length > 0;
  const notify = showNotice && notice.available ? (notifyChoice ?? notice.defaultOn) : false;
  const guests = requestKey !== null && answer?.key === requestKey ? (answer.guests ?? []) : [];

  const shownError = previewRefusal ?? error;
  const fieldError = (field: string) => shownError?.fields?.[field];
  // "Overlaps slot {n}": the earlier slot (1-based) the refused slot overlaps.
  const overlaps = slotProblems(previewRefusal ? (currentAnswer?.slots ?? []) : submittedSlots).flatMap((p) => (p.code === "classes.slots_overlap" ? [p] : []));
  const errorValues = (field: string, code: string) => {
    if (code !== "classes.slots_overlap") return undefined;
    const p = overlaps.find((x) => `slots.${x.index}` === field) ?? overlaps[0];
    return { n: (p?.other ?? 0) + 1 };
  };
  const errorMessage = (field: string, code: string) => errorText(field, code, errorValues(field, code));
  const shown = new Set([
    "code",
    "name",
    "startDate",
    "slots",
    "teacherId",
    "roomId",
    "maxStudents",
    "minStudents",
    ...slots.map((_, i) => `slots.${i}`),
    ...(cls ? ["status"] : ["courseId", ...(options.length > 1 ? ["branchId"] : [])]),
  ]);
  const generalError = shownError && (!shownError.fields || Object.keys(shownError.fields).some((f) => !shown.has(f)));

  function changeBranch(next: string) {
    setBranchId(next);
    setCourseId("");
    setTeacherId("");
    setRoomId("");
  }
  const setSlot = (key: number, patch: Partial<Slot>) => setSlots((xs) => xs.map((s) => (s.key === key ? { ...s, ...patch } : s)));

  function submit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const input = {
      code: String(form.get("code") ?? ""),
      name: String(form.get("name") ?? ""),
      // Never a silent fallback to the old date: an empty date is refused by the server.
      startDate,
      slots: slots.map(({ weekday, startTime, endTime }) => ({ weekday, startTime, endTime })),
      teacherId,
      roomId,
      maxStudents,
      minStudents: String(form.get("minStudents") ?? ""),
    };
    if (noticeUnknown) return;
    const clashesApply = !later && !!clashSummary;
    const needsReason = clashesApply && !!clashSummary?.needsOverride && !clashSummary.blocked && clashSummary.canOverride;
    if (needsReason && !reason) {
      setReasonError(true);
      return;
    }
    setReasonError(false);
    const clashOverride = needsReason && reason ? { reasonCode: reason } : undefined;
    setError(null);
    setSubmittedSlots(input.slots);
    startTransition(async () => {
      let result: Result<ClassSaved>;
      try {
        result = cls
          ? await updateClassAction({ ...input, id: cls.id, version: cls.version, status, clashOverride, notifyFamilies: notify })
          : await createClassAction({ ...input, branchId, courseId, clashOverride, ...(scheduleLater ? { scheduleLater: true } : {}) });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        // A refusal for clashes (another planner got there first, or the preview was stale): show them.
        const details = result.error.code === "classes.clashes" ? (result.error.details as ClassClashesDetails | undefined) : undefined;
        if (details && requestKey !== null) {
          // Keep the notice and guests of the current answer: the box stays, and a second save sends its real state.
          setAnswer((prev) =>
            afterClashRefusal(prev, requestKey, {
              clashes: details.clashes,
              canOverride: details.canOverride,
              timeZone: details.timeZone ?? clashReport?.timeZone ?? "Asia/Ho_Chi_Minh",
              travelBufferMinutes: clashReport?.travelBufferMinutes,
              sessionCount: clashReport?.sessionCount,
            }),
          );
        }
        return setError(result.error);
      }
      const familiesText = result.data.familiesNotified === true ? t("form.savedNotified") : result.data.familiesNotified === false ? t("form.savedNotNotified") : t("form.saved");
      const warnings = result.data.clashWarnings ?? [];
      if (warnings.length > 0) {
        const lines = clashLines.lines(warnings);
        const shown = lines.slice(0, 5).map((l) => (l.count > 1 ? `${l.text} (${clashLines.dates(l)})` : `${clashLines.when(l.clash)}: ${l.text}`));
        if (lines.length > shown.length) shown.push(t("form.savedWithWarningsMore", { count: lines.length - shown.length }));
        toast.warning(t("form.savedWithWarnings", { count: lines.length }), {
          description: [...(familiesText === t("form.saved") ? [] : [familiesText]), ...shown].join("\n"),
          duration: 15000,
          style: { whiteSpace: "pre-line" },
        });
      } else toast.success(familiesText);
      router.refresh();
      // Bookings were undone: staff must call these families, so the dialog shows who.
      if (result.data.guests.length > 0) return setSavedGuests({ guests: result.data.guests, message: t("form.savedTitle") });
      onDone();
    });
  }

  const field = (name: string, label: string, input: React.ReactNode, hint?: React.ReactNode) => (
    <div className="flex flex-col gap-2">
      <Label htmlFor={`${ids}-${name}`}>{label}</Label>
      {input}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      {fieldError(name) && (
        <p className="text-xs text-destructive" id={`${ids}-${name}-error`}>
          {errorMessage(name, fieldError(name)!)}
        </p>
      )}
    </div>
  );
  const invalid = (name: string) => (fieldError(name) ? { "aria-invalid": true, "aria-describedby": `${ids}-${name}-error` } : {});
  const choose = (name: string, value: string, onChange: (v: string) => void, items: { id: string; label: string }[], placeholder: string) => (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger id={`${ids}-${name}`} {...invalid(name)}>
        <SelectValue placeholder={placeholder} />
      </SelectTrigger>
      <SelectContent>
        {items.map((i) => (
          <SelectItem key={i.id} value={i.id}>
            {i.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );

  if (savedGuests) {
    return (
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" data-testid="class-saved-result">
        <DialogHeader>
          <DialogTitle>{savedGuests.message}</DialogTitle>
          <DialogDescription className="sr-only">{savedGuests.message}</DialogDescription>
        </DialogHeader>
        <SessionGuestsResult guests={savedGuests.guests} />
        <DialogFooter>
          <Button type="button" onClick={onDone}>
            {t("form.savedClose")}
          </Button>
        </DialogFooter>
      </DialogContent>
    );
  }

  return (
    <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>{cls ? t("form.editTitle", { code: cls.code }) : t("form.addTitle")}</DialogTitle>
        <DialogDescription>{t("form.description")}</DialogDescription>
      </DialogHeader>
      <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
        <div className="grid gap-4 md:grid-cols-2">
          {cls ? (
            <p className="text-sm text-muted-foreground md:col-span-2">
              {t("form.fixedValue", { branch: branchName.get(cls.branchId) ?? "—", course: cls.courseName })}
            </p>
          ) : (
            <>
              {options.length > 1 &&
                field(
                  "branchId",
                  t("form.branch"),
                  choose("branchId", branchId, changeBranch, options.map((o) => ({ id: o.branchId, label: branchName.get(o.branchId) ?? "—" })), t("form.choose")),
                )}
              {field(
                "courseId",
                t("form.course"),
                choose("courseId", courseId, setCourseId, (opts?.courses ?? []).map((c) => ({ id: c.id, label: c.name })), t("form.choose")),
                opts?.courses.length ? t("form.courseHint") : t("form.noCourses"),
              )}
            </>
          )}
          {field(
            "code",
            t("form.code"),
            <Input id={`${ids}-code`} name="code" required maxLength={30} defaultValue={cls?.code} {...invalid("code")} />,
            t.rich("form.codeHint", { example: (chunks) => <span className="whitespace-nowrap">{chunks}</span> }),
          )}
          {field("name", t("form.name"), <Input id={`${ids}-name`} name="name" required maxLength={120} defaultValue={cls?.name} {...invalid("name")} />)}
          {field(
            "startDate",
            later ? t("form.plannedStartDate") : t("form.startDate"),
            <DateInput id={`${ids}-startDate`} name="startDate" required disabled={locked} value={startDate} onValueChange={(v) => setStartDate(v)} {...invalid("startDate")} />,
            cls ? (locked ? t("form.patternLocked") : t("form.lockNote")) : undefined,
          )}
        </div>

        {!cls && scheduleLaterEnabled && (
          <label className="flex min-h-touch cursor-pointer items-start gap-3 rounded-md border p-3 text-sm md:min-h-0" data-testid="schedule-later">
            <input type="checkbox" className="mt-0.5 size-4 accent-primary" checked={scheduleLater} onChange={(e) => {
                setScheduleLater(e.target.checked);
                setError(null); // errors shown for a required teacher or room no longer apply
              }} />
            <span className="flex flex-col gap-1">
              <span className="font-medium">{t("form.scheduleLater")}</span>
              <span className="text-xs text-muted-foreground">{t("form.scheduleLaterHint")}</span>
            </span>
          </label>
        )}
        <fieldset className="flex flex-col gap-3 rounded-md border p-3" aria-describedby={`${ids}-slots-hint`}>
          <legend className="px-1 text-sm font-medium">{t("form.pattern")}</legend>
          <p id={`${ids}-slots-hint`} className="text-xs text-muted-foreground">
            {locked ? t("form.patternLocked") : t("form.patternHint")}
          </p>
          {slots.map((s, i) => {
            const key = `slots.${i}`;
            const n = i + 1;
            return (
              <div
                key={s.key}
                role="group"
                aria-labelledby={`${ids}-${key}-heading`}
                className={`grid grid-cols-2 items-end gap-2 md:grid-cols-[1fr_1fr_1fr_auto]${i > 0 ? " border-t pt-3 md:border-t-0 md:pt-0" : ""}`}
              >
                <p id={`${ids}-${key}-heading`} className="col-span-2 text-sm font-medium md:sr-only">
                  {t("form.slot", { n })}
                </p>
                <div className="col-span-2 flex flex-col gap-1 md:col-span-1">
                  <Label htmlFor={`${ids}-${key}-weekday`}>{t("form.weekday")}</Label>
                  <Select value={String(s.weekday)} onValueChange={(v) => setSlot(s.key, { weekday: Number(v) })} disabled={locked}>
                    <SelectTrigger id={`${ids}-${key}-weekday`} {...invalid(key)}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {WEEKDAYS.map((d) => (
                        <SelectItem key={d} value={String(d)}>
                          {t(`weekday.${d}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor={`${ids}-${key}-start`}>{t("form.startTime")}</Label>
                  <TimeInput
                    id={`${ids}-${key}-start`}
                    value={s.startTime}
                    disabled={locked}
                    onValueChange={(v) => setSlot(s.key, { startTime: v })}
                    {...invalid(key)}
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <Label htmlFor={`${ids}-${key}-end`}>{t("form.endTime")}</Label>
                  <TimeInput
                    id={`${ids}-${key}-end`}
                    value={s.endTime}
                    disabled={locked}
                    onValueChange={(v) => setSlot(s.key, { endTime: v })}
                    {...invalid(key)}
                  />
                </div>
                {!locked && slots.length > 1 && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="col-span-2 min-h-touch w-full md:col-span-1 md:w-10"
                    aria-label={t("form.removeSlot", { n })}
                    onClick={() => setSlots((xs) => xs.filter((x) => x.key !== s.key))}
                  >
                    <Trash2Icon aria-hidden />
                    <span className="md:sr-only">{t("form.removeSlotShort")}</span>
                  </Button>
                )}
                {fieldError(key) && (
                  <p className="col-span-2 text-xs text-destructive md:col-span-4" id={`${ids}-${key}-error`}>
                    {errorMessage(key, fieldError(key)!)}
                  </p>
                )}
              </div>
            );
          })}
          {fieldError("slots") && <p className="text-xs text-destructive">{errorMessage("slots", fieldError("slots")!)}</p>}
          {!locked && slots.length < MAX_SLOTS && (
            <Button
              type="button"
              variant="outline"
              className="min-h-touch self-start md:min-h-0"
              onClick={() => {
                const last = slots[slots.length - 1];
                setSlots((xs) => [...xs, { weekday: last ? Math.min(7, last.weekday + 2) : 1, startTime: last?.startTime ?? "", endTime: last?.endTime ?? "", key: nextKey }]);
                setNextKey((k) => k + 1);
              }}
            >
              <PlusIcon aria-hidden />
              {t("form.addSlot")}
            </Button>
          )}
        </fieldset>

        <div className="grid gap-4 md:grid-cols-2">
          {field(
            "teacherId",
            later ? t("form.teacherOptional") : t("form.teacher"),
            choose("teacherId", teacherId, setTeacherId, teachers.map((x) => ({ id: x.id, label: x.fullName })), later ? t("form.chooseLater") : t("form.choose")),
            later ? t("form.laterHint") : teachers.length ? t("form.teacherHint") : t("form.noTeachers"),
          )}
          {field(
            "roomId",
            later ? t("form.roomOptional") : t("form.room"),
            choose("roomId", roomId, setRoomId, rooms.map((r) => ({ id: r.id, label: t("form.roomOption", { name: r.name, count: r.capacity }) })), later ? t("form.chooseLater") : t("form.choose")),
            rooms.length || later ? undefined : t("form.noRooms"),
          )}
          {field(
            "maxStudents",
            t("form.max"),
            <Input
              id={`${ids}-maxStudents`}
              name="maxStudents"
              type="number"
              inputMode="numeric"
              min={1}
              max={500}
              step={1}
              required
              value={maxStudents}
              onChange={(e) => setMaxStudents(e.target.value)}
              {...invalid("maxStudents")}
            />,
          )}
          {field(
            "minStudents",
            t("form.min"),
            <Input
              id={`${ids}-minStudents`}
              name="minStudents"
              type="number"
              inputMode="numeric"
              min={1}
              max={500}
              step={1}
              defaultValue={cls?.minStudents ?? ""}
              {...invalid("minStudents")}
            />,
            t("form.minHint"),
          )}
        </div>
        {overRoom && (
          <p role="status" className="rounded-md border border-warning bg-warning/10 p-3 text-sm" data-testid={keptOverCount !== null ? "class-capacity-merged" : "class-over-room"}>
            {keptOverCount !== null ? t("form.overRoomMerged", { name: room.name, room: room.capacity, max: max ?? 0, count: keptOverCount }) : t("form.overRoom", { count: room.capacity })}
          </p>
        )}
        <ClashPanel failed={previewFailed} report={panelReport} checking={checking} reason={reason} onReason={(r) => { setReason(r); setReasonError(false); }} reasonError={reasonError} />
        {noticeEdit && previewFailed && (
          <div role="alert" className="flex flex-col gap-2 rounded-md border border-warning bg-warning/10 p-3 text-sm" data-testid="class-preview-failed">
            <p>{t("form.previewRetryText")}</p>
            <Button type="button" variant="outline" size="sm" className="self-start" onClick={() => { setAnswer(null); setRetryTick((n) => n + 1); }}>
              {t("form.previewRetry")}
            </Button>
          </div>
        )}
        {guests.length > 0 && <SessionGuestsWarning guests={guests} action="regenerate" />}
        {showNotice && (
          <section className="flex flex-col gap-2 rounded-md border p-3" aria-labelledby={`${ids}-notify-title`} data-testid="class-notice-box">
            <h3 id={`${ids}-notify-title`} className="text-sm font-medium">
              {t("form.notifyTitle")}
            </h3>
            <label className="flex min-h-touch cursor-pointer items-start gap-3 text-sm md:min-h-0">
              <input
                type="checkbox"
                className="mt-0.5 size-5 shrink-0 accent-primary md:size-4"
                checked={notify}
                disabled={!notice.available}
                onChange={(e) => setNotifyChoice(e.target.checked)}
                data-testid="class-notify-families"
              />
              <span>{t("form.notifyLabel")}</span>
            </label>
            {notice.available ? (
              <>
                <p className="text-xs text-muted-foreground">
                  {t("form.notifyBody", {
                    changes: new Intl.ListFormat("vi", { type: "conjunction" }).format(notice.changes.map((c: ClassNoticeField) => t(`form.notifyChange.${c}`))),
                    count: notice.studentCount,
                    consented: notice.consentedCount,
                  })}
                </p>
                {!notice.defaultOn && notice.changes.includes("teacherId") && (
                  <p role="note" className="text-xs text-muted-foreground">
                    {t("form.notifyTeacherHint")}
                  </p>
                )}
              </>
            ) : (
              <p className="text-xs text-muted-foreground" data-testid="class-notify-blocked">
                {notice.blocked ? t(`form.notifyBlocked.${notice.blocked}`) : null}
              </p>
            )}
          </section>
        )}
        {cls && (
          <div className="grid gap-4 md:grid-cols-2">
            {cls.status === "planned" || cls.status === "open"
              ? field(
                  "status",
                  t("form.status"),
                  <Select value={status} onValueChange={(v) => setStatus(v as ClassStatus)}>
                    <SelectTrigger id={`${ids}-status`} {...invalid("status")}>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(locked && cls.status === "open" ? (["open"] as const) : cls.unscheduled ? (["planned"] as const) : (["planned", "open"] as const)).map((s) => (
                        <SelectItem key={s} value={s}>
                          {t(`status.${s}`)}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>,
                  cls.unscheduled ? t("form.statusUnscheduledHint") : t("form.statusHint"),
                )
              : field("status", t("form.status"), <p className="text-sm">{t(`status.${cls.status}`)}</p>)}
            <div className="flex flex-col gap-2">
              <span className="text-sm font-medium">{t("form.plannedEnd")}</span>
              <p className="text-sm">{cls.plannedEndDate ? formatDate(cls.plannedEndDate) : t("form.plannedEndEmpty")}</p>
            </div>
          </div>
        )}
        {cls && !later && (teacherId !== (cls.teacherId ?? "") || roomId !== (cls.roomId ?? "")) && <p className="text-xs text-muted-foreground">{t("form.futureSessions")}</p>}
        {shownError && generalError && (
          <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
            {errorMessage("form", shownError.code)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onDone} disabled={pending}>
            {t("form.cancel")}
          </Button>
          <Button type="submit" disabled={pending || noticeUnknown || !!clashSummary?.blocked || (!!clashSummary?.needsOverride && !clashSummary.canOverride)}>
            {pending ? t("form.saving") : t("form.save")}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

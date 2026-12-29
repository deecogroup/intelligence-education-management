"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ImportSlot, Problem, RowAction } from "@/features/import/check";
import type { ImportCorrections } from "@/features/import/corrections";
import { describeProblem } from "@/features/import/problem-text";
import type { RowView } from "@/features/import/service";
import { slotsFromEditor } from "@/features/import/slot-input";
import { formatDate } from "@/lib/format/date";

// Rows of the check step for the teacher, room and class files (#177, ADR 0022): cards, not table rows, so
// the choices (which teacher, which weekly slots, schedule later) have room at 375 px and at 1280 px.

/** What a row choice sends to PUT /api/import/jobs/[jobId]/rows/[rowNumber]. */
export type ChooseBody = { action: RowAction; teacherId?: string; corrections?: ImportCorrections };
export type Choose = (rowNumber: number, body: ChooseBody) => Promise<void>;

const RESULT_BADGE = { ready: "success", warning: "warning", error: "destructive" } as const;
const NONE = "__none";

type Common = { row: RowView; kind: "teachers" | "rooms" | "classes"; choose: Choose; busy: boolean; branchName: (id: string) => string };

function useDescribe(kind: Common["kind"], branchName: (id: string) => string) {
  const t = useTranslations("import");
  const text = (key: string, values?: Record<string, string | number>) => t(key as never, values as never);
  return (p: Problem) => describeProblem(text, p, branchName, kind);
}

function ProblemList({ row, kind, branchName }: Pick<Common, "row" | "kind" | "branchName">) {
  const describe = useDescribe(kind, branchName);
  // Problems of level "info" (a room or class that already exists) still tell staff why a row is skipped.
  if (row.problems.length === 0) return null;
  return (
    <ul className="flex list-disc flex-col gap-1 pl-4 text-sm break-words">
      {row.problems.map((p, i) => (
        <li key={i}>{describe(p)}</li>
      ))}
    </ul>
  );
}

function Frame({ row, className, children }: { row: RowView; className?: string; children: React.ReactNode }) {
  return (
    <div
      role="row"
      data-row={row.rowNumber}
      className={`flex flex-col gap-2 rounded-md border bg-card p-3 text-sm ${row.result === "error" ? "border-destructive/50" : ""} ${className ?? ""}`}
    >
      {children}
    </div>
  );
}

function Head({ row, title, sub, badge }: { row: RowView; title: string; sub?: string; badge?: React.ReactNode }) {
  const t = useTranslations("import");
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex min-w-0 flex-col">
        <strong className="break-words">
          <span className="font-normal text-muted-foreground">{t("check.table.row")} {row.rowNumber} · </span>
          {title}
        </strong>
        {sub ? <span className="text-xs text-muted-foreground break-words">{sub}</span> : null}
      </div>
      {badge ?? <Badge variant={RESULT_BADGE[row.result]}>{t(`check.result.${row.result}`)}</Badge>}
    </div>
  );
}

/** The select of what happens to a row. `labels`: the words for create / skip (a class says "Nhập"). */
function ActionSelect({
  row,
  labels,
  choose,
  busy,
  extra,
}: {
  row: RowView;
  labels: { create: string; skip: string; none: string };
  choose: Choose;
  busy: boolean;
  extra?: { value: string; label: string }[];
}) {
  const t = useTranslations("import");
  const ids = useId();
  const value = row.action ?? NONE;
  const link = extra?.find((e) => row.action === "link" && e.value === `link:${row.teacherId}`)?.value;
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={`${ids}-a`} className="sr-only">
        {t("check.action.label", { row: row.rowNumber })}
      </Label>
      <Select
        value={link ?? value}
        disabled={busy}
        onValueChange={(v) => {
          if (v === NONE) return;
          if (v.startsWith("link:")) return void choose(row.rowNumber, { action: "link", teacherId: v.slice(5) });
          void choose(row.rowNumber, { action: v as RowAction });
        }}
      >
        <SelectTrigger id={`${ids}-a`} aria-label={t("check.action.label", { row: row.rowNumber })}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {row.action === null && (
            <SelectItem value={NONE} disabled>
              {row.actions.includes("create") ? labels.none : t("check.action.none")}
            </SelectItem>
          )}
          {(extra ?? []).map((e) => (
            <SelectItem key={e.value} value={e.value}>
              {e.label}
            </SelectItem>
          ))}
          {row.actions.includes("create") && <SelectItem value="create">{labels.create}</SelectItem>}
          {row.actions.includes("skip") && <SelectItem value="skip">{labels.skip}</SelectItem>}
        </SelectContent>
      </Select>
    </div>
  );
}

export function RoomRow({ row, kind, choose, busy, branchName }: Common) {
  const t = useTranslations("import");
  return (
    <Frame row={row}>
      <Head
        row={row}
        title={row.roomName ?? "—"}
        sub={row.roomCapacity ? `${t("fields.roomCapacity")}: ${row.roomCapacity}` : undefined}
      />
      <ProblemList row={row} kind={kind} branchName={branchName} />
      <ActionSelect
        row={row}
        choose={choose}
        busy={busy}
        labels={{ create: t("check.roomAction.create"), skip: t("check.roomAction.skip"), none: t("check.roomAction.none") }}
      />
    </Frame>
  );
}

/** Teacher file row: the teachers the row may mean (never their phone or email) and the choice among them. */
export function TeacherRow({ row, kind, choose, busy, branchName }: Common) {
  const t = useTranslations("import");
  const candidates = row.candidates ?? [];
  const why = (m: ("phone" | "email" | "name")[]) =>
    m.map((x) => t(`check.teachers.match${x === "phone" ? "Phone" : x === "email" ? "Email" : "Name"}`)).join(", ");
  const asks = row.action === null && candidates.length > 0;
  const linkOptions = candidates
    .filter((c) => c.isActive && row.actions.includes("link"))
    .map((c) => ({ value: `link:${c.teacherId}`, label: t("check.teachers.choiceLink", { name: c.fullName, branches: c.branchNames.join(", ") || "—" }) }));
  return (
    <Frame row={row}>
      <Head
        row={row}
        title={row.teacherFullName ?? "—"}
        badge={
          asks ? (
            <Badge variant="warning">{t("check.teachers.possible")}</Badge>
          ) : (
            <Badge variant={RESULT_BADGE[row.result]}>{t(`check.result.${row.result}`)}</Badge>
          )
        }
      />
      {row.action === "link" && row.problems.every((p) => p.level !== "error") && <p className="text-muted-foreground">{t("check.teachers.linkDefault")}</p>}
      {row.action === "create" && candidates.length === 0 && row.result !== "error" && <p className="text-muted-foreground">{t("check.teachers.newTeacher")}</p>}
      <ProblemList row={row} kind={kind} branchName={branchName} />
      {candidates.length > 0 && (
        <ul className="flex flex-col gap-2" aria-label={t("check.teachers.candidate")}>
          {candidates.map((c) => (
            <li key={c.teacherId} data-candidate={c.teacherId} className="flex flex-col gap-0.5 rounded-md border p-2">
              <strong className="break-words">{c.fullName}</strong>
              <span className="text-xs text-muted-foreground">
                {t("check.teachers.branches")}: {c.branchNames.join(", ") || "—"} · {t("check.teachers.why")} {why(c.matchedOn)}
              </span>
              {!c.isActive && <span className="text-xs text-destructive">{t("check.teachers.inactive")}</span>}
            </li>
          ))}
        </ul>
      )}
      <ActionSelect
        row={row}
        choose={choose}
        busy={busy}
        extra={linkOptions}
        labels={{ create: t("check.teachers.choiceNew"), skip: t("check.teachers.choiceSkip"), none: t("check.teachers.choicePick") }}
      />
      {candidates.length > 0 && <p className="text-xs text-muted-foreground">{t("check.teachers.contactNever")}</p>}
    </Frame>
  );
}

const SLOT_PROBLEMS = new Set(["scheduleUnreadable", "invalidSchedule"]);

/** Class file row: the class as read, the weekly slots, and the fixes staff may make (slots, teacher, schedule later, skip). */
export function ClassRow({ row, kind, choose, busy, branchName, onSkippedClass }: Common & { onSkippedClass: () => void }) {
  const t = useTranslations("import");
  const ids = useId();
  const plan = row.classPlan ?? null;
  const fixes = (row.corrections ?? {}) as ImportCorrections;
  const isClass = row.scheduleText != null || plan !== null;
  const exists = row.problems.some((p) => p.code === "classExists");
  const unreadable = row.problems.find((p) => SLOT_PROBLEMS.has(p.code));
  const ambiguous = row.problems.some((p) => p.code === "teacherAmbiguous");
  const [editing, setEditing] = useState(false);
  // The editor starts from the slots the system read or staff typed; an unreadable schedule starts with one empty slot.
  const [slots, setSlots] = useState<{ weekday: string; start: string; end: string }[]>(() => {
    const known = (fixes.slots ?? plan?.slots ?? []).map((s) => ({ weekday: String(s.weekday), start: s.startTime, end: s.endTime }));
    return known.length > 0 ? known : [{ weekday: "1", start: "", end: "" }];
  });
  const [slotError, setSlotError] = useState(false);
  const day = (n: number) => t(`check.weekday.${String(n) as "1"}`);
  const slotText = (s: ImportSlot) => t("check.classes.slot", { day: day(s.weekday), start: s.startTime, end: s.endTime });
  const canFix = isClass && !exists && (plan !== null || unreadable !== undefined || ambiguous);
  const showEditor = unreadable !== undefined || editing;
  const resend = (change: Partial<ImportCorrections>, drop: (keyof ImportCorrections)[] = []): ChooseBody => {
    const next: ImportCorrections = { ...fixes, ...change };
    for (const k of drop) delete next[k];
    return { action: "create", corrections: next };
  };

  async function apply() {
    const parsed = slotsFromEditor(slots);
    if (!parsed) return setSlotError(true);
    setSlotError(false);
    await choose(row.rowNumber, resend({ slots: parsed }));
    setEditing(false);
  }

  if (!isClass) {
    // A student of the class above (or of its own class code).
    return (
      <Frame row={row}>
        <Head
          row={row}
          title={t("check.classes.student", { code: row.roster?.studentCode ?? row.studentCode ?? "—", name: row.roster?.studentFullName ?? row.studentFullName ?? "—" }).trim()}
          sub={row.roster ? t("check.classes.studentIn", { code: row.roster.classCode }) : undefined}
        />
        <ProblemList row={row} kind={kind} branchName={branchName} />
        <ActionSelect row={row} choose={choose} busy={busy} labels={{ create: t("check.classAction.create"), skip: t("check.classAction.skip"), none: t("check.classAction.none") }} />
      </Frame>
    );
  }

  const candidates = (row.candidates ?? []).filter((c) => c.isActive);
  const shownSlots = fixes.slots ?? plan?.slots ?? [];
  return (
    <Frame row={row}>
      <Head
        row={row}
        title={[row.classCode, row.className].filter(Boolean).join(" · ") || "—"}
        sub={
          row.roster || row.studentCode
            ? t("check.classes.student", { code: row.roster?.studentCode ?? row.studentCode ?? "—", name: row.roster?.studentFullName ?? row.studentFullName ?? "—" }).trim()
            : undefined
        }
        badge={
          unreadable ? (
            <Badge variant="destructive">{t("check.classes.unreadable")}</Badge>
          ) : (
            <Badge variant={RESULT_BADGE[row.result]}>{t(`check.result.${row.result}`)}</Badge>
          )
        }
      />
      <dl className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-2">
        {([
          ["course", row.courseName],
          ["teacher", row.teacherFullName],
          ["room", row.roomName],
          ["startDate", formatDate(plan?.startDate ?? row.startDate) || null],
        ] as const).map(([k, v]) => (
          <div key={k} className="flex gap-1">
            <dt className="text-muted-foreground">{t(`check.classes.${k}`)}:</dt>
            <dd className="break-words">{v || "—"}</dd>
          </div>
        ))}
      </dl>
      {row.scheduleText && (
        <p>
          <span className="text-muted-foreground">{t("check.classes.inFile")}: </span>
          <span className="rounded bg-muted px-1.5 py-0.5 font-mono break-words" data-schedule-text>{row.scheduleText}</span>
        </p>
      )}
      {shownSlots.length > 0 && (
        <p data-slots>
          <span className="text-muted-foreground">{t(fixes.slots ? "check.classes.scheduleStaff" : "check.classes.scheduleRead")}: </span>
          {shownSlots.map(slotText).join("; ")}
        </p>
      )}
      {plan && (
        <p className="text-xs text-muted-foreground">
          {[t("check.classes.maxStudents", { count: plan.maxStudents }), plan.priorSessionCount > 0 ? t("check.classes.priorSessions", { count: plan.priorSessionCount }) : null].filter(Boolean).join(" · ")}
        </p>
      )}
      {plan?.scheduleLater && <p className="text-xs text-muted-foreground" data-later>{t("check.classes.laterTag")}</p>}
      <ProblemList row={row} kind={kind} branchName={branchName} />
      {unreadable && <p className="text-muted-foreground">{t("check.classes.unreadableWhy")}</p>}

      {canFix && showEditor && (
        <fieldset className="flex flex-col gap-2 rounded-md border p-2" data-slot-editor>
          <legend className="px-1 font-medium">{t("check.classes.typeSlots")}</legend>
          {slots.map((s, n) => (
            <div key={n} className="grid grid-cols-1 gap-2 sm:grid-cols-[8rem_1fr_1fr_auto] sm:items-end">
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${ids}-d${n}`}>{t("check.classes.weekday")}</Label>
                <Select value={s.weekday} onValueChange={(v) => setSlots(slots.map((x, j) => (j === n ? { ...x, weekday: v } : x)))}>
                  <SelectTrigger id={`${ids}-d${n}`} aria-label={`${t("check.classes.weekday")} ${n + 1}`}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(["1", "2", "3", "4", "5", "6", "7"] as const).map((w) => (
                      <SelectItem key={w} value={w}>
                        {t(`check.weekdayShort.${w}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${ids}-s${n}`}>{t("check.classes.start")}</Label>
                <Input id={`${ids}-s${n}`} inputMode="numeric" placeholder="18:00" maxLength={5} value={s.start} aria-label={`${t("check.classes.start")} ${n + 1}`} onChange={(e) => setSlots(slots.map((x, j) => (j === n ? { ...x, start: e.target.value } : x)))} />
              </div>
              <div className="flex flex-col gap-1">
                <Label htmlFor={`${ids}-e${n}`}>{t("check.classes.end")}</Label>
                <Input id={`${ids}-e${n}`} inputMode="numeric" placeholder="19:30" maxLength={5} value={s.end} aria-label={`${t("check.classes.end")} ${n + 1}`} onChange={(e) => setSlots(slots.map((x, j) => (j === n ? { ...x, end: e.target.value } : x)))} />
              </div>
              {slots.length > 1 && (
                <Button type="button" variant="outline" size="sm" onClick={() => setSlots(slots.filter((_, j) => j !== n))}>
                  {t("check.classes.removeSlot", { n: n + 1 })}
                </Button>
              )}
            </div>
          ))}
          <p className="text-xs text-muted-foreground">{t("check.classes.startHint")}</p>
          {slotError && (
            <p role="alert" className="text-sm text-destructive">
              {t("check.classes.slotInvalid")}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" disabled={busy || slots.length >= 14} onClick={() => setSlots([...slots, { weekday: "1", start: "", end: "" }])}>
              {t("check.classes.addSlot")}
            </Button>
            <Button type="button" disabled={busy} onClick={() => void apply()}>
              {t("check.classes.applySlots")}
            </Button>
          </div>
        </fieldset>
      )}

      {canFix && ambiguous && candidates.length > 0 && (
        <div className="flex flex-col gap-1">
          <Label htmlFor={`${ids}-t`}>{t("check.classes.teacherPick")}</Label>
          <Select value={fixes.teacherId ?? ""} disabled={busy} onValueChange={(v) => void choose(row.rowNumber, resend({ teacherId: v }))}>
            <SelectTrigger id={`${ids}-t`}>
              <SelectValue placeholder={t("check.classes.teacherChoose")} />
            </SelectTrigger>
            <SelectContent>
              {candidates.map((c) => (
                <SelectItem key={c.teacherId} value={c.teacherId}>
                  {t("check.teachers.choiceLink", { name: c.fullName, branches: c.branchNames.join(", ") || "—" })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-xs text-muted-foreground">{t("check.classes.teacherPickHint")}</p>
        </div>
      )}

      {canFix && (
        <div className="flex flex-wrap gap-2">
          {!showEditor && (
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setEditing(true)}>
              {t("check.classes.editSlots")}
            </Button>
          )}
          {fixes.scheduleLater ? (
            <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => void choose(row.rowNumber, resend({}, ["scheduleLater"]))}>
              {t("check.classes.notLater")}
            </Button>
          ) : (
            <Button type="button" variant="outline" size="sm" disabled={busy || unreadable !== undefined} onClick={() => void choose(row.rowNumber, resend({ scheduleLater: true }))}>
              {t("check.classes.later")}
            </Button>
          )}
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={async () => {
              await choose(row.rowNumber, { action: "skip" });
              onSkippedClass();
            }}
          >
            {t("check.classes.skipClass")}
          </Button>
        </div>
      )}
      {canFix && !showEditor && !fixes.scheduleLater && row.problems.some((p) => p.code === "roomClash" || p.code === "roomUnknown" || p.code === "teacherUnknown") && (
        <p className="text-xs text-muted-foreground">{t("check.classes.laterHint")}</p>
      )}
      <ActionSelect
        row={row}
        choose={async (n, b) => {
          await choose(n, b);
          if (b.action === "skip") onSkippedClass();
        }}
        busy={busy}
        labels={{ create: t("check.classAction.create"), skip: t("check.classAction.skip"), none: t("check.classAction.none") }}
      />
    </Frame>
  );
}

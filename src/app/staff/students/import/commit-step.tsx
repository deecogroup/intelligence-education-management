"use client";

import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import Link from "next/link";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { ImportKind, SyllabusImportMode } from "@/db/schema";
import { CLASH_OVERRIDE_REASON_CODES, type ClashOverrideReasonCode, type OverrideReasonCode } from "@/lib/audit/actions";
import type { CheckSummary } from "@/features/import/check";
import { commitErrorView } from "@/features/import/step-errors";
import type { ImportFieldKey } from "@/features/import/fields";
import type { CommitCounts, CommittedRow } from "@/features/import/repository";
import { formatVnd } from "@/lib/format/money";
import { useImportErrorText } from "./use-error-text";

const OUTCOME_BADGE = { created: "success", filled: "secondary", skipped: "outline" } as const;

function Alert({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
      {message}
    </p>
  );
}

// Import wizard step 4 (#28): last look at what will be saved, then the commit (one
// transaction on the server, all or nothing).
export function ConfirmStep({
  jobId,
  kind,
  course,
  summary,
  notSaved,
  branchName,
  onBack,
  onDone,
}: {
  jobId: string;
  kind: ImportKind;
  course?: { id: string; name: string };
  summary: CheckSummary;
  notSaved: ImportFieldKey[];
  branchName: string;
  onBack: (recheck: boolean) => void;
  onDone: (counts: CommitCounts) => void;
}) {
  const t = useTranslations("import");
  const errorText = useImportErrorText();
  const ids = useId();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<{ message: string; recheck: boolean; final: boolean } | null>(null);
  const commitFailed = () => errorText({ code: "import.commit_failed" }, "");
  // Syllabus imports (#91 AC3): append or replace when the course already has lessons; replace
  // is offered only while none of them is taught (the server checks again).
  const s = summary.syllabus;
  // Also asked when lessons were added since the check (the server answered mode_required).
  const [modeRequired, setModeRequired] = useState(false);
  const askMode = kind === "syllabus" && ((s?.existingLessons ?? 0) > 0 || modeRequired);
  const replaceAllowed = (s?.taughtLessons ?? 0) === 0;
  const [mode, setMode] = useState<SyllabusImportMode | null>(null);
  // Class files (#177): one reason for the file's teacher and student clashes, one for classes past their maximum.
  // Asked up front when the check found such rows, or after the server asked (reason_required).
  const cls = summary.classes;
  const [reasonAsked, setReasonAsked] = useState(false);
  const askClash = kind === "classes" && ((cls?.clashRows ?? 0) > 0 || reasonAsked);
  const askCapacity = kind === "classes" && ((cls?.overMaxRows ?? 0) > 0 || reasonAsked);
  const [clashReason, setClashReason] = useState<ClashOverrideReasonCode | "">("");
  const [capacityReason, setCapacityReason] = useState<OverrideReasonCode | "">("");
  const missingReason = (askClash && !clashReason) || (askCapacity && !capacityReason);

  async function commit() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/import/jobs/${encodeURIComponent(jobId)}/commit`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          askMode && mode
            ? { syllabusMode: mode }
            : kind === "classes" && (askClash || askCapacity)
              ? { classOverride: { ...(askClash && clashReason ? { clashReason } : {}), ...(askCapacity && capacityReason ? { capacityReason } : {}) } }
              : {},
        ),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) return onDone((body as { counts: CommitCounts }).counts);
      // Class files: a role that may not override clashes or class maximums is refused (403): say what to do instead.
      if (res.status === 403 && kind === "classes") return setError({ message: t("commit.overrideForbidden"), recheck: false, final: false });
      // Each known code shows its own text (#70); import.commit_failed only for unknown or 5xx.
      const view = commitErrorView(res.status, body);
      if (typeof view.text === "object" && view.text.code === "import.reason_required") setReasonAsked(true);
      if (typeof view.text === "object" && view.text.code === "import.mode_required") setModeRequired(true);
      setError({ message: errorText(view.text, commitFailed()), recheck: view.recheck, final: view.final });
    } catch {
      setError({ message: commitFailed(), recheck: false, final: true });
    } finally {
      setSaving(false);
    }
  }

  const enrolments = kind === "enrolments";
  const payments = kind === "payments";
  const syllabus = kind === "syllabus";
  const e = summary.enrolments;
  const pay = summary.payments;
  const teachers = kind === "teachers";
  const rooms = kind === "rooms";
  const classes = kind === "classes";
  const places = summary.places;
  const items = teachers
    ? [
        t("commit.willCreateTeachers", { count: places?.toCreate ?? 0 }),
        t("commit.willLinkTeachers", { count: places?.toLink ?? 0 }),
        t("commit.willSkip", { count: summary.skipped }),
      ]
    : rooms
      ? [t("commit.willCreateRooms", { count: places?.toCreate ?? 0 }), t("commit.willSkip", { count: summary.skipped })]
      : classes
        ? [
            t("commit.willCreateClasses", { count: cls?.toCreate ?? 0 }),
            ...((cls?.existing ?? 0) > 0 ? [t("commit.willExistingClasses", { count: cls?.existing ?? 0 })] : []),
            t("commit.willPlace", { count: cls?.placements ?? 0 }),
            ...((cls?.scheduleLater ?? 0) > 0 ? [t("commit.willLater", { count: cls?.scheduleLater ?? 0 })] : []),
            t("commit.willLessons", { count: cls?.lessons ?? 0 }),
            t("commit.willSkip", { count: summary.skipped }),
          ]
        : payments
    ? [
        t("commit.willCreatePayments", { count: pay?.toCreate ?? 0, enrolments: pay?.enrolments ?? 0, total: formatVnd(pay?.totalVnd ?? 0) }),
        ...((pay?.unknownMethod ?? 0) > 0 ? [t("commit.willUnknownMethod", { count: pay?.unknownMethod ?? 0 })] : []),
        ...((pay?.overpaid ?? 0) > 0 ? [t("commit.willOverpaid", { count: pay?.overpaid ?? 0 })] : []),
        t("commit.willSkip", { count: summary.skipped }),
      ]
    : syllabus
    ? [t("commit.willCreateLessons", { count: s?.lessonsToCreate ?? 0 }), t("commit.willSkip", { count: summary.skipped })]
    : enrolments
    ? [
        t("commit.willCreateEnrolments", { count: e?.toCreate ?? 0, current: e?.current ?? 0, finished: e?.finished ?? 0 }),
        t("commit.willEnrol", { count: e?.studentsToEnrol ?? 0 }),
        t("commit.willPriceUnknown", { count: e?.pricesUnknown ?? 0 }),
        t("commit.willSkip", { count: summary.skipped }),
      ]
    : [
        t("commit.willCreate", { count: summary.studentsToCreate }),
        t("commit.willFill", { count: summary.studentsToFill }),
        t("commit.willCreateFamilies", { count: summary.guardiansToCreate }),
        t("commit.willSkip", { count: summary.skipped }),
      ];

  return (
    <section aria-labelledby={`${ids}-confirm`} className="flex flex-col gap-4">
      <h2 id={`${ids}-confirm`} className="text-lg font-medium">{t("steps.confirm")}</h2>
      <p className="text-sm">
        {syllabus
          ? t("commit.introSyllabus", { course: course?.name ?? "—" })
          : t(
              teachers
                ? "commit.introTeachers"
                : rooms
                  ? "commit.introRooms"
                  : classes
                    ? "commit.introClasses"
                    : payments
                      ? "commit.introPayments"
                      : enrolments
                        ? "commit.introEnrolments"
                        : "commit.intro",
              { branch: branchName },
            )}
      </p>
      <ul className="flex list-disc flex-col gap-1 pl-5 text-sm" data-confirm-counts>
        {items.map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
      {askMode && (
        <fieldset className="flex flex-col gap-2 rounded-md border p-3 text-sm" data-syllabus-mode>
          <legend className="px-1 font-medium">
            {modeRequired && !s?.existingLessons ? t("commit.modeChanged") : t("commit.mode", { count: s?.existingLessons ?? 0 })}
          </legend>
          <label className="flex items-start gap-2">
            <input
              type="radio"
              name={`${ids}-mode`}
              value="append"
              className="mt-1 size-4"
              checked={mode === "append"}
              onChange={() => setMode("append")}
            />
            <span>{t("commit.modeAppend")}</span>
          </label>
          <label className="flex items-start gap-2">
            <input
              type="radio"
              name={`${ids}-mode`}
              value="replace"
              className="mt-1 size-4"
              checked={mode === "replace"}
              disabled={!replaceAllowed}
              aria-describedby={replaceAllowed ? undefined : `${ids}-taught`}
              onChange={() => setMode("replace")}
            />
            <span className={replaceAllowed ? undefined : "text-muted-foreground"}>
              {t("commit.modeReplace", { count: s?.existingLessons ?? 0 })}
            </span>
          </label>
          {!replaceAllowed && (
            <p id={`${ids}-taught`} className="text-muted-foreground">
              {t("commit.modeReplaceTaught", { count: s?.taughtLessons ?? 0 })}
            </p>
          )}
        </fieldset>
      )}
      {teachers ? (
        <p className="text-sm text-muted-foreground">{t("commit.teacherNote")}</p>
      ) : rooms ? (
        <p className="text-sm text-muted-foreground">{t("commit.roomNote")}</p>
      ) : classes ? (
        <>
          <p role="status" className="rounded-md border bg-muted/40 p-3 text-sm" data-running-note>{t("commit.classRunning")}</p>
          <p className="text-sm text-muted-foreground">{t("commit.classJoin")}</p>
          <p className="text-sm text-muted-foreground">{t("commit.classNote")}</p>
          <p className="text-sm text-muted-foreground">{t("commit.classLessonsNote")}</p>
        </>
      ) : syllabus ? (
        <p className="text-sm text-muted-foreground">{t("commit.syllabusNote")}</p>
      ) : payments ? (
        <p className="text-sm text-muted-foreground">{t("commit.paymentNote")}</p>
      ) : enrolments ? (
        <p className="text-sm text-muted-foreground">{t("commit.enrolmentNote")}</p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">{t("commit.statusNote")}</p>
          <p className="text-sm text-muted-foreground">{t("commit.consentNote")}</p>
        </>
      )}
      {(askClash || askCapacity) && (
        <fieldset className="flex flex-col gap-3 rounded-md border p-3 text-sm" data-class-reasons>
          <legend className="px-1 font-medium">{t("commit.reasonTitle")}</legend>
          {askClash && (
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${ids}-clash`}>{t("commit.clashReason")}</Label>
              <Select value={clashReason} onValueChange={(v) => setClashReason(v as ClashOverrideReasonCode)}>
                <SelectTrigger id={`${ids}-clash`} className="md:w-80" aria-describedby={`${ids}-clash-hint`}>
                  <SelectValue placeholder={t("commit.chooseReason")} />
                </SelectTrigger>
                <SelectContent>
                  {CLASH_OVERRIDE_REASON_CODES.map((r) => (
                    <SelectItem key={r} value={r}>
                      {t(`commit.clashReasons.${r}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p id={`${ids}-clash-hint`} className="text-muted-foreground">{t("commit.clashReasonHint", { count: cls?.clashRows ?? 0 })}</p>
            </div>
          )}
          {askCapacity && (
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${ids}-capacity`}>{t("commit.capacityReason")}</Label>
              <Select value={capacityReason} onValueChange={(v) => setCapacityReason(v as OverrideReasonCode)}>
                <SelectTrigger id={`${ids}-capacity`} className="md:w-80" aria-describedby={`${ids}-capacity-hint`}>
                  <SelectValue placeholder={t("commit.chooseReason")} />
                </SelectTrigger>
                <SelectContent>
                  {(["family_request", "manager_decision", "other"] as const).map((r) => (
                    <SelectItem key={r} value={r}>
                      {t(`commit.capacityReasons.${r}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p id={`${ids}-capacity-hint`} className="text-muted-foreground">{t("commit.capacityReasonHint", { count: cls?.overMaxRows ?? 0 })}</p>
            </div>
          )}
          {missingReason && <p className="text-muted-foreground">{t("commit.reasonRequired")}</p>}
        </fieldset>
      )}
      {notSaved.length > 0 && (
        <p className="text-sm text-muted-foreground">
          {t("commit.notSaved", { fields: notSaved.map((f) => t(`fields.${f}`)).join(", ") })}
        </p>
      )}
      <Alert message={error?.message ?? null} />
      {saving && (
        <div role="status" className="flex flex-col gap-2">
          <p className="text-sm">{t("commit.saving")}</p>
          <progress className="h-2 w-full" aria-label={t("commit.saving")} />
        </div>
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="button" size="lg" disabled={saving || error?.final === true || (askMode && mode === null) || missingReason} onClick={() => void commit()}>
          {t("commit.confirm")}
        </Button>
        <Button type="button" size="lg" variant="outline" disabled={saving} onClick={() => onBack(error?.recheck === true)}>
          {t("commit.back")}
        </Button>
      </div>
    </section>
  );
}

// Import wizard step 5 (#28): counts and the rows with the students created or filled.
// GUESS: no student page exists yet, so rows show the code and name without a link.
export function ResultStep({
  jobId,
  kind,
  course,
  counts,
  branchName,
  onAnother,
}: {
  jobId: string;
  kind: ImportKind;
  course?: { id: string; name: string };
  counts: CommitCounts;
  branchName: string;
  onAnother: () => void;
}) {
  const t = useTranslations("import");
  const ids = useId();
  const [rows, setRows] = useState<CommittedRow[]>([]);
  const [nextAfter, setNextAfter] = useState<number | null>(null);
  const [failed, setFailed] = useState(false);
  const base = `/api/import/jobs/${encodeURIComponent(jobId)}`;

  const load = useCallback(
    async (after: number) => {
      try {
        const res = await fetch(`${base}/result?after=${after}&limit=50`);
        if (!res.ok) throw new Error(String(res.status));
        const body = (await res.json()) as { items: CommittedRow[]; nextAfter: number | null };
        setRows((prev) => (after === 0 ? body.items : [...prev, ...body.items]));
        setNextAfter(body.nextAfter);
      } catch {
        setFailed(true);
      }
    },
    [base],
  );

  const syllabus = kind === "syllabus";
  // Teacher, room and class imports (#177) have no student rows to list: the counts and a link to the list say what was saved.
  const placeKind = kind === "teachers" || kind === "rooms" || kind === "classes";
  useEffect(() => {
    // A syllabus import has no student rows to list: the syllabus page shows the lessons.
    if (syllabus || placeKind) return;
    const started = setTimeout(() => void load(0), 0);
    return () => clearTimeout(started);
  }, [load, syllabus, placeKind]);

  if (placeKind) {
    const keys =
      kind === "teachers"
        ? (["profilesCreated", "matchedCount", "skipped"] as const)
        : kind === "rooms"
          ? (["roomsCreated", "skipped"] as const)
          : (["classesCreated", "lessonsPlanned", "placedCount", "skipped"] as const);
    const open = kind === "teachers" ? { href: "/staff/teachers", label: "result.openTeachers" } : kind === "rooms" ? { href: "/staff/rooms", label: "result.openRooms" } : { href: "/staff/classes", label: "result.openClasses" };
    return (
      <section aria-labelledby={`${ids}-result`} className="flex flex-col gap-4">
        <h2 id={`${ids}-result`} className="text-lg font-medium">{t("steps.result")}</h2>
        <p role="status" className="text-sm">{t(kind === "teachers" ? "result.doneTeachers" : kind === "rooms" ? "result.doneRooms" : "result.doneClasses", { branch: branchName })}</p>
        <dl aria-label={t("result.title")} className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
          {keys.map((key) => (
            <div key={key} className="rounded-md border p-3" data-result={key}>
              <dt className="text-xs text-muted-foreground">{t(`result.${key}`)}</dt>
              <dd className="text-xl font-semibold tabular-nums">{counts[key] ?? 0}</dd>
            </div>
          ))}
        </dl>
        <p className="text-sm text-muted-foreground">{t("result.undoHint")}</p>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Button asChild size="lg">
            <Link href={open.href}>{t(open.label as never)}</Link>
          </Button>
          <Button type="button" size="lg" variant="outline" onClick={onAnother}>
            {t("result.another")}
          </Button>
        </div>
      </section>
    );
  }

  if (syllabus) {
    return (
      <section aria-labelledby={`${ids}-result`} className="flex flex-col gap-4">
        <h2 id={`${ids}-result`} className="text-lg font-medium">{t("steps.result")}</h2>
        <p role="status" className="text-sm">{t("result.doneSyllabus", { course: course?.name ?? "—" })}</p>
        <dl aria-label={t("result.title")} className="grid grid-cols-2 gap-2 sm:grid-cols-3">
          {(["lessonsCreated", "lessonsRemoved", "skipped"] as const).map((key) => (
            <div key={key} className="rounded-md border p-3" data-result={key}>
              <dt className="text-xs text-muted-foreground">{t(`result.${key}`)}</dt>
              <dd className="text-xl font-semibold tabular-nums">{counts[key] ?? 0}</dd>
            </div>
          ))}
        </dl>
        <div className="flex flex-col gap-2 sm:flex-row">
          {course && (
            <Button asChild size="lg">
              <Link href={`/staff/courses/${encodeURIComponent(course.id)}/syllabus`}>{t("result.openSyllabus")}</Link>
            </Button>
          )}
          <Button type="button" size="lg" variant="outline" onClick={onAnother}>
            {t("result.another")}
          </Button>
        </div>
      </section>
    );
  }

  return (
    <section aria-labelledby={`${ids}-result`} className="flex flex-col gap-4">
      <h2 id={`${ids}-result`} className="text-lg font-medium">{t("steps.result")}</h2>
      <p role="status" className="text-sm">{t(kind === "payments" ? "result.donePayments" : kind === "enrolments" ? "result.doneEnrolments" : "result.done", { branch: branchName })}</p>
      <dl aria-label={t("result.title")} className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-5">
        {(kind === "payments"
          ? (["paymentsCreated", "skipped"] as const)
          : kind === "enrolments"
            ? (["enrolmentsCreated", "enrolledCount", "leadsEnrolled", "pricesUnknown", "skipped"] as const)
            : (["created", "filled", "familiesCreated", "familiesReused", "skipped"] as const)
        ).map((key) => (
          <div key={key} className="rounded-md border p-3" data-result={key}>
            <dt className="text-xs text-muted-foreground">{t(`result.${key}`)}</dt>
            <dd className="text-xl font-semibold tabular-nums">{counts[key] ?? 0}</dd>
          </div>
        ))}
      </dl>
      {failed && <Alert message={t("errors.generic")} />}

      <div role="table" aria-label={t("result.table.caption")} className="flex flex-col divide-y rounded-md border">
        <div role="row" className="hidden gap-3 bg-muted/50 p-3 text-xs font-medium sm:grid sm:grid-cols-[4rem_9rem_1fr_8rem]">
          {(["row", "code", "student", "outcome"] as const).map((h) => (
            <span key={h} role="columnheader">{t(`result.table.${h}`)}</span>
          ))}
        </div>
        {rows.length === 0 && !failed && <p className="p-3 text-sm text-muted-foreground">{t("result.table.empty")}</p>}
        {rows.map((r) => (
          <div
            key={r.rowNumber}
            role="row"
            data-result-row={r.rowNumber}
            className="grid grid-cols-1 gap-1 p-3 text-sm sm:grid-cols-[4rem_9rem_1fr_8rem] sm:items-center sm:gap-3"
          >
            <span role="cell" className="font-medium tabular-nums">
              <span className="sm:hidden">{t("result.table.row")} </span>
              {r.rowNumber}
            </span>
            <span role="cell" className="tabular-nums">{r.studentCode ?? "—"}</span>
            <span role="cell" className="break-words">{r.studentFullName ?? "—"}</span>
            <span role="cell">
              <Badge variant={OUTCOME_BADGE[r.outcome]}>{t(`result.outcome.${r.outcome}`)}</Badge>
            </span>
          </div>
        ))}
      </div>
      {nextAfter !== null && (
        <Button type="button" variant="outline" className="self-center" onClick={() => void load(nextAfter)}>
          {t("result.table.more")}
        </Button>
      )}

      <div className="flex flex-col gap-2 sm:flex-row">
        <Button asChild variant="outline" size="lg">
          <a href={`${base}/error-file`} download>
            {t("result.downloadErrors")}
          </a>
        </Button>
        <Button type="button" size="lg" variant="outline" onClick={onAnother}>
          {t("result.another")}
        </Button>
      </div>
    </section>
  );
}

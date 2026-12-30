"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectGroup, SelectItem, SelectLabel, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toaster";
import type { ImportKind } from "@/db/schema";
import { fieldsFor, type ImportFieldKey } from "@/features/import/fields";
import { customKeyOf, isCustomTarget, type ColumnMapping, type CustomTarget } from "@/features/import/mapping";
import type { StudentFormField } from "@/features/student-fields/types";
import type { Preview } from "@/features/import/parse";
import { appErrorOf } from "@/lib/errors";
import { CheckStep } from "./check-step";
import { useImportErrorText } from "./use-error-text";

type Branch = { id: string; name: string };
type Course = { id: string; name: string };
type Uploaded = {
  jobId: string;
  kind: ImportKind;
  preview: Preview;
  mapping: ColumnMapping;
  mappingSource: "saved" | "suggested";
  /** The center's own student fields a column can be mapped to as `custom:<key>` (#172); [] for other kinds or flag off. */
  customFields?: StudentFormField[];
  /** Syllabus imports (#91): the course chosen at upload (kept on the client for the texts). */
  course?: Course;
};

// Radix Select cannot use "" as a value.
const IGNORE = "__ignore";

function InlineError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
      {message}
    </p>
  );
}

/**
 * `branches`: only the branches where the user may import (checked on the server, and again
 * by the API for the branch sent). `defaultBranchId`: the branch chosen in the switcher, if any.
 * `branchNames`: every branch of the center, to name the branch of an existing student.
 */
export function ImportWizard({
  branches,
  paymentBranches = [],
  scheduleBranches = { rooms: [], teachers: [], classes: [] },
  defaultBranchId,
  branchNames,
  courses = [],
  initialKind,
}: {
  branches: Branch[];
  /** Branches where the user may import payment history (#87: tuition rights and payments.record_roles). */
  paymentBranches?: Branch[];
  /** Branches where the user may import rooms, teachers and classes (#177; HR: teachers only; sales: classes only). */
  scheduleBranches?: { rooms: Branch[]; teachers: Branch[]; classes: Branch[] };
  defaultBranchId?: string;
  branchNames: Record<string, string>;
  /** Courses whose syllabus the user may import (#91); empty hides the syllabus kind. */
  courses?: Course[];
  /** Kind chosen by `?kind=` (#646); used only when this user may import it. */
  initialKind?: ImportKind;
}) {
  const t = useTranslations("import");
  const errorText = useImportErrorText();
  const ids = useId();
  // Students, enrolments and syllabus need the import right; payments (#87) the tuition rights.
  const kinds: readonly ImportKind[] = [
    ...(branches.length > 0 ? (courses.length > 0 ? (["students", "enrolments", "syllabus"] as const) : (["students", "enrolments"] as const)) : []),
    ...(paymentBranches.length > 0 ? (["payments"] as const) : []),
    // Rooms, then teachers, then classes: the order a new center imports them in (ADR 0022).
    ...(scheduleBranches.rooms.length > 0 ? (["rooms"] as const) : []),
    ...(scheduleBranches.teachers.length > 0 ? (["teachers"] as const) : []),
    ...(scheduleBranches.classes.length > 0 ? (["classes"] as const) : []),
  ];
  const [chosenBranchId, setBranchId] = useState(defaultBranchId ?? "");
  const [chosenKind, setKind] = useState<ImportKind>(initialKind && kinds.includes(initialKind) ? initialKind : (kinds[0] ?? "students"));
  const kind = kinds.includes(chosenKind) ? chosenKind : (kinds[0] ?? "students");
  const kindBranches =
    kind === "payments"
      ? paymentBranches
      : kind === "rooms" || kind === "teachers" || kind === "classes"
        ? scheduleBranches[kind]
        : branches;
  const scheduleKind = kind === "rooms" || kind === "teachers" || kind === "classes";
  // HR imports teacher files only: say so instead of leaving a one-item list unexplained.
  const teachersOnly = kinds.length === 1 && kinds[0] === "teachers";
  // Each kind offers its own branches; the choice falls back to the first one offered.
  const branchId = kindBranches.some((b) => b.id === chosenBranchId) ? chosenBranchId : (kindBranches[0]?.id ?? "");
  const [courseId, setCourseId] = useState(courses[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<Uploaded | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>([]);
  const [checking, setChecking] = useState(false);

  async function upload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    form.set("branchId", branchId);
    form.set("kind", kind);
    const course = kind === "syllabus" ? courses.find((c) => c.id === courseId) : undefined;
    if (course) form.set("courseId", course.id);
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return setError(t("errors.noFile"));
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/import/files", { method: "POST", body: form });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        // 403: role or branch not allowed; the import screen says so for the chosen branch.
        if (res.status === 403) return setError(t("errors.forbidden"));
        if (res.status === 401) return setError(errorText({ code: "auth.unauthenticated" }, t("errors.generic")));
        return setError(errorText(appErrorOf(body), t("errors.generic")));
      }
      setUploaded({ ...(body as Uploaded), course });
      setMapping((body as Uploaded).mapping);
    } catch {
      setError(t("errors.generic"));
    } finally {
      setBusy(false);
    }
  }

  async function saveMapping() {
    if (!uploaded) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/import/jobs/${encodeURIComponent(uploaded.jobId)}/mapping`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mapping }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) {
        toast.success(t("map.savedOk"));
        return setChecking(true);
      }
      if (res.status === 403) return setError(t("errors.forbidden"));
      if (res.status === 401) return setError(errorText({ code: "auth.unauthenticated" }, t("errors.generic")));
      setError(errorText(appErrorOf(body), t("errors.generic")));
    } catch {
      setError(t("errors.generic"));
    } finally {
      setBusy(false);
    }
  }

  if (!uploaded) {
    return (
      <section aria-labelledby={`${ids}-upload`} className="flex flex-col gap-4">
        <h2 id={`${ids}-upload`} className="text-lg font-medium">{t("steps.upload")}</h2>
        <form onSubmit={upload} className="flex max-w-xl flex-col gap-4">
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${ids}-branch`}>{t("upload.branch")}</Label>
            <Select value={branchId} onValueChange={setBranchId}>
              <SelectTrigger id={`${ids}-branch`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {kindBranches.map((b) => (
                  <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${ids}-kind`}>{t("upload.kind")}</Label>
            <Select value={kind} onValueChange={(v) => setKind(v as ImportKind)}>
              <SelectTrigger id={`${ids}-kind`} aria-describedby={kind === "enrolments" || kind === "payments" || scheduleKind ? `${ids}-kind-hint` : undefined}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {kinds.map((k) => (
                  <SelectItem key={k} value={k}>{t(`upload.kinds.${k}`)}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {(kind === "enrolments" || kind === "payments") && (
              <p id={`${ids}-kind-hint`} className="text-sm text-muted-foreground">{t(kind === "payments" ? "upload.paymentsHint" : "upload.kindHint")}</p>
            )}
            {scheduleKind && (
              <div id={`${ids}-kind-hint`} className="flex flex-col gap-1 text-sm text-muted-foreground">
                <p>{t(kind === "rooms" ? "upload.roomsHint" : kind === "teachers" ? "upload.teachersHint" : "upload.classesHint")}</p>
                <p>{t("upload.scheduleHint")}</p>
              </div>
            )}
            {teachersOnly && (
              <p role="status" className="rounded-md border bg-muted/40 p-3 text-sm" data-teachers-only>{t("upload.teachersOnlyNote")}</p>
            )}
          </div>
          {kind === "syllabus" && (
            <div className="flex flex-col gap-2">
              <Label htmlFor={`${ids}-course`}>{t("upload.course")}</Label>
              <Select value={courseId} onValueChange={setCourseId}>
                <SelectTrigger id={`${ids}-course`} aria-describedby={`${ids}-course-hint`}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {courses.map((c) => (
                    <SelectItem key={c.id} value={c.id}>{c.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p id={`${ids}-course-hint`} className="text-sm text-muted-foreground">{t("upload.courseHint")}</p>
            </div>
          )}
          <div className="flex flex-col gap-2">
            <Label htmlFor={`${ids}-file`}>{t("upload.file")}</Label>
            <Input
              id={`${ids}-file`}
              type="file"
              name="file"
              accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
              aria-describedby={`${ids}-file-hint`}
              className="h-auto py-2 md:h-auto"
            />
            <p id={`${ids}-file-hint`} className="text-sm text-muted-foreground">{t("upload.fileHint")}</p>
          </div>
          <InlineError message={error} />
          <Button type="submit" size="lg" disabled={busy} className="sm:self-start">
            {busy ? t("upload.uploading") : t("upload.submit")}
          </Button>
        </form>
      </section>
    );
  }

  if (checking) {
    return (
      <CheckStep
        jobId={uploaded.jobId}
        kind={uploaded.kind}
        course={uploaded.course}
        customFieldLabels={Object.fromEntries((uploaded.customFields ?? []).map((f) => [f.key, f.label]))}
        totalRows={uploaded.preview.totalRows}
        branchNames={branchNames}
        branchName={kindBranches.find((b) => b.id === branchId)?.name ?? branchNames[branchId] ?? "—"}
        onBack={() => setChecking(false)}
        onRestart={() => {
          setChecking(false);
          setUploaded(null);
          setMapping([]);
        }}
      />
    );
  }

  const { preview } = uploaded;
  const shown = preview.rows.length;
  const customFields = uploaded.customFields ?? [];
  const customOf = (m: ColumnMapping[number]) => (isCustomTarget(m) ? customFields.find((f) => f.key === customKeyOf(m)) : undefined);
  const builtin = fieldsFor(uploaded.kind).map((f) => (
    <SelectItem key={f.key} value={f.key}>
      {t(`fields.${f.key}`)}{f.required ? ` (${t("map.required")})` : ""}
    </SelectItem>
  ));
  return (
    <section aria-labelledby={`${ids}-map`} className="flex flex-col gap-4">
      <h2 id={`${ids}-map`} className="text-lg font-medium">{t("steps.map")}</h2>
      <p className="text-sm text-muted-foreground">
        {preview.sheetName
          ? t("preview.summary", { sheet: preview.sheetName, total: preview.totalRows, shown })
          : t("preview.summaryCsv", { total: preview.totalRows, shown })}
      </p>
      <p className="text-sm text-muted-foreground">
        {t("map.intro")} {uploaded.mappingSource === "saved" ? t("map.saved") : t("map.suggested")}
      </p>
      {customFields.length > 0 && <p className="text-sm text-muted-foreground">{t("map.customIntro")}</p>}
      {(uploaded.kind === "enrolments" || uploaded.kind === "payments") && <p className="text-sm text-muted-foreground">{t("map.studentKeyHint")}</p>}
      {uploaded.kind === "payments" && <p className="text-sm text-muted-foreground">{t("map.paymentHint")}</p>}
      {uploaded.kind === "teachers" && <p className="text-sm text-muted-foreground">{t("map.teacherHint")}</p>}
      {uploaded.kind === "classes" && <p className="text-sm text-muted-foreground">{t("map.classHint")}</p>}

      <ul className="flex flex-col divide-y rounded-md border">
        {preview.headers.map((header, i) => (
          <li key={i} className="grid grid-cols-1 gap-2 p-3 sm:grid-cols-[1fr_1fr_1.2fr] sm:items-center">
            <div>
              <span className="block text-xs text-muted-foreground sm:hidden">{t("map.column")}</span>
              <span className="font-medium break-words">{header || "—"}</span>
            </div>
            <div className="text-sm break-words text-muted-foreground">
              <span className="text-xs">{t("map.sample")}: </span>
              {preview.rows.find((r) => r[i])?.[i] ?? "—"}
            </div>
            <div className="flex flex-col gap-1.5">
            <Select
              value={mapping[i] ?? IGNORE}
              onValueChange={(value) => {
                const next = [...mapping];
                next[i] = value === IGNORE ? null : (value as ImportFieldKey | CustomTarget);
                setMapping(next);
              }}
            >
              <SelectTrigger aria-label={`${t("map.field")}: ${header}`} data-column={i}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={IGNORE}>{t("map.ignore")}</SelectItem>
                {customFields.length > 0 ? (
                  <SelectGroup>
                    <SelectLabel>{t("map.groupBuiltin")}</SelectLabel>
                    {builtin}
                  </SelectGroup>
                ) : (
                  builtin
                )}
                {customFields.length > 0 && (
                  <SelectGroup>
                    <SelectLabel>{t("map.groupCustom")}</SelectLabel>
                    {customFields.map((f) => (
                      <SelectItem key={f.key} value={`custom:${f.key}`}>
                        {f.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                )}
              </SelectContent>
            </Select>
            {customOf(mapping[i] ?? null) && (
              <div className="flex flex-wrap items-center gap-2" data-testid="custom-target-note">
                <Badge variant="success">{t("map.customTag")}</Badge>
                {customOf(mapping[i] ?? null)?.type === "list" && <span className="text-xs text-muted-foreground">{t("map.listMatchHint")}</span>}
              </div>
            )}
            </div>
          </li>
        ))}
      </ul>

      <InlineError message={error} />
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="button" size="lg" onClick={saveMapping} disabled={busy}>
          {busy ? t("map.saving") : t("map.saveAndCheck")}
        </Button>
        <Button
          type="button"
          size="lg"
          variant="outline"
          onClick={() => {
            setUploaded(null);
            setChecking(false);
            setError(null);
          }}
        >
          {t("map.startOver")}
        </Button>
      </div>

      <Table>
          <TableCaption>{t("preview.caption")}</TableCaption>
          <TableHeader>
            <TableRow>
              {preview.headers.map((h, i) => (
                <TableHead key={i} scope="col">{h}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {preview.rows.map((row, r) => (
              <TableRow key={r}>
                {row.map((cell, c) => (
                  <TableCell key={c}>{cell}</TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
      </Table>
    </section>
  );
}

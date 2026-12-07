"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toaster";
import { importFields, type ImportFieldKey } from "@/features/import/fields";
import type { ColumnMapping, MappingProblem } from "@/features/import/mapping";
import type { Preview } from "@/features/import/parse";
import { CheckStep } from "./check-step";

type Branch = { id: string; name: string };
type Uploaded = { jobId: string; preview: Preview; mapping: ColumnMapping; mappingSource: "saved" | "suggested" };

const uploadErrors = ["tooLarge", "tooManyRows", "empty", "unsupportedType", "unreadable", "noHeader"] as const;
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
  defaultBranchId,
  branchNames,
}: {
  branches: Branch[];
  defaultBranchId?: string;
  branchNames: Record<string, string>;
}) {
  const t = useTranslations("import");
  const ids = useId();
  const [branchId, setBranchId] = useState(defaultBranchId ?? branches[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<Uploaded | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>([]);
  const [checking, setChecking] = useState(false);

  const fieldList = (keys: ImportFieldKey[]) => keys.map((k) => t(`fields.${k}`)).join(", ");

  async function upload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    form.set("branchId", branchId);
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return setError(t("errors.noFile"));
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/import/files", { method: "POST", body: form });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        // 403 (role or branch not allowed) has the 0007 shape { error: { code } }.
        if (res.status === 403) return setError(t("errors.forbidden"));
        const code = uploadErrors.find((c) => c === body.error);
        return setError(code ? t(`errors.${code}`) : t("errors.generic"));
      }
      setUploaded(body as Uploaded);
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
      const problem = body.problem as MappingProblem | undefined;
      if (problem?.code === "missingRequired" || problem?.code === "duplicateField") {
        return setError(t(`errors.${problem.code}`, { fields: fieldList(problem.fields) }));
      }
      setError(res.status === 403 ? t("errors.forbidden") : res.status === 409 ? t("errors.conflict") : t("errors.generic"));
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
                {branches.map((b) => (
                  <SelectItem key={b.id} value={b.id}>{b.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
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
        totalRows={uploaded.preview.totalRows}
        branchNames={branchNames}
        branchName={branches.find((b) => b.id === branchId)?.name ?? branchNames[branchId] ?? "—"}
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
            <Select
              value={mapping[i] ?? IGNORE}
              onValueChange={(value) => {
                const next = [...mapping];
                next[i] = value === IGNORE ? null : (value as ImportFieldKey);
                setMapping(next);
              }}
            >
              <SelectTrigger aria-label={`${t("map.field")}: ${header}`} data-column={i}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={IGNORE}>{t("map.ignore")}</SelectItem>
                {importFields.map((f) => (
                  <SelectItem key={f.key} value={f.key}>
                    {t(`fields.${f.key}`)}{f.required ? ` (${t("map.required")})` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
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

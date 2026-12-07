"use client";

import { useTranslations } from "next-intl";
import { useState } from "react";
import { importFields, type ImportFieldKey } from "@/features/import/fields";
import type { ColumnMapping, MappingProblem } from "@/features/import/mapping";
import type { Preview } from "@/features/import/parse";

type Branch = { id: string; name: string };
type Uploaded = { jobId: string; preview: Preview; mapping: ColumnMapping; mappingSource: "saved" | "suggested" };

const uploadErrors = ["tooLarge", "empty", "unsupportedType", "unreadable", "noHeader", "forbidden"] as const;

export function ImportWizard({ branches }: { branches: Branch[] }) {
  const t = useTranslations("import");
  const [branchId, setBranchId] = useState(branches[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploaded, setUploaded] = useState<Uploaded | null>(null);
  const [mapping, setMapping] = useState<ColumnMapping>([]);
  const [saved, setSaved] = useState(false);

  const fieldList = (keys: ImportFieldKey[]) => keys.map((k) => t(`fields.${k}`)).join(", ");

  async function upload(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const file = form.get("file");
    if (!(file instanceof File) || file.size === 0) return setError(t("errors.noFile"));
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/import/files", { method: "POST", body: form });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const code = uploadErrors.find((c) => c === body.error);
        return setError(code ? t(`errors.${code}`) : t("errors.generic"));
      }
      setUploaded(body as Uploaded);
      setMapping((body as Uploaded).mapping);
      setSaved(false);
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
    setSaved(false);
    try {
      const res = await fetch(`/api/import/jobs/${encodeURIComponent(uploaded.jobId)}/mapping`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mapping }),
      });
      const body = await res.json().catch(() => ({}));
      if (res.ok) return setSaved(true);
      const problem = body.problem as MappingProblem | undefined;
      if (problem?.code === "missingRequired" || problem?.code === "duplicateField") {
        return setError(t(`errors.${problem.code}`, { fields: fieldList(problem.fields) }));
      }
      setError(res.status === 403 ? t("errors.forbidden") : t("errors.generic"));
    } catch {
      setError(t("errors.generic"));
    } finally {
      setBusy(false);
    }
  }

  const errorBox = error && (
    <p role="alert" className="rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-800">
      {error}
    </p>
  );

  if (!uploaded) {
    return (
      <section aria-labelledby="step-upload" className="flex flex-col gap-4">
        <h2 id="step-upload" className="text-lg font-medium">{t("steps.upload")}</h2>
        <form onSubmit={upload} className="flex max-w-xl flex-col gap-4">
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium">{t("upload.branch")}</span>
            <select
              name="branchId"
              value={branchId}
              onChange={(e) => setBranchId(e.target.value)}
              className="min-h-11 rounded-md border border-neutral-300 bg-white px-3"
            >
              {branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-sm font-medium">{t("upload.file")}</span>
            <input
              type="file"
              name="file"
              accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"
              className="min-h-11 rounded-md border border-neutral-300 p-2 text-sm"
            />
            <span className="text-sm text-neutral-600">{t("upload.fileHint")}</span>
          </label>
          {errorBox}
          <button
            type="submit"
            disabled={busy}
            className="min-h-11 rounded-md bg-neutral-900 px-4 font-medium text-white disabled:opacity-60 sm:self-start"
          >
            {busy ? t("upload.uploading") : t("upload.submit")}
          </button>
        </form>
      </section>
    );
  }

  const { preview } = uploaded;
  const shown = preview.rows.length;
  return (
    <section aria-labelledby="step-map" className="flex flex-col gap-4">
      <h2 id="step-map" className="text-lg font-medium">{t("steps.map")}</h2>
      <p className="text-sm text-neutral-700">
        {preview.sheetName
          ? t("preview.summary", { sheet: preview.sheetName, total: preview.totalRows, shown })
          : t("preview.summaryCsv", { total: preview.totalRows, shown })}
      </p>
      <p className="text-sm text-neutral-700">
        {t("map.intro")} {uploaded.mappingSource === "saved" ? t("map.saved") : t("map.suggested")}
      </p>

      <ul className="flex flex-col divide-y divide-neutral-200 rounded-md border border-neutral-200">
        {preview.headers.map((header, i) => (
          <li key={i} className="grid grid-cols-1 gap-2 p-3 sm:grid-cols-[1fr_1fr_1.2fr] sm:items-center">
            <div>
              <span className="block text-xs text-neutral-500 sm:hidden">{t("map.column")}</span>
              <span className="font-medium break-words">{header || "—"}</span>
            </div>
            <div className="text-sm text-neutral-600 break-words">
              <span className="text-xs text-neutral-500">{t("map.sample")}: </span>
              {preview.rows.find((r) => r[i])?.[i] ?? "—"}
            </div>
            <label className="flex flex-col gap-1">
              <span className="sr-only">{t("map.field")} — {header}</span>
              <select
                data-column={i}
                value={mapping[i] ?? ""}
                onChange={(e) => {
                  const next = [...mapping];
                  next[i] = (e.target.value || null) as ImportFieldKey | null;
                  setMapping(next);
                  setSaved(false);
                }}
                className="min-h-11 rounded-md border border-neutral-300 bg-white px-3"
              >
                <option value="">{t("map.ignore")}</option>
                {importFields.map((f) => (
                  <option key={f.key} value={f.key}>
                    {t(`fields.${f.key}`)}{f.required ? ` (${t("map.required")})` : ""}
                  </option>
                ))}
              </select>
            </label>
          </li>
        ))}
      </ul>

      {errorBox}
      {saved && (
        <p role="status" className="rounded-md border border-green-300 bg-green-50 p-3 text-sm text-green-800">
          {t("map.savedOk")}
        </p>
      )}
      <div className="flex flex-col gap-2 sm:flex-row">
        <button
          type="button"
          onClick={saveMapping}
          disabled={busy}
          className="min-h-11 rounded-md bg-neutral-900 px-4 font-medium text-white disabled:opacity-60"
        >
          {busy ? t("map.saving") : t("map.save")}
        </button>
        <button
          type="button"
          onClick={() => {
            setUploaded(null);
            setError(null);
            setSaved(false);
          }}
          className="min-h-11 rounded-md border border-neutral-300 px-4 font-medium"
        >
          {t("map.startOver")}
        </button>
      </div>

      <div className="overflow-x-auto rounded-md border border-neutral-200">
        <table className="min-w-full text-left text-sm">
          <caption className="p-2 text-left font-medium">{t("preview.caption")}</caption>
          <thead className="bg-neutral-50">
            <tr>
              {preview.headers.map((h, i) => (
                <th key={i} scope="col" className="px-3 py-2 font-medium whitespace-nowrap">{h}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {preview.rows.map((row, r) => (
              <tr key={r} className="border-t border-neutral-200">
                {row.map((cell, c) => (
                  <td key={c} className="px-3 py-2 whitespace-nowrap">{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

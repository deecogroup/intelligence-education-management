"use client";

import { useTranslations } from "next-intl";
import { useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";
import type { UsedRecord } from "@/features/import/repository";
import type { HistoryRow } from "@/features/import/runtime";
import { appErrorOf } from "@/lib/errors";
import { useImportErrorText } from "./use-error-text";

type Preview = { status: "committed" | "undone"; used: UsedRecord[] };

// Import history (#31): recent imports of the user's branches, with "Hoàn tác" while the job can
// be undone (defaults row 18). Desktop-first; rows stack below the sm breakpoint.
export function ImportHistory({ items, branchNames }: { items: HistoryRow[]; branchNames: Record<string, string> }) {
  const t = useTranslations("import.history");
  const errorText = useImportErrorText();
  const ids = useId();
  const [rows, setRows] = useState(items);
  const [open, setOpen] = useState<HistoryRow | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function load(job: HistoryRow) {
    setPreview(null);
    setError(null);
    try {
      const res = await fetch(`/api/import/jobs/${encodeURIComponent(job.id)}/undo`);
      const body = await res.json().catch(() => null);
      if (!res.ok) return setError(errorText(res.status === 403 ? "forbidden" : res.status === 401 ? { code: "auth.unauthenticated" } : appErrorOf(body), t("failed")));
      setPreview(body as Preview);
    } catch {
      setError(t("failed"));
    }
  }

  function start(job: HistoryRow) {
    setOpen(job);
    void load(job);
  }

  async function undo() {
    if (!open) return;
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/import/jobs/${encodeURIComponent(open.id)}/undo`, { method: "POST" });
      const body = await res.json().catch(() => null);
      if (res.ok) {
        setRows((prev) => prev.map((r) => (r.id === open.id ? { ...r, status: "undone" } : r)));
        toast.success(t("done"));
        setOpen(null);
        return;
      }
      const error = appErrorOf(body);
      setError(errorText(res.status === 403 ? "forbidden" : res.status === 401 ? { code: "auth.unauthenticated" } : error, t("failed")));
      // Blocked or changed meanwhile: show what blocks it now.
      if (error?.code === "import.undo_blocked" || error?.code === "import.undo_changed") await load(open);
    } catch {
      setError(t("failed"));
    } finally {
      setBusy(false);
    }
  }

  const used = preview?.used ?? [];
  // A reason may read differently for a teacher, a room or a class ("đã được xếp lớp" is for students).
  const reasonText = (u: UsedRecord) => (t.has(`reasonsByKind.${u.recordKind}.${u.reason}`) ? t(`reasonsByKind.${u.recordKind}.${u.reason}` as never) : t(`reasons.${u.reason}`));
  return (
    <section aria-labelledby={`${ids}-history`} className="flex flex-col gap-3">
      <h2 id={`${ids}-history`} className="text-lg font-medium">{t("title")}</h2>
      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("empty")}</p>
      ) : (
        <div role="table" aria-label={t("title")} className="flex flex-col divide-y rounded-md border">
          <div role="row" className="hidden gap-3 bg-muted/50 p-3 text-xs font-medium sm:grid sm:grid-cols-[9rem_8rem_7rem_1fr_6rem_8rem_8rem]">
            {(["committedAt", "branch", "kind", "file", "created", "status", "action"] as const).map((h) => (
              <span key={h} role="columnheader">{t(`columns.${h}`)}</span>
            ))}
          </div>
          {rows.map((r) => (
            <div
              key={r.id}
              role="row"
              data-history-job={r.id}
              className="grid grid-cols-1 gap-1 p-3 text-sm sm:grid-cols-[9rem_8rem_7rem_1fr_6rem_8rem_8rem] sm:items-center sm:gap-3"
            >
              <span role="cell" className="tabular-nums">{r.committedAt ?? "—"}</span>
              <span role="cell">{branchNames[r.branchId] ?? "—"}</span>
              <span role="cell">{t(`kinds.${r.kind}`)}</span>
              <span role="cell" className="break-words">{r.fileName}</span>
              <span role="cell" className="tabular-nums">{t(`createdCount.${r.kind}`, { count: r.created })}</span>
              <span role="cell">
                <Badge variant={r.status === "undone" ? "outline" : "success"}>{t(`status.${r.status}`)}</Badge>
              </span>
              <span role="cell">
                {r.status === "committed" && (
                  <Button type="button" variant="outline" size="sm" onClick={() => start(r)} aria-label={t("undoLabel", { file: r.fileName })}>
                    {t("undo")}
                  </Button>
                )}
              </span>
            </div>
          ))}
        </div>
      )}

      <Dialog open={open !== null} onOpenChange={(o) => !o && !busy && setOpen(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("dialog.title")}</DialogTitle>
            <DialogDescription>{open ? t("dialog.file", { file: open.fileName }) : null}</DialogDescription>
          </DialogHeader>
          {!preview && !error && (
            <p role="status" className="text-sm">
              {t("dialog.checking")}
            </p>
          )}
          {preview && used.length > 0 && (
            <div className="flex flex-col gap-2 text-sm" data-undo-blocked>
              <p>{t("dialog.blocked", { count: used.length })}</p>
              <ul className="flex max-h-64 list-disc flex-col gap-1 overflow-y-auto pl-5 break-words">
                {used.map((u, i) => {
                  const reason = reasonText(u);
                  return (
                    <li key={`${u.recordId}-${u.reason}-${i}`} data-used-kind={u.recordKind}>
                      {u.recordKind === "syllabus_lesson"
                        ? t("dialog.usedLesson", { reason })
                        : u.recordKind === "syllabus"
                          ? t("dialog.usedSyllabus", { reason })
                          : u.recordKind === "course"
                            ? t("dialog.usedCourse", { reason })
                            : u.recordKind === "teacher"
                              ? t("dialog.usedTeacher", { name: u.recordName ?? "—", reason })
                              : u.recordKind === "room"
                                ? t("dialog.usedRoom", { name: u.recordName ?? "—", reason })
                                : u.recordKind === "class"
                                  ? t("dialog.usedClass", { name: u.recordName ?? "—", reason })
                                  : u.recordKind === "import_job"
                                    ? t("dialog.usedJob", { reason })
                                    : u.studentCode || u.studentFullName
                                      ? t("dialog.usedStudent", { code: u.studentCode ?? "—", name: u.studentFullName ?? "—", reason })
                                      : u.recordKind === "class_enrolment"
                                        ? t("dialog.usedPlace", { reason })
                                        : t("dialog.usedFamily", { reason })}
                    </li>
                  );
                })}
              </ul>
            </div>
          )}
          {preview && used.length === 0 && open && (
            <p className="text-sm" data-undo-ready>
              {t(`dialog.confirm.${open.kind}`, { count: open.created })}
            </p>
          )}
          {error && (
            <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={busy} onClick={() => setOpen(null)}>
              {t("dialog.close")}
            </Button>
            {preview && used.length === 0 && (
              <Button type="button" variant="destructive" disabled={busy} onClick={() => void undo()}>
                {busy ? t("dialog.undoing") : t("dialog.undo")}
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  );
}

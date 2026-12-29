"use client";

import { ArrowDownIcon, ArrowUpIcon, PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { toast } from "@/components/ui/toaster";
import { CUSTOM_FIELD_LIMITS } from "@/db/schema";
import type { StudentFieldDefinition } from "@/features/student-fields/types";
import type { AppError, Result } from "@/lib/errors";
import { formatDateTime } from "@/lib/format/date";
import { archiveStudentFieldAction, reorderStudentFieldsAction, restoreStudentFieldAction } from "./actions";
import { FieldDialog } from "./field-dialog";

type Dialogs = { kind: "add" } | { kind: "edit"; field: StudentFieldDefinition } | { kind: "remove"; field: StudentFieldDefinition } | null;

// Settings → Thông tin thêm của học viên (issue #172): the fields in use in order (up/down to reorder), then the
// removed ones with "Dùng lại trường". Owner only; the server checks again.
export function StudentFieldsView({ fields, timeZone }: { fields: StudentFieldDefinition[]; timeZone: string }) {
  const t = useTranslations("studentFields");
  const te = useTranslations("errors");
  const router = useRouter();
  const [dialog, setDialog] = useState<Dialogs>(null);
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);
  const inUse = fields.filter((f) => f.status === "active");
  const removed = fields.filter((f) => f.status === "archived");

  function run(action: () => Promise<Result<unknown>>, done: () => void) {
    setError(null);
    startTransition(async () => {
      let result: Result<unknown>;
      try {
        result = await action();
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setError(result.error);
        setDialog(null);
        return;
      }
      done();
      router.refresh();
    });
  }

  function move(index: number, by: -1 | 1) {
    const ids = inUse.map((f) => f.id);
    [ids[index], ids[index + by]] = [ids[index + by], ids[index]];
    run(
      () => reorderStudentFieldsAction({ ids }),
      () => toast.success(t("reordered")),
    );
  }

  return (
    <div className="flex flex-col gap-6">
      {error && (
        <p role="alert" className="rounded-md border border-destructive/30 bg-destructive/5 p-3 text-sm text-destructive" data-testid="fields-error">
          {te(error.code as never)}
        </p>
      )}
      <section className="flex flex-col gap-3" aria-labelledby="fields-in-use">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id="fields-in-use" className="sr-only">
            {t("title")}
          </h2>
          <p className="text-sm text-muted-foreground" data-testid="fields-count">
            {t("inUse", { n: inUse.length })}
          </p>
          <Button onClick={() => setDialog({ kind: "add" })} disabled={inUse.length >= CUSTOM_FIELD_LIMITS.activeFields} data-testid="add-field">
            <PlusIcon aria-hidden />
            {t("add")}
          </Button>
        </div>
        {inUse.length === 0 ? (
          <EmptyState title={t("noFields")} description={t("noFieldsHint")} />
        ) : (
          <ul className="flex flex-col divide-y rounded-lg border bg-card" data-testid="fields-list">
            {inUse.map((f, i) => (
              <li key={f.id} className="flex flex-col gap-3 p-3 md:flex-row md:items-center md:justify-between" data-testid="field-row" data-field-label={f.label}>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <span className="font-medium break-words">{f.label}</span>
                  <div className="flex flex-wrap gap-1.5">
                    <Badge variant="secondary">{t(`types.${f.type === "list" ? "listShort" : f.type}` as never)}</Badge>
                    {f.required && <Badge variant="warning">{t("required")}</Badge>}
                    {f.visibleToTeachers && <Badge variant="success">{t("teachersSee")}</Badge>}
                    {f.visibleToHr && <Badge variant="success">{t("hrSee")}</Badge>}
                    {!f.visibleToTeachers && !f.visibleToHr && <Badge variant="outline">{t("officeOnly")}</Badge>}
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <Button variant="outline" size="icon" aria-label={`${t("moveUp")}: ${f.label}`} disabled={i === 0 || pending} onClick={() => move(i, -1)}>
                    <ArrowUpIcon aria-hidden />
                  </Button>
                  <Button variant="outline" size="icon" aria-label={`${t("moveDown")}: ${f.label}`} disabled={i === inUse.length - 1 || pending} onClick={() => move(i, 1)}>
                    <ArrowDownIcon aria-hidden />
                  </Button>
                  <Button variant="outline" onClick={() => setDialog({ kind: "edit", field: f })}>
                    {t("edit")}
                    <span className="sr-only"> {f.label}</span>
                  </Button>
                  <Button variant="outline" className="border-destructive/40 text-destructive hover:text-destructive" onClick={() => setDialog({ kind: "remove", field: f })}>
                    {t("remove")}
                    <span className="sr-only"> {f.label}</span>
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {removed.length > 0 && (
        <section className="flex flex-col gap-3" aria-labelledby="fields-removed" data-testid="removed-fields">
          <div className="flex flex-col gap-1">
            <h2 id="fields-removed" className="text-lg font-semibold">
              {t("removedTitle")}
            </h2>
            <p className="text-sm text-muted-foreground">{t("removedHint")}</p>
          </div>
          <ul className="flex flex-col divide-y rounded-lg border bg-muted/30">
            {removed.map((f) => (
              <li key={f.id} className="flex flex-col gap-3 p-3 md:flex-row md:items-center md:justify-between" data-testid="removed-row" data-field-label={f.label}>
                <div className="flex min-w-0 flex-col gap-1.5">
                  <span className="font-medium break-words text-muted-foreground">{f.label}</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="secondary">{t(`types.${f.type === "list" ? "listShort" : f.type}` as never)}</Badge>
                    <span className="text-sm text-muted-foreground">{t("removedOn", { date: f.archivedAt ? formatDateTime(new Date(f.archivedAt), timeZone).slice(0, 10) : "", n: f.valueCount })}</span>
                  </div>
                </div>
                <Button
                  variant="outline"
                  disabled={pending}
                  onClick={() =>
                    run(
                      () => restoreStudentFieldAction({ id: f.id, version: f.version }),
                      () => toast.success(t("restoredToast", { label: f.label })),
                    )
                  }
                >
                  {t("restore")}
                  <span className="sr-only"> {f.label}</span>
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      {dialog?.kind === "add" && <FieldDialog key="add" field={null} open onClose={() => setDialog(null)} />}
      {dialog?.kind === "edit" && <FieldDialog key={`edit-${dialog.field.id}-${dialog.field.version}`} field={dialog.field} open onClose={() => setDialog(null)} />}
      {dialog?.kind === "remove" && (
        <Dialog open onOpenChange={(o) => !o && !pending && setDialog(null)}>
          <DialogContent role="alertdialog" data-testid="remove-dialog">
            <DialogHeader>
              <DialogTitle>{t("removeDialog.title", { label: dialog.field.label })}</DialogTitle>
              <DialogDescription className="sr-only">{t("removedHint")}</DialogDescription>
            </DialogHeader>
            <ul className="flex list-disc flex-col gap-2 pl-5 text-sm">
              {([0, 1, 2, 3] as const).map((i) => (
                <li key={i}>{(t as (key: string, values: Record<string, number>) => string)(`removeDialog.items.${i}`, { n: dialog.field.valueCount })}</li>
              ))}
            </ul>
            <DialogFooter>
              <Button variant="outline" onClick={() => setDialog(null)} disabled={pending}>
                {t("removeDialog.keep")}
              </Button>
              <Button
                variant="destructive"
                disabled={pending}
                data-testid="confirm-remove"
                onClick={() => {
                  const f = dialog.field;
                  run(
                    () => archiveStudentFieldAction({ id: f.id, version: f.version }),
                    () => {
                      setDialog(null);
                      toast.success(t("removedToast", { label: f.label, n: f.valueCount }));
                    },
                  );
                }}
              >
                {t("remove")}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

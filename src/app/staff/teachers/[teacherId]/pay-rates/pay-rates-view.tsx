"use client";

import { PencilIcon, Trash2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { RateTable, useRateText } from "@/components/pay-rates/rate-table";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { toast } from "@/components/ui/toaster";
import type { PayRateItem, PayRatesScreen } from "@/features/pay-rates/service";
import type { AppError, Result } from "@/lib/errors";
import { deletePayRateAction } from "./actions";
import { initialSample, PreviewPanel, type Sample } from "./preview-panel";
import { AddRateDialog, EditRateDialog } from "./rate-dialog";

/** Row buttons: 44 px tap targets on phones, compact in the desktop table. */
const ROW_BUTTON = "min-h-touch min-w-touch md:min-h-0 md:min-w-0";

// Teacher profile → Pay rates (issue #141). Per branch: the teacher's rates, newest start first. The owner,
// accountants and HR add, correct and delete; everyone else reads. The preview panel shows which rate applies
// to a sample session, with the form's unsaved rate when asked.
export function PayRatesView({ screen }: { screen: PayRatesScreen }) {
  const t = useTranslations("payRates");
  const text = useRateText();
  const [sample, setSample] = useState<Sample>(() => initialSample(screen));
  const [editing, setEditing] = useState<PayRateItem | null>(null);
  const [deleting, setDeleting] = useState<PayRateItem | null>(null);
  const canAdd = screen.canEdit && screen.branches.some((b) => b.writable);
  const summary = (r: PayRateItem) => `${text.scope(r)}, ${text.amount(r)}`;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="max-w-prose text-sm text-muted-foreground" data-testid="pay-rates-keeps-past-note">
          {t("keepsPastNote")}
        </p>
        {canAdd && <AddRateDialog screen={screen} sample={sample} />}
      </div>

      {screen.branches.length === 0 ? (
        <EmptyState title={t("noBranches")} />
      ) : screen.rates.length === 0 ? (
        <EmptyState title={t("noRatesTitle")} description={t("noRatesBody")} />
      ) : (
        screen.branches.map((b) => {
          const rates = screen.rates.filter((r) => r.branchId === b.id);
          return (
            <Card key={b.id} data-testid="pay-rates-branch" data-branch-id={b.id}>
              <CardHeader>
                <CardTitle>
                  <h2>{b.name}</h2>
                </CardTitle>
              </CardHeader>
              <CardContent>
                {rates.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("noRates")}</p>
                ) : (
                  <RateTable
                    rates={rates}
                    branchName={b.name}
                    renderActions={
                      screen.canEdit
                        ? (r) =>
                            r.canEdit || r.canDelete ? (
                              <div className="flex items-center justify-end gap-2">
                                {r.canEdit && (
                                  <Button type="button" variant="outline" size="sm" className={ROW_BUTTON} aria-label={t("editLabel", { summary: summary(r) })} data-testid="pay-rate-edit" onClick={() => setEditing(r)}>
                                    <PencilIcon aria-hidden />
                                    {t("edit")}
                                  </Button>
                                )}
                                {r.canDelete && (
                                  <Button type="button" variant="outline" size="sm" className={ROW_BUTTON} aria-label={t("deleteLabel", { summary: summary(r) })} data-testid="pay-rate-delete" onClick={() => setDeleting(r)}>
                                    <Trash2Icon aria-hidden />
                                    {t("delete")}
                                  </Button>
                                )}
                              </div>
                            ) : null
                        : undefined
                    }
                  />
                )}
              </CardContent>
            </Card>
          );
        })
      )}

      {screen.branches.length > 0 && <PreviewPanel screen={screen} sample={sample} onSample={setSample} />}

      {editing && <EditRateDialog rate={editing} screen={screen} onClose={() => setEditing(null)} />}
      {deleting && <DeleteDialog rate={deleting} summary={summary(deleting)} onClose={() => setDeleting(null)} />}
    </div>
  );
}

function DeleteDialog({ rate, summary, onClose }: { rate: PayRateItem; summary: string; onClose: () => void }) {
  const t = useTranslations("payRates");
  const te = useTranslations("errors");
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);

  function run() {
    setError(null);
    startTransition(async () => {
      let result: Result<unknown>;
      try {
        result = await deletePayRateAction({ rateId: rate.id, version: rate.version });
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setError(result.error);
        router.refresh();
        return;
      }
      toast.success(t("deleted"));
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="grid-cols-[minmax(0,1fr)]" data-testid="pay-rate-delete-dialog">
        <DialogHeader>
          <DialogTitle>{t("deleteTitle")}</DialogTitle>
          <DialogDescription>{t("deleteIntro")}</DialogDescription>
        </DialogHeader>
        <p className="text-sm font-medium">{summary}</p>
        {error && (
          <p role="alert" className="text-sm text-destructive" data-testid="pay-rate-error">
            {te((Object.values(error.fields ?? {})[0] ?? error.code) as never)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="button" variant="destructive" size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={busy} onClick={run} data-testid="pay-rate-delete-confirm">
            {t("deleteConfirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

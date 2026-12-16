"use client";

import { PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { toast } from "@/components/ui/toaster";
import { formatPercentBp } from "@/features/promotions/form";
import { VOUCHER_STATE_FILTERS, type VoucherState } from "@/features/vouchers/form";
import type { VouchersScreen, VoucherItem } from "@/features/vouchers/service";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { deleteVoucherAction, withdrawVoucherAction } from "../voucher-actions";
import { VoucherFormDialog } from "./voucher-form";

type Act = { item: VoucherItem; action: "withdraw" | "delete" };

/** Classes that turn a table into stacked cards on phones, so no column is hidden behind sideways scroll. */
const STACKED_ON_PHONE =
  "max-md:block max-md:[&_thead]:sr-only max-md:[&_tbody]:block max-md:[&_tr]:flex max-md:[&_tr]:flex-wrap max-md:[&_tr]:items-center max-md:[&_tr]:gap-x-4 max-md:[&_tr]:gap-y-2 max-md:[&_tr]:p-3 max-md:[&_td]:p-0";

const BADGE: Record<VoucherState, "success" | "secondary"> = { active: "success", expired: "secondary", used_up: "secondary", withdrawn: "secondary" };

export function VouchersView({ screen }: { screen: VouchersScreen }) {
  const t = useTranslations("vouchers");
  const [filter, setFilter] = useState<(typeof VOUCHER_STATE_FILTERS)[number]>("all");
  const [act, setAct] = useState<Act | null>(null);
  const visible = screen.vouchers.filter((v) => filter === "all" || v.state === filter);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        {screen.vouchers.length > 0 ? (
          <div role="group" aria-label={t("filters.label")} className="flex flex-wrap gap-2" data-testid="voucher-filters">
            {VOUCHER_STATE_FILTERS.map((s) => (
              <Button key={s} type="button" size="sm" variant={filter === s ? "default" : "outline"} aria-pressed={filter === s} className="min-h-touch md:min-h-0" data-testid={`voucher-filter-${s}`} onClick={() => setFilter(s)}>
                {s === "all" ? t("filters.all") : t(`states.${s}`)}
              </Button>
            ))}
          </div>
        ) : (
          <span />
        )}
        {screen.canCreate && (
          <VoucherFormDialog
            screen={screen}
            trigger={
              <Button size="lg" className="md:h-10 md:px-4 md:text-sm" data-testid="voucher-add">
                <PlusIcon aria-hidden />
                {t("add")}
              </Button>
            }
          />
        )}
      </div>

      {visible.length === 0 ? (
        <EmptyState title={t("empty.title")} description={screen.vouchers.length > 0 ? t("empty.filtered") : screen.canCreate ? t("empty.description") : t("empty.descriptionReadOnly")} />
      ) : (
        <Table className={STACKED_ON_PHONE} data-testid="voucher-table">
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.code")}</TableHead>
              <TableHead>{t("columns.branch")}</TableHead>
              <TableHead>{t("columns.discount")}</TableHead>
              <TableHead>{t("columns.expires")}</TableHead>
              <TableHead>{t("columns.used")}</TableHead>
              <TableHead>{t("columns.state")}</TableHead>
              <TableHead className="text-right">{t("columns.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((v) => (
              <VoucherRow key={v.id} item={v} onAct={(action) => setAct({ item: v, action })} />
            ))}
          </TableBody>
        </Table>
      )}
      {act && <ActDialog key={`${act.action}-${act.item.id}`} act={act} onClose={() => setAct(null)} />}
    </div>
  );
}

function VoucherRow({ item: v, onAct }: { item: VoucherItem; onAct: (a: Act["action"]) => void }) {
  const t = useTranslations("vouchers");
  const discount = v.percentBp !== null ? t("percentOff", { percent: formatPercentBp(v.percentBp) }) : t("amountOff", { amount: formatVnd(v.amountVnd ?? 0) });
  return (
    <TableRow data-testid="voucher-row" data-voucher-id={v.id} data-state={v.state}>
      <TableCell className="min-w-32 font-mono font-medium max-md:w-full" data-testid="voucher-code">
        {v.code}
      </TableCell>
      <TableCell className="min-w-24 whitespace-normal">{v.branchName}</TableCell>
      <TableCell className="whitespace-nowrap font-medium tabular-nums">{discount}</TableCell>
      <TableCell className="whitespace-nowrap">{t("expiresOn", { date: formatDate(v.expiresOn) })}</TableCell>
      <TableCell className="whitespace-nowrap tabular-nums" data-testid="voucher-used">
        {t("usedWithLimit", { used: v.usedCount, limit: v.usageLimit })}
      </TableCell>
      <TableCell>
        <Badge variant={BADGE[v.state]} data-testid="voucher-state">
          {t(`states.${v.state}`)}
        </Badge>
      </TableCell>
      <TableCell className="max-md:ml-auto">
        <div className="flex flex-wrap justify-end gap-2">
          {v.canWithdraw && (
            <Button type="button" variant="outline" size="sm" className="min-h-touch md:min-h-0" data-testid="voucher-withdraw" onClick={() => onAct("withdraw")}>
              {t("withdraw")}
            </Button>
          )}
          {v.canDelete && (
            <Button type="button" variant="ghost" size="sm" className="min-h-touch md:min-h-0" data-testid="voucher-delete" onClick={() => onAct("delete")}>
              {t("delete")}
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}

/** Confirms withdraw or delete. */
function ActDialog({ act, onClose }: { act: Act; onClose: () => void }) {
  const t = useTranslations("vouchers");
  const te = useTranslations("errors");
  const router = useRouter();
  const [busy, startTransition] = useTransition();
  const [error, setError] = useState<AppError | null>(null);
  const { item, action } = act;

  function run() {
    setError(null);
    startTransition(async () => {
      let result: Result<unknown>;
      try {
        const input = { voucherId: item.id, version: item.version };
        result = action === "withdraw" ? await withdrawVoucherAction(input) : await deleteVoucherAction(input);
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setError(result.error);
        router.refresh();
        return;
      }
      toast.success(t(action === "withdraw" ? "withdrawn" : "deleted"));
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="grid-cols-[minmax(0,1fr)]" data-testid="voucher-act-dialog">
        <DialogHeader>
          <DialogTitle>{t(`confirm.${action}Title`)}</DialogTitle>
          <DialogDescription>{t(`confirm.${action}Body`, { code: item.code })}</DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive" data-testid="voucher-act-error">
            {te(error.code as never)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={onClose}>
            {t("confirm.cancel")}
          </Button>
          <Button type="button" variant={action === "delete" ? "destructive" : "default"} size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={busy} onClick={run} data-testid="voucher-act-confirm">
            {busy ? t("confirm.working") : t(action)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

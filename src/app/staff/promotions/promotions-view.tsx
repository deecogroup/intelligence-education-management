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
import { formatPercentBp, PROMOTION_STATE_FILTERS, type PromotionState } from "@/features/promotions/form";
import type { PromotionItem, PromotionsScreen } from "@/features/promotions/service";
import type { AppError, Result } from "@/lib/errors";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { activatePromotionAction, deletePromotionAction, withdrawPromotionAction } from "./actions";
import { PromotionFormDialog } from "./promotion-form";

type Act = { item: PromotionItem; action: "activate" | "withdraw" | "delete" };

/** Classes that turn a table into stacked cards on phones, so no column is hidden behind sideways scroll. */
const STACKED_ON_PHONE =
  "max-md:block max-md:[&_thead]:sr-only max-md:[&_tbody]:block max-md:[&_tr]:flex max-md:[&_tr]:flex-wrap max-md:[&_tr]:items-center max-md:[&_tr]:gap-x-4 max-md:[&_tr]:gap-y-2 max-md:[&_tr]:p-3 max-md:[&_td]:p-0";

const BADGE: Record<PromotionState, "success" | "warning" | "secondary" | "outline" | "destructive"> = {
  active: "success",
  scheduled: "warning",
  draft: "outline",
  expired: "secondary",
  used_up: "secondary",
  withdrawn: "secondary",
};

export function PromotionsView({ screen }: { screen: PromotionsScreen }) {
  const t = useTranslations("promotions");
  const [filter, setFilter] = useState<(typeof PROMOTION_STATE_FILTERS)[number]>("all");
  const [act, setAct] = useState<Act | null>(null);
  const [edit, setEdit] = useState<PromotionItem | null>(null);
  const visible = screen.promotions.filter((p) => filter === "all" || p.state === filter);
  // Sales see only what is active; a filter of one state would be pointless.
  const showFilter = screen.role !== "sales" && screen.promotions.length > 0;
  const isOwner = screen.role === "owner";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        {showFilter ? (
          <div role="group" aria-label={t("filters.label")} className="flex flex-wrap gap-2" data-testid="promotion-filters">
            {PROMOTION_STATE_FILTERS.map((s) => (
              <Button key={s} type="button" size="sm" variant={filter === s ? "default" : "outline"} aria-pressed={filter === s} className="min-h-touch md:min-h-0" data-testid={`filter-${s}`} onClick={() => setFilter(s)}>
                {s === "all" ? t("filters.all") : t(`states.${s}` as never)}
              </Button>
            ))}
          </div>
        ) : (
          <span />
        )}
        {screen.canCreate && <PromotionFormDialog screen={screen} trigger={<Button size="lg" className="md:h-10 md:px-4 md:text-sm" data-testid="promotion-add"><PlusIcon aria-hidden />{isOwner ? t("add") : t("addDraft")}</Button>} />}
      </div>

      {visible.length === 0 ? (
        <EmptyState title={t("empty.title")} description={screen.promotions.length > 0 ? t("empty.filtered") : screen.canCreate ? t("empty.description") : t("empty.descriptionReadOnly")} />
      ) : (
        <Table className={STACKED_ON_PHONE} data-testid="promotion-table">
          <TableHeader>
            <TableRow>
              <TableHead>{t("columns.name")}</TableHead>
              <TableHead>{t("columns.discount")}</TableHead>
              <TableHead>{t("columns.courses")}</TableHead>
              <TableHead>{t("columns.branches")}</TableHead>
              <TableHead>{t("columns.period")}</TableHead>
              <TableHead>{t("columns.used")}</TableHead>
              <TableHead>{t("columns.state")}</TableHead>
              <TableHead className="text-right">{t("columns.actions")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.map((p) => (
              <PromotionRowView key={p.id} item={p} onEdit={() => setEdit(p)} onAct={(action) => setAct({ item: p, action })} />
            ))}
          </TableBody>
        </Table>
      )}

      {edit && <PromotionFormDialog key={`${edit.id}-${edit.version}`} screen={screen} editing={edit} onClose={() => setEdit(null)} />}
      {act && <ActDialog key={`${act.action}-${act.item.id}`} act={act} onClose={() => setAct(null)} />}
    </div>
  );
}

function PromotionRowView({ item: p, onEdit, onAct }: { item: PromotionItem; onEdit: () => void; onAct: (a: Act["action"]) => void }) {
  const t = useTranslations("promotions");
  const discount = p.percentBp !== null ? t("percentOff", { percent: formatPercentBp(p.percentBp) }) : t("amountOff", { amount: formatVnd(p.amountVnd) });
  return (
    <TableRow data-testid="promotion-row" data-promotion-id={p.id} data-state={p.state}>
      <TableCell className="min-w-36 whitespace-normal font-medium max-md:w-full">
        <span data-testid="promotion-name">{p.name}</span>
        {p.kind !== "standard" && (
          <span className="block text-xs font-normal text-muted-foreground" data-testid="promotion-kind-label">
            {t(`kinds.${p.kind}` as never)}
            {p.kind === "early_renewal" && p.renewalWindowDays !== null ? ` · ${t("windowDays", { days: p.renewalWindowDays })}` : ""}
          </span>
        )}
        <span className="block text-xs font-normal text-muted-foreground">{p.combinable ? t("combinableYes") : t("combinableNo")}</span>
      </TableCell>
      <TableCell className="whitespace-nowrap font-medium tabular-nums">{discount}</TableCell>
      <TableCell className="min-w-24 whitespace-normal">{p.allCourses ? t("allCourses") : p.courses.map((c) => c.name).join(", ")}</TableCell>
      <TableCell className="min-w-24 whitespace-normal">{p.allBranches ? t("allBranches") : p.branches.map((b) => b.name).join(", ")}</TableCell>
      <TableCell className="whitespace-nowrap">
        {t("periodFrom", { date: formatDate(p.validFrom) })}
        <span className="block text-xs text-muted-foreground">{p.validTo ? t("periodTo", { date: formatDate(p.validTo) }) : t("noEnd")}</span>
      </TableCell>
      <TableCell className="whitespace-nowrap tabular-nums max-md:before:text-muted-foreground max-md:before:content-[attr(data-label)]" data-label={`${t("columns.used")}: `} data-testid="promotion-used">
        {p.usageLimit !== null ? t("usedWithLimit", { used: p.timesUsed, limit: p.usageLimit }) : t("usedNoLimit", { used: p.timesUsed })}
      </TableCell>
      <TableCell>
        <Badge variant={BADGE[p.state]} data-testid="promotion-state">
          {t(`states.${p.state}` as never)}
        </Badge>
      </TableCell>
      <TableCell className="max-md:ml-auto">
        <div className="flex flex-wrap justify-end gap-2 md:max-xl:flex-col md:max-xl:items-stretch">
          {p.canActivate && (
            <Button type="button" size="sm" className="min-h-touch md:min-h-0" data-testid="promotion-activate" onClick={() => onAct("activate")}>
              {t("activate")}
            </Button>
          )}
          {p.canEdit && (
            <Button type="button" variant="outline" size="sm" className="min-h-touch md:min-h-0" data-testid="promotion-edit" onClick={onEdit}>
              {t("edit")}
            </Button>
          )}
          {p.canWithdraw && (
            <Button type="button" variant="outline" size="sm" className="min-h-touch md:min-h-0" data-testid="promotion-withdraw" onClick={() => onAct("withdraw")}>
              {t("withdraw")}
            </Button>
          )}
          {p.canDelete && (
            <Button type="button" variant="ghost" size="sm" className="min-h-touch md:min-h-0" data-testid="promotion-delete" onClick={() => onAct("delete")}>
              {t("delete")}
            </Button>
          )}
        </div>
      </TableCell>
    </TableRow>
  );
}

/** Confirms activate, withdraw or delete. */
function ActDialog({ act, onClose }: { act: Act; onClose: () => void }) {
  const t = useTranslations("promotions");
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
        const input = { promotionId: item.id, version: item.version };
        result = action === "activate" ? await activatePromotionAction(input) : action === "withdraw" ? await withdrawPromotionAction(input) : await deletePromotionAction(input);
      } catch {
        result = { ok: false, error: { code: "internal" } };
      }
      if (!result.ok) {
        setError(result.error);
        router.refresh();
        return;
      }
      toast.success(t(action === "activate" ? "activated" : action === "withdraw" ? "withdrawn" : "deleted"));
      onClose();
      router.refresh();
    });
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="grid-cols-[minmax(0,1fr)]" data-testid="promotion-act-dialog">
        <DialogHeader>
          <DialogTitle>{t(`confirm.${action}Title` as never)}</DialogTitle>
          <DialogDescription>{action === "activate" ? t("confirm.activateBody", { name: item.name }) : action === "withdraw" ? t("confirm.withdrawBody", { name: item.name }) : t("confirm.deleteBody", { name: item.name })}</DialogDescription>
        </DialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive" data-testid="promotion-act-error">
            {te((Object.values(error.fields ?? {})[0] ?? error.code) as never)}
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="outline" size="lg" className="md:h-10 md:px-4 md:text-sm" onClick={onClose}>
            {t("confirm.cancel")}
          </Button>
          <Button type="button" variant={action === "delete" ? "destructive" : "default"} size="lg" className="md:h-10 md:px-4 md:text-sm" disabled={busy} onClick={run} data-testid="promotion-act-confirm">
            {busy ? t("confirm.working") : t(action)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

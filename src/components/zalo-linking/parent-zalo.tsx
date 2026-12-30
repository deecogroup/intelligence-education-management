"use client";

import { EllipsisVerticalIcon, QrCodeIcon, UnlinkIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { removeZaloLinkAction } from "@/app/staff/students/zalo-actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { toast } from "@/components/ui/toaster";
import { ZaloLinkDialog } from "./link-dialog";

export type ParentZaloProps = {
  studentId: string;
  guardianId: string;
  guardianName: string;
  state: "linked" | "unfollowed" | "none";
  /** Formatted date of the state; null when not linked. */
  since: string | null;
  /** The viewer may make a code and remove the link (`zalo_links` write). */
  canWrite: boolean;
  /** A code is of use: the center has an Official Account, or this is a test deployment. */
  canMakeCode: boolean;
};

const BADGE = { linked: "success", unfollowed: "warning", none: "outline" } as const;

export function ZaloBadge({ state, since }: Pick<ParentZaloProps, "state" | "since">) {
  const t = useTranslations("zaloLinking");
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      <Badge variant={BADGE[state]} data-testid="zalo-badge" data-state={state}>
        {t(`state.${state}`)}
      </Badge>
      {since ? <span className="text-xs text-muted-foreground tabular-nums">{t("since", { date: since })}</span> : null}
    </span>
  );
}

/**
 * One parent's state, with what the viewer may do: a button to show the QR code on the enrolment card
 * (`variant="button"`), a menu with "show QR code" and "remove link" on the student profile (`"menu"`).
 */
export function ParentZalo({ variant, ...p }: ParentZaloProps & { variant: "button" | "menu" }) {
  const t = useTranslations("zaloLinking");
  const [dialog, setDialog] = useState<"qr" | "remove" | null>(null);
  const showQr = p.canWrite && p.canMakeCode && (variant === "menu" || p.state !== "linked");
  const showRemove = variant === "menu" && p.canWrite && p.state !== "none";

  return (
    <span className="flex flex-wrap items-center justify-between gap-2" data-testid="zalo-parent" data-guardian={p.guardianId}>
      <ZaloBadge state={p.state} since={p.since} />
      {variant === "button" && showQr ? (
        <Button type="button" variant="outline" size="sm" className="min-h-touch md:min-h-9" onClick={() => setDialog("qr")}>
          <QrCodeIcon aria-hidden className="size-4" />
          {t("showQr")}
        </Button>
      ) : null}
      {variant === "menu" && (showQr || showRemove) ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="ghost" size="sm" className="min-h-touch min-w-touch md:min-h-9 md:min-w-9" aria-label={t("menu", { name: p.guardianName })}>
              <EllipsisVerticalIcon aria-hidden className="size-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {showQr ? (
              <DropdownMenuItem onSelect={() => setDialog("qr")}>
                <QrCodeIcon aria-hidden />
                {t("showQr")}
              </DropdownMenuItem>
            ) : null}
            {showRemove ? (
              <DropdownMenuItem variant="destructive" onSelect={() => setDialog("remove")}>
                <UnlinkIcon aria-hidden />
                {t("remove.action")}
              </DropdownMenuItem>
            ) : null}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {dialog === "qr" ? (
        <ZaloLinkDialog studentId={p.studentId} guardianId={p.guardianId} guardianName={p.guardianName} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === "remove" ? <RemoveDialog {...p} onClose={() => setDialog(null)} /> : null}
    </span>
  );
}

function RemoveDialog({ studentId, guardianId, guardianName, onClose }: ParentZaloProps & { onClose: () => void }) {
  const t = useTranslations("zaloLinking.remove");
  const te = useTranslations("errors");
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);

  function confirm() {
    setError(null);
    startTransition(async () => {
      try {
        const result = await removeZaloLinkAction({ studentId, guardianId });
        if (!result.ok) return setError(result.error.code);
        toast.success(t("done"));
        onClose();
      } catch {
        setError("internal");
      }
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="zalo-remove-dialog">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("body", { name: guardianName })}</DialogDescription>
        </DialogHeader>
        {error ? (
          <p role="alert" className="text-sm text-destructive" data-testid="zalo-remove-error">
            {te(error as never)}
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button type="button" variant="destructive" disabled={pending} onClick={confirm}>
            {t("confirm")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

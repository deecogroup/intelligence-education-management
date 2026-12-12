"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";
import { approveMessagesAction, discardMessagesAction } from "./actions";

/**
 * Approves or discards waiting messages (issue #130 AC4): one message, or every message the page
 * shows ("Duyệt tất cả" / "Bỏ tất cả", never a server-side "everything"). Discarding and the "all"
 * buttons ask first. The action revalidates the screen in the same round trip.
 */
export function DecisionButton({
  ids,
  decision,
  all = false,
  variant,
}: {
  ids: string[];
  decision: "approve" | "discard";
  all?: boolean;
  variant?: "default" | "outline";
}) {
  const t = useTranslations("messageApproval");
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const needsConfirm = all || decision === "discard";
  const kind = all ? `${decision}All` : decision;

  const submit = () =>
    start(async () => {
      setProblem(null);
      const result = await (decision === "approve" ? approveMessagesAction : discardMessagesAction)({ ids });
      if (result.ok) {
        setOpen(false);
        const { done, skipped } = result.data;
        toast.success(t(decision === "approve" ? "approved" : "discarded", { count: done }));
        if (skipped > 0) toast.info(t("skipped", { count: skipped }));
        return;
      }
      setProblem(t("error"));
    });

  return (
    <>
      <Button
        type="button"
        variant={variant ?? (decision === "approve" ? "default" : "outline")}
        className="h-touch md:h-10"
        disabled={pending || ids.length === 0}
        onClick={() => (needsConfirm ? setOpen(true) : submit())}
        data-testid={`message-${kind}`}
      >
        {t(`button.${kind}`)}
      </Button>
      {problem && !open ? (
        <p role="alert" className="text-sm text-destructive" data-testid="message-decision-problem">
          {problem}
        </p>
      ) : null}
      {needsConfirm ? (
        <Dialog open={open} onOpenChange={(o) => !pending && setOpen(o)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>{t(`button.${kind}`)}</DialogTitle>
              <DialogDescription>{t(`confirm.${kind}`, { count: ids.length })}</DialogDescription>
            </DialogHeader>
            {problem ? (
              <p role="alert" className="text-sm text-destructive" data-testid="message-decision-problem">
                {problem}
              </p>
            ) : null}
            <DialogFooter>
              <Button type="button" variant="outline" className="h-touch md:h-10" onClick={() => setOpen(false)} disabled={pending}>
                {t("confirmNo")}
              </Button>
              <Button type="button" className="h-touch md:h-10" onClick={submit} disabled={pending} data-testid={`message-${kind}-confirm`}>
                {pending ? t("working") : t(`button.${kind}`)}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </>
  );
}

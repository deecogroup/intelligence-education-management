"use client";

import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";
import { retryMessageAction } from "../actions";

/** The retry by hand of a failed message (issue #131 AC4): a confirmation, then one action; once only. */
export function RetryButton({ messageId }: { messageId: string }) {
  const t = useTranslations("messageLog.retry");
  const [open, setOpen] = useState(false);
  const [pending, start] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  // Set by a refusal: the screen is stale, so the button goes and the reason stays (no server refresh).
  const [refused, setRefused] = useState<string | null>(null);

  const submit = () =>
    start(async () => {
      setProblem(null);
      const result = await retryMessageAction({ id: messageId });
      if (result.ok) {
        setOpen(false);
        toast.success(t("done"));
        return; // the action revalidated the page: the fresh render arrives with the response (no view entry, #314)
      }
      const text = "reason" in result ? t(`result.${result.reason}`) : t("result.error");
      // A refusal means the screen is stale (already retried): the action does not refresh it.
      if ("reason" in result) {
        setOpen(false);
        setRefused(text);
      } else setProblem(text);
    });

  if (refused) {
    return (
      <p role="alert" className="text-sm text-destructive" data-testid="message-retry-problem">
        {refused}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-2">
      <Button type="button" className="h-touch md:h-10" onClick={() => setOpen(true)} data-testid="message-retry">
        {t("button")}
      </Button>
      <p className="text-sm text-muted-foreground">{t("once")}</p>
      <Dialog open={open} onOpenChange={(o) => !pending && setOpen(o)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("button")}</DialogTitle>
            <DialogDescription>{t("confirm")}</DialogDescription>
          </DialogHeader>
          {problem ? (
            <p role="alert" className="text-sm text-destructive" data-testid="message-retry-problem">
              {problem}
            </p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" className="h-touch md:h-10" onClick={() => setOpen(false)} disabled={pending}>
              {t("confirmNo")}
            </Button>
            <Button type="button" className="h-touch md:h-10" onClick={submit} disabled={pending} data-testid="message-retry-confirm">
              {pending ? t("sending") : t("confirmYes")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

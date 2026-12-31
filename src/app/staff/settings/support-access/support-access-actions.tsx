"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { toast } from "@/components/ui/toaster";
import { cancelSupportApprovalAction, decideSupportAccessAction, endSupportAccessAction } from "@/features/support-access/center/actions";
import type { Result } from "@/lib/errors";

/** Runs a step, says what happened and reloads the list (also after a refusal: the request has changed). */
function useStep() {
  const router = useRouter();
  const errors = useTranslations("errors");
  const [pending, startTransition] = useTransition();
  const run = (action: () => Promise<Result<null>>, done: string, after?: () => void) =>
    startTransition(async () => {
      const result = await action();
      if (result.ok) toast.success(done);
      else toast.error(errors(result.error.code as Parameters<typeof errors>[0]));
      after?.();
      router.refresh();
    });
  return { pending, run };
}

/** Phone first: the two buttons stay at the bottom of the screen while the request is read. */
export function DecideButtons({ id }: { id: string }) {
  const t = useTranslations("supportAccess");
  const { pending, run } = useStep();
  const decide = (decision: "approved" | "declined") =>
    run(() => decideSupportAccessAction({ id, decision }), t(decision === "approved" ? "approvedToast" : "declinedToast"));
  return (
    <div className="sticky bottom-0 grid grid-cols-2 gap-2 border-t bg-background py-3 md:static md:flex md:justify-end md:border-0 md:py-0">
      <Button type="button" variant="outline" size="lg" className="min-h-13 md:min-h-touch md:min-w-36" disabled={pending} onClick={() => decide("declined")}>
        {t("decline")}
      </Button>
      <Button type="button" size="lg" className="min-h-13 md:min-h-touch md:min-w-36" disabled={pending} onClick={() => decide("approved")}>
        {t("approve")}
      </Button>
    </div>
  );
}

export function CancelApprovalButton({ id }: { id: string }) {
  const t = useTranslations("supportAccess");
  const { pending, run } = useStep();
  return (
    <div>
      <Button type="button" variant="outline" size="lg" className="max-sm:w-full" disabled={pending} onClick={() => run(() => cancelSupportApprovalAction({ id }), t("cancelledToast"))}>
        {t("cancelApproval")}
      </Button>
    </div>
  );
}

export function EndNowButton({ id, code }: { id: string; code: string }) {
  const t = useTranslations("supportAccess");
  const [confirming, setConfirming] = useState(false);
  const { pending, run } = useStep();
  return (
    <>
      <Button type="button" variant="destructive" size="lg" className="w-full" onClick={() => setConfirming(true)}>
        {t("endNow")}
      </Button>
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{t("endTitle")}</DialogTitle>
            <DialogDescription>{t("endBody", { code })}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setConfirming(false)}>
              {t("keep")}
            </Button>
            <Button type="button" variant="destructive" disabled={pending} data-testid="support-end-confirm" onClick={() => run(() => endSupportAccessAction({ id }), t("endedToast"), () => setConfirming(false))}>
              {t("endNow")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

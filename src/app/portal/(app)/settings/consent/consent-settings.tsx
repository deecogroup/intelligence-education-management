"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { changeConsentAction } from "./actions";

type Decision = "granted" | "withdrawn" | null;
type Scope = "messages" | "portal" | "data_use";
export type ChildView = {
  studentId: string;
  fullName: string;
  isSelf: boolean;
  isAdult: boolean;
  canChange: boolean;
  visible: boolean;
  scopes: Record<Scope, { decision: Decision; date: string | null }>;
};

// One card per child (or the adult student themselves), one row per scope with the dated decision.
// Messages flip at once; withdrawing the portal goes through a confirmation dialog (with the
// sign-out warning for the last child). The server decides; this only asks and refreshes.
export function ConsentSettings({ items }: { items: ChildView[] }) {
  const t = useTranslations("portalConsentSettings");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [confirming, setConfirming] = useState<ChildView | null>(null);
  const lastChild = items.filter((c) => c.visible).length <= 1;

  function change(child: ChildView, scope: "messages" | "portal", decision: "granted" | "withdrawn", done: string) {
    startTransition(async () => {
      // When nothing is left to show the action redirects to the sign-in page and does not return.
      const r = await changeConsentAction({ studentId: child.studentId, scope, decision, ...(scope === "portal" && decision === "withdrawn" ? { confirm: true } : {}) });
      if (r && !r.ok) {
        toast.error(t("failed"));
        return;
      }
      setConfirming(null);
      toast.success(done);
      router.refresh();
    });
  }

  return (
    <>
      {items.map((c) => (
        <ChildCard key={c.studentId} child={c} busy={pending} onChange={change} onConfirm={() => setConfirming(c)} />
      ))}
      <Dialog open={confirming !== null} onOpenChange={(o) => !o && !pending && setConfirming(null)}>
        {confirming && (
          <DialogContent role="alertdialog" data-testid="consent-confirm">
            <DialogHeader>
              <DialogTitle>{confirming.isSelf ? t("confirm.titleSelf") : t("confirm.titleChild", { name: confirming.fullName })}</DialogTitle>
            </DialogHeader>
            <DialogDescription asChild>
            <ul className="flex list-disc flex-col gap-2 pl-5 text-sm">
              {(confirming.isSelf
                ? [t("confirm.selfSeeNo"), t("confirm.parentsToo"), t("confirm.kept"), lastChild ? t("confirm.lastSelf") : t("confirm.againOkSelf")]
                : [t("confirm.parentSeeNo"), t("confirm.kept"), lastChild ? t("confirm.lastChild") : t("confirm.againOk")]
              ).map((x, i, all) => (
                <li key={i} className={lastChild && i === all.length - 1 ? "font-semibold" : undefined} data-testid={lastChild && i === all.length - 1 ? "consent-last-warning" : undefined}>
                  {x}
                </li>
              ))}
            </ul>
            </DialogDescription>
            <DialogFooter>
              <Button type="button" variant="outline" disabled={pending} onClick={() => setConfirming(null)}>
                {t("confirm.keep")}
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={pending}
                aria-busy={pending || undefined}
                onClick={() =>
                  change(confirming, "portal", "withdrawn", confirming.isSelf ? t("toastPortalWithdrawnSelf") : t("toastPortalWithdrawn", { name: confirming.fullName }))
                }
              >
                {t("confirm.withdraw")}
              </Button>
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>
    </>
  );
}

function ChildCard({
  child: c,
  busy,
  onChange,
  onConfirm,
}: {
  child: ChildView;
  busy: boolean;
  onChange: (c: ChildView, scope: "messages" | "portal", decision: "granted" | "withdrawn", done: string) => void;
  onConfirm: () => void;
}) {
  const t = useTranslations("portalConsentSettings");
  const name = c.isSelf ? t("self") : t("child", { name: c.fullName });
  const portalWithdrawn = c.scopes.portal.decision === "withdrawn";
  const notice = !c.canChange
    ? portalWithdrawn
      ? `${t("adultReadOnlyParent")} ${t("hiddenNoticeParentOfAdult")}`
      : t("adultReadOnlyParent")
    : portalWithdrawn
      ? t(c.isSelf ? "hiddenNoticeSelf" : "hiddenNotice")
      : null;
  const portalCopy = c.isSelf ? "scopes.portalStudent" : "scopes.portal";

  return (
    <section data-testid="consent-settings-child" aria-labelledby={`consent-h-${c.studentId}`}>
    <Card>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <h2 id={`consent-h-${c.studentId}`} className="text-base">{name}</h2>
          {c.isAdult && !c.isSelf && <Badge variant="outline">{t("adultBadge")}</Badge>}
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {notice && (
          <p className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm" data-testid="consent-notice">
            {notice}
          </p>
        )}
        {(["messages", "portal", "data_use"] as const).map((scope) => {
          const state = c.scopes[scope];
          const label = t(scope === "portal" ? `${portalCopy}.label` : `scopes.${scope}.label`);
          const description = t(scope === "portal" ? `${portalCopy}.description` : `scopes.${scope}.description`);
          const granted = state.decision === "granted";
          // Portal: on unless withdrawn (the rule eligibility uses), so no decision still offers withdraw.
          const on = scope === "portal" ? state.decision !== "withdrawn" : granted;
          const undecidedMessages = scope === "messages" && state.decision === null;
          const editable = c.canChange && scope !== "data_use";
          return (
            <div key={scope} className="flex flex-col gap-2 border-t pt-4 first:border-t-0 first:pt-0" data-testid={`consent-scope-${scope}`}>
              <div className="flex items-start justify-between gap-3">
                <div className="flex flex-col gap-1">
                  <span className="text-sm font-medium">{label}</span>
                  <p className="text-sm text-muted-foreground">{description}</p>
                </div>
                <Badge variant={granted ? "success" : "warning"} data-testid={`consent-chip-${scope}`}>
                  {state.decision === null ? t("notDecided") : granted ? t("granted") : t("withdrawn")}
                </Badge>
              </div>
              {state.date && (
                <p className="text-xs max-sm:text-sm text-muted-foreground" data-testid={`consent-date-${scope}`}>
                  {t(granted ? "grantedOn" : "withdrawnOn", { date: state.date })}
                </p>
              )}
              {scope === "messages" && editable && granted && (
                <p className="text-xs text-muted-foreground">{t(c.isSelf ? "messagesWithdrawHintStudent" : "messagesWithdrawHint")}</p>
              )}
              {scope === "data_use" && <p className="text-xs text-muted-foreground">{t("dataUseFixed")}</p>}
              {editable && undecidedMessages && (
                <div className="flex flex-col gap-2 md:flex-row">
                  <Button
                    type="button"
                    className="w-full max-md:min-h-touch md:w-auto md:flex-1"
                    disabled={busy}
                    aria-label={t("agreeLabel", { scope: label, name })}
                    onClick={() => onChange(c, "messages", "granted", t("toastMessagesGranted"))}
                  >
                    {t("agree")}
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    className="w-full max-md:min-h-touch md:w-auto md:flex-1"
                    disabled={busy}
                    aria-label={t("declineLabel", { scope: label, name })}
                    onClick={() => onChange(c, "messages", "withdrawn", t("toastMessagesWithdrawn"))}
                  >
                    {t("decline")}
                  </Button>
                </div>
              )}
              {editable && !undecidedMessages && (
                <Button
                  type="button"
                  variant={on ? "outline" : "default"}
                  className="w-full max-md:min-h-touch"
                  disabled={busy}
                  aria-label={t(on ? "withdrawLabel" : "grantAgainLabel", { scope: label, name })}
                  onClick={() => {
                    if (scope === "portal" && on) return onConfirm();
                    if (scope === "portal") return onChange(c, "portal", "granted", t("toastPortalGranted"));
                    onChange(c, "messages", on ? "withdrawn" : "granted", t(on ? "toastMessagesWithdrawn" : "toastMessagesGranted"));
                  }}
                >
                  {t(on ? "withdraw" : "grantAgain")}
                </Button>
              )}
            </div>
          );
        })}
      </CardContent>
    </Card>
    </section>
  );
}

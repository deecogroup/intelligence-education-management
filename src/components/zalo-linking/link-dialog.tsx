"use client";

import { CheckIcon, CopyIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { createZaloLinkCodeAction, getZaloLinkCodeStateAction, type ZaloCodeView } from "@/app/staff/students/zalo-actions";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

/** How often the dialog asks what became of its code, and for how long (ADR 0029 §6). */
export const POLL_MS = 4_000;
export const POLL_LIMIT_MS = 10 * 60_000;

type Outcome = "waiting" | "linked" | "already_linked" | "expired";
type View =
  | { step: "creating" }
  | { step: "failed"; error: string }
  | { step: "code"; code: ZaloCodeView; outcome: Outcome; checkFailed: boolean; stopped: boolean };

/** The QR dialog of one parent. Mounted only while open: each opening makes a new code. */
export function ZaloLinkDialog({
  studentId,
  guardianId,
  guardianName,
  onClose,
}: {
  studentId: string;
  guardianId: string;
  guardianName: string;
  onClose: () => void;
}) {
  const t = useTranslations("zaloLinking.dialog");
  const te = useTranslations("errors");
  const ids = useId();
  const [view, setView] = useState<View>({ step: "creating" });
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);
  const [round, setRound] = useState(0);
  const created = useRef(-1);

  useEffect(() => {
    // Once per round, also when React runs effects twice: a second code would end the first.
    if (created.current === round) return;
    created.current = round;
    void (async () => {
      try {
        const result = await createZaloLinkCodeAction({ studentId, guardianId });
        setView(
          result.ok
            ? { step: "code", code: result.data, outcome: "waiting", checkFailed: false, stopped: false }
            : { step: "failed", error: result.error.code },
        );
      } catch {
        setView({ step: "failed", error: "internal" });
      }
    })();
  }, [round, studentId, guardianId]);

  const codeId = view.step === "code" ? view.code.codeId : null;
  const polling = view.step === "code" && view.outcome === "waiting" && !view.stopped;

  const check = useCallback(
    async (id: string) => {
      let state: string | null = null;
      try {
        const result = await getZaloLinkCodeStateAction({ studentId, codeId: id });
        if (result.ok) state = result.data.state;
      } catch {
        // Shown as "could not check"; the next round tries again.
      }
      setView((v) => {
        if (v.step !== "code" || v.code.codeId !== id) return v;
        if (state === null) return { ...v, checkFailed: true };
        const outcome: Outcome = state === "waiting" || state === "linked" || state === "already_linked" ? state : "expired";
        return { ...v, outcome, checkFailed: false };
      });
    },
    [studentId],
  );

  useEffect(() => {
    if (!polling || !codeId) return;
    const started = Date.now();
    let timer: ReturnType<typeof setTimeout>;
    let over = false;
    const next = () => {
      timer = setTimeout(async () => {
        if (Date.now() - started >= POLL_LIMIT_MS) {
          setView((v) => (v.step === "code" ? { ...v, stopped: true } : v));
          return;
        }
        if (document.visibilityState === "visible") await check(codeId);
        if (!over) next();
      }, POLL_MS);
    };
    next();
    return () => {
      over = true;
      clearTimeout(timer);
    };
  }, [polling, codeId, check]);

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  }

  function renew() {
    setCopied(null);
    setView({ step: "creating" });
    setRound((r) => r + 1);
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-testid="zalo-dialog">
        <DialogHeader>
          <DialogTitle>{t("title", { name: guardianName })}</DialogTitle>
          <DialogDescription>{t("description")}</DialogDescription>
        </DialogHeader>

        {view.step === "creating" ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("creating")}
          </p>
        ) : view.step === "failed" ? (
          <p role="alert" className="text-sm text-destructive" data-testid="zalo-dialog-error">
            {te(view.error as never)}
          </p>
        ) : view.outcome === "waiting" ? (
          <div className="flex flex-col gap-3">
            <svg
              viewBox={`0 0 ${view.code.qr.size} ${view.code.qr.size}`}
              role="img"
              aria-label={t("qrAlt")}
              shapeRendering="crispEdges"
              className="mx-auto aspect-square w-full max-w-56 rounded-md border bg-white"
              data-testid="zalo-qr"
            >
              <path d={view.code.qr.path} fill="#000" />
            </svg>
            <dl className="flex flex-col items-center gap-0.5 text-center">
              <dt className="text-sm text-muted-foreground">{t("codeLabel")}</dt>
              <dd className="font-mono text-lg font-semibold break-all select-all" data-testid="zalo-code">
                {view.code.code}
              </dd>
              <dd className="text-xs text-muted-foreground tabular-nums">{t("validUntil", { time: view.code.validUntil })}</dd>
            </dl>
            <div className="flex flex-col gap-1.5">
              <Label htmlFor={`${ids}-link`}>{t("link")}</Label>
              <Input id={`${ids}-link`} readOnly value={view.code.url} onFocus={(e) => e.currentTarget.select()} data-testid="zalo-link" />
              <Button type="button" variant="outline" className="min-h-touch md:min-h-10" onClick={() => copy(view.code.url)}>
                {copied === "yes" ? <CheckIcon aria-hidden className="size-4" /> : <CopyIcon aria-hidden className="size-4" />}
                {copied === "yes" ? t("copied") : t("copyLink")}
              </Button>
              {copied === "failed" ? (
                <p role="alert" className="text-sm text-destructive">
                  {t("copyFailed")}
                </p>
              ) : null}
            </div>
            <p role="status" className="text-sm text-muted-foreground" data-testid="zalo-status" data-state={view.stopped ? "stopped" : view.checkFailed ? "check-failed" : "waiting"}>
              {view.stopped ? t("stopped") : view.checkFailed ? t("checkFailed") : t("waiting")}
            </p>
          </div>
        ) : (
          <p
            role="status"
            data-testid="zalo-status"
            data-state={view.outcome}
            className={
              view.outcome === "linked"
                ? "rounded-md border border-success/40 bg-success/10 px-3 py-2 text-sm"
                : "rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm"
            }
          >
            {t(view.outcome === "linked" ? "linked" : view.outcome === "already_linked" ? "alreadyLinked" : "expired")}
          </p>
        )}

        <DialogFooter>
          <Button type="button" variant="outline" onClick={onClose}>
            {t("close")}
          </Button>
          {view.step === "failed" && view.error !== "zalo_links.guardian_shared_other_branch" ? (
            <Button type="button" onClick={renew}>
              {t("retry")}
            </Button>
          ) : null}
          {view.step === "code" && view.stopped && view.outcome === "waiting" ? (
            <Button
              type="button"
              onClick={() => {
                const id = view.code.codeId;
                setView({ ...view, stopped: false, checkFailed: false });
                void check(id);
              }}
            >
              {t("checkAgain")}
            </Button>
          ) : null}
          {view.step === "code" && view.outcome === "expired" ? (
            <Button type="button" onClick={renew}>
              {t("newCode")}
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

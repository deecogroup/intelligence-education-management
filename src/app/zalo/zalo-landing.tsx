"use client";

import { CheckIcon, CopyIcon, ExternalLinkIcon } from "lucide-react";
import { useTranslations } from "next-intl";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { codeFromHash, zaloOaUrl } from "@/features/zalo-linking/code-shape";

const subscribe = (onChange: () => void) => {
  window.addEventListener("hashchange", onChange);
  return () => window.removeEventListener("hashchange", onChange);
};

/** The three steps: copy the code, open Zalo and follow, send. */
export function ZaloLanding({ centerName, accountId, testMode }: { centerName: string; accountId: string | null; testMode: boolean }) {
  const t = useTranslations("zaloPage");
  // The server never sees the part after "#": null until the browser has read it.
  const hash = useSyncExternalStore(subscribe, () => window.location.hash, () => null);
  const code = hash === null ? null : codeFromHash(hash);
  const [copied, setCopied] = useState<"yes" | "failed" | null>(null);

  async function copy(value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopied("yes");
    } catch {
      setCopied("failed");
    }
  }

  if (hash === null) return <Message title={t("title", { center: centerName })} body={t("loading")} state="loading" />;
  if (accountId === null && !testMode) return <Message title={t("notConnected.title")} body={t("notConnected.body")} state="not-connected" />;
  if (code === null) return <Message title={t("noCode.title")} body={t("noCode.body")} state="no-code" />;

  return (
    <Card data-testid="zalo-page" data-state="code">
      <CardHeader>
        <CardTitle>
          <h1 className="text-xl">{t("title", { center: centerName })}</h1>
        </CardTitle>
        <CardDescription>{t("intro")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <ol className="flex flex-col gap-5">
          <Step number={1} title={t("step1")}>
            <p className="rounded-md border bg-muted px-3 py-3 text-center font-mono text-xl font-semibold break-all select-all" aria-label={t("codeLabel")} data-testid="zalo-page-code">
              {code}
            </p>
            <Button type="button" size="lg" className="w-full" onClick={() => copy(code)}>
              {copied === "yes" ? <CheckIcon aria-hidden className="size-4" /> : <CopyIcon aria-hidden className="size-4" />}
              {copied === "yes" ? t("copied") : t("copy")}
            </Button>
            {copied === "failed" ? (
              <p role="alert" className="text-sm text-destructive">
                {t("copyFailed")}
              </p>
            ) : null}
          </Step>
          <Step number={2} title={t("step2")}>
            {accountId === null ? (
              <p role="status" className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm" data-testid="zalo-page-test-mode">
                {t("testMode")}
              </p>
            ) : (
              <Button asChild size="lg" variant="outline" className="w-full">
                <a href={zaloOaUrl(accountId)} rel="noreferrer">
                  <ExternalLinkIcon aria-hidden className="size-4" />
                  {t("open")}
                </a>
              </Button>
            )}
          </Step>
          <Step number={3} title={t("step3")}>
            <p className="text-sm text-muted-foreground">{t("done")}</p>
          </Step>
        </ol>
        <p className="text-xs text-muted-foreground">{t("privacy")}</p>
      </CardContent>
    </Card>
  );
}

function Step({ number, title, children }: { number: number; title: string; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span aria-hidden className="flex size-7 shrink-0 items-center justify-center rounded-full bg-primary text-sm font-semibold text-primary-foreground">
        {number}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        {children}
      </div>
    </li>
  );
}

function Message({ title, body, state }: { title: string; body: string; state: string }) {
  return (
    <Card data-testid="zalo-page" data-state={state}>
      <CardHeader>
        <CardTitle>
          <h1 className="text-xl">{title}</h1>
        </CardTitle>
        <CardDescription>{body}</CardDescription>
      </CardHeader>
    </Card>
  );
}

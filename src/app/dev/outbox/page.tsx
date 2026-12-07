import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { env, isDevLike } from "@/lib/env";
import { readOutbox } from "@/lib/messaging/one-time-code";
import { getCurrentSite } from "@/lib/tenancy/current";
import { SendTestForm } from "./send-test-form";

export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * Fake outbox (issue #42, ADR 0009 §4): the one-time code messages the fake channel kept for
 * this center. Development and test deployments only; proxy.ts answers 404 everywhere else and
 * this page checks again. No sign-in: it exists so developers and Playwright can read codes.
 */
export default function DevOutboxPage() {
  return (
    <Suspense>
      <Outbox />
    </Suspense>
  );
}

async function Outbox() {
  await connection(); // the outbox changes on every request: never prerendered or cached
  if (!isDevLike(env())) notFound();
  const site = await getCurrentSite();
  if (site.kind !== "tenant") notFound();
  const t = await getTranslations("devOutbox");
  const format = await getFormatter();
  const entries = readOutbox(site.tenant.tenantId);
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 lg:p-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <p className="text-muted-foreground text-sm">{t("description")}</p>
      </header>
      <SendTestForm />
      {entries.length === 0 ? (
        <p className="text-muted-foreground text-sm" data-testid="outbox-empty">
          {t("empty")}
        </p>
      ) : (
        <ol className="flex flex-col gap-3" data-testid="outbox-list">
          {entries.map((e) => (
            <li key={e.id}>
              <Card data-testid="outbox-entry" data-phone={e.phone}>
                <CardContent className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                  <span className="text-muted-foreground">{t("phone")}</span>
                  <span data-testid="outbox-phone">{e.phone}</span>
                  <span className="text-muted-foreground">{t("code")}</span>
                  <span className="font-mono text-base font-semibold" data-testid="outbox-code">
                    {e.code}
                  </span>
                  <span className="text-muted-foreground">{t("text")}</span>
                  <span className="break-words" data-testid="outbox-text">
                    {e.text}
                  </span>
                  <span className="text-muted-foreground">{t("sentAt")}</span>
                  <time dateTime={e.sentAt.toISOString()}>
                    {format.dateTime(e.sentAt, { dateStyle: "short", timeStyle: "medium" })}
                  </time>
                </CardContent>
              </Card>
            </li>
          ))}
        </ol>
      )}
    </main>
  );
}

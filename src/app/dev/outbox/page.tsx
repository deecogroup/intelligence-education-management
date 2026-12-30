import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getFormatter, getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { Card, CardContent } from "@/components/ui/card";
import { env, isDevLike } from "@/lib/env";
import { readEmailOutbox } from "@/lib/messaging/email";
import { readOutbox } from "@/lib/messaging/one-time-code";
import { readQueueOutbox } from "@/lib/messaging/queue/outbox";
import { MESSAGE_TEMPLATE_SOURCES } from "@/lib/messaging/templates/catalog";
import { getCurrentSite } from "@/lib/tenancy/current";
import { SendTestForm } from "./send-test-form";

export const metadata: Metadata = { robots: { index: false, follow: false } };

/**
 * Fake outbox (issue #42, ADR 0009 §4): the one-time code messages the fake channel kept for
 * this center, and (issue #80) the family messages the queue worker delivered through the fake
 * channel, read from the message table. Development and test deployments only; proxy.ts answers
 * 404 everywhere else and this page checks again. No sign-in: it exists so developers and
 * Playwright can read codes and messages.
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
  const tTypes = await getTranslations("messageTemplates.types");
  const format = await getFormatter();
  const entries = readOutbox(site.tenant.tenantId);
  const queued = await readQueueOutbox(site.tenant.tenantId);
  const emails = readEmailOutbox(site.tenant.tenantId);
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 p-4 lg:p-8">
      <header className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <p className="text-muted-foreground text-sm">{t("description")}</p>
      </header>
      <h2 className="text-lg font-semibold">{t("codesTitle")}</h2>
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
      <section className="flex flex-col gap-3" aria-labelledby="queue-outbox-title">
        <header className="flex flex-col gap-1">
          <h2 id="queue-outbox-title" className="text-lg font-semibold">
            {t("queueTitle")}
          </h2>
          <p className="text-muted-foreground text-sm">{t("queueDescription")}</p>
        </header>
        {queued.length === 0 ? (
          <p className="text-muted-foreground text-sm" data-testid="queue-outbox-empty">
            {t("queueEmpty")}
          </p>
        ) : (
          <ol className="flex flex-col gap-3" data-testid="queue-outbox-list">
            {queued.map((m) => (
              <li key={m.id}>
                <Card data-testid="queue-outbox-entry" data-type={m.messageType} data-phone={m.phone ?? ""}>
                  <CardContent className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                    <span className="text-muted-foreground">{t("messageType")}</span>
                    <span>{tTypes(TYPE_KEYS[m.messageType])}</span>
                    <span className="text-muted-foreground">{t("recipient")}</span>
                    <span>
                      {t(`recipientKinds.${m.recipientKind}`)}
                      {m.phone ? ` · ${m.phone}` : ""}
                    </span>
                    <span className="text-muted-foreground">{t("route")}</span>
                    <span>{m.route ? t(`routes.${m.route}`) : ""}</span>
                    <span className="text-muted-foreground">{t("text")}</span>
                    <span className="break-words whitespace-pre-line" data-testid="queue-outbox-text">
                      {m.text}
                    </span>
                    <span className="text-muted-foreground">{t("sentAt")}</span>
                    <time dateTime={m.sentAt.toISOString()}>
                      {format.dateTime(m.sentAt, { dateStyle: "short", timeStyle: "medium" })}
                    </time>
                    {m.buttons.length > 0 ? (
                      <>
                        <span className="text-muted-foreground">{t("buttons")}</span>
                        <ul className="flex flex-col gap-2">
                          {m.buttons.map((b) => (
                            <li key={b.kind === "quick_reply" ? b.payload : b.url} className="rounded-md border px-3 py-2" data-testid="queue-outbox-button">
                              <span className="block font-medium">{b.title}</span>
                              <code className="text-muted-foreground block text-xs break-all">{b.kind === "quick_reply" ? b.payload : b.url}</code>
                            </li>
                          ))}
                        </ul>
                      </>
                    ) : null}
                  </CardContent>
                </Card>
              </li>
            ))}
          </ol>
        )}
      </section>
      <section className="flex flex-col gap-3" aria-labelledby="email-outbox-title">
        <header className="flex flex-col gap-1">
          <h2 id="email-outbox-title" className="text-lg font-semibold">
            {t("emailTitle")}
          </h2>
          <p className="text-muted-foreground text-sm">{t("emailDescription")}</p>
        </header>
        {emails.length === 0 ? (
          <p className="text-muted-foreground text-sm" data-testid="email-outbox-empty">
            {t("emailEmpty")}
          </p>
        ) : (
          <ol className="flex flex-col gap-3" data-testid="email-outbox-list">
            {emails.map((m) => (
              <li key={m.id}>
                <Card data-testid="email-outbox-entry" data-to={m.to}>
                  <CardContent className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
                    <span className="text-muted-foreground">{t("emailTo")}</span>
                    <span className="break-all">{m.to}</span>
                    <span className="text-muted-foreground">{t("emailSubject")}</span>
                    <span className="break-words">{m.subject}</span>
                    <span className="text-muted-foreground">{t("text")}</span>
                    <span className="break-words whitespace-pre-line" data-testid="email-outbox-text">
                      {m.text}
                    </span>
                    <span className="text-muted-foreground">{t("sentAt")}</span>
                    <time dateTime={m.sentAt.toISOString()}>
                      {format.dateTime(m.sentAt, { dateStyle: "short", timeStyle: "medium" })}
                    </time>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ol>
        )}
      </section>
    </main>
  );
}

/** i18n key of each message type's name (messageTemplates.types). */
const TYPE_KEYS = Object.fromEntries(MESSAGE_TEMPLATE_SOURCES.map((s) => [s.type, s.i18nKey])) as Record<string, string>;

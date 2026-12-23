"use client";

import type { ReactNode } from "react";
import { NextIntlClientProvider, useLocale, useMessages, useTimeZone, type AbstractIntlMessages } from "next-intl";

/**
 * A nested provider that adds `messages` to the ones the provider above it already sent, so a
 * namespace (e.g. `ui`) is serialised into the page once, not once per layout level.
 */
export function MergeClientMessages({ messages, children }: { messages: AbstractIntlMessages; children: ReactNode }) {
  const parent = useMessages();
  return (
    <NextIntlClientProvider locale={useLocale()} timeZone={useTimeZone()} messages={{ ...parent, ...messages }}>
      {children}
    </NextIntlClientProvider>
  );
}

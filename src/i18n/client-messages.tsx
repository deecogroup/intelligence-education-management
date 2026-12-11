import type { ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";
import { pickClientMessages } from "./client-namespaces";

/**
 * Gives client components below it only the message namespaces listed for `area` in
 * `client-namespaces.ts` (the full catalogue would be inlined into every page otherwise).
 * Replaces the provider above it, so each area lists all it needs.
 */
export async function ClientMessages({ area, children }: { area: string; children: ReactNode }) {
  const messages = pickClientMessages(await getMessages(), area);
  return <NextIntlClientProvider messages={messages}>{children}</NextIntlClientProvider>;
}

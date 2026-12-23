import type { ReactNode } from "react";
import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";
import { MergeClientMessages } from "./merge-client-messages";
import { pickClientMessages } from "./client-namespaces";

/**
 * Gives client components below it the message namespaces listed for `area` in
 * `client-namespaces.ts` (the full catalogue would be inlined into every page otherwise).
 * The root area ("") provides its list; every nested area adds its own list to what the areas
 * above it already sent (merged in the browser), so a namespace is sent once per page.
 */
export async function ClientMessages({ area, children }: { area: string; children: ReactNode }) {
  const messages = pickClientMessages(await getMessages(), area);
  if (area !== "") return <MergeClientMessages messages={messages}>{children}</MergeClientMessages>;
  return <NextIntlClientProvider messages={messages}>{children}</NextIntlClientProvider>;
}

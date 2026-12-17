// The `data_export_ready` link minter of the staff email worker (issue #181, ADR 0018 §5). Runs
// inside the worker's delivery transaction (system actor of the tenant). No "server-only": the
// worker runs under tsx outside Next.
import { DATA_EXPORT_TTL_HOURS } from "@/db/schema";
import type { Tx } from "@/db";
import { env } from "@/lib/env";
import { readPortalOrigin } from "@/lib/messaging/queue/portal-link";
import type { StaffLink } from "@/lib/messaging/staff-message/minters";
import { createTranslator } from "next-intl";
import vi from "../../../messages/vi.json";

/** Where the email's link opens: the Settings page, which needs the signed-in owner. */
export const DATA_EXPORT_PAGE_PATH = "/staff/settings/data-export";

/**
 * The link of a `data_export_ready` email: the plain address of Settings → Data export on the
 * center's own host. It is not a token: nothing secret is stored or sent, so a forwarded email
 * leaks nothing (the page needs the owner's sign-in). The validity phrase is "24 giờ".
 */
export async function mintDataExportLink(
  _staffMessageId: string,
  tx: Tx,
  options: { rootDomain?: string } = {},
): Promise<StaffLink> {
  const origin = await readPortalOrigin(tx, options.rootDomain ?? env().APP_ROOT_DOMAIN);
  // No subdomain: nothing to link to (an unexpected state; the delivery records an attempt and retries).
  if (!origin) throw new Error("the center has no subdomain");
  const t = createTranslator({ locale: "vi", messages: vi, namespace: "messageTemplates.staffEmail" });
  return { link: `${origin}${DATA_EXPORT_PAGE_PATH}`, validity: t("hours", { count: DATA_EXPORT_TTL_HOURS }) };
}

import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { AuthShell } from "@/components/shells/auth-shell";
import { isWellFormedPortalLinkToken } from "@/lib/auth/portal/link-contract";
import { getCurrentSite } from "@/lib/tenancy/current";
import { getTenantTheme } from "@/lib/theme/get-tenant-theme";
import { PortalLinkLanding } from "./portal-link-landing";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("portalLink");
  // The address carries a secret: no search indexing, no Referer to anything the page loads.
  return { title: t("metaTitle"), robots: { index: false, follow: false }, referrer: "no-referrer" };
}

// A link from a message (issue #79, ADR 0010 §4). GET makes no database call and uses nothing up:
// chat apps fetch links to build previews. Only the button below (a POST) redeems the link.
export default function PortalLinkPage({ params }: PageProps<"/l/[token]">) {
  return (
    <Suspense>
      <PortalLink params={params} />
    </Suspense>
  );
}

async function PortalLink({ params }: Pick<PageProps<"/l/[token]">, "params">) {
  const [{ token }, site] = await Promise.all([params, getCurrentSite()]);
  // Not a center's host, or not the shape of a token: not found, without a query.
  if (site.kind !== "tenant" || !isWellFormedPortalLinkToken(token)) notFound();
  const theme = await getTenantTheme();
  return (
    <AuthShell theme={theme}>
      <PortalLinkLanding token={token} />
    </AuthShell>
  );
}

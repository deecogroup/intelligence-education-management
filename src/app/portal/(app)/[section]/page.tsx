import { Suspense } from "react";
import { sectionSegments } from "@/components/shells/nav-config";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { requirePortalConsent } from "@/features/portal-consent/guard";
import { requirePortal } from "@/lib/auth/portal";

export function generateStaticParams() {
  return sectionSegments("portal").map((section) => ({ section }));
}

export default function PortalSectionPage({ params }: PageProps<"/portal/[section]">) {
  return (
    <Suspense>
      <PortalSection params={params} />
    </Suspense>
  );
}

async function PortalSection({ params }: Pick<PageProps<"/portal/[section]">, "params">) {
  // AC1: the consent screen comes before any child data.
  await requirePortalConsent(await requirePortal());
  const { section } = await params;
  return <SectionPlaceholder shell="portal" segment={section} />;
}

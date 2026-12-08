import { Suspense } from "react";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { requirePortalConsent } from "@/features/portal-consent/guard";
import { requirePortal } from "@/lib/auth/portal";

// Every entry point checks the session itself (0007, issue #6), even placeholders.
export default function PortalHomePage() {
  return (
    <Suspense>
      <PortalHome />
    </Suspense>
  );
}

async function PortalHome() {
  // AC1: the consent screen comes before any child data.
  await requirePortalConsent(await requirePortal());
  return <SectionPlaceholder shell="portal" segment="" />;
}

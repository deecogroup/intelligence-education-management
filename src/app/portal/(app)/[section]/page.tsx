import { Suspense } from "react";
import { sectionSegments } from "@/components/shells/nav-config";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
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
  await requirePortal();
  const { section } = await params;
  return <SectionPlaceholder shell="portal" segment={section} />;
}

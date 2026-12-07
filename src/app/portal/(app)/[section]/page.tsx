import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { sectionSegments } from "@/components/shells/nav-config";

export function generateStaticParams() {
  return sectionSegments("portal").map((section) => ({ section }));
}

export default async function PortalSectionPage({ params }: PageProps<"/portal/[section]">) {
  const { section } = await params;
  return <SectionPlaceholder shell="portal" segment={section} />;
}

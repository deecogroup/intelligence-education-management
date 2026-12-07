import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { sectionSegments } from "@/components/shells/nav-config";

export function generateStaticParams() {
  return sectionSegments("staff").map((section) => ({ section }));
}

export default async function StaffSectionPage({ params }: PageProps<"/staff/[section]">) {
  const { section } = await params;
  return <SectionPlaceholder shell="staff" segment={section} />;
}

import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { sectionSegments } from "@/components/shells/nav-config";

export function generateStaticParams() {
  return sectionSegments("teacher").map((section) => ({ section }));
}

export default async function TeacherSectionPage({ params }: PageProps<"/teacher/[section]">) {
  const { section } = await params;
  return <SectionPlaceholder shell="teacher" segment={section} />;
}

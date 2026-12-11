import { Suspense } from "react";
import { sectionSegments } from "@/components/shells/nav-config";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { requireStaff } from "@/lib/auth";

export function generateStaticParams() {
  return sectionSegments("teacher").map((section) => ({ section }));
}

export default function TeacherSectionPage({ params }: PageProps<"/teacher/[section]">) {
  return (
    <Suspense>
      <TeacherSection params={params} />
    </Suspense>
  );
}

async function TeacherSection({ params }: Pick<PageProps<"/teacher/[section]">, "params">) {
  await requireStaff();
  const { section } = await params;
  return <SectionPlaceholder shell="teacher" segment={section} />;
}

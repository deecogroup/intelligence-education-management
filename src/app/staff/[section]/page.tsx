import { notFound } from "next/navigation";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { sectionSegments } from "@/components/shells/nav-config";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess, staffSectionPermission } from "@/lib/permissions";

export function generateStaticParams() {
  return sectionSegments("staff").map((section) => ({ section }));
}

export default function StaffSectionPage({ params }: PageProps<"/staff/[section]">) {
  return (
    <Suspense>
      <StaffSection params={params} />
    </Suspense>
  );
}

async function StaffSection({ params }: Pick<PageProps<"/staff/[section]">, "params">) {
  const session = await requireStaff();
  const { section } = await params;
  if (!sectionSegments("staff").includes(section)) notFound();
  // Sections with restricted data (tuition, settings, ...) need the role's permission in at
  // least one of the user's branches.
  const needed = staffSectionPermission(section);
  if (needed && !(await checkPageAccess(session, needed.action, needed.resource))) return <ForbiddenState />;
  return <SectionPlaceholder shell="staff" segment={section} />;
}

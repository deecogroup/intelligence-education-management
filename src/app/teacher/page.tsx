import { Suspense } from "react";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { requireStaff } from "@/lib/auth";

export default function TeacherHomePage() {
  return (
    <Suspense>
      <TeacherHome />
    </Suspense>
  );
}

async function TeacherHome() {
  await requireStaff();
  return <SectionPlaceholder shell="teacher" segment="" />;
}

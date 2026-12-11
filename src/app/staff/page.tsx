import { Suspense } from "react";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { requireStaff } from "@/lib/auth";

export default function StaffHomePage() {
  return (
    <Suspense>
      <StaffHome />
    </Suspense>
  );
}

async function StaffHome() {
  await requireStaff();
  return <SectionPlaceholder shell="staff" segment="" />;
}

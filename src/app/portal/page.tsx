import { Suspense } from "react";
import { SectionPlaceholder } from "@/components/shells/section-placeholder";
import { requireStaff } from "@/lib/auth";

export default function PortalHomePage() {
  return (
    <Suspense>
      <PortalHome />
    </Suspense>
  );
}

async function PortalHome() {
  await requireStaff();
  return <SectionPlaceholder shell="portal" segment="" />;
}

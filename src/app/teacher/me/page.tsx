import { ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { teacherAvailabilityEnabled } from "@/features/availability/flag";
import { leaveRequestsEnabled } from "@/features/leave/flag";
import { placementTestsEnabled } from "@/features/placement-tests/flag";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";

// Teacher "Cá nhân" (issue #143): the entry to the teacher's own pay ("Lương của tôi") and own pay rates. Phone-first,
// a plain list of links; the bottom navigation stays at four items. Sales, accountants and HR have no teacher screens (403).
export default function TeacherMePage() {
  return (
    <Suspense>
      <TeacherMe />
    </Suspense>
  );
}

async function TeacherMe() {
  const session = await requireStaff();
  const t = await getTranslations("teacherMe");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>;
  if (!(await checkPageAccess(session, "read", "teacher_timetable", undefined, { ownRows: true }))) {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const links = [
    ...(teacherAvailabilityEnabled() ? [{ href: "/teacher/availability", label: t("availability"), hint: t("availabilityHint"), testId: "me-availability-link" }] : []),
    ...(leaveRequestsEnabled() ? [{ href: "/teacher/leave", label: t("leave"), hint: t("leaveHint"), testId: "me-leave-link" }] : []),
    ...(placementTestsEnabled() ? [{ href: "/teacher/placement-tests", label: t("placementTests"), hint: t("placementTestsHint"), testId: "me-placement-tests-link" }] : []),
    { href: "/teacher/pay", label: t("pay"), hint: t("payHint"), testId: "me-pay-link" },
    { href: "/teacher/pay-rates", label: t("payRates"), hint: t("payRatesHint"), testId: "me-pay-rates-link" },
  ];
  return (
    <div className="flex flex-col gap-4">
      {heading}
      <ul className="flex flex-col divide-y rounded-lg border">
        {links.map((l) => (
          <li key={l.href}>
            <Link href={l.href} className="flex min-h-touch items-center justify-between gap-3 p-4 hover:bg-muted" data-testid={l.testId}>
              <span className="flex flex-col">
                <span className="font-medium">{l.label}</span>
                <span className="text-sm text-muted-foreground">{l.hint}</span>
              </span>
              <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

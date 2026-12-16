import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { enrolOptions } from "@/features/enrolments/service";
import { placementTestsEnabled } from "@/features/placement-tests/flag";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { EnrolForm } from "./enrol-form";

// Enrol a student in a course (issue #34). Owner, branch managers and sales in their branches;
// the accountant, HR and teachers see a refusal (403, audited); a student of another branch or
// tenant is a 404. Desktop-first, one column on phones.
export default function EnrolPage({ params, searchParams }: PageProps<"/staff/students/[studentId]/enrol">) {
  return (
    <Suspense>
      <Enrol params={params} searchParams={searchParams} />
    </Suspense>
  );
}

async function Enrol({ params, searchParams }: Pick<PageProps<"/staff/students/[studentId]/enrol">, "params" | "searchParams">) {
  const session = await requireStaff();
  const t = await getTranslations("students");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("enrol.title")}</h1>;
  if (!(await checkPageAccess(session, "write", "enrolments"))) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const id = z.uuid().safeParse((await params).studentId);
  if (!id.success) notFound();
  const loaded = await withTenant(session.ctx, (tx) => enrolOptions({ tx }, session, id.data.toLowerCase()));
  if (!loaded) notFound();
  // The suggested level of a placement test (#165 AC2) is behind FEATURE_PLACEMENT_TESTS.
  const options = placementTestsEnabled() ? loaded : { ...loaded, placement: null };
  const s = options.student;
  // Prefill only (#145: the waiting list's "Ghi danh" link): a course of the list and a real date; anything else is ignored.
  const query = await searchParams;
  const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
  const wantedCourse = z.uuid().safeParse(one(query.courseId));
  const wantedDate = z.iso.date().safeParse(one(query.startDate));
  const prefill = {
    courseId: wantedCourse.success && options.courses.some((c) => c.id === wantedCourse.data.toLowerCase()) ? wantedCourse.data.toLowerCase() : undefined,
    startDate: wantedDate.success ? wantedDate.data : undefined,
  };
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href={`/staff/students/${s.id}`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {s.fullName}
        </Link>
        {heading}
        <p className="text-sm text-muted-foreground tabular-nums">{t("enrol.for", { name: s.fullName, code: s.studentCode })}</p>
      </div>
      <EnrolForm options={options} prefill={prefill} />
    </div>
  );
}

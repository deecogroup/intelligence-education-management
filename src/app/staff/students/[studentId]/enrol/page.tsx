import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { enrolOptions } from "@/features/enrolments/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { EnrolForm } from "./enrol-form";

// Enrol a student in a course (issue #34). Owner, branch managers and sales in their branches;
// the accountant, HR and teachers see a refusal (403, audited); a student of another branch or
// tenant is a 404. Desktop-first, one column on phones.
export default function EnrolPage({ params }: PageProps<"/staff/students/[studentId]/enrol">) {
  return (
    <Suspense>
      <Enrol params={params} />
    </Suspense>
  );
}

async function Enrol({ params }: Pick<PageProps<"/staff/students/[studentId]/enrol">, "params">) {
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
  const options = await withTenant(session.ctx, (tx) => enrolOptions({ tx }, session, id.data.toLowerCase()));
  if (!options) notFound();
  const s = options.student;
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
      <EnrolForm options={options} />
    </div>
  );
}

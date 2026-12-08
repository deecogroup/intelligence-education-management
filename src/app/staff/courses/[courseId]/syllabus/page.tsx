import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { withTenant } from "@/db";
import { getSyllabus } from "@/features/syllabus/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { SyllabusEditor } from "./syllabus-editor";

// Course syllabus (issue #90). Every staff role that reads courses sees it (AC5); the owner and
// a branch manager of a course offered only at their branches edit it (defaults row 30).
// Desktop-first, usable at 375 px.
export default function CourseSyllabusPage({ params }: PageProps<"/staff/courses/[courseId]/syllabus">) {
  return (
    <Suspense>
      <CourseSyllabus params={params} />
    </Suspense>
  );
}

async function CourseSyllabus({ params }: Pick<PageProps<"/staff/courses/[courseId]/syllabus">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("courses.syllabus");
  if (!(await checkPageAccess(session, "read", "courses"))) {
    return (
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("link")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const id = z.uuid().safeParse((await params).courseId);
  if (!id.success) notFound();
  const view = await withTenant(session.ctx, (tx) => getSyllabus(tx, session, id.data.toLowerCase()));
  if (!view) notFound();
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href="/staff/courses" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("back")}
        </Link>
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title", { name: view.courseName })}</h1>
        <p className="text-sm text-muted-foreground">{t("intro")}</p>
        {!view.canEdit && <p className="text-sm text-muted-foreground">{t("readOnly")}</p>}
      </div>
      <SyllabusEditor view={view} />
    </div>
  );
}

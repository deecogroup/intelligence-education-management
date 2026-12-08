import { and, eq } from "drizzle-orm";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { branch, withTenant } from "@/db";
import { getClassDetail } from "@/features/classes/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";
import { ClassDetailView } from "./class-detail-view";

// Class detail (issue #38 AC6, AC8): the class's sessions as a list and a weekly calendar.
// Every staff role that reads classes opens it for the classes of its branches (a teacher: only
// classes they are the class teacher of, with only the sessions they teach); any other class,
// of another branch or center, is a 404 with no hint it exists. Read-only: classes are edited
// from the class list. No tuition figures here. Office screen, desktop-first; at 375 px the
// list is shown and the calendar is hidden.
export default function ClassDetailPage({ params }: PageProps<"/staff/classes/[classId]">) {
  return (
    <Suspense>
      <ClassDetailContent params={params} />
    </Suspense>
  );
}

async function ClassDetailContent({ params }: Pick<PageProps<"/staff/classes/[classId]">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("classes");
  if (!(await checkPageAccess(session, "read", "classes"))) {
    return (
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6">
        <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const id = z.uuid().safeParse((await params).classId);
  if (!id.success) notFound();
  const found = await withTenant(session.ctx, async (tx) => {
    const detail = await getClassDetail(tx, session, id.data.toLowerCase());
    if (!detail) return null;
    const [b] = await tx
      .select({ name: branch.name })
      .from(branch)
      .where(and(eq(branch.tenantId, session.ctx.tenantId), eq(branch.id, detail.cls.branchId)));
    return { detail, branchName: b?.name ?? null };
  });
  if (!found) notFound();
  return <ClassDetailView detail={found.detail} branchName={found.branchName} isTeacher={session.role === "teacher"} />;
}

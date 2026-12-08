import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { student, withTenant } from "@/db";
import { listStudentAbsences } from "@/features/absences/service";
import { tenantToday } from "@/features/students/service";
import { requireStaff } from "@/lib/auth";
import { authorize, checkPageAccess } from "@/lib/permissions";
import { eq } from "drizzle-orm";
import { AbsencePanel } from "./absence-panel";

// Record an absence a parent announced (issue #96): owner, branch managers and sales of the
// student's branch. The accountant, HR and teachers get the refusal (403, audited); a student
// of another branch or center is a 404. Desktop-first, usable at 375 px.
export default function StudentAbsencesPage({ params }: PageProps<"/staff/students/[studentId]/absences">) {
  return (
    <Suspense>
      <StudentAbsences params={params} />
    </Suspense>
  );
}

async function StudentAbsences({ params }: Pick<PageProps<"/staff/students/[studentId]/absences">, "params">) {
  const session = await requireStaff();
  const t = await getTranslations("students");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("absences.pageTitle")}</h1>;
  if (!(await checkPageAccess(session, "write", "students"))) {
    return (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const id = z.uuid().safeParse((await params).studentId);
  if (!id.success) notFound();
  const data = await withTenant(session.ctx, async (tx) => {
    const [s] = await tx
      .select({ id: student.id, fullName: student.fullName, studentCode: student.studentCode, branchId: student.branchId })
      .from(student)
      .where(eq(student.id, id.data.toLowerCase()));
    if (!s) return null;
    authorize(session, "write", "students", s.branchId, { entity: { type: "student", id: s.id } });
    const { today, timeZone } = await tenantToday({ tx }, session.ctx.tenantId);
    const absences = await listStudentAbsences({ tx }, session, s.id);
    return { s, absences, today, timeZone };
  });
  if (!data) notFound();
  const { s, absences, today, timeZone } = data;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <div className="flex flex-col gap-2">
        <Link href={`/staff/students/${s.id}`} className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {s.fullName}
        </Link>
        {heading}
        <p className="text-sm text-muted-foreground tabular-nums">{s.studentCode}</p>
        <p className="text-sm text-muted-foreground">{t("absences.intro")}</p>
      </div>
      <AbsencePanel
        studentId={s.id}
        today={today}
        timeZone={timeZone}
        absences={absences.map((a) => ({ ...a, sessions: a.sessions.map((x) => ({ ...x, startsAt: x.startsAt.toISOString(), endsAt: x.endsAt.toISOString() })) }))}
      />
    </div>
  );
}

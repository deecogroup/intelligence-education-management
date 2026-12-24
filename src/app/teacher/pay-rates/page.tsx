import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { RateTable } from "@/components/pay-rates/rate-table";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { NotTeacherRatesState, NoTeacherProfileState } from "@/components/timetable/teacher-states";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { getOwnTeacherId, listPayRates } from "@/features/pay-rates/service";
import { requireStaff } from "@/lib/auth";
import { checkPageAccess } from "@/lib/permissions";

// A teacher's own pay rates, read-only (issue #141 AC4): the rates at the branches they teach at now.
// Their own login only (the profile's linked login decides, never "own rows"); the database shows
// nobody else's. Owner, branch managers, accountants and HR are pointed to Đơn giá dạy (/staff/payroll/rates, #317); sales
// are refused (403, audited). Phone-first.
export default function TeacherPayRatesPage() {
  return (
    <Suspense>
      <TeacherPayRates />
    </Suspense>
  );
}

async function TeacherPayRates() {
  const session = await requireStaff();
  const t = await getTranslations("payRates");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("myTitle")}</h1>;
  // A teacher passes with their own id; the profile lookup below decides whose rates these are.
  if (!(await checkPageAccess(session, "read", "teacher_pay", undefined, { subjectUserId: session.userId }))) {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  const data = await withTenant(session.ctx, async (tx) => {
    const teacherId = await getOwnTeacherId(tx, session);
    if (!teacherId) return { kind: session.role === "teacher" ? ("no_profile" as const) : ("not_teacher" as const) };
    const result = await listPayRates({ tx }, session, { teacherId });
    return result.ok ? { kind: "ok" as const, screen: result.data } : { kind: "no_profile" as const };
  });
  if (data.kind !== "ok") {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        {data.kind === "no_profile" ? <NoTeacherProfileState /> : <NotTeacherRatesState />}
      </div>
    );
  }
  const { screen } = data;
  return (
    <div className="flex flex-col gap-4">
      {heading}
      <p className="text-sm text-muted-foreground">{t("introOwn")}</p>
      {screen.rates.length === 0 ? (
        <EmptyState title={t("noRatesTitle")} description={t("noRatesBody")} />
      ) : (
        screen.branches.map((b) => {
          const rates = screen.rates.filter((r) => r.branchId === b.id);
          return (
            <Card key={b.id}>
              <CardHeader>
                <CardTitle>
                  <h2>{b.name}</h2>
                </CardTitle>
              </CardHeader>
              <CardContent>
                {rates.length === 0 ? <p className="text-sm text-muted-foreground">{t("noRates")}</p> : <RateTable rates={rates} branchName={b.name} />}
              </CardContent>
            </Card>
          );
        })
      )}
    </div>
  );
}

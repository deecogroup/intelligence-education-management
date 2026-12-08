import Link from "next/link";
import { useTranslations } from "next-intl";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { TransferScreen } from "@/features/transfers/service";
import { formatDate } from "@/lib/format/date";
import { formatVnd } from "@/lib/format/money";
import { TransferDialog } from "./transfer-dialog";

// The transfer card of an enrolment (issue #122): "Chuyển khóa học" and "Chuyển chi nhánh" for the
// owner and the branch managers who may (both branches for a branch transfer), and the "transferred
// to / from" lines for everyone who reads tuition here (the accountant included, view only). Not
// shown when there is nothing to do or to say.

export function TransferCard({ screen, studentId, courseName, enrolmentId }: { screen: TransferScreen; studentId: string; courseName: string; enrolmentId: string }) {
  const t = useTranslations("transfers");
  const tl = useTranslations("transfers.links");
  const { links } = screen;
  if (!screen.canTransfer && !links.out && !links.in) return null;
  const canBranch = screen.branches.length > 1;
  return (
    <Card data-testid="enrolment-transfer">
      <CardHeader>
        <CardTitle>
          <h2 className="text-base font-semibold">{t("title")}</h2>
        </CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        {links.out ? (
          <p className="text-sm tabular-nums" data-testid="transfer-out">
            {links.out.toCourseName
              ? tl("outCourse", { kind: links.out.kind, date: formatDate(links.out.transferOn), course: links.out.toCourseName })
              : tl("out", { kind: links.out.kind, date: formatDate(links.out.transferOn) })}{" "}
            {screen.outLinkable ? (
              <Link className="underline" href={`/staff/students/${studentId}/enrolments/${links.out.toEnrolmentId}`} data-testid="transfer-out-link">
                {tl("openNew")}
              </Link>
            ) : null}
          </p>
        ) : null}
        {links.in ? (
          <p className="text-sm tabular-nums" data-testid="transfer-in">
            {links.in.fromCourseName
              ? tl("inCourse", { kind: links.in.kind ?? "course", date: formatDate(links.in.transferOn), course: links.in.fromCourseName, amount: formatVnd(links.in.carriedVnd) })
              : tl("in", { kind: links.in.kind ?? "course", date: formatDate(links.in.transferOn), amount: formatVnd(links.in.carriedVnd) })}
          </p>
        ) : null}
        {screen.canTransfer ? (
          <>
            <p className="text-sm text-muted-foreground">{t("intro")}</p>
            <div className="flex flex-col gap-2 sm:flex-row">
              {(["course", "branch"] as const)
                .filter((k) => k === "course" || canBranch)
                .map((kind) => (
                  <TransferDialog
                    key={kind}
                    kind={kind}
                    enrolmentId={enrolmentId}
                    studentId={studentId}
                    courseName={courseName}
                    oldBranchId={screen.branchId}
                    today={screen.today}
                    canSetPrice={screen.canSetPrice}
                    oldHasSessions={screen.oldBillingUnit === "sessions"}
                    paidVnd={screen.breakdown?.paidVnd ?? 0}
                    dueVnd={screen.breakdown?.dueVnd ?? null}
                    proposal={screen.proposal}
                    branches={screen.branches}
                    currentCourseId={screen.currentCourseId}
                  />
                ))}
            </div>
          </>
        ) : null}
      </CardContent>
    </Card>
  );
}

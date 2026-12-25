import { ArrowLeftIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { PlacementResultDialog } from "@/components/placement-tests/result-dialog";
import { ResultSummary } from "@/components/placement-tests/result-summary";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { placementTestsEnabled } from "@/features/placement-tests/flag";
import { listMyPlacementTests } from "@/features/placement-tests/service";
import type { MyPlacementTest, PlacementTestState } from "@/features/placement-tests/types";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { formatDate, toLocalInput, todayIn } from "@/lib/format/date";
import { checkPageAccess } from "@/lib/permissions";
import { removeMyPlacementResultAction, saveMyPlacementResultAction } from "./actions";

// "Kiểm tra đầu vào của tôi" (issue #165 AC3), phone-first: the placement tests the signed-in teacher
// leads (14 days back, 30 days ahead), each with the lead's code and name only, and the result form.
// The teacher enters the result of their own test and changes only a result they entered. Other
// roles: HR 403; others are pointed to the lead's profile. Behind FEATURE_PLACEMENT_TESTS.
export default function TeacherPlacementTestsPage() {
  return (
    <Suspense>
      <TeacherPlacementTests />
    </Suspense>
  );
}

const BEFORE_DAYS = 14;
const AHEAD_DAYS = 30;
const DAY_MS = 86_400_000;

const STATE_BADGE: Record<PlacementTestState, "secondary" | "success" | "destructive"> = { booked: "secondary", done: "success", cancelled: "destructive" };

async function TeacherPlacementTests() {
  const session = await requireStaff();
  if (!placementTestsEnabled()) notFound();
  const t = await getTranslations("placementTests");
  const heading = <h1 className="text-xl font-semibold lg:text-2xl">{t("teacher.title")}</h1>;
  if (!(await checkPageAccess(session, "read", "placement_tests", undefined, { ownRows: true }))) {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        <ForbiddenState />
      </div>
    );
  }
  if (session.role !== "teacher") {
    return (
      <div className="flex flex-col gap-4">
        {heading}
        <EmptyState
          title={t("teacher.notTeacher.title")}
          description={t("teacher.notTeacher.body")}
          action={
            <Button asChild variant="outline" size="lg">
              <Link href="/staff/leads">{t("teacher.notTeacher.link")}</Link>
            </Button>
          }
        />
      </div>
    );
  }
  const now = new Date();
  const data = await withTenant(session.ctx, async (tx) => {
    const timeZone = await tenantTimeZone(tx, session.tenantId);
    const tests = await listMyPlacementTests(tx, session, { from: new Date(now.getTime() - BEFORE_DAYS * DAY_MS), to: new Date(now.getTime() + AHEAD_DAYS * DAY_MS) });
    return { timeZone, tests };
  });
  const today = todayIn(data.timeZone);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Link href="/teacher/me" className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("teacher.back")}
        </Link>
        {heading}
        <p className="text-sm text-muted-foreground">{t("teacher.intro")}</p>
      </div>
      {data.tests.length === 0 ? (
        <EmptyState title={t("teacher.empty")} description={t("teacher.emptyBody")} />
      ) : (
        <ul className="flex flex-col gap-3" data-testid="my-placement-tests">
          {data.tests.map((x) => (
            <TestCard key={x.placementTestId} test={x} timeZone={data.timeZone} today={today} t={t} />
          ))}
        </ul>
      )}
    </div>
  );
}

function TestCard({ test: x, timeZone, today, t }: { test: MyPlacementTest; timeZone: string; today: string; t: Awaited<ReturnType<typeof getTranslations<"placementTests">>> }) {
  const a = toLocalInput(new Date(x.startsAt), timeZone);
  const b = toLocalInput(new Date(x.endsAt), timeZone);
  return (
    <li className="flex flex-col gap-3 rounded-lg border bg-card p-4" data-testid="my-placement-test" data-state={x.state}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="font-medium break-words">{x.studentName}</span>
          <span className="text-sm sm:text-xs tabular-nums text-muted-foreground">{x.studentCode}</span>
          <span className="text-sm tabular-nums text-muted-foreground">{t("teacher.when", { date: formatDate(a.slice(0, 10)), time: `${a.slice(11)}–${b.slice(11)}` })}</span>
          {x.roomName && <span className="text-sm text-muted-foreground">{t("section.room", { room: x.roomName })}</span>}
        </div>
        <Badge variant={STATE_BADGE[x.state]} className="shrink-0">
          {x.state === "booked" ? t("teacher.pending") : t(`section.states.${x.state}`)}
        </Badge>
      </div>
      {x.result && <ResultSummary result={x.result} />}
      {x.state !== "cancelled" &&
        (x.canEditResult ? (
          <PlacementResultDialog
            placementTestId={x.placementTestId}
            studentName={x.studentName}
            existing={x.result}
            today={today}
            save={saveMyPlacementResultAction}
            remove={removeMyPlacementResultAction}
            variant={x.result ? "outline" : "default"}
          />
        ) : (
          <p className="text-sm text-muted-foreground">{t("teacher.otherEntered")}</p>
        ))}
    </li>
  );
}

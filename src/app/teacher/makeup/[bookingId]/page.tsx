import { ArrowLeftIcon, ClockIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { z } from "zod";
import { ForbiddenState } from "@/components/shells/forbidden-state";
import { Badge } from "@/components/ui/badge";
import { withTenant } from "@/db";
import { toLocal } from "@/features/classes/plan";
import { listMakeupBookingRoster } from "@/features/makeup-credits/scheduling";
import { makeupSchedulingEnabled } from "@/features/makeup-credits/scheduling-flag";
import { tenantTimeZone } from "@/features/teachers/timetable";
import { requireStaff } from "@/lib/auth";
import { formatDate, formatTimeRange } from "@/lib/format/date";
import { checkPageAccess } from "@/lib/permissions";
import { MakeupMarkList } from "./mark-list";

// "Điểm danh học bù" (issue #126 AC4), phone-first: a separate make-up lesson the signed-in teacher
// leads (or, for the owner and a branch manager, any at their branches): who is booked and, inside
// the attendance window, Present / Absent for each. Another teacher's lesson, another branch's or
// center's, a lesson that is not a make-up: 404. Names only. Behind FEATURE_MAKEUP_SCHEDULING.
export default function MakeupBookingPage({ params }: PageProps<"/teacher/makeup/[bookingId]">) {
  return (
    <Suspense>
      <MakeupBooking params={params} />
    </Suspense>
  );
}

async function MakeupBooking({ params }: Pick<PageProps<"/teacher/makeup/[bookingId]">, "params">) {
  const session = await requireStaff();
  if (!makeupSchedulingEnabled()) notFound();
  const t = await getTranslations("makeupScheduling.teacher");
  if (!(await checkPageAccess(session, "read", "makeup_booking_marks", undefined, { ownRows: true }))) {
    return (
      <div className="flex flex-col gap-4">
        <h1 className="text-xl font-semibold">{t("title")}</h1>
        <ForbiddenState />
      </div>
    );
  }
  const id = z.uuid().safeParse((await params).bookingId);
  if (!id.success) notFound();
  const data = await withTenant(session.ctx, async (tx) => {
    const timeZone = await tenantTimeZone(tx, session.tenantId);
    return { timeZone, roster: await listMakeupBookingRoster(tx, session, { roomBookingId: id.data }) };
  });
  if (!data.roster.ok) notFound();
  const { booking, students, canMark } = data.roster.data;
  const start = toLocal(new Date(booking.startsAt), data.timeZone);
  const end = toLocal(new Date(booking.endsAt), data.timeZone);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <Link
          href={`/teacher/timetable?week=${start.date}`}
          className="inline-flex min-h-touch items-center gap-1 self-start text-sm text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon aria-hidden className="size-4" />
          {t("back")}
        </Link>
        <h1 className="text-xl font-semibold">{t("title")}</h1>
        <p className="text-sm text-muted-foreground tabular-nums" data-testid="makeup-booking-when">
          {formatDate(start.date)} · {formatTimeRange(start.time, end.time)}
        </p>
        {booking.status === "cancelled" && <Badge variant="destructive" className="self-start">{t("cancelled")}</Badge>}
      </div>
      {!canMark && booking.status === "booked" && (
        <p className="flex items-start gap-2 rounded-md bg-muted px-3 py-2 text-sm" data-testid="makeup-mark-closed">
          <ClockIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
          {t("notOpen")}
        </p>
      )}
      <MakeupMarkList roomBookingId={booking.id} students={students} canMark={canMark} />
    </div>
  );
}

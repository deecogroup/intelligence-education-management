import { ChevronRightIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { toLocal } from "@/features/classes/plan";
import type { OwnMakeupBooking } from "@/features/makeup-credits/scheduling";
import { formatDayMonth, formatTimeRange } from "@/lib/format/date";

/** The separate make-up lessons the teacher leads this week (issue #126): each opens "Điểm danh học bù". */
export async function MakeupBookings({ items, timeZone }: { items: OwnMakeupBooking[]; timeZone: string }) {
  const t = await getTranslations("makeupScheduling.teacher");
  return (
    <section className="flex flex-col gap-2" aria-label={t("weekTitle")} data-testid="timetable-makeups">
      <h2 className="text-base font-semibold">{t("weekTitle")}</h2>
      <ul className="flex flex-col gap-2">
        {items.map((b) => {
          const start = toLocal(new Date(b.startsAt), timeZone);
          const end = toLocal(new Date(b.endsAt), timeZone);
          return (
            <li key={b.id}>
              <Link
                href={`/teacher/makeup/${b.id}`}
                className="flex min-h-touch items-center justify-between gap-3 rounded-md border p-3 text-sm hover:bg-muted/50"
                data-testid="timetable-makeup"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-semibold tabular-nums">
                    {formatDayMonth(start.date)} · {formatTimeRange(start.time, end.time)}
                  </span>
                  <span className="break-words text-muted-foreground">{t("itemDetail", { room: b.roomName, count: b.students })}</span>
                </span>
                <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
              </Link>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

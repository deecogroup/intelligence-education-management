import Link from "next/link";
import { useTranslations } from "next-intl";
import { WeekNav } from "@/components/timetable/timetable";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/ui/empty-state";
import { STACKED_ON_PHONE, Table, TableBody, TableCaption, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { MAX_GRID_TEACHERS, type AvailabilityGrid, type GridCell } from "@/features/availability/types";
import type { TimetableWeek } from "@/features/teachers/week";
import { formatDateRange, formatDayMonth, formatTimeRange } from "@/lib/format/date";
import { cn } from "@/lib/utils";
import { isoWeekday } from "@/features/classes/plan";

// Week grid of a branch (issue #103 AC3, AC5): the active teachers of the branch by the seven days
// of a week, each cell showing the hours available, the hours busy (anywhere, times only: never
// the class, room or branch) and days off. Desktop: a table; below md every teacher is a card with
// a line per day. Read only; the teacher's name opens their editor.

const CHIP = "inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs whitespace-nowrap tabular-nums";

function Cell({ cell, weekday }: { cell: GridCell; weekday: string }) {
  const t = useTranslations("availability.grid");
  const empty = !cell.off && cell.available.length === 0 && cell.busy.length === 0;
  return (
    <TableCell className="align-top max-md:flex max-md:w-full max-md:items-start max-md:gap-3 max-md:border-t max-md:pt-2" data-testid="grid-cell" data-date={cell.date}>
      <span className="w-24 shrink-0 text-sm text-muted-foreground md:hidden">
        {weekday} {formatDayMonth(cell.date)}
      </span>
      <div className="flex flex-wrap gap-1 md:flex-col md:items-start">
        {cell.off && (
          <Badge variant="warning" data-testid="grid-off">
            {t("off")}
          </Badge>
        )}
        {cell.available.map((r, i) => (
          <span key={`a${i}`} className={cn(CHIP, "border-success/40 bg-success/10 text-success")} data-testid="grid-available">
            {t("available")} {formatTimeRange(r.start, r.end)}
          </span>
        ))}
        {cell.busy.map((r, i) => (
          <span key={`b${i}`} className={cn(CHIP, "border-dashed bg-muted text-muted-foreground")} data-testid="grid-busy">
            {t("busy")} {formatTimeRange(r.start, r.end)}
          </span>
        ))}
        {empty && (
          <span className="text-sm text-muted-foreground" aria-label={t("noRanges")}>
            {t("noRanges")}
          </span>
        )}
      </div>
    </TableCell>
  );
}

export function AvailabilityGridView({
  grid,
  week,
  branchName,
  branches,
  basePath,
}: {
  grid: AvailabilityGrid;
  week: TimetableWeek;
  branchName: string;
  branches: { id: string; name: string }[];
  /** The page path with `?branch=`, for the week links. */
  basePath: string;
}) {
  const t = useTranslations("availability.grid");
  const tw = useTranslations("timetable.weekday");
  const range = formatDateRange(grid.weekStart, grid.days[6]);
  return (
    <div className="flex flex-col gap-4">
      {branches.length > 1 && (
        <nav aria-label={t("branch")} className="flex flex-wrap gap-2">
          {branches.map((b) => (
            <Link
              key={b.id}
              href={`/staff/teachers/availability?branch=${b.id}`}
              aria-current={b.id === grid.branchId ? "page" : undefined}
              className={cn(
                "inline-flex min-h-touch items-center rounded-md border px-3 text-sm md:min-h-9",
                b.id === grid.branchId ? "border-primary bg-primary text-primary-foreground" : "hover:bg-accent",
              )}
            >
              {b.name}
            </Link>
          ))}
        </nav>
      )}
      <WeekNav week={week} basePath={basePath} />
      <ul className="flex flex-wrap items-center gap-2 text-xs" aria-label={t("legend")} data-testid="grid-legend">
        <li className={cn(CHIP, "border-success/40 bg-success/10 text-success")}>{t("available")}</li>
        <li className={cn(CHIP, "border-dashed bg-muted text-muted-foreground")}>{t("busy")}</li>
        <li>
          <Badge variant="warning">{t("off")}</Badge>
        </li>
      </ul>
      <p className="text-sm text-muted-foreground">{t("travel", { minutes: grid.travelBufferMinutes })}</p>
      {grid.teachers.length === 0 ? (
        <EmptyState title={t("emptyTitle")} description={t("emptyBody")} />
      ) : (
        <Table className={STACKED_ON_PHONE} aria-label={t("tableLabel", { branch: branchName, range })} data-testid="grid-table">
          <TableCaption className="sr-only">{t("tableLabel", { branch: branchName, range })}</TableCaption>
          <TableHeader>
            <TableRow>
              <TableHead>{t("teacher")}</TableHead>
              {grid.days.map((d) => (
                <TableHead key={d} className="whitespace-normal">
                  {tw(String(isoWeekday(d)) as never)}
                  <span className="block text-xs font-normal tabular-nums">{formatDayMonth(d)}</span>
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {grid.teachers.map((row) => (
              <TableRow key={row.teacherId} data-testid="grid-row" data-teacher-id={row.teacherId} className="max-md:rounded-lg max-md:border max-md:mb-3">
                <TableCell className="align-top font-medium max-md:w-full">
                  <Link href={`/staff/teachers/${row.teacherId}/availability`} className="underline-offset-4 hover:underline" aria-label={t("openTeacher", { name: row.fullName })}>
                    {row.fullName}
                  </Link>
                  {!row.hasAvailability && <span className="block text-xs font-normal text-muted-foreground">{t("noAvailability")}</span>}
                </TableCell>
                {row.cells.map((c) => (
                  <Cell key={c.date} cell={c} weekday={tw(String(isoWeekday(c.date)) as never)} />
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {grid.truncated && <p className="text-sm text-muted-foreground">{t("truncated", { max: MAX_GRID_TEACHERS })}</p>}
    </div>
  );
}

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import type { MakeupCreditItem } from "@/features/attendance/care-months";
import type { RoomUsageItem, TeachingSessionItem } from "@/features/classes/teaching-months";
import type { PortalSignInItem } from "@/features/portal-home/sign-in-months";
import { formatDate, formatDateTime } from "@/lib/format/date";

// The rows behind a teaching figure (issue #158): a table from lg up, one card per row below. Sessions name the class, the teacher and
// the room, never a student; credits name the student, portal sign-ins the parent or student and the children (the page writes the
// audit entry for both). Never a phone number.
type T = (key: string, values?: Record<string, string | number>) => string;
const int = new Intl.NumberFormat("vi-VN", { maximumFractionDigits: 0 });
const one = new Intl.NumberFormat("vi-VN", { minimumFractionDigits: 1, maximumFractionDigits: 1 });

function useT(): T {
  return useTranslations("ownerOverview.teachingList") as unknown as T;
}

type Detail = { key: string; label: string; value: React.ReactNode };

function Rows<I>({ items, heads, details, first, rowKey, testId, firstLabel }: { items: I[]; heads: Detail[]; details: (i: I) => Detail[]; first: (i: I) => React.ReactNode; rowKey: (i: I) => string; testId: string; firstLabel: string }) {
  return (
    <>
      <div className="hidden lg:block [&_td]:px-2 [&_th]:px-2" data-testid={`${testId}-table`}>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{firstLabel}</TableHead>
              {heads.map((h) => (
                <TableHead key={h.key}>{h.label}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((i) => (
              <TableRow key={rowKey(i)} data-testid={`${testId}-row`}>
                <TableCell>{first(i)}</TableCell>
                {details(i).map((d) => (
                  <TableCell key={d.key} className="whitespace-nowrap">
                    {d.value}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <ul className="flex flex-col gap-3 lg:hidden" data-testid={`${testId}-cards`}>
        {items.map((i) => (
          <li key={rowKey(i)} className="flex flex-col gap-1 rounded-lg border bg-card p-3 text-sm">
            <span className="font-medium">{first(i)}</span>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
              {details(i).map((d) => (
                <div key={d.key} className="contents">
                  <dt className="text-muted-foreground">{d.label}</dt>
                  <dd>{d.value}</dd>
                </div>
              ))}
            </dl>
          </li>
        ))}
      </ul>
    </>
  );
}

export function SessionList({ items, showBranch }: { items: TeachingSessionItem[]; showBranch: boolean }) {
  const t = useT();
  const marks = (i: TeachingSessionItem) => [i.cancelled ? t(i.closure ? "marks.closure" : "marks.cancelled") : null, i.substitute ? t("marks.substitute") : null].filter(Boolean).join(", ");
  const details = (i: TeachingSessionItem): Detail[] => [
    ...(showBranch ? [{ key: "branch", label: t("cols.branch"), value: i.branchName }] : []),
    { key: "date", label: t("cols.date"), value: formatDate(i.date) },
    { key: "time", label: t("cols.time"), value: `${i.startTime}–${i.endTime}` },
    { key: "room", label: t("cols.room"), value: i.roomName ?? t("noData") },
    { key: "teacher", label: t("cols.teacher"), value: [i.teacherName ?? t("noData"), i.substitute ? `(${t("marks.substitute")})` : null].filter(Boolean).join(" ") },
    { key: "places", label: t("cols.places"), value: i.cancelled ? t("noData") : `${int.format(i.places)}/${int.format(i.capacity)}` },
    { key: "attended", label: t("cols.attended"), value: i.cancelled ? t("noData") : `${int.format(i.attended)}/${int.format(i.marks)}` },
    { key: "report", label: t("cols.report"), value: i.cancelled ? t("noData") : t(`report.${i.reportSameDay}`) },
  ];
  const heads = details(items[0]);
  return (
    <Rows
      items={items}
      heads={heads}
      details={details}
      testId="teaching-list-sessions"
      firstLabel={t("cols.class")}
      rowKey={(i) => i.sessionId}
      first={(i) => (
        <>
          <Link href={`/staff/classes/${i.classId}/sessions/${i.sessionId}`} aria-label={`${t("open")}: ${i.classCode}`} className="font-medium underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none">
            {i.classCode} · {i.className}
          </Link>
          {marks(i) ? <div className="text-xs text-muted-foreground">{marks(i)}</div> : null}
        </>
      )}
    />
  );
}

export function RoomList({ items, showBranch }: { items: RoomUsageItem[]; showBranch: boolean }) {
  const t = useT();
  const details = (i: RoomUsageItem): Detail[] => [
    ...(showBranch ? [{ key: "branch", label: t("cols.branch"), value: i.branchName }] : []),
    { key: "used", label: t("cols.used"), value: t("hours", { value: one.format(i.minutesUsed / 60) }) },
    { key: "open", label: t("cols.open"), value: t("hours", { value: one.format(i.minutesOpen / 60) }) },
    { key: "usage", label: t("cols.usage"), value: i.minutesOpen > 0 ? `${one.format((i.minutesUsed * 100) / i.minutesOpen)}%` : t("noData") },
  ];
  return <Rows items={items} heads={details(items[0])} details={details} testId="teaching-list-rooms" firstLabel={t("cols.roomName")} rowKey={(i) => i.roomId} first={(i) => <span className="font-medium">{i.roomName}</span>} />;
}

export function CreditList({ items, showBranch }: { items: MakeupCreditItem[]; showBranch: boolean }) {
  const t = useT();
  const details = (i: MakeupCreditItem): Detail[] => [
    ...(showBranch ? [{ key: "branch", label: t("cols.branch"), value: i.branchName }] : []),
    { key: "code", label: t("cols.code"), value: i.studentCode ?? t("noData") },
    { key: "missed", label: t("cols.missedOn"), value: i.missedOn ? formatDate(i.missedOn) : t("noData") },
    { key: "class", label: t("cols.class"), value: i.classCode ? `${i.classCode} · ${i.className ?? ""}` : t("noData") },
    { key: "status", label: t("cols.status"), value: t(`creditStatus.${i.status}`) },
    { key: "expires", label: t("cols.expires"), value: i.expiresOn ? formatDate(i.expiresOn) : t("noData") },
  ];
  return (
    <Rows
      items={items}
      heads={details(items[0])}
      details={details}
      testId="teaching-list-credits"
      firstLabel={t("cols.student")}
      rowKey={(i) => i.creditId}
      first={(i) =>
        i.studentName === null ? (
          <span className="text-muted-foreground">{t("noData")}</span>
        ) : (
          <Link href={`/staff/students/${i.studentId}`} className="font-medium underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none">
            {i.studentName}
          </Link>
        )
      }
    />
  );
}

export function SignInList({ items, showBranch, timeZone }: { items: PortalSignInItem[]; showBranch: boolean; timeZone: string }) {
  const t = useT();
  const details = (i: PortalSignInItem): Detail[] => [
    { key: "kind", label: t("cols.holderKind"), value: i.holder ? t(`holderKinds.${i.holder.kind}`) : t("noData") },
    {
      key: "children",
      label: t("cols.children"),
      value: (
        <ul className="flex flex-col gap-1">
          {i.students.map((s) => (
            <li key={s.studentId}>
              <Link href={`/staff/students/${s.studentId}`} className="underline-offset-2 hover:underline focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none">
                {s.fullName}
              </Link>{" "}
              <span className="text-muted-foreground">{[s.studentCode, showBranch ? s.branchName : null].filter(Boolean).join(" · ")}</span>
            </li>
          ))}
        </ul>
      ),
    },
    { key: "signIns", label: t("cols.signIns"), value: int.format(i.signIns) },
    { key: "last", label: t("cols.lastSignIn"), value: formatDateTime(new Date(i.lastSignInAt), timeZone) },
  ];
  return (
    <Rows
      items={items}
      heads={details(items[0])}
      details={details}
      testId="teaching-list-signins"
      firstLabel={t("cols.holder")}
      rowKey={(i) => i.accountId}
      first={(i) => (i.holder ? <span className="font-medium">{i.holder.fullName}</span> : <span className="text-muted-foreground">{t("holderHidden")}</span>)}
    />
  );
}

export function ListPager({ page, pages, previous, next }: { page: number; pages: number; previous: string | null; next: string | null }) {
  const t = useT();
  const link = "inline-flex min-h-touch items-center rounded-md border px-3 text-sm font-medium hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/40 focus-visible:outline-none lg:min-h-9";
  return (
    <nav aria-label={t("pager.label")} className="flex flex-wrap items-center justify-between gap-2" data-testid="teaching-list-pager">
      <p className="text-sm text-muted-foreground" data-testid="teaching-list-page">
        {t("pager.summary", { page, pages })}
      </p>
      <span className="flex gap-2">
        {previous ? (
          <Link href={previous} className={link} data-testid="teaching-list-previous">
            {t("pager.previous")}
          </Link>
        ) : null}
        {next ? (
          <Link href={next} className={link} data-testid="teaching-list-next">
            {t("pager.next")}
          </Link>
        ) : null}
      </span>
    </nav>
  );
}

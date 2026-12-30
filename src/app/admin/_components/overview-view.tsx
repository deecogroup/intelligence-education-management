import { useTranslations } from "next-intl";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { STAFF_ROLES } from "@/db/schema";
import type { SupportOverviewRow } from "@/features/support-access/types";
import { todayIn } from "@/lib/format/date";
import type { ReactNode } from "react";
import { DataTable } from "./data-table";

const CLASS_STATUS_ORDER = ["planned", "open", "finished", "cancelled"] as const;
const USER_STATUS_ORDER = ["active", "invited", "disabled"] as const;
/** Months shown, this one included. The database gives 12; the approved screen shows 3. */
const MONTHS = 3;

/** "YYYY-MM" of the last months, oldest first. */
function lastMonths(today: string): string[] {
  const [year, month] = today.split("-").map(Number) as [number, number];
  return Array.from({ length: MONTHS }, (_, i) => new Date(Date.UTC(year, month - MONTHS + i, 1)).toISOString().slice(0, 7));
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

export function OverviewView({ data }: { data: SupportOverviewRow }) {
  const t = useTranslations("supportAdmin.overview");
  const classStatus = useTranslations("classes.status");
  const userStatus = useTranslations("users.status");
  const roles = useTranslations("shell.roles");
  const months = lastMonths(todayIn(data.time_zone));
  const table = (title: string, columns: string[], rows: (string | number)[][]) => (
    <Section title={title}>
      {rows.length === 0 ? <p className="text-sm text-muted-foreground">{t("empty")}</p> : <DataTable caption={title} columns={columns} rows={rows} />}
    </Section>
  );
  const facts: [string, string][] = [
    [t("name"), data.center_name],
    [t("address"), data.subdomain],
    [t("status"), t("active")],
    [t("zone"), data.time_zone],
  ];
  return (
    <>
      <Section title={t("info")}>
        <dl className="grid gap-3 text-sm sm:grid-cols-2">
          {facts.map(([label, value]) => (
            <div key={label}>
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="font-medium break-words">{value}</dd>
            </div>
          ))}
        </dl>
      </Section>
      {table(
        t("branches"),
        [t("code"), t("branch"), t("status")],
        data.branches.map((b) => [b.code, b.name, b.status === "active" ? t("active") : t("branchClosed")]),
      )}
      {table(
        t("classes"),
        [t("status"), t("classCount")],
        data.classes.length === 0 ? [] : CLASS_STATUS_ORDER.map((s) => [classStatus(s), data.classes.find((c) => c.status === s)?.count ?? 0]),
      )}
      {table(
        t("staff"),
        [t("role"), ...USER_STATUS_ORDER.map((s) => userStatus(s))],
        STAFF_ROLES.filter((r) => data.staff.some((x) => x.role === r)).map((r) => [
          roles(r),
          ...USER_STATUS_ORDER.map((s) => data.staff.find((x) => x.role === r && x.status === s)?.count ?? 0),
        ]),
      )}
      {table(
        t("students"),
        [t("branch"), ...months.map((m) => `${m.slice(5)}/${m.slice(0, 4)}`)],
        data.branches
          .filter((b) => data.active_students.some((s) => s.branchCode === b.code && months.includes(s.month)))
          .map((b) => [b.name, ...months.map((m) => data.active_students.find((s) => s.branchCode === b.code && s.month === m)?.count ?? "—")]),
      )}
    </>
  );
}

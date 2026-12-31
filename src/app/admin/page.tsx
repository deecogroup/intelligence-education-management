import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { SupportRequestRow } from "@/features/support-access/types";
import { listRequests } from "@/features/support-access/admin/visits";
import { requireAdmin } from "@/lib/auth/admin/require";
import { formatDateTime } from "@/lib/format/date";
import { ADMIN_PATH } from "@/lib/tenancy/routes";
import { adminSignOut, withdrawSupportRequest } from "./actions";
import { AdminShell } from "./_components/admin-shell";
import { FindCenterForm } from "./_components/find-center-form";
import { ADMIN_TIME_ZONE, STATE_BADGE } from "./_components/format";

// The support home: find a center by its exact address, and the caller's own requests (ADR 0027 §5).
export default function AdminHomePage() {
  return (
    <Suspense>
      <Home />
    </Suspense>
  );
}

async function Home() {
  const session = await requireAdmin();
  const t = await getTranslations("supportAdmin.home");
  const requests = await listRequests(session);
  return (
    <AdminShell account={{ supportCode: session.supportCode, signOut: adminSignOut }}>
      <h1 className="text-2xl font-semibold">{t("title")}</h1>
      <p className="text-sm text-muted-foreground">{t("approvalRule")}</p>
      <Card>
        <CardHeader>
          <CardTitle>{t("find")}</CardTitle>
        </CardHeader>
        <CardContent>
          <FindCenterForm />
        </CardContent>
      </Card>
      <h2 className="text-lg font-semibold">{t("mine")}</h2>
      {requests.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("none")}</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {requests.map((r) => (
            <RequestRow key={r.id} row={r} />
          ))}
        </ul>
      )}
    </AdminShell>
  );
}

async function RequestRow({ row }: { row: SupportRequestRow }) {
  const t = await getTranslations("supportAdmin.home");
  const access = await getTranslations("supportAccess");
  const withdraw = (row.state === "requested" || row.state === "approved") && (
    <form action={withdrawSupportRequest}>
      <input type="hidden" name="id" value={row.id} />
      <Button type="submit" variant="outline" className="min-h-touch">
        {t("withdraw")}
      </Button>
    </form>
  );
  // Plain links: every screen load of a visit is one entry in the center's log, so nothing is prefetched or kept.
  const link = (href: string, label: string, variant: "default" | "outline") => (
    <Button asChild variant={variant} className="min-h-touch">
      <a href={href}>{label}</a>
    </Button>
  );
  return (
    <li className="flex flex-wrap items-center gap-3 rounded-lg border p-3" data-testid="my-request" data-id={row.id} data-state={row.state}>
      <div className="min-w-0 flex-1 basis-52">
        <p className="flex flex-wrap items-center gap-2">
          <strong className="break-words">{row.center_name}</strong>
          <Badge variant={STATE_BADGE[row.state]}>{access(`state.${row.state}`)}</Badge>
        </p>
        <p className="text-sm text-muted-foreground tabular-nums">
          {access(`reason.${row.reason_code}`)} · {access("minutes", { n: row.minutes })} · {formatDateTime(row.created_at, ADMIN_TIME_ZONE)}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        {withdraw}
        {row.state === "approved" && link(`${ADMIN_PATH}/visits/${row.id}/open`, t("open"), "default")}
        {row.state === "open" && link(`${ADMIN_PATH}/visits/${row.id}`, t("resume"), "default")}
        {!["requested", "approved", "open", "withdrawn"].includes(row.state) && link(`${ADMIN_PATH}/requests/${row.id}`, t("detail"), "outline")}
      </div>
    </li>
  );
}

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { SUPPORT_VIEW_CODES } from "@/db/schema";
import { getRequest } from "@/features/support-access/admin/visits";
import { requireAdmin } from "@/lib/auth/admin/require";
import { formatDateTime } from "@/lib/format/date";
import { ADMIN_PATH } from "@/lib/tenancy/routes";
import { adminSignOut } from "../../../actions";
import { AdminShell } from "../../../_components/admin-shell";
import { ADMIN_TIME_ZONE } from "../../../_components/format";
import { OpenVisitForm } from "../../../_components/open-visit-form";

export default function OpenVisitPage({ params }: PageProps<"/admin/visits/[id]/open">) {
  return (
    <Suspense>
      <Open params={params} />
    </Suspense>
  );
}

async function Open({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireAdmin();
  const { id } = await params;
  const request = await getRequest(session, id);
  if (!request) redirect(ADMIN_PATH);
  if (request.state !== "approved") redirect(`${ADMIN_PATH}/requests/${request.id}`);
  const t = await getTranslations("supportAdmin");
  const access = await getTranslations("supportAccess");
  return (
    <AdminShell account={{ supportCode: session.supportCode, signOut: adminSignOut }}>
      <a href={ADMIN_PATH} className="text-sm underline underline-offset-4">
        {t("closed.back")}
      </a>
      <h1 className="text-2xl font-semibold">{t("openVisit.title")}</h1>
      <p className="flex flex-wrap items-center gap-2">
        <strong>{request.center_name}</strong>
        <Badge variant="success">{t("openVisit.approved")}</Badge>
      </p>
      {request.decided_at && (
        <p className="text-sm text-muted-foreground">{t("openVisit.approvedAt", { time: formatDateTime(request.decided_at, ADMIN_TIME_ZONE) })}</p>
      )}
      <Card>
        <CardHeader>
          <CardTitle>{t("openVisit.sees")}</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <ul className="list-disc space-y-1 pl-5">
            {SUPPORT_VIEW_CODES.map((v) => (
              <li key={v}>{access(`visible.${v}`)}</li>
            ))}
          </ul>
          <p className="text-muted-foreground">{t("openVisit.noPersonalData")}</p>
        </CardContent>
      </Card>
      <Card>
        <CardHeader>
          <CardTitle>{t("openVisit.logged")}</CardTitle>
        </CardHeader>
        <CardContent>
          <ul className="list-disc space-y-1 pl-5 text-sm">
            <li>{t("openVisit.loggedTimes")}</li>
            <li>{t("openVisit.loggedViews")}</li>
            <li>{t("openVisit.loggedCode", { code: session.supportCode })}</li>
          </ul>
        </CardContent>
      </Card>
      <OpenVisitForm id={request.id} minutes={request.minutes} />
    </AdminShell>
  );
}

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { Button } from "@/components/ui/button";
import type { SupportRequestRow } from "@/features/support-access/types";
import { getRequest } from "@/features/support-access/admin/visits";
import { requireAdmin } from "@/lib/auth/admin/require";
import { formatDateTime } from "@/lib/format/date";
import { ADMIN_PATH } from "@/lib/tenancy/routes";
import { adminSignOut } from "../../actions";
import { AdminShell } from "../../_components/admin-shell";
import { ADMIN_TIME_ZONE } from "../../_components/format";

// Where a request or visit stands: ended, out of time, declined, lapsed and so on (approved demo screen 8).
// It reads the caller's own list only, so it opens no screen of the center and writes nothing in its log.
export default function RequestStatePage({ params }: PageProps<"/admin/requests/[id]">) {
  return (
    <Suspense>
      <State params={params} />
    </Suspense>
  );
}

/** Which text of `supportAdmin.closed` a row gets, with the time it speaks of. */
function describe(r: SupportRequestRow) {
  switch (r.state) {
    case "ended":
      return { key: r.end_reason === "owner_ended" ? "byOwner" : "ended", time: r.ended_at } as const;
    case "expired":
      return { key: "expired", time: r.expires_at } as const;
    // 24 hours passed: unanswered, or approved and the visit never opened.
    case "lapsed":
      return { key: r.decided_at ? "neverOpened" : "lapsed", time: r.request_expires_at } as const;
    case "approval_cancelled":
      return { key: "cancelled", time: r.ended_at } as const;
    case "declined":
    case "withdrawn":
      return { key: r.state, time: r.decided_at } as const;
    case "requested":
    case "approved":
      return { key: r.state, time: r.request_expires_at } as const;
    case "open":
      return { key: "open", time: r.expires_at } as const;
  }
}

async function State({ params }: { params: Promise<{ id: string }> }) {
  const session = await requireAdmin();
  const { id } = await params;
  const request = await getRequest(session, id);
  if (!request) redirect(ADMIN_PATH);
  const t = await getTranslations("supportAdmin");
  const { key, time } = describe(request);
  const next =
    request.state === "approved"
      ? { href: `${ADMIN_PATH}/visits/${request.id}/open`, label: t("home.open") }
      : request.state === "open"
        ? { href: `${ADMIN_PATH}/visits/${request.id}`, label: t("home.resume") }
        : null;
  return (
    <AdminShell account={{ supportCode: session.supportCode, signOut: adminSignOut }}>
      <h1 className="text-2xl font-semibold">{t(`closed.${key}.title`)}</h1>
      <p>
        <strong>{request.center_name}</strong>
      </p>
      <p data-testid="request-state" data-state={request.state}>
        {t(`closed.${key}.body`, { time: time ? formatDateTime(time, ADMIN_TIME_ZONE) : "", n: request.minutes })}
      </p>
      <div className="flex flex-wrap gap-2">
        {next && (
          <Button asChild className="min-h-touch">
            <a href={next.href}>{next.label}</a>
          </Button>
        )}
        <Button asChild variant={next ? "outline" : "default"} className="min-h-touch">
          <a href={ADMIN_PATH}>{t("closed.back")}</a>
        </Button>
      </div>
    </AdminShell>
  );
}

import { getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { SUPPORT_VIEW_CODES, type SupportViewCode } from "@/db/schema";
import type { AdminSession } from "@/features/support-access/admin/session";
import { readView, type ViewData } from "@/features/support-access/admin/visits";
import { beginPageView } from "@/lib/audit";
import { formatTime } from "@/lib/format/date";
import { ADMIN_PATH, ADMIN_SIGN_IN_PATH } from "@/lib/tenancy/routes";
import { adminSignOut, endSupportVisit } from "../actions";
import { AdminShell } from "./admin-shell";
import { Countdown } from "./countdown";
import { ADMIN_TIME_ZONE } from "./format";

const HREF = { overview: "", delivery: "/delivery", imports: "/imports" } satisfies Record<SupportViewCode, string>;

/** Read-only banner with the time left and "End visit", the three tabs, then the view (approved demo screens 6, 7). */
export async function VisitScreen<V extends SupportViewCode>({
  session,
  id,
  view,
  children,
}: {
  session: AdminSession;
  id: string;
  view: V;
  children: (data: ViewData[V]) => ReactNode;
}) {
  // Before the screen is opened: a prefetch render stops here, so it writes no entry in the center's log.
  await beginPageView();
  const result = await readView(session, id, view);
  if (result.kind === "no_session") redirect(ADMIN_SIGN_IN_PATH);
  if (result.kind === "not_found") redirect(ADMIN_PATH);
  if (result.kind === "closed") redirect(`${ADMIN_PATH}/requests/${result.request.id}`);

  const t = await getTranslations("supportAdmin");
  const access = await getTranslations("supportAccess");
  const { request } = result;
  const base = `${ADMIN_PATH}/visits/${request.id}`;
  const end = (
    <form action={endSupportVisit}>
      <input type="hidden" name="id" value={request.id} />
      <Button type="submit" variant="destructive" className="min-h-touch">
        {t("visit.end")}
      </Button>
    </form>
  );
  const account = { supportCode: session.supportCode, signOut: adminSignOut };
  if (result.kind === "unavailable") {
    return (
      <AdminShell account={account}>
        <h1 className="text-2xl font-semibold">{t("visit.unavailableTitle")}</h1>
        <p>{t("visit.unavailableBody")}</p>
        {end}
      </AdminShell>
    );
  }
  const expiresAt = request.expires_at!;
  return (
    <AdminShell account={account}>
      <div
        role="region"
        aria-label={t("visit.banner")}
        className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border-2 border-warning bg-background px-3 py-2"
        data-testid="visit-banner"
      >
        <div className="min-w-48 flex-1">
          <p className="font-semibold">{t("visit.banner")}</p>
          <p className="text-sm">
            {request.center_name} · <Countdown seconds={secondsUntil(expiresAt)} endedHref={`${ADMIN_PATH}/requests/${request.id}`} /> ·{" "}
            {t("visit.until", { time: formatTime(expiresAt, ADMIN_TIME_ZONE) })}
          </p>
        </div>
        {end}
      </div>
      <h1 className="text-2xl font-semibold">{access(`view.${view as SupportViewCode}`)}</h1>
      <nav aria-label={t("visit.tabsLabel")} className="flex flex-wrap gap-1 border-b">
        {SUPPORT_VIEW_CODES.map((v) => (
          // Full loads on purpose: each screen shown is one entry in the center's log, and none is kept.
          <a
            key={v}
            href={`${base}${HREF[v]}`}
            aria-current={v === view ? "page" : undefined}
            className="flex min-h-touch items-center border-b-2 border-transparent px-3 text-sm aria-[current=page]:border-primary aria-[current=page]:font-semibold"
          >
            {access(`view.${v}`)}
          </a>
        ))}
      </nav>
      <p className="text-sm text-muted-foreground">{t("visit.note")}</p>
      {children(result.data)}
    </AdminShell>
  );
}

const secondsUntil = (at: Date) => Math.max(1, Math.ceil((at.getTime() - Date.now()) / 1000));

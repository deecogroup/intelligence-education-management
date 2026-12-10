import { BellIcon } from "lucide-react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { MarkAllReadButton } from "@/components/notifications/mark-read-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { withTenant } from "@/db";
import { leaveRangeText } from "@/features/leave/format";
import { listMyNotifications } from "@/features/notifications/service";
import { notificationsEnabled } from "@/features/notifications/flag";
import { requireStaff } from "@/lib/auth";
import { formatDate } from "@/lib/format/date";
import { tenantToday } from "@/lib/tenancy/today";

// The signed-in user's notifications (issue #104): every staff role reads its own (the database
// shows only the recipient's rows). Each leave notice links to the request, read under the
// caller's own permissions. Behind FEATURE_LEAVE_REQUESTS until other notices exist.
export default function NotificationsPage({ searchParams }: PageProps<"/staff/notifications">) {
  return (
    <Suspense>
      <Notifications searchParams={searchParams} />
    </Suspense>
  );
}

async function Notifications({ searchParams }: Pick<PageProps<"/staff/notifications">, "searchParams">) {
  const session = await requireStaff();
  if (!notificationsEnabled()) notFound();
  const t = await getTranslations("notifications");
  const raw = (await searchParams).before;
  const before = typeof raw === "string" && raw.length <= 80 ? raw : undefined;
  const data = await withTenant(session.ctx, async (tx) => {
    const result = await listMyNotifications(tx, session, { before });
    const { timeZone } = await tenantToday({ tx }, session.tenantId);
    return { result, timeZone };
  });
  const items = data.result.ok ? data.result.data.items : [];
  const nextBefore = data.result.ok ? data.result.data.nextBefore : null;
  const day = (iso: string) => formatDate(new Intl.DateTimeFormat("en-CA", { timeZone: data.timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(iso)));
  const anyUnread = items.some((i) => i.readAt === null);
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      {anyUnread && <MarkAllReadButton />}
      {items.length === 0 ? (
        <EmptyState icon={<BellIcon aria-hidden />} title={t("emptyTitle")} description={t("emptyBody")} />
      ) : (
        <ul className="flex flex-col gap-2" data-testid="notification-list">
          {items.map((n) => (
            <li key={n.id}>
              <Card data-testid="notification" data-kind={n.kind} data-unread={n.readAt === null}>
                <CardContent className="flex flex-col gap-2 p-3 md:p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="min-w-0 break-words text-sm" data-testid="notification-text">
                      {n.leave
                        ? t(n.kind === "leave.requested" ? "kind.requested" : "kind.withdrawn", { name: n.leave.teacherName, range: leaveRangeText(n.leave) })
                        : t("unavailable")}
                    </p>
                    {n.readAt === null && <Badge variant="default">{t("unread")}</Badge>}
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs text-muted-foreground">{day(n.createdAt)}</span>
                    {n.leave && (
                      <Button asChild variant="outline" size="sm">
                        <Link href={`/staff/leave/${n.leave.leaveRequestId}`} data-testid="notification-open">
                          {t("open")}
                        </Link>
                      </Button>
                    )}
                  </div>
                </CardContent>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {nextBefore && (
        <Button asChild variant="outline" size="lg">
          <Link href={`/staff/notifications?before=${encodeURIComponent(nextBefore)}`}>{t("more")}</Link>
        </Button>
      )}
    </div>
  );
}

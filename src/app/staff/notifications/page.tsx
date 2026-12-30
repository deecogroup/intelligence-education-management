import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { Suspense } from "react";
import { MarkAllReadButton } from "@/components/notifications/mark-read-button";
import { NotificationList } from "@/components/notifications/notification-list";
import { withTenant } from "@/db";
import { listMyNotifications } from "@/features/notifications/service";
import { notificationsEnabled } from "@/features/notifications/flag";
import { supportAccessEnabled } from "@/features/support-access/center/flag";
import { requireStaff } from "@/lib/auth";
import { tenantToday } from "@/lib/tenancy/today";

// The signed-in user's notifications (issue #104): every staff role reads its own (the database
// shows only the recipient's rows). Each leave notice links to the part of the request for
// that branch (owner, manager), to the request (HR) or to My leave (a teacher, who also has /teacher/notifications). Behind FEATURE_LEAVE_REQUESTS until other notices exist.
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
  const anyUnread = items.some((i) => i.readAt === null);
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <h1 className="text-xl font-semibold lg:text-2xl">{t("title")}</h1>
      <p className="text-sm text-muted-foreground">{t("intro")}</p>
      {anyUnread && <MarkAllReadButton />}
      <NotificationList supportAccess={supportAccessEnabled()} items={items} role={session.role} timeZone={data.timeZone} moreHref={nextBefore ? `/staff/notifications?before=${encodeURIComponent(nextBefore)}` : null} />
    </div>
  );
}

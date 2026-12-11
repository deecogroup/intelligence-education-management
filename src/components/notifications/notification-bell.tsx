import { BellIcon } from "lucide-react";
import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { withTenant } from "@/db";
import { countUnreadNotifications } from "@/features/notifications/service";
import type { StaffSession } from "@/lib/auth";

/** The bell in the header of the staff and teacher shells: a link to the list with the unread count (issue #104). */
export async function NotificationBell({ session }: { session: StaffSession }) {
  const t = await getTranslations("notifications");
  const result = await withTenant(session.ctx, (tx) => countUnreadNotifications(tx, session));
  const count = result.ok ? result.data : 0;
  return (
    <Link
      href={session.role === "teacher" ? "/teacher/notifications" : "/staff/notifications"}
      aria-label={count > 0 ? t("bellUnread", { count }) : t("bell")}
      data-testid="notification-bell"
      className="relative inline-flex size-touch shrink-0 items-center justify-center rounded-full hover:bg-primary-foreground/15 focus-visible:ring-2 focus-visible:ring-primary-foreground focus-visible:outline-none"
    >
      <BellIcon className="size-5" aria-hidden />
      {count > 0 && (
        <span
          data-testid="notification-bell-count"
          className="absolute top-1 right-1 flex min-w-5 items-center justify-center rounded-full bg-primary-foreground px-1 text-xs font-semibold text-primary tabular-nums"
        >
          {count > 99 ? "99+" : count}
        </span>
      )}
    </Link>
  );
}

"use client";

import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useTransition } from "react";
import { Button } from "@/components/ui/button";
import { markNotificationsReadAction } from "@/features/notifications/actions";

/** "Đánh dấu đã đọc tất cả": marks every unread notification of the caller read. */
export function MarkAllReadButton() {
  const t = useTranslations("notifications");
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  return (
    <Button
      type="button"
      variant="outline"
      size="lg"
      className="w-full sm:w-auto"
      disabled={pending}
      data-testid="notifications-mark-all"
      onClick={() =>
        startTransition(async () => {
          const result = await markNotificationsReadAction({ all: true });
          if (result.ok) router.refresh();
        })
      }
    >
      {pending ? t("marking") : t("markAll")}
    </Button>
  );
}

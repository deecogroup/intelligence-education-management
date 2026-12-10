// In-app notifications (issue #104, Platform module; architecture.md "Migrated: teacher leave
// requests"). A row holds only ids; the text is built from the entity the caller may read.
import type { NotificationKind } from "@/db";

export const MAX_NOTIFICATIONS_PAGE = 50;
export const MAX_NOTIFICATION_IDS = 200;

export type NotificationItem = {
  id: string;
  kind: NotificationKind;
  createdAt: string; // ISO UTC
  readAt: string | null;
  /** null: the leave part is no longer readable by the caller ("no longer available"). Never the reason. */
  leave: {
    partId: string;
    leaveRequestId: string;
    branchId: string;
    teacherId: string;
    teacherName: string;
    startsOn: string;
    endsOn: string;
    startsTime: string | null;
    endsTime: string | null;
  } | null;
};

// In-app notifications (issue #104, Platform module; architecture.md "Migrated: teacher leave
// requests"). A row holds only ids; the text is built from the entity the caller may read.
import type { NotificationKind, OwnerAlertKind } from "@/db";
import type { LeavePartViewStatus } from "@/features/leave/types";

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
    branchName: string;
    teacherId: string;
    teacherName: string;
    startsOn: string;
    endsOn: string;
    startsTime: string | null;
    endsTime: string | null;
    /** The part's status as shown (withdrawn when the request is), for every kind (#105). */
    partStatus: LeavePartViewStatus;
    /** The manager's note: filled for `leave.approved` and `leave.declined` only. */
    note: string | null;
  } | null;
  /** `waiting_list.minimum_reached` (#145): the class that reached its minimum; null when it is no longer readable or was deleted. */
  waitingList: {
    classId: string;
    classCode: string;
    className: string;
    branchName: string;
    minStudents: number | null;
  } | null;
  /**
   * `tuition.overdue_escalated` (#119): the overdue case that came to the caller. No amount. null
   * when the task is no longer readable by the caller (e.g. reassigned to someone they cannot see).
   */
  overdue: {
    taskId: string;
    enrolmentId: string;
    studentId: string;
    studentName: string;
    courseName: string;
    branchName: string;
  } | null;
  /**
   * `referral.rewarded` (#149): the reward task that came to the caller, with who referred whom. No code and
   * no phone. `referrerName` is null for a family the caller cannot see; the whole object is null when the
   * task is no longer readable by the caller.
   */
  referral: {
    taskId: string;
    referrerName: string | null;
    studentName: string;
    rewardKind: "discount" | "gift" | null;
    rewardValueVnd: number | null;
  } | null;
  /**
   * `discount_request.proposed | approved | declined` (#147): the request, read under its own policies;
   * null when it is no longer readable by the caller. Staff-only: the amount, never the reason.
   */
  discount: {
    requestId: string;
    enrolmentId: string;
    studentId: string;
    studentName: string;
    courseName: string;
    branchName: string;
    /** The amount asked for; for `approved`, `decidedAmountVnd` is what was granted. */
    requestedAmountVnd: number;
    decidedAmountVnd: number | null;
    /** The owner's note: filled for `discount_request.declined` only. */
    note: string | null;
  } | null;
  /**
   * `owner_alert.opened` (#161): the alert, read under the caller's own policies; null when it is no longer readable
   * (e.g. an accountant after the owner turned `alerts.accountant_access` off). No figure. `branchName` is null for the
   * center-wide approvals alert; `cleared`: the condition has ended since.
   */
  ownerAlert: {
    alertId: string;
    kind: OwnerAlertKind;
    branchName: string | null;
    openedOn: string;
    cleared: boolean;
  } | null;
  /**
   * `support.requested | opened | ended` (#185, ADR 0027 §9): the request, read under its own policies (the center's owner
   * only); null when it is no longer readable. The support code and the minutes, never the written reason.
   */
  support: {
    supportCode: string;
    minutes: number;
  } | null;
};

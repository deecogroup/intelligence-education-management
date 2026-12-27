// Contract of the weekly owner summary (issue #162, ADR 0023). Pure types: the worker builds the
// payload, the renderer turns it into the email. Aggregates only: there is deliberately no field for
// a name, a student, a branch or an id, so none can reach the email.
import type { OwnerAlertKind } from "@/db/schema";
import type { OwnerApprovalType } from "@/features/owner-approvals/types";

/** A figure of the summarised week next to the same figure of the week before it. */
export type WeeklyFigure<T> = { value: T; before: T };

export type OwnerWeeklySummary = {
  centerName: string;
  /** Monday and Sunday of the summarised week, `YYYY-MM-DD` in the tenant's calendar. */
  weekStart: string;
  weekEnd: string;
  figures: {
    /** Whole đồng: payments not voided, by local payment day. */
    collectedVnd: WeeklyFigure<number>;
    newEnrolments: WeeklyFigure<number>;
    leavers: WeeklyFigure<number>;
    /** Whole percent (attended / marks, rounded half up); null when nothing was marked. */
    attendancePercent: WeeklyFigure<number | null>;
  };
  /** As of the moment the email is built, not of the week. */
  now: {
    overdueVnd: number;
    overdueCount: number;
    renewalsOpen: number;
  };
  /**
   * Open owner alerts by kind (a kind open at three branches counts 3), kinds with none left out.
   * null while FEATURE_OWNER_ALERTS is off: the email leaves the section out.
   */
  openAlerts: { kind: OwnerAlertKind; count: number }[] | null;
  /** Waiting approvals, counted as the inbox counts them. null while FEATURE_OWNER_APPROVALS is off. */
  approvals: { total: number; byType: Record<OwnerApprovalType, number> } | null;
  /** The center's own `/staff/overview`: no token, opening it needs the owner's sign-in. */
  overviewUrl: string;
};

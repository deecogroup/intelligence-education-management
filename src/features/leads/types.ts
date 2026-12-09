// Lead pipeline (issue #108): shared constants and result types. Pure (no I/O), so client
// components and the service can import them. Contract: architecture.md §4 "Migrated: lead pipeline".
import type {
  LeadEventKind,
  LeadLostReason,
  LeadSourceKey,
  LeadStage,
} from "@/db/schema";

/** Leads per page of the list view. */
export const LEAD_LIST_PAGE_SIZE = 50;
/** Most cards an open board column shows; the rest is reached through the list view. */
export const LEAD_BOARD_COLUMN_CAP = 200;
/** `enrolled` and `lost` columns show the leads that reached the stage within this many days. */
export const LEAD_BOARD_CLOSED_DAYS = 30;
/** Furthest a next follow-up date may be from today, in days (AC1 contract). */
export const LEAD_FOLLOW_UP_MAX_DAYS = 365;

/** Stages that end a lead; every other stage is "open". */
export const CLOSED_LEAD_STAGES: readonly LeadStage[] = ["enrolled", "lost"];

export const FOLLOW_UP_FILTERS = [
  "overdue",
  "today",
  "next_7_days",
  "not_set",
] as const;
export type FollowUpFilter = (typeof FOLLOW_UP_FILTERS)[number];

export type LeadSourceRef = {
  id: string;
  systemKey: LeadSourceKey | null;
  name: string | null;
};

export type LeadRow = {
  studentId: string;
  studentCode: string;
  studentFullName: string;
  /** The primary parent. */
  guardianFullName: string | null;
  guardianPhone: string | null;
  branchId: string;
  stage: LeadStage;
  lostReason: LeadLostReason | null;
  /** Label: `name ?? t("leads.sources." + systemKey)`. */
  source: LeadSourceRef | null;
  assignedUser: { id: string; fullName: string } | null;
  /**
   * The lead is open and its salesperson can no longer take it (disabled, or no longer at the
   * branch): it shows under "unassigned" with a "has left" badge (#109 AC4, defaults row 153).
   */
  assigneeInactive: boolean;
  nextFollowUpDate: string | null;
  /** The lead's current note (the last one saved), or null. */
  note: string | null;
  /** UTC ISO instant. */
  stageChangedAt: string;
  createdAt: string;
  version: number;
  /** The lead is assigned to the caller (AC5: own leads are highlighted). */
  isOwn: boolean;
};

export type LeadList = { items: LeadRow[]; total: number; page: number };

export type LeadBoardColumn = {
  stage: LeadStage;
  /** The center uses this stage (settings); a disabled column shows only while it holds leads. */
  enabled: boolean;
  /** Leads in the column (all of them, or the last 30 days for enrolled and lost). */
  count: number;
  items: LeadRow[];
};
export type LeadBoard = { columns: LeadBoardColumn[] };

export type LeadFormOptions = {
  /** Branches where the user may add leads. */
  branches: { id: string; name: string }[];
  /** Active sources by `sort_order`. */
  sources: LeadSourceRef[];
  /** Enabled stages, in pipeline order. */
  stages: LeadStage[];
  /**
   * Users who may be a lead's salesperson (active sales and branch managers of the branch, the
   * owner), with the visible branches where each is eligible (#109): pickers offer only those at
   * the lead's branch.
   */
  salespeople: { id: string; fullName: string; branchIds: string[] }[];
  /** `leads.assignment_mode` (defaults row 7). */
  assignmentMode: "round_robin" | "manual";
};

/** The salespeople a lead of `branchId` may be given to. */
export function salespeopleAt(
  salespeople: LeadFormOptions["salespeople"],
  branchId: string,
) {
  return salespeople.filter((p) => p.branchIds.includes(branchId));
}

/** A lead's salesperson on the student profile. */
export type LeadAssignment = {
  branchId: string;
  version: number;
  assignedUser: { id: string; fullName: string } | null;
  assigneeInactive: boolean;
};

export type LeadHistoryUser = { id: string; fullName: string };
export type LeadHistoryEvent = {
  id: string;
  kind: LeadEventKind;
  fromStage: LeadStage | null;
  toStage: LeadStage | null;
  lostReason: LeadLostReason | null;
  fromUser: LeadHistoryUser | null;
  toUser: LeadHistoryUser | null;
  byUser: LeadHistoryUser | null;
  note: string | null;
  occurredAt: Date;
};

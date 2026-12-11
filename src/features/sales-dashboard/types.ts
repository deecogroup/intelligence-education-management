// Sales dashboard (issue #164, slice D): result types. Pure, so screens and the service share them.
// Visibility rule: a sales caller's result never holds another person's revenue, enrolments, target,
// pipeline or conversion; the leaderboard rows carry name, rank and `isMe` only (`revenueVnd` is null).
import type { LeadSourceKey, LeadStage } from "@/db/schema";

export type DashboardKind = "new" | "renewal";
export type EnrolmentCounts = "new_and_renewal" | "new_only";

export type StageCount = { stage: LeadStage; enabled: boolean; count: number };

export type SourceConversion = {
  leadSourceId: string | null;
  systemKey: LeadSourceKey | null;
  name: string | null;
  leads: number;
  enrolled: number;
  lost: number;
};

export type KindFigures = Record<DashboardKind, { enrolments: number; revenueVnd: number }>;

export type PersonFigures = {
  salesUserId: string;
  salesName: string;
  /** From the targets list; false = left or no longer at the branch. */
  current: boolean;
  revenueVnd: number;
  revenueTargetVnd: number | null;
  /** Counted per the setting `sales.enrolment_target_counts`. */
  enrolments: number;
  enrolmentTarget: number | null;
  byKind: KindFigures;
  pipeline: StageCount[];
  conversion: SourceConversion[];
  /** null = no commission line this month. */
  rank: number | null;
};

export type LeaderboardEntry = {
  /** For a sales caller null on every row but their own: the id of a colleague never leaves the service. */
  salesUserId: string | null;
  salesName: string;
  rank: number;
  isMe: boolean;
  /** ALWAYS null for a sales caller. */
  revenueVnd: number | null;
};

export type BranchTotal = Omit<PersonFigures, "salesUserId" | "salesName" | "current" | "rank"> & {
  unassignedPipeline: StageCount[];
  unassignedConversion: SourceConversion[];
};

export type BranchDashboard = {
  branchId: string;
  branchName: string;
  /** Managers only (null for sales). */
  total: BranchTotal | null;
  /** Sales: exactly themselves. */
  people: PersonFigures[];
  leaderboard: LeaderboardEntry[];
};

export type SalesDashboard = {
  /** `YYYY-MM`. */
  month: string;
  enrolmentCounts: EnrolmentCounts;
  pendingCount: number;
  branches: BranchDashboard[];
};

// ---- Trend (issue #324): the figures of the six months ending at the chosen month, read in one go. ----

/** One month of one salesperson at one branch (only the caller's own rows for sales). */
export type TrendRow = {
  month: string;
  branchId: string;
  salesUserId: string;
  newEnrolments: number;
  renewalEnrolments: number;
  newRevenueVnd: number;
  renewalRevenueVnd: number;
  /** Sum of the month's commission lines (`amount_vnd`): provisional, before any tier bonus of a statement. */
  commissionVnd: number;
};

/** A stored target: `salesUserId` null is the branch's own row (never read for sales). */
export type TrendTarget = {
  month: string;
  branchId: string;
  salesUserId: string | null;
  revenueTargetVnd: number | null;
  enrolmentTarget: number | null;
};

export type SalesTrend = {
  /** Oldest first, ending at the chosen month. */
  months: string[];
  rows: TrendRow[];
  targets: TrendTarget[];
};

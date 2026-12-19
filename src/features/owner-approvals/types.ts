// The owner's approvals inbox (issue #163, slice D). Types shared by the service, the actions and the screens: no
// server-only imports. Amounts are whole VND (integers); times are ISO UTC strings (the screens format them in the
// center's time zone); calendar dates are `YYYY-MM-DD`.

export const OWNER_APPROVAL_TYPES = ["discount", "refund", "commission_statement", "pay_statement", "promotion_draft"] as const;
export type OwnerApprovalType = (typeof OWNER_APPROVAL_TYPES)[number];

/** Most items of one type the list shows; the rest are on the desktop screens of each module. */
export const MAX_APPROVAL_ITEMS_PER_TYPE = 50;

/** Longest note when declining (the discount and refund notes allow 500 characters). */
export const APPROVAL_NOTE_MAX = 500;

export type OwnerApprovalItem = {
  type: OwnerApprovalType;
  /** The record's id; a pay statement item is `<periodId>_<branchId>` (the draft parts of one period at one branch). */
  id: string;
  /** The record's version: a stale decision is `conflict.stale`. Null for a refund (the database refuses one decided meanwhile) and a pay statement (see `payParts` of the detail). */
  version: number | null;
  branchId: string | null;
  /** Null: the item spans branches (a promotion for several or all of them), see `branchCount`. */
  branchName: string | null;
  /** Branches a promotion applies to; 1 for every other type. */
  branchCount: number;
  /** A promotion offered at every open branch of the center. */
  allBranches: boolean;
  /** The student (discount, refund), the salesperson (commission statement), the promotion's name; null for pay. */
  subject: string | null;
  /** The course (discount, refund) or the month `YYYY-MM` (commission statement, pay statement); null for a promotion. */
  context: string | null;
  requestedByName: string | null;
  /** ISO, UTC. */
  requestedAt: string;
  /** The one figure shown on the list: the discount or refund amount, a statement's total, a promotion's amount off. */
  keyAmountVnd: number | null;
  /** A promotion that takes a percent off: basis points (1250 = 12.5 %); null otherwise. */
  keyPercentBp: number | null;
  actions: { approve: boolean; change: boolean; decline: boolean };
  /** The phone detail screen: /staff/approvals/m/<type>/<id>. */
  href: string;
};

export type OwnerApprovalCounts = Record<OwnerApprovalType, number>;

export type OwnerApprovalList = {
  items: OwnerApprovalItem[];
  /** Waiting items of each type (all of them, whatever the type filter and the cap). */
  counts: OwnerApprovalCounts;
  /** Types with more waiting items than the list shows: "more on the desktop". */
  more: OwnerApprovalType[];
};

/** One line of the detail screen: the label comes from `ownerApprovals.d.<key>`. */
export type ApprovalFact = {
  key: string;
  format: "text" | "vnd" | "date" | "dateRange" | "yesNo" | "month" | "count" | "percentOrVnd";
  /** `dateRange`: "<from>|<to>" (to may be empty); `month`: `YYYY-MM`; `percentOrVnd`: "p:<bp>" or "v:<vnd>". */
  value: string | number | boolean;
};

export type OwnerApprovalDetail = {
  item: OwnerApprovalItem;
  /** The proposer's free text (staff only): discount and refund. */
  reason: string | null;
  facts: ApprovalFact[];
  /** Discount: what the decision screen needs. */
  discount: null | { requestedAmountVnd: number; currentPriceVnd: number | null };
  /** Pay statement: the draft parts shown, each with its version; the decision carries exactly these. */
  payParts: { statementId: string; version: number }[] | null;
  /** The center's refund method choices are the payment methods; today is for the date field's default. */
  today: string;
  timeZone: string;
};

export type OwnerApprovalOutcome = "approved" | "changed" | "declined" | "activated";

export type OwnerApprovalDecided = {
  type: OwnerApprovalType;
  outcome: OwnerApprovalOutcome;
  /** Discount: the amount granted and the amount asked; refund: the amount refunded. */
  amountVnd: number | null;
  requestedAmountVnd: number | null;
  /** Refund: how and when it was paid (calendar date). */
  method: string | null;
  paidOn: string | null;
  /** What waits now, and the next item (the oldest) to open. */
  remaining: number;
  nextHref: string | null;
};

export const approvalHref = (type: OwnerApprovalType, id: string): string => `/staff/approvals/m/${type}/${id}`;

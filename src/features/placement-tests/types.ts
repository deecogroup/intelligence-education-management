// Placement tests (issue #165): wire types shared by the service, the lead profile, the booking
// dialog and the teacher's result page. No server code here, so client components may import them.
import type { LeadStage } from "@/db/schema";

export type PlacementTestBooked = {
  placementTestId: string;
  roomBookingId: string;
  stage: LeadStage;
  stageMoved: boolean;
  warnings: string[];
};

/** Derived, never stored: booked (no result yet), done (has a result) or cancelled (its booking was cancelled). */
export type PlacementTestState = "booked" | "done" | "cancelled";

export type PlacementResultView = {
  assessmentId: string;
  version: number;
  /** `YYYY-MM-DD`. */
  assessedOn: string;
  /** Canonical decimal text, or null. */
  score: string | null;
  maxScore: string | null;
  scale: string | null;
  level: string | null;
  comment: string | null;
  /** Entered by the signed-in user. */
  mine: boolean;
};

export type LeadPlacementTest = {
  placementTestId: string;
  roomBookingId: string;
  /** The booking's version (cancel needs it). */
  bookingVersion: number;
  branchId: string;
  roomName: string | null;
  teacherName: string | null;
  /** ISO UTC. */
  startsAt: string;
  endsAt: string;
  state: PlacementTestState;
  result: PlacementResultView | null;
  /** A booking writer of the branch, no result and the test not over: may cancel. */
  canCancel: boolean;
  /** May enter, change or remove the result (the owner and branch managers any; sales their own). */
  canEditResult: boolean;
};

/** A test as the assigned teacher sees it (the lead's code and name only). */
export type MyPlacementTest = {
  placementTestId: string;
  roomName: string | null;
  startsAt: string;
  endsAt: string;
  state: PlacementTestState;
  studentCode: string;
  studentName: string;
  result: PlacementResultView | null;
  canEditResult: boolean;
};

export type PlacementFormOptions = {
  branchId: string;
  rooms: { id: string; name: string; capacity: number }[];
  teachers: { id: string; fullName: string }[];
};

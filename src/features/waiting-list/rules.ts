// Pure rules of the waiting list (issue #145): when the minimum is reached, which waiting entries
// the opening dialog preselects, and which students may be put on a list. No I/O; ./service.ts
// reads and writes. The minimum rule is the same as the database trigger's
// (waiting_list_entry_minimum_notify, migration 0122): an alert once per crossing.
import type { ErrorCode } from "@/lib/errors";

/** The list reaches the class minimum with this add: `before` waiting below it, `after` at or above it. */
export function crossedMinimum(input: { before: number; after: number; minStudents: number | null }): boolean {
  const { before, after, minStudents } = input;
  return minStudents !== null && after >= minStudents && before < minStudents;
}

/** The list is at or above the class minimum (no minimum: never). */
export function minimumReached(waitingCount: number, minStudents: number | null): boolean {
  return minStudents !== null && waitingCount >= minStudents;
}

/** How many more students the class can take at its maximum (never below 0). */
export function freePlaces(maxStudents: number, rosterCount: number): number {
  return Math.max(0, maxStudents - rosterCount);
}

/** The ids the opening dialog ticks first: the first `freePlaces` waiting entries by queue order. */
export function defaultOfferSelection(waitingInQueueOrder: readonly { id: string }[], maxStudents: number, rosterCount: number): string[] {
  return waitingInQueueOrder.slice(0, freePlaces(maxStudents, rosterCount)).map((e) => e.id);
}

export type CandidateFacts = {
  studentBranchId: string;
  classBranchId: string;
  /** `merged` (#171) is refused like `left`. */
  studentStatus: "lead" | "enrolled" | "left" | "merged";
  alreadyWaiting: boolean;
  /** An open place on the class roster (not left yet). */
  onRoster: boolean;
};

/** The refusal for putting this student on this class's list, or null. Order: branch, status, waiting, roster. */
export function candidateProblem(f: CandidateFacts): ErrorCode | null {
  if (f.studentBranchId !== f.classBranchId) return "waiting_list.student_other_branch";
  if (f.studentStatus !== "lead" && f.studentStatus !== "enrolled") return "waiting_list.student_left";
  if (f.alreadyWaiting) return "waiting_list.already_waiting";
  if (f.onRoster) return "waiting_list.already_in_class";
  return null;
}

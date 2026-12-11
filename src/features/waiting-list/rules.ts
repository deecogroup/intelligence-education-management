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

/** Queue order: oldest first, then by id (the same order the database list uses). */
export function queueOrder<T extends { addedAt: string; id: string }>(entries: readonly T[]): T[] {
  return [...entries].sort((a, b) => (a.addedAt < b.addedAt ? -1 : a.addedAt > b.addedAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export type CandidateFacts = {
  studentBranchId: string;
  classBranchId: string;
  studentStatus: "lead" | "enrolled" | "left";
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

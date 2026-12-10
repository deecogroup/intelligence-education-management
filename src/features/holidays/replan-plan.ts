// Closure re-plan (issue #102), pure (no I/O): where the replacements of a class's affected
// sessions go and which clash problems a slot carries. ./replan.ts reads and writes the database.
import { replacementSlot, type Closure, type PlanSlot } from "@/features/classes/plan";
import type { Clash } from "@/features/clashes/types";
import { SESSION_FLAG_PROBLEMS, type SessionFlagProblem } from "@/lib/audit/actions";

export type Slot = { startsAt: Date; endsAt: Date };

/**
 * Replacements for the `affected` sessions of one class (cancelled in this batch), in start order.
 * Each goes at the first pattern slot after the latest start among the class's sessions that are
 * not cancelled and not in this batch, then after the replacement before it; days closed for the
 * center or the class's branch (the closure being saved included in `closures`) are skipped, and so
 * are starts the class already has (`all` holds every session of the class, cancelled ones too).
 * With nothing left standing, the first affected session is the point to start from (as #101).
 * A null entry: the pattern has no slot within the planning horizon (and none after it).
 */
export function planReplacements(input: {
  affected: readonly { id: string; startsAt: Date }[];
  all: readonly { id: string; startsAt: Date; status: string }[];
  slots: readonly PlanSlot[];
  branchId: string;
  closures: readonly Closure[];
}): { id: string; slot: Slot | null }[] {
  const affected = [...input.affected].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime() || a.id.localeCompare(b.id));
  if (affected.length === 0) return [];
  const inBatch = new Set(affected.map((a) => a.id));
  const standing = input.all.filter((s) => s.status !== "cancelled" && !inBatch.has(s.id));
  let after = standing.reduce<Date>((max, s) => (s.startsAt.getTime() > max.getTime() ? s.startsAt : max), standing[0]?.startsAt ?? affected[0].startsAt);
  const taken = input.all.map((s) => s.startsAt);
  const out: { id: string; slot: Slot | null }[] = [];
  let exhausted = false;
  for (const a of affected) {
    const slot = exhausted ? null : replacementSlot({ after, slots: input.slots, branchId: input.branchId, closures: input.closures, taken });
    if (!slot) {
      exhausted = true;
      out.push({ id: a.id, slot: null });
      continue;
    }
    out.push({ id: a.id, slot: { startsAt: slot.startsAt, endsAt: slot.endsAt } });
    taken.push(slot.startsAt);
    after = slot.startsAt;
  }
  return out;
}

/**
 * The problems a session carries: every clash kind except a capacity warning, plus `no_room` /
 * `no_teacher` when the class has none; in the order of `SESSION_FLAG_PROBLEMS`. Shown in the
 * previews and next to a flagged session; only those in `FLAGGING_PROBLEMS` (./replan-types.ts,
 * `needsFlag`) set the "needs fixing" flag, the warnings `teacher_unavailable` and `closed_day` do not.
 */
export function problemsOf(clashes: readonly Clash[], opts: { hasRoom: boolean; hasTeacher: boolean }): SessionFlagProblem[] {
  const found = new Set<SessionFlagProblem>();
  for (const c of clashes) {
    if (c.kind === "capacity" && c.severity === "warning") continue;
    found.add(c.kind);
  }
  if (!opts.hasRoom) found.add("no_room");
  if (!opts.hasTeacher) found.add("no_teacher");
  return SESSION_FLAG_PROBLEMS.filter((p) => found.has(p));
}

/** Clashes of a draft by the key of the proposed session. */
export function clashesByKey(clashes: readonly Clash[]): Map<string, Clash[]> {
  const out = new Map<string, Clash[]>();
  for (const c of clashes) out.set(c.key, [...(out.get(c.key) ?? []), c]);
  return out;
}

/** Local dates of an instant range check: is `date` inside any closure for the class's branch? */
export function closedOn(date: string, branchId: string, closures: readonly Closure[]): boolean {
  return closures.some((c) => (c.branchId === null || c.branchId === branchId) && c.startDate <= date && date <= c.endDate);
}

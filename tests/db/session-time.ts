/**
 * Clock-independent sessions for DB tests. The seed is fixed in time (`SEED_TAUGHT_BEFORE`,
 * scripts/db/seed-data.mts), but the database compares sessions with the real clock (attendance
 * window, make-up credit expiry, "starts in the future"). A test that needs a session at a given
 * distance from now() moves a seeded one there inside its own transaction instead of looking up a
 * seeded session by `now()`. Run these as the owner: the room is cleared (no time-of-day clash with
 * the seeded rooms) and the move goes through class_session_guard, so `taught_at` keeps its distance
 * from `starts_at` (a taught session stays taught_at >= starts_at) and a scheduled session stays untaught.
 */
import { sql } from "drizzle-orm";
import type { Tx } from "@/db/client";

/** A Postgres interval literal relative to now(), e.g. "-5 days" or "2 days". */
export type NowOffset = string;

/** Moves the session so that it starts at now() + `offset`, keeping its length. Room cleared. */
export async function moveSessionToNow(tx: Tx, sessionId: string, offset: NowOffset): Promise<void> {
  await tx.execute(
    sql`update class_session
           set taught_at = case when taught_at is null then null else now() + ${offset}::interval + (taught_at - starts_at) end,
               ends_at = now() + ${offset}::interval + (ends_at - starts_at),
               starts_at = now() + ${offset}::interval,
               room_id = null
         where id = ${sessionId}`,
  );
}

/**
 * A scheduled (not yet taught) session of the class, moved to now() + `ahead`. Give two sessions of
 * the same teacher different `ahead` values (they would clash otherwise). Returns the session id.
 */
export async function scheduledSessionAhead(tx: Tx, classId: string, ahead: NowOffset = "2 days"): Promise<string> {
  const picked = (await tx.execute(
    sql`select s.id::text from class_session s
         where s.class_id = ${classId} and s.status = 'scheduled'
         order by s.starts_at desc limit 1`,
  )) as unknown as { id: string }[];
  if (!picked[0]) throw new Error(`class ${classId} has no scheduled session to move`);
  await moveSessionToNow(tx, picked[0].id, ahead);
  return picked[0].id;
}

/**
 * Keeps a class's scheduled sessions ahead of now(): when the first of them starts less than `fromDays`
 * days from now (the seed's sessions end in early 2027), ALL the class's scheduled sessions move forward
 * by the same whole number of weeks, so the first one is the first slot after now() + `fromDays` days.
 * The weekday, time of day, room, teacher and the spacing between the sessions stay as seeded (no
 * clash that the seed does not have). Does nothing while the seeded sessions are still ahead. Run as the
 * owner, inside the test transaction.
 */
export async function keepClassSessionsAhead(tx: Tx, classId: string, fromDays = 1): Promise<void> {
  const [w] = (await tx.execute(
    sql`select (floor(extract(epoch from (now() + make_interval(days => ${fromDays}::int) - min(starts_at))) / 604800) + 1)::int as weeks
          from class_session where class_id = ${classId} and status = 'scheduled'
         having min(starts_at) <= now() + make_interval(days => ${fromDays}::int)`,
  )) as unknown as { weeks: number }[];
  if (!w) return;
  // Two steps (far away first, then back): (tenant, class, starts_at) is unique and checked row by row, and a whole-week
  // shift lands each session on the slot of another one of the class.
  await tx.execute(
    sql`update class_session set starts_at = starts_at + make_interval(weeks => ${w.weeks}, years => 100), ends_at = ends_at + make_interval(weeks => ${w.weeks}, years => 100)
         where class_id = ${classId} and status = 'scheduled'`,
  );
  await tx.execute(
    sql`update class_session set starts_at = starts_at - make_interval(years => 100), ends_at = ends_at - make_interval(years => 100)
         where class_id = ${classId} and status = 'scheduled' and starts_at > now() + interval '50 years'`,
  );
}

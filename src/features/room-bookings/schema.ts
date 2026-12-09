// Room bookings (issue #107): input validation, client-safe (no server code).
import { z } from "zod";
import { ROOM_BOOKING_PEOPLE_MAX, ROOM_BOOKING_PURPOSES, SCHEDULE_NOTE_MAX } from "@/db/schema";

/** Longest booking, in milliseconds (room_booking_times_check: 24 hours). */
export const MAX_BOOKING_MS = 24 * 60 * 60 * 1000;

const instant = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
// Whole numbers only: "12.5" is refused, not rounded.
const peopleCount = z
  .union([z.string().regex(/^\s*\d+\s*$/).transform(Number), z.number()])
  .pipe(z.number().int().min(1).max(ROOM_BOOKING_PEOPLE_MAX));
const note = z
  .string()
  .transform((s) => s.normalize("NFC").trim())
  .pipe(z.string().max(SCHEDULE_NOTE_MAX))
  .transform((s) => (s === "" ? null : s));
const teacherId = z.uuid().nullish().transform((v) => v ?? null);
const noteField = note.nullish().transform((v) => v ?? null);
const version = z.coerce.number().int().min(1);

const timesOk = (v: { startsAt: Date; endsAt: Date }) => v.endsAt > v.startsAt && v.endsAt.getTime() - v.startsAt.getTime() <= MAX_BOOKING_MS;
const times = { message: "end after start, at most 24 hours", path: ["endsAt"] };

export const roomBookingInputSchema = z
  .strictObject({
    branchId: z.uuid(),
    roomId: z.uuid(),
    startsAt: instant,
    endsAt: instant,
    purpose: z.enum(ROOM_BOOKING_PURPOSES),
    peopleCount,
    teacherId,
    note: noteField,
  })
  .refine(timesOk, times);
export type RoomBookingInput = z.input<typeof roomBookingInputSchema>;

export const roomBookingUpdateSchema = z
  .strictObject({
    id: z.uuid(),
    version,
    roomId: z.uuid(),
    startsAt: instant,
    endsAt: instant,
    purpose: z.enum(ROOM_BOOKING_PURPOSES),
    peopleCount,
    teacherId,
    note: noteField,
  })
  .refine(timesOk, times);
export type RoomBookingUpdateInput = z.input<typeof roomBookingUpdateSchema>;

export const roomBookingCancelSchema = z.strictObject({ id: z.uuid(), version });

export const roomCalendarInputSchema = z.strictObject({
  branchId: z.uuid(),
  /** Any local date of the week; the service uses its Monday. */
  weekStart: z.iso.date(),
});

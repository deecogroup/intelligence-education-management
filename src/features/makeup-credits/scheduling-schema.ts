// Input schemas of make-up scheduling (issue #126). Client-safe (zod only).
import { z } from "zod";
import { CLASH_OVERRIDE_REASON_CODES, OVERRIDE_REASON_CODES } from "@/lib/audit/actions";

export const scheduleMakeupSchema = z.strictObject({
  creditId: z.uuid(),
  version: z.number().int().positive(),
  target: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("session"), classSessionId: z.uuid(), reasonCode: z.enum(OVERRIDE_REASON_CODES).nullish() }),
    z.strictObject({
      kind: z.literal("separate"),
      roomId: z.uuid(),
      teacherId: z.uuid(),
      startsAt: z.iso.datetime(),
      endsAt: z.iso.datetime(),
      note: z.string().max(500).nullish(),
    }),
    // Joins a separate make-up lesson someone else already booked (defaults row 313): the same room, teacher and time.
    z.strictObject({ kind: z.literal("shared"), roomBookingId: z.uuid() }),
  ]),
  clashOverride: z.strictObject({ reasonCode: z.enum(CLASH_OVERRIDE_REASON_CODES) }).nullish(),
  sendConfirmation: z.boolean().default(true),
});
export type ScheduleMakeupInput = z.input<typeof scheduleMakeupSchema>;

export const unscheduleMakeupSchema = z.strictObject({ creditId: z.uuid(), version: z.number().int().positive() });
export const creditIdSchema = z.strictObject({ creditId: z.uuid() });
export const separateOptionsSchema = z.strictObject({ creditId: z.uuid(), startsAt: z.iso.datetime(), endsAt: z.iso.datetime() });
export const bookingRosterSchema = z.strictObject({ roomBookingId: z.uuid() });
export const markBookingSchema = z.strictObject({ roomBookingId: z.uuid(), creditId: z.uuid(), attended: z.boolean() });

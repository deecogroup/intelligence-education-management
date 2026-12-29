// What staff fix by hand in the check step of a classes import (issue #177, ADR 0022 sections 4 and 6),
// stored in import_row.corrections. Strict: unknown keys are refused. `teacherId` is the class's teacher
// chosen among several candidates (import_row.teacher_id is for teacher imports only).
import { z } from "zod";
import { MAX_SLOTS, slotProblems, type Slot } from "@/features/classes/pattern";

const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

export const importCorrectionsSchema = z
  .strictObject({
    slots: z
      .array(z.strictObject({ weekday: z.number().int().min(1).max(7), startTime: time, endTime: time }))
      .min(1)
      .max(MAX_SLOTS)
      .refine((s) => slotProblems(s).length === 0)
      .optional(),
    scheduleLater: z.literal(true).optional(),
    teacherId: z.uuid().optional(),
  });

export type ImportCorrections = { slots?: Slot[]; scheduleLater?: true; teacherId?: string };

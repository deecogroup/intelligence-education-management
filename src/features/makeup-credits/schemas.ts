// Input schemas of the make-up credit actions (issue #125). Pure (zod only). Text is trimmed,
// NFC, whitespace collapsed; empty means absent.
import { z } from "zod";
import { EXCEPTION_REASON_MAX } from "./types";

export const normalizeReason = (s: string): string => s.normalize("NFC").replace(/\s+/g, " ").trim();

export const grantExceptionSchema = z.strictObject({
  attendanceId: z.uuid(),
  reason: z.string().max(EXCEPTION_REASON_MAX * 4),
});
export type GrantExceptionInput = z.input<typeof grantExceptionSchema>;

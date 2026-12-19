// Manual discounts (issue #147): the zod schemas of the three commands and the list query, and the field
// errors they give back. Pure (no server-only) so the client form and the unit tests share them.
import { z } from "zod";
import { DISCOUNT_REQUEST_STATUSES, SALES_NOTE_MAX } from "@/db/schema";
import type { ErrorCode } from "@/lib/errors";
import { MAX_VND, parseVnd } from "@/lib/format/money";
import { MAX_DISCOUNT_REQUESTS_PAGE } from "./types";

const vnd = z
  .union([z.string(), z.number()])
  .transform((v, c) => {
    const n = parseVnd(v);
    if (n === null || n < 1 || n > MAX_VND) {
      c.addIssue({ code: "custom", message: "validation.invalid" });
      return z.NEVER;
    }
    return n;
  });

const text = (max: number) => z.string().trim().min(1, "validation.required").max(max, "validation.too_long");

export const proposeDiscountSchema = z.strictObject({
  enrolmentId: z.uuid(),
  amountVnd: vnd,
  reason: text(SALES_NOTE_MAX),
});
export type ProposeDiscountInput = z.infer<typeof proposeDiscountSchema>;

export const decideDiscountSchema = z.strictObject({
  id: z.uuid(),
  version: z.int().min(0),
  decision: z.enum(["approved", "declined"]),
  /** Approve only: the requested amount or less; omitted = the requested amount. */
  amountVnd: vnd.optional(),
  /** Required when declining. */
  note: z.string().trim().max(SALES_NOTE_MAX, "validation.too_long").optional(),
});
export type DecideDiscountInput = z.infer<typeof decideDiscountSchema>;

export const withdrawDiscountSchema = z.strictObject({ id: z.uuid(), version: z.int().min(0) });

export const listDiscountRequestsSchema = z.strictObject({
  status: z.enum(DISCOUNT_REQUEST_STATUSES).optional(),
  branchId: z.uuid().optional(),
  /** One request (the owner's phone decision screen, #163). */
  id: z.uuid().optional(),
  /** "<created_at ISO>|<id>" of the last row of the previous page. */
  before: z.string().max(80).optional(),
  limit: z.int().min(1).max(MAX_DISCOUNT_REQUESTS_PAGE).optional(),
});

/** The first error code of each field of a failed parse; anything else is `validation.invalid`. */
export function discountFieldErrors(error: z.ZodError): Record<string, ErrorCode> {
  const out: Record<string, ErrorCode> = {};
  for (const i of error.issues) {
    const key = String(i.path[0] ?? "form");
    if (!out[key]) out[key] = /^validation\.[a-z_]+$/.test(i.message) ? (i.message as ErrorCode) : "validation.invalid";
  }
  return out;
}

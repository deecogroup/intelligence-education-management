// The owner's approvals inbox (issue #163): the input schemas of the list and the decision actions. Pure, so the
// screens and the unit tests share them. Money is whole VND (parseVnd); the decisions are the existing ones.
import { z } from "zod";
import { PAYMENT_METHOD_OPTIONS } from "@/features/payments/form";
import { MAX_VND, parseVnd } from "@/lib/format/money";
import { MAX_APPROVE_PARTS } from "@/features/payroll/form";
import { APPROVAL_NOTE_MAX, OWNER_APPROVAL_TYPES } from "./types";

const typeSchema = z.enum(OWNER_APPROVAL_TYPES, "validation.invalid");

export const listApprovalsSchema = z.strictObject({
  type: typeSchema.optional(),
  branchId: z.uuid().optional(),
});

/** A record id; a pay statement item is `<period uuid>_<branch uuid>`. */
const UUID = "[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}";
const ID = new RegExp(`^${UUID}(_${UUID})?$`);
const PAY_ID = new RegExp(`^${UUID}_${UUID}$`);

export const detailSchema = z.strictObject({ type: typeSchema, id: z.string().regex(ID, "validation.invalid") });

/** `<period>_<branch>` of a pay statement item. */
export function splitPayItemId(id: string): { periodId: string; branchId: string } | null {
  const m = new RegExp(`^(${UUID})_(${UUID})$`).exec(id);
  return m ? { periodId: m[1].toLowerCase(), branchId: m[2].toLowerCase() } : null;
}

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
const note = z.string().trim().max(APPROVAL_NOTE_MAX, "validation.too_long");
const version = z.int().min(0);
const isoDay = z.iso.date("refunds.invalid_date");

export const decideApprovalSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("discount"),
    id: z.uuid(),
    version,
    decision: z.enum(["approved", "declined"]),
    /** Approve only: less than asked; omitted = the amount asked. */
    amountVnd: vnd.optional(),
    /** Required when declining. */
    note: note.optional(),
  }),
  z.strictObject({
    type: z.literal("refund"),
    id: z.uuid(),
    approve: z.boolean(),
    method: z.enum(PAYMENT_METHOD_OPTIONS, "validation.required").optional(),
    paidOn: isoDay.optional(),
    note: note.optional(),
  }),
  z.strictObject({ type: z.literal("commission_statement"), id: z.uuid(), version }),
  z.strictObject({ type: z.literal("pay_statement"), id: z.string().regex(PAY_ID, "validation.invalid"),
    /** The draft parts the screen showed, each with its version. */
    parts: z.array(z.strictObject({ statementId: z.uuid(), version })).min(1).max(MAX_APPROVE_PARTS),
  }),
  z.strictObject({ type: z.literal("promotion_draft"), id: z.uuid(), version }),
]);
export type DecideApprovalInput = z.input<typeof decideApprovalSchema>;

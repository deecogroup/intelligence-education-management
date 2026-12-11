import { describe, expect, it, vi } from "vitest";
import {
  COMMISSION_ACCRUAL_BATCH,
  COMMISSION_ACCRUAL_CRON,
  COMMISSION_ACCRUAL_QUEUE,
  QUEUES,
} from "@/lib/messaging/queue/queues";
import { accrueCommissionTenants, describeAccrualError } from "./commission-accrual";

describe("commission accrual job (#117 AC4)", () => {
  it("is a queue of its own, scheduled every five minutes, with no payload and no pg-boss retry", () => {
    expect(COMMISSION_ACCRUAL_QUEUE).toBe("commission.accrue");
    expect(QUEUES[COMMISSION_ACCRUAL_QUEUE].policy).toBe("singleton");
    expect(QUEUES[COMMISSION_ACCRUAL_QUEUE].retryLimit).toBe(0);
    expect(COMMISSION_ACCRUAL_CRON).toBe("*/5 * * * *");
    expect(COMMISSION_ACCRUAL_BATCH).toBeGreaterThan(0);
    expect(COMMISSION_ACCRUAL_BATCH).toBeLessThanOrEqual(10_000); // app_commission_accrue_pending's limit
  });

  it("accrues every tenant, adds up the counts and reports a failure without its message", async () => {
    const onError = vi.fn();
    const total = await accrueCommissionTenants(["a", "b", "c"], onError, async (id) => {
      if (id === "b") throw new TypeError("secret value 123");
      return { handled: 3, accrued: 2, unassigned: 1 };
    });
    expect(total).toEqual({ handled: 6, accrued: 4, unassigned: 2 });
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith("b", "TypeError");
  });

  it("names the failing request, SQLSTATE and constraint of a wrapped database error, never its text", () => {
    class PostgresError extends Error {
      constructor(
        message: string,
        readonly code: string,
        readonly constraint_name?: string,
        readonly detail?: string,
      ) {
        super(message);
      }
    }
    class DrizzleQueryError extends Error {}
    const id = "0b9a6f0e-2f7a-4d55-9a57-3f0c1d2e4b6a";
    const wrapped = new DrizzleQueryError("Failed query: select ... params: 123", {
      cause: new PostgresError(`commission accrual request ${id} (seq 42) failed`, "23514", "commission_line_sign_check"),
    });
    expect(describeAccrualError(wrapped)).toBe(
      `DrizzleQueryError sqlstate=23514 constraint=commission_line_sign_check request=${id} seq=42`,
    );
    // Any other database error: class and code only; the message and detail are dropped.
    const other = new PostgresError("value 5000000 for a named student", "22023", undefined, "amount=5000000");
    expect(describeAccrualError(other)).toBe("PostgresError sqlstate=22023");
    expect(describeAccrualError("boom")).toBe("string");
  });
});

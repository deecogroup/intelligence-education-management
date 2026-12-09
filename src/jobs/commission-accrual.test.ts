import { describe, expect, it, vi } from "vitest";
import {
  COMMISSION_ACCRUAL_BATCH,
  COMMISSION_ACCRUAL_CRON,
  COMMISSION_ACCRUAL_QUEUE,
  QUEUES,
} from "@/lib/messaging/queue/queues";
import { accrueCommissionTenants } from "./commission-accrual";

describe("commission accrual job (#117 AC4)", () => {
  it("is a queue of its own, scheduled every five minutes, with no payload and no pg-boss retry", () => {
    expect(COMMISSION_ACCRUAL_QUEUE).toBe("commission.accrue");
    expect(QUEUES[COMMISSION_ACCRUAL_QUEUE].policy).toBe("singleton");
    expect(QUEUES[COMMISSION_ACCRUAL_QUEUE].retryLimit).toBe(0);
    expect(COMMISSION_ACCRUAL_CRON).toBe("*/5 * * * *");
    expect(COMMISSION_ACCRUAL_BATCH).toBeGreaterThan(0);
    expect(COMMISSION_ACCRUAL_BATCH).toBeLessThanOrEqual(10_000); // app_commission_accrue_pending's limit
  });

  it("accrues every tenant, adds up the counts and reports a failure by class name only", async () => {
    const onError = vi.fn();
    const total = await accrueCommissionTenants(["a", "b", "c"], onError, async (id) => {
      if (id === "b") throw new TypeError("secret value 123");
      return { handled: 3, accrued: 2, unassigned: 1 };
    });
    expect(total).toEqual({ handled: 6, accrued: 4, unassigned: 2 });
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith("b", "TypeError");
  });
});

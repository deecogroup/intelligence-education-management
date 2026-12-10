import { describe, expect, it, vi } from "vitest";
import {
  parseUsageRecalculatePayload,
  QUEUES,
  USAGE_COUNT_CRON,
  USAGE_COUNT_QUEUE,
  USAGE_COUNT_TZ,
  USAGE_RECALCULATE_QUEUE,
  usageRecalculatePayloadSchema,
} from "@/lib/messaging/queue/queues";
import { countUsageTenants, isMonthNotStarted, recalculateUsageTenants } from "./usage-count";

const T = "00000000-0000-4000-8000-0000000000a1";

describe("usage queues (#182)", () => {
  it("usage.count is scheduled daily at 01:15 Ho Chi Minh time with the retry rules of the renewal sync", () => {
    expect(USAGE_COUNT_QUEUE).toBe("usage.count");
    expect(USAGE_COUNT_CRON).toBe("15 1 * * *");
    expect(USAGE_COUNT_TZ).toBe("Asia/Ho_Chi_Minh");
    expect(QUEUES[USAGE_COUNT_QUEUE]).toMatchObject({ policy: "singleton", retryLimit: 1, retryDelay: 300, expireInSeconds: 1800 });
  });
  it("usage.recalculate is manual and never retried", () => {
    expect(USAGE_RECALCULATE_QUEUE).toBe("usage.recalculate");
    expect(QUEUES[USAGE_RECALCULATE_QUEUE].retryLimit).toBe(0);
  });
});

describe("usage.recalculate payload", () => {
  it("accepts exactly { month, tenantId } (tenantId may be null for every center)", () => {
    expect(parseUsageRecalculatePayload({ month: "2026-11", tenantId: T })).toEqual({ month: "2026-11", tenantId: T });
    expect(parseUsageRecalculatePayload({ month: "2026-11", tenantId: null })).toEqual({ month: "2026-11", tenantId: null });
  });
  it("refuses any other key, a bad month, a bad id and a missing key", () => {
    expect(parseUsageRecalculatePayload({ month: "2026-11", tenantId: T, name: "x" })).toBeNull();
    expect(parseUsageRecalculatePayload({ month: "2026-13", tenantId: T })).toBeNull();
    expect(parseUsageRecalculatePayload({ month: "2026-11-01", tenantId: T })).toBeNull();
    expect(parseUsageRecalculatePayload({ month: "2026-11", tenantId: "nope" })).toBeNull();
    expect(parseUsageRecalculatePayload({ month: "2026-11" })).toBeNull();
    expect(parseUsageRecalculatePayload(null)).toBeNull();
    expect(usageRecalculatePayloadSchema.keyof().options.sort()).toEqual(["month", "tenantId"]);
  });
});

describe("daily usage job", () => {
  it("counts every tenant, adds up the totals and reports a failure by class name only", async () => {
    const onError = vi.fn();
    const total = await countUsageTenants(["a", "b", "c"], onError, async (id) => {
      if (id === "b") throw new RangeError("secret value 123");
      return { tenants: 1, months: 2, changedBranchRows: 3 };
    });
    expect(total).toEqual({ tenants: 2, months: 4, changedBranchRows: 6 });
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith("b", "RangeError");
  });
});

describe("manual usage job", () => {
  it("recalculates, skips a suspended center, and drops a month that has not started", async () => {
    const onError = vi.fn();
    const out = await recalculateUsageTenants(["a", "b", "c", "d"], "2026-12", onError, async (id) => {
      if (id === "b") return false;
      if (id === "c") throw Object.assign(new Error("month has not started"), { cause: { code: "22023" } });
      if (id === "d") throw new TypeError("boom");
      return true;
    });
    expect(out).toEqual({ recalculated: 1, skipped: 1, refused: 1, failed: 1 });
    expect(onError).toHaveBeenCalledTimes(2);
  });
  it("recognises the database's 22023 refusal on the error or its cause", () => {
    expect(isMonthNotStarted({ code: "22023" })).toBe(true);
    expect(isMonthNotStarted({ cause: { code: "22023" } })).toBe(true);
    expect(isMonthNotStarted(new Error("x"))).toBe(false);
    expect(isMonthNotStarted(null)).toBe(false);
  });
});

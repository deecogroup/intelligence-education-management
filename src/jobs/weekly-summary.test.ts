import { describe, expect, it, vi } from "vitest";
import { OWNER_WEEKLY_SUMMARY_CRON, OWNER_WEEKLY_SUMMARY_QUEUE, QUEUES } from "@/lib/messaging/queue/queues";
import { weeklySummaryTenants } from "./weekly-summary";

describe("weekly owner summary job (#162)", () => {
  it("is a queue of its own, every five minutes, no pg-boss retry, no payload", () => {
    expect(OWNER_WEEKLY_SUMMARY_QUEUE).toBe("owner.weekly_summary");
    expect(OWNER_WEEKLY_SUMMARY_CRON).toBe("*/5 * * * *");
    expect(QUEUES[OWNER_WEEKLY_SUMMARY_QUEUE]).toMatchObject({ policy: "singleton", retryLimit: 0 });
  });

  it("checks every tenant, adds up the counts and reports a failure by class name only", async () => {
    const onError = vi.fn();
    const total = await weeklySummaryTenants(["a", "b", "c"], onError, async (id) => {
      if (id === "b") throw new TypeError("secret value 123");
      return { due: 1, filed: 2 };
    });
    expect(total).toEqual({ due: 2, filed: 4 });
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith("b", "TypeError");
  });
});

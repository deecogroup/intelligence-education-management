import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Tx } from "@/db";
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

// Issue #162: emails queued before FEATURE_WEEKLY_SUMMARY went off are cancelled (the renderer answers null).
// env() reads the process environment once, so the flag is set before the module is first loaded.
const before = process.env.FEATURE_WEEKLY_SUMMARY;
beforeAll(() => {
  process.env.FEATURE_WEEKLY_SUMMARY = "off";
});
afterAll(() => {
  if (before === undefined) delete process.env.FEATURE_WEEKLY_SUMMARY;
  else process.env.FEATURE_WEEKLY_SUMMARY = before;
});

describe("renderWeeklySummaryEmail with the feature flag off", () => {
  it("answers null without touching the database, so the delivery cancels the row", async () => {
    const { renderWeeklySummaryEmail, weeklySummaryJobEnabled } = await import("./weekly-summary");
    expect(weeklySummaryJobEnabled()).toBe(false);
    const tx = new Proxy({}, { get: () => { throw new Error("the database must not be read"); } }) as unknown as Tx;
    const out = await renderWeeklySummaryEmail({ id: "m", tenantId: "t", centerName: "Trung tâm Mẫu", periodStart: "2026-12-14" }, tx);
    expect(out).toBeNull();
  });
});

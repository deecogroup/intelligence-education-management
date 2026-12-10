import { describe, expect, it, vi } from "vitest";
import { DEFAULT_QUEUE_ALERT_THRESHOLDS as T, evaluateQueueAlerts, runQueueAlerts, thresholdsFromEnv } from "./queue-alerts";

const A = "3f2b8c1e-1a2b-4c3d-8e9f-0123456789ab";
const B = "4f2b8c1e-1a2b-4c3d-8e9f-0123456789ab";

describe("evaluateQueueAlerts", () => {
  it("defaults are 20 failed in an hour and 15 minutes of backlog", () => {
    expect(T).toEqual({ failedMessages: 20, failedWindowMinutes: 60, backlogMinutes: 15 });
  });

  it("alerts on MORE than 20 failed messages, not on exactly 20", () => {
    const at = (n: number) => evaluateQueueAlerts({ failedByTenant: new Map([[A, n]]), oldestPendingSeconds: null }, T);
    expect(at(20)).toHaveLength(0);
    const [alert] = at(21);
    expect(alert).toMatchObject({ step: "failed-messages", tenantId: A, values: { failed: 21 } });
    expect(alert.runbook).toContain("#failed-messages");
  });

  it("counts each center on its own: two centers at 15 do not add up", () => {
    expect(evaluateQueueAlerts({ failedByTenant: new Map([[A, 15], [B, 15]]), oldestPendingSeconds: null }, T)).toHaveLength(0);
  });

  it("alerts when the oldest due job is older than 15 minutes", () => {
    const at = (s: number | null) => evaluateQueueAlerts({ failedByTenant: new Map(), oldestPendingSeconds: s }, T);
    expect(at(null)).toHaveLength(0);
    expect(at(15 * 60)).toHaveLength(0);
    const [alert] = at(15 * 60 + 1);
    expect(alert).toMatchObject({ step: "queue-backlog", key: "queue-backlog" });
    expect(alert.runbook).toContain("#queue-backlog");
    expect(alert.tenantId).toBeUndefined();
  });

  it("alerts carry numbers only", () => {
    const [alert] = evaluateQueueAlerts({ failedByTenant: new Map([[A, 30]]), oldestPendingSeconds: null }, T);
    expect(Object.values(alert.values).every((v) => typeof v === "number")).toBe(true);
  });

  it("reads thresholds from the configuration", () => {
    expect(thresholdsFromEnv({ ALERT_FAILED_MESSAGES_THRESHOLD: 5, ALERT_FAILED_MESSAGES_WINDOW_MINUTES: 30, ALERT_QUEUE_BACKLOG_MINUTES: 2 })).toEqual({
      failedMessages: 5,
      failedWindowMinutes: 30,
      backlogMinutes: 2,
    });
  });
});

describe("runQueueAlerts", () => {
  it("sends the raised alerts and survives a failing center", async () => {
    const send = vi.fn().mockResolvedValue(undefined);
    const onError = vi.fn();
    const n = await runQueueAlerts([A, B], {
      sender: { send },
      thresholds: T,
      failedCount: async (id) => {
        if (id === B) throw new TypeError("sql with Nguyen");
        return 25;
      },
      oldestPending: async () => 3600,
      onError,
    });
    expect(n).toBe(2);
    expect(send).toHaveBeenCalledTimes(2);
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(`tenant ${B}`, "TypeError");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("Nguyen");
  });

  it("reports only the error class when a read fails", async () => {
    const onError = vi.fn();
    await runQueueAlerts([A], {
      sender: { send: vi.fn() },
      thresholds: T,
      failedCount: async () => {
        throw new TypeError("secret 0901234567");
      },
      oldestPending: async () => {
        throw new Error("x");
      },
      onError,
    });
    expect(onError).toHaveBeenCalledWith(`tenant ${A}`, "TypeError");
    expect(JSON.stringify(onError.mock.calls)).not.toContain("0901234567");
  });
});

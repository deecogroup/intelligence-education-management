import { describe, expect, it, vi } from "vitest";
import { OWNER_ALERTS_CRON, OWNER_ALERTS_QUEUE, OWNER_ALERTS_TZ, QUEUES } from "@/lib/messaging/queue/queues";
import { ownerAlertsTenants } from "./owner-alerts";

describe("owner alerts job (#161)", () => {
  it("is a queue of its own, daily at 06:30 Vietnam time, one retry, no payload", () => {
    expect(OWNER_ALERTS_QUEUE).toBe("owner.alerts");
    expect(OWNER_ALERTS_CRON).toBe("30 6 * * *");
    expect(OWNER_ALERTS_TZ).toBe("Asia/Ho_Chi_Minh");
    expect(QUEUES[OWNER_ALERTS_QUEUE]).toMatchObject({ policy: "singleton", retryLimit: 1, retryDelay: 300, expireInSeconds: 1800 });
  });

  it("syncs every tenant, adds up the counts and reports a failure by class name only", async () => {
    const onError = vi.fn();
    const total = await ownerAlertsTenants(["a", "b", "c"], onError, async (id) => {
      if (id === "b") throw new TypeError("secret value 123");
      return { opened: 2, seen: 3, cleared: 1 };
    });
    expect(total).toEqual({ opened: 4, seen: 6, cleared: 2 });
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith("b", "TypeError");
  });
});

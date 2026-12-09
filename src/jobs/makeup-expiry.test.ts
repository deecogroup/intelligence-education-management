import { describe, expect, it, vi } from "vitest";
import { MAKEUP_EXPIRE_CRON, MAKEUP_EXPIRE_QUEUE, MAKEUP_EXPIRE_TZ, QUEUES, RENEWAL_SYNC_CRON } from "@/lib/messaging/queue/queues";
import { expireMakeupTenants } from "./makeup-expiry";

describe("daily make-up expiry job (#125)", () => {
  it("is a queue of its own, scheduled at 00:40 Ho Chi Minh time, before the renewal sync, with no payload", () => {
    expect(MAKEUP_EXPIRE_QUEUE).toBe("makeup.expire");
    expect(MAKEUP_EXPIRE_CRON).toBe("40 0 * * *");
    expect(MAKEUP_EXPIRE_TZ).toBe("Asia/Ho_Chi_Minh");
    expect(RENEWAL_SYNC_CRON).toBe("45 0 * * *");
    expect(QUEUES[MAKEUP_EXPIRE_QUEUE]).toMatchObject({ policy: "singleton", retryLimit: 1, retryDelay: 300, expireInSeconds: 1800, deleteAfterSeconds: 7 * 24 * 3600 });
  });

  it("runs every tenant, adds up the counts and reports a failure by class name only", async () => {
    const onError = vi.fn();
    const total = await expireMakeupTenants(["a", "b", "c"], onError, async (id) => {
      if (id === "b") throw new RangeError("secret value 123");
      return 2;
    });
    expect(total).toBe(4);
    expect(onError).toHaveBeenCalledExactlyOnceWith("b", "RangeError");
  });
});

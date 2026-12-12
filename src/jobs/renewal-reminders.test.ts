import { describe, expect, it, vi } from "vitest";
import { RENEWAL_REMINDERS_CRON, RENEWAL_REMINDERS_QUEUE, RENEWAL_REMINDERS_TZ, RENEWAL_SYNC_CRON, QUEUES } from "@/lib/messaging/queue/queues";
import { renewalRemindersTenants } from "./renewal-reminders";

describe("daily renewal reminder job (#128)", () => {
  it("is a queue of its own, scheduled daily at 00:55 Ho Chi Minh time, after the renewal sync, with no payload", () => {
    expect(RENEWAL_REMINDERS_QUEUE).toBe("renewal.reminders");
    expect(RENEWAL_REMINDERS_CRON).toBe("55 0 * * *");
    expect(RENEWAL_REMINDERS_TZ).toBe("Asia/Ho_Chi_Minh");
    expect(RENEWAL_SYNC_CRON).toBe("45 0 * * *");
    expect(QUEUES[RENEWAL_REMINDERS_QUEUE]).toMatchObject({ policy: "singleton", retryLimit: 1, retryDelay: 300 });
  });

  it("files for every tenant, adds up the counts and reports a failure by class name only", async () => {
    const onError = vi.fn();
    const total = await renewalRemindersTenants(["a", "b", "c"], onError, async (id) => {
      if (id === "b") throw new RangeError("secret value 123");
      return { due: 3, filed: 2 };
    });
    expect(total).toEqual({ due: 6, filed: 4 });
    expect(onError).toHaveBeenCalledExactlyOnceWith("b", "RangeError");
  });
});

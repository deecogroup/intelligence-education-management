import { describe, expect, it, vi } from "vitest";
import { QUEUES, RENEWAL_SYNC_CRON, RENEWAL_SYNC_QUEUE, RENEWAL_SYNC_TZ, OVERDUE_SYNC_CRON } from "@/lib/messaging/queue/queues";
import { syncRenewalTenants } from "./renewal-sync";

describe("daily renewal job (#127)", () => {
  it("is a queue of its own, scheduled daily at 00:45 Ho Chi Minh time, after the overdue sync, with no payload", () => {
    expect(RENEWAL_SYNC_QUEUE).toBe("renewal.sync");
    expect(RENEWAL_SYNC_CRON).toBe("45 0 * * *");
    expect(RENEWAL_SYNC_TZ).toBe("Asia/Ho_Chi_Minh");
    expect(OVERDUE_SYNC_CRON).toBe("30 0 * * *");
    expect(QUEUES[RENEWAL_SYNC_QUEUE]).toMatchObject({ policy: "singleton", retryLimit: 1, retryDelay: 300, expireInSeconds: 1800, deleteAfterSeconds: 7 * 24 * 3600 });
  });

  it("syncs every tenant, adds up the counts and reports a failure by class name only", async () => {
    const onError = vi.fn();
    const total = await syncRenewalTenants(
      ["a", "b", "c"],
      onError,
      async (id) => {
        if (id === "b") throw new RangeError("secret value 123");
        return { created: 2, renewed: 1, reopened: 0, closed: 1, tasks: 2 };
      },
    );
    expect(total).toEqual({ created: 4, renewed: 2, reopened: 0, closed: 2, tasks: 4 });
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith("b", "RangeError");
  });
});

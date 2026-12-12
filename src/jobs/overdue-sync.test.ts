import { describe, expect, it, vi } from "vitest";
import { OVERDUE_SYNC_CRON, OVERDUE_SYNC_QUEUE, OVERDUE_SYNC_TZ, QUEUES } from "@/lib/messaging/queue/queues";
import { syncOverdueTenants } from "./overdue-sync";

describe("daily overdue job (#118)", () => {
  it("is a queue of its own, scheduled once a day, with no payload", () => {
    expect(OVERDUE_SYNC_QUEUE).toBe("tuition.overdue_sync");
    expect(QUEUES[OVERDUE_SYNC_QUEUE].policy).toBe("singleton");
    expect(QUEUES[OVERDUE_SYNC_QUEUE].retryLimit).toBe(1);
    expect(QUEUES[OVERDUE_SYNC_QUEUE].retryDelay).toBe(300);
    // minute hour day month weekday: once a day, in the center's time zone.
    expect(OVERDUE_SYNC_CRON.split(" ")).toHaveLength(5);
    expect(OVERDUE_SYNC_CRON).toMatch(/^\d+ \d+ \* \* \*$/);
    expect(OVERDUE_SYNC_TZ).toBe("Asia/Ho_Chi_Minh");
  });

  it("syncs every tenant, adds up the counts and reports a failure by class name only", async () => {
    const onError = vi.fn();
    const total = await syncOverdueTenants(
      ["a", "b", "c"],
      onError,
      async (id) => {
        if (id === "b") throw new RangeError("secret value 123");
        return { created: 2, closed: 1, escalated: 1 };
      },
    );
    expect(total).toEqual({ created: 4, closed: 2, escalated: 2 });
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith("b", "RangeError");
  });
});

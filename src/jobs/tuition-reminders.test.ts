import { describe, expect, it, vi } from "vitest";
import { OVERDUE_SYNC_CRON, QUEUES, TUITION_REMINDERS_CRON, TUITION_REMINDERS_QUEUE, TUITION_REMINDERS_TZ } from "@/lib/messaging/queue/queues";
import { tuitionRemindersTenants } from "./tuition-reminders";

describe("daily tuition reminder job (#119)", () => {
  it("is a queue of its own, scheduled daily at 00:50 Ho Chi Minh time, after the overdue sync, with no payload", () => {
    expect(TUITION_REMINDERS_QUEUE).toBe("tuition.reminders");
    expect(TUITION_REMINDERS_CRON).toBe("50 0 * * *");
    expect(TUITION_REMINDERS_TZ).toBe("Asia/Ho_Chi_Minh");
    expect(OVERDUE_SYNC_CRON).toBe("30 0 * * *");
    expect(QUEUES[TUITION_REMINDERS_QUEUE]).toMatchObject({ policy: "singleton", retryLimit: 1, retryDelay: 300 });
  });

  it("files for every tenant, adds up the counts and reports a failure by class name only", async () => {
    const onError = vi.fn();
    const total = await tuitionRemindersTenants(["a", "b", "c"], onError, async (id) => {
      if (id === "b") throw new RangeError("secret value 123");
      return { due: 3, filed: 2 };
    });
    expect(total).toEqual({ due: 6, filed: 4 });
    expect(onError).toHaveBeenCalledExactlyOnceWith("b", "RangeError");
  });
});

import { describe, expect, it, vi } from "vitest";
import { HOMEWORK_REMINDERS_CRON, HOMEWORK_REMINDERS_QUEUE, QUEUES } from "@/lib/messaging/queue/queues";
import { homeworkRemindersTenants } from "./homework-reminders";

describe("homework reminder job (#129)", () => {
  it("is a queue of its own, run every five minutes with no time zone (the database decides per tenant)", () => {
    expect(HOMEWORK_REMINDERS_QUEUE).toBe("homework.reminders");
    expect(HOMEWORK_REMINDERS_CRON).toBe("*/5 * * * *");
    expect(QUEUES[HOMEWORK_REMINDERS_QUEUE]).toMatchObject({ policy: "singleton" });
  });

  it("files for every tenant, adds up the counts and reports a failure by class name only", async () => {
    const onError = vi.fn();
    const total = await homeworkRemindersTenants(["a", "b", "c"], onError, async (id) => {
      if (id === "b") throw new RangeError("secret value 123");
      return { due: 3, filed: 2 };
    });
    expect(total).toEqual({ due: 6, filed: 4 });
    expect(onError).toHaveBeenCalledExactlyOnceWith("b", "RangeError");
  });
});

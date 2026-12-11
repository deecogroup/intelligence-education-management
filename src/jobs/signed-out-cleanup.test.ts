import { describe, expect, it } from "vitest";
import { QUEUES, SIGNED_OUT_CLEANUP_CRON, SIGNED_OUT_CLEANUP_QUEUE } from "@/lib/messaging/queue/queues";

describe("auth.signed_out_cleanup (#361)", () => {
  it("is a queue of its own, scheduled hourly at minute 17, with no payload and no retry", () => {
    expect(SIGNED_OUT_CLEANUP_QUEUE).toBe("auth.signed_out_cleanup");
    expect(SIGNED_OUT_CLEANUP_CRON).toBe("17 * * * *");
    expect(QUEUES[SIGNED_OUT_CLEANUP_QUEUE]).toMatchObject({ policy: "singleton", retryLimit: 0 });
  });
});

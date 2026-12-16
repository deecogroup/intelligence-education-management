import { describe, expect, it, vi } from "vitest";
import { REFERRAL_REWARD_BATCH, REFERRAL_REWARD_CRON, REFERRAL_REWARD_QUEUE, QUEUES } from "@/lib/messaging/queue/queues";
import { describeReferralRewardError, rewardReferralsTenants } from "./referral-reward";

describe("referral reward job (#149 AC2)", () => {
  it("is a queue of its own, scheduled every five minutes, with no payload and no pg-boss retry", () => {
    expect(REFERRAL_REWARD_QUEUE).toBe("referral.reward");
    expect(QUEUES[REFERRAL_REWARD_QUEUE].policy).toBe("singleton");
    expect(QUEUES[REFERRAL_REWARD_QUEUE].retryLimit).toBe(0);
    expect(REFERRAL_REWARD_CRON).toBe("*/5 * * * *");
    expect(REFERRAL_REWARD_BATCH).toBeGreaterThan(0);
    expect(REFERRAL_REWARD_BATCH).toBeLessThanOrEqual(10_000); // app_referral_reward_pending's limit
  });

  it("rewards every tenant, adds up the counts and reports a failure without its message", async () => {
    const onError = vi.fn();
    const total = await rewardReferralsTenants(["a", "b", "c"], onError, async (id) => {
      if (id === "b") throw new TypeError("secret value 123");
      return { rewarded: 3, discounts: 2, unassigned: 1 };
    });
    expect(total).toEqual({ rewarded: 6, discounts: 4, unassigned: 2 });
    expect(onError).toHaveBeenCalledOnce();
    expect(onError).toHaveBeenCalledWith("b", "TypeError");
  });

  it("names the failing referral, SQLSTATE and constraint of a wrapped database error, never its text", () => {
    class PostgresError extends Error {
      constructor(
        message: string,
        readonly code: string,
        readonly constraint_name?: string,
        readonly detail?: string,
      ) {
        super(message);
      }
    }
    class DrizzleQueryError extends Error {}
    const id = "0b9a6f0e-2f7a-4d55-9a57-3f0c1d2e4b6a";
    const wrapped = new DrizzleQueryError("Failed query: select ... params: 123", {
      cause: new PostgresError(`referral reward ${id} failed`, "23514", "referral_reward_check"),
    });
    expect(describeReferralRewardError(wrapped)).toBe(`DrizzleQueryError sqlstate=23514 constraint=referral_reward_check referral=${id}`);
    const other = new PostgresError("value 5000000 for a named student", "22023", undefined, "amount=5000000");
    expect(describeReferralRewardError(other)).toBe("PostgresError sqlstate=22023");
    expect(describeReferralRewardError("boom")).toBe("string");
  });
});

import { describe, expect, it } from "vitest";
import { TenantNotActiveError } from "@/db";
import {
  QUEUES,
  ZALO_CODE_CLEANUP_CRON,
  ZALO_CODE_CLEANUP_QUEUE,
  ZALO_INVITES_CRON,
  ZALO_INVITES_QUEUE,
} from "@/lib/messaging/queue/queues";
import { zaloCodeCleanupTenants, zaloInvitesJobEnabled, zaloInvitesTenants } from "./zalo-invites";

describe("the Zalo jobs (#137)", () => {
  it("are queues of their own: invitations every ten minutes, the clean-up daily", () => {
    expect([ZALO_INVITES_QUEUE, ZALO_INVITES_CRON]).toEqual(["zalo.invites", "*/10 * * * *"]);
    expect([ZALO_CODE_CLEANUP_QUEUE, ZALO_CODE_CLEANUP_CRON]).toEqual(["zalo.code_cleanup", "50 0 * * *"]);
    expect(QUEUES[ZALO_INVITES_QUEUE]).toMatchObject({ policy: "singleton", retryLimit: 0 });
    expect(QUEUES[ZALO_CODE_CLEANUP_QUEUE]).toMatchObject({ policy: "singleton", retryLimit: 1 });
  });

  it("files invitations only with the switch on", () => {
    expect(zaloInvitesJobEnabled({ FEATURE_ZALO_LINKING: "on" })).toBe(true);
    expect(zaloInvitesJobEnabled({ FEATURE_ZALO_LINKING: "off" })).toBe(false);
  });

  it("goes on after a failing center, and reports its error by name only", async () => {
    const errors: string[] = [];
    const total = await zaloInvitesTenants(["a", "b", "c"], (id, name) => errors.push(`${id}:${name}`), async (id) => {
      if (id === "b") throw new TypeError("secret text");
      return { due: 2, filed: 1 };
    });
    expect(total).toEqual({ due: 4, filed: 2 });
    expect(errors).toEqual(["b:TypeError"]);
    const deleted = await zaloCodeCleanupTenants(["a", "b", "c"], (id, name) => errors.push(`${id}:${name}`), async (id) => {
      if (id === "a") throw new TenantNotActiveError("a");
      if (id === "b") throw new RangeError("x");
      return 3;
    });
    expect(deleted).toBe(3);
    expect(errors).toEqual(["b:TypeError", "b:RangeError"]);
  });
});

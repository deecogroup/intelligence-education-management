import { describe, expect, it, vi } from "vitest";
import type { Tx } from "@/db";
import { enqueueOwnerWeeklySummaries } from "./enqueue";
import type { StaffJobSender } from "./jobs";

// A stub transaction: `owners` are the active owner logins; `existing` the ones that already have the week's row.
function stubTx(owners: string[], existing: Set<string>) {
  const inserted: { userId: string; periodStart: string; messageType: string }[] = [];
  const tx = {
    execute: async () => owners.map((id) => ({ id })),
    insert: () => ({
      values: (v: { userId: string; periodStart: string; messageType: string; id: string }) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            if (existing.has(v.userId)) return [];
            existing.add(v.userId);
            inserted.push(v);
            return [{ id: v.id }];
          },
        }),
      }),
    }),
  } as unknown as Tx;
  return { tx, inserted };
}

describe("enqueueOwnerWeeklySummaries (#162, ADR 0023 §3)", () => {
  it("files one row and one job per owner, with the Monday as the period", async () => {
    const { tx, inserted } = stubTx(["o1", "o2"], new Set());
    const sendStaffDeliver = vi.fn(async () => undefined);
    const jobs: StaffJobSender = { sendStaffDeliver };
    expect(await enqueueOwnerWeeklySummaries(tx, { tenantId: "00000000-0000-4000-8000-000000000001", weekStart: "2026-12-14" }, jobs)).toBe(2);
    expect(inserted.map((i) => [i.userId, i.periodStart, i.messageType])).toEqual([
      ["o1", "2026-12-14", "owner_weekly_summary"],
      ["o2", "2026-12-14", "owner_weekly_summary"],
    ]);
    expect(sendStaffDeliver).toHaveBeenCalledTimes(2);
  });

  it("sends a job only for a row really inserted: a second run files and sends nothing", async () => {
    const existing = new Set<string>();
    const sendStaffDeliver = vi.fn(async () => undefined);
    const jobs: StaffJobSender = { sendStaffDeliver };
    const first = stubTx(["o1"], existing);
    expect(await enqueueOwnerWeeklySummaries(first.tx, { tenantId: "00000000-0000-4000-8000-000000000001", weekStart: "2026-12-14" }, jobs)).toBe(1);
    const second = stubTx(["o1"], existing);
    expect(await enqueueOwnerWeeklySummaries(second.tx, { tenantId: "00000000-0000-4000-8000-000000000001", weekStart: "2026-12-14" }, jobs)).toBe(0);
    expect(sendStaffDeliver).toHaveBeenCalledTimes(1);
  });

  it("files nothing for a center without an active owner", async () => {
    const { tx } = stubTx([], new Set());
    const sendStaffDeliver = vi.fn(async () => undefined);
    expect(await enqueueOwnerWeeklySummaries(tx, { tenantId: "00000000-0000-4000-8000-000000000001", weekStart: "2026-12-14" }, { sendStaffDeliver })).toBe(0);
    expect(sendStaffDeliver).not.toHaveBeenCalled();
  });
});

import { describe, expect, it } from "vitest";
import {
  decodeTuitionLedgerCursor,
  encodeTuitionLedgerCursor,
  tuitionLedgerFilterSchema,
} from "./ledger-params";

const U1 = "00000000-0000-4000-8000-000000000001";
const U2 = "00000000-0000-4000-8000-000000000002";

describe("tuition ledger cursor", () => {
  it("round-trips and rejects malformed input", () => {
    const c = { sortName: "nguyen van an", studentId: U1, enrolmentId: U2 };
    expect(decodeTuitionLedgerCursor(encodeTuitionLedgerCursor(c))).toEqual(c);
    expect(
      decodeTuitionLedgerCursor(
        encodeTuitionLedgerCursor({ ...c, sortName: "" }),
      ),
    ).toEqual({ ...c, sortName: "" });
    expect(decodeTuitionLedgerCursor(undefined)).toBeNull();
    expect(decodeTuitionLedgerCursor("not-base64")).toBeNull();
    expect(
      decodeTuitionLedgerCursor(
        Buffer.from(JSON.stringify(["a", U1])).toString("base64url"),
      ),
    ).toBeNull();
    expect(
      decodeTuitionLedgerCursor(
        Buffer.from(JSON.stringify(["a", U1, "x"])).toString("base64url"),
      ),
    ).toBeNull();
  });
});

describe("tuitionLedgerFilterSchema", () => {
  it("accepts a full filter and de-duplicates statuses", () => {
    const r = tuitionLedgerFilterSchema.parse({
      branchIds: [U1],
      statuses: ["unpaid", "unpaid", "partly_paid"],
      enrolmentStatuses: ["active"],
      courseId: U2,
      salespersonId: null,
      dueFrom: "2026-01-01",
      dueTo: "2026-01-31",
    });
    expect(r.statuses).toEqual(["unpaid", "partly_paid"]);
  });

  it("refuses unknown keys, statuses, bad dates and an inverted range", () => {
    expect(
      tuitionLedgerFilterSchema.safeParse({ branchIds: [U1], extra: 1 })
        .success,
    ).toBe(false);
    expect(
      tuitionLedgerFilterSchema.safeParse({
        branchIds: [U1],
        statuses: ["late"],
      }).success,
    ).toBe(false);
    // `overdue` is a filter value since #257 (overdue today, OR with the tuition statuses).
    expect(
      tuitionLedgerFilterSchema.safeParse({
        branchIds: [U1],
        statuses: ["overdue", "unpaid"],
      }).success,
    ).toBe(true);
    expect(
      tuitionLedgerFilterSchema.safeParse({ branchIds: ["x"] }).success,
    ).toBe(false);
    expect(
      tuitionLedgerFilterSchema.safeParse({
        branchIds: [U1],
        dueFrom: "2026-02-30",
      }).success,
    ).toBe(false);
    expect(
      tuitionLedgerFilterSchema.safeParse({
        branchIds: [U1],
        dueFrom: "2026-02-01",
        dueTo: "2026-01-01",
      }).success,
    ).toBe(false);
    expect(
      tuitionLedgerFilterSchema.safeParse({
        branchIds: [U1],
        dueFrom: "2026-01-01",
        dueTo: "2026-01-01",
      }).success,
    ).toBe(true);
  });
});

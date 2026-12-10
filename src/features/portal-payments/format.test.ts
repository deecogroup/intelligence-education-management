import { describe, expect, it } from "vitest";
import { toEnrolments, toEntries, type EntryRow, type InstalmentRow, type TuitionRow } from "./format";

const tuition = (patch: Partial<TuitionRow> = {}): TuitionRow => ({
  enrolment_id: "e1",
  course_name: "Tiếng Anh giao tiếp",
  branch_name: "Chi nhánh Một",
  enrolment_status: "active",
  start_date: "2026-01-05",
  end_date: null,
  agreed_price_vnd: "3000000",
  released_vnd: "0",
  due_vnd: "3000000",
  paid_vnd: "400000",
  balance_vnd: "2600000",
  status: "partly_paid",
  next_due_date: "2026-02-01",
  next_due_vnd: "600000",
  overdue_vnd: "600000",
  overdue_since: "2026-02-01",
  days_overdue: 12,
  ...patch,
});
const inst = (sequence: number, patch: Partial<InstalmentRow> = {}): InstalmentRow => ({
  enrolment_id: "e1",
  sequence,
  due_date: `2026-0${sequence + 1}-01`,
  amount_vnd: "1000000",
  paid_vnd: "0",
  released_vnd: "0",
  status: "unpaid",
  ...patch,
});

describe("toEnrolments", () => {
  it("maps whole-VND strings to numbers and the overdue figures", () => {
    const [e] = toEnrolments([tuition()], [inst(2), inst(1, { status: "partly_paid", paid_vnd: "400000" })]);
    expect(e).toMatchObject({
      agreedPriceVnd: 3_000_000,
      paidVnd: 400_000,
      balanceVnd: 2_600_000,
      nextDue: { date: "2026-02-01", amountVnd: 600_000 },
      overdue: { amountVnd: 600_000, since: "2026-02-01", days: 12 },
    });
    // Instalments are ordered by sequence and kept with their enrolment only.
    expect(e.instalments.map((i) => i.sequence)).toEqual([1, 2]);
  });

  it("no overdue object when the amount is 0; null price and next due stay null", () => {
    const [e] = toEnrolments(
      [tuition({ overdue_vnd: "0", overdue_since: null, days_overdue: null, agreed_price_vnd: null, balance_vnd: null, due_vnd: null, status: "no_price", next_due_date: null, next_due_vnd: null })],
      [inst(1, { enrolment_id: "other" })],
    );
    expect(e.overdue).toBeNull();
    expect(e.nextDue).toBeNull();
    expect(e.agreedPriceVnd).toBeNull();
    expect(e.balanceVnd).toBeNull();
    expect(e.instalments).toEqual([]);
  });
});

describe("toEntries", () => {
  const row = (patch: Partial<EntryRow>): EntryRow => ({
    entry_id: "p1",
    kind: "payment",
    enrolment_id: "e1",
    amount_vnd: "400000",
    method: "cash",
    paid_at: "2026-01-10T03:00:00Z",
    occurred_on: "2026-01-10",
    receipt_number: "PT-2026-000001",
    receipt_id: "r1",
    ...patch,
  });
  it("keeps the receipt id only where we have a receipt (imported payments have a number, no id)", () => {
    const [ours, imported, refund] = toEntries([
      row({}),
      row({ entry_id: "p2", receipt_id: null, receipt_number: "OLD-17" }),
      row({ entry_id: "p3", kind: "refund", method: null, paid_at: null, receipt_id: null, receipt_number: null }),
    ]);
    expect(ours).toMatchObject({ receiptId: "r1", amountVnd: 400_000, paidAt: new Date("2026-01-10T03:00:00Z") });
    expect(imported).toMatchObject({ receiptId: null, receiptNumber: "OLD-17" });
    expect(refund).toMatchObject({ kind: "refund", method: null, paidAt: null, receiptNumber: null });
  });
});

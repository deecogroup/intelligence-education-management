import { describe, expect, it } from "vitest";
import {
  DEFAULT_LEDGER_ENROLMENT_STATUSES,
  enrolmentFilterValue,
  ledgerFilter,
  ledgerQuery,
  parseLedgerDate,
  parseLedgerParams,
} from "./params";

const ID = "6f1c2d3e-4a5b-4c6d-8e7f-0a1b2c3d4e5f";

describe("parseLedgerDate", () => {
  it("reads dd/MM/yyyy and refuses everything else", () => {
    expect(parseLedgerDate("07/12/2026")).toBe("2026-12-07");
    expect(parseLedgerDate("7/1/2026")).toBe("2026-01-07");
    expect(parseLedgerDate("31/02/2026")).toBeNull();
    expect(parseLedgerDate("2026-12-07")).toBeNull();
    expect(parseLedgerDate("")).toBeNull();
  });
});

describe("parseLedgerParams", () => {
  it("defaults to active enrolments only (one constant)", () => {
    const p = parseLedgerParams({});
    expect(p.enrolmentStatuses).toEqual(DEFAULT_LEDGER_ENROLMENT_STATUSES);
    expect(DEFAULT_LEDGER_ENROLMENT_STATUSES).toEqual(["active"]);
    expect(p).toMatchObject({ branchId: null, status: null, courseId: null, salespersonId: null, dueFrom: null, dueTo: null, branchProblem: false, dateProblem: false, cursor: null });
  });

  it("reads filters and drops malformed values", () => {
    const p = parseLedgerParams({ branch: ID.toUpperCase(), status: "partly_paid", enrolment: "all", course: "nope", salesperson: ID, from: "01/12/2026", to: "31/12/2026" });
    expect(p).toMatchObject({ branchId: ID, status: "partly_paid", enrolmentStatuses: null, courseId: null, salespersonId: ID, dueFrom: "2026-12-01", dueTo: "2026-12-31" });
    expect(parseLedgerParams({ status: "late", enrolment: "bogus" })).toMatchObject({ status: null, enrolmentStatuses: ["active"] });
    // #257: overdue is a status filter value (overdue today).
    expect(parseLedgerParams({ status: "overdue" })).toMatchObject({ status: "overdue" });
    expect(ledgerFilter(parseLedgerParams({ status: "overdue" }), [ID]).statuses).toEqual(["overdue"]);
    expect(parseLedgerParams({ enrolment: "finished" }).enrolmentStatuses).toEqual(["finished"]);
  });

  it("flags a malformed branch instead of silently reading it as every branch", () => {
    expect(parseLedgerParams({ branch: "not-a-uuid" })).toMatchObject({ branchId: null, branchProblem: true });
    expect(parseLedgerParams({ branch: "" })).toMatchObject({ branchId: null, branchProblem: false });
    expect(parseLedgerParams({ branch: ID })).toMatchObject({ branchId: ID, branchProblem: false });
  });

  it("ignores both dates and flags a problem for a bad date or a backwards range", () => {
    expect(parseLedgerParams({ from: "x", to: "01/01/2026" })).toMatchObject({ dueFrom: null, dueTo: null, dateProblem: true });
    expect(parseLedgerParams({ from: "02/01/2026", to: "01/01/2026" })).toMatchObject({ dueFrom: null, dueTo: null, dateProblem: true });
  });
});

describe("ledgerQuery and ledgerFilter", () => {
  it("round-trips a state through the URL and omits the default enrolment filter", () => {
    const p = parseLedgerParams({ status: "unpaid", enrolment: "all", from: "01/12/2026", course: ID });
    expect(ledgerQuery(p)).toBe(`?status=unpaid&enrolment=all&course=${ID}&from=01%2F12%2F2026`);
    expect(ledgerQuery(parseLedgerParams({}))).toBe("");
    expect(ledgerQuery({ ...parseLedgerParams({}), after: "abc" })).toBe("?after=abc");
    expect(enrolmentFilterValue(parseLedgerParams({ enrolment: "cancelled" }))).toBe("cancelled");
  });

  it("builds a filter the strict schema accepts, for the branches given", () => {
    const f = ledgerFilter(parseLedgerParams({ status: "paid", from: "01/12/2026" }), [ID]);
    expect(f).toEqual({ branchIds: [ID], statuses: ["paid"], enrolmentStatuses: ["active"], courseId: null, salespersonId: null, dueFrom: "2026-12-01", dueTo: null });
    expect(ledgerFilter(parseLedgerParams({ enrolment: "all" }), []).enrolmentStatuses).toBeNull();
  });
});
